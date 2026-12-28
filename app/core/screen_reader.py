"""Windows UI Automation access. This module never takes screenshots."""
from __future__ import annotations
import os
import ctypes
from ctypes import wintypes

SENSITIVE_WORDS = ("delete", "remove", "send", "submit", "buy", "purchase", "pay", "post", "confirm",
                   "حذف", "مسح", "إرسال", "ارسال", "شراء", "دفع", "نشر", "تأكيد", "تاكيد", "موافقة", "موافق", "حفظ", "تنفيذ", "متابعة", "تطبيق", "اعتماد", "اعتمد", "موافق", "نعم", "save", "apply", "ok")

def _external_windows() -> list[tuple[int, str]]:
    if os.name != "nt":
        raise RuntimeError("قراءة واجهات Windows متاحة على Windows فقط.")
    user32, own_pid = ctypes.windll.user32, os.getpid()
    found: list[tuple[int, str]] = []
    @ctypes.WINFUNCTYPE(ctypes.c_bool, wintypes.HWND, wintypes.LPARAM)
    def enum_proc(hwnd, _):
        if not user32.IsWindowVisible(hwnd):
            return True
        pid = wintypes.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        if pid.value == own_pid:
            return True
        length = user32.GetWindowTextLengthW(hwnd)
        if length <= 0:
            return True
        buf = ctypes.create_unicode_buffer(length + 1)
        user32.GetWindowTextW(hwnd, buf, length + 1)
        title = buf.value.strip()
        if title:
            found.append((int(hwnd), title))
        return True
    user32.EnumWindows(enum_proc, 0)
    return found

def read_window(max_items: int = 55) -> tuple[str, int | None]:
    try:
        windows = _external_windows()
        if not windows:
            return "لم أجد نافذة تطبيق أخرى مفتوحة.", None
        hwnd, title = windows[0]
        from pywinauto import Desktop
        window = Desktop(backend="uia").window(handle=hwnd).wrapper_object()
        lines = [f"النافذة: {window.window_text() or title}"]
        count = 0
        for control in window.descendants():
            if count >= max_items:
                break
            try:
                info = control.element_info
                name = (info.name or "").strip()
                kind = (info.control_type or "Control").strip()
                auto_id = (info.automation_id or "").strip()
                if not name and not auto_id:
                    continue
                state = "مفعّل" if info.enabled else "معطّل"
                lines.append(f"- النوع={kind}; الاسم={name[:120]}; AutomationId={auto_id[:80]}; الحالة={state}")
                count += 1
            except Exception:
                continue
        return "\n".join(lines), hwnd
    except Exception as exc:
        return f"تعذرت قراءة عناصر الواجهة عبر Windows UI Automation: {exc}", None

def click_element(hwnd: int, name: str, allow_sensitive: bool = False) -> tuple[bool, str, bool]:
    label = (name or "").strip()
    if not label:
        return False, "اسم العنصر فارغ.", False
    if not allow_sensitive and any(word in label.casefold() for word in SENSITIVE_WORDS):
        return False, f"العنصر «{label}» قد ينفذ إجراءً حساساً.", True
    try:
        from pywinauto import Desktop
        window = Desktop(backend="uia").window(handle=hwnd).wrapper_object()
        matches = []
        for control in window.descendants():
            try:
                info = control.element_info
                if (info.name or "").strip() == label and info.enabled and info.control_type in {
                    "Button", "Hyperlink", "MenuItem", "TabItem", "CheckBox", "RadioButton", "ListItem"
                }:
                    matches.append(control)
            except Exception:
                continue
        if len(matches) != 1:
            return False, f"وجدت {len(matches)} عناصر مطابقة للاسم. لن أخمّن المقصود.", False
        matches[0].click_input()
        return True, f"تم الضغط على «{label}» عبر Windows UI Automation.", False
    except Exception as exc:
        return False, f"تعذر الضغط على العنصر: {exc}", False

def type_into_focused_field(hwnd: int, text: str) -> tuple[bool, str]:
    if not isinstance(text, str) or not text:
        return False, "النص المطلوب كتابته فارغ."
    if len(text) > 2000:
        return False, "النص طويل جداً لهذه العملية."
    try:
        from pywinauto import Desktop
        window = Desktop(backend="uia").window(handle=hwnd).wrapper_object()
        focused = window.get_focus()
        if focused.element_info.control_type != "Edit":
            return False, "العنصر المحدد ليس حقل كتابة."
        focused.set_edit_text(text)
        return True, "تمت كتابة النص في الحقل المحدد دون الضغط على إرسال."
    except Exception as exc:
        return False, f"تعذر الكتابة في الحقل المحدد: {exc}"
