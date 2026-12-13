// Browser-native AES-256-GCM Envelope Encryption (Web Crypto API) + IndexedDB Local Vault
// Hardened for iOS Safari / iPhone:
// - Awaits IndexedDB tx.oncomplete so transactions flush durably before resolving
// - Mirrors encrypted vault_meta & settings ciphertext to localStorage for crash self-healing
// - Uses WebKit-safe exportKey/encrypt & decrypt/importKey (wire-compatible with wrapKey/unwrapKey)
// - Respects stored PBKDF2 iteration count per vault (snappy on iPhone, strong everywhere)

const DB_NAME = 'stillwater_vault_v1';
const DB_VERSION = 1;
const DESKTOP_PBKDF2_ITERATIONS = 600000;
const MOBILE_PBKDF2_ITERATIONS = 250000;
const VERIFY_SENTINEL = 'STILLWATER_BROWSER_VAULT_V1';
const DEK_AAD = 'stillwater:browser:dek:v1';
const VERIFY_AAD = 'stillwater:browser:verify:v1';

const META_MIRROR_KEY = 'stillwater_vault_meta_mirror_v1';
const SETTINGS_MIRROR_KEY = 'stillwater_vault_settings_mirror_v1';

const ALLOWED_THEMES = new Set(['peach', 'sage', 'lavender', 'dark']);
const ALLOWED_COMPANIONS = new Set(['shih-tzu', 'persian-cat', 'tabby-cat']);

export const DEFAULT_BROWSER_SETTINGS = {
  model: 'Llama-3.2-3B-Instruct-q4f16_1-MLC',
  theme: 'peach',
  companion: 'shih-tzu',
  autoLockMinutes: 30,
  preferredName: '',
  autoRememberPrompt: true,
};

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function isMobileUa() {
  if (typeof navigator === 'undefined') return false;
  return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '');
}

function bytesToBase64(bytes) {
  let binary = '';
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < arr.length; i += 1) {
    binary += String.fromCharCode(arr[i]);
  }
  return btoa(binary);
}

function base64ToBytes(b64) {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function randomBytes(length) {
  const buf = new Uint8Array(length);
  crypto.getRandomValues(buf);
  return buf;
}

function generateId(prefix = '') {
  const raw = crypto.randomUUID
    ? crypto.randomUUID()
    : `${Date.now()}-${bytesToBase64(randomBytes(8)).replace(/[^a-zA-Z0-9]/g, '')}`;
  return prefix ? `${prefix}_${raw}` : raw;
}

function readMirror(key) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch (_) {
    return null;
  }
}

function writeMirror(key, obj) {
  try {
    localStorage.setItem(key, JSON.stringify(obj));
  } catch (_) {
    // Ignore private-mode quota errors
  }
}

function clearMirrors() {
  try {
    localStorage.removeItem(META_MIRROR_KEY);
    localStorage.removeItem(SETTINGS_MIRROR_KEY);
  } catch (_) {
    // Ignore
  }
}

async function requestPersistentStorage() {
  try {
    if (navigator.storage && typeof navigator.storage.persist === 'function') {
      await navigator.storage.persist();
    }
  } catch (_) {
    // Non-fatal
  }
}

async function deriveKek(passphrase, saltBytes, iterations = DESKTOP_PBKDF2_ITERATIONS) {
  const baseKey = await crypto.subtle.importKey(
    'raw',
    encoder.encode(passphrase.normalize('NFKC')),
    'PBKDF2',
    false,
    ['deriveKey']
  );

  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: saltBytes,
      iterations: Number(iterations) || DESKTOP_PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

async function encryptBytes(key, rawBytes, aad = '') {
  const iv = randomBytes(12);
  const params = {
    name: 'AES-GCM',
    iv,
    ...(aad ? { additionalData: encoder.encode(aad) } : {}),
  };
  const ctBuffer = await crypto.subtle.encrypt(params, key, rawBytes);
  return JSON.stringify({
    v: 1,
    iv: bytesToBase64(iv),
    ct: bytesToBase64(new Uint8Array(ctBuffer)),
  });
}

async function decryptBytes(key, serialized, aad = '') {
  const parsed = typeof serialized === 'string' ? JSON.parse(serialized) : serialized;
  if (!parsed || parsed.v !== 1 || !parsed.iv || !parsed.ct) {
    throw new Error('Invalid encrypted record');
  }
  const params = {
    name: 'AES-GCM',
    iv: base64ToBytes(parsed.iv),
    ...(aad ? { additionalData: encoder.encode(aad) } : {}),
  };
  const plainBuffer = await crypto.subtle.decrypt(params, key, base64ToBytes(parsed.ct));
  return new Uint8Array(plainBuffer);
}

async function encryptText(key, plaintext, aad = '') {
  return encryptBytes(key, encoder.encode(String(plaintext)), aad);
}

async function decryptText(key, serialized, aad = '') {
  const bytes = await decryptBytes(key, serialized, aad);
  return decoder.decode(bytes);
}

// Wire-compatible with crypto.subtle.wrapKey('raw', dek, kek, AES-GCM+AAD),
// while avoiding iOS Safari WebKit wrapKey/unwrapKey edge cases.
async function wrapDekWithKek(dek, kek) {
  const rawDek = new Uint8Array(await crypto.subtle.exportKey('raw', dek));
  try {
    return await encryptBytes(kek, rawDek, DEK_AAD);
  } finally {
    rawDek.fill(0);
  }
}

async function unwrapDekWithKek(wrappedSerialized, kek) {
  const rawDek = await decryptBytes(kek, wrappedSerialized, DEK_AAD);
  try {
    return await crypto.subtle.importKey(
      'raw',
      rawDek,
      { name: 'AES-GCM', length: 256 },
      true,
      ['encrypt', 'decrypt']
    );
  } finally {
    rawDek.fill(0);
  }
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('vault_meta')) {
        db.createObjectStore('vault_meta', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('settings')) {
        db.createObjectStore('settings', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('sessions')) {
        const s = db.createObjectStore('sessions', { keyPath: 'id' });
        s.createIndex('updatedAt', 'updatedAt');
      }
      if (!db.objectStoreNames.contains('messages')) {
        const m = db.createObjectStore('messages', { keyPath: 'id' });
        m.createIndex('sessionId', 'sessionId');
      }
      if (!db.objectStoreNames.contains('memory_notes')) {
        const mem = db.createObjectStore('memory_notes', { keyPath: 'id' });
        mem.createIndex('updatedAt', 'updatedAt');
      }
      if (!db.objectStoreNames.contains('somatic_checkins')) {
        const som = db.createObjectStore('somatic_checkins', { keyPath: 'id' });
        som.createIndex('createdAt', 'createdAt');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open local IndexedDB vault'));
  });
}

function txRequest(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
  });
}

export class BrowserEncryptedVault {
  constructor() {
    this.db = null;
    this.dek = null;
    this.failedAttempts = 0;
    this.lockedUntilMs = 0;
  }

  async _ensureDb() {
    if (!this.db) {
      if (!window.crypto || !window.crypto.subtle) {
        throw new Error('Web Crypto API requires HTTPS or localhost.');
      }
      this.db = await openDatabase();
    }
    return this.db;
  }

  _requireUnlocked() {
    if (!this.dek) {
      const err = new Error('Vault is locked');
      err.locked = true;
      throw err;
    }
  }

  async _get(storeName, key) {
    const db = await this._ensureDb();
    const tx = db.transaction(storeName, 'readonly');
    return txRequest(tx.objectStore(storeName).get(key));
  }

  async _getAll(storeName) {
    const db = await this._ensureDb();
    const tx = db.transaction(storeName, 'readonly');
    return txRequest(tx.objectStore(storeName).getAll());
  }

  async _put(storeName, value) {
    const db = await this._ensureDb();
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).put(value);
    await txDone(tx);
  }

  async _delete(storeName, key) {
    const db = await this._ensureDb();
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).delete(key);
    await txDone(tx);
  }

  async _getMetaWithSelfHeal() {
    let row = await this._get('vault_meta', 1);
    if (!row) {
      const mirrored = readMirror(META_MIRROR_KEY);
      if (mirrored && mirrored.wrappedDek && mirrored.verifyToken && mirrored.saltB64) {
        row = mirrored;
        try {
          await this._put('vault_meta', mirrored);
        } catch (_) {
          // Non-fatal
        }
      }
    }
    return row || null;
  }

  async isInitialized() {
    const row = await this._getMetaWithSelfHeal();
    return Boolean(row);
  }

  isUnlocked() {
    return Boolean(this.dek);
  }

  async setupVault(passphrase, { preferredName = '', model = DEFAULT_BROWSER_SETTINGS.model } = {}) {
    if (await this.isInitialized()) {
      throw new Error('Vault is already set up.');
    }
    if (typeof passphrase !== 'string' || passphrase.length < 8) {
      throw new Error('Please choose a passphrase of at least 8 characters.');
    }

    await requestPersistentStorage();

    const iterations = isMobileUa() ? MOBILE_PBKDF2_ITERATIONS : DESKTOP_PBKDF2_ITERATIONS;
    const salt = randomBytes(32);
    const kek = await deriveKek(passphrase, salt, iterations);
    const dek = await crypto.subtle.generateKey(
      { name: 'AES-GCM', length: 256 },
      true,
      ['encrypt', 'decrypt']
    );

    const wrappedDek = await wrapDekWithKek(dek, kek);
    const verifyToken = await encryptText(dek, VERIFY_SENTINEL, VERIFY_AAD);
    const now = new Date().toISOString();

    const metaRecord = {
      id: 1,
      saltB64: bytesToBase64(salt),
      iterations,
      wrappedDek,
      verifyToken,
      createdAt: now,
      updatedAt: now,
    };

    await this._put('vault_meta', metaRecord);
    writeMirror(META_MIRROR_KEY, metaRecord);

    this.dek = dek;
    this.failedAttempts = 0;
    this.lockedUntilMs = 0;

    return this.saveSettings({
      ...DEFAULT_BROWSER_SETTINGS,
      preferredName,
      model,
    });
  }

  async unlock(passphrase) {
    const now = Date.now();
    if (this.lockedUntilMs > now) {
      const waitSec = Math.ceil((this.lockedUntilMs - now) / 1000);
      throw new Error(`Too many attempts. Please wait ${waitSec} seconds and try again.`);
    }

    const meta = await this._getMetaWithSelfHeal();
    if (!meta) {
      throw new Error('Vault is not initialized yet.');
    }

    try {
      const salt = base64ToBytes(meta.saltB64);
      const iterations = Number(meta.iterations) || DESKTOP_PBKDF2_ITERATIONS;
      const kek = await deriveKek(passphrase, salt, iterations);
      const dek = await unwrapDekWithKek(meta.wrappedDek, kek);
      const sentinel = await decryptText(dek, meta.verifyToken, VERIFY_AAD);
      if (sentinel !== VERIFY_SENTINEL) {
        throw new Error('Verification mismatch');
      }
      this.dek = dek;
      this.failedAttempts = 0;
      this.lockedUntilMs = 0;
      // Refresh mirror safely
      writeMirror(META_MIRROR_KEY, meta);
      return this.getSettings();
    } catch (_) {
      this.failedAttempts += 1;
      if (this.failedAttempts >= 5) {
        this.lockedUntilMs = Date.now() + 30 * 1000;
        this.failedAttempts = 0;
      }
      throw new Error('That passphrase did not match. Please try again.');
    }
  }

  lock() {
    this.dek = null;
  }

  async changePassphrase(currentPassphrase, newPassphrase) {
    this._requireUnlocked();
    if (typeof newPassphrase !== 'string' || newPassphrase.length < 8) {
      throw new Error('New passphrase must be at least 8 characters.');
    }

    const meta = await this._getMetaWithSelfHeal();
    if (!meta) throw new Error('Vault not initialized.');

    try {
      const oldIterations = Number(meta.iterations) || DESKTOP_PBKDF2_ITERATIONS;
      const oldKek = await deriveKek(currentPassphrase, base64ToBytes(meta.saltB64), oldIterations);
      const testDek = await unwrapDekWithKek(meta.wrappedDek, oldKek);
      const sentinel = await decryptText(testDek, meta.verifyToken, VERIFY_AAD);
      if (sentinel !== VERIFY_SENTINEL) throw new Error('Mismatch');
    } catch (_) {
      throw new Error('Current passphrase did not match.');
    }

    const nextIterations = isMobileUa() ? MOBILE_PBKDF2_ITERATIONS : DESKTOP_PBKDF2_ITERATIONS;
    const newSalt = randomBytes(32);
    const newKek = await deriveKek(newPassphrase, newSalt, nextIterations);
    const wrappedDek = await wrapDekWithKek(this.dek, newKek);

    const updatedMeta = {
      ...meta,
      saltB64: bytesToBase64(newSalt),
      iterations: nextIterations,
      wrappedDek,
      updatedAt: new Date().toISOString(),
    };
    await this._put('vault_meta', updatedMeta);
    writeMirror(META_MIRROR_KEY, updatedMeta);
    return true;
  }

  // --- Settings ---

  async getSettings() {
    this._requireUnlocked();
    let row = await this._get('settings', 1);
    if (!row) {
      const mirrored = readMirror(SETTINGS_MIRROR_KEY);
      if (mirrored && mirrored.encryptedData) {
        row = mirrored;
        try {
          await this._put('settings', mirrored);
        } catch (_) {
          // Non-fatal
        }
      }
    }
    if (!row) return { ...DEFAULT_BROWSER_SETTINGS };
    const raw = await decryptText(this.dek, row.encryptedData, 'stillwater:settings:1');
    const parsed = JSON.parse(raw);
    if (parsed.theme === 'light') parsed.theme = 'peach';
    return { ...DEFAULT_BROWSER_SETTINGS, ...parsed };
  }

  async saveSettings(partial = {}) {
    this._requireUnlocked();
    let current = { ...DEFAULT_BROWSER_SETTINGS };
    const existing = (await this._get('settings', 1)) || readMirror(SETTINGS_MIRROR_KEY);
    if (existing && existing.encryptedData) {
      try {
        current = {
          ...current,
          ...JSON.parse(await decryptText(this.dek, existing.encryptedData, 'stillwater:settings:1')),
        };
      } catch (_) {
        // Fallback to defaults
      }
    }

    const normalizedTheme = partial.theme === 'light' ? 'peach' : partial.theme;
    const merged = {
      ...current,
      ...(typeof partial.model === 'string' && partial.model.trim() ? { model: partial.model.trim() } : {}),
      ...(ALLOWED_THEMES.has(normalizedTheme) ? { theme: normalizedTheme } : {}),
      ...(ALLOWED_COMPANIONS.has(partial.companion) ? { companion: partial.companion } : {}),
      ...(typeof partial.autoLockMinutes === 'number' && Number.isFinite(partial.autoLockMinutes) && partial.autoLockMinutes >= 0
        ? { autoLockMinutes: Math.min(240, Math.round(partial.autoLockMinutes)) }
        : {}),
      ...(typeof partial.preferredName === 'string' ? { preferredName: partial.preferredName.trim().slice(0, 60) } : {}),
      ...(typeof partial.autoRememberPrompt === 'boolean' ? { autoRememberPrompt: partial.autoRememberPrompt } : {}),
    };

    const encryptedData = await encryptText(this.dek, JSON.stringify(merged), 'stillwater:settings:1');
    const record = {
      id: 1,
      encryptedData,
      updatedAt: new Date().toISOString(),
    };
    await this._put('settings', record);
    writeMirror(SETTINGS_MIRROR_KEY, record);
    return merged;
  }

  // --- Sessions ---

  async listSessions() {
    this._requireUnlocked();
    const rows = await this._getAll('sessions');
    rows.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));

    const sessions = [];
    for (const row of rows) {
      const data = JSON.parse(await decryptText(this.dek, row.encryptedData, `stillwater:sessions:${row.id}`));
      sessions.push({
        id: row.id,
        title: data.title || 'Quiet Check-In',
        summary: data.summary || '',
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      });
    }
    return sessions;
  }

  async getSession(sessionId) {
    this._requireUnlocked();
    const row = await this._get('sessions', sessionId);
    if (!row) return null;
    const data = JSON.parse(await decryptText(this.dek, row.encryptedData, `stillwater:sessions:${row.id}`));
    return {
      id: row.id,
      title: data.title || 'Quiet Check-In',
      summary: data.summary || '',
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  async createSession(title = 'New Conversation') {
    this._requireUnlocked();
    const id = generateId('ses');
    const now = new Date().toISOString();
    const payload = { title: title.trim() || 'New Conversation', summary: '' };
    const encryptedData = await encryptText(this.dek, JSON.stringify(payload), `stillwater:sessions:${id}`);

    await this._put('sessions', { id, createdAt: now, updatedAt: now, encryptedData });
    return {
      id,
      title: payload.title,
      summary: '',
      createdAt: now,
      updatedAt: now,
    };
  }

  async updateSession(sessionId, updates = {}) {
    this._requireUnlocked();
    const current = await this.getSession(sessionId);
    if (!current) return null;

    const payload = {
      title: typeof updates.title === 'string' && updates.title.trim() ? updates.title.trim().slice(0, 100) : current.title,
      summary: typeof updates.summary === 'string' ? updates.summary.trim().slice(0, 800) : current.summary,
    };
    const now = new Date().toISOString();
    const encryptedData = await encryptText(this.dek, JSON.stringify(payload), `stillwater:sessions:${sessionId}`);

    await this._put('sessions', {
      id: sessionId,
      createdAt: current.createdAt,
      updatedAt: now,
      encryptedData,
    });

    return {
      id: sessionId,
      title: payload.title,
      summary: payload.summary,
      createdAt: current.createdAt,
      updatedAt: now,
    };
  }

  async deleteSession(sessionId) {
    this._requireUnlocked();
    await this._delete('sessions', sessionId);
    const allMsgs = await this._getAll('messages');
    for (const m of allMsgs) {
      if (m.sessionId === sessionId) {
        await this._delete('messages', m.id);
      }
    }
    return true;
  }

  // --- Messages ---

  async listMessages(sessionId) {
    this._requireUnlocked();
    const db = await this._ensureDb();
    const tx = db.transaction('messages', 'readonly');
    const index = tx.objectStore('messages').index('sessionId');
    const rows = await txRequest(index.getAll(sessionId));
    rows.sort((a, b) => (a.seq || 0) - (b.seq || 0) || String(a.createdAt).localeCompare(String(b.createdAt)));

    const messages = [];
    for (const row of rows) {
      const data = JSON.parse(await decryptText(this.dek, row.encryptedData, `stillwater:messages:${row.id}`));
      messages.push({
        id: row.id,
        sessionId: row.sessionId,
        role: row.role,
        content: data.content || '',
        somaticCues: Array.isArray(data.somaticCues) ? data.somaticCues : [],
        crisisTriggered: Boolean(data.crisisTriggered),
        createdAt: row.createdAt,
      });
    }
    return messages;
  }

  async addMessage(sessionId, role, content, extras = {}) {
    this._requireUnlocked();
    const id = generateId('msg');
    const now = new Date().toISOString();
    const seq = Date.now() + Math.random();
    const payload = {
      content: String(content || ''),
      somaticCues: Array.isArray(extras.somaticCues) ? extras.somaticCues : [],
      crisisTriggered: Boolean(extras.crisisTriggered),
    };
    const encryptedData = await encryptText(this.dek, JSON.stringify(payload), `stillwater:messages:${id}`);

    await this._put('messages', {
      id,
      sessionId,
      role,
      seq,
      createdAt: now,
      encryptedData,
    });

    const sessionRow = await this._get('sessions', sessionId);
    if (sessionRow) {
      await this._put('sessions', { ...sessionRow, updatedAt: now });
    }

    return {
      id,
      sessionId,
      role,
      content: payload.content,
      somaticCues: payload.somaticCues,
      crisisTriggered: payload.crisisTriggered,
      createdAt: now,
    };
  }

  // --- Continuity Memory Notes ---

  async listMemoryNotes() {
    this._requireUnlocked();
    const rows = await this._getAll('memory_notes');
    rows.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));

    const notes = [];
    for (const row of rows) {
      const data = JSON.parse(await decryptText(this.dek, row.encryptedData, `stillwater:memory_notes:${row.id}`));
      notes.push({
        id: row.id,
        category: row.category,
        text: data.text || '',
        sourceSessionId: data.sourceSessionId || null,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      });
    }
    return notes;
  }

  async addMemoryNote({ category = 'context', text, sourceSessionId = null }) {
    this._requireUnlocked();
    const allowed = new Set(['pattern', 'somatic', 'milestone', 'context']);
    const safeCategory = allowed.has(category) ? category : 'context';
    const cleanText = String(text || '').trim().slice(0, 500);
    if (!cleanText) throw new Error('Memory note text is required');

    const id = generateId('mem');
    const now = new Date().toISOString();
    const encryptedData = await encryptText(
      this.dek,
      JSON.stringify({ text: cleanText, sourceSessionId }),
      `stillwater:memory_notes:${id}`
    );

    await this._put('memory_notes', {
      id,
      category: safeCategory,
      createdAt: now,
      updatedAt: now,
      encryptedData,
    });

    return {
      id,
      category: safeCategory,
      text: cleanText,
      sourceSessionId,
      createdAt: now,
      updatedAt: now,
    };
  }

  async deleteMemoryNote(id) {
    this._requireUnlocked();
    await this._delete('memory_notes', id);
    return true;
  }

  // --- Somatic Check-Ins ---

  async listSomaticCheckins(limit = 40) {
    this._requireUnlocked();
    const rows = await this._getAll('somatic_checkins');
    rows.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));

    const checkins = [];
    for (const row of rows.slice(0, limit)) {
      const data = JSON.parse(await decryptText(this.dek, row.encryptedData, `stillwater:somatic_checkins:${row.id}`));
      checkins.push({
        id: row.id,
        sessionId: row.sessionId || null,
        cues: Array.isArray(data.cues) ? data.cues : [],
        intensity: typeof data.intensity === 'number' ? data.intensity : 3,
        note: data.note || '',
        createdAt: row.createdAt,
      });
    }
    return checkins;
  }

  async addSomaticCheckin({ sessionId = null, cues = [], intensity = 3, note = '' }) {
    this._requireUnlocked();
    const cleanCues = Array.isArray(cues)
      ? cues.map((c) => String(c).trim().slice(0, 50)).filter(Boolean).slice(0, 12)
      : [];
    const cleanNote = String(note || '').trim().slice(0, 400);
    if (cleanCues.length === 0 && !cleanNote) {
      throw new Error('Select at least one sensation or add a brief note');
    }

    const id = generateId('som');
    const now = new Date().toISOString();
    const payload = {
      cues: cleanCues,
      intensity: Math.max(1, Math.min(5, Number(intensity) || 3)),
      note: cleanNote,
    };
    const encryptedData = await encryptText(
      this.dek,
      JSON.stringify(payload),
      `stillwater:somatic_checkins:${id}`
    );

    await this._put('somatic_checkins', {
      id,
      sessionId,
      createdAt: now,
      encryptedData,
    });

    return {
      id,
      sessionId,
      cues: payload.cues,
      intensity: payload.intensity,
      note: payload.note,
      createdAt: now,
    };
  }

  async deleteSomaticCheckin(id) {
    this._requireUnlocked();
    await this._delete('somatic_checkins', id);
    return true;
  }

  // --- Export & Wipe ---

  async exportDecryptedArchive() {
    this._requireUnlocked();
    const sessions = await this.listSessions();
    const fullSessions = [];
    for (const s of sessions) {
      fullSessions.push({
        ...s,
        messages: await this.listMessages(s.id),
      });
    }
    return {
      exportedAt: new Date().toISOString(),
      app: 'Stillwater Private In-Browser Therapist',
      note: 'Generated locally inside your browser. Store or delete safely.',
      settings: await this.getSettings(),
      memoryNotes: await this.listMemoryNotes(),
      somaticCheckins: await this.listSomaticCheckins(100),
      sessions: fullSessions,
    };
  }

  async wipeAllData() {
    this.lock();
    clearMirrors();
    if (this.db) {
      this.db.close();
      this.db = null;
    }
    await new Promise((resolve, reject) => {
      const req = indexedDB.deleteDatabase(DB_NAME);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
      req.onblocked = () => resolve();
    });
    return true;
  }
}
