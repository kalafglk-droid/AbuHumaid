"""Offline Arabic wake-word listener for Abu Humaid."""
from __future__ import annotations

import hashlib
import json
import os
import queue
import re
import shutil
import threading
import time
import unicodedata
import urllib.request
import zipfile
from pathlib import Path, PurePosixPath
from typing import Callable

VOICE_MODEL_URL = "https://alphacephei.com/vosk/models/vosk-model-ar-mgb2-0.4.zip"
VOICE_MODEL_SHA256 = "357469ae1bb4d7a3810c9cd6b86d33bc135898dfc134e6df8bc2ddd28c5fe77a"
VOICE_MODEL_NAME = "vosk-model-ar-mgb2-0.4"
VOICE_ROOT = Path(r"D:\AbuHumaidData\Speech")
VOICE_MODEL_DIR = VOICE_ROOT / VOICE_MODEL_NAME
SAMPLE_RATE = 16000
BLOCK_SIZE = 4000
COMMAND_TIMEOUT_SECONDS = 10

class VoiceListenerError(RuntimeError):
    pass


def _normalise_arabic(value: str) -> str:
    value = unicodedata.normalize("NFKC", value or "")
    value = "".join(ch for ch in value if unicodedata.category(ch) != "Mn")
    value = value.translate(str.maketrans({"أ": "ا", "إ": "ا", "آ": "ا", "ٱ": "ا", "ى": "ي"}))
    value = re.sub(r"[^\w\s]", " ", value, flags=re.UNICODE)
    return re.sub(r"\s+", " ", value).strip().casefold()


def _wake_tail(transcript: str) -> str | None:
    normal = _normalise_arabic(transcript)
    match = re.search(r"(?:يا\s*)?ابو\s*حميد", normal)
    if not match:
        return None
    return normal[match.end():].strip()


def _valid_model_directory(path: Path) -> bool:
    return (path / "am" / "final.mdl").is_file() and (
        (path / "graph" / "HCLG.fst").is_file() or (path / "graph" / "Gr.fst").is_file()
    )


def ensure_voice_model(progress: Callable[[int, int], None] | None = None) -> Path:
    if _valid_model_directory(VOICE_MODEL_DIR):
        return VOICE_MODEL_DIR

    VOICE_ROOT.mkdir(parents=True, exist_ok=True)
    archive = VOICE_ROOT / (VOICE_MODEL_NAME + ".zip.part")
    staging = VOICE_ROOT / (VOICE_MODEL_NAME + ".extracting")
    digest = hashlib.sha256()
    request = urllib.request.Request(VOICE_MODEL_URL, headers={"User-Agent": "AbuHumaid/0.3"})
    try:
        with urllib.request.urlopen(request, timeout=45) as response, archive.open("wb") as output:
            total = int(response.headers.get("Content-Length", "0") or 0)
            done = 0
            while True:
                block = response.read(1024 * 1024)
                if not block:
                    break
                output.write(block)
                digest.update(block)
                done += len(block)
                if progress:
                    progress(done, total)

        if digest.hexdigest().lower() != VOICE_MODEL_SHA256:
            raise VoiceListenerError("فشل التحقق من سلامة نموذج الصوت العربي.")

        if staging.exists():
            shutil.rmtree(staging)
        staging.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(archive, "r") as bundle:
            for member in bundle.infolist():
                member_path = PurePosixPath(member.filename)
                if member_path.is_absolute() or ".." in member_path.parts:
                    raise VoiceListenerError("ملف نموذج الصوت يحتوي على مسار غير آمن.")
            bad_member = bundle.testzip()
            if bad_member:
                raise VoiceListenerError("ملف نموذج الصوت تالف.")
            bundle.extractall(staging)

        model_candidates = [p.parent.parent for p in staging.rglob("final.mdl") if p.parent.name == "am"]
        model_source = next((p for p in model_candidates if _valid_model_directory(p)), None)
        if model_source is None:
            raise VoiceListenerError("لم أجد ملفات نموذج Vosk العربي داخل الحزمة.")

        if VOICE_MODEL_DIR.exists():
            shutil.rmtree(VOICE_MODEL_DIR)
        shutil.move(str(model_source), str(VOICE_MODEL_DIR))
        if not _valid_model_directory(VOICE_MODEL_DIR):
            raise VoiceListenerError("استخراج نموذج الصوت لم يكتمل.")
        return VOICE_MODEL_DIR
    except VoiceListenerError:
        raise
    except Exception as exc:
        raise VoiceListenerError(f"تعذر تجهيز نموذج الصوت: {exc}") from exc
    finally:
        archive.unlink(missing_ok=True)
        if staging.exists():
            shutil.rmtree(staging, ignore_errors=True)


class ArabicWakeListener:
    """Listens locally for 'أبو حميد', then captures one spoken command."""

    def __init__(self, on_event: Callable[..., None]):
        self.on_event = on_event
        self._stop = threading.Event()
        self._pause = threading.Event()
        self._audio: queue.Queue[bytes] = queue.Queue(maxsize=32)
        self._thread: threading.Thread | None = None

    @property
    def is_running(self) -> bool:
        return self._thread is not None and self._thread.is_alive() and not self._stop.is_set()

    def _emit(self, kind: str, *values) -> None:
        try:
            self.on_event(kind, *values)
        except Exception:
            pass

    def start(self) -> None:
        if self.is_running:
            return
        self._stop.clear()
        self._pause.clear()
        self._thread = threading.Thread(target=self._run, name="AbuHumaidVoice", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        self._pause.clear()

    def resume(self) -> None:
        self._pause.clear()

    def _run(self) -> None:
        try:
            import sounddevice as sd
            from vosk import KaldiRecognizer, Model, SetLogLevel

            SetLogLevel(-1)
            if not VOICE_MODEL_DIR.exists():
                self._emit("status", "جاري تنزيل نموذج الصوت العربي (318MB تقريباً)...")
                ensure_voice_model(
                    lambda done, total: self._emit("download_progress", done, total)
                )
            self._emit("status", "جاري تحميل نموذج الاستماع العربي...")
            model = Model(str(VOICE_MODEL_DIR))
            recognizer = KaldiRecognizer(model, SAMPLE_RATE)
            mode = "wake"
            command_started = 0.0

            def audio_callback(indata, frames, time_info, status):
                if self._stop.is_set():
                    return
                try:
                    self._audio.put_nowait(bytes(indata))
                except queue.Full:
                    try:
                        self._audio.get_nowait()
                        self._audio.put_nowait(bytes(indata))
                    except queue.Empty:
                        pass

            self._emit("status", "أبو حميد يستمع الآن. ناده بقولك: أبو حميد.")
            with sd.RawInputStream(
                samplerate=SAMPLE_RATE,
                blocksize=BLOCK_SIZE,
                dtype="int16",
                channels=1,
                callback=audio_callback,
            ):
                while not self._stop.is_set():
                    if self._pause.is_set():
                        try:
                            self._audio.get(timeout=0.2)
                        except queue.Empty:
                            pass
                        continue

                    try:
                        audio = self._audio.get(timeout=0.2)
                    except queue.Empty:
                        if mode == "command" and time.monotonic() - command_started > COMMAND_TIMEOUT_SECONDS:
                            final = json.loads(recognizer.FinalResult()).get("text", "").strip()
                            if final:
                                self._pause.set()
                                self._emit("command", final)
                                mode = "wake"
                                recognizer = KaldiRecognizer(model, SAMPLE_RATE)
                            else:
                                mode = "wake"
                                recognizer = KaldiRecognizer(model, SAMPLE_RATE)
                                self._emit("status", "ما وصلني أمر. رجعت أنتظر نداءك.")
                        continue

                    if not recognizer.AcceptWaveform(audio):
                        continue

                    transcript = json.loads(recognizer.Result()).get("text", "").strip()
                    if not transcript:
                        if mode == "command":
                            mode = "wake"
                            recognizer = KaldiRecognizer(model, SAMPLE_RATE)
                            self._emit("status", "ما سمعت أمراً واضحاً. نادني مرة ثانية.")
                        continue

                    if mode == "wake":
                        tail = _wake_tail(transcript)
                        if tail is None:
                            continue
                        if tail:
                            self._pause.set()
                            self._emit("command", tail)
                            recognizer = KaldiRecognizer(model, SAMPLE_RATE)
                        else:
                            mode = "command"
                            command_started = time.monotonic()
                            recognizer = KaldiRecognizer(model, SAMPLE_RATE)
                            self._emit("status", "تفضل، أسمعك...")
                    else:
                        self._pause.set()
                        self._emit("command", transcript)
                        mode = "wake"
                        recognizer = KaldiRecognizer(model, SAMPLE_RATE)

            self._emit("status", "تم إيقاف الاستماع.")
        except Exception as exc:
            self._emit("error", str(exc))
