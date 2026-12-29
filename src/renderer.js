'use strict';

const $ = (id) => document.getElementById(id);
const state = {
  info: null,
  settings: null,
  history: { threads: [], activeThreadId: null },
  attachments: [],
  quoteContext: '',
  busy: false,
  recognition: null,
  voiceActive: false,
  voiceUnsubscribe: null,
  modelReady: false,
  modelUnsubscribe: null,
  memories: [],
  memorySuggestions: [],
  editingMemoryId: null,
  appearanceDraft: null,
  updateUnsubscribe: null,
  performanceUnsubscribe: null,
  lastResponseMs: null,
  update: { available: false, downloaded: false, checking: false },
  seeHear: {
    active: false,
    displayStream: null,
    micStream: null,
    audioContext: null,
    audioNodes: {},
    audioBuffers: { mic: [], system: [] },
    audioSampleCounts: { mic: 0, system: 0 },
    frames: [],
    frameTimer: null,
    cursorTimer: null,
    sourceName: '',
    lastCursor: null,
    wasWakeActive: false
  }
};

function makeId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function toast(message) {
  const el = $('toast');
  el.textContent = message;
  el.classList.remove('hidden');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.add('hidden'), 3600);
}

function activeThread() {
  return state.history.threads.find((thread) => thread.id === state.history.activeThreadId) || null;
}

async function persistHistory() {
  try { await window.abuHumaid.saveHistory(state.history); }
  catch (error) { toast('تعذر حفظ المحادثة: ' + error.message); }
}

function createThread() {
  const thread = { id: makeId(), title: 'محادثة جديدة', updatedAt: new Date().toISOString(), messages: [] };
  state.history.threads.unshift(thread);
  state.history.activeThreadId = thread.id;
  state.attachments = [];
  state.quoteContext = '';
  renderAll();
  persistHistory();
  $('promptInput').focus();
}

function setActiveThread(id) {
  state.history.activeThreadId = id;
  state.attachments = [];
  state.quoteContext = '';
  renderAll();
  persistHistory();
}

function escapePlain(value) {
  return String(value ?? '');
}

function renderSidebar() {
  const list = $('threadList');
  list.replaceChildren();
  for (const thread of state.history.threads) {
    const button = document.createElement('button');
    button.className = 'thread-item' + (thread.id === state.history.activeThreadId ? ' active' : '');
    button.textContent = thread.title || 'محادثة جديدة';
    button.title = button.textContent;
    button.addEventListener('click', () => setActiveThread(thread.id));
    list.appendChild(button);
  }
}

function addMessageElement(parent, message) {
  const row = document.createElement('article');
  row.className = 'message-row ' + (message.role === 'user' ? 'user' : 'assistant');
  const avatar = document.createElement('div');
  avatar.className = 'message-avatar';
  avatar.textContent = message.role === 'user' ? 'أنت' : 'أ';
  const body = document.createElement('div');
  body.className = 'message-body';
  const name = document.createElement('div');
  name.className = 'message-name';
  name.textContent = message.role === 'user' ? 'أنت' : 'أبو حميد';
  const content = document.createElement('div');
  content.className = 'message-content';
  content.dataset.role = message.role;
  if (message.quote) {
    const quote = document.createElement('blockquote');
    quote.className = 'message-quote';
    quote.textContent = message.quote;
    content.appendChild(quote);
  }
  const text = document.createElement('span');
  text.textContent = escapePlain(message.content);
  content.appendChild(text);
  if (message.attachments && message.attachments.length) {
    const attached = document.createElement('div');
    attached.className = 'message-attachments';
    attached.textContent = 'المرفقات: ' + message.attachments.map((item) => item.name).join('، ');
    content.appendChild(attached);
  }
  body.append(name, content);
  if (message.createdAt) {
    const meta = document.createElement('div');
    meta.className = 'message-meta';
    meta.textContent = new Date(message.createdAt).toLocaleTimeString('ar-JO', { hour: '2-digit', minute: '2-digit' });
    body.appendChild(meta);
  }
  row.append(avatar, body);
  parent.appendChild(row);
}

function renderMessages() {
  const container = $('messages');
  container.replaceChildren();
  const thread = activeThread();
  $('pageTitle').textContent = thread ? thread.title : 'محادثة جديدة';
  if (!thread || !thread.messages.length) {
    const welcome = document.createElement('div');
    welcome.className = 'welcome';
    welcome.innerHTML = '<div class="welcome-symbol">أ</div><h1>أنا أبو حميد</h1><p>احكِ معي بشكل طبيعي. أرسل رسالتك حتى أبدأ.</p><div class="welcome-hints"><div><span>◌</span><strong>محادثة ذكية</strong><small>سجلّك يبقى على جهازك</small></div><div><span>⌁</span><strong>صوت ومرفقات</strong><small>إدخال صوتي وملفات عند الحاجة</small></div><div><span>◇</span><strong>مساعدك الشخصي</strong><small>أدوات عند الحاجة</small></div></div>';
    container.appendChild(welcome);
    return;
  }
  for (const message of thread.messages) {
    if (message.role === 'assistant' || message.role === 'user') addMessageElement(container, message);
  }
  container.scrollTop = container.scrollHeight;
}

function renderAttachments() {
  const list = $('attachmentList');
  list.replaceChildren();
  state.attachments.forEach((item, index) => {
    const chip = document.createElement('div');
    chip.className = 'attachment-chip';
    const label = document.createElement('span');
    label.textContent = (item.kind === 'unsupported' ? 'غير مدعوم: ' : '') + item.name;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '×';
    remove.setAttribute('aria-label', 'إزالة المرفق');
    remove.addEventListener('click', () => {
      state.attachments.splice(index, 1);
      renderAttachments();
    });
    chip.append(label, remove);
    list.appendChild(chip);
  });
}

function renderQuote() {
  $('quoteBar').classList.toggle('hidden', !state.quoteContext);
  $('quoteText').textContent = state.quoteContext;
}

function renderAll() {
  renderSidebar();
  renderMessages();
  renderAttachments();
  renderQuote();
  document.getElementById('appShell').classList.toggle('sidebar-collapsed', Boolean(state.settings && state.settings.appearance.sidebarCollapsed));
}

function setBusy(value) {
  state.busy = value;
  if ($('performanceThinking')) $('performanceThinking').textContent = value ? 'يعالج طلبك الآن' : 'بانتظار رسالتك';
  $('sendButton').disabled = value;
  $('promptInput').disabled = value;
  $('modelStatus').textContent = value ? 'أبو حميد يفكر...' : (state.modelReady ? 'أبو حميد جاهز' : 'النموذج يعمل عند إرسال رسالة');
}

function buildModelMessages(thread) {
  return thread.messages
    .filter((message) => message.role === 'user' || message.role === 'assistant')
    .map((message) => ({
      role: message.role,
      content: message.role === 'user' && message.quote
        ? 'النص المقتبس من ردك السابق:\n' + message.quote + '\n\nطلبي: ' + message.content
        : message.content
    }));
}




function handleUpdateEvent(payload) {
  if (!payload || typeof payload !== 'object') return;
  const button = $('updateButton');
  const label = $('updateStatus');
  if (payload.event === 'checking') {
    state.update.checking = true;
    button.disabled = true;
    button.textContent = 'جارٍ التحقق...';
    label.textContent = payload.message || 'أتحقق من وجود تحديث...';
  } else if (payload.event === 'available') {
    state.update.checking = false;
    state.update.available = true;
    state.update.downloaded = false;
    state.update.version = payload.version || null;
    button.disabled = false;
    button.textContent = 'تنزيل ' + (payload.version || 'التحديث');
    label.textContent = payload.message || 'يتوفر تحديث جديد.';
  } else if (payload.event === 'not-available') {
    state.update.checking = false;
    state.update.available = false;
    state.update.downloaded = false;
    button.disabled = false;
    button.textContent = 'تحقق من التحديثات';
    label.textContent = payload.message || 'أنت تستخدم أحدث إصدار.';
  } else if (payload.event === 'progress') {
    state.update.checking = false;
    button.disabled = true;
    button.textContent = 'تنزيل ' + Math.floor(payload.percent || 0) + '%';
    label.textContent = payload.message || 'جارٍ تنزيل التحديث...';
  } else if (payload.event === 'downloaded') {
    state.update.checking = false;
    state.update.available = true;
    state.update.downloaded = true;
    button.disabled = false;
    button.textContent = 'تثبيت وإعادة التشغيل';
    label.textContent = payload.message || 'اكتمل تنزيل التحديث.';
  } else if (payload.event === 'error') {
    state.update.checking = false;
    button.disabled = false;
    button.textContent = state.update.available
      ? (state.update.downloaded ? 'تثبيت وإعادة التشغيل' : 'إعادة محاولة التنزيل')
      : 'إعادة المحاولة';
    label.textContent = payload.message || 'تعذر تنفيذ عملية التحديث.';
  }
}

async function handleUpdateButton() {
  const button = $('updateButton');
  button.disabled = true;
  try {
    if (state.update.downloaded) {
      await window.abuHumaid.installUpdate();
      return;
    }
    if (state.update.available) {
      button.textContent = 'جارٍ بدء التنزيل...';
      await window.abuHumaid.downloadUpdate();
      return;
    }
    button.textContent = 'جارٍ التحقق...';
    const result = await window.abuHumaid.checkForUpdates();
    if (!result.available) {
      state.update.checking = false;
      state.update.available = false;
      button.textContent = 'تحقق من التحديثات';
      button.disabled = false;
      $('updateStatus').textContent = 'أنت تستخدم أحدث إصدار.';
    }
  } catch (error) {
    button.disabled = false;
    button.textContent = 'إعادة المحاولة';
    $('updateStatus').textContent = error.message;
    toast('تعذر التحقق من التحديثات: ' + error.message);
  }
}

function handleModelEvent(payload) {
  if (!payload || typeof payload !== 'object') return;
  if (payload.event === 'download') {
    const percent = Number.isFinite(payload.percent) ? payload.percent + '%' : '';
    $('modelStatus').textContent = percent ? 'تنزيل نموذج أبو حميد ' + percent : 'تنزيل نموذج أبو حميد...';
    return;
  }
  if (payload.event === 'status') {
    state.modelReady = payload.status === 'ready';
    $('modelStatus').textContent = payload.message || 'تهيئة النموذج المحلي...';
    return;
  }
  if (payload.event === 'error') {
    state.modelReady = false;
    $('modelStatus').textContent = 'تعذر تشغيل النموذج';
    toast(payload.message || 'تعذر تشغيل النموذج المحلي.');
  }
}

function handlePerformanceEvent(payload) {
  if (!payload || typeof payload !== 'object') return;
  $('performanceCpu').textContent = Number(payload.cpuPercent || 0) + '%';
  $('performanceRam').textContent = Number(payload.ramMb || 0).toLocaleString('en-US') + ' MB';
  $('performanceModelState').textContent = payload.modelRunning
    ? 'النموذج يعمل'
    : payload.modelInstalled ? 'النموذج مثبت' : 'النموذج غير مثبت';
  $('performanceModelName').textContent = payload.modelName || 'غير معروف';
  if ($('performanceThinking') && !state.busy) $('performanceThinking').textContent = payload.modelRunning ? 'النموذج جاهز' : 'بانتظار رسالتك';
}

function updateVoiceUi(message) {
  const active = state.voiceActive;
  if ($('wakeWordInput')) $('wakeWordInput').checked = Boolean(state.settings?.speech?.wakeWordEnabled);
  if (message && $('settingsFeedback')) $('settingsFeedback').textContent = message;
}

async function setWakeWordEnabled(enabled, persist = true) {
  if (persist && state.settings) {
    state.settings = await window.abuHumaid.saveSettings({ speech: { wakeWordEnabled: enabled } });
  }
  if (enabled) {
    state.voiceActive = true;
    updateVoiceUi('تجهيز محرك الصوت...');
    try {
      await window.abuHumaid.startVoice();
    } catch (error) {
      state.voiceActive = false;
      updateVoiceUi('تعذر تشغيل الاستماع');
      toast('تعذر تشغيل استماع أبو حميد: ' + error.message);
      if (state.settings) {
        state.settings.speech.wakeWordEnabled = false;
        await window.abuHumaid.saveSettings({ speech: { wakeWordEnabled: false } }).catch(() => {});
      }
    }
  } else {
    state.voiceActive = false;
    updateVoiceUi('الاستماع متوقف');
    await window.abuHumaid.stopVoice();
  }
  if ($('wakeWordInput')) $('wakeWordInput').checked = Boolean(state.settings?.speech?.wakeWordEnabled);
}

async function handleVoiceEvent(payload) {
  if (!payload || typeof payload !== 'object') return;
  if (payload.event === 'download') {
    const percent = Number.isFinite(payload.percent) ? payload.percent + '%' : '...';
    updateVoiceUi('تنزيل نموذج الصوت ' + percent);
    return;
  }
  if (payload.event === 'status') {
    state.voiceActive = payload.status !== 'stopped';
    updateVoiceUi(payload.message || '');
    return;
  }
  if (payload.event === 'wake') {
    state.voiceActive = true;
    updateVoiceUi('تفضل، أنا معك');
    return;
  }
  if (payload.event === 'utterance_audio') {
    const audioBase64 = String(payload.audio_base64 || '').trim();
    if (!audioBase64 || state.busy) return;
    await window.abuHumaid.controlVoice('pause');
    updateVoiceUi('أبو حميد يستمع إلى رسالتك الصوتية...');
    $('promptInput').value = '';
    await sendMessage({ voice: true, audioBase64 });
    return;
  }
  if (payload.event === 'utterance') {
    const utterance = String(payload.text || '').trim();
    if (!utterance || state.busy) return;
    await window.abuHumaid.controlVoice('pause');
    updateVoiceUi('أبو حميد يعالج كلامك...');
    $('promptInput').value = utterance;
    await sendMessage({ voice: true });
    return;
  }
  if (payload.event === 'session_end') {
    updateVoiceUi('انتهت المحادثة، أبو حميد عاد ينتظر النداء');
    return;
  }
  if (payload.event === 'error') {
    state.voiceActive = false;
    updateVoiceUi('تعذر تشغيل الصوت');
    toast(payload.message || 'حدث خطأ في محرك الصوت.');
    if (state.settings) {
      state.settings.speech.wakeWordEnabled = false;
      await window.abuHumaid.saveSettings({ speech: { wakeWordEnabled: false } }).catch(() => {});
    }
  }
}

function speak(text, options = {}) {
  const force = Boolean(options.force);
  const onEnd = typeof options.onEnd === 'function' ? options.onEnd : () => {};
  if ((!force && (!state.settings || !state.settings.speech.speakReplies)) || !('speechSynthesis' in window)) {
    onEnd();
    return;
  }
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = state.settings?.speech?.locale || 'ar-JO';
  const voices = window.speechSynthesis.getVoices();
  const preferred = voices.find((voice) => voice.lang.toLowerCase().startsWith('ar'));
  if (preferred) utterance.voice = preferred;
  utterance.onend = onEnd;
  utterance.onerror = onEnd;
  window.speechSynthesis.speak(utterance);
}

async function sendMessage(options = {}) {
  if (state.busy) return;
  const voiceInput = Boolean(options.voice);
  const audioBase64 = typeof options.audioBase64 === 'string' ? options.audioBase64 : '';
  const text = $('promptInput').value.trim() || (audioBase64 ? 'استمع إلى رسالتي الصوتية وأجبني. تجاهل عبارة أبو حميد في بداية التسجيل إن ظهرت.' : '');
  if (!text && !state.attachments.length) return;
  let thread = activeThread();
  if (!thread) {
    createThread();
    thread = activeThread();
  }
  const attachmentsForRequest = state.attachments.filter((item) => item.kind === 'image' || item.kind === 'text');
  if (audioBase64) attachmentsForRequest.push({ name: 'voice-message.wav', kind: 'audio', dataBase64: audioBase64 });
  const visibleAttachments = state.attachments.map((item) => ({ name: item.name, kind: item.kind }));
  if (audioBase64) visibleAttachments.push({ name: 'رسالة صوتية', kind: 'audio' });
  const message = {
    id: makeId(), role: 'user', content: text, quote: state.quoteContext,
    attachments: visibleAttachments, createdAt: new Date().toISOString()
  };
  thread.messages.push(message);
  if (thread.title === 'محادثة جديدة') {
    const titleSource = text || visibleAttachments[0]?.name || 'محادثة جديدة';
    thread.title = titleSource.length > 34 ? titleSource.slice(0, 34) + '…' : titleSource;
  }
  thread.updatedAt = message.createdAt;
  state.attachments = [];
  state.quoteContext = '';
  $('promptInput').value = '';
  $('promptInput').style.height = 'auto';
  renderAll();
  await persistHistory();
  setBusy(true);

  const requestStartedAt = performance.now();
  try {
    const response = await window.abuHumaid.sendToModel({
      messages: buildModelMessages(thread),
      attachments: attachmentsForRequest
    });
    state.lastResponseMs = Math.round(performance.now() - requestStartedAt);
    $('performanceLatency').textContent = (state.lastResponseMs / 1000).toFixed(1) + ' ثانية';
    $('performanceThinking').textContent = 'اكتمل الرد';
    const answer = String(response.content || '').trim();
    thread.messages.push({ id: makeId(), role: 'assistant', content: answer, createdAt: new Date().toISOString() });
    thread.updatedAt = new Date().toISOString();
    await persistHistory();
    renderAll();
    window.abuHumaid.autoSaveMemories(thread.messages).then((result) => {
      if (Array.isArray(result?.saved) && result.saved.length) {
        if (!$('memoryModal').classList.contains('hidden')) loadMemories().catch(() => {});
        toast('حفظ أبو حميد ' + result.saved.length + ' معلومة مهمة في الذاكرة.');
      }
    }).catch(() => {});
    speak(answer, { force: voiceInput, onEnd: () => { if (voiceInput) window.abuHumaid.controlVoice('resume').catch(() => {}); } });
  } catch (error) {
    thread.messages.push({
      id: makeId(), role: 'assistant',
      content: 'تعذر إكمال طلب أبو حميد.\n' + String(error?.message || error || 'لم تصل تفاصيل الخطأ من محرك النموذج.').trim(),
      createdAt: new Date().toISOString()
    });
    await persistHistory();
    $('modelStatus').textContent = 'حدث خطأ أثناء المحادثة';
    renderAll();
    if (voiceInput) speak('واجهت مشكلة: ' + String(error?.message || error || 'خطأ غير معروف'), { force: true, onEnd: () => window.abuHumaid.controlVoice('resume').catch(() => {}) });
  } finally {
    setBusy(false);
    $('promptInput').focus();
  }
}

async function chooseAttachments() {
  try {
    const files = await window.abuHumaid.pickFiles();
    if (!files.length) return;
    state.attachments.push(...files);
    state.attachments = state.attachments.slice(0, 8);
    renderAttachments();
    const unsupported = files.filter((item) => item.kind === 'unsupported');
    if (unsupported.length) toast('بعض أنواع الملفات تظهر في المحادثة فقط ولا تُرسل للنموذج حالياً.');
  } catch (error) {
    toast('تعذر فتح الملفات: ' + error.message);
  }
}

function startDictation() {
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Recognition) {
    toast('التعرف الصوتي غير متاح في هذه البيئة. استخدم الكتابة حالياً.');
    return;
  }
  if (state.recognition) {
    try { state.recognition.stop(); } catch {}
    state.recognition = null;
    $('micButton').classList.remove('recording');
    if (state.voiceActive) window.abuHumaid.controlVoice('resume').catch(() => {});
    return;
  }
  if (state.voiceActive) window.abuHumaid.controlVoice('pause').catch(() => {});
  const recognition = new Recognition();
  recognition.lang = state.settings?.speech?.locale || 'ar-JO';
  recognition.continuous = false;
  recognition.interimResults = true;
  state.recognition = recognition;
  $('micButton').classList.add('recording');
  recognition.onresult = (event) => {
    let transcript = '';
    for (let i = event.resultIndex; i < event.results.length; i++) {
      transcript += event.results[i][0].transcript;
    }
    $('promptInput').value = transcript;
    autoGrowInput();
  };
  recognition.onerror = (event) => toast('تعذر التعرف على الصوت: ' + event.error);
  recognition.onend = () => {
    state.recognition = null;
    $('micButton').classList.remove('recording');
    if (state.voiceActive) window.abuHumaid.controlVoice('resume').catch(() => {});
    $('promptInput').focus();
  };
  try { recognition.start(); }
  catch {
    state.recognition = null;
    $('micButton').classList.remove('recording');
    if (state.voiceActive) window.abuHumaid.controlVoice('resume').catch(() => {});
    toast('تعذر تشغيل المايك.');
  }
}

function autoGrowInput() {
  const input = $('promptInput');
  input.style.height = 'auto';
  input.style.height = Math.min(input.scrollHeight, 170) + 'px';
}


const BACKGROUND_GRADIENTS = {
  forest: {
    app: 'linear-gradient(135deg, #1c2b25, #131922 75%)',
    chat: 'linear-gradient(135deg, rgba(45,67,54,.78), rgba(31,42,62,.72))'
  },
  ocean: {
    app: 'linear-gradient(135deg, #112b3a, #172239 75%)',
    chat: 'linear-gradient(135deg, rgba(23,67,91,.78), rgba(35,49,82,.72))'
  },
  violet: {
    app: 'linear-gradient(135deg, #30203d, #17192b 75%)',
    chat: 'linear-gradient(135deg, rgba(83,47,103,.74), rgba(42,48,82,.7))'
  },
  sunset: {
    app: 'linear-gradient(135deg, #432c2a, #231c2b 75%)',
    chat: 'linear-gradient(135deg, rgba(116,63,49,.72), rgba(65,43,75,.72))'
  },
  none: {
    app: 'linear-gradient(135deg, #101114, #101114)',
    chat: 'linear-gradient(135deg, rgba(16,17,20,.2), rgba(16,17,20,.2))'
  }
};

function appearanceDefaults() {
  return {
    ...(state.settings?.appearance || {}),
    appBackgroundDataUrl: state.settings?.appearance?.appBackgroundDataUrl || null,
    chatBackgroundDataUrl: state.settings?.appearance?.chatBackgroundDataUrl || null,
    appBackgroundName: state.settings?.appearance?.appBackgroundName || '',
    chatBackgroundName: state.settings?.appearance?.chatBackgroundName || '',
    panelOpacity: Number(state.settings?.appearance?.panelOpacity ?? 0.92),
    chatOverlayOpacity: Number(state.settings?.appearance?.chatOverlayOpacity ?? 0.84),
    backgroundBlur: Number(state.settings?.appearance?.backgroundBlur ?? 0),
    gradient: state.settings?.appearance?.gradient || 'forest',
    theme: state.settings?.appearance?.theme || 'dark',
    animatedBackground: Boolean(state.settings?.appearance?.animatedBackground)
  };
}

function applyAppearance(appearance = state.appearanceDraft || appearanceDefaults()) {
  const root = document.documentElement;
  const gradients = BACKGROUND_GRADIENTS[appearance.gradient] || BACKGROUND_GRADIENTS.forest;
  root.dataset.theme = appearance.theme === 'light' ? 'light' : 'dark';
  root.style.setProperty('--app-bg-image', appearance.appBackgroundDataUrl ? 'url("' + appearance.appBackgroundDataUrl + '")' : 'none');
  root.style.setProperty('--chat-bg-image', appearance.chatBackgroundDataUrl ? 'url("' + appearance.chatBackgroundDataUrl + '")' : 'none');
  root.style.setProperty('--app-bg-gradient', gradients.app);
  root.style.setProperty('--chat-bg-gradient', gradients.chat);
  root.style.setProperty('--app-panel-opacity', String(appearance.panelOpacity ?? 0.92));
  root.style.setProperty('--chat-overlay-opacity', String(appearance.chatOverlayOpacity ?? 0.84));
  root.style.setProperty('--background-blur', String(appearance.backgroundBlur ?? 0) + 'px');
  $('appShell').classList.toggle('animated-background', Boolean(appearance.animatedBackground));
}

function updateAppearanceDraft() {
  if (!state.appearanceDraft) state.appearanceDraft = appearanceDefaults();
  state.appearanceDraft.theme = $('themeInput').value;
  state.appearanceDraft.gradient = $('backgroundGradientInput').value;
  state.appearanceDraft.panelOpacity = Number($('panelOpacityInput').value) / 100;
  state.appearanceDraft.chatOverlayOpacity = Number($('chatOpacityInput').value) / 100;
  state.appearanceDraft.backgroundBlur = Number($('backgroundBlurInput').value);
  state.appearanceDraft.animatedBackground = $('animatedBackgroundInput').checked;
  $('panelOpacityValue').textContent = $('panelOpacityInput').value + '%';
  $('chatOpacityValue').textContent = $('chatOpacityInput').value + '%';
  $('backgroundBlurValue').textContent = $('backgroundBlurInput').value + 'px';
  applyAppearance(state.appearanceDraft);
}

function populateAppearanceSettings() {
  state.appearanceDraft = appearanceDefaults();
  const appearance = state.appearanceDraft;
  $('themeInput').value = appearance.theme || 'dark';
  $('backgroundGradientInput').value = appearance.gradient;
  $('panelOpacityInput').value = Math.round(appearance.panelOpacity * 100);
  $('chatOpacityInput').value = Math.round(appearance.chatOverlayOpacity * 100);
  $('backgroundBlurInput').value = appearance.backgroundBlur;
  $('animatedBackgroundInput').checked = appearance.animatedBackground;
  $('appBackgroundName').textContent = appearance.appBackgroundName || (appearance.appBackgroundDataUrl ? 'صورة محفوظة' : 'الخلفية الافتراضية');
  $('chatBackgroundName').textContent = appearance.chatBackgroundName || (appearance.chatBackgroundDataUrl ? 'صورة محفوظة' : 'الخلفية الافتراضية');
  updateAppearanceDraft();
}

async function chooseBackground(target) {
  try {
    const selected = await window.abuHumaid.pickBackground();
    if (!selected) return;
    if (!state.appearanceDraft) state.appearanceDraft = appearanceDefaults();
    if (target === 'app') {
      state.appearanceDraft.appBackgroundDataUrl = selected.dataUrl;
      state.appearanceDraft.appBackgroundName = selected.name;
      $('appBackgroundName').textContent = selected.name;
    } else {
      state.appearanceDraft.chatBackgroundDataUrl = selected.dataUrl;
      state.appearanceDraft.chatBackgroundName = selected.name;
      $('chatBackgroundName').textContent = selected.name;
    }
    applyAppearance(state.appearanceDraft);
  } catch (error) {
    toast('تعذر اختيار الخلفية: ' + error.message);
  }
}

function clearBackground(target) {
  if (!state.appearanceDraft) state.appearanceDraft = appearanceDefaults();
  if (target === 'app') {
    state.appearanceDraft.appBackgroundDataUrl = null;
    state.appearanceDraft.appBackgroundName = '';
    $('appBackgroundName').textContent = 'الخلفية الافتراضية';
  } else {
    state.appearanceDraft.chatBackgroundDataUrl = null;
    state.appearanceDraft.chatBackgroundName = '';
    $('chatBackgroundName').textContent = 'الخلفية الافتراضية';
  }
  applyAppearance(state.appearanceDraft);
}

function closeSettings() {
  $('settingsModal').classList.add('hidden');
  state.appearanceDraft = null;
  applyAppearance(state.settings?.appearance || {});
}

function openSettings() {
  $('modelUrlInput').value = state.settings.model.baseUrl;
  $('modelNameInput').value = state.settings.model.name;
  $('performanceModeInput').value = state.settings.performance?.mode || 'balanced';
  $('wakeWordInput').checked = Boolean(state.settings.speech.wakeWordEnabled);
  $('speakRepliesInput').checked = Boolean(state.settings.speech.speakReplies);
  $('speechLocaleInput').value = state.settings.speech.locale || 'ar-JO';
  $('settingsDataLocation').textContent = state.info?.dataDirectory || 'غير معروف';
  populateAppearanceSettings();
  $('settingsFeedback').textContent = '';
  $('settingsModal').classList.remove('hidden');
}

async function saveSettings() {
  try {
    const next = await window.abuHumaid.saveSettings({
      model: {
        baseUrl: $('modelUrlInput').value.trim(),
        name: $('modelNameInput').value.trim() || 'AbuHumaid'
      },
      performance: { mode: $('performanceModeInput').value },
      appearance: state.appearanceDraft || appearanceDefaults(),
      speech: {
        wakeWordEnabled: $('wakeWordInput').checked,
        speakReplies: $('speakRepliesInput').checked,
        locale: $('speechLocaleInput').value
      }
    });
    state.settings = next;
    state.appearanceDraft = null;
    applyAppearance(next.appearance);
    await setWakeWordEnabled(Boolean(next.speech.wakeWordEnabled), false);
    $('settingsFeedback').textContent = 'تم الحفظ';
    toast('تم حفظ إعدادات أبو حميد.');
    renderAll();
  } catch (error) {
    $('settingsFeedback').textContent = error.message;
  }
}


async function loadMemories() {
  const store = await window.abuHumaid.getMemories();
  state.memories = Array.isArray(store.items) ? store.items : [];
  renderMemories();
}

function clearMemoryEditor() {
  state.editingMemoryId = null;
  $('memoryNameInput').value = '';
  $('memoryCategoryInput').value = 'عام';
  $('memoryContentInput').value = '';
  $('memoryEditorTitle').textContent = 'إضافة ذكرى';
  $('saveMemoryButton').textContent = 'حفظ الذكرى';
  $('cancelMemoryEditButton').classList.add('hidden');
  $('memoryEditorFeedback').textContent = '';
}

function openMemoryModal() {
  clearMemoryEditor();
  state.memorySuggestions = [];
  renderMemorySuggestions();
  $('memoryModal').classList.remove('hidden');
  loadMemories().catch((error) => toast('تعذر تحميل الذاكرة: ' + error.message));
}

function renderMemories() {
  const container = $('memoryList');
  container.replaceChildren();
  const query = $('memorySearchInput').value.trim().toLowerCase();
  const filtered = state.memories.filter((item) => {
    const text = [item.title, item.category, item.content].join(' ').toLowerCase();
    return !query || text.includes(query);
  });
  $('memoryCount').textContent = state.memories.length + ' ذكرى';

  if (!filtered.length) {
    const empty = document.createElement('div');
    empty.className = 'memory-empty';
    empty.textContent = query ? 'لا توجد نتيجة مطابقة.' : 'لا توجد ذكريات محفوظة بعد.';
    container.appendChild(empty);
    return;
  }

  for (const item of filtered) {
    const card = document.createElement('article');
    card.className = 'memory-card';
    const head = document.createElement('div');
    head.className = 'memory-card-head';
    const titleGroup = document.createElement('div');
    titleGroup.className = 'memory-card-title';
    const title = document.createElement('strong');
    title.textContent = item.title;
    const category = document.createElement('span');
    category.className = 'memory-category';
    category.textContent = item.category || 'عام';
    titleGroup.append(title, category);
    head.appendChild(titleGroup);

    const content = document.createElement('div');
    content.className = 'memory-card-content';
    content.textContent = item.content;

    const actions = document.createElement('div');
    actions.className = 'memory-card-actions';
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.textContent = 'تعديل';
    edit.addEventListener('click', () => {
      state.editingMemoryId = item.id;
      $('memoryNameInput').value = item.title;
      $('memoryCategoryInput').value = item.category || 'عام';
      $('memoryContentInput').value = item.content;
      $('memoryEditorTitle').textContent = 'تعديل ذكرى';
      $('saveMemoryButton').textContent = 'حفظ التعديلات';
      $('cancelMemoryEditButton').classList.remove('hidden');
      $('memoryEditorFeedback').textContent = '';
      $('memoryNameInput').focus();
    });
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'danger';
    remove.textContent = 'حذف';
    remove.addEventListener('click', async () => {
      if (!window.confirm('تحذف هذه الذكرى نهائياً؟')) return;
      try {
        const store = await window.abuHumaid.deleteMemory(item.id);
        state.memories = Array.isArray(store.items) ? store.items : [];
        if (state.editingMemoryId === item.id) clearMemoryEditor();
        renderMemories();
        toast('تم حذف الذكرى.');
      } catch (error) {
        toast('تعذر حذف الذكرى: ' + error.message);
      }
    });
    actions.append(edit, remove);
    card.append(head, content, actions);
    container.appendChild(card);
  }
}

function renderMemorySuggestions() {
  const container = $('memorySuggestions');
  container.replaceChildren();
  if (!state.memorySuggestions.length) {
    const empty = document.createElement('div');
    empty.className = 'memory-empty';
    empty.textContent = 'لا توجد اقتراحات حالياً.';
    container.appendChild(empty);
    return;
  }

  state.memorySuggestions.forEach((item, index) => {
    const card = document.createElement('article');
    card.className = 'memory-suggestion-card';
    const title = document.createElement('strong');
    title.textContent = item.title;
    const category = document.createElement('span');
    category.className = 'memory-category';
    category.textContent = item.category || 'عام';
    const content = document.createElement('div');
    content.className = 'memory-card-content';
    content.textContent = item.content;
    const actions = document.createElement('div');
    actions.className = 'memory-card-actions';
    const save = document.createElement('button');
    save.type = 'button';
    save.className = 'save-suggestion';
    save.textContent = 'احفظ الذكرى';
    save.addEventListener('click', async () => {
      save.disabled = true;
      try {
        const store = await window.abuHumaid.saveMemory(item);
        state.memories = Array.isArray(store.items) ? store.items : [];
        state.memorySuggestions.splice(index, 1);
        renderMemories();
        renderMemorySuggestions();
        toast('تم حفظ الذكرى بموافقتك.');
      } catch (error) {
        save.disabled = false;
        toast('تعذر حفظ الاقتراح: ' + error.message);
      }
    });
    const dismiss = document.createElement('button');
    dismiss.type = 'button';
    dismiss.textContent = 'تجاهل';
    dismiss.addEventListener('click', () => {
      state.memorySuggestions.splice(index, 1);
      renderMemorySuggestions();
    });
    actions.append(save, dismiss);
    card.append(title, category, content, actions);
    container.appendChild(card);
  });
}

async function saveMemoryEditor() {
  const payload = {
    id: state.editingMemoryId,
    title: $('memoryNameInput').value.trim(),
    category: $('memoryCategoryInput').value.trim() || 'عام',
    content: $('memoryContentInput').value.trim()
  };
  if (!payload.title || !payload.content) {
    $('memoryEditorFeedback').textContent = 'أدخل العنوان والمعلومة أولاً.';
    return;
  }
  try {
    const store = await window.abuHumaid.saveMemory(payload);
    state.memories = Array.isArray(store.items) ? store.items : [];
    clearMemoryEditor();
    renderMemories();
    toast('تم حفظ الذكرى على جهازك.');
  } catch (error) {
    $('memoryEditorFeedback').textContent = error.message;
  }
}

async function suggestMemories() {
  const thread = activeThread();
  if (!thread || !thread.messages.length) {
    toast('ابدأ محادثة أولاً حتى أستطيع اقتراح ذكريات منها.');
    return;
  }
  const button = $('suggestMemoriesButton');
  button.disabled = true;
  button.textContent = 'أبو حميد يراجع المحادثة...';
  $('memorySuggestions').replaceChildren();
  const loading = document.createElement('div');
  loading.className = 'memory-empty';
  loading.textContent = 'أراجع المحادثة لاستخراج المعلومات الثابتة فقط...';
  $('memorySuggestions').appendChild(loading);
  try {
    const result = await window.abuHumaid.suggestMemories(thread.messages);
    state.memorySuggestions = Array.isArray(result.suggestions) ? result.suggestions : [];
    renderMemorySuggestions();
    if (!state.memorySuggestions.length) toast('لم أجد معلومات مناسبة للحفظ في هذه المحادثة.');
  } catch (error) {
    $('memorySuggestions').replaceChildren();
    const failed = document.createElement('div');
    failed.className = 'memory-empty';
    failed.textContent = error.message;
    $('memorySuggestions').appendChild(failed);
  } finally {
    button.disabled = false;
    button.textContent = 'اقتراح ذكريات من المحادثة';
  }
}

function handleSelection() {
  const selection = window.getSelection();
  if (!selection || !selection.toString().trim()) return;
  const anchor = selection.anchorNode && selection.anchorNode.parentElement;
  const message = anchor && anchor.closest('.message-content');
  if (!message || message.dataset.role !== 'assistant') return;
  state.quoteContext = selection.toString().trim().slice(0, 1200);
  renderQuote();
  $('promptInput').focus();
}


function setWatchStatus(message, error = false) {
  $('watchStatus').textContent = message;
  $('watchStatus').classList.toggle('error', Boolean(error));
}

async function openWatchModal() {
  $('watchModal').classList.remove('hidden');
  if (state.seeHear.active) {
    $('watchSourcePicker').classList.add('hidden');
    $('watchSession').classList.remove('hidden');
    $('watchCaptureIndicator').classList.remove('hidden');
    setWatchStatus('المشاهدة نشطة على ' + state.seeHear.sourceName + '.');
    return;
  }
  $('watchSourcePicker').classList.remove('hidden');
  $('watchSession').classList.add('hidden');
  $('watchCaptureIndicator').classList.add('hidden');
  setWatchStatus('اختر الشاشة أو النافذة التي تريد مشاركتها.');
  await loadScreenSources();
}

async function loadScreenSources() {
  const list = $('screenSourcesList');
  list.replaceChildren();
  const loading = document.createElement('div');
  loading.className = 'screen-source-empty';
  loading.textContent = 'جارٍ البحث عن الشاشات والنوافذ...';
  list.appendChild(loading);
  try {
    const sources = await window.abuHumaid.listScreenSources();
    list.replaceChildren();
    if (!sources.length) {
      const empty = document.createElement('div');
      empty.className = 'screen-source-empty';
      empty.textContent = 'لم يتم العثور على شاشة أو نافذة متاحة.';
      list.appendChild(empty);
      return;
    }
    for (const source of sources) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'screen-source-card';
      if (source.thumbnailUrl) {
        const image = document.createElement('img');
        image.src = source.thumbnailUrl;
        image.alt = '';
        card.appendChild(image);
      }
      const name = document.createElement('strong');
      name.textContent = source.name || 'شاشة أو نافذة';
      card.appendChild(name);
      card.addEventListener('click', () => startSeeHear(source));
      list.appendChild(card);
    }
  } catch (error) {
    list.replaceChildren();
    const failed = document.createElement('div');
    failed.className = 'screen-source-empty';
    failed.textContent = 'تعذر جلب قائمة الشاشات: ' + error.message;
    list.appendChild(failed);
  }
}

function resampleToPcm16(input, inputRate, targetRate = 16000) {
  const ratio = inputRate / targetRate;
  const outputLength = Math.floor(input.length / ratio);
  const output = new Int16Array(outputLength);
  for (let i = 0; i < outputLength; i++) {
    const position = i * ratio;
    const left = Math.floor(position);
    const right = Math.min(left + 1, input.length - 1);
    const fraction = position - left;
    const sample = input[left] * (1 - fraction) + input[right] * fraction;
    const clamped = Math.max(-1, Math.min(1, sample));
    output[i] = clamped < 0 ? clamped * 32768 : clamped * 32767;
  }
  return output;
}

function appendWatchAudio(sourceKey, samples) {
  const watch = state.seeHear;
  const maxSamples = 16000 * 15;
  watch.audioBuffers[sourceKey].push(samples);
  watch.audioSampleCounts[sourceKey] += samples.length;
  while (watch.audioSampleCounts[sourceKey] > maxSamples && watch.audioBuffers[sourceKey].length) {
    const removed = watch.audioBuffers[sourceKey].shift();
    watch.audioSampleCounts[sourceKey] -= removed.length;
  }
}

function flattenWatchAudio(sourceKey) {
  const watch = state.seeHear;
  const total = watch.audioSampleCounts[sourceKey];
  if (!total) return new Int16Array(0);
  const result = new Int16Array(total);
  let offset = 0;
  for (const chunk of watch.audioBuffers[sourceKey]) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
}

function createWavBytes(samples) {
  const bytes = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(bytes.buffer);
  const writeText = (offset, value) => {
    for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i));
  };
  writeText(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  writeText(8, 'WAVE');
  writeText(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 16000, true);
  view.setUint32(28, 32000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeText(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) view.setInt16(44 + i * 2, samples[i], true);
  return bytes;
}


function disconnectWatchAudioSource(sourceKey) {
  const group = state.seeHear.audioNodes[sourceKey];
  if (!group) return;
  for (const control of group.controls || []) {
    control.removeEventListener('input', group.updateGain);
    control.removeEventListener('change', group.updateGain);
  }
  for (const node of [group.source, group.gainNode, group.processor, group.silentOutput]) {
    try { node.disconnect(); } catch {}
  }
  delete state.seeHear.audioNodes[sourceKey];
}

async function setWatchMicEnabled(enabled) {
  if (!state.seeHear.active) return;
  const watch = state.seeHear;
  if (!enabled) {
    if (watch.micStream) {
      for (const track of watch.micStream.getTracks()) {
        try { track.stop(); } catch {}
      }
    }
    watch.micStream = null;
    disconnectWatchAudioSource('mic');
    watch.audioBuffers.mic = [];
    watch.audioSampleCounts.mic = 0;
    $('watchMicLevel').style.width = '0%';
    $('watchMicStatus').textContent = 'الميكروفون متوقف حسب اختيارك';
    return;
  }
  if (watch.micStream && watch.micStream.getAudioTracks().some((track) => track.readyState === 'live')) return;

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: false, autoGainControl: false },
      video: false
    });
    if (!watch.active || !$('watchMicEnabled').checked) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }
    watch.micStream = stream;
    attachWatchAudioCapture(stream, 'mic');
  } catch (error) {
    $('watchMicEnabled').checked = false;
    $('watchMicStatus').textContent = /NotFoundError|DevicesNotFoundError/i.test(error.name + ' ' + error.message)
      ? 'لا يوجد ميكروفون متصل حالياً. وصّله ثم فعّل الميكروفون.'
      : 'تعذر تشغيل الميكروفون: ' + error.message;
    if (!/NotFoundError|DevicesNotFoundError/i.test(error.name + ' ' + error.message)) toast('تعذر تشغيل الميكروفون: ' + error.message);
  }
}

function attachWatchAudioCapture(stream, sourceKey) {
  const audioTrack = stream.getAudioTracks()[0];
  const statusId = sourceKey === 'mic' ? 'watchMicStatus' : 'watchSystemAudioStatus';
  const levelId = sourceKey === 'mic' ? 'watchMicLevel' : 'watchSystemAudioLevel';
  const gainId = sourceKey === 'mic' ? 'watchMicGain' : 'watchSystemAudioGain';
  const muteId = sourceKey === 'mic' ? 'watchMicMute' : 'watchSystemAudioMute';
  const enabledId = sourceKey === 'mic' ? 'watchMicEnabled' : 'watchSystemAudioEnabled';

  if (!audioTrack) {
    $(statusId).textContent = sourceKey === 'mic' ? 'الميكروفون غير متاح' : 'لم يصل صوت الكمبيوتر من Windows';
    return false;
  }

  const audioContext = state.seeHear.audioContext;
  const oneTrackStream = new MediaStream([audioTrack]);
  const source = audioContext.createMediaStreamSource(oneTrackStream);
  const gainNode = audioContext.createGain();
  const processor = audioContext.createScriptProcessor(4096, 1, 1);
  const silentOutput = audioContext.createGain();
  silentOutput.gain.value = 0;

  const updateGain = () => {
    const enabled = $(enabledId).checked && !$(muteId).checked && audioTrack.enabled;
    gainNode.gain.value = enabled ? Number($(gainId).value) / 100 : 0;
    $(gainId + 'Value').textContent = $(gainId).value + '%';
  };

  updateGain();
  source.connect(gainNode);
  gainNode.connect(processor);
  processor.connect(silentOutput);
  silentOutput.connect(audioContext.destination);

  processor.onaudioprocess = (event) => {
    if (!state.seeHear.active || gainNode.gain.value === 0) {
      $(levelId).style.width = '0%';
      return;
    }
    const input = event.inputBuffer.getChannelData(0);
    let sum = 0;
    for (let i = 0; i < input.length; i++) sum += input[i] * input[i];
    const rms = Math.sqrt(sum / Math.max(1, input.length));
    $(levelId).style.width = Math.min(100, Math.round(rms * 260)) + '%';
    appendWatchAudio(sourceKey, resampleToPcm16(input, audioContext.sampleRate));
  };

  const controls = [$(gainId), $(muteId), $(enabledId)];
  for (const control of controls) control.addEventListener('input', updateGain);
  for (const control of controls) control.addEventListener('change', updateGain);
  state.seeHear.audioNodes[sourceKey] = { source, gainNode, processor, silentOutput, audioTrack, controls, updateGain };
  $(statusId).textContent = sourceKey === 'mic' ? 'الميكروفون يلتقط الصوت محلياً' : 'صوت الكمبيوتر يلتقط محلياً';
  return true;
}

function captureWatchFrame() {
  const video = $('watchPreview');
  if (!state.seeHear.active || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return null;
  const maxWidth = 640;
  const scale = Math.min(1, maxWidth / video.videoWidth);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
  canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
  const context = canvas.getContext('2d', { alpha: false });
  context.drawImage(video, 0, 0, canvas.width, canvas.height);
  const frame = {
    name: 'screen-' + new Date().toISOString().replace(/[:.]/g, '-') + '.jpg',
    dataUrl: canvas.toDataURL('image/jpeg', 0.58),
    capturedAt: new Date().toISOString()
  };
  state.seeHear.frames.push(frame);
  if (state.seeHear.frames.length > 8) state.seeHear.frames.shift();
  return frame;
}

async function updateCursorStatus() {
  if (!state.seeHear.active) return;
  try {
    const point = await window.abuHumaid.getCursorPosition();
    state.seeHear.lastCursor = point;
    $('cursorStatus').textContent = 'المؤشر (DIP): ' + point.x + ', ' + point.y;
  } catch {}
}

async function startSeeHear(sourceInfo) {
  if (state.seeHear.active) await stopSeeHear('تم إيقاف جلسة المشاهدة السابقة.');
  const selection = window.abuHumaid.selectDisplaySource(sourceInfo.id);
  if (!selection || !selection.ok) {
    setWatchStatus(selection?.message || 'تعذر اختيار الشاشة المطلوبة.', true);
    return;
  }
  state.seeHear.wasWakeActive = Boolean(state.voiceActive);
  const wakePausePromise = state.seeHear.wasWakeActive
    ? window.abuHumaid.stopVoice().catch(() => {})
    : Promise.resolve();
  let displayStreamPromise;
  try {
    displayStreamPromise = navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: 2, max: 5 } },
      audio: true
    });
    setWatchStatus('طلب إذن مشاركة الشاشة وصوت الكمبيوتر...');
    const displayStream = await displayStreamPromise;
    await wakePausePromise;
    state.seeHear.displayStream = displayStream;
    state.seeHear.sourceName = sourceInfo.name || 'الشاشة المختارة';

    const audioContext = new (window.AudioContext || window.webkitAudioContext)();
    await audioContext.resume();
    state.seeHear.audioContext = audioContext;

    const video = $('watchPreview');
    video.srcObject = displayStream;
    await video.play();

    $('watchMicStatus').textContent = $('watchMicEnabled').checked
      ? 'جارٍ تشغيل الميكروفون...'
      : 'الميكروفون متوقف حسب اختيارك';

    attachWatchAudioCapture(displayStream, 'system');
    state.seeHear.active = true;
    $('watchSourcePicker').classList.add('hidden');
    $('watchSession').classList.remove('hidden');
    $('watchCaptureIndicator').classList.remove('hidden');
    setWatchStatus('أبو حميد يشاهد ' + state.seeHear.sourceName + '. يمكنك طلب تحليل لقطة أو آخر ثوانٍ.');
    captureWatchFrame();
    state.seeHear.frameTimer = setInterval(captureWatchFrame, 1000);
    state.seeHear.cursorTimer = setInterval(updateCursorStatus, 500);

    if ($('watchMicEnabled').checked) await setWatchMicEnabled(true);
    const videoTrack = displayStream.getVideoTracks()[0];
    if (videoTrack) videoTrack.addEventListener('ended', async () => {
      await stopSeeHear('انتهت مشاركة الشاشة.');
      $('watchSession').classList.add('hidden');
      $('watchSourcePicker').classList.remove('hidden');
    });
  } catch (error) {
    await stopSeeHear();
    $('watchSourcePicker').classList.remove('hidden');
    $('watchSession').classList.add('hidden');
    setWatchStatus('تعذر بدء المشاهدة: ' + error.message, true);
  }
}

async function stopSeeHear(message = 'تم إيقاف المشاهدة والاستماع.') {
  const watch = state.seeHear;
  watch.active = false;
  try { window.abuHumaid.selectDisplaySource(null); } catch {}
  if (watch.frameTimer) clearInterval(watch.frameTimer);
  if (watch.cursorTimer) clearInterval(watch.cursorTimer);
  watch.frameTimer = null;
  watch.cursorTimer = null;

  for (const stream of [watch.displayStream, watch.micStream]) {
    if (stream) {
      for (const track of stream.getTracks()) {
        try { track.stop(); } catch {}
      }
    }
  }
  for (const sourceKey of Object.keys(watch.audioNodes)) {
    disconnectWatchAudioSource(sourceKey);
  }
  if (watch.audioContext && watch.audioContext.state !== 'closed') {
    try { await watch.audioContext.close(); } catch {}
  }
  $('watchPreview').srcObject = null;
  $('watchCaptureIndicator').classList.add('hidden');
  watch.active = false;
  watch.displayStream = null;
  watch.micStream = null;
  watch.audioContext = null;
  watch.audioNodes = {};
  watch.audioBuffers = { mic: [], system: [] };
  watch.audioSampleCounts = { mic: 0, system: 0 };
  watch.frames = [];
  watch.lastCursor = null;
  $('cursorStatus').textContent = 'موقع المؤشر: --';
  $('watchMicLevel').style.width = '0%';
  $('watchSystemAudioLevel').style.width = '0%';
  if (watch.wasWakeActive) {
    watch.wasWakeActive = false;
    if (state.settings?.speech?.wakeWordEnabled) {
      await setWakeWordEnabled(true, false);
    }
  }
  if (message) setWatchStatus(message);
}

async function submitSeeHearAnalysis(question, frames = []) {
  if (state.busy) {
    toast('أبو حميد يعالج طلباً آخر حالياً.');
    return;
  }
  const thread = activeThread() || (createThread(), activeThread());
  const selectedFrames = frames.slice(-8);
  const attachments = selectedFrames.map((frame) => ({ name: frame.name, kind: 'image' }));
  const message = {
    id: makeId(),
    role: 'user',
    content: question,
    attachments,
    createdAt: new Date().toISOString()
  };
  thread.messages.push(message);
  thread.updatedAt = message.createdAt;
  if (thread.title === 'محادثة جديدة') thread.title = 'تحليل الشاشة';
  await persistHistory();
  renderAll();
  setBusy(true);
  try {
    const response = await window.abuHumaid.sendToModel({
      messages: buildModelMessages(thread),
      attachments: selectedFrames.map((frame) => ({
        name: frame.name, kind: 'image', dataUrl: frame.dataUrl
      }))
    });
    thread.messages.push({
      id: makeId(), role: 'assistant', content: String(response.content || ''),
      createdAt: new Date().toISOString()
    });
    thread.updatedAt = new Date().toISOString();
    await persistHistory();
    renderAll();
    speak(String(response.content || ''));
  } catch (error) {
    thread.messages.push({
      id: makeId(), role: 'assistant',
      content: 'تعذر تحليل ما يظهر على الشاشة. ' + error.message,
      createdAt: new Date().toISOString()
    });
    await persistHistory();
    renderAll();
  } finally {
    setBusy(false);
  }
}

function getCursorContext() {
  const point = state.seeHear.lastCursor;
  if (!point) return '';
  return '\n\nموقع مؤشر الماوس حالياً وفق إحداثيات Windows المنطقية (DIP): ' + point.x + ', ' + point.y +
    ' (إحداثيات نسبية للشاشة الأقرب: ' +
    point.relativeX + ', ' + point.relativeY + ').';
}

async function analyzeCurrentScreen() {
  if (!state.seeHear.active) return;
  if (state.busy) return toast('أبو حميد يعالج طلباً آخر حالياً.');
  const frame = captureWatchFrame();
  if (!frame) return toast('لم تصل صورة من الشاشة بعد.');
  const question = ($('watchQuestionInput').value.trim() || 'اشرح ما الذي يظهر على الشاشة الآن، وما الذي يحدث؟') + getCursorContext();
  setWatchStatus('إرسال لقطة الشاشة إلى أبو حميد...');
  await submitSeeHearAnalysis(question, [frame]);
  setWatchStatus('انتهى تحليل لقطة الشاشة.');
}

async function analyzeRecentVideo() {
  if (!state.seeHear.active) return;
  if (state.busy) return toast('أبو حميد يعالج طلباً آخر حالياً.');
  captureWatchFrame();
  const frames = state.seeHear.frames.slice(-3);
  if (!frames.length) return toast('لم تتوفر لقطات من الفيديو بعد.');
  const question = ($('watchQuestionInput').value.trim() || 'حلل هذه اللقطات بالترتيب، واشرح ما يحدث في الفيديو خلال الثواني الأخيرة.') + getCursorContext();
  setWatchStatus('إرسال ' + frames.length + ' لقطات من الشاشة إلى أبو حميد...');
  await submitSeeHearAnalysis(question, frames);
  setWatchStatus('انتهى تحليل مقطع الفيديو.');
}

async function transcribeRecentAudio() {
  const watch = state.seeHear;
  if (state.busy) return toast('أبو حميد يعالج طلباً آخر حالياً.');
  if (!watch.active) return;
  const micSamples = flattenWatchAudio('mic');
  const systemSamples = flattenWatchAudio('system');
  if (!micSamples.length && !systemSamples.length) {
    toast('لم ألتقط صوتاً كافياً بعد. تأكد من تشغيل المايك أو صوت الكمبيوتر.');
    return;
  }

  $('analyzeRecentAudioButton').disabled = true;
  setWatchStatus('أبو حميد يستمع إلى آخر 15 ثانية من الصوت...');
  try {
    const transcripts = [];
    if (micSamples.length) {
      const result = await window.abuHumaid.transcribeAudio(createWavBytes(micSamples));
      const text = String(result.text || '').trim();
      $('watchMicTranscript').textContent = text || 'لم يتم التعرف على كلام واضح.';
      if (text) transcripts.push('ما التقطه المايك: ' + text);
    }
    if (systemSamples.length) {
      const result = await window.abuHumaid.transcribeAudio(createWavBytes(systemSamples));
      const text = String(result.text || '').trim();
      $('watchSystemTranscript').textContent = text || 'لم يتم التعرف على كلام واضح.';
      if (text) transcripts.push('ما التقطه صوت الكمبيوتر: ' + text);
    }
    if (!transcripts.length) {
      setWatchStatus('لم يتم التعرف على كلام واضح في التسجيل.');
      return;
    }
    const question = [
      $('watchQuestionInput').value.trim() || 'حلل ما سمعته واشرح أهم ما قيل.',
      ...transcripts
    ].join('\n\n');
    setWatchStatus('أبو حميد يحلل التسجيل الصوتي...');
    await submitSeeHearAnalysis(question, []);
    setWatchStatus('انتهى تحليل الصوت.');
  } catch (error) {
    setWatchStatus('تعذر تحليل الصوت: ' + error.message, true);
  } finally {
    $('analyzeRecentAudioButton').disabled = false;
  }
}

async function initialize() {
  try {
    [state.info, state.settings, state.history] = await Promise.all([
      window.abuHumaid.getInfo(),
      window.abuHumaid.getSettings(),
      window.abuHumaid.getHistory()
    ]);
    if (!Array.isArray(state.history.threads)) state.history = { threads: [], activeThreadId: null };
    if (!state.history.threads.some((thread) => thread.id === state.history.activeThreadId)) {
      state.history.activeThreadId = state.history.threads[0]?.id || null;
    }
    $('versionLine').textContent = 'الإصدار ' + state.info.version;
    $('aboutVersion').textContent = state.info.version;
    $('settingsDataLocation').textContent = state.info.dataDirectory;
    applyAppearance(state.settings.appearance || {});
    document.getElementById('appShell').classList.toggle('sidebar-collapsed', Boolean(state.settings.appearance.sidebarCollapsed));
    renderAll();
    if (state.voiceUnsubscribe) state.voiceUnsubscribe();
    state.voiceUnsubscribe = window.abuHumaid.onVoiceEvent(handleVoiceEvent);
    if (state.updateUnsubscribe) state.updateUnsubscribe();
    state.updateUnsubscribe = window.abuHumaid.onUpdateEvent(handleUpdateEvent);
    if (state.modelUnsubscribe) state.modelUnsubscribe();
    state.modelUnsubscribe = window.abuHumaid.onModelEvent(handleModelEvent);
    if (state.performanceUnsubscribe) state.performanceUnsubscribe();
    state.performanceUnsubscribe = window.abuHumaid.onPerformanceEvent(handlePerformanceEvent);
    updateVoiceUi('الاستماع متوقف');
    if (state.settings.speech.wakeWordEnabled) await setWakeWordEnabled(true, false);
  } catch (error) {
    toast('حدث خطأ عند بدء أبو حميد: ' + error.message);
  }
}

$('newChatButton').addEventListener('click', createThread);
$('expandSidebarButton').addEventListener('click', async () => {
  state.settings.appearance.sidebarCollapsed = false;
  document.getElementById('appShell').classList.remove('sidebar-collapsed');
  await window.abuHumaid.saveSettings({ appearance: { sidebarCollapsed: false } });
});
$('collapseButton').addEventListener('click', async () => {
  state.settings.appearance.sidebarCollapsed = !state.settings.appearance.sidebarCollapsed;
  document.getElementById('appShell').classList.toggle('sidebar-collapsed', state.settings.appearance.sidebarCollapsed);
  await window.abuHumaid.saveSettings({ appearance: { sidebarCollapsed: state.settings.appearance.sidebarCollapsed } });
});
$('settingsButton').addEventListener('click', openSettings);
$('settingsMobileButton').addEventListener('click', openSettings);
$('openMemoryFromSettings').addEventListener('click', () => { closeSettings(); openMemoryModal(); });
$('openAboutButton').addEventListener('click', () => $('aboutModal').classList.remove('hidden'));
$('closeAboutButton').addEventListener('click', () => $('aboutModal').classList.add('hidden'));
$('closeAboutFooterButton').addEventListener('click', () => $('aboutModal').classList.add('hidden'));
$('aboutModal').addEventListener('click', (event) => {
  if (event.target === $('aboutModal')) $('aboutModal').classList.add('hidden');
});
$('closeMemoryButton').addEventListener('click', () => $('memoryModal').classList.add('hidden'));
$('memoryModal').addEventListener('click', (event) => {
  if (event.target === $('memoryModal')) $('memoryModal').classList.add('hidden');
});
$('saveMemoryButton').addEventListener('click', saveMemoryEditor);
$('cancelMemoryEditButton').addEventListener('click', clearMemoryEditor);
$('suggestMemoriesButton').addEventListener('click', suggestMemories);
$('memorySearchInput').addEventListener('input', renderMemories);
$('closeSettingsButton').addEventListener('click', closeSettings);
$('settingsModal').addEventListener('click', (event) => {
  if (event.target === $('settingsModal')) closeSettings();
});
$('saveSettingsButton').addEventListener('click', saveSettings);
$('pickAppBackgroundButton').addEventListener('click', () => chooseBackground('app'));
$('pickChatBackgroundButton').addEventListener('click', () => chooseBackground('chat'));
$('clearAppBackgroundButton').addEventListener('click', () => clearBackground('app'));
$('clearChatBackgroundButton').addEventListener('click', () => clearBackground('chat'));
for (const id of ['themeInput', 'backgroundGradientInput', 'panelOpacityInput', 'chatOpacityInput', 'backgroundBlurInput', 'animatedBackgroundInput']) {
  $(id).addEventListener('input', updateAppearanceDraft);
  $(id).addEventListener('change', updateAppearanceDraft);
}
$('menuAttachButton').addEventListener('click', () => { $('composerMenu').classList.add('hidden'); $('plusMenuButton').setAttribute('aria-expanded', 'false'); chooseAttachments(); });
$('menuExportButton').addEventListener('click', async () => {
  $('composerMenu').classList.add('hidden');
  $('plusMenuButton').setAttribute('aria-expanded', 'false');
  const thread = activeThread();
  if (!thread || !Array.isArray(thread.messages) || !thread.messages.length) {
    toast('لا توجد رسائل في هذه المحادثة لتصديرها.');
    return;
  }
  try {
    const result = await window.abuHumaid.exportConversation({
      title: thread.title || 'محادثة أبو حميد',
      messages: thread.messages
    });
    if (result.saved) toast('تم تصدير المحادثة بنجاح.');
  } catch (error) {
    toast('تعذر تصدير المحادثة: ' + error.message);
  }
});
$('micButton').addEventListener('click', startDictation);
$('sendButton').addEventListener('click', sendMessage);
$('wakeWordInput').addEventListener('change', () => setWakeWordEnabled($('wakeWordInput').checked));
$('clearQuoteButton').addEventListener('click', () => { state.quoteContext = ''; renderQuote(); });
$('promptInput').addEventListener('input', autoGrowInput);
$('promptInput').addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    sendMessage();
  }
});
$('messages').addEventListener('mouseup', () => setTimeout(handleSelection, 0));

$('watchButton').addEventListener('click', () => { $('composerMenu').classList.add('hidden'); $('plusMenuButton').setAttribute('aria-expanded', 'false'); openWatchModal(); });
$('plusMenuButton').addEventListener('click', () => {
  const menu = $('composerMenu');
  const open = menu.classList.toggle('hidden') === false;
  $('plusMenuButton').setAttribute('aria-expanded', String(open));
});
document.addEventListener('click', (event) => {
  if (!event.target.closest('.composer-menu-wrap')) {
    $('composerMenu').classList.add('hidden');
    $('plusMenuButton').setAttribute('aria-expanded', 'false');
  }
});
$('performanceToggleButton').addEventListener('click', () => {
  const panel = $('performancePanel');
  const opening = panel.classList.contains('hidden');
  panel.classList.toggle('hidden', !opening);
  $('performanceToggleButton').setAttribute('aria-expanded', String(opening));
});
$('closePerformancePanel').addEventListener('click', () => {
  $('performancePanel').classList.add('hidden');
  $('performanceToggleButton').setAttribute('aria-expanded', 'false');
});
$('updateButton').addEventListener('click', handleUpdateButton);
$('refreshScreenSourcesButton').addEventListener('click', loadScreenSources);
$('closeWatchButton').addEventListener('click', async () => {
  await stopSeeHear();
  $('watchModal').classList.add('hidden');
});
$('watchModal').addEventListener('click', async (event) => {
  if (event.target === $('watchModal')) {
    await stopSeeHear();
    $('watchModal').classList.add('hidden');
  }
});
$('stopWatchButton').addEventListener('click', async () => {
  await stopSeeHear();
  $('watchSession').classList.add('hidden');
  $('watchSourcePicker').classList.remove('hidden');
});
$('watchMicEnabled').addEventListener('change', () => setWatchMicEnabled($('watchMicEnabled').checked));
$('analyzeCurrentFrameButton').addEventListener('click', analyzeCurrentScreen);
$('analyzeVideoBufferButton').addEventListener('click', analyzeRecentVideo);
$('analyzeRecentAudioButton').addEventListener('click', transcribeRecentAudio);
$('askAboutScreenButton').addEventListener('click', async () => {
  if (!state.seeHear.active) return toast('ابدأ المشاهدة أولاً حتى أقدر أحلل الشاشة.');
  const question = $('watchQuestionInput').value.trim();
  if (!question) return toast('اكتب سؤالك عن الشاشة أولاً.');
  captureWatchFrame();
  const frame = state.seeHear.frames[state.seeHear.frames.length - 1];
  await submitSeeHearAnalysis(question + getCursorContext(), frame ? [frame] : []);
});

initialize();
