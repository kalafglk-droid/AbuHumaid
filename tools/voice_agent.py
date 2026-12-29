from __future__ import annotations

import base64
import io
import json
from collections import deque
import os
import queue
import re
import shutil
import sys
import threading
import time
import urllib.request
import wave
import zipfile
from pathlib import Path

MODEL_URL = "https://alphacephei.com/vosk/models/vosk-model-ar-mgb2-0.4.zip"
MODEL_ARCHIVE = "vosk-model-ar-mgb2-0.4.zip"
SAMPLE_RATE = 16000
BLOCK_SIZE = 4000
SESSION_TIMEOUT_SECONDS = 30.0
WAKE_WORDS = (("ابو", "حميد"), ("ابوحميد",), ("يا", "ابو", "حميد"), ("ياابو", "حميد"))


def emit(event: str, **payload: object) -> None:
    message = {"event": event, **payload}
    sys.stdout.write(json.dumps(message, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def encode_wav_base64(pcm_chunks: list[bytes]) -> str:
    pcm_data = b"".join(pcm_chunks)
    if not pcm_data:
        return ""
    output = io.BytesIO()
    with wave.open(output, "wb") as wav_file:
        wav_file.setnchannels(1)
        wav_file.setsampwidth(2)
        wav_file.setframerate(SAMPLE_RATE)
        wav_file.writeframes(pcm_data)
    return base64.b64encode(output.getvalue()).decode("ascii")


def lower_process_priority() -> None:
    if os.name != "nt":
        return
    try:
        import ctypes
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        current_process = kernel32.GetCurrentProcess
        current_process.restype = ctypes.c_void_p
        kernel32.SetPriorityClass(current_process(), 0x00004000)  # BELOW_NORMAL_PRIORITY_CLASS
    except Exception:
        pass


def normalize_arabic(text: str) -> str:
    text = text.lower().strip()
    text = re.sub(r"[\u064b-\u065f\u0670\u0640]", "", text)
    text = re.sub(r"[أإآٱ]", "ا", text)
    text = text.replace("ى", "ي")
    text = re.sub(r"[^\w\s]", " ", text, flags=re.UNICODE)
    return re.sub(r"\s+", " ", text).strip()


def find_wake_tail(text: str) -> str | None:
    normalized = normalize_arabic(text)
    if not normalized:
        return None
    tokens = normalized.split()
    for index in range(len(tokens)):
        for phrase in WAKE_WORDS:
            if tuple(tokens[index:index + len(phrase)]) == phrase:
                return " ".join(tokens[index + len(phrase):]).strip()
    return None


def safe_extract(archive_path: Path, destination: Path) -> None:
    destination.mkdir(parents=True, exist_ok=True)
    root = destination.resolve()
    with zipfile.ZipFile(archive_path, "r") as archive:
        for member in archive.infolist():
            target = (destination / member.filename).resolve()
            if target != root and root not in target.parents:
                raise RuntimeError("The voice model archive contains an unsafe path.")
        archive.extractall(destination)


def ensure_model(model_parent: Path) -> Path:
    model_path = model_parent / "vosk-model-ar-mgb2-0.4"
    if (model_path / "am").is_dir() and (model_path / "conf").is_dir():
        return model_path

    model_parent.mkdir(parents=True, exist_ok=True)
    archive_path = model_parent / MODEL_ARCHIVE
    temporary_path = archive_path.with_suffix(".download")

    emit("status", status="downloading_model", message="تنزيل نموذج التعرف العربي لأول مرة")
    request = urllib.request.Request(
        MODEL_URL,
        headers={"User-Agent": "AbuHumaid-Desktop/0.2"}
    )
    downloaded = 0
    with urllib.request.urlopen(request, timeout=60) as response, open(temporary_path, "wb") as output:
        total = int(response.headers.get("Content-Length") or 0)
        while True:
            chunk = response.read(1024 * 1024)
            if not chunk:
                break
            output.write(chunk)
            downloaded += len(chunk)
            emit("download", downloaded=downloaded, total=total,
                 percent=int(downloaded * 100 / total) if total else None)
    temporary_path.replace(archive_path)

    extract_dir = model_parent / "extracting"
    if extract_dir.exists():
        shutil.rmtree(extract_dir)
    safe_extract(archive_path, extract_dir)
    extracted_model = extract_dir / "vosk-model-ar-mgb2-0.4"
    if not (extracted_model / "am").is_dir():
        raise RuntimeError("The downloaded Arabic speech model is missing required files.")
    if model_path.exists():
        shutil.rmtree(model_path)
    extracted_model.replace(model_path)
    shutil.rmtree(extract_dir, ignore_errors=True)
    archive_path.unlink(missing_ok=True)
    return model_path


def transcribe_file(audio_path: Path, model_parent: Path) -> int:
    try:
        from vosk import Model, KaldiRecognizer, SetLogLevel
        SetLogLevel(-1)
        model_path = ensure_model(model_parent)
        with wave.open(str(audio_path), "rb") as audio:
            if audio.getnchannels() != 1 or audio.getsampwidth() != 2 or audio.getframerate() != SAMPLE_RATE:
                raise RuntimeError("Audio must be mono 16-bit PCM at 16000 Hz.")
            model = Model(str(model_path))
            recognizer = KaldiRecognizer(model, SAMPLE_RATE)
            pieces = []
            while True:
                block = audio.readframes(8000)
                if not block:
                    break
                if recognizer.AcceptWaveform(block):
                    value = json.loads(recognizer.Result())
                    if value.get("text"):
                        pieces.append(value["text"])
            final_value = json.loads(recognizer.FinalResult())
            if final_value.get("text"):
                pieces.append(final_value["text"])
        emit("transcription", text=" ".join(pieces).strip())
        return 0
    except Exception as error:
        emit("error", message=f"تعذر تحليل التسجيل محلياً: {error}")
        return 1


def main() -> int:
    if len(sys.argv) >= 4 and sys.argv[1] == "--transcribe":
        return transcribe_file(Path(sys.argv[2]), Path(sys.argv[3]))
    if len(sys.argv) < 2:
        emit("error", message="A model directory argument is required.")
        return 2

    lower_process_priority()
    model_parent = Path(sys.argv[1]).expanduser().resolve()
    try:
        from vosk import Model, KaldiRecognizer, SetLogLevel
        import sounddevice as sd

        SetLogLevel(-1)
        model_path = ensure_model(model_parent)
        emit("status", status="loading_model", message="تحميل نموذج أبو حميد الصوتي")
        model = Model(str(model_path))
    except Exception as error:
        emit("error", message=f"تعذر تجهيز التعرف الصوتي: {error}")
        return 1

    audio_queue: queue.Queue[bytes] = queue.Queue(maxsize=16)
    control_queue: queue.Queue[str] = queue.Queue()

    def audio_callback(indata, frames, callback_time, status):
        if status:
            emit("audio_warning", message=str(status))
        try:
            audio_queue.put_nowait(bytes(indata))
        except queue.Full:
            pass

    def read_commands():
        for line in sys.stdin:
            command = line.strip().lower()
            if command:
                control_queue.put(command)

    threading.Thread(target=read_commands, daemon=True).start()

    try:
        recognizer = KaldiRecognizer(model, SAMPLE_RATE)
        session_active = False
        wake_in_current_utterance = False
        last_utterance_at = 0.0
        paused = False
        pre_roll = deque(maxlen=20)
        utterance_audio: list[bytes] = []
        emit("status", status="listening", message="أبو حميد ينتظر كلمة التنبيه")

        with sd.RawInputStream(
            samplerate=SAMPLE_RATE,
            blocksize=BLOCK_SIZE,
            dtype="int16",
            channels=1,
            callback=audio_callback,
        ):
            while True:
                while True:
                    try:
                        command = control_queue.get_nowait()
                    except queue.Empty:
                        break
                    if command == "stop":
                        emit("status", status="stopped", message="تم إيقاف الاستماع")
                        return 0
                    if command == "pause":
                        paused = True
                        utterance_audio.clear()
                        pre_roll.clear()
                    elif command == "resume":
                        paused = False
                        utterance_audio.clear()
                        pre_roll.clear()
                        recognizer = KaldiRecognizer(model, SAMPLE_RATE)
                        wake_in_current_utterance = False
                        last_utterance_at = time.monotonic()
                        with audio_queue.mutex:
                            audio_queue.queue.clear()

                if paused:
                    try:
                        audio_queue.get(timeout=0.2)
                    except queue.Empty:
                        pass
                    continue

                if session_active and last_utterance_at and time.monotonic() - last_utterance_at > SESSION_TIMEOUT_SECONDS:
                    session_active = False
                    wake_in_current_utterance = False
                    utterance_audio.clear()
                    pre_roll.clear()
                    recognizer = KaldiRecognizer(model, SAMPLE_RATE)
                    emit("status", status="listening", message="انتهت جلسة الحديث، أبو حميد عاد ينتظر النداء")

                try:
                    audio_data = audio_queue.get(timeout=0.2)
                except queue.Empty:
                    continue

                pre_roll.append(audio_data)
                if session_active:
                    utterance_audio.append(audio_data)
                    if len(utterance_audio) > 60:
                        del utterance_audio[:-60]

                if recognizer.AcceptWaveform(audio_data):
                    try:
                        final_text = json.loads(recognizer.Result()).get("text", "").strip()
                    except Exception:
                        final_text = ""

                    if not session_active:
                        tail = find_wake_tail(final_text)
                        if tail is not None:
                            session_active = True
                            last_utterance_at = time.monotonic()
                            emit("wake", phrase="أبو حميد")
                            utterance_audio = list(pre_roll)
                            if tail:
                                emit("utterance_audio", audio_base64=encode_wav_base64(utterance_audio))
                                utterance_audio.clear()
                                emit("status", status="processing", message="أبو حميد يستمع لطلبك")
                            else:
                                utterance_audio.clear()
                    else:
                        if wake_in_current_utterance:
                            tail = find_wake_tail(final_text)
                            wake_in_current_utterance = False
                            if tail:
                                emit("utterance_audio", audio_base64=encode_wav_base64(utterance_audio))
                                utterance_audio.clear()
                                last_utterance_at = time.monotonic()
                                emit("status", status="processing", message="أبو حميد يستمع لطلبك")
                            else:
                                utterance_audio.clear()
                        elif final_text:
                            normalized = normalize_arabic(final_text)
                            if normalized in {"خلص", "انهي الجلسه", "وقف الاستماع", "باي ابو حميد"}:
                                session_active = False
                                utterance_audio.clear()
                                pre_roll.clear()
                                emit("session_end", message="تم إنهاء المحادثة الصوتية")
                                emit("status", status="listening", message="أبو حميد عاد ينتظر كلمة التنبيه")
                            else:
                                emit("utterance_audio", audio_base64=encode_wav_base64(utterance_audio))
                                utterance_audio.clear()
                                last_utterance_at = time.monotonic()
                                emit("status", status="processing", message="أبو حميد يستمع لطلبك")

                    recognizer = KaldiRecognizer(model, SAMPLE_RATE)
                else:
                    try:
                        partial = json.loads(recognizer.PartialResult()).get("partial", "")
                    except Exception:
                        partial = ""

                    if session_active and partial.strip():
                        last_utterance_at = time.monotonic()

                    if not session_active:
                        if find_wake_tail(partial) is not None:
                            session_active = True
                            wake_in_current_utterance = True
                            last_utterance_at = time.monotonic()
                            emit("wake", phrase="أبو حميد")
                            emit("status", status="session", message="تفضل، أنا معك")
    except Exception as error:
        emit("error", message=f"تعذر الوصول إلى المايك أو تشغيل التعرف الصوتي: {error}")
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
