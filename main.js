'use strict';

const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

let mainWindow;
let dataDirectory;

function ensureDirectory(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function resolveDataDirectory() {
  const override = process.env.ABU_HUMAID_DATA_DIR;
  const candidates = [];
  if (override) candidates.push(path.resolve(override));
  if (process.platform === 'win32') candidates.push(path.join('D:\\', 'AbuHumaid'));
  candidates.push(path.join(app.getPath('userData'), 'data'));

  for (const candidate of candidates) {
    try {
      ensureDirectory(candidate);
      fs.accessSync(candidate, fs.constants.R_OK | fs.constants.W_OK);
      for (const child of ['models', 'conversations', 'attachments', 'logs']) {
        ensureDirectory(path.join(candidate, child));
      }
      return candidate;
    } catch {
      // Try the next location. The Electron user-data directory is the fallback.
    }
  }
  throw new Error('تعذر العثور على مجلد صالح لحفظ بيانات أبو حميد.');
}

function readJson(filePath, fallback) {
  try { return JSON.parse(fs.readFileSync(filePath, 'utf8')); }
  catch { return fallback; }
}

function writeJson(filePath, value) {
  const tempPath = filePath + '.tmp';
  fs.writeFileSync(tempPath, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(tempPath, filePath);
}

function settingsPath() { return path.join(dataDirectory, 'settings.json'); }
function historyPath() { return path.join(dataDirectory, 'conversations.json'); }

function defaultSettings() {
  return {
    model: { baseUrl: 'http://127.0.0.1:1234/v1', name: 'local-model', temperature: 0.7 },
    speech: { speakReplies: false, locale: 'ar-JO' },
    appearance: { theme: 'dark', sidebarCollapsed: false }
  };
}

function isLoopbackUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    return parsed.protocol === 'http:' &&
      (host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]');
  } catch { return false; }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1260, height: 820, minWidth: 920, minHeight: 640,
    backgroundColor: '#101114', title: 'أبو حميد', show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true
    }
  });
  mainWindow.loadFile(path.join(__dirname, 'src', 'index.html'));
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('closed', () => { mainWindow = null; });
}

app.whenReady().then(() => {
  dataDirectory = resolveDataDirectory();

  ipcMain.handle('app:get-info', () => ({
    version: app.getVersion(), dataDirectory, platform: process.platform
  }));
  ipcMain.handle('settings:get', () => readJson(settingsPath(), defaultSettings()));
  ipcMain.handle('settings:save', (_event, partial) => {
    const current = readJson(settingsPath(), defaultSettings());
    const next = {
      ...current, ...partial,
      model: { ...current.model, ...(partial && partial.model ? partial.model : {}) },
      speech: { ...current.speech, ...(partial && partial.speech ? partial.speech : {}) },
      appearance: { ...current.appearance, ...(partial && partial.appearance ? partial.appearance : {}) }
    };
    if (next.model.baseUrl && !isLoopbackUrl(next.model.baseUrl)) {
      throw new Error('عنوان النموذج يجب أن يكون محلياً على هذا الجهاز (127.0.0.1 أو localhost).');
    }
    writeJson(settingsPath(), next);
    return next;
  });
  ipcMain.handle('history:get', () => readJson(historyPath(), { threads: [], activeThreadId: null }));
  ipcMain.handle('history:save', (_event, history) => {
    if (!history || !Array.isArray(history.threads)) throw new Error('بيانات المحادثات غير صالحة.');
    writeJson(historyPath(), history);
    return true;
  });

  ipcMain.handle('files:pick', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'إرفاق ملفات إلى أبو حميد',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'صور وملفات نصية', extensions: ['png', 'jpg', 'jpeg', 'webp', 'txt', 'md', 'json', 'csv', 'log'] },
        { name: 'كل الملفات', extensions: ['*'] }
      ]
    });
    if (result.canceled) return [];
    const output = [];
    for (const filePath of result.filePaths.slice(0, 8)) {
      try {
        const stat = fs.statSync(filePath);
        if (!stat.isFile() || stat.size > 8 * 1024 * 1024) continue;
        const name = path.basename(filePath);
        const ext = path.extname(name).toLowerCase();
        const imageTypes = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };
        const textTypes = new Set(['.txt', '.md', '.json', '.csv', '.log']);
        if (imageTypes[ext]) {
          const data = fs.readFileSync(filePath).toString('base64');
          output.push({ name, size: stat.size, kind: 'image', dataUrl: 'data:' + imageTypes[ext] + ';base64,' + data });
        } else if (textTypes.has(ext)) {
          output.push({ name, size: stat.size, kind: 'text', text: fs.readFileSync(filePath, 'utf8').slice(0, 120000) });
        } else {
          output.push({ name, size: stat.size, kind: 'unsupported' });
        }
      } catch { /* Skip unreadable files without aborting the selection. */ }
    }
    return output;
  });

  ipcMain.handle('model:chat', async (_event, payload) => {
    const settings = readJson(settingsPath(), defaultSettings());
    const baseUrl = String(settings.model.baseUrl || '').replace(/\\/+$/, '');
    if (!isLoopbackUrl(baseUrl)) throw new Error('رفض الاتصال: عنوان النموذج ليس محلياً.');
    if (!payload || !Array.isArray(payload.messages)) throw new Error('صيغة المحادثة غير صحيحة.');
    const messages = payload.messages.map((m) => ({ role: m.role, content: m.content }));
    const extraText = [];
    const images = [];
    for (const item of (payload.attachments || [])) {
      if (item.kind === 'text' && typeof item.text === 'string') {
        extraText.push('\\n\\n[ملف مرفق: ' + item.name + ']\\n' + item.text);
      } else if (item.kind === 'image' && typeof item.dataUrl === 'string') {
        images.push({ type: 'image_url', image_url: { url: item.dataUrl } });
      }
    }
    const lastUserIndex = messages.map((m) => m.role).lastIndexOf('user');
    if (lastUserIndex >= 0 && (extraText.length || images.length)) {
      const textPart = String(messages[lastUserIndex].content || '') + extraText.join('');
      messages[lastUserIndex].content = images.length
        ? [{ type: 'text', text: textPart }, ...images] : textPart;
    }
    if (!messages.some((m) => m.role === 'system')) {
      messages.unshift({
        role: 'system',
        content: 'أنت أبو حميد. أنت المساعد نفسه الذي يتحدث معه المستخدم، ولست وسيطاً أو شخصية تنقل الطلبات إلى مساعد آخر. تحدث بالعربية بلهجة طبيعية قريبة من الأردنية عندما يناسب السياق. كن مباشراً، ولا تدّع تنفيذ أي إجراء لم تنفذه فعلاً. لا تنفذ أوامر نظام عشوائية أو غير آمنة.'
      });
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 180000);
    try {
      const response = await fetch(baseUrl + '/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: settings.model.name || 'local-model',
          messages,
          temperature: Number(settings.model.temperature ?? 0.7),
          stream: false
        }),
        signal: controller.signal
      });
      const raw = await response.text();
      if (!response.ok) throw new Error('خادم النموذج أعاد ' + response.status + ': ' + raw.slice(0, 500));
      let data;
      try { data = JSON.parse(raw); } catch { throw new Error('استجابة خادم النموذج ليست JSON صالحاً.'); }
      const content = data && data.choices && data.choices[0] && data.choices[0].message
        ? data.choices[0].message.content : null;
      if (typeof content === 'string') return { content };
      if (Array.isArray(content)) return { content: content.map((p) => p.text || '').join('\\n') };
      throw new Error('النموذج لم يرجع نصاً قابلاً للعرض.');
    } catch (error) {
      if (error.name === 'AbortError') throw new Error('انتهت مهلة انتظار النموذج المحلي.');
      throw error;
    } finally { clearTimeout(timeout); }
  });

  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
}).catch((error) => {
  dialog.showErrorBox('تعذر تشغيل أبو حميد', error.message || String(error));
  app.quit();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
