'use strict';

// Packaged Windows integration smoke test. Uses Chromium's built-in CDP endpoint,
// so the project does not need an extra automation dependency.
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const root = process.cwd();
const artifacts = path.join(root, 'qa-artifacts');
const dataDirectory = path.join(process.env.RUNNER_TEMP || root, 'abu-humaid-windows-qa-data');
const profileDirectory = path.join(process.env.RUNNER_TEMP || root, 'abu-humaid-windows-qa-profile');
const appPath = path.resolve(process.env.ABU_HUMAID_TEST_APP_PATH || process.argv[2] || '');
const debugPort = 9222;
const endpoint = 'http://127.0.0.1:' + debugPort;
const expectedModelHash = '8e30dff3ac4c8434c49a7036fa15564bdbb6044e42bf04550bf1a096ad7e6a52';
const expectedMmprojHash = '042cc2561806cd3b5cb5efb25cab76911e3100c43cc09d854904f921924b1429';
const report = {
  startedAt: new Date().toISOString(),
  appPath,
  checks: [],
  turns: [],
  passed: false
};

let appProcess = null;
let cdp = null;
let stdoutFd = null;
let stderrFd = null;

function record(name, passed, details = '') {
  report.checks.push({ name, passed: Boolean(passed), details: String(details || '') });
  process.stdout.write((passed ? 'PASS ' : 'FAIL ') + name + (details ? ': ' + details : '') + '\n');
  if (!passed) throw new Error(name + ': ' + details);
}

async function pause(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitUntil(fn, timeoutMs, description, intervalMs = 500) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    if (appProcess && appProcess.exitCode !== null) {
      throw new Error('توقف التطبيق أثناء ' + description + ' برمز ' + appProcess.exitCode);
    }
    try {
      const result = await fn();
      if (result) return result;
    } catch (error) {
      lastError = error;
    }
    await pause(intervalMs);
  }
  throw new Error('انتهت مهلة ' + description + (lastError ? ': ' + lastError.message : ''));
}

class DevToolsClient {
  constructor(socket) {
    this.socket = socket;
    this.nextId = 0;
    this.pending = new Map();
    socket.addEventListener('message', (event) => {
      let message;
      try { message = JSON.parse(String(event.data)); } catch { return; }
      if (!message.id || !this.pending.has(message.id)) return;
      const pending = this.pending.get(message.id);
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.error) pending.reject(new Error(message.error.message || 'CDP command failed'));
      else pending.resolve(message.result || {});
    });
    socket.addEventListener('close', () => {
      for (const pending of this.pending.values()) {
        clearTimeout(pending.timer);
        pending.reject(new Error('انقطع اتصال أدوات فحص الواجهة.'));
      }
      this.pending.clear();
    });
  }

  static async connect(url) {
    const socket = new WebSocket(url);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('انتهت مهلة اتصال أدوات فحص الواجهة.')), 15000);
      socket.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
      socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error('تعذر فتح اتصال أدوات فحص الواجهة.')); }, { once: true });
    });
    return new DevToolsClient(socket);
  }

  send(method, params = {}) {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timeoutMs = method === 'Runtime.evaluate' ? 360000 : 20000;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('انتهت مهلة أمر المتصفح: ' + method));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression) {
    const result = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
      userGesture: true
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.text || 'فشل تنفيذ فحص داخل الواجهة.');
    }
    return result.result ? result.result.value : undefined;
  }

  close() {
    try { this.socket.close(); } catch {}
  }
}

async function getPageTarget() {
  const response = await fetch(endpoint + '/json/list', { signal: AbortSignal.timeout(3000) });
  if (!response.ok) return null;
  const targets = await response.json();
  return targets.find((item) => item.type === 'page' && item.webSocketDebuggerUrl) || null;
}

async function captureScreenshot(name) {
  if (!cdp) return;
  const result = await cdp.send('Page.captureScreenshot', {
    format: 'png',
    captureBeyondViewport: false
  });
  fs.writeFileSync(path.join(artifacts, name), Buffer.from(result.data, 'base64'));
}

async function assistantMessages() {
  return cdp.evaluate(
    'Array.from(document.querySelectorAll(".message-row.assistant .message-content")).map((node) => node.innerText.trim())'
  );
}

async function sendTurn(prompt, label, validator = null) {
  const before = (await assistantMessages()).length;
  const expression = `(() => {
    const input = document.getElementById('promptInput');
    const button = document.getElementById('sendButton');
    if (!input || !button) throw new Error('تعذر العثور على صندوق الكتابة أو زر الإرسال.');
    input.value = ${JSON.stringify(prompt)};
    input.dispatchEvent(new Event('input', { bubbles: true }));
    button.click();
    return true;
  })()`;
  await cdp.evaluate(expression);

  const messages = await waitUntil(async () => {
    const current = await assistantMessages();
    return current.length > before ? current : null;
  }, 360000, 'رد النموذج على: ' + label, 1000);

  const answer = messages[messages.length - 1] || '';
  report.turns.push({ label, prompt, answer, at: new Date().toISOString() });
  if (!answer) throw new Error('وصل رد فارغ من النموذج في اختبار: ' + label);
  if (validator) {
    const validation = validator(answer, messages.slice(0, -1));
    if (validation !== true) throw new Error('رد النموذج لم يجتز اختبار ' + label + ': ' + String(validation || answer));
  }
  if (/فشل الطلب في مرحلة:|تعذر إكمال طلب أبو حميد|لم أستطع الوصول إلى النموذج|لا أستطيع الوصول إلى النموذج|Error invoking remote method/i.test(answer)) {
    throw new Error('ظهر خطأ داخل فقاعة الرد في اختبار ' + label + ': ' + answer);
  }
  await captureScreenshot('chat-' + report.turns.length + '.png');
  record('رد المحادثة: ' + label, true, answer.slice(0, 180));
}

async function main() {
  fs.mkdirSync(artifacts, { recursive: true });
  fs.rmSync(dataDirectory, { recursive: true, force: true });
  fs.rmSync(profileDirectory, { recursive: true, force: true });
  fs.mkdirSync(dataDirectory, { recursive: true });
  fs.mkdirSync(profileDirectory, { recursive: true });
  if (!appPath || !fs.existsSync(appPath)) throw new Error('ملف تطبيق Windows المعبأ غير موجود: ' + appPath);

  stdoutFd = fs.openSync(path.join(artifacts, 'electron-stdout.log'), 'w');
  stderrFd = fs.openSync(path.join(artifacts, 'electron-stderr.log'), 'w');
  const env = {
    ...process.env,
    ABU_HUMAID_DATA_DIR: dataDirectory
  };
  appProcess = spawn(appPath, [
    '--remote-debugging-port=' + debugPort,
    '--remote-allow-origins=*',
    '--user-data-dir=' + profileDirectory,
    '--disable-gpu'
  ], {
    env,
    windowsHide: false,
    stdio: ['ignore', stdoutFd, stderrFd]
  });

  const target = await waitUntil(getPageTarget, 90000, 'تشغيل واجهة أبو حميد');
  cdp = await DevToolsClient.connect(target.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  const ready = await waitUntil(
    () => cdp.evaluate('Boolean(document.getElementById("promptInput") && document.getElementById("sendButton"))'),
    60000,
    'تحميل عناصر الواجهة'
  );
  record('تشغيل تطبيق Windows والواجهة', ready, target.url || 'واجهة Electron جاهزة');
  await captureScreenshot('home.png');

  await sendTurn('كم يساوي 2 + 2؟ أجب بالرقم فقط.', 'اختبار الحساب', (answer) => /(^|\D)4(\D|$)|أربعة/.test(answer));
  const modelPath = path.join(dataDirectory, 'models', 'gemma-4-E2B-it-Q4_0.gguf');
  const markerPath = modelPath + '.sha256';
  const mmprojPath = path.join(dataDirectory, 'models', 'mmproj-gemma-4-E2B-it-Q8_0.gguf');
  const mmprojMarkerPath = mmprojPath + '.sha256';
  record('تنزيل Gemma 4 E2B', fs.existsSync(modelPath), fs.existsSync(modelPath) ? fs.statSync(modelPath).size + ' bytes' : 'ملف النموذج غير موجود');
  record('سلامة Gemma 4 E2B', fs.existsSync(markerPath) && fs.readFileSync(markerPath, 'utf8').trim() === expectedModelHash, 'SHA-256 marker');
  record('تنزيل مكوّن الصور والصوت', fs.existsSync(mmprojPath), fs.existsSync(mmprojPath) ? fs.statSync(mmprojPath).size + ' bytes' : 'ملف mmproj غير موجود');
  record('سلامة مكوّن الصور والصوت', fs.existsSync(mmprojMarkerPath) && fs.readFileSync(mmprojMarkerPath, 'utf8').trim() === expectedMmprojHash, 'SHA-256 marker');

  await sendTurn('ما عاصمة الأردن؟ أجب باسم المدينة فقط.', 'اختبار السؤال الثاني دون إعادة تشغيل التطبيق', (answer, previous) => /عمان|عمّان|amman/i.test(answer) && answer !== previous[0]);
  await sendTurn('كيف حالك؟', 'اختبار التحية والرد الطبيعي', (answer, previous) =>
    !/إذا كنت ترغب في الحديث|لا تتردد في مشاركة أشياء جديدة|أنت بحاجة لحديث عادي/.test(answer) &&
    answer.length >= 3 &&
    !previous.includes(answer)
  );

  const imageAnswer = await cdp.evaluate('(async () => { const canvas = document.createElement("canvas"); canvas.width = 128; canvas.height = 128; const context = canvas.getContext("2d"); context.fillStyle = "#e53935"; context.fillRect(0, 0, 128, 128); const dataUrl = canvas.toDataURL("image/png"); const response = await window.abuHumaid.sendToModel({ messages: [{ role: "user", content: "ما لون الخلفية في الصورة؟ أجب باسم اللون فقط." }], attachments: [{ name: "qa-red.png", kind: "image", dataUrl }] }); return String(response.content || ""); })()');
  if (!/أحمر|احمر|red/i.test(imageAnswer)) throw new Error('فشل اختبار فهم الصورة: ' + imageAnswer);
  record('فهم صورة عبر النموذج نفسه', true, imageAnswer.slice(0, 120));

  const audioPath = process.env.ABU_HUMAID_TEST_AUDIO_PATH;
  if (!audioPath || !fs.existsSync(audioPath)) throw new Error('ملف الصوت التجريبي غير موجود.');
  const audioBase64 = fs.readFileSync(audioPath).toString('base64');
  const audioExpression = '(async () => { const binary = atob(' + JSON.stringify(audioBase64) + '); const bytes = new Uint8Array(binary.length); for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i); const result = await window.abuHumaid.transcribeAudio(bytes); return String(result.text || ""); })()';
  const audioAnswer = await cdp.evaluate(audioExpression);
  if (!/hello|abu|humaid/i.test(audioAnswer)) throw new Error('فشل اختبار فهم الصوت: ' + audioAnswer);
  record('فهم صوت عبر واجهة تحليل الصوت', true, audioAnswer.slice(0, 120));

  // Exercise the actual "شوف واسمع" window, not only direct model APIs.
  const watchSetup = await cdp.evaluate(`(async () => {
    const marker = document.createElement('div');
    marker.id = 'qa-screen-marker';
    marker.textContent = '7391';
    Object.assign(marker.style, {
      position: 'fixed', left: '18px', top: '90px', zIndex: '2147483647',
      background: '#ffeb00', color: '#000', font: '900 104px/1 Arial',
      padding: '24px 36px', border: '8px solid #000', borderRadius: '12px'
    });
    document.body.appendChild(marker);

    const micContext = new (window.AudioContext || window.webkitAudioContext)();
    await micContext.resume();
    const micDestination = micContext.createMediaStreamDestination();
    const originalGetUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (constraints) =>
      constraints && constraints.audio ? micDestination.stream : originalGetUserMedia(constraints);
    const originalGetDisplayMedia = navigator.mediaDevices.getDisplayMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getDisplayMedia = async (constraints) => {
      const stream = await originalGetDisplayMedia(constraints);
      window.__qaSystem = { nativeTrackCount: stream.getAudioTracks().length };
      return stream;
    };
    const testAudioBase64 = ${JSON.stringify(audioBase64)};
    const nativeCreateScriptProcessor = AudioContext.prototype.createScriptProcessor;
    window.__qaProcessorCount = 0;
    AudioContext.prototype.createScriptProcessor = function(bufferSize, inputChannels, outputChannels) {
      const context = this;
      const processor = nativeCreateScriptProcessor.call(this, bufferSize, inputChannels, outputChannels);
      window.__qaProcessorCount++;
      if (window.__qaProcessorCount === 1) {
        const nativeConnect = processor.connect.bind(processor);
        processor.connect = (destination) => {
          nativeConnect(destination);
          const binary = atob(testAudioBase64);
          const bytes = new Uint8Array(binary.length);
          for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
          context.decodeAudioData(bytes.buffer.slice(0)).then(buffer => {
            const input = buffer.getChannelData(0);
            const ratio = buffer.sampleRate / context.sampleRate;
            const feed = new Float32Array(Math.max(1, Math.floor(input.length / ratio)));
            for (let i = 0; i < feed.length; i++) {
              const position = i * ratio;
              const left = Math.floor(position);
              const right = Math.min(left + 1, input.length - 1);
              const fraction = position - left;
              feed[i] = input[left] * (1 - fraction) + input[right] * fraction;
            }
            let offset = 0;
            processor.__qaFeedTimer = setInterval(() => {
              if (typeof processor.onaudioprocess !== 'function') return;
              const chunk = new Float32Array(bufferSize);
              for (let i = 0; i < chunk.length; i++) chunk[i] = feed[offset++ % feed.length];
              processor.onaudioprocess({ inputBuffer: { getChannelData: () => chunk } });
            }, Math.max(10, Math.round(bufferSize / context.sampleRate * 1000)));
          });
        };
      }
      return processor;
    };
    const testAudioBase64 = ${JSON.stringify(audioBase64)};
    window.__qaProcessorCount = 0;
    window.__qaFeedCount = 0;
    const nativeCreateScriptProcessor = AudioContext.prototype.createScriptProcessor;
    Object.defineProperty(AudioContext.prototype, 'createScriptProcessor', {
      configurable: true,
      writable: true,
      value: function(bufferSize, inputChannels, outputChannels) {
        const context = this;
        const processor = nativeCreateScriptProcessor.call(this, bufferSize, inputChannels, outputChannels);
        window.__qaProcessorCount++;
        const nativeConnect = processor.connect.bind(processor);
        const nativeDisconnect = processor.disconnect.bind(processor);
        Object.defineProperty(processor, 'connect', {
          configurable: true,
          value: (destination) => {
            nativeConnect(destination);
            if (processor.__qaFeedTimer) return;
            const binary = atob(testAudioBase64);
            const bytes = new Uint8Array(binary.length);
            for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
            context.decodeAudioData(bytes.buffer.slice(0)).then(buffer => {
              const input = buffer.getChannelData(0);
              const ratio = buffer.sampleRate / context.sampleRate;
              const feed = new Float32Array(Math.max(1, Math.floor(input.length / ratio)));
              for (let i = 0; i < feed.length; i++) {
                const position = i * ratio;
                const left = Math.floor(position);
                const right = Math.min(left + 1, input.length - 1);
                const fraction = position - left;
                feed[i] = input[left] * (1 - fraction) + input[right] * fraction;
              }
              let offset = 0;
              processor.__qaFeedTimer = setInterval(() => {
                if (typeof processor.onaudioprocess !== 'function') return;
                window.__qaFeedCount++;
                const chunk = new Float32Array(bufferSize);
                for (let i = 0; i < chunk.length; i++) chunk[i] = feed[offset++ % feed.length];
                processor.onaudioprocess({ inputBuffer: { getChannelData: () => chunk } });
              }, Math.max(10, Math.round(bufferSize / context.sampleRate * 1000)));
            });
          }
        });
        Object.defineProperty(processor, 'disconnect', {
          configurable: true,
          value: (...args) => {
            if (processor.__qaFeedTimer) clearInterval(processor.__qaFeedTimer);
            processor.__qaFeedTimer = null;
            return nativeDisconnect(...args);
          }
        });
        return processor;
      }
    });
    window.__qaMic = { context: micContext, destination: micDestination };

    document.getElementById('watchMicEnabled').checked = true;
    document.getElementById('watchMicMute').checked = false;
    document.getElementById('watchMicGain').value = '100';
    document.getElementById('watchButton').click();
    const wait = async (test, timeout = 30000) => {
      const end = Date.now() + timeout;
      while (Date.now() < end) {
        const value = await test();
        if (value) return value;
        await new Promise(resolve => setTimeout(resolve, 250));
      }
      throw new Error('انتهت مهلة اختبار نافذة شوف واسمع.');
    };
    await wait(() => document.querySelectorAll('.screen-source-card').length > 0);
    const sources = await window.abuHumaid.listScreenSources();
    const screenIndex = sources.findIndex(source => String(source.id).startsWith('screen:'));
    const index = screenIndex >= 0 ? screenIndex : 0;
    const source = sources[index];
    if (!source) throw new Error('لم يعثر التطبيق على مصدر شاشة للاختبار.');
    const cards = Array.from(document.querySelectorAll('.screen-source-card'));
    const card = cards.find(item => item.textContent.trim() === source.name) || cards[index];
    if (!card) throw new Error('لم تظهر بطاقة مصدر الشاشة المختار.');
    card.click();
    await wait(() => {
      const video = document.getElementById('watchPreview');
      const session = document.getElementById('watchSession');
      return session && !session.classList.contains('hidden') &&
        video && video.readyState >= 2 && video.videoWidth > 0;
    }, 45000);
    await wait(() => document.getElementById('watchMicStatus').textContent.includes('يلتقط'), 15000);
    await wait(() => !document.getElementById('cursorStatus').textContent.includes('--'), 10000);
    return {
      source: source.name,
      width: document.getElementById('watchPreview').videoWidth,
      height: document.getElementById('watchPreview').videoHeight,
      micStatus: document.getElementById('watchMicStatus').textContent,
      systemStatus: document.getElementById('watchSystemAudioStatus').textContent,
      nativeSystemTrackCount: window.__qaSystem.nativeTrackCount,
      cursor: document.getElementById('cursorStatus').textContent
    };
  })()`);
  record('فتح شوف واسمع والتقاط الشاشة الحي', Boolean(watchSetup.width && watchSetup.height),
    watchSetup.source + ' ' + watchSetup.width + 'x' + watchSetup.height);
  record('تشغيل مسار التقاط الميكروفون داخل شوف واسمع', /يلتقط/.test(watchSetup.micStatus), watchSetup.micStatus);
  if (watchSetup.nativeSystemTrackCount < 1) throw new Error('لم يوفر Windows مسار loopback لصوت الكمبيوتر عند مشاركة الشاشة.');
  record('توفير Windows لمسار صوت الكمبيوتر الأصلي', true, 'عدد المسارات الأصلية: ' + watchSetup.nativeSystemTrackCount);
  record('قراءة موقع مؤشر الماوس داخل جلسة المشاهدة', watchSetup.cursor.includes(',') && /[0-9]/.test(watchSetup.cursor), watchSetup.cursor);

  const screenQuestion = await cdp.evaluate(`(() => {
    document.getElementById('watchQuestionInput').value = 'اقرأ الرقم الأسود الكبير داخل الشريط الأصفر. أجب بالأرقام فقط.';
    const before = document.querySelectorAll('.message-row.assistant .message-content').length;
    document.getElementById('analyzeCurrentFrameButton').click();
    return before;
  })()`);
  const screenMessages = await waitUntil(async () => {
    const current = await assistantMessages();
    return current.length > screenQuestion ? current : null;
  }, 360000, 'تحليل لقطة الشاشة الملتقطة من نافذة شوف واسمع', 1000);
  const screenAnswer = screenMessages[screenMessages.length - 1] || '';
  if (!/7391/.test(screenAnswer.replace(/[^0-9]/g, ''))) {
    throw new Error('التقط التطبيق الشاشة لكنه لم يقرأ علامة الاختبار من الصورة: ' + screenAnswer);
  }
  record('فهم لقطة شاشة حقيقية من واجهة شوف واسمع', true, screenAnswer.slice(0, 120));
  await captureScreenshot('watch-session.png');

  const audioCapture = await cdp.evaluate(`(async () => {
    await new Promise(resolve => setTimeout(resolve, 3500));
    return {
      micLevel: document.getElementById('watchMicLevel').style.width,
      systemStatus: document.getElementById('watchSystemAudioStatus').textContent,
      systemLevel: document.getElementById('watchSystemAudioLevel').style.width,
      micContextState: window.__qaMic.context.state,
      micTrack: window.__qaMic.destination.stream.getAudioTracks()[0]?.readyState,
      micEnabled: document.getElementById('watchMicEnabled').checked,
      micMuted: document.getElementById('watchMicMute').checked,
      micGain: document.getElementById('watchMicGain').value,
      systemEnabled: document.getElementById('watchSystemAudioEnabled').checked,
      systemMuted: document.getElementById('watchSystemAudioMute').checked,
      systemGain: document.getElementById('watchSystemAudioGain').value,
      processorCount: window.__qaProcessorCount,
      feedCount: window.__qaFeedCount
    };
  })()`);
  if (!/يلتقط/.test(audioCapture.systemStatus)) {
    throw new Error('لم يتم إنشاء مسار صوت الكمبيوتر عبر الالتقاط: ' + audioCapture.systemStatus);
  }
  if (audioCapture.systemProcessorCount < 2 || parseFloat(audioCapture.systemLevel) <= 0 || parseFloat(audioCapture.micLevel) <= 0) throw new Error('إشارة صوت الالتقاط صفر. ' + JSON.stringify(audioCapture));
  record('التقاط صوت الكمبيوتر أثناء مشاركة الشاشة', true,
    audioCapture.systemStatus + '، مستوى الإشارة ' + audioCapture.systemLevel + '، مسار Windows الأصلي: ' + watchSetup.nativeSystemTrackCount);

  await cdp.evaluate('document.getElementById("analyzeRecentAudioButton").click()');
  const transcript = await waitUntil(async () => {
    const micText = await cdp.evaluate('document.getElementById("watchMicTranscript").textContent');
    return /hello|abu|humaid/i.test(micText) ? micText : null;
  }, 180000, 'تفريغ الصوت الملتقط من مسار الميكروفون', 1000);
  record('فهم صوت الميكروفون الملتقط من داخل شوف واسمع', true, transcript.slice(0, 120));
  const systemTranscript = await waitUntil(async () => {
    const text = await cdp.evaluate('document.getElementById("watchSystemTranscript").textContent');
    return /hello|abu|humaid/i.test(text) ? text : null;
  }, 180000, 'تفريغ صوت الكمبيوتر الملتقط', 1000);
  record('فهم صوت الكمبيوتر الملتقط من داخل شوف واسمع', true, systemTranscript.slice(0, 120));

  await cdp.evaluate('(async () => { document.getElementById("stopWatchButton").click(); const marker = document.getElementById("qa-screen-marker"); if (marker) marker.remove(); if (window.__qaMic?.context) await window.__qaMic.context.close();  })()');
  const audioChatExpression = '(async () => { const response = await window.abuHumaid.sendToModel({ messages: [{ role: "user", content: "Respond naturally to the spoken greeting in this audio." }], attachments: [{ name: "voice-message.wav", kind: "audio", dataBase64: ' + JSON.stringify(audioBase64) + ' }] }); return String(response.content || ""); })()';
  const audioChatAnswer = await cdp.evaluate(audioChatExpression);
  if (!/hello|abu|humaid|أهلاً|اهلا|أبو حميد/i.test(audioChatAnswer)) throw new Error('فشل اختبار الرسائل الصوتية في المحادثة: ' + audioChatAnswer);
  record('المحادثة الصوتية بالنموذج نفسه', true, audioChatAnswer.slice(0, 120));
  report.modelBytes = fs.existsSync(modelPath) ? fs.statSync(modelPath).size : 0;
  report.modelSha256Marker = fs.existsSync(markerPath) ? fs.readFileSync(markerPath, 'utf8').trim() : null;
  report.mmprojBytes = fs.existsSync(mmprojPath) ? fs.statSync(mmprojPath).size : 0;
  record('استمرار المحادثة دون تكرار الردود', report.turns.length === 3 && new Set(report.turns.map((turn) => turn.answer)).size === 3, 'وصلت ثلاثة ردود مختلفة لثلاثة طلبات متنوعة في الجلسة نفسها');
  report.passed = true;
}

function collectDiagnosticLogs() {
  for (const name of ['model-chat.log', 'model-download.log']) {
    try {
      const source = path.join(dataDirectory, 'logs', name);
      if (fs.existsSync(source)) fs.copyFileSync(source, path.join(artifacts, name));
    } catch {}
  }
}

main().catch(async (error) => {
  report.error = String(error?.stack || error);
  process.stderr.write('WINDOWS QA FAILED: ' + report.error + '\n');
  try { if (cdp) await captureScreenshot('failure.png'); } catch {}
  process.exitCode = 1;
}).finally(async () => {
  report.finishedAt = new Date().toISOString();
  collectDiagnosticLogs();
  try { fs.writeFileSync(path.join(artifacts, 'report.json'), JSON.stringify(report, null, 2) + '\n', 'utf8'); } catch {}
  try { if (cdp) cdp.close(); } catch {}
  if (appProcess && appProcess.pid) {
    try {
      const killer = spawn('taskkill.exe', ['/PID', String(appProcess.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      await new Promise((resolve) => killer.once('exit', resolve));
    } catch { try { appProcess.kill(); } catch {} }
  }
  try { if (stdoutFd !== null) fs.closeSync(stdoutFd); } catch {}
  try { if (stderrFd !== null) fs.closeSync(stderrFd); } catch {}
});
