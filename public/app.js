import { StillwaterBackend } from './backend.js';

const SOMATIC_CUES = [
  'Tight throat',
  'Heavy chest',
  'Exhaustion',
  'Nausea / hollow stomach',
  'Jaw or shoulder tension',
  'Skin flare-up',
  'Wired / restless',
  'Numb / foggy',
  'Tearful / raw',
  'Calm / steady',
];

const CATEGORY_LABELS = {
  context: 'Context & Anchors',
  pattern: 'Emotional Pattern',
  somatic: 'Somatic Cue',
  milestone: 'Milestone',
};

const BREATH_PATTERNS = {
  sigh: {
    guide: 'Two gentle inhales through the nose—a fuller breath, then a tiny top-up sip—followed by a long, soft exhale through the mouth.',
    steps: [
      { phase: 'Inhale gently', cls: 'inhale', seconds: 3 },
      { phase: 'Small top-up sip', cls: 'inhale-top', seconds: 1 },
      { phase: 'Long soft exhale', cls: 'exhale', seconds: 6 },
    ],
  },
  box: {
    guide: 'Steady, even rhythm to anchor an overloaded nervous system: four counts in, hold four, four counts out, rest four.',
    steps: [
      { phase: 'Inhale', cls: 'inhale', seconds: 4 },
      { phase: 'Hold gently', cls: 'hold', seconds: 4 },
      { phase: 'Exhale', cls: 'exhale', seconds: 4 },
      { phase: 'Rest empty', cls: 'exhale', seconds: 4 },
    ],
  },
  '478': {
    guide: 'A settling breath that lengthens the exhale and signals safety to your vagus nerve.',
    steps: [
      { phase: 'Inhale softly', cls: 'inhale', seconds: 4 },
      { phase: 'Hold', cls: 'hold', seconds: 7 },
      { phase: 'Slow exhale', cls: 'exhale', seconds: 8 },
    ],
  },
};

const backend = new StillwaterBackend();

const state = {
  mode: 'browser-webgpu',
  initialized: false,
  unlocked: false,
  ai: { running: false, loaded: false, supported: true, models: [], error: '' },
  settings: null,
  crisisResources: [],
  sessions: [],
  activeSessionId: null,
  messages: [],
  memoryNotes: [],
  somaticCheckins: [],
  selectedComposerCues: new Set(),
  selectedModalCues: new Set(),
  isStreaming: false,
  streamAbortController: null,
  breathRunning: false,
  breathPreset: 'sigh',
  breathTimer: null,
};

const $ = (id) => document.getElementById(id);

// =========================================================
// UTILITIES & SAFE DOM HELPERS
// =========================================================
let toastTimeout = null;
function showToast(msg, duration = 3400) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => el.classList.add('hidden'), duration);
}

function formatShortDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

function formatFullDate(iso) {
  if (!iso) return '';
  return new Date(iso).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

const THEME_ORDER = ['peach', 'sage', 'lavender', 'dark'];
const THEME_NAMES = {
  peach: 'Soft Peach',
  sage: 'Warm Linen & Sage',
  lavender: 'Soft Lavender',
  dark: 'Quiet Dusk',
};

const COMPANION_ORDER = ['shih-tzu', 'persian-cat', 'tabby-cat'];
const COMPANIONS = {
  'shih-tzu': {
    name: 'Mochi',
    icon: '🐶',
    svgId: 'svg-shih-tzu',
    happyCaption: 'Mochi · wagging happily',
    listeningCaption: 'Mochi · ears perked',
    whispers: [
      'Wags tail softly… I’m so glad you’re here right now.',
      'Lean back a little—you don’t have to carry everything alone.',
      'Gentle puppy nudge: drop your shoulders and let your jaw soften.',
      'No need to be perfect today. Just being here is enough.',
      'I’ll sit right by your feet while you breathe through this.',
      'You don’t have to shrink yourself to be loved.',
    ],
  },
  'persian-cat': {
    name: 'Luna',
    icon: '🐱',
    svgId: 'svg-persian-cat',
    happyCaption: 'Luna · purring softly',
    listeningCaption: 'Luna · listening closely',
    whispers: [
      'Purrr… curl up and take your time. There’s no rush here.',
      'Soft slow blink—you are safe in this quiet moment.',
      'Unclench your hands for a second. Even one gentle breath counts.',
      'You don’t have to earn your rest or explain your tiredness.',
      'Let your shoulders melt away from your ears. I’ll keep watch.',
      'Everything you’re feeling is allowed to take up space.',
    ],
  },
  'tabby-cat': {
    name: 'Milo',
    icon: '🐾',
    svgId: 'svg-tabby-cat',
    happyCaption: 'Milo · purring softly',
    listeningCaption: 'Milo · listening closely',
    whispers: [
      'Purrr… take your time. I’m right here with you.',
      'Drop your shoulders a little. You don’t have to brace right now.',
      'Slow blink—you’re safe in this space.',
      'Rest your feet on the floor for a moment. I’m curled right here.',
      'No rush at all. Even one quiet breath counts.',
    ],
  },
};

const THEME_META_COLORS = {
  peach: '#fdf6f1',
  sage: '#f6f3ec',
  lavender: '#f8f6fc',
  dark: '#1d1918',
};

function applyTheme(theme) {
  const safe = THEME_ORDER.includes(theme) ? theme : 'peach';
  document.documentElement.setAttribute('data-theme', safe);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', THEME_META_COLORS[safe] || '#fdf6f1');
}

function setSidebarOpen(open) {
  const sidebar = $('sidebar');
  const scrim = $('sidebar-scrim');
  if (sidebar) sidebar.classList.toggle('open', open);
  if (scrim) scrim.classList.toggle('hidden', !open);
}

function shortModelName(modelId) {
  if (!modelId) return '';
  return modelId
    .replace(/^wasm::[^/]+\//i, '')
    .replace(/:latest$/, '')
    .replace(/-Instruct-q\df\d+(_\d)?-MLC$/i, '')
    .replace(/-q\df\d+(_\d)?-MLC$/i, '')
    .replace(/-Instruct$/i, '');
}

function renderParagraphsInto(container, text) {
  container.textContent = '';
  const clean = String(text || '').trim();
  if (!clean) return;
  for (const para of clean.split(/\n{2,}/)) {
    const p = document.createElement('p');
    const lines = para.split('\n');
    lines.forEach((line, idx) => {
      if (idx > 0) p.appendChild(document.createElement('br'));
      p.appendChild(document.createTextNode(line));
    });
    container.appendChild(p);
  }
}

async function runVaultAction(fn) {
  try {
    return await fn();
  } catch (err) {
    if (err && err.locked) {
      handleLockedState();
    }
    throw err;
  }
}

// =========================================================
// AUTH & LOCK LIFECYCLE
// =========================================================
function handleLockedState() {
  if (state.streamAbortController) {
    state.streamAbortController.abort();
    state.streamAbortController = null;
  }
  stopBreathing();
  closeAllModals();

  state.unlocked = false;
  state.sessions = [];
  state.activeSessionId = null;
  state.messages = [];
  state.memoryNotes = [];
  state.somaticCheckins = [];
  state.selectedComposerCues.clear();

  $('message-list').textContent = '';
  $('session-list').textContent = '';
  $('app-view').classList.add('hidden');
  $('auth-view').classList.remove('hidden');
  $('unlock-passphrase').value = '';
  $('unlock-error').classList.add('hidden');

  if (state.initialized) {
    $('setup-form').classList.add('hidden');
    $('unlock-form').classList.remove('hidden');
    $('auth-subtitle').textContent = 'Your vault is encrypted locally. Enter your passphrase to continue.';
    setTimeout(() => $('unlock-passphrase').focus(), 50);
  } else {
    $('unlock-form').classList.add('hidden');
    $('setup-form').classList.remove('hidden');
    $('auth-subtitle').textContent = 'Set a private passphrase to create your encrypted local sanctuary.';
    setTimeout(() => $('setup-name').focus(), 50);
  }
}

async function refreshStatus() {
  try {
    const status = await backend.getStatus();
    state.mode = status.mode;
    state.initialized = status.initialized;
    state.unlocked = status.unlocked;
    state.ai = status.ai;
    state.settings = status.settings || state.settings;
    state.crisisResources = status.crisisResources || [];

    updateAiIndicators();
    updatePrivacyAuditCopy();
    renderCrisisList($('crisis-modal-list'), state.crisisResources);

    if (state.unlocked) {
      if (state.settings) {
        applyTheme(state.settings.theme);
        applyCompanion(state.settings.companion || 'shih-tzu');
      }
      $('auth-view').classList.add('hidden');
      $('app-view').classList.remove('hidden');
      await loadWorkspaceData();
    } else {
      handleLockedState();
    }
  } catch (err) {
    showToast(err.message || 'Unable to initialize Stillwater.');
  }
}

function updateAiIndicators() {
  const authPill = $('auth-ai-pill');
  const dot = $('ai-dot');
  const text = $('ai-status-text');
  const ollamaBanner = $('ollama-offline-banner');
  const webgpuBanner = $('webgpu-banner');
  const footnote = $('composer-footnote');

  if (state.mode === 'local-ollama') {
    webgpuBanner.classList.add('hidden');
    footnote.textContent = 'Stored strictly on this Mac with AES-256 encryption · Powered locally by Ollama · AI companion, not a licensed clinician';

    if (state.ai.running) {
      const modelShort = shortModelName(state.settings?.model || state.ai.models[0]?.name || 'Ollama');
      authPill.textContent = `Local AI Ready · ${modelShort}`;
      dot.className = 'status-dot online';
      text.textContent = `Local AI · ${modelShort}`;
      ollamaBanner.classList.add('hidden');
    } else {
      authPill.textContent = 'Ollama Not Running';
      dot.className = 'status-dot offline';
      text.textContent = 'Local AI Offline';
      ollamaBanner.classList.remove('hidden');
    }
    return;
  }

  // Browser-Only Private Mode (WebGPU or Universal Mobile WebAssembly)
  ollamaBanner.classList.add('hidden');
  const isWasmRuntime = state.ai.runtime === 'wasm';
  const runtimeLabel = isWasmRuntime ? 'On-Device Mobile/WASM AI' : 'On-Device WebGPU AI';
  footnote.textContent = `Encrypted inside your browser with AES-256-GCM · ${runtimeLabel} · Zero messages sent to any server`;

  if (!state.ai.supported) {
    authPill.textContent = 'Browser AI Unavailable';
    dot.className = 'status-dot offline';
    text.textContent = 'Browser AI Unavailable';
    webgpuBanner.classList.remove('hidden');
    $('webgpu-banner-title').textContent = 'Modern Browser Required for Private On-Device AI';
    $('webgpu-banner-desc').textContent =
      state.ai.error ||
      'Please open Stillwater in a modern Safari, Chrome, or Edge browser for private on-device AI. Your encrypted vault, Somatic Log, Grounding tools, and Crisis Support work right now.';
    $('btn-load-webgpu').classList.add('hidden');
    $('webgpu-progress-wrap').classList.add('hidden');
    return;
  }

  if (state.ai.loaded) {
    const modelShort = shortModelName(state.ai.loadedModelId || state.settings?.model);
    authPill.textContent = `On-Device AI · ${modelShort}`;
    dot.className = 'status-dot online';
    text.textContent = `Device AI · ${modelShort}`;
    webgpuBanner.classList.add('hidden');
  } else {
    const selectedShort = shortModelName(
      (state.ai.ios && state.ai.models[0]?.name) || state.settings?.model || state.ai.models[0]?.name || 'SmolLM2-360M'
    );
    authPill.textContent = isWasmRuntime
      ? `Mobile/Browser AI · ${selectedShort}`
      : `In-Browser WebGPU AI · ${selectedShort}`;
    dot.className = 'status-dot';
    text.textContent = 'Device AI · Ready to Load';
    webgpuBanner.classList.remove('hidden');

    if (state.ai.previousCrash) {
      $('webgpu-banner-title').textContent = `Switched to Ultra-Light iPhone Mode (${selectedShort})`;
      $('webgpu-banner-desc').textContent =
        'Your phone’s browser hit its memory limit and reloaded during the previous load. Stillwater stepped down to a smaller memory-safe model—tap below to retry, or on home Wi-Fi run `npm run start:lan` on your Mac for full desktop AI.';
    } else {
      $('webgpu-banner-title').textContent = isWasmRuntime
        ? `Private Mobile/Browser AI (${selectedShort})`
        : state.ai.ios
          ? `iPhone-Safe Private AI (${selectedShort})`
          : `Private On-Device AI (${selectedShort})`;
      $('webgpu-banner-desc').textContent = isWasmRuntime
        ? 'Downloads a compact model once into your phone/browser cache using WebAssembly so every chat runs 100% privately on your device.'
        : state.ai.ios
          ? 'Uses a low-memory iPhone WebGPU profile (~250 MB) cached in Safari so chats stay 100% on your phone. Keep Safari in the foreground while loading.'
          : 'Downloads once into your browser cache so every message runs 100% locally on your device—nothing ever touches a server. Tap below or simply start typing.';
    }
    $('btn-load-webgpu').classList.remove('hidden');
  }
}

function updatePrivacyAuditCopy() {
  const list = $('privacy-audit-list');
  const modelHint = $('setting-model-hint');
  list.textContent = '';

  const items =
    state.mode === 'local-ollama'
      ? [
          ['Encryption at rest:', 'AES-256-GCM envelope encryption (scrypt KDF) stored in data/sanctuary.db (0600 permissions).'],
          ['Zero third-party sharing:', 'Localhost-only server (127.0.0.1) + strict browser Content Security Policy blocking external requests.'],
          ['On-device AI:', 'Conversations run exclusively through your local Ollama installation at 127.0.0.1:11434.'],
        ]
      : [
          ['Encryption at rest:', 'AES-256-GCM envelope encryption (Web Crypto PBKDF2-SHA256, 600,000 iterations) stored strictly in your browser’s local IndexedDB.'],
          ['Zero third-party sharing:', 'No backend database, no accounts, no analytics—neither the site host nor any third party can ever read your vault.'],
          ['On-device WebGPU AI:', 'Open-source model weights cache once in your browser; all therapy conversations execute locally on your own GPU.'],
        ];

  for (const [lead, body] of items) {
    const li = document.createElement('li');
    const strong = document.createElement('strong');
    strong.textContent = `${lead} `;
    li.appendChild(strong);
    li.appendChild(document.createTextNode(body));
    list.appendChild(li);
  }

  modelHint.textContent =
    state.mode === 'local-ollama'
      ? 'Only models installed locally in Ollama appear here. Add more via ollama pull <model>.'
      : 'Models download once into your browser cache and run locally on your GPU via WebGPU.';
}

async function loadWorkspaceData() {
  const [sessionsRes, memoryRes, somaticRes] = await runVaultAction(() =>
    Promise.all([backend.listSessions(), backend.listMemoryNotes(), backend.listSomaticCheckins()])
  );

  state.sessions = sessionsRes.sessions || [];
  state.memoryNotes = memoryRes.notes || [];
  state.somaticCheckins = somaticRes.checkins || [];

  updateGreeting();
  updateMemoryBadge();
  renderSessionList();

  if (state.sessions.length > 0) {
    const targetId = state.sessions.some((s) => s.id === state.activeSessionId)
      ? state.activeSessionId
      : state.sessions[0].id;
    await selectSession(targetId);
  } else {
    state.activeSessionId = null;
    state.messages = [];
    renderActiveSession();
  }
}

function updateGreeting() {
  const name = state.settings?.preferredName;
  $('empty-greeting').textContent = name
    ? `Take a breath, ${name}. You’re safe here.`
    : 'Take a breath. You’re safe here.';
}

function updateMemoryBadge() {
  $('memory-count-badge').textContent = String(state.memoryNotes.length);
}

// =========================================================
// SESSIONS & CONVERSATION RENDERING
// =========================================================
function renderSessionList() {
  const list = $('session-list');
  list.textContent = '';

  if (state.sessions.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-records';
    empty.textContent = 'Your private conversations will appear here.';
    list.appendChild(empty);
    return;
  }

  for (const s of state.sessions) {
    const item = document.createElement('div');
    item.className = `session-item${s.id === state.activeSessionId ? ' active' : ''}`;
    item.setAttribute('role', 'button');
    item.tabIndex = 0;

    const main = document.createElement('div');
    main.className = 'session-item-main';

    const title = document.createElement('div');
    title.className = 'session-item-title';
    title.textContent = s.title;

    const date = document.createElement('div');
    date.className = 'session-item-date';
    date.textContent = formatShortDate(s.updatedAt);

    main.appendChild(title);
    main.appendChild(date);

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'session-delete-btn';
    delBtn.title = 'Delete conversation';
    delBtn.textContent = '✕';
    delBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (!window.confirm(`Delete "${s.title}" permanently from your local vault?`)) return;
      try {
        await runVaultAction(() => backend.deleteSession(s.id));
        state.sessions = state.sessions.filter((x) => x.id !== s.id);
        if (state.activeSessionId === s.id) {
          state.activeSessionId = state.sessions[0]?.id || null;
          if (state.activeSessionId) {
            await selectSession(state.activeSessionId);
          } else {
            state.messages = [];
            renderActiveSession();
          }
        }
        renderSessionList();
        showToast('Conversation deleted locally.');
      } catch (err) {
        showToast(err.message);
      }
    });

    item.appendChild(main);
    item.appendChild(delBtn);
    item.addEventListener('click', () => {
      selectSession(s.id);
      setSidebarOpen(false);
    });
    item.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        selectSession(s.id);
      }
    });

    list.appendChild(item);
  }
}

async function createNewSession() {
  try {
    const res = await runVaultAction(() => backend.createSession('New Conversation'));
    state.sessions.unshift(res.session);
    state.activeSessionId = res.session.id;
    state.messages = [];
    renderSessionList();
    renderActiveSession();
    $('chat-input').focus();
    setSidebarOpen(false);
    return res.session;
  } catch (err) {
    showToast(err.message);
    return null;
  }
}

async function selectSession(sessionId) {
  state.activeSessionId = sessionId;
  renderSessionList();
  try {
    const data = await runVaultAction(() => backend.getSessionMessages(sessionId));
    state.messages = data.messages || [];
    renderActiveSession(data.session);
  } catch (err) {
    showToast(err.message);
  }
}

function renderActiveSession(sessionObj = null) {
  const session = sessionObj || state.sessions.find((s) => s.id === state.activeSessionId);
  $('active-session-title').textContent = session ? session.title : 'New Conversation';
  $('active-session-meta').textContent =
    session && session.summary
      ? session.summary
      : 'Encrypted locally with AES-256 · 100% private';

  const distillBtn = $('btn-distill-memory');
  const canDistill =
    state.messages.length >= 2 &&
    (state.mode === 'local-ollama' ? state.ai.running : state.ai.supported);
  distillBtn.classList.toggle('hidden', !canDistill);

  const emptyState = $('empty-state');
  const msgList = $('message-list');

  if (state.messages.length === 0) {
    emptyState.classList.remove('hidden');
    msgList.classList.add('hidden');
    msgList.textContent = '';
  } else {
    emptyState.classList.add('hidden');
    msgList.classList.remove('hidden');
    msgList.textContent = '';
    for (const msg of state.messages) {
      appendMessageNode(msg);
    }
    scrollToBottom();
  }
}

function createCrisisCardNode(resources) {
  const card = document.createElement('div');
  card.className = 'crisis-card';

  const h4 = document.createElement('h4');
  h4.textContent = 'You deserve live, caring human support right now';
  card.appendChild(h4);

  const p = document.createElement('p');
  p.textContent =
    'Please consider reaching out to one of these free, confidential 24/7 helplines or to a trusted friend or family member:';
  card.appendChild(p);

  const list = document.createElement('div');
  list.className = 'crisis-list';
  renderCrisisList(list, resources.length ? resources : state.crisisResources);
  card.appendChild(list);

  return card;
}

function renderCrisisList(container, resources) {
  container.textContent = '';
  for (const r of resources) {
    const item = document.createElement('div');
    item.className = 'crisis-item';

    const left = document.createElement('div');
    const name = document.createElement('div');
    name.className = 'crisis-item-name';
    name.textContent = r.name;
    const detail = document.createElement('div');
    detail.className = 'crisis-item-detail';
    detail.textContent = r.detail;
    left.appendChild(name);
    left.appendChild(detail);

    const contact = document.createElement('div');
    contact.className = 'crisis-item-contact';
    contact.textContent = r.contact;

    item.appendChild(left);
    item.appendChild(contact);
    container.appendChild(item);
  }
}

function appendMessageNode(msg, isStreaming = false) {
  const msgList = $('message-list');
  const row = document.createElement('div');
  row.className = `msg-row ${msg.role}`;

  const label = document.createElement('div');
  label.className = 'msg-label';
  label.textContent =
    msg.role === 'user'
      ? `${state.settings?.preferredName || 'You'} · ${formatShortDate(msg.createdAt || new Date().toISOString())}`
      : `Stillwater · ${formatShortDate(msg.createdAt || new Date().toISOString())}`;

  const bubble = document.createElement('div');
  bubble.className = `msg-bubble${isStreaming ? ' streaming-cursor' : ''}`;

  if (msg.role === 'assistant') {
    renderParagraphsInto(bubble, msg.content);
  } else {
    bubble.textContent = msg.content;
  }

  row.appendChild(label);
  row.appendChild(bubble);

  if (msg.role === 'user' && Array.isArray(msg.somaticCues) && msg.somaticCues.length > 0) {
    const cuesRow = document.createElement('div');
    cuesRow.className = 'msg-cues';
    for (const cue of msg.somaticCues) {
      const tag = document.createElement('span');
      tag.className = 'msg-cue-tag';
      tag.textContent = cue;
      cuesRow.appendChild(tag);
    }
    row.appendChild(cuesRow);
  }

  msgList.appendChild(row);

  if (msg.role === 'user' && msg.crisisTriggered) {
    msgList.appendChild(createCrisisCardNode(state.crisisResources));
  }

  return bubble;
}

function scrollToBottom() {
  const el = $('chat-scroll');
  el.scrollTop = el.scrollHeight;
}

// =========================================================
// SOMATIC CUE CHIPS
// =========================================================
function renderSomaticChipGroups() {
  buildChipGroup($('empty-somatic-chips'), state.selectedComposerCues, syncComposerSomaticUI);
  buildChipGroup($('composer-somatic-chips'), state.selectedComposerCues, syncComposerSomaticUI);
  buildChipGroup($('modal-somatic-chips'), state.selectedModalCues, () => {});
}

function buildChipGroup(container, targetSet, onChange) {
  container.textContent = '';
  for (const cue of SOMATIC_CUES) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `chip${targetSet.has(cue) ? ' active' : ''}`;
    btn.textContent = cue;
    btn.addEventListener('click', () => {
      if (targetSet.has(cue)) targetSet.delete(cue);
      else targetSet.add(cue);
      onChange();
      renderSomaticChipGroups();
    });
    container.appendChild(btn);
  }
}

function syncComposerSomaticUI() {
  const bar = $('selected-somatic-bar');
  const toggleBtn = $('btn-toggle-somatic');
  const cues = Array.from(state.selectedComposerCues);

  if (cues.length === 0) {
    bar.classList.add('hidden');
    bar.textContent = '';
    toggleBtn.classList.remove('active');
    return;
  }

  toggleBtn.classList.add('active');
  bar.classList.remove('hidden');
  bar.textContent = '';

  const prefix = document.createElement('span');
  prefix.textContent = 'Body cues attached:';
  bar.appendChild(prefix);

  for (const cue of cues) {
    const tag = document.createElement('span');
    tag.className = 'msg-cue-tag';
    tag.textContent = cue;
    bar.appendChild(tag);
  }
}

// =========================================================
// STREAMING CHAT (LOCAL OLLAMA OR IN-BROWSER WEBGPU)
// =========================================================
async function sendChatMessage(rawContent) {
  if (state.isStreaming) return;
  const content = rawContent.trim();
  if (!content) return;

  if (!state.activeSessionId) {
    const created = await createNewSession();
    if (!created) return;
  }

  const somaticCues = Array.from(state.selectedComposerCues);
  state.selectedComposerCues.clear();
  syncComposerSomaticUI();
  renderSomaticChipGroups();
  $('composer-somatic-tray').classList.add('hidden');

  const input = $('chat-input');
  input.value = '';
  autoResizeTextarea(input);

  $('empty-state').classList.add('hidden');
  $('message-list').classList.remove('hidden');

  appendMessageNode({
    id: 'temp-user',
    role: 'user',
    content,
    somaticCues,
    crisisTriggered: false,
    createdAt: new Date().toISOString(),
  });

  const streamingBubble = appendMessageNode(
    {
      id: 'temp-assistant',
      role: 'assistant',
      content: state.mode === 'browser-webgpu' && !state.ai.loaded ? 'Warming up private on-device AI…' : '',
      createdAt: new Date().toISOString(),
    },
    true
  );
  scrollToBottom();

  setStreamingState(true);
  const abortController = new AbortController();
  state.streamAbortController = abortController;
  let assistantText = '';

  try {
    await runVaultAction(() =>
      backend.sendChatMessage({
        sessionId: state.activeSessionId,
        content,
        somaticCues,
        signal: abortController.signal,
        onMeta: (meta) => {
          if (meta.sessionTitle) {
            const s = state.sessions.find((x) => x.id === state.activeSessionId);
            if (s) s.title = meta.sessionTitle;
            $('active-session-title').textContent = meta.sessionTitle;
            renderSessionList();
          }
          if (meta.crisisDetected) {
            const msgList = $('message-list');
            const assistantRow = streamingBubble.parentElement;
            msgList.insertBefore(createCrisisCardNode(meta.crisisResources || []), assistantRow);
            showCompanionBubble('You’re not alone. Please reach out to someone who can be right there with you.', 9000);
            scrollToBottom();
          }
        },
        onToken: (tok) => {
          assistantText += tok.token || '';
          renderParagraphsInto(streamingBubble, assistantText);
          scrollToBottom();
        },
        onDone: async () => {
          streamingBubble.classList.remove('streaming-cursor');
          const [refreshed, sessionsRes, status] = await Promise.all([
            backend.getSessionMessages(state.activeSessionId),
            backend.listSessions(),
            backend.getStatus(),
          ]);
          state.ai = status.ai;
          updateAiIndicators();
          state.messages = refreshed.messages || [];
          state.sessions = sessionsRes.sessions || [];
          renderSessionList();
          renderActiveSession(refreshed.session);
        },
        onError: (errObj) => {
          streamingBubble.classList.remove('streaming-cursor');
          renderParagraphsInto(
            streamingBubble,
            `I couldn’t generate a response on-device right now (${errObj.error || 'engine unavailable'}). Your message is safely encrypted locally—you can try again whenever you’re ready.`
          );
          showToast(errObj.error || 'On-device AI error');
        },
      })
    );
  } catch (err) {
    streamingBubble.classList.remove('streaming-cursor');
    if (err.name === 'AbortError') {
      showToast('Paused response.');
    } else if (!err.locked) {
      renderParagraphsInto(streamingBubble, `Unable to complete response locally: ${err.message}`);
      showToast(err.message);
    }
  } finally {
    setStreamingState(false);
    state.streamAbortController = null;
    $('chat-input').focus();
  }
}

let activeCompanionId = 'shih-tzu';
let companionWhisperIdx = 0;
let companionHappyTimer = null;
let companionBubbleTimer = null;

function getActiveCompanion() {
  return COMPANIONS[activeCompanionId] || COMPANIONS['shih-tzu'];
}

function applyCompanion(companionId) {
  activeCompanionId = COMPANIONS[companionId] ? companionId : 'shih-tzu';
  for (const id of COMPANION_ORDER) {
    const svg = $(COMPANIONS[id].svgId);
    if (svg) svg.classList.toggle('hidden', id !== activeCompanionId);
  }
  const pet = getActiveCompanion();
  const wakeIcon = $('companion-wake-icon');
  const wakeName = $('companion-wake-name');
  if (wakeIcon) wakeIcon.textContent = pet.icon;
  if (wakeName) wakeName.textContent = pet.name;
  setCompanionState(state.isStreaming ? 'listening' : 'idle');
  try {
    localStorage.setItem('stillwater_companion', activeCompanionId);
  } catch (_) {
    // Ignore storage errors
  }
}

function setCompanionState(mode) {
  const widget = $('companion-widget');
  if (!widget) return;
  const pet = getActiveCompanion();
  widget.classList.remove('listening', 'purring');
  const caption = $('companion-caption');
  if (mode === 'listening') {
    widget.classList.add('listening');
    if (caption) caption.textContent = pet.listeningCaption;
  } else if (mode === 'purring') {
    widget.classList.add('purring');
    if (caption) caption.textContent = pet.happyCaption;
  } else {
    if (caption) caption.textContent = `${pet.name} · tap to pet`;
  }
}

function showCompanionBubble(text, durationMs = 6500) {
  const bubble = $('companion-bubble');
  const speech = $('companion-speech');
  if (!bubble || !speech) return;
  speech.textContent = text;
  bubble.classList.remove('hidden');
  clearTimeout(companionBubbleTimer);
  companionBubbleTimer = setTimeout(() => {
    bubble.classList.add('hidden');
  }, durationMs);
}

function spawnCompanionHearts() {
  const container = $('pet-hearts');
  if (!container) return;
  const symbols = ['♡', '✦', '♡'];
  symbols.forEach((sym, i) => {
    const el = document.createElement('span');
    el.className = `pet-heart pet-heart-${i}`;
    el.textContent = sym;
    container.appendChild(el);
    setTimeout(() => el.remove(), 1600);
  });
}

function petCompanion() {
  const pet = getActiveCompanion();
  setCompanionState('purring');
  spawnCompanionHearts();
  const msg = pet.whispers[companionWhisperIdx % pet.whispers.length];
  companionWhisperIdx += 1;
  showCompanionBubble(msg, 6500);
  clearTimeout(companionHappyTimer);
  companionHappyTimer = setTimeout(() => {
    setCompanionState(state.isStreaming ? 'listening' : 'idle');
  }, 2400);
}

function setCompanionTucked(tucked) {
  const stage = $('companion-stage');
  const wake = $('btn-companion-wake');
  const bubble = $('companion-bubble');
  if (!stage || !wake) return;
  stage.classList.toggle('hidden', tucked);
  wake.classList.toggle('hidden', !tucked);
  if (tucked && bubble) bubble.classList.add('hidden');
  try {
    localStorage.setItem('stillwater_companion_tucked', tucked ? '1' : '0');
  } catch (_) {
    // Ignore storage errors
  }
}

function initCompanion() {
  try {
    const savedPet = localStorage.getItem('stillwater_companion');
    if (savedPet && COMPANIONS[savedPet]) {
      applyCompanion(savedPet);
    } else {
      applyCompanion('shih-tzu');
    }
    if (localStorage.getItem('stillwater_companion_tucked') === '1') {
      setCompanionTucked(true);
    }
  } catch (_) {
    applyCompanion('shih-tzu');
  }
}

function setStreamingState(active) {
  state.isStreaming = active;
  $('btn-send').disabled = active;
  $('btn-stop-stream').classList.toggle('hidden', !active);
  setCompanionState(active ? 'listening' : 'idle');
}

// =========================================================
// CONTINUITY MEMORY & SOMATIC LOG MODALS
// =========================================================
function renderMemoryList() {
  const list = $('memory-list');
  list.textContent = '';

  if (state.memoryNotes.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-records';
    empty.textContent = 'No continuity notes yet. Add one above or click “Save to Memory” after a conversation.';
    list.appendChild(empty);
    return;
  }

  for (const note of state.memoryNotes) {
    const card = document.createElement('div');
    card.className = 'record-card';

    const body = document.createElement('div');
    const badge = document.createElement('span');
    badge.className = `record-cat ${note.category}`;
    badge.textContent = CATEGORY_LABELS[note.category] || note.category;

    const text = document.createElement('div');
    text.className = 'record-text';
    text.textContent = note.text;

    const meta = document.createElement('div');
    meta.className = 'record-meta';
    meta.textContent = `Saved ${formatFullDate(note.updatedAt)}`;

    body.appendChild(badge);
    body.appendChild(text);
    body.appendChild(meta);

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'icon-btn';
    del.title = 'Remove memory note';
    del.textContent = '✕';
    del.addEventListener('click', async () => {
      try {
        await runVaultAction(() => backend.deleteMemoryNote(note.id));
        state.memoryNotes = state.memoryNotes.filter((n) => n.id !== note.id);
        updateMemoryBadge();
        renderMemoryList();
      } catch (err) {
        showToast(err.message);
      }
    });

    card.appendChild(body);
    card.appendChild(del);
    list.appendChild(card);
  }
}

function renderSomaticHistory() {
  const list = $('somatic-history-list');
  list.textContent = '';

  if (state.somaticCheckins.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-records';
    empty.textContent = 'No somatic check-ins logged yet.';
    list.appendChild(empty);
    return;
  }

  for (const item of state.somaticCheckins) {
    const card = document.createElement('div');
    card.className = 'record-card';

    const body = document.createElement('div');
    const header = document.createElement('div');
    header.className = 'chip-group';
    for (const cue of item.cues) {
      const tag = document.createElement('span');
      tag.className = 'msg-cue-tag';
      tag.textContent = cue;
      header.appendChild(tag);
    }
    body.appendChild(header);

    if (item.note) {
      const noteEl = document.createElement('div');
      noteEl.className = 'record-text';
      noteEl.textContent = item.note;
      body.appendChild(noteEl);
    }

    const meta = document.createElement('div');
    meta.className = 'record-meta';
    meta.textContent = `Intensity ${item.intensity}/5 · ${formatFullDate(item.createdAt)}`;
    body.appendChild(meta);

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'icon-btn';
    del.title = 'Delete check-in';
    del.textContent = '✕';
    del.addEventListener('click', async () => {
      try {
        await runVaultAction(() => backend.deleteSomaticCheckin(item.id));
        state.somaticCheckins = state.somaticCheckins.filter((x) => x.id !== item.id);
        renderSomaticHistory();
      } catch (err) {
        showToast(err.message);
      }
    });

    card.appendChild(body);
    card.appendChild(del);
    list.appendChild(card);
  }
}

// =========================================================
// GROUNDING & BREATH PACER
// =========================================================
function startBreathing() {
  stopBreathing();
  state.breathRunning = true;
  $('btn-breath-toggle').textContent = 'Pause Breathing';

  const pattern = BREATH_PATTERNS[state.breathPreset];
  let stepIdx = 0;

  const runStep = () => {
    if (!state.breathRunning) return;
    const step = pattern.steps[stepIdx];
    const orb = $('breath-orb');
    orb.className = `breath-orb ${step.cls}`;
    $('breath-phase').textContent = step.phase;

    let remaining = step.seconds;
    $('breath-count').textContent = `${remaining}s`;

    const tick = () => {
      if (!state.breathRunning) return;
      remaining -= 1;
      if (remaining <= 0) {
        stepIdx = (stepIdx + 1) % pattern.steps.length;
        runStep();
      } else {
        $('breath-count').textContent = `${remaining}s`;
        state.breathTimer = setTimeout(tick, 1000);
      }
    };

    state.breathTimer = setTimeout(tick, 1000);
  };

  runStep();
}

function stopBreathing() {
  state.breathRunning = false;
  clearTimeout(state.breathTimer);
  state.breathTimer = null;
  $('breath-orb').className = 'breath-orb';
  $('breath-phase').textContent = 'Ready';
  $('breath-count').textContent = 'Tap begin';
  $('btn-breath-toggle').textContent = 'Begin Breathing';
}

// =========================================================
// SETTINGS MODAL
// =========================================================
function populateSettingsModal() {
  if (!state.settings) return;
  $('setting-name').value = state.settings.preferredName || '';
  const currentTheme = THEME_ORDER.includes(state.settings.theme) ? state.settings.theme : 'peach';
  $('setting-theme').value = currentTheme;
  $('setting-companion').value = COMPANIONS[state.settings.companion] ? state.settings.companion : activeCompanionId;
  $('setting-autolock').value = String(state.settings.autoLockMinutes ?? 30);

  const modelSelect = $('setting-model');
  modelSelect.textContent = '';

  const models = state.ai.models || [];
  const seen = new Set();
  for (const m of models) {
    seen.add(m.name);
    const opt = document.createElement('option');
    opt.value = m.name;
    opt.textContent = m.label || m.name;
    modelSelect.appendChild(opt);
  }
  if (state.settings.model && !seen.has(state.settings.model)) {
    const opt = document.createElement('option');
    opt.value = state.settings.model;
    opt.textContent = `${state.settings.model} (saved)`;
    modelSelect.appendChild(opt);
  }
  if (modelSelect.options.length > 0) {
    modelSelect.value = state.settings.model || modelSelect.options[0].value;
  }
  $('pw-message').classList.add('hidden');
}

// =========================================================
// MODAL MANAGER
// =========================================================
function openModal(modalId) {
  closeAllModals();
  $('modal-backdrop').classList.remove('hidden');
  $(modalId).classList.remove('hidden');
}

function closeAllModals() {
  stopBreathing();
  $('modal-backdrop').classList.add('hidden');
  document.querySelectorAll('.modal-panel').forEach((p) => p.classList.add('hidden'));
}

function autoResizeTextarea(el) {
  el.style.height = 'auto';
  el.style.height = `${Math.min(180, el.scrollHeight)}px`;
}

// =========================================================
// EVENT BINDINGS
// =========================================================
function bindEvents() {
  backend.onAutoLock = () => {
    handleLockedState();
    showToast('Vault auto-locked after inactivity.');
  };

  backend.onModelProgress((report) => {
    const wrap = $('webgpu-progress-wrap');
    const fill = $('webgpu-progress-fill');
    const text = $('webgpu-progress-text');
    const loadBtn = $('btn-load-webgpu');

    if (report.state === 'loading') {
      $('webgpu-banner').classList.remove('hidden');
      wrap.classList.remove('hidden');
      loadBtn.disabled = true;
      loadBtn.textContent = 'Loading…';
      const pct = Math.max(2, Math.min(100, Math.round((report.progress || 0) * 100)));
      fill.style.width = `${pct}%`;
      text.textContent = report.text || `Loading on-device model (${pct}%)…`;
      $('ai-status-text').textContent = `Loading AI · ${pct}%`;
    } else if (report.state === 'ready') {
      fill.style.width = '100%';
      text.textContent = report.text || 'On-device AI ready.';
      loadBtn.disabled = false;
      loadBtn.textContent = 'Load Private AI';
      state.ai.loaded = true;
      state.ai.running = true;
      state.ai.loadedModelId = report.modelId;
      updateAiIndicators();
      showToast('Private on-device AI is ready.');
    } else if (report.state === 'error') {
      wrap.classList.add('hidden');
      loadBtn.disabled = false;
      loadBtn.textContent = 'Retry Load';
      showToast(report.text || 'Could not load WebGPU model.');
    }
  });

  // Track gentle user activity for browser auto-lock
  for (const evt of ['pointerdown', 'keydown']) {
    document.addEventListener(evt, () => backend.touchActivity(), { passive: true });
  }

  // Show / Hide passphrase toggles
  document.querySelectorAll('.pw-toggle-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetId = btn.getAttribute('data-toggle-pw');
      const input = $(targetId);
      if (!input) return;
      const showing = input.type === 'text';
      input.type = showing ? 'password' : 'text';
      btn.textContent = showing ? 'Show' : 'Hide';
    });
  });

  // First-time Vault Setup
  $('setup-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = $('setup-error');
    errEl.classList.add('hidden');

    const preferredName = $('setup-name').value.trim();
    const pass = $('setup-passphrase').value;
    const confirm = $('setup-passphrase-confirm').value;

    if (pass.length < 8) {
      errEl.textContent = 'Please choose a passphrase of at least 8 characters.';
      errEl.classList.remove('hidden');
      return;
    }
    if (pass !== confirm) {
      errEl.textContent = 'Passphrases do not match.';
      errEl.classList.remove('hidden');
      return;
    }

    const btn = $('setup-submit');
    btn.disabled = true;
    btn.textContent = 'Encrypting Vault…';
    try {
      await backend.setupVault({ passphrase: pass, preferredName });
      $('setup-passphrase').value = '';
      $('setup-passphrase-confirm').value = '';
      showToast('Private AES-256 vault created locally.');
      await refreshStatus();
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Create Private Sanctuary';
    }
  });

  // Returning Vault Unlock
  $('unlock-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = $('unlock-error');
    errEl.classList.add('hidden');

    const pass = $('unlock-passphrase').value;
    const btn = $('unlock-submit');
    btn.disabled = true;
    btn.textContent = 'Unlocking…';

    try {
      await backend.unlockVault(pass);
      $('unlock-passphrase').value = '';
      await refreshStatus();
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
      $('unlock-passphrase').select();
    } finally {
      btn.disabled = false;
      btn.textContent = 'Unlock Sanctuary';
    }
  });

  // Lock Vault
  $('btn-lock-vault').addEventListener('click', async () => {
    await backend.lockVault();
    handleLockedState();
    showToast('Vault locked and key wiped from memory.');
  });

  // Load Browser WebGPU Model button
  $('btn-load-webgpu').addEventListener('click', async () => {
    try {
      await backend.loadBrowserModel(state.settings?.model);
    } catch (err) {
      showToast(err.message);
    }
  });

  // Recheck local Ollama
  $('btn-recheck-ai').addEventListener('click', async () => {
    await refreshStatus();
    showToast(state.ai.running ? 'Local Ollama is connected.' : 'Still unable to reach Ollama on 127.0.0.1:11434.');
  });

  // New Session
  $('btn-new-session').addEventListener('click', () => createNewSession());

  // Mobile sidebar toggle & tap-outside scrim
  $('btn-toggle-sidebar').addEventListener('click', () => {
    const isOpen = $('sidebar').classList.contains('open');
    setSidebarOpen(!isOpen);
  });
  $('sidebar-scrim').addEventListener('click', () => setSidebarOpen(false));

  // Theme quick cycle (Soft Peach -> Sage -> Lavender -> Quiet Dusk)
  $('btn-theme-toggle').addEventListener('click', async () => {
    const cur = THEME_ORDER.includes(state.settings?.theme) ? state.settings.theme : 'peach';
    const nextTheme = THEME_ORDER[(THEME_ORDER.indexOf(cur) + 1) % THEME_ORDER.length];
    applyTheme(nextTheme);
    showToast(`Theme: ${THEME_NAMES[nextTheme]}`);
    try {
      const res = await runVaultAction(() => backend.saveSettings({ theme: nextTheme }));
      state.settings = res.settings;
    } catch (_) {
      // Ignore
    }
  });

  // Starter prompt cards
  document.querySelectorAll('.starter-card').forEach((card) => {
    card.addEventListener('click', () => {
      const text = card.getAttribute('data-prompt') || '';
      $('chat-input').value = text;
      autoResizeTextarea($('chat-input'));
      $('chat-input').focus();
    });
  });

  // Composer somatic toggle
  $('btn-toggle-somatic').addEventListener('click', () => {
    $('composer-somatic-tray').classList.toggle('hidden');
  });

  $('btn-clear-somatic').addEventListener('click', () => {
    state.selectedComposerCues.clear();
    syncComposerSomaticUI();
    renderSomaticChipGroups();
  });

  // Chat textarea auto-resize & Enter to send
  const chatInput = $('chat-input');
  chatInput.addEventListener('input', () => autoResizeTextarea(chatInput));
  chatInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendChatMessage(chatInput.value);
    }
  });

  $('chat-form').addEventListener('submit', (e) => {
    e.preventDefault();
    sendChatMessage(chatInput.value);
  });

  $('btn-stop-stream').addEventListener('click', () => {
    if (state.streamAbortController) {
      state.streamAbortController.abort();
    }
  });

  // Distill Session Continuity Notes
  $('btn-distill-memory').addEventListener('click', async () => {
    if (!state.activeSessionId) return;
    const btn = $('btn-distill-memory');
    btn.disabled = true;
    btn.textContent = 'Distilling…';
    try {
      const res = await runVaultAction(() => backend.distillSession(state.activeSessionId));
      const [memRes, sesRes] = await Promise.all([backend.listMemoryNotes(), backend.listSessions()]);
      state.memoryNotes = memRes.notes || [];
      state.sessions = sesRes.sessions || [];
      updateMemoryBadge();
      renderSessionList();
      if (res.session) {
        $('active-session-title').textContent = res.session.title;
        if (res.session.summary) $('active-session-meta').textContent = res.session.summary;
      }
      const addedCount = (res.addedNotes || []).length;
      showToast(
        addedCount > 0
          ? `Saved ${addedCount} continuity note${addedCount > 1 ? 's' : ''} locally.`
          : 'Session summary saved locally.'
      );
    } catch (err) {
      showToast(err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Save to Memory';
    }
  });

  // Open Modals
  $('btn-open-memory').addEventListener('click', () => {
    renderMemoryList();
    openModal('modal-memory');
  });

  $('btn-open-somatic').addEventListener('click', () => {
    renderSomaticChipGroups();
    renderSomaticHistory();
    openModal('modal-somatic');
  });

  $('btn-open-grounding').addEventListener('click', () => openModal('modal-grounding'));

  $('btn-open-settings').addEventListener('click', () => {
    populateSettingsModal();
    openModal('modal-settings');
  });

  $('btn-open-crisis').addEventListener('click', () => openModal('modal-crisis'));

  $('btn-open-about').addEventListener('click', () => openModal('modal-about'));
  $('btn-auth-about').addEventListener('click', () => openModal('modal-about'));

  // Interactive companion events (Mochi Shih Tzu / Luna Persian Cat / Milo Tabby)
  $('btn-pet-companion').addEventListener('click', () => petCompanion());
  $('btn-companion-switch').addEventListener('click', async () => {
    const nextIdx = (COMPANION_ORDER.indexOf(activeCompanionId) + 1) % COMPANION_ORDER.length;
    const nextId = COMPANION_ORDER[nextIdx];
    applyCompanion(nextId);
    petCompanion();
    try {
      const res = await runVaultAction(() => backend.saveSettings({ companion: nextId }));
      state.settings = res.settings;
    } catch (_) {
      // Ignore
    }
  });
  $('btn-companion-tuck').addEventListener('click', () => setCompanionTucked(true));
  $('btn-companion-wake').addEventListener('click', () => {
    setCompanionTucked(false);
    petCompanion();
  });
  $('btn-companion-breathe').addEventListener('click', () => {
    $('companion-bubble').classList.add('hidden');
    openModal('modal-grounding');
  });

  // Close modals
  document.querySelectorAll('.modal-close').forEach((btn) => btn.addEventListener('click', closeAllModals));
  $('modal-backdrop').addEventListener('click', (e) => {
    if (e.target === $('modal-backdrop')) closeAllModals();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('modal-backdrop').classList.contains('hidden')) closeAllModals();
  });

  // Add Memory Note
  $('memory-add-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const category = $('memory-category').value;
    const text = $('memory-text').value.trim();
    if (!text) return;
    try {
      const res = await runVaultAction(() => backend.addMemoryNote({ category, text }));
      state.memoryNotes.unshift(res.note);
      $('memory-text').value = '';
      updateMemoryBadge();
      renderMemoryList();
      showToast('Memory note encrypted locally.');
    } catch (err) {
      showToast(err.message);
    }
  });

  // Somatic Intensity slider & form
  $('somatic-intensity').addEventListener('input', (e) => {
    $('somatic-intensity-val').textContent = e.target.value;
  });

  $('somatic-log-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const cues = Array.from(state.selectedModalCues);
    const note = $('somatic-note').value.trim();
    const intensity = Number($('somatic-intensity').value) || 3;
    try {
      const res = await runVaultAction(() =>
        backend.addSomaticCheckin({ sessionId: state.activeSessionId, cues, intensity, note })
      );
      state.somaticCheckins.unshift(res.checkin);
      state.selectedModalCues.clear();
      $('somatic-note').value = '';
      $('somatic-intensity').value = '3';
      $('somatic-intensity-val').textContent = '3';
      renderSomaticChipGroups();
      renderSomaticHistory();
      showToast('Somatic check-in saved locally.');
    } catch (err) {
      showToast(err.message);
    }
  });

  // Grounding Tabs & Breathing
  document.querySelectorAll('[data-grounding-tab]').forEach((tab) => {
    tab.addEventListener('click', () => {
      stopBreathing();
      const target = tab.getAttribute('data-grounding-tab');
      document.querySelectorAll('[data-grounding-tab]').forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');
      document.querySelectorAll('.grounding-pane').forEach((p) => p.classList.add('hidden'));
      $(`grounding-tab-${target}`).classList.remove('hidden');
    });
  });

  document.querySelectorAll('[data-breath]').forEach((btn) => {
    btn.addEventListener('click', () => {
      stopBreathing();
      state.breathPreset = btn.getAttribute('data-breath');
      document.querySelectorAll('[data-breath]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      $('breath-guide-text').textContent = BREATH_PATTERNS[state.breathPreset].guide;
    });
  });

  $('btn-breath-toggle').addEventListener('click', () => {
    if (state.breathRunning) stopBreathing();
    else startBreathing();
  });

  // Save Settings
  $('settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const prevModel = state.settings?.model;
    try {
      const res = await runVaultAction(() =>
        backend.saveSettings({
          preferredName: $('setting-name').value.trim(),
          model: $('setting-model').value,
          theme: $('setting-theme').value,
          companion: $('setting-companion').value,
          autoLockMinutes: Number($('setting-autolock').value),
        })
      );
      state.settings = res.settings;
      applyTheme(state.settings.theme);
      applyCompanion(state.settings.companion);
      updateGreeting();
      if (state.mode === 'browser-webgpu' && prevModel !== state.settings.model) {
        state.ai.loaded = false;
      }
      updateAiIndicators();
      showToast('Preferences saved locally.');
    } catch (err) {
      showToast(err.message);
    }
  });

  // Change Passphrase
  $('passphrase-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const msgEl = $('pw-message');
    msgEl.classList.add('hidden');

    const cur = $('pw-current').value;
    const next = $('pw-new').value;
    const conf = $('pw-confirm').value;

    if (next.length < 8) {
      msgEl.textContent = 'New passphrase must be at least 8 characters.';
      msgEl.classList.remove('hidden');
      return;
    }
    if (next !== conf) {
      msgEl.textContent = 'New passphrases do not match.';
      msgEl.classList.remove('hidden');
      return;
    }

    try {
      await runVaultAction(() => backend.changePassphrase(cur, next));
      $('pw-current').value = '';
      $('pw-new').value = '';
      $('pw-confirm').value = '';
      showToast('Passphrase updated. Your vault key has been re-wrapped.');
    } catch (err) {
      msgEl.textContent = err.message;
      msgEl.classList.remove('hidden');
    }
  });

  // Export Local JSON Backup
  $('btn-export-data').addEventListener('click', async () => {
    try {
      await runVaultAction(() => backend.exportBackup());
    } catch (err) {
      showToast(err.message);
    }
  });

  // Wipe Vault
  $('btn-wipe-vault').addEventListener('click', async () => {
    const confirm = $('wipe-confirm-input').value.trim();
    try {
      await runVaultAction(() => backend.wipeVault(confirm));
      $('wipe-confirm-input').value = '';
      $('setup-name').value = '';
      state.initialized = false;
      handleLockedState();
      showToast('All local vault data has been erased.');
    } catch (err) {
      showToast(err.message);
    }
  });
}

// Initialize
async function boot() {
  renderSomaticChipGroups();
  initCompanion();
  bindEvents();
  await backend.detectMode();
  await refreshStatus();
}

boot();
