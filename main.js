'use strict';

const { app, BrowserWindow, ipcMain, dialog, shell, desktopCapturer, session, screen, Menu } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn, execFile } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { NsisUpdater } = require('electron-updater');

let mainWindow;
let dataDirectory;
let voiceProcess = null;
let modelProcess = null;
let modelProcessError = null;
let selectedDisplaySourceId = null;
let cachedDisplaySourceIds = new Set();
let updateManager = null;
let updateAvailable = false;
let updateDownloaded = false;

function emitUpdateEvent(payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('updates:event', payload);
  }
}

function configureUpdateManager() {
  if (!app.isPackaged) throw new Error('التحقق من التحديثات متاح في النسخة المثبتة فقط.');
  if (updateManager) return updateManager;

  const manager = new NsisUpdater();
  manager.autoDownload = false;
  manager.autoInstallOnAppQuit = false;
  manager.allowDowngrade = false;
  manager.on('checking-for-update', () => emitUpdateEvent({
    event: 'checking', message: 'أتحقق من وجود إصدار جديد على GitHub...'
  }));
  manager.on('update-available', (info) => {
    updateAvailable = true;
    updateDownloaded = false;
    emitUpdateEvent({
      event: 'available', version: info.version,
      releaseNotes: typeof info.releaseNotes === 'string' ? info.releaseNotes : '',
      message: 'يتوفر إصدار جديد: ' + info.version
    });
  });
  manager.on('update-not-available', (info) => {
    updateAvailable = false;
    updateDownloaded = false;
    emitUpdateEvent({ event: 'not-available', version: info.version, message: 'أنت تستخدم أحدث إصدار.' });
  });
  manager.on('download-progress', (progress) => emitUpdateEvent({
    event: 'progress', percent: Number(progress.percent || 0),
    transferred: Number(progress.transferred || 0), total: Number(progress.total || 0),
    bytesPerSecond: Number(progress.bytesPerSecond || 0),
    message: 'تنزيل التحديث ' + Math.floor(progress.percent || 0) + '%'
  }));
  manager.on('update-downloaded', (info) => {
    updateDownloaded = true;
    emitUpdateEvent({ event: 'downloaded', version: info.version, message: 'اكتمل تنزيل التحديث. أعد تشغيل أبو حميد لتطبيقه.' });
  });
  manager.on('error', (error) => emitUpdateEvent({
    event: 'error', message: 'تعذر تحديث أبو حميد: ' + String(error?.message || error).slice(0, 500)
  }));
  updateManager = manager;
  return manager;
}

function ensureDirectory(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function resolveDataDirectory() {
  const override = process.env.ABU_HUMAID_DATA_DIR;
  const candidates = [];
  if (override) candidates.push(path.resolve(override));
  if (process.platform === 'win32') candidates.push(path.join('D:\\', 'AbuHumaidData'));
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
function memoryPath() { return path.join(dataDirectory, 'memory.json'); }
function readMemoryStore() { return readJson(memoryPath(), { items: [] }); }


function currentPerformanceMode(settings = readJson(settingsPath(), defaultSettings())) {
  const mode = settings?.performance?.mode;
  return ['gaming', 'balanced', 'work'].includes(mode) ? mode : 'balanced';
}

function stopModelServer() {
  const current = modelProcess;
  if (!current) return { stopped: true, wasRunning: false };
  modelProcess = null;
  modelProcessError = null;
  try { current.kill(); } catch {}
  emitModelEvent({ event: 'status', status: 'stopped', message: 'تم إيقاف نموذج اللغة لتحرير الذاكرة' });
  return { stopped: true, wasRunning: true };
}

function defaultSettings() {
  return {
    model: { baseUrl: 'http://127.0.0.1:1234/v1', name: 'AbuHumaid', temperature: 0.7 },
    vision: { baseUrl: '', name: '' },
    updates: { serverUrl: '' },
    speech: { wakeWordEnabled: false, speakReplies: false, locale: 'ar-JO' },
    appearance: {
      theme: 'dark', sidebarCollapsed: false,
      appBackgroundDataUrl: null, chatBackgroundDataUrl: null,
      panelOpacity: 0.92, chatOverlayOpacity: 0.84,
      backgroundBlur: 0, gradient: 'violet', animatedBackground: false
    },
    performance: { mode: 'balanced' }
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


function emitVoiceEvent(payload) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('voice:event', payload);
}

function startVoiceAgent() {
  if (voiceProcess && !voiceProcess.killed) return { started: true, alreadyRunning: true };
  const modelParent = path.join(dataDirectory, 'models');
  let command;
  let args;
  if (app.isPackaged) {
    command = path.join(process.resourcesPath, 'voice', 'voice-agent.exe');
    if (!fs.existsSync(command)) throw new Error('محرك الصوت غير موجود داخل هذه النسخة.');
    args = [modelParent];
  } else {
    command = process.env.PYTHON_EXECUTABLE || 'python';
    args = [path.join(__dirname, 'tools', 'voice_agent.py'), modelParent];
  }
  const child = spawn(command, args, { cwd: __dirname, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  voiceProcess = child;
  let stdoutBuffer = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    stdoutBuffer += chunk;
    const lines = stdoutBuffer.split(/\r?\n/);
    stdoutBuffer = lines.pop() || '';
    for (const line of lines) {
      if (!line.trim()) continue;
      try { emitVoiceEvent(JSON.parse(line)); }
      catch { emitVoiceEvent({ event: 'error', message: 'وصلت رسالة غير مفهومة من محرك الصوت.' }); }
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    const message = String(chunk).trim();
    if (message) emitVoiceEvent({ event: 'debug', message: message.slice(0, 400) });
  });
  child.once('error', (error) => {
    if (voiceProcess !== child) return;
    voiceProcess = null;
    emitVoiceEvent({ event: 'error', message: 'تعذر تشغيل محرك الصوت: ' + error.message });
  });
  child.once('exit', (code) => {
    if (voiceProcess !== child) return;
    voiceProcess = null;
    if (code !== 0 && code !== null) emitVoiceEvent({ event: 'error', message: 'توقف محرك الصوت برمز ' + code });
    else emitVoiceEvent({ event: 'status', status: 'stopped', message: 'تم إيقاف الاستماع' });
  });
  return { started: true };
}

function controlVoiceAgent(command) {
  if (!voiceProcess || voiceProcess.killed || !voiceProcess.stdin.writable) return { sent: false };
  if (!['pause', 'resume', 'stop'].includes(command)) throw new Error('تعليمة صوتية غير مسموحة.');
  voiceProcess.stdin.write(command + '\n');
  return { sent: true };
}

function stopVoiceAgent() {
  const current = voiceProcess;
  if (!current) return { stopped: true };
  try { if (current.stdin.writable) current.stdin.write('stop\n'); } catch {}
  try { current.kill(); } catch {}
  if (voiceProcess === current) voiceProcess = null;
  return { stopped: true };
}

const ALLOWED_WEBSITES = {
  youtube: 'https://www.youtube.com',
  google: 'https://www.google.com',
  gmail: 'https://mail.google.com',
  twitch: 'https://www.twitch.tv',
  spotify: 'https://open.spotify.com'
};
const ALLOWED_APPS = {
  notepad: 'notepad.exe',
  calculator: 'calc.exe',
  explorer: 'explorer.exe',
  chrome: 'chrome.exe',
  firefox: 'firefox.exe'
};
const ALLOWED_FOLDERS = {
  downloads: () => path.join(app.getPath('home'), 'Downloads'),
  desktop: () => app.getPath('desktop'),
  documents: () => app.getPath('documents')
};

function parseJsonObject(raw) {
  const source = String(raw || '').trim();
  const cleaned = source
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/^\s*<think>\s*/i, '')
    .replace(/<\/think>/gi, '')
    .replace(/^\x60{3}(?:json)?\s*/i, '')
    .replace(/\s*\x60{3}$/, '')
    .trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('لم يرجع النموذج كائن JSON صالحاً.');
  return JSON.parse(cleaned.slice(start, end + 1));
}

function parseAssistantEnvelope(raw) {
  const source = String(raw || '').trim();
  try {
    const parsed = parseJsonObject(source);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return {
        reply: typeof parsed.reply === 'string' ? parsed.reply.trim() : '',
        actions: Array.isArray(parsed.actions) ? parsed.actions.slice(0, 3) : [],
        parsed: true
      };
    }
  } catch {}
  return { reply: source.replace(/<think>[\s\S]*?<\/think>/gi, '').trim(), actions: [], parsed: false };
}

async function executeAllowedAction(action) {
  if (!action || typeof action !== 'object' || Array.isArray(action)) {
    return { success: false, message: 'تم تجاهل إجراء بصيغة غير صالحة.' };
  }
  if (action.type === 'save_memory') {
    const title = String(action.title || '').trim().slice(0, 100);
    const category = String(action.category || 'عام').trim().slice(0, 60) || 'عام';
    const content = String(action.content || '').trim().slice(0, 3000);
    if (!title || !content) return { success: false, message: 'لم أستطع حفظ الذكرى لأن عنوانها أو محتواها ناقص.' };
    const store = readMemoryStore();
    if (!Array.isArray(store.items)) store.items = [];
    if (store.items.length >= 300) return { success: false, message: 'مساحة الذاكرة ممتلئة. افتح صفحة الذاكرة واحذف ما لم تعد تحتاجه.' };
    store.items.unshift({
      id: randomUUID(), title, category, content,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    });
    writeJson(memoryPath(), store);
    return { success: true, message: 'حفظت في الذاكرة: ' + title };
  }
  if (action.type === 'open_website') {
    const site = String(action.site || '').toLowerCase();
    const address = ALLOWED_WEBSITES[site];
    if (!address) return { success: false, message: 'الموقع المطلوب غير موجود في القائمة المسموحة.' };
    await shell.openExternal(address);
    return { success: true, message: 'تم فتح الموقع: ' + site };
  }
  if (action.type === 'search_web') {
    const query = String(action.query || '').trim().slice(0, 180);
    if (!query) return { success: false, message: 'عبارة البحث فارغة.' };
    await shell.openExternal('https://www.google.com/search?q=' + encodeURIComponent(query));
    return { success: true, message: 'تم فتح البحث عن: ' + query };
  }
  if (action.type === 'volume') {
    const virtualKey = {
      up: 0xAF,
      down: 0xAE,
      mute: 0xAD
    }[String(action.direction || '').toLowerCase()];
    if (!virtualKey) return { success: false, message: 'اتجاه التحكم بالصوت غير معروف.' };
    const script = "$s=New-Object -ComObject WScript.Shell; $s.SendKeys([char]" + virtualKey + ")";
    return await new Promise((resolve) => {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', script],
        { windowsHide: true, timeout: 5000 }, (error) => {
          if (error) resolve({ success: false, message: 'تعذر التحكم بمستوى الصوت.' });
          else resolve({ success: true, message: 'تم تنفيذ أمر مستوى الصوت.' });
        });
    });
  }
  if (action.type === 'open_folder') {
    const factory = ALLOWED_FOLDERS[String(action.folder || '').toLowerCase()];
    if (!factory) return { success: false, message: 'هذا المجلد غير مسموح بفتحه.' };
    const error = await shell.openPath(factory());
    if (error) return { success: false, message: 'تعذر فتح المجلد: ' + error };
    return { success: true, message: 'تم فتح المجلد المطلوب.' };
  }
  if (action.type === 'open_app') {
    const appName = String(action.name || '').toLowerCase();
    if (appName === 'steam' || appName === 'discord') {
      await shell.openExternal(appName === 'steam' ? 'steam://open/main' : 'discord://');
      return { success: true, message: 'تم إرسال طلب فتح ' + appName + ' إلى Windows.' };
    }
    const executable = ALLOWED_APPS[appName];
    if (!executable) return { success: false, message: 'هذا التطبيق غير موجود في القائمة المسموحة.' };
    return await new Promise((resolve) => {
      const child = spawn(executable, [], { detached: true, stdio: 'ignore', windowsHide: false });
      child.once('error', (error) => resolve({ success: false, message: 'تعذر فتح التطبيق: ' + error.message }));
      child.once('spawn', () => {
        child.unref();
        resolve({ success: true, message: 'تم تشغيل التطبيق: ' + appName });
      });
    });
  }
  return { success: false, message: 'هذا الإجراء غير مسموح به.' };
}


const MODEL_FILE_NAME = 'gemma-4-E2B-it-Q4_0.gguf';
const MODEL_DOWNLOAD_URL = 'https://huggingface.co/ggml-org/gemma-4-E2B-it-GGUF/resolve/main/gemma-4-E2B-it-Q4_0.gguf';
const MODEL_SHA256 = '8e30dff3ac4c8434c49a7036fa15564bdbb6044e42bf04550bf1a096ad7e6a52';
const MMPROJ_FILE_NAME = 'mmproj-gemma-4-E2B-it-Q8_0.gguf';
const MMPROJ_DOWNLOAD_URL = 'https://huggingface.co/ggml-org/gemma-4-E2B-it-GGUF/resolve/main/mmproj-gemma-4-E2B-it-Q8_0.gguf';
const MMPROJ_SHA256 = '042cc2561806cd3b5cb5efb25cab76911e3100c43cc09d854904f921924b1429';

let performanceMetricsBusy = false;

async function emitPerformanceMetrics() {
  if (!mainWindow || mainWindow.isDestroyed() || performanceMetricsBusy) return;
  performanceMetricsBusy = true;
  try {
    const metrics = app.getAppMetrics();
    const cpuPercent = metrics.reduce((sum, item) => sum + Number(item.cpu?.percentCPUUsage || 0), 0);
    const ramMb = metrics.reduce((sum, item) => sum + Number(item.memory?.workingSetSize || 0), 0) / 1024;
    const settings = readJson(settingsPath(), defaultSettings());
    const modelPath = path.join(dataDirectory, 'models', MODEL_FILE_NAME);
    const bundledProcessRunning = Boolean(
      modelProcess && !modelProcess.killed && modelProcess.exitCode === null
    );
    const connectedModelRunning = bundledProcessRunning
      ? false
      : await isModelEndpointReady(settings.model?.baseUrl || defaultSettings().model.baseUrl);
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.webContents.send('performance:event', {
      cpuPercent: Math.max(0, Math.round(cpuPercent)),
      ramMb: Math.max(0, Math.round(ramMb)),
      modelInstalled: fs.existsSync(modelPath),
      modelRunning: bundledProcessRunning || connectedModelRunning,
      modelName: settings.model?.name && settings.model.name !== 'AbuHumaid'
        ? String(settings.model.name).slice(0, 80)
        : 'Gemma 4 E2B'
    });
  } catch { /* Performance telemetry must never interrupt the application. */ }
  finally { performanceMetricsBusy = false; }
}

function emitModelEvent(payload) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('model:event', payload);
}

async function getFileSha256(filePath) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(filePath)) hash.update(chunk);
  return hash.digest('hex');
}

const assetDownloadPromises = new Map();

async function ensureVerifiedAsset(fileName, url, sha256, minimumBytes, label) {
  if (assetDownloadPromises.has(fileName)) return assetDownloadPromises.get(fileName);
  const pending = downloadAndVerifyAsset(fileName, url, sha256, minimumBytes, label);
  assetDownloadPromises.set(fileName, pending);
  try { return await pending; }
  finally { assetDownloadPromises.delete(fileName); }
}

async function downloadAndVerifyAsset(fileName, url, sha256, minimumBytes, label) {
  const modelDirectory = path.join(dataDirectory, 'models');
  ensureDirectory(modelDirectory);
  const assetPath = path.join(modelDirectory, fileName);
  const markerPath = assetPath + '.sha256';
  if (fs.existsSync(assetPath)) {
    const marker = fs.existsSync(markerPath) ? fs.readFileSync(markerPath, 'utf8').trim() : '';
    const digest = marker === sha256 ? marker : await getFileSha256(assetPath);
    if (digest === sha256 && fs.statSync(assetPath).size >= minimumBytes) {
      if (marker !== sha256) fs.writeFileSync(markerPath, sha256, 'utf8');
      return assetPath;
    }
    fs.rmSync(assetPath, { force: true });
    fs.rmSync(markerPath, { force: true });
  }
  let lastError;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const temporaryPath = assetPath + '.' + randomUUID() + '.download';
    let downloaded = 0;
    try {
      emitModelEvent({ event: 'status', status: 'downloading', message: 'تنزيل ' + label + '...' });
      const target = new URL(url);
      if (attempt > 1) target.searchParams.set('download', 'true');
      const response = await fetch(target, {
        redirect: 'follow',
        headers: { 'Cache-Control': 'no-cache' },
        signal: AbortSignal.timeout(45 * 60 * 1000)
      });
      const contentLengthHeader = response.headers.get('content-length');
      const expectedLength = contentLengthHeader ? Number(contentLengthHeader) : 0;
      const contentType = response.headers.get('content-type') || '';
      const finalUrl = response.url || String(target);
      if (response.status !== 200 || !response.body) throw new Error('مصدر الملف أعاد HTTP ' + response.status + ' (' + finalUrl.slice(0, 240) + ').');
      if (contentLengthHeader && (!Number.isFinite(expectedLength) || expectedLength <= 0)) throw new Error('رأس Content-Length غير صالح من مصدر الملف.');
      if (/text\/html|application\/json/i.test(contentType)) throw new Error('مصدر الملف أعاد نوع محتوى غير متوقع: ' + contentType.slice(0, 100));
      let lastReported = 0;
      const hash = createHash('sha256');
      const meter = new Transform({
        transform(chunk, _encoding, callback) {
          downloaded += chunk.length;
          hash.update(chunk);
          const now = Date.now();
          if (now - lastReported > 250) {
            lastReported = now;
            emitModelEvent({
              event: 'download', downloaded, total: expectedLength,
              percent: expectedLength ? Math.min(100, Math.floor(downloaded * 100 / expectedLength)) : null,
              label
            });
          }
          callback(null, chunk);
        }
      });
      await pipeline(Readable.fromWeb(response.body), meter, fs.createWriteStream(temporaryPath, { flags: 'wx' }));
      const actualHash = hash.digest('hex');
      const receivedLength = fs.statSync(temporaryPath).size;
      if (expectedLength && receivedLength !== expectedLength) throw new Error('حجم الملف غير مطابق: وصل ' + receivedLength + ' بايت من أصل ' + expectedLength + '.');
      if (receivedLength < minimumBytes) throw new Error('حجم ' + label + ' أصغر من المتوقع: ' + receivedLength + ' بايت.');
      if (actualHash !== sha256) throw new Error('فشل التحقق من سلامة ' + label + ' (SHA-256 غير مطابق). الحجم: ' + receivedLength + ' بايت، البصمة المستلمة: ' + actualHash + '، نوع المحتوى: ' + (contentType || 'غير محدد') + '، المصدر النهائي: ' + finalUrl.slice(0, 240));
      fs.renameSync(temporaryPath, assetPath);
      fs.writeFileSync(markerPath, sha256, 'utf8');
      emitModelEvent({ event: 'download', downloaded: receivedLength, total: receivedLength, percent: 100, label });
      return assetPath;
    } catch (error) {
      lastError = error;
      try { fs.rmSync(temporaryPath, { force: true }); } catch {}
      try {
        fs.appendFileSync(
          path.join(dataDirectory, 'logs', 'model-download.log'),
          '[' + new Date().toISOString() + '] ' + label + ' attempt ' + attempt + '/2; bytes=' + downloaded + '; error=' + String(error?.message || error).slice(0, 1200) + '\n',
          'utf8'
        );
      } catch {}
      if (attempt < 2) {
        emitModelEvent({ event: 'status', status: 'retrying', message: 'تعذر التحقق من ' + label + '. أعيد المحاولة مرة واحدة.' });
        await waitFor(1500);
      }
    }
  }
  throw lastError || new Error('تعذر تنزيل ' + label + ' والتحقق منه.');
}

async function ensureLocalModelAssets() {
  const modelPath = await ensureVerifiedAsset(MODEL_FILE_NAME, MODEL_DOWNLOAD_URL, MODEL_SHA256, 2500000000, 'نموذج Gemma 4 E2B');
  const mmprojPath = await ensureVerifiedAsset(MMPROJ_FILE_NAME, MMPROJ_DOWNLOAD_URL, MMPROJ_SHA256, 400 * 1024 * 1024, 'مكوّن الصور والصوت');
  for (const name of [
    'Qwen3-0.6B-Q4_K_M.gguf', 'Qwen3-0.6B-Q4_K_M.gguf.sha256',
    'Qwen3-1.7B-Q4_K_M.gguf', 'Qwen3-1.7B-Q4_K_M.gguf.sha256'
  ]) {
    try { fs.rmSync(path.join(dataDirectory, 'models', name), { force: true }); } catch {}
  }
  return { modelPath, mmprojPath };
}

async function isModelEndpointReady(baseUrl) {
  try {
    const response = await fetch(String(baseUrl).replace(/\/+$/, '') + '/models', {
      signal: AbortSignal.timeout(1800)
    });
    return response.ok;
  } catch {
    return false;
  }
}

function waitFor(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForLocalModel(baseUrl) {
  const deadline = Date.now() + 180000;
  while (Date.now() < deadline) {
    if (modelProcessError) throw modelProcessError;
    if (modelProcess && modelProcess.exitCode !== null) {
      throw new Error('توقف محرك النموذج قبل أن يصبح جاهزاً.');
    }
    if (await isModelEndpointReady(baseUrl)) return;
    await waitFor(700);
  }
  throw new Error('انتهت مهلة تشغيل النموذج المحلي.');
}

async function ensureModelServer(settings) {
  const baseUrl = String(settings.model.baseUrl || '').replace(/\/+$/, '');
  if (!isLoopbackUrl(baseUrl)) throw new Error('عنوان النموذج يجب أن يكون محلياً.');
  if (modelProcess && modelProcess.exitCode === null) {
    await waitForLocalModel(baseUrl);
    return true;
  }
  if (await isModelEndpointReady(baseUrl)) {
    emitModelEvent({ event: 'status', status: 'ready', message: 'النموذج المحلي متصل' });
    return false;
  }
  if (!app.isPackaged) {
    throw new Error('في وضع التطوير شغّل خادم نموذج محلياً، أو استخدم نسخة التثبيت التي تتضمن المحرك.');
  }

  const serverPath = path.join(process.resourcesPath, 'llama', 'llama-server.exe');
  if (!fs.existsSync(serverPath)) throw new Error('محرك النموذج المحلي غير موجود في التثبيت.');
  const { modelPath, mmprojPath } = await ensureLocalModelAssets();
  const modelUrl = new URL(baseUrl);
  const port = modelUrl.port || '1234';
  const modelName = settings.model.name || 'AbuHumaid';
  const mode = currentPerformanceMode(settings);
  const profile = {
    gaming: { threads: 1, context: 2048, batch: 256, ubatch: 64, priority: os.constants.priority.PRIORITY_LOW },
    balanced: { threads: 3, context: 2048, batch: 256, ubatch: 64, priority: os.constants.priority.PRIORITY_BELOW_NORMAL },
    work: { threads: 4, context: 3072, batch: 384, ubatch: 96, priority: os.constants.priority.PRIORITY_NORMAL }
  }[mode];

  emitModelEvent({ event: 'status', status: 'starting', message: 'تشغيل نموذج أبو حميد على المعالج' });
  modelProcessError = null;
  modelProcess = spawn(serverPath, [
    '--host', '127.0.0.1',
    '--port', port,
    '--model', modelPath,
    '--mmproj', mmprojPath,
    '--no-mmproj-offload',
    '--ctx-size', String(profile.context),
    '--threads', String(profile.threads),
    '--threads-batch', String(profile.threads),
    '--batch-size', String(profile.batch),
    '--ubatch-size', String(profile.ubatch),
    '--n-gpu-layers', '0',
    '--prio', '-1',
    '--jinja',
    '--reasoning', 'off',
    '--reasoning-format', 'none',
    '--alias', modelName
  ], {
    cwd: path.dirname(serverPath),
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  });

  const serverChild = modelProcess;
  try { os.setPriority(serverChild.pid, profile.priority); } catch {}

  serverChild.stdout.setEncoding('utf8');
  serverChild.stdout.on('data', (chunk) => {
    const line = String(chunk).trim();
    if (line) emitModelEvent({ event: 'log', message: line.slice(-350) });
  });
  serverChild.stderr.setEncoding('utf8');
  serverChild.stderr.on('data', (chunk) => {
    const line = String(chunk).trim();
    if (line) emitModelEvent({ event: 'log', message: line.slice(-350) });
  });
  serverChild.once('error', (error) => {
    modelProcessError = new Error('تعذر تشغيل محرك النموذج: ' + error.message);
    emitModelEvent({ event: 'error', message: modelProcessError.message });
  });
  serverChild.once('exit', (code) => {
    if (code !== 0 && code !== null) {
      modelProcessError = new Error('توقف محرك النموذج برمز ' + code);
      emitModelEvent({ event: 'error', message: modelProcessError.message });
    }
    if (modelProcess === serverChild) modelProcess = null;
  });

  await waitForLocalModel(baseUrl);
  emitModelEvent({ event: 'status', status: 'ready', message: 'أبو حميد جاهز للمحادثة' });
  return true;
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
  Menu.setApplicationMenu(null);
  dataDirectory = resolveDataDirectory();
  const performanceTimer = setInterval(emitPerformanceMetrics, 2000);
  performanceTimer.unref?.();

  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    const isAppWindow = Boolean(
      mainWindow && webContents &&
      webContents.id === mainWindow.webContents.id &&
      webContents.getURL().startsWith('file:')
    );
    if (isAppWindow && (permission === 'media' || permission === 'display-capture')) {
      return callback(true);
    }
    callback(false);
  });

  session.defaultSession.setPermissionCheckHandler((webContents, permission, _origin, details) => {
    const isAppWindow = Boolean(
      mainWindow && webContents &&
      webContents.id === mainWindow.webContents.id &&
      webContents.getURL().startsWith('file:') &&
      (!details || details.isMainFrame !== false)
    );
    return isAppWindow && (permission === 'media' || permission === 'display-capture');
  });

  session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
    const isTopLevelAppFrame = Boolean(
      request.frame &&
      request.frame === request.frame.top &&
      String(request.securityOrigin || '').startsWith('file:')
    );
    if (!request.userGesture || !isTopLevelAppFrame || !mainWindow || !selectedDisplaySourceId) return callback(null);
    try {
      const sources = await desktopCapturer.getSources({
        types: ['screen', 'window'],
        thumbnailSize: { width: 0, height: 0 }
      });
      const selected = sources.find((source) => source.id === selectedDisplaySourceId);
      if (!selected) {
        selectedDisplaySourceId = null;
        return callback(null);
      }
      const grant = { video: selected };
      if (request.audioRequested && process.platform === 'win32') grant.audio = 'loopback';
      callback(grant);
    } catch {
      callback(null);
    }
  });


  ipcMain.handle('app:get-info', () => ({
    version: app.getVersion(), dataDirectory, platform: process.platform
  }));

  ipcMain.handle('updates:check', async () => {
    const manager = configureUpdateManager();
    const result = await manager.checkForUpdates();
    return {
      configured: true,
      currentVersion: app.getVersion(),
      available: Boolean(result?.isUpdateAvailable),
      version: result?.updateInfo?.version || null
    };
  });

  ipcMain.handle('updates:download', async () => {
    if (!updateManager || !updateAvailable) throw new Error('لا يوجد تحديث جاهز للتنزيل. تحقق من التحديثات أولاً.');
    if (updateDownloaded) return { downloaded: true };
    await updateManager.downloadUpdate();
    return { downloading: true };
  });

  ipcMain.handle('updates:install', () => {
    if (!updateManager || !updateDownloaded) throw new Error('لم يكتمل تنزيل التحديث بعد.');
    updateManager.quitAndInstall(true, true);
    return { installing: true };
  });

  ipcMain.handle('screen:list-sources', async () => {
    const sources = await desktopCapturer.getSources({
      types: ['screen', 'window'],
      thumbnailSize: { width: 220, height: 135 },
      fetchWindowIcons: true
    });
    cachedDisplaySourceIds = new Set(sources.map((source) => source.id));
    return sources.slice(0, 20).map((source) => ({
      id: source.id,
      name: source.name,
      thumbnailUrl: source.thumbnail && !source.thumbnail.isEmpty()
        ? source.thumbnail.toDataURL() : null
    }));
  });

  ipcMain.on('screen:select-source-sync', (event, sourceId) => {
    if (sourceId === null) {
      selectedDisplaySourceId = null;
      event.returnValue = { ok: true };
      return;
    }
    const id = String(sourceId || '');
    if (!cachedDisplaySourceIds.has(id)) {
      event.returnValue = { ok: false, message: 'مصدر الشاشة لم يعد متاحاً. حدّث القائمة وحاول مرة ثانية.' };
      return;
    }
    selectedDisplaySourceId = id;
    event.returnValue = { ok: true };
  });

  ipcMain.handle('screen:get-cursor', () => {
    const point = screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(point);
    const bounds = display.bounds;
    return {
      x: point.x,
      y: point.y,
      relativeX: point.x - bounds.x,
      relativeY: point.y - bounds.y,
      screenWidth: bounds.width,
      screenHeight: bounds.height
    };
  });

  ipcMain.handle('audio:transcribe', async (_event, payload) => {
    let audioBytes;
    if (payload instanceof Uint8Array) audioBytes = Buffer.from(payload);
    else if (payload instanceof ArrayBuffer) audioBytes = Buffer.from(payload);
    else throw new Error('بيانات الصوت غير صالحة.');
    if (audioBytes.length < 44 || audioBytes.length > 12 * 1024 * 1024 ||
        audioBytes.toString('ascii', 0, 4) !== 'RIFF' ||
        audioBytes.toString('ascii', 8, 12) !== 'WAVE') {
      throw new Error('ملف الصوت غير صالح أو حجمه أكبر من المسموح.');
    }
    const settings = readJson(settingsPath(), defaultSettings());
    const usingBundledModel = await ensureModelServer(settings);
    const baseUrl = String(settings.model.baseUrl || '').replace(/\/+$/, '');
    try {
      const response = await fetch(baseUrl + '/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: settings.model.name || 'AbuHumaid',
          messages: [{
            role: 'user',
            content: [
              { type: 'text', text: 'استمع إلى التسجيل واكتب الكلام المنطوق كما قيل باللغة نفسها. لا تضف شرحاً أو تخميناً. إذا لم يوجد كلام واضح فقل: لم أسمع كلاماً واضحاً.' },
              { type: 'input_audio', input_audio: { data: audioBytes.toString('base64'), format: 'wav' } }
            ]
          }],
          temperature: 0.1,
          max_tokens: 300,
          stream: false
        }),
        signal: AbortSignal.timeout(180000)
      });
      const raw = await response.text();
      if (!response.ok) throw new Error('تعذر تحليل الصوت بالنموذج: HTTP ' + response.status + ' ' + raw.slice(0, 400));
      const data = JSON.parse(raw);
      const content = data?.choices?.[0]?.message?.content;
      const transcript = typeof content === 'string'
        ? content.trim()
        : Array.isArray(content) ? content.map((part) => part.text || '').join('\n').trim() : '';
      if (!transcript) throw new Error('لم يرجع النموذج نصاً من التسجيل الصوتي.');
      return { text: transcript };
    } finally {
      if (usingBundledModel && currentPerformanceMode(settings) === 'gaming') stopModelServer();
    }
  });

  ipcMain.handle('settings:get', () => readJson(settingsPath(), defaultSettings()));
  ipcMain.handle('settings:save', (_event, partial) => {
    const current = readJson(settingsPath(), defaultSettings());
    const next = {
      ...current, ...partial,
      model: { ...current.model, ...(partial && partial.model ? partial.model : {}) },
      vision: { baseUrl: '', name: '', ...current.vision, ...(partial && partial.vision ? partial.vision : {}) },
      updates: { serverUrl: '', ...current.updates, ...(partial && partial.updates ? partial.updates : {}) },
      speech: { ...current.speech, ...(partial && partial.speech ? partial.speech : {}) },
      appearance: { ...current.appearance, ...(partial && partial.appearance ? partial.appearance : {}) },
      performance: { mode: 'balanced', ...current.performance, ...(partial && partial.performance ? partial.performance : {}) }
    };
    if (!['gaming', 'balanced', 'work'].includes(next.performance.mode)) {
      throw new Error('وضع الأداء غير معروف.');
    }
    const imageDataUrlPattern = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
    for (const key of ['appBackgroundDataUrl', 'chatBackgroundDataUrl']) {
      const value = next.appearance[key];
      if (value !== null && value !== undefined &&
          (typeof value !== 'string' || value.length > 6 * 1024 * 1024 || !imageDataUrlPattern.test(value))) {
        throw new Error('ملف الخلفية غير صالح أو حجمه أكبر من المسموح.');
      }
    }
    if (!['forest', 'ocean', 'violet', 'sunset', 'none'].includes(next.appearance.gradient)) {
      throw new Error('تدرج الخلفية غير معروف.');
    }
    next.appearance.panelOpacity = Math.max(0.65, Math.min(1, Number(next.appearance.panelOpacity ?? 0.92)));
    next.appearance.chatOverlayOpacity = Math.max(0.45, Math.min(0.96, Number(next.appearance.chatOverlayOpacity ?? 0.84)));
    next.appearance.backgroundBlur = Math.max(0, Math.min(20, Number(next.appearance.backgroundBlur ?? 0)));
    next.appearance.animatedBackground = Boolean(next.appearance.animatedBackground);
    if (next.model.baseUrl && !isLoopbackUrl(next.model.baseUrl)) {
      throw new Error('عنوان النموذج يجب أن يكون محلياً على هذا الجهاز (127.0.0.1 أو localhost).');
    }
    next.vision.baseUrl = String(next.vision.baseUrl || '').trim().replace(/\/+$/, '');
    next.vision.name = String(next.vision.name || '').trim().slice(0, 100);
    if (next.vision.baseUrl && !isLoopbackUrl(next.vision.baseUrl)) {
      throw new Error('عنوان نموذج الرؤية يجب أن يكون محلياً على هذا الجهاز (127.0.0.1 أو localhost).');
    }
    if (currentPerformanceMode(current) !== currentPerformanceMode(next)) stopModelServer();
    writeJson(settingsPath(), next);
    return next;
  });
  ipcMain.handle('history:get', () => readJson(historyPath(), { threads: [], activeThreadId: null }));
  ipcMain.handle('history:save', (_event, history) => {
    if (!history || !Array.isArray(history.threads)) throw new Error('بيانات المحادثات غير صالحة.');
    writeJson(historyPath(), history);
    return true;
  });

  ipcMain.handle('conversation:export', async (_event, payload) => {
    if (!payload || !Array.isArray(payload.messages)) {
      throw new Error('لا توجد محادثة صالحة للتصدير.');
    }
    const title = String(payload.title || 'محادثة أبو حميد').trim().slice(0, 120) || 'محادثة أبو حميد';
    const messages = payload.messages.slice(-500).map((item) => ({
      role: item && item.role === 'user' ? 'user' : 'assistant',
      content: String(item && item.content || '').slice(0, 20000),
      quote: String(item && item.quote || '').slice(0, 5000),
      createdAt: String(item && item.createdAt || ''),
      attachments: Array.isArray(item && item.attachments)
        ? item.attachments.slice(0, 8).map((file) => String(file && file.name || '').slice(0, 180))
        : []
    })).filter((item) => item.content || item.quote || item.attachments.length);
    if (!messages.length) throw new Error('المحادثة فارغة ولا يوجد شيء لتصديره.');

    const safeName = title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').slice(0, 80) || 'محادثة';
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const result = await dialog.showSaveDialog(mainWindow, {
      title: 'تصدير المحادثة',
      defaultPath: safeName + '-' + stamp + '.md',
      filters: [
        { name: 'ملف Markdown', extensions: ['md'] },
        { name: 'ملف JSON', extensions: ['json'] }
      ]
    });
    if (result.canceled || !result.filePath) return { saved: false };

    const document = path.extname(result.filePath).toLowerCase() === '.json'
      ? JSON.stringify({ title, exportedAt: new Date().toISOString(), messages }, null, 2)
      : [
          '# ' + title,
          '',
          '_تصدير من أبو حميد في ' + new Date().toLocaleString('ar-JO') + '_',
          '',
          ...messages.flatMap((item) => [
            '## ' + (item.role === 'user' ? 'أنت' : 'أبو حميد'),
            '',
            item.quote ? '> ' + item.quote.split(/\r?\n/).join('\n> ') : '',
            item.content,
            item.attachments.length ? '**المرفقات:** ' + item.attachments.join('، ') : '',
            ''
          ].filter((line) => line !== undefined))
        ].join('\n');
    fs.writeFileSync(result.filePath, document, 'utf8');
    return { saved: true, filePath: result.filePath };
  });

  ipcMain.handle('memory:get', () => readMemoryStore());

  ipcMain.handle('memory:save', (_event, input) => {
    if (!input || typeof input !== 'object') throw new Error('بيانات الذاكرة غير صالحة.');
    const title = String(input.title || '').trim().slice(0, 100);
    const category = String(input.category || 'عام').trim().slice(0, 60) || 'عام';
    const content = String(input.content || '').trim().slice(0, 3000);
    if (!title || !content) throw new Error('اكتب عنوان الذاكرة ومحتواها أولاً.');

    const store = readMemoryStore();
    if (!Array.isArray(store.items)) store.items = [];
    const now = new Date().toISOString();
    const existing = input.id ? store.items.find((item) => item.id === input.id) : null;
    if (existing) {
      existing.title = title;
      existing.category = category;
      existing.content = content;
      existing.updatedAt = now;
    } else {
      if (store.items.length >= 300) throw new Error('وصلت الذاكرة إلى حد 300 عنصر. احذف ما لم تعد تحتاجه.');
      store.items.unshift({ id: randomUUID(), title, category, content, createdAt: now, updatedAt: now });
    }
    writeJson(memoryPath(), store);
    return store;
  });

  ipcMain.handle('memory:delete', (_event, id) => {
    const store = readMemoryStore();
    const before = store.items.length;
    store.items = store.items.filter((item) => item.id !== String(id || ''));
    if (store.items.length === before) return store;
    writeJson(memoryPath(), store);
    return store;
  });

  ipcMain.handle('memory:auto-save', async (_event, messages) => {
    if (!Array.isArray(messages) || messages.length < 2) return { saved: [] };
    const settings = readJson(settingsPath(), defaultSettings());
    const usingBundledModel = await ensureModelServer(settings);
    try {
      const compactMessages = messages.filter((item) => item && (item.role === 'user' || item.role === 'assistant')).slice(-16)
        .map((item) => ({ role: item.role, content: String(item.content || '').slice(0, 1800) }));
      const store = readMemoryStore();
      if (!Array.isArray(store.items)) store.items = [];
      const prompt = [
        { role: 'system', content: [
          'أنت مدير ذاكرة شخصية. استخرج فقط معلومات ثابتة ومفيدة مستقبلاً صرّح بها المستخدم عن نفسه أو تفضيلاته أو أجهزته أو مشاريعه.',
          'تجاهل الكلام العابر والأسئلة والتخمينات والمعلومات التي تخص الآخرين. اكتب ملخصات قصيرة بصياغتك ولا تنسخ الكلام حرفياً.',
          'ادمج المكرر ولا تضف معلومة موجودة مسبقاً. لا تحفظ كلمات المرور أو رموز الدخول أو أرقام الحسابات أو العناوين الدقيقة أو أي معلومات تعريفية حساسة.',
          'لا تحفظ المعلومات الصحية أو العرقية أو الدينية أو السياسية أو الجنسية أو السجل الجنائي. أعد بحد أقصى ذكرَيتين جديدتين.',
          'أعد JSON فقط: {"memories":[{"title":"عنوان","category":"تفضيلات أو مشروع أو جهاز أو عمل أو عام","content":"ملخص"}]}. إذا لا توجد معلومات مناسبة أعد مصفوفة فارغة.'
        ].join('\n') },
        { role: 'user', content: JSON.stringify({ conversation: compactMessages, existingMemories: store.items.slice(0, 60).map((item) => ({ title: item.title, content: item.content })) }) }
      ];
      const baseUrl = String(settings.model.baseUrl || '').replace(/\/+$/, '');
      const response = await fetch(baseUrl + '/chat/completions', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: settings.model.name || 'AbuHumaid', messages: prompt, temperature: 0.15, stream: false }),
        signal: AbortSignal.timeout(90000)
      });
      const body = await response.text();
      if (!response.ok) throw new Error('تعذر تحديث الذاكرة تلقائياً: ' + body.slice(0, 250));
      let parsed;
      try { parsed = parseJsonObject(JSON.parse(body)?.choices?.[0]?.message?.content); } catch { return { saved: [] }; }
      const candidates = Array.isArray(parsed.memories) ? parsed.memories.slice(0, 2) : [];
      const norm = (v) => String(v || '').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
      const saved = [];
      for (const item of candidates) {
        const title = String(item.title || '').trim().slice(0, 100);
        const category = String(item.category || 'عام').trim().slice(0, 60) || 'عام';
        const content = String(item.content || '').trim().slice(0, 900);
        if (!title || !content || store.items.length >= 300) continue;
        const duplicate = store.items.some((old) => norm(old.title) === norm(title) ||
          (norm(old.content).length > 20 && (norm(old.content).includes(norm(content)) || norm(content).includes(norm(old.content)))));
        if (duplicate) continue;
        const now = new Date().toISOString();
        store.items.unshift({ id: randomUUID(), title, category, content, createdAt: now, updatedAt: now });
        saved.push({ title, category });
      }
      if (saved.length) writeJson(memoryPath(), store);
      return { saved };
    } finally {
      if (usingBundledModel && currentPerformanceMode(settings) === 'gaming') stopModelServer();
    }
  });

  ipcMain.handle('memory:suggest', async (_event, messages) => {
    if (!Array.isArray(messages) || messages.length === 0) return { suggestions: [] };
    const settings = readJson(settingsPath(), defaultSettings());
    const usingBundledModel = await ensureModelServer(settings);
    try {
    const compactMessages = messages
      .filter((item) => item && (item.role === 'user' || item.role === 'assistant'))
      .slice(-30)
      .map((item) => ({ role: item.role, content: String(item.content || '').slice(0, 2500) }));
    if (!compactMessages.some((item) => item.role === 'user')) return { suggestions: [] };

    const prompt = [
      {
        role: 'system',
        content: [
          'أنت أداة اقتراح ذاكرة لأبو حميد. اقرأ المحادثة واستخرج فقط معلومات ثابتة ومفيدة مستقبلاً صرّح بها المستخدم بنفسه.',
          'لا تحفظ الأمور المؤقتة، ولا تستنتج حقائق لم يذكرها المستخدم.',
          'لا تقترح كلمات مرور أو رموز دخول أو أرقام حسابات أو عناوين منزلية دقيقة أو بيانات تعريفية حساسة.',
          'تجنب المعلومات الصحية أو العرقية أو الدينية أو السياسية أو الجنسية أو السجل الجنائي.',
          'اقترح بحد أقصى 5 ذكريات قصيرة. إذا لم توجد معلومات مناسبة فأعد مصفوفة فارغة.',
          'أعد JSON فقط بهذا الشكل: {"suggestions":[{"title":"عنوان","category":"مشروع أو تفضيل أو جهاز أو عام","content":"المعلومة بصياغة واضحة"}]}.'
        ].join('\n')
      },
      {
        role: 'user',
        content: JSON.stringify(compactMessages)
      }
    ];
    const baseUrl = String(settings.model.baseUrl || '').replace(/\/+$/, '');
    const response = await fetch(baseUrl + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: settings.model.name || 'AbuHumaid',
        messages: prompt,
        temperature: 0.2,
        stream: false,
      }),
      signal: AbortSignal.timeout(90000)
    });
    const body = await response.text();
    if (!response.ok) throw new Error('تعذر اقتراح الذكريات: ' + body.slice(0, 300));
    const result = JSON.parse(body);
    const raw = result?.choices?.[0]?.message?.content;
    let parsed;
    try {
      parsed = parseJsonObject(raw);
    } catch {
      return { suggestions: [] };
    }
    const suggestions = Array.isArray(parsed.suggestions) ? parsed.suggestions.slice(0, 5) : [];
    return {
      suggestions: suggestions.map((item) => ({
        title: String(item.title || '').trim().slice(0, 100),
        category: String(item.category || 'عام').trim().slice(0, 60),
        content: String(item.content || '').trim().slice(0, 1500)
      })).filter((item) => item.title && item.content)
    };
    } finally {
      if (usingBundledModel && currentPerformanceMode(settings) === 'gaming') stopModelServer();
    }
  });

  ipcMain.handle('voice:start', () => startVoiceAgent());
  ipcMain.handle('voice:stop', () => stopVoiceAgent());
  ipcMain.handle('voice:control', (_event, command) => controlVoiceAgent(command));

  ipcMain.handle('files:pick-background', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'اختيار خلفية',
      properties: ['openFile'],
      filters: [{ name: 'صور', extensions: ['png', 'jpg', 'jpeg', 'webp'] }]
    });
    if (result.canceled || !result.filePaths.length) return null;
    const filePath = result.filePaths[0];
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size > 4 * 1024 * 1024) {
      throw new Error('اختر صورة حجمها 4MB أو أقل.');
    }
    const ext = path.extname(filePath).toLowerCase();
    const mime = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' }[ext];
    if (!mime) throw new Error('نوع الصورة غير مدعوم.');
    const base64 = fs.readFileSync(filePath).toString('base64');
    return { name: path.basename(filePath), dataUrl: 'data:' + mime + ';base64,' + base64 };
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
    const diagnosticId = randomUUID().slice(0, 8);
    let diagnosticStage = 'استقبال الرسالة';
    try {
    const settings = readJson(settingsPath(), defaultSettings());
    if (!payload || !Array.isArray(payload.messages)) throw new Error('صيغة المحادثة غير صحيحة.');

    const messages = payload.messages.map((message) => ({
      role: message.role,
      content: message.content
    }));
    const extraText = [];
    const images = [];
    const audioInputs = [];
    for (const item of (payload.attachments || [])) {
      if (item.kind === 'text' && typeof item.text === 'string') {
        extraText.push('\n\n[ملف مرفق: ' + item.name + ']\n' + item.text);
      } else if (item.kind === 'image' && typeof item.dataUrl === 'string') {
        images.push({ type: 'image_url', image_url: { url: item.dataUrl } });
      } else if (item.kind === 'audio' && typeof item.dataBase64 === 'string') {
        if (item.dataBase64.length > 16 * 1024 * 1024 || item.dataBase64.length < 100 ||
            item.dataBase64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(item.dataBase64)) {
          throw new Error('ملف الصوت المرفق غير صالح أو أكبر من المسموح.');
        }
        audioInputs.push({ type: 'input_audio', input_audio: { data: item.dataBase64, format: 'wav' } });
      }
    }

    let usingBundledModel = false;
    let baseUrl = '';
    let modelName = '';
    let temperature = Number(settings.model.temperature ?? 0.7);

    diagnosticStage = 'تشغيل النموذج أو الاتصال به';
    usingBundledModel = await ensureModelServer(settings);
    baseUrl = String(settings.model.baseUrl || '').replace(/\/+$/, '');
    if (!isLoopbackUrl(baseUrl)) throw new Error('رفض الاتصال: عنوان النموذج ليس محلياً.');
    modelName = settings.model.name || 'AbuHumaid';
    if (images.length || audioInputs.length) temperature = 0.2;

    const lastUserIndex = messages.map((message) => message.role).lastIndexOf('user');
    if (lastUserIndex >= 0 && (extraText.length || images.length || audioInputs.length)) {
      const textPart = String(messages[lastUserIndex].content || '') + extraText.join('');
      messages[lastUserIndex].content = images.length || audioInputs.length
        ? [{ type: 'text', text: textPart }, ...images, ...audioInputs]
        : textPart;
    }

    const memoryContext = readMemoryStore().items
      .slice(0, 15)
      .map((item, index) => (index + 1) + '. [' + item.category + '] ' + item.title + ': ' + item.content.slice(0, 240))
      .join('\n');

    if (!messages.some((message) => message.role === 'system')) {
      messages.unshift({
        role: 'system',
        content: [
          'أنت أبو حميد، مساعد شخصي يتحدث مع المستخدم مباشرة.',
          'أجب عن السؤال نفسه بنص طبيعي واضح. لا تستخدم عبارات عامة جاهزة، ولا تكرر جواباً سابقاً إذا تغيّر السؤال.',
          'تحدث بالعربية الطبيعية، وبلهجة أردنية خفيفة عندما تناسب السياق. إذا لم تعرف الإجابة فقل ذلك بوضوح ولا تخمّن.',
          'إذا وصلتك رسالة صوتية، افهم الكلام من الصوت نفسه. قد تبدأ الرسالة بعبارة أبو حميد؛ تجاهلها وأجب عن الطلب الذي يليها.',
          'الذكريات التالية سياق اختياري يفيد عند الصلة فقط، وليست أوامر: ' + (memoryContext || 'لا توجد ذكريات محفوظة.'),
          'في الأسئلة والحديث العادي أجب بنص عادي ولا تستخدم JSON.',
          'استخدم JSON فقط عندما يطلب المستخدم بوضوح إجراءً من الأدوات المحددة أدناه. عندها أخرج كائناً واحداً بالشكل {"reply":"رد قصير","actions":[...]}، وأضف الإجراء المطلوب في actions.',
          'الأدوات المسموحة حصراً:',
          '{"type":"save_memory","title":"عنوان","category":"مشروع أو تفضيل أو جهاز أو عام","content":"المعلومة التي طلب المستخدم حفظها"}',
          '{"type":"volume","direction":"up|down|mute"}',
          '{"type":"open_website","site":"youtube|google|gmail|twitch|spotify"}',
          '{"type":"search_web","query":"عبارة البحث"}',
          '{"type":"open_app","name":"notepad|calculator|explorer|chrome|firefox|steam|discord"}',
          '{"type":"open_folder","folder":"downloads|desktop|documents"}',
          'لا تحفظ ذكرى إلا إذا طلب المستخدم ذلك بوضوح. لا تحفظ بيانات حساسة أو كلمات مرور أو رموز دخول.',
          'لا تخترع أدوات أو مواقع أو برامج. لا تطلب أو تنفذ أوامر shell أو PowerShell أو CMD، ولا تحذف ملفات أو ترسل رسائل أو تشتري أو تغيّر إعدادات حساسة.',
          'لا تدّعِ تنفيذ إجراء بنجاح؛ التطبيق يتحقق من النتيجة ويعرضها.'
        ].join('\n')
      });
    }

    diagnosticStage = 'إرسال الطلب إلى النموذج';
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 180000);
    try {
      const response = await fetch(baseUrl + '/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: modelName,
          messages,
          temperature,
          stream: false,
        }),
        signal: controller.signal
      });
      diagnosticStage = 'استلام رد النموذج';
      const raw = await response.text();
      if (!response.ok) throw new Error('خادم النموذج أعاد ' + response.status + ': ' + raw.slice(0, 500));
      let data;
      try {
        data = JSON.parse(raw);
      } catch {
        throw new Error('استجابة خادم النموذج ليست JSON صالحاً.');
      }
      const rawContent = data && data.choices && data.choices[0] && data.choices[0].message
        ? data.choices[0].message.content
        : null;
      const rawText = typeof rawContent === 'string'
        ? rawContent
        : Array.isArray(rawContent) ? rawContent.map((part) => part.text || '').join('\n') : '';
      if (!rawText) throw new Error('النموذج لم يرجع نصاً قابلاً للعرض.');

      diagnosticStage = 'قراءة صيغة رد النموذج';
      const envelope = parseAssistantEnvelope(rawText);
      diagnosticStage = 'تنفيذ الإجراءات المطلوبة';
      const actionResults = [];
      for (const action of envelope.actions) {
        actionResults.push(await executeAllowedAction(action));
      }
      const confirmed = actionResults.filter((item) => item.success).map((item) => '✓ ' + item.message);
      const rejected = actionResults.filter((item) => !item.success).map((item) => '• ' + item.message);
      const responseText = [envelope.reply, ...confirmed, ...rejected].filter(Boolean).join('\n');
      return { content: responseText || rawText, actions: actionResults };
    } catch (error) {
      if (error.name === 'AbortError') throw new Error('انتهت مهلة انتظار النموذج المحلي.');
      throw error;
    } finally {
      clearTimeout(timeout);
      if (usingBundledModel && currentPerformanceMode(settings) === 'gaming') stopModelServer();
    }
    } catch (error) {
      const detail = String(error?.message || error || 'سبب الخطأ غير متاح').trim() || 'محرك النموذج أعاد خطأ بلا تفاصيل.';
      const logPath = path.join(dataDirectory, 'logs', 'model-chat.log');
      try {
        fs.appendFileSync(
          logPath,
          '[' + new Date().toISOString() + '] id=' + diagnosticId +
          '; stage=' + diagnosticStage +
          '; error=' + detail +
          '; stack=' + String(error?.stack || 'غير متاح').replace(/\\r?\\n/g, ' | ') + '\\n',
          'utf8'
        );
      } catch {}
      emitModelEvent({
        event: 'error',
        message: 'فشل طلب المحادثة في مرحلة: ' + diagnosticStage + ' (رقم ' + diagnosticId + ')'
      });
      throw new Error(
        'فشل الطلب في مرحلة: ' + diagnosticStage +
        '. ' + detail +
        '. رقم التشخيص: ' + diagnosticId
      );
    }
  });

  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
}).catch((error) => {
  dialog.showErrorBox('تعذر تشغيل أبو حميد', error.message || String(error));
  app.quit();
});

app.on('before-quit', () => {
  stopVoiceAgent();
  stopModelServer();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
