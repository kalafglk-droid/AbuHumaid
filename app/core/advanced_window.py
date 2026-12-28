"""Advanced local task window for Abu Humaid."""
from __future__ import annotations
import os
import queue
import threading
import tkinter as tk
import webbrowser
from pathlib import Path
from tkinter import messagebox, ttk

from core.commands import CommandRouter
from core.local_model import LocalModelEngine
from core.screen_reader import click_element, read_window, type_into_focused_field
from core.storage import load_settings, log_action, save_settings

BG, PANEL, PANEL2 = "#101820", "#18232e", "#202e3b"
TEXT, MUTED, GREEN, WARN = "#f2f5f7", "#aab8c4", "#58c4a3", "#e7b96b"
URLS = {
    "youtube": "https://www.youtube.com",
    "google": "https://www.google.com",
    "gmail": "https://mail.google.com",
    "twitch": "https://www.twitch.tv",
    "spotify": "https://open.spotify.com",
}
FOLDERS = {
    "downloads": Path.home() / "Downloads",
    "desktop": Path.home() / "Desktop",
    "documents": Path.home() / "Documents",
}

class AdvancedWindow:
    def __init__(self, parent, engine=None):
        self.win = tk.Toplevel(parent)
        self.win.title("أبو حميد | المهام المتقدمة")
        self.win.geometry("880x680")
        self.win.minsize(760, 560)
        self.win.configure(bg=BG)
        self.owns_engine = engine is None
        self.engine, self.router = engine or LocalModelEngine(), CommandRouter()
        self.events, self.pending, self.target_hwnd = queue.Queue(), [], None
        self.busy, self.settings = False, load_settings()
        self._ui()
        self.win.protocol("WM_DELETE_WINDOW", self.close)
        self.win.bind("<Destroy>", self._on_destroy)
        self.win.after(200, self._poll)

    def _button(self, parent, label, command, accent=False):
        return tk.Button(
            parent, text=label, command=command, bg=GREEN if accent else PANEL2,
            fg="#0b1715" if accent else TEXT,
            activebackground="#78d8ba" if accent else "#2c4051",
            activeforeground=TEXT, relief="flat", bd=0, padx=12, pady=8,
            cursor="hand2", font=("Segoe UI", 9, "bold")
        )

    def _ui(self):
        tk.Label(self.win, text="العقل المحلي والمهام المتقدمة", bg=BG, fg=TEXT,
                 font=("Segoe UI", 18, "bold"), anchor="e").pack(fill="x", padx=22, pady=(18, 4))
        tk.Label(self.win, text="النموذج يعمل على جهازك. قراءة الشاشة تتم عبر Windows UI Automation دون screenshots.",
                 bg=BG, fg=MUTED, font=("Segoe UI", 9), anchor="e").pack(fill="x", padx=22)
        panel = tk.Frame(self.win, bg=PANEL, padx=16, pady=14)
        panel.pack(fill="x", padx=20, pady=14)
        self.status = tk.Label(panel, text="العقل متوقف", bg=PANEL, fg=WARN,
                               font=("Segoe UI", 10, "bold"), anchor="e")
        self.status.pack(fill="x")
        row = tk.Frame(panel, bg=PANEL)
        row.pack(fill="x", pady=(10, 4))
        self._button(row, "تنزيل النموذج 484MB", self.download).pack(side="right", padx=(0, 7))
        self._button(row, "تشغيل العقل", self.start, True).pack(side="right", padx=(0, 7))
        self._button(row, "إيقاف العقل", self.stop).pack(side="right")
        self.bar = ttk.Progressbar(panel, mode="determinate", maximum=100)
        self.bar.pack(fill="x", pady=(8, 3))
        self.path_label = tk.Label(
            panel, text=str(self.settings.get("model_path") or self.engine.default_model_path()),
            bg=PANEL, fg=MUTED, font=("Segoe UI", 8), anchor="e", wraplength=820
        )
        self.path_label.pack(fill="x")

        task = tk.Frame(self.win, bg=PANEL, padx=16, pady=14)
        task.pack(fill="both", expand=True, padx=20, pady=(0, 14))
        tk.Label(task, text="المهمة", bg=PANEL, fg=TEXT,
                 font=("Segoe UI", 11, "bold"), anchor="e").pack(fill="x")
        self.task = tk.Entry(task, justify="right", bg="#0f1922", fg=TEXT,
                             insertbackground=TEXT, relief="flat", font=("Segoe UI", 11))
        self.task.pack(fill="x", ipady=10, pady=(8, 8))
        self.task.bind("<Return>", lambda _event: self.prepare())
        row2 = tk.Frame(task, bg=PANEL)
        row2.pack(fill="x")
        self._button(row2, "حلّل الطلب", self.prepare, True).pack(side="right")
        self._button(row2, "اعتمد ونفّذ الخطة", self.execute).pack(side="right", padx=(0, 8))
        self.output = tk.Text(task, height=17, wrap="word", bg="#0f1922", fg=TEXT,
                              insertbackground=TEXT, relief="flat", font=("Segoe UI", 9), padx=10, pady=8)
        self.output.pack(fill="both", expand=True, pady=(10, 0))
        self._write("نزّل النموذج أولاً، ثم شغّل العقل. عند تحليل المهمة ستظهر الخطة هنا قبل تنفيذ أي إجراء.")

    def _write(self, value):
        self.output.configure(state="normal")
        self.output.delete("1.0", "end")
        self.output.insert("1.0", value)
        self.output.configure(state="disabled")

    def download(self):
        if self.busy:
            return
        self.busy = True
        self.status.configure(text="جاري تنزيل النموذج من Hugging Face (مرة واحدة)...", fg=WARN)
        def work():
            try:
                path = self.engine.download_model(
                    lambda done, total: self.events.put(("progress", done, total))
                )
                self.events.put(("downloaded", str(path)))
            except Exception as exc:
                self.events.put(("error", str(exc)))
        threading.Thread(target=work, daemon=True).start()

    def start(self):
        if self.busy:
            return
        model = str(self.settings.get("model_path") or self.engine.default_model_path())
        server = self.settings.get("llama_server_path") or None
        self.busy = True
        self.status.configure(text="جاري تشغيل النموذج على المعالج...", fg=WARN)
        def work():
            try:
                self.engine.start(model, server, status=lambda msg: self.events.put(("status", msg)))
                self.events.put(("ready", "العقل المحلي جاهز."))
            except Exception as exc:
                self.events.put(("error", str(exc)))
        threading.Thread(target=work, daemon=True).start()

    def stop(self):
        self.engine.stop()
        self.busy = False
        self.status.configure(text="العقل متوقف.", fg=WARN)

    def prepare(self):
        request = self.task.get().strip()
        if not request:
            return
        if not self.engine.is_running():
            self._write("شغّل العقل المحلي أولاً. إذا لم يكن النموذج موجوداً، نزّله من الزر أعلاه.")
            return
        if self.busy:
            return
        self.busy, self.pending = True, []
        self._write("أقرأ عناصر النافذة وأحلل الطلب محلياً...")
        def work():
            try:
                context, hwnd = read_window()
                result = self.engine.complete(request, context)
                self.events.put(("plan", result, hwnd))
            except Exception as exc:
                self.events.put(("error", str(exc)))
        threading.Thread(target=work, daemon=True).start()

    def execute(self):
        if not self.pending:
            messagebox.showinfo("أبو حميد", "لا توجد خطة جاهزة.")
            return
        if not messagebox.askyesno("أبو حميد", "هل تعتمد الخطوات المعروضة وتسمح بتنفيذها؟"):
            return
        lines = []
        for index, action in enumerate(self.pending, 1):
            ok, result = self._run_action(action)
            lines.append(f"{index}. {'نجح' if ok else 'لم ينفذ'}: {result}")
            log_action(str(action), ok, result)
        self.pending = []
        self._write("نتيجة التنفيذ:\n" + "\n".join(lines))

    def _run_action(self, action):
        if not isinstance(action, dict):
            return False, "خطوة غير مفهومة."
        kind = action.get("type")
        if kind == "open_app":
            allowed = {
                "chrome": "كروم", "firefox": "فايرفوكس", "steam": "ستيم",
                "discord": "ديسكورد", "notepad": "المفكرة",
                "calculator": "الحاسبة", "explorer": "الملفات"
            }
            name = str(action.get("name", "")).lower()
            return self.router.execute("افتح " + allowed[name]) if name in allowed else (False, "برنامج غير مسموح.")
        if kind == "open_website":
            site = str(action.get("site", "")).lower()
            if site not in URLS:
                return False, "موقع غير مسموح."
            webbrowser.open(URLS[site])
            return True, "تم فتح " + site
        if kind == "search_web":
            query = str(action.get("query", "")).strip()
            if not query or len(query) > 300:
                return False, "عبارة بحث غير صالحة."
            return self.router.execute("ابحث عن " + query)
        if kind == "volume":
            command = {"up": "ارفع الصوت", "down": "خفض الصوت", "mute": "اكتم الصوت"}.get(action.get("direction"))
            return self.router.execute(command) if command else (False, "اتجاه غير معروف.")
        if kind == "open_folder":
            folder = str(action.get("folder", "")).lower()
            path = FOLDERS.get(folder)
            if not path or not path.exists():
                return False, "مجلد غير موجود."
            os.startfile(str(path))
            return True, "تم فتح " + folder
        if kind == "click_element":
            if not self.target_hwnd:
                return False, "لا توجد نافذة مستهدفة. حلّل المهمة مجدداً."
            name = str(action.get("name", ""))
            ok, result, needs = click_element(self.target_hwnd, name)
            if needs:
                if not messagebox.askyesno("تأكيد إجراء حساس", result + "\nهل توافق على الضغط؟"):
                    return False, "ألغيت العملية."
                ok, result, _ = click_element(self.target_hwnd, name, allow_sensitive=True)
            return ok, result
        if kind == "type_text":
            if not self.target_hwnd:
                return False, "لا توجد نافذة مستهدفة."
            return type_into_focused_field(self.target_hwnd, str(action.get("text", "")))
        return False, "الإجراء غير مسموح."

    def _poll(self):
        try:
            while True:
                event = self.events.get_nowait()
                kind = event[0]
                if kind == "progress":
                    done, total = event[1], event[2]
                    percent = int(done * 100 / total) if total else 0
                    self.bar.configure(value=percent)
                    self.path_label.configure(text=f"التنزيل: {done/1024**2:.0f} / {total/1024**2:.0f} MB")
                elif kind == "downloaded":
                    self.busy = False
                    self.settings["model_path"] = event[1]
                    save_settings(self.settings)
                    self.status.configure(text="اكتمل تنزيل النموذج والتحقق منه. شغّل العقل الآن.", fg=GREEN)
                    self.path_label.configure(text=event[1])
                    self.bar.configure(value=100)
                elif kind == "status":
                    self.status.configure(text=event[1], fg=WARN)
                elif kind == "ready":
                    self.busy = False
                    self.status.configure(text=event[1], fg=GREEN)
                elif kind == "plan":
                    self.busy = False
                    result, self.target_hwnd = event[1], event[2]
                    self.pending = result.get("actions", [])
                    lines = [result.get("reply", "")]
                    if self.pending:
                        lines.append("\nالخطوات المقترحة:")
                        lines.extend(f"{i}. {action}" for i, action in enumerate(self.pending, 1))
                        lines.append("\nراجع الخطة ثم اضغط «اعتمد ونفّذ الخطة».")
                    else:
                        lines.append("\nلم يقترح النموذج إجراءً.")
                    self._write("\n".join(lines))
                elif kind == "error":
                    self.busy = False
                    self.status.configure(text="توقفت العملية.", fg=WARN)
                    self._write(event[1])
        except queue.Empty:
            pass
        if self.win.winfo_exists():
            self.win.after(200, self._poll)

    def _on_destroy(self, event):
        if event.widget is self.win and self.owns_engine:
            self.engine.stop()

    def close(self):
        if self.owns_engine:
            self.engine.stop()
        self.win.destroy()
