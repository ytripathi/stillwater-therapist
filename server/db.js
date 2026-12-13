'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const {
  createVaultMaterial,
  unlockVaultMaterial,
  rewrapDek,
  encryptPayload,
  decryptPayload,
  generateId,
  zeroBuffer,
} = require('./crypto');

const ALLOWED_THEMES = new Set(['peach', 'sage', 'lavender', 'dark']);
const ALLOWED_COMPANIONS = new Set(['shih-tzu', 'persian-cat', 'tabby-cat']);

const DEFAULT_SETTINGS = {
  model: 'llama3.1:latest',
  theme: 'peach', // 'peach' | 'sage' | 'lavender' | 'dark'
  companion: 'shih-tzu', // 'shih-tzu' | 'persian-cat' | 'tabby-cat'
  autoLockMinutes: 30, // 0 = never
  preferredName: '',
  autoRememberPrompt: true,
};

class EncryptedVault {
  constructor(dbPath) {
    this.dbPath = dbPath;
    this.dek = null;
    this.db = null;
    this._ensureDirectory();
    this._openDatabase();
  }

  _ensureDirectory() {
    const dir = path.dirname(this.dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    } else {
      try {
        fs.chmodSync(dir, 0o700);
      } catch (_) {
        // Ignore if filesystem does not allow chmod
      }
    }
  }

  _openDatabase() {
    this.db = new DatabaseSync(this.dbPath);
    try {
      if (fs.existsSync(this.dbPath)) {
        fs.chmodSync(this.dbPath, 0o600);
      }
    } catch (_) {
      // Ignore chmod errors
    }

    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      PRAGMA secure_delete = ON;

      CREATE TABLE IF NOT EXISTS vault_meta (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        salt_hex TEXT NOT NULL,
        kdf_params TEXT NOT NULL,
        wrapped_dek TEXT NOT NULL,
        verify_token TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        encrypted_data TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        encrypted_data TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        role TEXT NOT NULL,
        created_at TEXT NOT NULL,
        encrypted_data TEXT NOT NULL,
        FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_messages_session_created
        ON messages(session_id, created_at);

      CREATE TABLE IF NOT EXISTS memory_notes (
        id TEXT PRIMARY KEY,
        category TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        encrypted_data TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS somatic_checkins (
        id TEXT PRIMARY KEY,
        session_id TEXT,
        created_at TEXT NOT NULL,
        encrypted_data TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_somatic_created
        ON somatic_checkins(created_at);
    `);

    try {
      fs.chmodSync(this.dbPath, 0o600);
    } catch (_) {
      // Ignore
    }
  }

  _requireUnlocked() {
    if (!this.dek) {
      const err = new Error('Vault is locked');
      err.code = 'VAULT_LOCKED';
      throw err;
    }
  }

  isInitialized() {
    const row = this.db.prepare('SELECT id FROM vault_meta WHERE id = 1').get();
    return Boolean(row);
  }

  isUnlocked() {
    return Buffer.isBuffer(this.dek);
  }

  setupVault(passphrase, initialModel = DEFAULT_SETTINGS.model) {
    if (this.isInitialized()) {
      throw new Error('Vault is already initialized');
    }
    if (typeof passphrase !== 'string' || passphrase.length < 8) {
      throw new Error('Passphrase must be at least 8 characters');
    }

    const { dek, meta } = createVaultMaterial(passphrase);
    const now = new Date().toISOString();

    this.db.prepare(`
      INSERT INTO vault_meta (id, salt_hex, kdf_params, wrapped_dek, verify_token, created_at, updated_at)
      VALUES (1, ?, ?, ?, ?, ?, ?)
    `).run(meta.saltHex, meta.kdfParams, meta.wrappedDek, meta.verifyToken, now, now);

    this.dek = dek;
    this.saveSettings({ ...DEFAULT_SETTINGS, model: initialModel || DEFAULT_SETTINGS.model });
    return true;
  }

  unlock(passphrase) {
    const row = this.db.prepare('SELECT * FROM vault_meta WHERE id = 1').get();
    if (!row) {
      throw new Error('Vault is not initialized');
    }
    const dek = unlockVaultMaterial(passphrase, {
      saltHex: row.salt_hex,
      kdfParams: row.kdf_params,
      wrappedDek: row.wrapped_dek,
      verifyToken: row.verify_token,
    });
    if (this.dek) {
      zeroBuffer(this.dek);
    }
    this.dek = dek;
    return true;
  }

  lock() {
    if (this.dek) {
      zeroBuffer(this.dek);
      this.dek = null;
    }
  }

  changePassphrase(currentPassphrase, newPassphrase) {
    this._requireUnlocked();
    if (typeof newPassphrase !== 'string' || newPassphrase.length < 8) {
      throw new Error('New passphrase must be at least 8 characters');
    }
    const row = this.db.prepare('SELECT * FROM vault_meta WHERE id = 1').get();
    if (!row) {
      throw new Error('Vault not initialized');
    }
    // Verify current passphrase first
    const verifiedDek = unlockVaultMaterial(currentPassphrase, {
      saltHex: row.salt_hex,
      kdfParams: row.kdf_params,
      wrappedDek: row.wrapped_dek,
      verifyToken: row.verify_token,
    });
    zeroBuffer(verifiedDek);

    const updated = rewrapDek(this.dek, newPassphrase);
    const now = new Date().toISOString();
    this.db.prepare(`
      UPDATE vault_meta
      SET salt_hex = ?, kdf_params = ?, wrapped_dek = ?, updated_at = ?
      WHERE id = 1
    `).run(updated.saltHex, updated.kdfParams, updated.wrappedDek, now);
    return true;
  }

  // --- Settings ---

  getSettings() {
    this._requireUnlocked();
    const row = this.db.prepare('SELECT encrypted_data FROM settings WHERE id = 1').get();
    if (!row) {
      return { ...DEFAULT_SETTINGS };
    }
    const raw = decryptPayload(this.dek, row.encrypted_data, 'stillwater:settings:1');
    const parsed = JSON.parse(raw);
    if (parsed.theme === 'light') parsed.theme = 'peach';
    return { ...DEFAULT_SETTINGS, ...parsed };
  }

  saveSettings(partial) {
    this._requireUnlocked();
    let current = { ...DEFAULT_SETTINGS };
    const existing = this.db.prepare('SELECT encrypted_data FROM settings WHERE id = 1').get();
    if (existing) {
      try {
        current = { ...current, ...JSON.parse(decryptPayload(this.dek, existing.encrypted_data, 'stillwater:settings:1')) };
      } catch (_) {
        // fallback to defaults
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

    const encrypted = encryptPayload(this.dek, JSON.stringify(merged), 'stillwater:settings:1');
    const now = new Date().toISOString();
    this.db.prepare(`
      INSERT INTO settings (id, encrypted_data, updated_at)
      VALUES (1, ?, ?)
      ON CONFLICT(id) DO UPDATE SET encrypted_data = excluded.encrypted_data, updated_at = excluded.updated_at
    `).run(encrypted, now);
    return merged;
  }

  // --- Sessions ---

  listSessions() {
    this._requireUnlocked();
    const rows = this.db.prepare(`
      SELECT s.id, s.created_at, s.updated_at, s.encrypted_data,
             (SELECT COUNT(*) FROM messages m WHERE m.session_id = s.id) AS message_count
      FROM sessions s
      ORDER BY s.updated_at DESC
    `).all();

    return rows.map((row) => {
      const data = JSON.parse(decryptPayload(this.dek, row.encrypted_data, `stillwater:sessions:${row.id}`));
      return {
        id: row.id,
        title: data.title || 'Quiet Check-In',
        summary: data.summary || '',
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        messageCount: Number(row.message_count || 0),
      };
    });
  }

  getSession(sessionId) {
    this._requireUnlocked();
    const row = this.db.prepare('SELECT id, created_at, updated_at, encrypted_data FROM sessions WHERE id = ?').get(sessionId);
    if (!row) return null;
    const data = JSON.parse(decryptPayload(this.dek, row.encrypted_data, `stillwater:sessions:${row.id}`));
    return {
      id: row.id,
      title: data.title || 'Quiet Check-In',
      summary: data.summary || '',
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  createSession(title = 'New Conversation') {
    this._requireUnlocked();
    const id = generateId('ses');
    const now = new Date().toISOString();
    const payload = { title: title.trim() || 'New Conversation', summary: '' };
    const encrypted = encryptPayload(this.dek, JSON.stringify(payload), `stillwater:sessions:${id}`);

    this.db.prepare(`
      INSERT INTO sessions (id, created_at, updated_at, encrypted_data)
      VALUES (?, ?, ?, ?)
    `).run(id, now, now, encrypted);

    return {
      id,
      title: payload.title,
      summary: '',
      createdAt: now,
      updatedAt: now,
      messageCount: 0,
    };
  }

  updateSession(sessionId, updates = {}) {
    this._requireUnlocked();
    const current = this.getSession(sessionId);
    if (!current) return null;

    const payload = {
      title: typeof updates.title === 'string' && updates.title.trim() ? updates.title.trim().slice(0, 100) : current.title,
      summary: typeof updates.summary === 'string' ? updates.summary.trim().slice(0, 800) : current.summary,
    };
    const now = new Date().toISOString();
    const encrypted = encryptPayload(this.dek, JSON.stringify(payload), `stillwater:sessions:${sessionId}`);
    this.db.prepare(`
      UPDATE sessions SET updated_at = ?, encrypted_data = ? WHERE id = ?
    `).run(now, encrypted, sessionId);

    return {
      id: sessionId,
      title: payload.title,
      summary: payload.summary,
      createdAt: current.createdAt,
      updatedAt: now,
    };
  }

  touchSession(sessionId) {
    this._requireUnlocked();
    const now = new Date().toISOString();
    this.db.prepare('UPDATE sessions SET updated_at = ? WHERE id = ?').run(now, sessionId);
  }

  deleteSession(sessionId) {
    this._requireUnlocked();
    const info = this.db.prepare('DELETE FROM sessions WHERE id = ?').run(sessionId);
    return info.changes > 0;
  }

  // --- Messages ---

  listMessages(sessionId) {
    this._requireUnlocked();
    const rows = this.db.prepare(`
      SELECT id, session_id, role, created_at, encrypted_data
      FROM messages
      WHERE session_id = ?
      ORDER BY created_at ASC, rowid ASC
    `).all(sessionId);

    return rows.map((row) => {
      const data = JSON.parse(decryptPayload(this.dek, row.encrypted_data, `stillwater:messages:${row.id}`));
      return {
        id: row.id,
        sessionId: row.session_id,
        role: row.role,
        content: data.content || '',
        somaticCues: Array.isArray(data.somaticCues) ? data.somaticCues : [],
        crisisTriggered: Boolean(data.crisisTriggered),
        createdAt: row.created_at,
      };
    });
  }

  addMessage(sessionId, role, content, extras = {}) {
    this._requireUnlocked();
    const id = generateId('msg');
    const now = new Date().toISOString();
    const payload = {
      content: String(content || ''),
      somaticCues: Array.isArray(extras.somaticCues) ? extras.somaticCues : [],
      crisisTriggered: Boolean(extras.crisisTriggered),
    };
    const encrypted = encryptPayload(this.dek, JSON.stringify(payload), `stillwater:messages:${id}`);

    this.db.prepare(`
      INSERT INTO messages (id, session_id, role, created_at, encrypted_data)
      VALUES (?, ?, ?, ?, ?)
    `).run(id, sessionId, role, now, encrypted);

    this.touchSession(sessionId);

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

  listMemoryNotes() {
    this._requireUnlocked();
    const rows = this.db.prepare(`
      SELECT id, category, created_at, updated_at, encrypted_data
      FROM memory_notes
      ORDER BY updated_at DESC
    `).all();

    return rows.map((row) => {
      const data = JSON.parse(decryptPayload(this.dek, row.encrypted_data, `stillwater:memory_notes:${row.id}`));
      return {
        id: row.id,
        category: row.category,
        text: data.text || '',
        sourceSessionId: data.sourceSessionId || null,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      };
    });
  }

  addMemoryNote({ category = 'context', text, sourceSessionId = null }) {
    this._requireUnlocked();
    const allowed = new Set(['pattern', 'somatic', 'milestone', 'context']);
    const safeCategory = allowed.has(category) ? category : 'context';
    const cleanText = String(text || '').trim().slice(0, 500);
    if (!cleanText) {
      throw new Error('Memory note text is required');
    }

    const id = generateId('mem');
    const now = new Date().toISOString();
    const payload = { text: cleanText, sourceSessionId };
    const encrypted = encryptPayload(this.dek, JSON.stringify(payload), `stillwater:memory_notes:${id}`);

    this.db.prepare(`
      INSERT INTO memory_notes (id, category, created_at, updated_at, encrypted_data)
      VALUES (?, ?, ?, ?, ?)
    `).run(id, safeCategory, now, now, encrypted);

    return {
      id,
      category: safeCategory,
      text: cleanText,
      sourceSessionId,
      createdAt: now,
      updatedAt: now,
    };
  }

  updateMemoryNote(id, { category, text }) {
    this._requireUnlocked();
    const row = this.db.prepare('SELECT id, category, created_at, encrypted_data FROM memory_notes WHERE id = ?').get(id);
    if (!row) return null;
    const current = JSON.parse(decryptPayload(this.dek, row.encrypted_data, `stillwater:memory_notes:${id}`));

    const allowed = new Set(['pattern', 'somatic', 'milestone', 'context']);
    const nextCategory = allowed.has(category) ? category : row.category;
    const nextText = typeof text === 'string' && text.trim() ? text.trim().slice(0, 500) : current.text;
    const now = new Date().toISOString();
    const payload = { ...current, text: nextText };
    const encrypted = encryptPayload(this.dek, JSON.stringify(payload), `stillwater:memory_notes:${id}`);

    this.db.prepare(`
      UPDATE memory_notes SET category = ?, updated_at = ?, encrypted_data = ? WHERE id = ?
    `).run(nextCategory, now, encrypted, id);

    return {
      id,
      category: nextCategory,
      text: nextText,
      sourceSessionId: current.sourceSessionId || null,
      createdAt: row.created_at,
      updatedAt: now,
    };
  }

  deleteMemoryNote(id) {
    this._requireUnlocked();
    const info = this.db.prepare('DELETE FROM memory_notes WHERE id = ?').run(id);
    return info.changes > 0;
  }

  // --- Somatic Check-Ins ---

  listSomaticCheckins(limit = 30) {
    this._requireUnlocked();
    const rows = this.db.prepare(`
      SELECT id, session_id, created_at, encrypted_data
      FROM somatic_checkins
      ORDER BY created_at DESC
      LIMIT ?
    `).all(Math.max(1, Math.min(100, limit)));

    return rows.map((row) => {
      const data = JSON.parse(decryptPayload(this.dek, row.encrypted_data, `stillwater:somatic_checkins:${row.id}`));
      return {
        id: row.id,
        sessionId: row.session_id,
        cues: Array.isArray(data.cues) ? data.cues : [],
        intensity: typeof data.intensity === 'number' ? data.intensity : 3,
        note: data.note || '',
        createdAt: row.created_at,
      };
    });
  }

  addSomaticCheckin({ sessionId = null, cues = [], intensity = 3, note = '' }) {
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
    const encrypted = encryptPayload(this.dek, JSON.stringify(payload), `stillwater:somatic_checkins:${id}`);

    this.db.prepare(`
      INSERT INTO somatic_checkins (id, session_id, created_at, encrypted_data)
      VALUES (?, ?, ?, ?)
    `).run(id, sessionId, now, encrypted);

    return {
      id,
      sessionId,
      cues: payload.cues,
      intensity: payload.intensity,
      note: payload.note,
      createdAt: now,
    };
  }

  deleteSomaticCheckin(id) {
    this._requireUnlocked();
    const info = this.db.prepare('DELETE FROM somatic_checkins WHERE id = ?').run(id);
    return info.changes > 0;
  }

  // --- Local Export & Full Wipe ---

  exportDecryptedArchive() {
    this._requireUnlocked();
    const sessions = this.listSessions().map((s) => ({
      ...s,
      messages: this.listMessages(s.id),
    }));
    return {
      exportedAt: new Date().toISOString(),
      app: 'Stillwater Local Therapist',
      note: 'This export was generated locally on your device. Store or delete it safely.',
      settings: this.getSettings(),
      memoryNotes: this.listMemoryNotes(),
      somaticCheckins: this.listSomaticCheckins(100),
      sessions,
    };
  }

  wipeAllData() {
    this.lock();
    if (this.db) {
      try {
        this.db.close();
      } catch (_) {
        // Ignore
      }
      this.db = null;
    }
    for (const suffix of ['', '-wal', '-shm']) {
      const target = `${this.dbPath}${suffix}`;
      if (fs.existsSync(target)) {
        fs.unlinkSync(target);
      }
    }
    this._openDatabase();
    return true;
  }

  close() {
    this.lock();
    if (this.db) {
      try {
        this.db.close();
      } catch (_) {
        // Ignore
      }
      this.db = null;
    }
  }
}

module.exports = {
  EncryptedVault,
  DEFAULT_SETTINGS,
};
