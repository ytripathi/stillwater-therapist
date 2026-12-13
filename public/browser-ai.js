// In-Browser Private AI Engine powered by WebLLM + WebGPU
// Model weights are cached once locally inside the user's browser; 100% of chat inference runs on-device.

const WEBLLM_CDN_URLS = [
  'https://esm.run/@mlc-ai/web-llm',
  'https://cdn.jsdelivr.net/npm/@mlc-ai/web-llm@latest/+esm',
];

export const CURATED_WEBGPU_MODELS = [
  {
    name: 'Llama-3.2-3B-Instruct-q4f16_1-MLC',
    fallbackF32: 'Llama-3.2-3B-Instruct-q4f32_1-MLC',
    label: 'Llama 3.2 3B · Balanced & Warm (~1.8 GB, Recommended)',
    size: 1.8e9,
  },
  {
    name: 'Llama-3.2-1B-Instruct-q4f16_1-MLC',
    fallbackF32: 'Llama-3.2-1B-Instruct-q4f32_1-MLC',
    label: 'Llama 3.2 1B · Fast & Lightweight (~0.8 GB)',
    size: 0.8e9,
  },
  {
    name: 'Qwen2.5-3B-Instruct-q4f16_1-MLC',
    fallbackF32: 'Qwen2.5-3B-Instruct-q4f32_1-MLC',
    label: 'Qwen 2.5 3B · Thoughtful & Calm (~1.9 GB)',
    size: 1.9e9,
  },
  {
    name: 'Llama-3.1-8B-Instruct-q4f16_1-MLC',
    fallbackF32: 'Llama-3.1-8B-Instruct-q4f32_1-MLC',
    label: 'Llama 3.1 8B · Deepest Nuance (~4.5 GB, 16GB+ RAM)',
    size: 4.5e9,
  },
];

let webllmModule = null;

async function loadWebLLMModule() {
  if (webllmModule) return webllmModule;
  let lastError = null;
  for (const url of WEBLLM_CDN_URLS) {
    try {
      webllmModule = await import(url);
      return webllmModule;
    } catch (err) {
      lastError = err;
    }
  }
  throw new Error(
    `Could not load WebLLM module (${lastError?.message || 'network unavailable'}). Once downloaded, models run offline in your browser.`
  );
}

export async function checkWebGpuCapabilities() {
  if (typeof navigator === 'undefined' || !navigator.gpu) {
    return {
      supported: false,
      shaderF16: false,
      reason: 'This browser does not expose WebGPU yet. Use Chrome, Edge, or Safari (macOS 15+ / Apple Silicon) for private in-browser AI.',
    };
  }
  try {
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) {
      return {
        supported: false,
        shaderF16: false,
        reason: 'No compatible WebGPU graphics adapter was detected on this device.',
      };
    }
    const shaderF16 = adapter.features ? adapter.features.has('shader-f16') : false;
    return { supported: true, shaderF16, reason: '' };
  } catch (err) {
    return {
      supported: false,
      shaderF16: false,
      reason: err?.message || 'WebGPU initialization failed in this browser.',
    };
  }
}

export class BrowserWebGpuAI {
  constructor() {
    this.engine = null;
    this.loadedModelId = null;
    this.isLoading = false;
    this.capabilities = { supported: false, shaderF16: true, reason: '' };
    this.progressListeners = new Set();
  }

  onProgress(fn) {
    this.progressListeners.add(fn);
    return () => this.progressListeners.delete(fn);
  }

  _emitProgress(payload) {
    for (const fn of this.progressListeners) {
      try {
        fn(payload);
      } catch (_) {
        // Ignore listener error
      }
    }
  }

  async detectCapabilities() {
    this.capabilities = await checkWebGpuCapabilities();
    return this.capabilities;
  }

  getAvailableModels() {
    const useF32 = this.capabilities.supported && !this.capabilities.shaderF16;
    return CURATED_WEBGPU_MODELS.map((m) => ({
      name: useF32 ? m.fallbackF32 : m.name,
      label: m.label,
      size: m.size,
    }));
  }

  resolveModelId(requestedId, availablePrebuiltIds = null) {
    const models = this.getAvailableModels();
    let target = requestedId || models[0].name;

    // Map q4f16_1 -> q4f32_1 automatically if GPU lacks shader-f16
    if (this.capabilities.supported && !this.capabilities.shaderF16 && target.includes('q4f16_1')) {
      const match = CURATED_WEBGPU_MODELS.find((m) => m.name === target);
      if (match) target = match.fallbackF32;
    }

    if (availablePrebuiltIds && !availablePrebuiltIds.has(target)) {
      // Try matching by model prefix in prebuiltAppConfig
      const fallback = CURATED_WEBGPU_MODELS.find(
        (m) => availablePrebuiltIds.has(m.name) || availablePrebuiltIds.has(m.fallbackF32)
      );
      if (fallback) {
        target = availablePrebuiltIds.has(fallback.name) ? fallback.name : fallback.fallbackF32;
      }
    }
    return target;
  }

  async ensureLoaded(modelId) {
    if (!this.capabilities.supported) {
      await this.detectCapabilities();
      if (!this.capabilities.supported) {
        throw new Error(this.capabilities.reason);
      }
    }

    if (this.engine && this.loadedModelId === modelId) {
      return this.engine;
    }
    if (this.isLoading) {
      throw new Error('Private AI model is already loading in your browser—please wait a moment.');
    }

    this.isLoading = true;
    this._emitProgress({
      state: 'loading',
      progress: 0.02,
      text: 'Initializing private WebGPU engine…',
      modelId,
    });

    try {
      const webllm = await loadWebLLMModule();
      const prebuiltIds = new Set(
        (webllm.prebuiltAppConfig?.model_list || []).map((m) => m.model_id)
      );
      const resolvedId = this.resolveModelId(modelId, prebuiltIds.size > 0 ? prebuiltIds : null);

      if (this.engine && typeof this.engine.unload === 'function') {
        try {
          await this.engine.unload();
        } catch (_) {
          // Ignore unload issue
        }
        this.engine = null;
        this.loadedModelId = null;
      }

      const engine = await webllm.CreateMLCEngine(resolvedId, {
        initProgressCallback: (report) => {
          this._emitProgress({
            state: 'loading',
            progress: typeof report?.progress === 'number' ? report.progress : 0,
            text: report?.text || 'Preparing on-device model…',
            modelId: resolvedId,
          });
        },
      });

      this.engine = engine;
      this.loadedModelId = resolvedId;
      this._emitProgress({
        state: 'ready',
        progress: 1,
        text: `Ready on-device (${resolvedId.replace(/-q4.*$/, '')})`,
        modelId: resolvedId,
      });
      return this.engine;
    } catch (err) {
      this._emitProgress({
        state: 'error',
        progress: 0,
        text: err?.message || 'Failed to load WebGPU model.',
        modelId,
      });
      throw err;
    } finally {
      this.isLoading = false;
    }
  }

  async streamChat({ modelId, messages, signal, onToken }) {
    const engine = await this.ensureLoaded(modelId);
    const stream = await engine.chat.completions.create({
      messages,
      stream: true,
      temperature: 0.72,
      top_p: 0.9,
      max_tokens: 700,
    });

    let fullText = '';
    for await (const chunk of stream) {
      if (signal && signal.aborted) {
        if (typeof engine.interruptGenerate === 'function') {
          try {
            await engine.interruptGenerate();
          } catch (_) {
            // Ignore
          }
        }
        const abortErr = new Error('Generation paused');
        abortErr.name = 'AbortError';
        throw abortErr;
      }
      const token = chunk?.choices?.[0]?.delta?.content || '';
      if (token) {
        fullText += token;
        if (typeof onToken === 'function') onToken(token);
      }
    }
    return fullText.trim();
  }

  async generateJson({ modelId, messages }) {
    const engine = await this.ensureLoaded(modelId);
    const reply = await engine.chat.completions.create({
      messages,
      stream: false,
      temperature: 0.35,
      max_tokens: 420,
    });
    const raw = reply?.choices?.[0]?.message?.content || '{}';
    const match = raw.match(/\{[\s\S]*\}/);
    const jsonStr = match ? match[0] : raw;
    return JSON.parse(jsonStr);
  }
}
