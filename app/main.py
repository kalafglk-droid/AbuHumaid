from __future__ import annotations

import os
import tkinter as tk
from tkinter import filedialog, messagebox, ttk

from core.commands import CommandRouter
from core.storage import load_settings, log_action, recent_actions, save_settings
from core.advanced_window import AdvancedWindow

APP_NAME = "أبو حميد"
VERSION = "0.2.0"
BG = "#101820"
PANEL = "#18232e"
PANEL_2 = "#202e3b"
TEXT = "#f2f5f7"
MUTED = "#aab8c4"
ACCENT = "#58c4a3"
WARN = "#e7b96b"


class AbuHumaidApp:
    def __init__(self, root: tk.Tk) -> None:
        self.root = root
        self.router = CommandRouter()
        self.settings = load_settings()
        self._configure_window()
        self._build_shell()
        self.show_page("quick")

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
        tk.Label(footer, text="يعمل محلياً، ولا يتصل بمستودعات GitHub", bg=BG, fg=MUTED, font=("Segoe UI", 9)).pack(side="left")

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
        card = self._card(self.content, "وش تبي أسوي؟", "اكتب أمراً بسيطاً. الأوامر السريعة لا تحتاج نموذج ذكاء اصطناعي.")
        row = tk.Frame(card, bg=PANEL)
        row.pack(fill="x", pady=(14, 0))
        self.command_var = tk.StringVar()
        entry = tk.Entry(row, textvariable=self.command_var, justify="right", bg="#0f1922", fg=TEXT,
                         insertbackground=TEXT, relief="flat", font=("Segoe UI", 12), bd=0)
        entry.pack(side="right", fill="x", expand=True, ipady=12, padx=(10, 0))
        entry.bind("<Return>", lambda _event: self.run_command())
        self._button(row, "نفّذ", self.run_command, accent=True).pack(side="left")
        entry.focus_set()

        quick = self._card(self.content, "أوامر جاهزة", "اختر أمراً للتجربة.")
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

        self.status = tk.Label(self.content, text="جاهز. اكتب أمراً أو اختر أحد الأزرار.", bg=BG, fg=ACCENT,
                               font=("Segoe UI", 10), anchor="e", justify="right")
        self.status.pack(fill="x", pady=(2, 0))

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
        tk.Label(info, text="محرك الذكاء الاصطناعي المحلي غير مفعّل في هذه النسخة الأولى.",
                 bg=PANEL, fg=WARN, font=("Segoe UI", 11, "bold"), anchor="e", justify="right").pack(fill="x", pady=(10, 5))
        tk.Label(info,
                 text="لن أرسل أوامرك إلى خدمة سحابية. المرحلة التالية هي ربط نموذج GGUF صغير عبر llama.cpp، ثم إضافة مراقبة واجهات Windows UI Automation. لن يتم تفعيل تنفيذ حر لأوامر النظام.",
                 bg=PANEL, fg=MUTED, font=("Segoe UI", 10), anchor="e", justify="right", wraplength=820).pack(fill="x")
        self._button(info, "فتح لوحة المهام المحلية", lambda: AdvancedWindow(self.root), small=True).pack(anchor="e", pady=(14, 0))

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
                 text="ملاحظة: إدخال المسارات الآن يحفظها فقط. تشغيل النموذج وربطه بالمهام المتقدمة سيضاف بعد اختبار توافقه وأدائه على جهازك.",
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
