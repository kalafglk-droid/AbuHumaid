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
  modelUnsubscribe: null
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
    welcome.innerHTML = '<div class="welcome-symbol">أ</div><h1>أنا أبو حميد</h1><p>احكِ معي بشكل طبيعي. اربط نموذجك المحلي من الإعدادات حتى أقدر أرد عليك.</p><div class="welcome-hints"><div><span>◌</span><strong>محادثة محلية</strong><small>سجلّك يبقى على جهازك</small></div><div><span>⌁</span><strong>صوت ومرفقات</strong><small>إدخال صوتي وملفات عند الحاجة</small></div><div><span>◇</span><strong>نموذجك أنت</strong><small>اتصال بخادم محلي فقط</small></div></div>';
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

function updateVoiceUi(message) {
  const active = state.voiceActive;
  $('wakeToggleButton').classList.toggle('active', active);
  $('wakeToggleLabel').textContent = active ? 'إيقاف النداء' : 'تفعيل النداء';
  $('voiceStatus').classList.toggle('active', active);
  $('voiceStatus').querySelector('.status-dot').classList.toggle('active', active);
  $('voiceStatus').lastChild.textContent = ' ' + (message || (active ? 'أبو حميد ينتظر النداء' : 'الاستماع متوقف'));
}

async function setWakeWordEnabled(enabled, persist = true) {
  if (persist && state.settings) {
    state.settings = await window.abuHumaid.saveSettings({ speech: { wakeWordEnabled: enabled } });
  }
  if (enabled) {
    state.voiceActive = true;
    $('wakeToggleButton').disabled = false;
    updateVoiceUi('تجهيز محرك الصوت...');
    try {
      await window.abuHumaid.startVoice();
    } catch (error) {
      state.voiceActive = false;
      $('wakeToggleButton').disabled = false;
      updateVoiceUi('تعذر تشغيل الاستماع');
      toast('تعذر تشغيل استماع أبو حميد: ' + error.message);
      if (state.settings) {
        state.settings.speech.wakeWordEnabled = false;
        await window.abuHumaid.saveSettings({ speech: { wakeWordEnabled: false } }).catch(() => {});
      }
    }
  } else {
    state.voiceActive = false;
    $('wakeToggleButton').disabled = false;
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
    $('wakeToggleButton').disabled = false;
    updateVoiceUi(payload.message || '');
    return;
  }
  if (payload.event === 'wake') {
    state.voiceActive = true;
    updateVoiceUi('تفضل، أنا معك');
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
    $('wakeToggleButton').disabled = false;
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
  const text = $('promptInput').value.trim();
  if (!text && !state.attachments.length) return;
  let thread = activeThread();
  if (!thread) {
    createThread();
    thread = activeThread();
  }
  const attachmentsForRequest = state.attachments.filter((item) => item.kind === 'image' || item.kind === 'text');
  const visibleAttachments = state.attachments.map((item) => ({ name: item.name, kind: item.kind }));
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

  try {
    const response = await window.abuHumaid.sendToModel({
      messages: buildModelMessages(thread),
      attachments: attachmentsForRequest
    });
    const answer = String(response.content || '').trim();
    thread.messages.push({ id: makeId(), role: 'assistant', content: answer, createdAt: new Date().toISOString() });
    thread.updatedAt = new Date().toISOString();
    await persistHistory();
    renderAll();
    speak(answer, { force: voiceInput, onEnd: () => { if (voiceInput) window.abuHumaid.controlVoice('resume').catch(() => {}); } });
  } catch (error) {
    thread.messages.push({
      id: makeId(), role: 'assistant',
      content: 'لم أستطع الوصول إلى النموذج المحلي.\n' + error.message,
      createdAt: new Date().toISOString()
    });
    await persistHistory();
    renderAll();
    if (voiceInput) speak('واجهت مشكلة: ' + error.message, { force: true, onEnd: () => window.abuHumaid.controlVoice('resume').catch(() => {}) });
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

function openSettings() {
  $('modelUrlInput').value = state.settings.model.baseUrl;
  $('modelNameInput').value = state.settings.model.name;
  $('wakeWordInput').checked = Boolean(state.settings.speech.wakeWordEnabled);
  $('speakRepliesInput').checked = Boolean(state.settings.speech.speakReplies);
  $('speechLocaleInput').value = state.settings.speech.locale || 'ar-JO';
  $('settingsDataLocation').textContent = state.info?.dataDirectory || 'غير معروف';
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
      speech: {
        wakeWordEnabled: $('wakeWordInput').checked,
        speakReplies: $('speakRepliesInput').checked,
        locale: $('speechLocaleInput').value
      }
    });
    state.settings = next;
    await setWakeWordEnabled(Boolean(next.speech.wakeWordEnabled), false);
    $('settingsFeedback').textContent = 'تم الحفظ';
    toast('تم حفظ إعدادات أبو حميد.');
    renderAll();
  } catch (error) {
    $('settingsFeedback').textContent = error.message;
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
    $('dataLocation').textContent = state.info.dataDirectory;
    $('settingsDataLocation').textContent = state.info.dataDirectory;
    document.getElementById('appShell').classList.toggle('sidebar-collapsed', Boolean(state.settings.appearance.sidebarCollapsed));
    renderAll();
    if (state.voiceUnsubscribe) state.voiceUnsubscribe();
    state.voiceUnsubscribe = window.abuHumaid.onVoiceEvent(handleVoiceEvent);
    if (state.modelUnsubscribe) state.modelUnsubscribe();
    state.modelUnsubscribe = window.abuHumaid.onModelEvent(handleModelEvent);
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
$('closeSettingsButton').addEventListener('click', () => $('settingsModal').classList.add('hidden'));
$('settingsModal').addEventListener('click', (event) => {
  if (event.target === $('settingsModal')) $('settingsModal').classList.add('hidden');
});
$('saveSettingsButton').addEventListener('click', saveSettings);
$('attachButton').addEventListener('click', chooseAttachments);
$('micButton').addEventListener('click', startDictation);
$('sendButton').addEventListener('click', sendMessage);
$('wakeToggleButton').addEventListener('click', () => setWakeWordEnabled(!state.voiceActive));
$('clearQuoteButton').addEventListener('click', () => { state.quoteContext = ''; renderQuote(); });
$('promptInput').addEventListener('input', autoGrowInput);
$('promptInput').addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    sendMessage();
  }
});
$('messages').addEventListener('mouseup', () => setTimeout(handleSelection, 0));
$('watchButton').addEventListener('click', () => toast('ميزة شوف واسمع لم تُوصل بعد، ولن أفعّل التقاط الشاشة أو الصوت دون اكتمالها.'));
initialize();
