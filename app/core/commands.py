"""Safe, offline-first Windows command router for Abu Humaid."""
from __future__ import annotations

import os
import shutil
import webbrowser
from pathlib import Path
from urllib.parse import quote_plus

PROGRAMS = {
    "chrome": "chrome.exe", "كروم": "chrome.exe", "google chrome": "chrome.exe",
    "firefox": "firefox.exe", "فايرفوكس": "firefox.exe",
    "steam": "steam.exe", "ستيم": "steam.exe",
    "discord": "Discord.exe", "ديسكورد": "Discord.exe",
    "notepad": "notepad.exe", "المفكرة": "notepad.exe",
    "calculator": "calc.exe", "الحاسبة": "calc.exe", "calc": "calc.exe",
    "explorer": "explorer.exe", "الملفات": "explorer.exe",
    "مستكشف الملفات": "explorer.exe",
}


def _start_program(executable: str) -> tuple[bool, str]:
    """Launch an allow-listed Windows application without invoking a shell."""
    if os.name != "nt":
        return False, "هذه الوظيفة مخصصة لنظام Windows."
    try:
        found = shutil.which(executable)
        if found:
            os.startfile(found)  # type: ignore[attr-defined]
            return True, f"تم تشغيل {executable}"

        if executable.lower() == "chrome.exe":
            roots = [
                os.environ.get("PROGRAMFILES", "C:\\Program Files"),
                os.environ.get("PROGRAMFILES(X86)", "C:\\Program Files (x86)"),
                os.environ.get("LOCALAPPDATA", ""),
            ]
            for root in roots:
                if not root:
                    continue
                candidate = Path(root) / "Google/Chrome/Application/chrome.exe"
                if candidate.is_file():
                    os.startfile(str(candidate))  # type: ignore[attr-defined]
                    return True, "تم تشغيل Google Chrome"

        start_dirs = [
            Path(os.environ.get("APPDATA", "")) / "Microsoft/Windows/Start Menu/Programs",
            Path(os.environ.get("PROGRAMDATA", "C:\\ProgramData")) / "Microsoft/Windows/Start Menu/Programs",
        ]
        wanted = Path(executable).stem.casefold()
        for base in start_dirs:
            if base.exists():
                for shortcut in base.rglob("*.lnk"):
                    if shortcut.stem.casefold() == wanted:
                        os.startfile(str(shortcut))  # type: ignore[attr-defined]
                        return True, f"تم تشغيل {shortcut.stem}"
        return False, f"لم أجد {executable} مثبتاً على الجهاز."
    except OSError as exc:
        return False, f"تعذر تشغيل البرنامج: {exc}"


def _volume_key(vk: int) -> tuple[bool, str]:
    if os.name != "nt":
        return False, "التحكم بالصوت متاح على Windows فقط."
    try:
        import ctypes
        ctypes.windll.user32.keybd_event(vk, 0, 0, 0)
        ctypes.windll.user32.keybd_event(vk, 0, 2, 0)
        return True, "تم تنفيذ أمر الصوت."
    except Exception as exc:
        return False, f"تعذر التحكم بالصوت: {exc}"


class CommandRouter:
    """Only performs explicit, bounded actions. Unknown requests are rejected."""

    def execute(self, raw: str) -> tuple[bool, str]:
        text = " ".join((raw or "").strip().lower().split())
        if not text:
            return False, "اكتب أمراً أولاً."

        if text in {"افتح يوتيوب", "شغل يوتيوب", "youtube", "open youtube"}:
            webbrowser.open("https://www.youtube.com")
            return True, "فتحت YouTube في المتصفح الافتراضي."

        for prefix in ("ابحث عن ", "دور على ", "search for ", "google "):
            if text.startswith(prefix):
                query = text[len(prefix):].strip()
                if not query:
                    return False, "اكتب عبارة البحث بعد الأمر."
                webbrowser.open("https://www.google.com/search?q=" + quote_plus(query))
                return True, f"فتحت نتائج البحث عن: {query}"

        if text in {"ارفع الصوت", "علي الصوت", "زود الصوت", "volume up"}:
            return _volume_key(0xAF)
        if text in {"خفض الصوت", "وطي الصوت", "نزل الصوت", "volume down"}:
            return _volume_key(0xAE)
        if text in {"اكتم الصوت", "كتم الصوت", "mute", "volume mute"}:
            return _volume_key(0xAD)

        target = None
        for prefix in ("افتح ", "شغل ", "شغّل ", "open ", "launch "):
            if text.startswith(prefix):
                target = text[len(prefix):].strip()
                break
        if target:
            if target in {"المتصفح", "الانترنت", "الإنترنت", "browser"}:
                webbrowser.open("https://www.google.com")
                return True, "فتحت المتصفح الافتراضي."
            if target in {"التنزيلات", "downloads"}:
                if os.name != "nt":
                    return False, "هذه الوظيفة مخصصة لنظام Windows."
                os.startfile(str(Path.home() / "Downloads"))  # type: ignore[attr-defined]
                return True, "فتحت مجلد التنزيلات."
            executable = PROGRAMS.get(target)
            if executable:
                return _start_program(executable)
            return False, f"ما عندي أمر آمن ومعروف لتشغيل: {target}."

        return False, "لم أفهم الأمر أو أنه غير مدعوم حالياً. جرّب أحد الأوامر السريعة الظاهرة في الشاشة."
