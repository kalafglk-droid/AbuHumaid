from __future__ import annotations

import os
import queue
import threading
import tkinter as tk
import webbrowser
from pathlib import Path
from tkinter import filedialog, messagebox, ttk

from core.commands import CommandRouter
from core.storage import load_settings, log_action, recent_actions, save_settings
from core.advanced_window import AdvancedWindow
from core.local_model import LocalModelEngine
from core.voice_listener import ArabicWakeListener

APP_NAME = "أبو حميد"
VERSION = "0.3.0"
BG = "#101820"
PANEL = "#18232e"
PANEL_2 = "#202e3b"
TEXT = "#f2f5f7"
MUTED = "#aab8c4"
ACCENT = "#58c4a3"
WARN = "#e7b96b"

QUICK_VOICE_PROMPT = """أنت مساعد أوامر صوتية يفهم العربية واللهجة الأردنية. المستخدم ناداك بقول أبو حميد ثم قال طلباً صوتياً.
أعد JSON صالحاً فقط بهذا الشكل: {"reply":"رد عربي قصير","actions":[...]}.
الأدوات الوحيدة:
- {"type":"open_app","name":"chrome|firefox|steam|discord|notepad|calculator|explorer"}
- {"type":"open_website","site":"youtube|google|gmail|twitch|spotify"}
- {"type":"search_web","query":"عبارة البحث"}
- {"type":"volume","direction":"up|down|mute"}
- {"type":"open_folder","folder":"downloads|desktop|documents"}
افهم صيغ اللهجة مثل افتحلي، شغل، طلعلي، دورلي، وطي الصوت. لا تخترع أسماء برامج أو مواقع. لا تنفذ حذفاً أو إرسالاً أو شراءً أو تغيير إعدادات حساسة. بحد أقصى 3 إجراءات. إذا لم يكن الطلب من الأدوات، اجعل actions فارغة واشرح باختصار في reply. أعد JSON فقط بلا Markdown."""

VOICE_APPS = {
    "chrome": "كروم",
    "firefox": "فايرفوكس",
    "steam": "ستيم",
    "discord": "ديسكورد",
    "notepad": "المفكرة",
    "calculator": "الحاسبة",
    "explorer": "الملفات",
}
VOICE_URLS = {
    "youtube": "https://www.youtube.com",
    "google": "https://www.google.com",
    "gmail": "https://mail.google.com",
    "twitch": "https://www.twitch.tv",
    "spotify": "https://open.spotify.com",
}
VOICE_FOLDERS = {
    "downloads": Path.home() / "Downloads",
    "desktop": Path.home() / "Desktop",
    "documents": Path.home() / "Documents",
}


class AbuHumaidApp:
    def __init__(self, root: tk.Tk) -> None:
        self.root = root
        self.router = CommandRouter()
        self.model_engine = LocalModelEngine()
        self.settings = load_settings()
        self.voice_events: queue.Queue = queue.Queue()
        self.voice_listener: ArabicWakeListener | None = None
        self.voice_active = False
        self.voice_busy = False
        self.voice_status_text = "الاستماع متوقف."
        self.voice_button: tk.Button | None = None
        self.voice_label: tk.Label | None = None
        self._configure_window()
        self._build_shell()
        self.show_page("quick")
        self.root.protocol("WM_DELETE_WINDOW", self.close_app)
        self.root.after(150, self._poll_voice_events)

    def _configure_window(self) -> None:
        self.root.title(f"{APP_NAME} | {VERSION}")
        self.root.geometry("920x650")
        self.root.minsize(780, 560)
        self.root.configure(bg=BG)
        style = ttk.Style()
        try:
            style.theme_use("clam")
        except tk.TclError:
            pass
        style.configure("Treeview", background=PANEL, foreground=TEXT, fieldbackground=PANEL, rowheight=28)
        style.configure("Treeview.Heading", background=PANEL_2, foreground=TEXT)

    def _build_shell(self) -> None:
        header = tk.Frame(self.root, bg=BG, padx=24, pady=18)
        header.pack(fill="x")
        tk.Label(header, text="أبو حميد", bg=BG, fg=TEXT, font=("Segoe UI", 22, "bold"), anchor="e").pack(side="right")
        tk.Label(header, text="مساعدك المحلي على Windows", bg=BG, fg=MUTED, font=("Segoe UI", 10), anchor="e").pack(side="right", padx=(0, 16), pady=(11, 0))

        nav = tk.Frame(self.root, bg=BG, padx=20)
        nav.pack(fill="x")
        for label, key in [("التحكم السريع", "quick"), ("المهام المتقدمة", "advanced"), ("سجل النشاط", "history"), ("الإعدادات", "settings")]:
            self._button(nav, label, lambda k=key: self.show_page(k), small=True).pack(side="right", padx=(0, 8))

        self.content = tk.Frame(self.root, bg=BG, padx=24, pady=20)
        self.content.pack(fill="both", expand=True)

        footer = tk.Frame(self.root, bg=BG, padx=24, pady=10)
        footer.pack(fill="x", side="bottom")
        tk.Label(footer, text=f"الإصدار {VERSION}", bg=BG, fg=MUTED, font=("Segoe UI", 9)).pack(side="right")
        tk.Label(footer, text="المعالجة محلية، ولا يتصل التطبيق بمستودعات GitHub", bg=BG, fg=MUTED, font=("Segoe UI", 9)).pack(side="left")

    def _button(self, parent: tk.Widget, label: str, command, small: bool = False, accent: bool = False) -> tk.Button:
        return tk.Button(
            parent, text=label, command=command,
            bg=ACCENT if accent else PANEL_2,
            fg="#0b1715" if accent else TEXT,
            activebackground="#78d8ba" if accent else "#2c4051",
            activeforeground=TEXT, relief="flat", bd=0,
            padx=14 if small else 18, pady=8 if small else 12,
            cursor="hand2", font=("Segoe UI", 9 if small else 10, "bold"),
        )

    def _clear(self) -> None:
        self.voice_button = None
        self.voice_label = None
        for child in self.content.winfo_children():
            child.destroy()

    def show_page(self, key: str) -> None:
        self._clear()
        if key == "quick":
            self._quick_page()
        elif key == "advanced":
            self._advanced_page()
        elif key == "history":
            self._history_page()
        elif key == "settings":
            self._settings_page()

    def _card(self, parent: tk.Widget, title: str, subtitle: str | None = None) -> tk.Frame:
        card = tk.Frame(parent, bg=PANEL, padx=20, pady=18, highlightthickness=1, highlightbackground="#263746")
        card.pack(fill="x", pady=(0, 14))
        tk.Label(card, text=title, bg=PANEL, fg=TEXT, font=("Segoe UI", 13, "bold"), anchor="e", justify="right").pack(fill="x")
        if subtitle:
            tk.Label(card, text=subtitle, bg=PANEL, fg=MUTED, font=("Segoe UI", 9), anchor="e", justify="right", wraplength=820).pack(fill="x", pady=(5, 0))
        return card

    def _quick_page(self) -> None:
        card = self._card(self.content, "وش تبي أسوي؟", "اكتب أمراً أو شغّل الاستماع ونادِ «أبو حميد» ليحلل كلامك بالنموذج المحلي.")
        row = tk.Frame(card, bg=PANEL)
        row.pack(fill="x", pady=(14, 0))
        self.command_var = tk.StringVar()
        entry = tk.Entry(row, textvariable=self.command_var, justify="right", bg="#0f1922", fg=TEXT,
                         insertbackground=TEXT, relief="flat", font=("Segoe UI", 12), bd=0)
        entry.pack(side="right", fill="x", expand=True, ipady=12, padx=(10, 0))
        entry.bind("<Return>", lambda _event: self.run_command())
        self._button(row, "نفّذ", self.run_command, accent=True).pack(side="left")

        voice_row = tk.Frame(card, bg=PANEL)
        voice_row.pack(fill="x", pady=(14, 0))
        self.voice_button = self._button(
            voice_row,
            "إيقاف الاستماع" if self.voice_active else "تشغيل الاستماع",
            self.toggle_voice,
            small=True,
            accent=self.voice_active,
        )
        self.voice_button.pack(side="right")
        self.voice_label = tk.Label(
            voice_row, text=self.voice_status_text, bg=PANEL, fg=ACCENT if self.voice_active else MUTED,
            font=("Segoe UI", 9), anchor="e", justify="right"
        )
        self.voice_label.pack(side="right", padx=(0, 12), fill="x", expand=True)

        quick = self._card(self.content, "أوامر جاهزة", "الأزرار والأوامر المكتوبة تعمل مباشرة.")
        buttons = [
            ("افتح كروم", "افتح كروم"), ("افتح يوتيوب", "افتح يوتيوب"),
            ("افتح الملفات", "افتح الملفات"), ("افتح المفكرة", "افتح المفكرة"),
            ("افتح الحاسبة", "افتح الحاسبة"), ("ارفع الصوت", "ارفع الصوت"),
            ("خفض الصوت", "خفض الصوت"), ("اكتم الصوت", "اكتم الصوت"),
        ]
        grid = tk.Frame(quick, bg=PANEL)
        grid.pack(fill="x", pady=(12, 0))
        for index, (label, command) in enumerate(buttons):
            button = self._button(grid, label, lambda c=command: self._run_quick(c), small=True)
            button.grid(row=index // 4, column=3 - (index % 4), padx=5, pady=5, sticky="ew")
        for col in range(4):
            grid.grid_columnconfigure(col, weight=1)

        self.status = tk.Label(self.content, text="جاهز.", bg=BG, fg=ACCENT,
                               font=("Segoe UI", 10), anchor="e", justify="right")
        self.status.pack(fill="x", pady=(2, 0))

    def _set_voice_status(self, text: str, color: str | None = None) -> None:
        self.voice_status_text = text
        if self.voice_label is not None and self.voice_label.winfo_exists():
            self.voice_label.configure(text=text, fg=color or (ACCENT if self.voice_active else MUTED))
        if hasattr(self, "status") and self.status.winfo_exists():
            self.status.configure(text=text, fg=color or (ACCENT if self.voice_active else MUTED))

    def _refresh_voice_controls(self) -> None:
        if self.voice_button is not None and self.voice_button.winfo_exists():
            self.voice_button.configure(
                text="إيقاف الاستماع" if self.voice_active else "تشغيل الاستماع",
                bg=ACCENT if self.voice_active else PANEL_2,
                fg="#0b1715" if self.voice_active else TEXT,
            )
        if self.voice_label is not None and self.voice_label.winfo_exists():
            self.voice_label.configure(
                text=self.voice_status_text,
                fg=ACCENT if self.voice_active else MUTED,
            )

    def toggle_voice(self) -> None:
        if self.voice_listener is not None and self.voice_listener.is_running:
            self.voice_listener.stop()
            self.voice_active = False
            self.voice_status_text = "تم إيقاف الاستماع."
            self._refresh_voice_controls()
            self._set_voice_status(self.voice_status_text, MUTED)
            return

        self.voice_listener = ArabicWakeListener(
            on_event=lambda kind, *values: self.voice_events.put((kind, *values))
        )
        self.voice_active = True
        self.voice_busy = False
        self.voice_status_text = "جاري تجهيز المايك ونموذج الاستماع..."
        self._refresh_voice_controls()
        self._set_voice_status(self.voice_status_text, WARN)
        self.voice_listener.start()

    def _poll_voice_events(self) -> None:
        try:
            while True:
                event = self.voice_events.get_nowait()
                kind = event[0]
                if kind == "status":
                    self._set_voice_status(str(event[1]))
                elif kind in {"download_progress", "qwen_download_progress"}:
                    done, total = int(event[1]), int(event[2])
                    if total:
                        percent = int(done * 100 / total)
                        model_label = "نموذج الصوت العربي" if kind == "download_progress" else "نموذج الذكاء المحلي"
                        self._set_voice_status(f"تحميل {model_label}: {percent}%")
                elif kind == "command":
                    command = str(event[1]).strip()
                    if command:
                        self._set_voice_status(f"سمعت أمرك: {command}. جاري فهمه...")
                        if not self.voice_busy:
                            self.voice_busy = True
                            threading.Thread(target=self._interpret_voice_command, args=(command,), daemon=True).start()
                elif kind == "voice_result":
                    command, result = event[1], event[2]
                    self._execute_voice_result(command, result)
                    self.voice_busy = False
                elif kind == "voice_error":
                    self.voice_busy = False
                    self._set_voice_status(f"تعذر فهم الأمر: {event[1]}", WARN)
                elif kind == "error":
                    self.voice_active = False
                    self.voice_busy = False
                    self._set_voice_status(f"تعذر تشغيل الاستماع: {event[1]}", WARN)
                    self._refresh_voice_controls()
        except queue.Empty:
            pass

        if self.root.winfo_exists():
            self.root.after(150, self._poll_voice_events)

    def _interpret_voice_command(self, command: str) -> None:
        started_here = False
        try:
            saved_model_path = load_settings().get("model_path")
            model_path = Path(saved_model_path) if saved_model_path else self.model_engine.default_model_path()
            if not model_path.is_file():
                self.voice_events.put(("status", "نموذج Qwen غير موجود. جاري تنزيله أول مرة..."))
                model_path = self.model_engine.download_model(
                    lambda done, total: self.voice_events.put(("qwen_download_progress", done, total))
                )
            if not self.model_engine.is_running():
                self.model_engine.start(model_path)
                started_here = True
            result = self.model_engine.complete(command, system_prompt=QUICK_VOICE_PROMPT)
            self.voice_events.put(("voice_result", command, result))
        except Exception as exc:
            self.voice_events.put(("voice_error", str(exc)))
        finally:
            if started_here:
                self.model_engine.stop()
            if self.voice_listener is not None:
                self.voice_listener.resume()

    def _execute_voice_result(self, command: str, result: dict) -> None:
        messages: list[str] = []
        actions = result.get("actions", []) if isinstance(result, dict) else []
        for action in (actions[:3] if isinstance(actions, list) else []):
            ok, message = self._execute_voice_action(action)
            messages.append(("تم" if ok else "تعذر") + ": " + message)
            log_action(command, ok, message)

        reply = str(result.get("reply", "")).strip() if isinstance(result, dict) else ""
        if messages:
            reply = (reply + " | " if reply else "") + " ؛ ".join(messages)
        self._set_voice_status(reply or "وصلني الأمر، لكن لم أستطع تحويله إلى إجراء معروف.", ACCENT if messages else WARN)

    def _execute_voice_action(self, action: dict) -> tuple[bool, str]:
        if not isinstance(action, dict):
            return False, "إجراء غير مفهوم."
        kind = action.get("type")
        if kind == "open_app":
            name = str(action.get("name", "")).strip().lower()
            arabic_name = VOICE_APPS.get(name)
            if not arabic_name:
                return False, "اسم البرنامج غير مسموح."
            return self.router.execute("افتح " + arabic_name)
        if kind == "open_website":
            site = str(action.get("site", "")).strip().lower()
            url = VOICE_URLS.get(site)
            if not url:
                return False, "الموقع غير موجود في القائمة المسموحة."
            webbrowser.open(url)
            return True, "فتحت " + site
        if kind == "search_web":
            query = str(action.get("query", "")).strip()
            if not query or len(query) > 300:
                return False, "عبارة البحث غير صالحة."
            return self.router.execute("ابحث عن " + query)
        if kind == "volume":
            direction = str(action.get("direction", "")).lower()
            command = {"up": "ارفع الصوت", "down": "خفض الصوت", "mute": "اكتم الصوت"}.get(direction)
            if not command:
                return False, "اتجاه الصوت غير معروف."
            return self.router.execute(command)
        if kind == "open_folder":
            folder = str(action.get("folder", "")).lower()
            path = VOICE_FOLDERS.get(folder)
            if path is None or not path.exists():
                return False, "المجلد غير موجود."
            try:
                os.startfile(str(path))
                return True, "فتحت المجلد."
            except OSError as exc:
                return False, f"تعذر فتح المجلد: {exc}"
        return False, "الإجراء غير متاح في التحكم السريع."

    def _run_quick(self, command: str) -> None:
        self.command_var.set(command)
        self.run_command()

    def run_command(self) -> None:
        command = self.command_var.get().strip()
        ok, message = self.router.execute(command)
        log_action(command, ok, message)
        self.status.configure(text=message, fg=ACCENT if ok else WARN)

    def _advanced_page(self) -> None:
        self._card(self.content, "المهام المتقدمة", "هذه الصفحة مخصصة للمهام متعددة الخطوات ومتابعة ما يحدث على الشاشة.")
        info = self._card(self.content, "حالة المحرك المحلي")
        tk.Label(info, text="العقل المحلي متاح من لوحة المهام المتقدمة، ويعمل على المعالج دون خدمة سحابية.",
                 bg=PANEL, fg=WARN, font=("Segoe UI", 11, "bold"), anchor="e", justify="right").pack(fill="x", pady=(10, 5))
        tk.Label(info,
                 text="يمكنك تشغيل نموذج GGUF محلي وتحليل المهمة ثم مراجعة الخطة قبل تنفيذها. قراءة الواجهة تتم عبر Windows UI Automation، ولن تُنفذ أوامر نظام حرة.",
                 bg=PANEL, fg=MUTED, font=("Segoe UI", 10), anchor="e", justify="right", wraplength=820).pack(fill="x")
        self._button(info, "فتح لوحة المهام المحلية", lambda: AdvancedWindow(self.root, engine=self.model_engine), small=True).pack(anchor="e", pady=(14, 0))

    def _history_page(self) -> None:
        self._card(self.content, "سجل النشاط", "يعرض الأوامر التي نفذها أبو حميد ونتيجتها. السجل محفوظ على جهازك فقط.")
        frame = tk.Frame(self.content, bg=PANEL, padx=8, pady=8)
        frame.pack(fill="both", expand=True)
        tree = ttk.Treeview(frame, columns=("time", "command", "result"), show="headings")
        tree.heading("time", text="الوقت")
        tree.heading("command", text="الأمر")
        tree.heading("result", text="النتيجة")
        tree.column("time", width=190, anchor="center")
        tree.column("command", width=220, anchor="e")
        tree.column("result", width=420, anchor="e")
        tree.pack(fill="both", expand=True)
        for item in recent_actions():
            stamp = str(item.get("time", ""))[:19].replace("T", " ")
            result = "نجح" if item.get("success") else "لم ينفذ"
            tree.insert("", "end", values=(stamp, item.get("command", ""), f"{result}: {item.get('message', '')}"))

    def _settings_page(self) -> None:
        card = self._card(self.content, "الإعدادات", "تُحفظ الإعدادات في ملفك الشخصي ولا تُحذف عند تحديث ملفات البرنامج.")
        tk.Label(card, text="مسار ملف النموذج المحلي (GGUF)", bg=PANEL, fg=TEXT,
                 font=("Segoe UI", 10), anchor="e").pack(fill="x", pady=(14, 6))
        model_row = tk.Frame(card, bg=PANEL)
        model_row.pack(fill="x")
        self.model_var = tk.StringVar(value=self.settings.get("model_path", ""))
        tk.Entry(model_row, textvariable=self.model_var, justify="left", bg="#0f1922", fg=TEXT,
                 insertbackground=TEXT, relief="flat", font=("Segoe UI", 9)).pack(side="right", fill="x", expand=True, ipady=9)
        self._button(model_row, "اختيار ملف", self._browse_model, small=True).pack(side="left", padx=(0, 8))

        tk.Label(card, text="مسار llama-server.exe (اختياري)", bg=PANEL, fg=TEXT,
                 font=("Segoe UI", 10), anchor="e").pack(fill="x", pady=(18, 6))
        server_row = tk.Frame(card, bg=PANEL)
        server_row.pack(fill="x")
        self.server_var = tk.StringVar(value=self.settings.get("llama_server_path", ""))
        tk.Entry(server_row, textvariable=self.server_var, justify="left", bg="#0f1922", fg=TEXT,
                 insertbackground=TEXT, relief="flat", font=("Segoe UI", 9)).pack(side="right", fill="x", expand=True, ipady=9)
        self._button(server_row, "اختيار ملف", self._browse_server, small=True).pack(side="left", padx=(0, 8))

        self._button(card, "حفظ الإعدادات", self._save_settings, accent=True).pack(anchor="e", pady=(20, 0))
        tk.Label(self.content,
                 text="يمكنك تحديد مسارات مخصصة للنموذج ومحرك llama.cpp. اترك مسار المحرك فارغاً لاستخدام النسخة المرفقة مع التطبيق.",
                 bg=BG, fg=MUTED, font=("Segoe UI", 9), wraplength=820,
                 justify="right", anchor="e").pack(fill="x", pady=8)

    def _browse_model(self) -> None:
        path = filedialog.askopenfilename(title="اختر نموذج GGUF",
                                          filetypes=[("GGUF model", "*.gguf"), ("All files", "*.*")])
        if path:
            self.model_var.set(path)

    def _browse_server(self) -> None:
        path = filedialog.askopenfilename(title="اختر llama-server.exe",
                                          filetypes=[("Windows executable", "*.exe"), ("All files", "*.*")])
        if path:
            self.server_var.set(path)

    def _save_settings(self) -> None:
        self.settings["model_path"] = self.model_var.get().strip()
        self.settings["llama_server_path"] = self.server_var.get().strip()
        save_settings(self.settings)
        messagebox.showinfo(APP_NAME, "تم حفظ الإعدادات محلياً.")

    def close_app(self) -> None:
        if self.voice_listener is not None:
            self.voice_listener.stop()
        self.model_engine.stop()
        self.root.destroy()


def main() -> None:
    if os.name == "nt":
        try:
            import ctypes
            ctypes.windll.shcore.SetProcessDpiAwareness(1)
        except Exception:
            pass
    root = tk.Tk()
    AbuHumaidApp(root)
    root.mainloop()


if __name__ == "__main__":
    main()
