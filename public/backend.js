// Unified Backend Abstraction:
// - Automatically runs 100% in-browser (Web Crypto AES-256-GCM + IndexedDB + WebLLM WebGPU)
//   when deployed publicly on Vercel / GitHub Pages / Cloudflare Pages (or with ?mode=browser).
// - Automatically uses the local Node.js + SQLite + Ollama server when run on localhost via Start Stillwater.command.

import { BrowserEncryptedVault } from './browser-vault.js';
import { BrowserWebGpuAI } from './browser-ai.js';
import {
  CRISIS_RESOURCES,
  CRISIS_FALLBACK_MESSAGE,
  detectCrisisSignal,
  deriveQuickTitle,
  buildSystemPrompt,
  buildDistillationMessages,
} from './browser-prompt.js';

function processSseBlock(block, handlers) {
  let eventName = 'message';
  let dataStr = '';
  for (const line of block.split('\n')) {
    if (line.startsWith('event:')) eventName = line.slice(6).trim();
    else if (line.startsWith('data:')) dataStr += line.slice(5).trim();
  }
  if (!dataStr) return;
  let payload;
  try {
    payload = JSON.parse(dataStr);
  } catch (_) {
    return;
  }
  if (eventName === 'meta' && handlers.onMeta) handlers.onMeta(payload);
  if (eventName === 'token' && handlers.onToken) handlers.onToken(payload);
  if (eventName === 'done' && handlers.onDone) handlers.onDone(payload);
  if (eventName === 'error' && handlers.onError) handlers.onError(payload);
}

export class StillwaterBackend {
  constructor() {
    this.mode = 'browser-webgpu'; // 'local-ollama' | 'browser-webgpu'
    this.vault = new BrowserEncryptedVault();
    this.webGpuAI = new BrowserWebGpuAI();
    this.lastActivityAt = Date.now();
    this.onAutoLock = null;
    this._autoLockTimer = null;
  }

  onModelProgress(fn) {
    return this.webGpuAI.onProgress(fn);
  }

  touchActivity() {
    this.lastActivityAt = Date.now();
  }

  _startBrowserAutoLockWatch() {
    if (this._autoLockTimer) clearInterval(this._autoLockTimer);
    this._autoLockTimer = setInterval(async () => {
      if (this.mode !== 'browser-webgpu' || !this.vault.isUnlocked()) return;
      try {
        const settings = await this.vault.getSettings();
        const mins = Number(settings.autoLockMinutes ?? 30);
        if (mins > 0 && Date.now() - this.lastActivityAt >= mins * 60 * 1000) {
          this.vault.lock();
          if (typeof this.onAutoLock === 'function') this.onAutoLock();
        }
      } catch (_) {
        // Ignore
      }
    }, 30000);
  }

  async detectMode() {
    const params = new URLSearchParams(window.location.search);
    const forceBrowser = params.get('mode') === 'browser';
    const isLocalOrLanHost =
      window.location.hostname === '127.0.0.1' ||
      window.location.hostname === 'localhost' ||
      /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[0-1])\.)/.test(window.location.hostname) ||
      window.location.hostname.endsWith('.local');

    if (!forceBrowser && isLocalOrLanHost) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 900);
      try {
        const res = await fetch('/api/status', {
          credentials: 'same-origin',
          signal: controller.signal,
        });
        const ct = res.headers.get('content-type') || '';
        if (res.ok && ct.includes('application/json')) {
          const data = await res.json();
          if (data && data.privacy && (data.privacy.host === '127.0.0.1' || data.privacy.localServer)) {
            this.mode = 'local-ollama';
            return this.mode;
          }
        }
      } catch (_) {
        // Static local preview or no backend -> use browser mode
      } finally {
        clearTimeout(timeout);
      }
    }

    this.mode = 'browser-webgpu';
    await this.webGpuAI.detectCapabilities();
    this._startBrowserAutoLockWatch();
    return this.mode;
  }

  async _httpApi(path, options = {}) {
    const res = await fetch(path, {
      credentials: 'same-origin',
      headers: {
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(options.headers || {}),
      },
      ...options,
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
    const isJson = (res.headers.get('content-type') || '').includes('application/json');
    const data = isJson ? await res.json() : null;
    if (res.status === 401 && data && data.locked) {
      const err = new Error(data.error || 'Vault locked');
      err.locked = true;
      throw err;
    }
    if (!res.ok) {
      throw new Error((data && data.error) || `Request failed (${res.status})`);
    }
    return data;
  }

  async getStatus() {
    if (this.mode === 'local-ollama') {
      const data = await this._httpApi('/api/status');
      return {
        mode: 'local-ollama',
        initialized: data.initialized,
        unlocked: data.unlocked,
        settings: data.settings,
        crisisResources: data.crisisResources || CRISIS_RESOURCES,
        ai: {
          engineName: 'Local Ollama',
          running: Boolean(data.ollama?.running),
          loaded: Boolean(data.ollama?.running),
          loadedModelId: data.settings?.model || data.ollama?.models?.[0]?.name || '',
          supported: true,
          models: (data.ollama?.models || []).map((m) => ({
            name: m.name,
            label: m.size ? `${m.name} (${(m.size / 1e9).toFixed(1)} GB)` : m.name,
            size: m.size || 0,
          })),
          error: data.ollama?.error || '',
        },
      };
    }

    // Browser-only private mode
    const caps = await this.webGpuAI.detectCapabilities();
    const initialized = await this.vault.isInitialized();
    const unlocked = this.vault.isUnlocked();
    const settings = unlocked ? await this.vault.getSettings() : null;
    const models = this.webGpuAI.getAvailableModels();

    return {
      mode: 'browser-webgpu',
      initialized,
      unlocked,
      settings,
      crisisResources: CRISIS_RESOURCES,
      ai: {
        engineName: caps.webgpu ? 'In-Browser WebGPU AI' : 'In-Browser Mobile WASM AI',
        runtime: caps.runtime || 'wasm',
        ios: Boolean(caps.ios),
        mobile: Boolean(caps.mobile),
        previousCrash: this.webGpuAI.previousCrash || null,
        running: caps.supported && Boolean(this.webGpuAI.loadedModelId),
        loaded: Boolean(this.webGpuAI.loadedModelId),
        loadedModelId: this.webGpuAI.loadedModelId || '',
        supported: caps.supported,
        models,
        error: caps.supported ? '' : caps.reason,
      },
    };
  }

  async setupVault({ passphrase, preferredName }) {
    this.touchActivity();
    if (this.mode === 'local-ollama') {
      return this._httpApi('/api/vault/setup', {
        method: 'POST',
        body: { passphrase, preferredName },
      });
    }
    const defaultModel = this.webGpuAI.getDefaultModelId();
    const settings = await this.vault.setupVault(passphrase, { preferredName, model: defaultModel });
    return { ok: true, settings };
  }

  async unlockVault(passphrase) {
    this.touchActivity();
    if (this.mode === 'local-ollama') {
      return this._httpApi('/api/vault/unlock', {
        method: 'POST',
        body: { passphrase },
      });
    }
    const settings = await this.vault.unlock(passphrase);
    return { ok: true, settings };
  }

  async lockVault() {
    if (this.mode === 'local-ollama') {
      try {
        await this._httpApi('/api/vault/lock', { method: 'POST' });
      } catch (_) {
        // Ignore
      }
      return { ok: true };
    }
    this.vault.lock();
    return { ok: true };
  }

  async changePassphrase(currentPassphrase, newPassphrase) {
    this.touchActivity();
    if (this.mode === 'local-ollama') {
      return this._httpApi('/api/vault/passphrase', {
        method: 'POST',
        body: { currentPassphrase, newPassphrase },
      });
    }
    await this.vault.changePassphrase(currentPassphrase, newPassphrase);
    return { ok: true };
  }

  async loadBrowserModel(modelId) {
    if (this.mode !== 'browser-webgpu') return true;
    this.touchActivity();
    const settings = this.vault.isUnlocked() ? await this.vault.getSettings() : null;
    let target = modelId || settings?.model || this.webGpuAI.getDefaultModelId();
    if (this.webGpuAI.previousCrash && target === this.webGpuAI.previousCrash.modelId) {
      target = this.webGpuAI.getDefaultModelId();
      if (this.vault.isUnlocked()) {
        await this.vault.saveSettings({ model: target });
      }
    }
    await this.webGpuAI.ensureLoaded(target);
    this.webGpuAI.previousCrash = null;
    return true;
  }

  async saveSettings(partial) {
    this.touchActivity();
    if (this.mode === 'local-ollama') {
      return this._httpApi('/api/settings', { method: 'PATCH', body: partial });
    }
    const settings = await this.vault.saveSettings(partial);
    return { settings };
  }

  async listSessions() {
    this.touchActivity();
    if (this.mode === 'local-ollama') return this._httpApi('/api/sessions');
    return { sessions: await this.vault.listSessions() };
  }

  async createSession(title = 'New Conversation') {
    this.touchActivity();
    if (this.mode === 'local-ollama') {
      return this._httpApi('/api/sessions', { method: 'POST', body: { title } });
    }
    return { session: await this.vault.createSession(title) };
  }

  async deleteSession(sessionId) {
    this.touchActivity();
    if (this.mode === 'local-ollama') {
      return this._httpApi(`/api/sessions/${encodeURIComponent(sessionId)}`, { method: 'DELETE' });
    }
    await this.vault.deleteSession(sessionId);
    return { ok: true };
  }

  async getSessionMessages(sessionId) {
    this.touchActivity();
    if (this.mode === 'local-ollama') {
      return this._httpApi(`/api/sessions/${encodeURIComponent(sessionId)}/messages`);
    }
    const session = await this.vault.getSession(sessionId);
    if (!session) throw new Error('Session not found');
    const messages = await this.vault.listMessages(sessionId);
    return { session, messages };
  }

  async sendChatMessage({ sessionId, content, somaticCues = [], signal, onMeta, onToken, onDone, onError }) {
    this.touchActivity();

    if (this.mode === 'local-ollama') {
      const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/chat`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        signal,
        body: JSON.stringify({ content, somaticCues }),
      });
      if (res.status === 401) {
        const err = new Error('Vault locked');
        err.locked = true;
        throw err;
      }
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || 'Could not send message.');
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let splitIdx;
        while ((splitIdx = buffer.indexOf('\n\n')) !== -1) {
          const rawEvent = buffer.slice(0, splitIdx);
          buffer = buffer.slice(splitIdx + 2);
          processSseBlock(rawEvent, { onMeta, onToken, onDone, onError });
        }
      }
      return;
    }

    // --- Browser-Only Private Mode (IndexedDB AES-256 + WebGPU AI) ---
    const session = await this.vault.getSession(sessionId);
    if (!session) throw new Error('Session not found');

    const existingMessages = await this.vault.listMessages(sessionId);
    const crisisDetected = detectCrisisSignal(content);

    const userMessage = await this.vault.addMessage(sessionId, 'user', content, {
      somaticCues,
      crisisTriggered: crisisDetected,
    });

    if (somaticCues.length > 0) {
      try {
        await this.vault.addSomaticCheckin({ sessionId, cues: somaticCues, intensity: 3, note: '' });
      } catch (_) {
        // Non-fatal
      }
    }

    let updatedTitle = session.title;
    if (existingMessages.length === 0 && (session.title === 'New Conversation' || session.title === 'Quiet Check-In')) {
      updatedTitle = deriveQuickTitle(content);
      await this.vault.updateSession(sessionId, { title: updatedTitle });
    }

    if (onMeta) {
      onMeta({
        userMessage,
        sessionTitle: updatedTitle,
        crisisDetected,
        crisisResources: crisisDetected ? CRISIS_RESOURCES : [],
      });
    }

    const settings = await this.vault.getSettings();
    const memoryNotes = await this.vault.listMemoryNotes();
    const recentSessions = (await this.vault.listSessions()).filter((s) => s.id !== sessionId);
    const recentSomatic = await this.vault.listSomaticCheckins(5);

    const systemPrompt = buildSystemPrompt({
      preferredName: settings.preferredName,
      memoryNotes,
      recentSessionSummaries: recentSessions,
      recentSomaticCheckins: recentSomatic,
      currentSomaticCues: somaticCues,
      crisisDetected,
    });

    const historyWindow = [...existingMessages, userMessage].slice(-16).map((m) => ({
      role: m.role,
      content: m.content,
    }));

    const aiMessages = [{ role: 'system', content: systemPrompt }, ...historyWindow];
    let fullReply = '';

    try {
      fullReply = await this.webGpuAI.streamChat({
        modelId: settings.model,
        messages: aiMessages,
        signal,
        onToken: (tok) => {
          this.touchActivity();
          if (onToken) onToken({ token: tok });
        },
      });

      if (!fullReply && crisisDetected) {
        fullReply = CRISIS_FALLBACK_MESSAGE;
        if (onToken) onToken({ token: fullReply });
      }

      const assistantMessage = await this.vault.addMessage(sessionId, 'assistant', fullReply, {
        crisisTriggered: crisisDetected,
      });
      if (onDone) await onDone({ assistantMessage, sessionTitle: updatedTitle });
    } catch (err) {
      if (err.name === 'AbortError') {
        if (fullReply.trim()) {
          const partialMsg = await this.vault.addMessage(sessionId, 'assistant', fullReply.trim(), {
            crisisTriggered: crisisDetected,
          });
          if (onDone) await onDone({ assistantMessage: partialMsg, aborted: true });
        }
        throw err;
      }
      if (crisisDetected) {
        const assistantMessage = await this.vault.addMessage(sessionId, 'assistant', CRISIS_FALLBACK_MESSAGE, {
          crisisTriggered: true,
        });
        if (onToken) onToken({ token: CRISIS_FALLBACK_MESSAGE });
        if (onDone) await onDone({ assistantMessage, fallback: true });
        return;
      }
      if (onError) onError({ error: err.message || 'Could not generate response on-device.' });
    }
  }

  async distillSession(sessionId) {
    this.touchActivity();
    if (this.mode === 'local-ollama') {
      return this._httpApi(`/api/sessions/${encodeURIComponent(sessionId)}/distill`, { method: 'POST' });
    }

    const session = await this.vault.getSession(sessionId);
    if (!session) throw new Error('Session not found');
    const messages = await this.vault.listMessages(sessionId);
    if (messages.length < 2) {
      throw new Error('Have at least one exchange before saving continuity notes.');
    }

    const settings = await this.vault.getSettings();
    const existingMemory = await this.vault.listMemoryNotes();
    const promptMessages = buildDistillationMessages(messages, existingMemory);

    const result = await this.webGpuAI.generateJson({
      modelId: settings.model,
      messages: promptMessages,
    });

    const updatedSession = await this.vault.updateSession(sessionId, {
      title: typeof result.title === 'string' && result.title.trim() ? result.title.trim() : session.title,
      summary: typeof result.summary === 'string' ? result.summary.trim() : session.summary,
    });

    const addedNotes = [];
    if (Array.isArray(result.notes)) {
      for (const item of result.notes.slice(0, 3)) {
        if (item && typeof item.text === 'string' && item.text.trim()) {
          addedNotes.push(
            await this.vault.addMemoryNote({
              category: item.category || 'context',
              text: item.text.trim(),
              sourceSessionId: sessionId,
            })
          );
        }
      }
    }
    return { session: updatedSession, addedNotes };
  }

  async listMemoryNotes() {
    this.touchActivity();
    if (this.mode === 'local-ollama') return this._httpApi('/api/memory');
    return { notes: await this.vault.listMemoryNotes() };
  }

  async addMemoryNote(payload) {
    this.touchActivity();
    if (this.mode === 'local-ollama') {
      return this._httpApi('/api/memory', { method: 'POST', body: payload });
    }
    return { note: await this.vault.addMemoryNote(payload) };
  }

  async deleteMemoryNote(id) {
    this.touchActivity();
    if (this.mode === 'local-ollama') {
      return this._httpApi(`/api/memory/${encodeURIComponent(id)}`, { method: 'DELETE' });
    }
    await this.vault.deleteMemoryNote(id);
    return { ok: true };
  }

  async listSomaticCheckins() {
    this.touchActivity();
    if (this.mode === 'local-ollama') return this._httpApi('/api/somatic');
    return { checkins: await this.vault.listSomaticCheckins(40) };
  }

  async addSomaticCheckin(payload) {
    this.touchActivity();
    if (this.mode === 'local-ollama') {
      return this._httpApi('/api/somatic', { method: 'POST', body: payload });
    }
    return { checkin: await this.vault.addSomaticCheckin(payload) };
  }

  async deleteSomaticCheckin(id) {
    this.touchActivity();
    if (this.mode === 'local-ollama') {
      return this._httpApi(`/api/somatic/${encodeURIComponent(id)}`, { method: 'DELETE' });
    }
    await this.vault.deleteSomaticCheckin(id);
    return { ok: true };
  }

  async exportBackup() {
    this.touchActivity();
    if (this.mode === 'local-ollama') {
      window.location.href = '/api/vault/export';
      return;
    }
    const archive = await this.vault.exportDecryptedArchive();
    const stamp = new Date().toISOString().slice(0, 10);
    const blob = new Blob([JSON.stringify(archive, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `stillwater-local-export-${stamp}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async wipeVault(confirmText) {
    if (confirmText !== 'ERASE MY LOCAL VAULT') {
      throw new Error('Type ERASE MY LOCAL VAULT exactly to confirm.');
    }
    if (this.mode === 'local-ollama') {
      return this._httpApi('/api/vault/wipe', { method: 'POST', body: { confirm: confirmText } });
    }
    await this.vault.wipeAllData();
    return { ok: true };
  }
}
