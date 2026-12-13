'use strict';

// Strictly bound to local loopback — data can never leave this machine.
const OLLAMA_BASE_URL = 'http://127.0.0.1:11434';

/**
 * Check if local Ollama is reachable and return installed local models.
 */
async function getOllamaStatus() {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3500);
  try {
    const res = await fetch(`${OLLAMA_BASE_URL}/api/tags`, {
      method: 'GET',
      signal: controller.signal,
    });
    if (!res.ok) {
      return { running: false, models: [], error: `Ollama returned HTTP ${res.status}` };
    }
    const data = await res.json();
    const models = Array.isArray(data.models)
      ? data.models.map((m) => ({
          name: m.name,
          size: m.size || 0,
          modifiedAt: m.modified_at || '',
          parameterSize: m.details?.parameter_size || '',
          family: m.details?.family || '',
        }))
      : [];
    return { running: true, models };
  } catch (err) {
    return {
      running: false,
      models: [],
      error: err.name === 'AbortError'
        ? 'Local Ollama did not respond in time.'
        : 'Local Ollama is not running. Start Ollama to chat offline.',
    };
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Stream a chat completion from local Ollama using NDJSON streaming.
 */
async function streamChat({ model, messages, signal, onToken }) {
  const res = await fetch(`${OLLAMA_BASE_URL}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify({
      model,
      messages,
      stream: true,
      options: {
        temperature: 0.72,
        top_p: 0.9,
        num_ctx: 8192,
      },
    }),
  });

  if (!res.ok) {
    let detail = `Ollama returned HTTP ${res.status}`;
    try {
      const errBody = await res.json();
      if (errBody && errBody.error) detail = errBody.error;
    } catch (_) {
      // Ignore parse error
    }
    throw new Error(detail);
  }

  if (!res.body) {
    throw new Error('Ollama returned an empty response stream');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let fullText = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let newlineIdx;
    while ((newlineIdx = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, newlineIdx).trim();
      buffer = buffer.slice(newlineIdx + 1);
      if (!line) continue;

      let chunk;
      try {
        chunk = JSON.parse(line);
      } catch (_) {
        continue;
      }

      if (chunk.error) {
        throw new Error(chunk.error);
      }

      const token = chunk.message?.content || '';
      if (token) {
        fullText += token;
        if (typeof onToken === 'function') {
          onToken(token);
        }
      }
    }
  }

  if (buffer.trim()) {
    try {
      const chunk = JSON.parse(buffer.trim());
      const token = chunk.message?.content || '';
      if (token) {
        fullText += token;
        if (typeof onToken === 'function') {
          onToken(token);
        }
      }
    } catch (_) {
      // Ignore trailing partial line
    }
  }

  return fullText.trim();
}

/**
 * Non-streaming JSON generation for session distillation & title generation.
 */
async function generateJsonCompletion({ model, messages }) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 45000);
  try {
    const res = await fetch(`${OLLAMA_BASE_URL}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        model,
        messages,
        stream: false,
        format: 'json',
        options: {
          temperature: 0.35,
          num_ctx: 8192,
        },
      }),
    });
    if (!res.ok) {
      throw new Error(`Ollama returned HTTP ${res.status}`);
    }
    const data = await res.json();
    const raw = data.message?.content || '{}';
    const cleaned = raw.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();
    return JSON.parse(cleaned);
  } finally {
    clearTimeout(timeout);
  }
}

module.exports = {
  OLLAMA_BASE_URL,
  getOllamaStatus,
  streamChat,
  generateJsonCompletion,
};
