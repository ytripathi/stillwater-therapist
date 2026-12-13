'use strict';

const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { URL } = require('node:url');

const { EncryptedVault } = require('./db');
const { generateSessionToken } = require('./crypto');
const {
  CRISIS_RESOURCES,
  detectCrisisSignal,
  buildSystemPrompt,
  buildDistillationMessages,
} = require('./prompt');
const { getOllamaStatus, streamChat, generateJsonCompletion } = require('./ollama');

const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');
const DEFAULT_DB_PATH = path.resolve(__dirname, '..', 'data', 'sanctuary.db');
const DEFAULT_PORT = Number(process.env.PORT) || 3471;
const SESSION_COOKIE_NAME = 'stillwater_session';
const MAX_BODY_BYTES = 1024 * 1024; // 1 MB

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon',
};

const CSP_HEADER = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "font-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

function parseCookies(cookieHeader = '') {
  const result = {};
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) result[key] = decodeURIComponent(val);
  }
  return result;
}

function setSecurityHeaders(res, isApi = false) {
  res.setHeader('Content-Security-Policy', CSP_HEADER);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), interest-cohort=()');
  if (isApi) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
  }
}

function sendJson(res, statusCode, data, extraHeaders = {}) {
  setSecurityHeaders(res, true);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    ...extraHeaders,
  });
  res.end(JSON.stringify(data));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        const err = new Error('Request payload too large');
        err.statusCode = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw.trim() ? JSON.parse(raw) : {});
      } catch (_) {
        const err = new Error('Invalid JSON payload');
        err.statusCode = 400;
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function deriveQuickTitle(text) {
  const cleaned = String(text || '')
    .replace(/\s+/g, ' ')
    .replace(/[^\p{L}\p{N}\s'-]/gu, '')
    .trim();
  if (!cleaned) return 'Quiet Check-In';
  const words = cleaned.split(' ').slice(0, 6).join(' ');
  const titled = words.charAt(0).toUpperCase() + words.slice(1);
  return titled.length > 48 ? `${titled.slice(0, 45).trim()}…` : titled;
}

function isPrivateLanHostname(hostname) {
  if (!hostname || typeof hostname !== 'string') return false;
  const h = hostname.toLowerCase();
  if (h === '127.0.0.1' || h === 'localhost' || h.endsWith('.local')) return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
  return false;
}

function isAllowedHostHeader(hostHeader, allowLan = false) {
  if (!hostHeader || typeof hostHeader !== 'string') return false;
  const stripped = hostHeader.trim().replace(/:\d+$/, '');
  if (!allowLan) {
    return stripped === '127.0.0.1' || stripped.toLowerCase() === 'localhost';
  }
  return isPrivateLanHostname(stripped);
}

function isAllowedOrigin(originHeader, allowLan = false) {
  if (!originHeader) return true; // Same-origin GET or non-browser local calls
  try {
    const u = new URL(originHeader);
    if (u.protocol !== 'http:') return false;
    if (!allowLan) {
      return u.hostname === '127.0.0.1' || u.hostname === 'localhost';
    }
    return isPrivateLanHostname(u.hostname);
  } catch (_) {
    return false;
  }
}

function getLocalLanAddresses() {
  const ifaces = os.networkInterfaces();
  const addrs = [];
  for (const list of Object.values(ifaces)) {
    for (const info of list || []) {
      if (info && info.family === 'IPv4' && !info.internal) {
        addrs.push(info.address);
      }
    }
  }
  return addrs;
}

function createAppServer(options = {}) {
  const dbPath = options.dbPath || DEFAULT_DB_PATH;
  const allowLan = Boolean(options.allowLan);
  const vault = new EncryptedVault(dbPath);

  let activeSessionToken = null;
  let lastActivityAt = Date.now();
  let failedAttempts = 0;
  let lockedUntilMs = 0;

  function lockVaultAndClearAuth() {
    vault.lock();
    activeSessionToken = null;
  }

  function checkAutoLock() {
    if (!vault.isUnlocked()) return;
    let autoLockMinutes = 30;
    try {
      const settings = vault.getSettings();
      autoLockMinutes = Number(settings.autoLockMinutes ?? 30);
    } catch (_) {
      return;
    }
    if (autoLockMinutes > 0) {
      const elapsedMs = Date.now() - lastActivityAt;
      if (elapsedMs >= autoLockMinutes * 60 * 1000) {
        lockVaultAndClearAuth();
      }
    }
  }

  const autoLockInterval = setInterval(checkAutoLock, 30 * 1000);
  if (typeof autoLockInterval.unref === 'function') {
    autoLockInterval.unref();
  }

  function isAuthenticated(req) {
    checkAutoLock();
    if (!vault.isUnlocked() || !activeSessionToken) return false;
    const cookies = parseCookies(req.headers.cookie || '');
    return cookies[SESSION_COOKIE_NAME] === activeSessionToken;
  }

  function makeSessionCookie(token) {
    return `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/`;
  }

  function clearSessionCookie() {
    return `${SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`;
  }

  function requireAuth(req, res) {
    if (!isAuthenticated(req)) {
      sendJson(res, 401, { error: 'Vault is locked. Please unlock to continue.', locked: true });
      return false;
    }
    lastActivityAt = Date.now();
    return true;
  }

  function serveStatic(req, res, pathname) {
    const safePath = pathname === '/' ? '/index.html' : pathname;
    const resolved = path.resolve(PUBLIC_DIR, `.${safePath}`);
    if (!resolved.startsWith(PUBLIC_DIR)) {
      sendJson(res, 403, { error: 'Forbidden' });
      return;
    }
    if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
      sendJson(res, 404, { error: 'Not found' });
      return;
    }
    const ext = path.extname(resolved).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    setSecurityHeaders(res, false);
    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': 'no-cache',
    });
    fs.createReadStream(resolved).pipe(res);
  }

  const server = http.createServer(async (req, res) => {
    try {
      // Strictly reject non-local (or non-LAN when ALLOW_LAN=1) Host headers
      if (!isAllowedHostHeader(req.headers.host, allowLan)) {
        sendJson(res, 403, { error: 'Access restricted to local network only.' });
        return;
      }

      // Strictly reject cross-origin requests from external sites
      if (!isAllowedOrigin(req.headers.origin, allowLan)) {
        sendJson(res, 403, { error: 'Cross-origin requests are blocked.' });
        return;
      }

      const urlObj = new URL(req.url, `http://${req.headers.host}`);
      const pathname = urlObj.pathname;
      const method = req.method.toUpperCase();

      // Static frontend assets
      if (!pathname.startsWith('/api/')) {
        if (method !== 'GET' && method !== 'HEAD') {
          sendJson(res, 405, { error: 'Method not allowed' });
          return;
        }
        serveStatic(req, res, pathname);
        return;
      }

      // --- Public Local Status ---
      if (method === 'GET' && pathname === '/api/status') {
        checkAutoLock();
        const initialized = vault.isInitialized();
        const authenticated = isAuthenticated(req);
        const ollama = await getOllamaStatus();
        let settings = null;
        if (authenticated) {
          settings = vault.getSettings();
        }
        sendJson(res, 200, {
          initialized,
          unlocked: authenticated,
          vaultUnlockedOnServer: vault.isUnlocked(),
          ollama,
          settings,
          crisisResources: CRISIS_RESOURCES,
          privacy: {
            localServer: true,
            host: allowLan ? 'private-lan' : '127.0.0.1',
            encryption: 'AES-256-GCM (Envelope + scrypt)',
            externalNetworkCalls: 'Blocked (CSP + Local-only)',
            dbFile: path.basename(dbPath),
          },
        });
        return;
      }

      // --- Vault Setup ---
      if (method === 'POST' && pathname === '/api/vault/setup') {
        if (vault.isInitialized()) {
          sendJson(res, 409, { error: 'Vault is already set up.' });
          return;
        }
        const body = await readJsonBody(req);
        const passphrase = String(body.passphrase || '');
        if (passphrase.length < 8) {
          sendJson(res, 400, { error: 'Please choose a passphrase of at least 8 characters.' });
          return;
        }

        const ollama = await getOllamaStatus();
        const preferredModel = body.model || (ollama.models[0]?.name) || 'llama3.1:latest';
        vault.setupVault(passphrase, preferredModel);
        if (typeof body.preferredName === 'string' && body.preferredName.trim()) {
          vault.saveSettings({ preferredName: body.preferredName.trim() });
        }

        activeSessionToken = generateSessionToken();
        lastActivityAt = Date.now();
        failedAttempts = 0;
        lockedUntilMs = 0;

        sendJson(
          res,
          201,
          { ok: true, settings: vault.getSettings() },
          { 'Set-Cookie': makeSessionCookie(activeSessionToken) }
        );
        return;
      }

      // --- Vault Unlock ---
      if (method === 'POST' && pathname === '/api/vault/unlock') {
        if (!vault.isInitialized()) {
          sendJson(res, 400, { error: 'Vault has not been initialized yet.' });
          return;
        }
        const now = Date.now();
        if (lockedUntilMs > now) {
          const waitSec = Math.ceil((lockedUntilMs - now) / 1000);
          sendJson(res, 429, { error: `Too many attempts. Please wait ${waitSec} seconds and try again.` });
          return;
        }
        const body = await readJsonBody(req);
        const passphrase = String(body.passphrase || '');
        try {
          vault.unlock(passphrase);
          failedAttempts = 0;
          lockedUntilMs = 0;
          activeSessionToken = generateSessionToken();
          lastActivityAt = Date.now();
          sendJson(
            res,
            200,
            { ok: true, settings: vault.getSettings() },
            { 'Set-Cookie': makeSessionCookie(activeSessionToken) }
          );
        } catch (_) {
          failedAttempts += 1;
          if (failedAttempts >= 5) {
            lockedUntilMs = Date.now() + 30 * 1000;
            failedAttempts = 0;
          }
          sendJson(res, 401, { error: 'That passphrase did not match. Please try again.' });
        }
        return;
      }

      // --- Vault Lock ---
      if (method === 'POST' && pathname === '/api/vault/lock') {
        lockVaultAndClearAuth();
        sendJson(res, 200, { ok: true }, { 'Set-Cookie': clearSessionCookie() });
        return;
      }

      // --- All routes below require unlocked authenticated vault ---
      if (!requireAuth(req, res)) return;

      // --- Change Passphrase ---
      if (method === 'POST' && pathname === '/api/vault/passphrase') {
        const body = await readJsonBody(req);
        try {
          vault.changePassphrase(String(body.currentPassphrase || ''), String(body.newPassphrase || ''));
          activeSessionToken = generateSessionToken();
          sendJson(
            res,
            200,
            { ok: true },
            { 'Set-Cookie': makeSessionCookie(activeSessionToken) }
          );
        } catch (err) {
          sendJson(res, 400, { error: err.message || 'Could not update passphrase.' });
        }
        return;
      }

      // --- Local Export ---
      if (method === 'GET' && pathname === '/api/vault/export') {
        const archive = vault.exportDecryptedArchive();
        const stamp = new Date().toISOString().slice(0, 10);
        setSecurityHeaders(res, true);
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': `attachment; filename="stillwater-local-export-${stamp}.json"`,
        });
        res.end(JSON.stringify(archive, null, 2));
        return;
      }

      // --- Wipe All Local Data ---
      if (method === 'POST' && pathname === '/api/vault/wipe') {
        const body = await readJsonBody(req);
        if (body.confirm !== 'ERASE MY LOCAL VAULT') {
          sendJson(res, 400, { error: 'Confirmation phrase did not match.' });
          return;
        }
        vault.wipeAllData();
        activeSessionToken = null;
        sendJson(res, 200, { ok: true }, { 'Set-Cookie': clearSessionCookie() });
        return;
      }

      // --- Settings ---
      if (method === 'GET' && pathname === '/api/settings') {
        sendJson(res, 200, { settings: vault.getSettings() });
        return;
      }
      if (method === 'PATCH' && pathname === '/api/settings') {
        const body = await readJsonBody(req);
        const settings = vault.saveSettings(body);
        sendJson(res, 200, { settings });
        return;
      }

      // --- Sessions ---
      if (method === 'GET' && pathname === '/api/sessions') {
        sendJson(res, 200, { sessions: vault.listSessions() });
        return;
      }
      if (method === 'POST' && pathname === '/api/sessions') {
        const body = await readJsonBody(req);
        const session = vault.createSession(body.title || 'New Conversation');
        sendJson(res, 201, { session });
        return;
      }

      const sessionMatch = pathname.match(/^\/api\/sessions\/([^/]+)$/);
      if (sessionMatch) {
        const sessionId = decodeURIComponent(sessionMatch[1]);
        if (method === 'PATCH') {
          const body = await readJsonBody(req);
          const updated = vault.updateSession(sessionId, body);
          if (!updated) return sendJson(res, 404, { error: 'Session not found' });
          return sendJson(res, 200, { session: updated });
        }
        if (method === 'DELETE') {
          const deleted = vault.deleteSession(sessionId);
          if (!deleted) return sendJson(res, 404, { error: 'Session not found' });
          return sendJson(res, 200, { ok: true });
        }
      }

      // --- Session Messages ---
      const messagesMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/messages$/);
      if (messagesMatch && method === 'GET') {
        const sessionId = decodeURIComponent(messagesMatch[1]);
        const session = vault.getSession(sessionId);
        if (!session) return sendJson(res, 404, { error: 'Session not found' });
        const messages = vault.listMessages(sessionId);
        return sendJson(res, 200, { session, messages });
      }

      // --- Session Chat (SSE Streaming with Local Ollama) ---
      const chatMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/chat$/);
      if (chatMatch && method === 'POST') {
        const sessionId = decodeURIComponent(chatMatch[1]);
        const session = vault.getSession(sessionId);
        if (!session) return sendJson(res, 404, { error: 'Session not found' });

        const body = await readJsonBody(req);
        const content = String(body.content || '').trim();
        const somaticCues = Array.isArray(body.somaticCues)
          ? body.somaticCues.map((c) => String(c).trim()).filter(Boolean).slice(0, 10)
          : [];

        if (!content) {
          return sendJson(res, 400, { error: 'Please share a thought before sending.' });
        }

        const existingMessages = vault.listMessages(sessionId);
        const crisisDetected = detectCrisisSignal(content);

        // Persist encrypted user message immediately
        const userMessage = vault.addMessage(sessionId, 'user', content, {
          somaticCues,
          crisisTriggered: crisisDetected,
        });

        // Log somatic cues if attached
        if (somaticCues.length > 0) {
          try {
            vault.addSomaticCheckin({
              sessionId,
              cues: somaticCues,
              intensity: Number(body.somaticIntensity) || 3,
              note: '',
            });
          } catch (_) {
            // Non-fatal
          }
        }

        // Auto-title fresh conversation cleanly
        let updatedTitle = session.title;
        if (existingMessages.length === 0 && (session.title === 'New Conversation' || session.title === 'Quiet Check-In')) {
          updatedTitle = deriveQuickTitle(content);
          vault.updateSession(sessionId, { title: updatedTitle });
        }

        const settings = vault.getSettings();
        const memoryNotes = vault.listMemoryNotes();
        const recentSessions = vault.listSessions().filter((s) => s.id !== sessionId);
        const recentSomatic = vault.listSomaticCheckins(5);

        const systemPrompt = buildSystemPrompt({
          preferredName: settings.preferredName,
          memoryNotes,
          recentSessionSummaries: recentSessions,
          recentSomaticCheckins: recentSomatic,
          currentSomaticCues: somaticCues,
          crisisDetected,
        });

        const historyWindow = [...existingMessages, userMessage].slice(-20).map((m) => ({
          role: m.role,
          content: m.content,
        }));

        const ollamaMessages = [{ role: 'system', content: systemPrompt }, ...historyWindow];

        // Open Server-Sent Events stream
        setSecurityHeaders(res, true);
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-store, no-cache',
          Connection: 'keep-alive',
        });

        const sendEvent = (eventName, payload) => {
          if (!res.writableEnded) {
            res.write(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
          }
        };

        sendEvent('meta', {
          userMessage,
          sessionTitle: updatedTitle,
          crisisDetected,
          crisisResources: crisisDetected ? CRISIS_RESOURCES : [],
        });

        const abortController = new AbortController();
        req.on('close', () => {
          if (!res.writableEnded) {
            abortController.abort();
          }
        });

        let fullReply = '';
        try {
          fullReply = await streamChat({
            model: settings.model,
            messages: ollamaMessages,
            signal: abortController.signal,
            onToken: (token) => {
              lastActivityAt = Date.now();
              sendEvent('token', { token });
            },
          });

          if (!fullReply && crisisDetected) {
            fullReply =
              "I'm really glad you told me how heavy things feel right now, and I care deeply about your safety. You don't have to carry this alone. Because I'm an AI companion and not a licensed clinician, I want to pause here and gently encourage you to connect with a real, caring person right now.\n\nYou can reach free, confidential 24/7 support at Tele-MANAS (14416 or 1800-891-4416), Vandrevala Foundation (+91 9999 666 555), or findahelpline.com. If there is a trusted friend, family member, or doctor you can text or call right now, please consider reaching out to them too.";
            sendEvent('token', { token: fullReply });
          }

          const assistantMessage = vault.addMessage(sessionId, 'assistant', fullReply, {
            crisisTriggered: crisisDetected,
          });
          sendEvent('done', { assistantMessage, sessionTitle: updatedTitle });
        } catch (err) {
          if (err.name === 'AbortError') {
            if (fullReply.trim()) {
              const partialMsg = vault.addMessage(sessionId, 'assistant', fullReply.trim(), {
                crisisTriggered: crisisDetected,
              });
              sendEvent('done', { assistantMessage: partialMsg, aborted: true });
            }
          } else {
            // If crisis was detected and Ollama wasn't running, still guarantee supportive crisis message!
            if (crisisDetected) {
              const fallbackCrisis =
                "I hear how much pain you're carrying right now, and your life matters. Please reach out to someone who can be right there with you—you don't have to navigate this alone.\n\nFree, confidential 24/7 support is available right now: Tele-MANAS at 14416 or 1800-891-4416, Vandrevala Foundation at +91 9999 666 555, or findahelpline.com. Reaching out to a trusted friend or family member can also help anchor you through tonight.";
              const assistantMessage = vault.addMessage(sessionId, 'assistant', fallbackCrisis, {
                crisisTriggered: true,
              });
              sendEvent('token', { token: fallbackCrisis });
              sendEvent('done', { assistantMessage, fallback: true });
            } else {
              sendEvent('error', {
                error: err.message || 'Could not reach local Ollama. Make sure Ollama is running locally.',
              });
            }
          }
        } finally {
          if (!res.writableEnded) {
            res.end();
          }
        }
        return;
      }

      // --- Session Continuity Distillation ---
      const distillMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/distill$/);
      if (distillMatch && method === 'POST') {
        const sessionId = decodeURIComponent(distillMatch[1]);
        const session = vault.getSession(sessionId);
        if (!session) return sendJson(res, 404, { error: 'Session not found' });

        const messages = vault.listMessages(sessionId);
        if (messages.length < 2) {
          return sendJson(res, 400, { error: 'Have at least one exchange before distilling continuity notes.' });
        }

        const settings = vault.getSettings();
        const existingMemory = vault.listMemoryNotes();
        const promptMessages = buildDistillationMessages(messages, existingMemory);

        try {
          const result = await generateJsonCompletion({
            model: settings.model,
            messages: promptMessages,
          });

          const updatedSession = vault.updateSession(sessionId, {
            title: typeof result.title === 'string' && result.title.trim() ? result.title.trim() : session.title,
            summary: typeof result.summary === 'string' ? result.summary.trim() : session.summary,
          });

          const createdNotes = [];
          if (Array.isArray(result.notes)) {
            for (const item of result.notes.slice(0, 3)) {
              if (item && typeof item.text === 'string' && item.text.trim()) {
                createdNotes.push(
                  vault.addMemoryNote({
                    category: item.category || 'context',
                    text: item.text.trim(),
                    sourceSessionId: sessionId,
                  })
                );
              }
            }
          }

          return sendJson(res, 200, {
            session: updatedSession,
            addedNotes: createdNotes,
          });
        } catch (err) {
          return sendJson(res, 502, {
            error: err.message || 'Could not distill notes with local Ollama right now.',
          });
        }
      }

      // --- Memory Notes ---
      if (method === 'GET' && pathname === '/api/memory') {
        return sendJson(res, 200, { notes: vault.listMemoryNotes() });
      }
      if (method === 'POST' && pathname === '/api/memory') {
        const body = await readJsonBody(req);
        try {
          const note = vault.addMemoryNote(body);
          return sendJson(res, 201, { note });
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }
      const memMatch = pathname.match(/^\/api\/memory\/([^/]+)$/);
      if (memMatch) {
        const memId = decodeURIComponent(memMatch[1]);
        if (method === 'PATCH') {
          const body = await readJsonBody(req);
          const updated = vault.updateMemoryNote(memId, body);
          if (!updated) return sendJson(res, 404, { error: 'Note not found' });
          return sendJson(res, 200, { note: updated });
        }
        if (method === 'DELETE') {
          const deleted = vault.deleteMemoryNote(memId);
          if (!deleted) return sendJson(res, 404, { error: 'Note not found' });
          return sendJson(res, 200, { ok: true });
        }
      }

      // --- Somatic Check-Ins ---
      if (method === 'GET' && pathname === '/api/somatic') {
        return sendJson(res, 200, { checkins: vault.listSomaticCheckins(40) });
      }
      if (method === 'POST' && pathname === '/api/somatic') {
        const body = await readJsonBody(req);
        try {
          const checkin = vault.addSomaticCheckin(body);
          return sendJson(res, 201, { checkin });
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }
      const somMatch = pathname.match(/^\/api\/somatic\/([^/]+)$/);
      if (somMatch && method === 'DELETE') {
        const somId = decodeURIComponent(somMatch[1]);
        const deleted = vault.deleteSomaticCheckin(somId);
        if (!deleted) return sendJson(res, 404, { error: 'Check-in not found' });
        return sendJson(res, 200, { ok: true });
      }

      sendJson(res, 404, { error: 'API endpoint not found' });
    } catch (err) {
      const status = err.statusCode || 500;
      sendJson(res, status, { error: err.message || 'Internal local server error' });
    }
  });

  function closeServer() {
    clearInterval(autoLockInterval);
    vault.close();
    return new Promise((resolve) => server.close(() => resolve()));
  }

  return { server, vault, closeServer };
}

if (require.main === module) {
  const allowLan = process.env.ALLOW_LAN === '1' || process.env.ALLOW_LAN === 'true';
  const bindHost = allowLan ? '0.0.0.0' : '127.0.0.1';
  const { server, closeServer } = createAppServer({ dbPath: DEFAULT_DB_PATH, allowLan });
  server.listen(DEFAULT_PORT, bindHost, () => {
    console.log(`\n  Stillwater — Private Local Therapist`);
    console.log(`  Open on this Mac : http://127.0.0.1:${DEFAULT_PORT}`);
    if (allowLan) {
      const lanIps = getLocalLanAddresses();
      for (const ip of lanIps) {
        console.log(`  Open on Phone    : http://${ip}:${DEFAULT_PORT}  (same Wi-Fi only)`);
      }
      console.log(`  Privacy mode     : Private Home Wi-Fi LAN + AES-256-GCM Encrypted Vault`);
    } else {
      console.log(`  Privacy mode     : 100% Local Loopback + AES-256-GCM Encrypted Vault`);
    }
    console.log(`  Local AI engine  : Ollama (http://127.0.0.1:11434)\n`);
  });

  const shutdown = async () => {
    await closeServer();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = { createAppServer };
