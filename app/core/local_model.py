"""Local llama.cpp runner and first-run Qwen3 GGUF download."""
from __future__ import annotations
import hashlib, json, os, subprocess, sys, time, urllib.error, urllib.request
from pathlib import Path
from typing import Callable

MODEL_URL = "https://huggingface.co/lmstudio-community/Qwen3-0.6B-GGUF/resolve/main/Qwen3-0.6B-Q4_K_M.gguf"
MODEL_SHA256 = "cd47557a67d7e8f2891d98b5e1dbf2988544569fdf4f1bdb30e92b71aa61b548"
MODEL_FILENAME = "Qwen3-0.6B-Q4_K_M.gguf"
MODEL_DIR = Path(r"D:\AbuHumaidData\Models")
HOST, PORT = "127.0.0.1", 12579

SYSTEM_PROMPT = """أنت العقل المحلي للمساعد أبو حميد. أعد JSON صالحاً فقط بلا Markdown.
المخطط: {"reply":"رد عربي مختصر","actions":[...]}
الأدوات المسموحة فقط:
- {"type":"open_app","name":"chrome|firefox|steam|discord|notepad|calculator|explorer"}
- {"type":"open_website","site":"youtube|google|gmail|twitch|spotify"}
- {"type":"search_web","query":"عبارة البحث"}
- {"type":"volume","direction":"up|down|mute"}
- {"type":"open_folder","folder":"downloads|desktop|documents"}
- {"type":"click_element","name":"اسم مطابق تماماً لعنصر ظاهر في سياق النافذة"}
- {"type":"type_text","text":"نص طلب المستخدم كتابته"}
لا تخترع عناصر غير ظاهرة. لا تنفذ حذف ملفات أو إرسال رسائل أو شراء أو دفع أو أوامر نظام أو PowerShell أو CMD. لا تستخدم أدوات غير القائمة. بحد أقصى 4 إجراءات. إذا كان الطلب غامضاً أو خارج الأدوات المسموحة، اجعل actions فارغة واشرح السبب في reply. أعد JSON واحداً فقط."""

class LocalModelError(RuntimeError):
    pass

class LocalModelEngine:
    def __init__(self):
        self.process = None

    @staticmethod
    def default_server_path() -> Path:
        base = Path(sys.executable).resolve().parent if getattr(sys, "frozen", False) else Path(__file__).resolve().parents[2] / "assets"
        return base / "llama" / "llama-server.exe"

    @staticmethod
    def default_model_path() -> Path:
        return MODEL_DIR / MODEL_FILENAME

    @staticmethod
    def download_model(progress: Callable[[int, int], None] | None = None) -> Path:
        MODEL_DIR.mkdir(parents=True, exist_ok=True)
        destination = MODEL_DIR / MODEL_FILENAME
        temporary = destination.with_suffix(destination.suffix + ".download")
        request = urllib.request.Request(MODEL_URL, headers={"User-Agent": "AbuHumaid/0.2"})
        digest = hashlib.sha256()
        try:
            with urllib.request.urlopen(request, timeout=40) as response, temporary.open("wb") as output:
                total = int(response.headers.get("Content-Length", "0") or 0)
                done = 0
                while True:
                    chunk = response.read(1024 * 1024)
                    if not chunk:
                        break
                    output.write(chunk)
                    digest.update(chunk)
                    done += len(chunk)
                    if progress:
                        progress(done, total)
            if digest.hexdigest().lower() != MODEL_SHA256:
                raise LocalModelError("فشل التحقق من سلامة النموذج. حُذفت النسخة غير المطابقة.")
            temporary.replace(destination)
            return destination
        except Exception:
            temporary.unlink(missing_ok=True)
            raise

    def start(self, model_path: str | Path, server_path: str | Path | None = None,
              status: Callable[[str], None] | None = None, timeout: int = 150) -> None:
        if os.name != "nt":
            raise LocalModelError("محرك llama.cpp المرفق مخصص لنظام Windows.")
        model = Path(model_path).expanduser().resolve()
        server = Path(server_path).expanduser().resolve() if server_path else self.default_server_path()
        if not model.is_file():
            raise LocalModelError("ملف النموذج غير موجود. نزّله أولاً من زر تنزيل النموذج.")
        if not server.is_file():
            raise LocalModelError("لم أجد llama-server.exe المرفق مع التطبيق.")
        self.stop()
        args = [str(server), "--model", str(model), "--host", HOST, "--port", str(PORT),
                "--ctx-size", "2048", "--threads", "4", "--batch-size", "128",
                "--ubatch-size", "64", "--n-gpu-layers", "0", "--parallel", "1"]
        self.process = subprocess.Popen(args, cwd=str(server.parent), stdout=subprocess.DEVNULL,
                                        stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL,
                                        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        if status:
            status("جاري تحميل النموذج في الذاكرة...")
        started = time.monotonic()
        while time.monotonic() - started < timeout:
            if self.process.poll() is not None:
                raise LocalModelError("توقف محرك النموذج أثناء التشغيل. تحقق من RAM.")
            try:
                with urllib.request.urlopen(f"http://{HOST}:{PORT}/health", timeout=2) as response:
                    if response.status == 200:
                        if status:
                            status("العقل المحلي جاهز.")
                        return
            except (urllib.error.URLError, TimeoutError, OSError):
                pass
            time.sleep(0.5)
        self.stop()
        raise LocalModelError("انتهت مهلة تشغيل النموذج. قد يكون التحميل بطيئاً على المعالج.")

    def complete(self, user_text: str, screen_context: str = "", system_prompt: str | None = None) -> dict:
        if not self.is_running():
            raise LocalModelError("شغّل العقل المحلي أولاً.")
        prompt = user_text.strip()
        if screen_context:
            prompt += "\n\nسياق النافذة الحالية من Windows UI Automation:\n" + screen_context[:9000]
        payload = {"model": "abu-humaid-local",
                   "messages": [{"role": "system", "content": system_prompt or SYSTEM_PROMPT},
                                {"role": "user", "content": prompt}],
                   "temperature": 0.1, "max_tokens": 600, "stream": False}
        request = urllib.request.Request(f"http://{HOST}:{PORT}/v1/chat/completions",
                    data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
                    headers={"Content-Type": "application/json"}, method="POST")
        try:
            with urllib.request.urlopen(request, timeout=180) as response:
                answer = json.loads(response.read().decode("utf-8"))
        except Exception as exc:
            raise LocalModelError(f"تعذر التواصل مع النموذج المحلي: {exc}") from exc
        content = str(answer.get("choices", [{}])[0].get("message", {}).get("content", "")).strip()
        if "</think>" in content:
            content = content.rsplit("</think>", 1)[-1].strip()
        if content.startswith(chr(96) * 3):
            content = content.split("\n", 1)[-1].rsplit("\n", 1)[0].strip()
        try:
            data = json.loads(content)
        except json.JSONDecodeError:
            return {"reply": content[:2500] or "لم أتمكن من فهم رد النموذج.", "actions": []}
        if not isinstance(data, dict):
            return {"reply": "لم يرجع النموذج خطة مفهومة.", "actions": []}
        actions = data.get("actions", [])
        if not isinstance(actions, list):
            actions = []
        return {"reply": str(data.get("reply", ""))[:1200],
                "actions": [x for x in actions[:4] if isinstance(x, dict)]}

    def is_running(self) -> bool:
        return self.process is not None and self.process.poll() is None

    def stop(self) -> None:
        if self.process and self.process.poll() is None:
            try:
                self.process.terminate()
                self.process.wait(timeout=5)
            except Exception:
                try:
                    self.process.kill()
                except Exception:
                    pass
        self.process = None
