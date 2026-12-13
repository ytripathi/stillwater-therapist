// On-Device In-Browser Private AI Engine
// 1. Desktop & Mobile with WebGPU -> @mlc-ai/web-llm (auto-picks lightweight models on phones)
// 2. Any Mobile or Desktop WITHOUT WebGPU (e.g., older iOS Safari / Android) ->
//    @huggingface/transformers (WebAssembly / CPU) so 100% of phones still run AI privately on-device!

const WEBLLM_CDN_URLS = [
  'https://esm.run/@mlc-ai/web-llm',
  'https://cdn.jsdelivr.net/npm/@mlc-ai/web-llm@latest/+esm',
];

const TRANSFORMERS_CDN_URLS = [
  'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3',
  'https://esm.run/@huggingface/transformers@3',
];

export const CURATED_WEBGPU_MODELS = [
  {
    name: 'Llama-3.2-3B-Instruct-q4f16_1-MLC',
    fallbackF32: 'Llama-3.2-3B-Instruct-q4f32_1-MLC',
    label: 'Llama 3.2 3B · Balanced & Warm (~1.8 GB, Desktop Recommended)',
    size: 1.8e9,
    mobileSafe: false,
  },
  {
    name: 'Qwen2.5-0.5B-Instruct-q4f16_1-MLC',
    fallbackF32: 'Qwen2.5-0.5B-Instruct-q4f32_1-MLC',
    label: 'Qwen 2.5 0.5B · Mobile Friendly & Fast (~400 MB)',
    size: 0.4e9,
    mobileSafe: true,
  },
  {
    name: 'SmolLM2-360M-Instruct-q4f16_1-MLC',
    fallbackF32: 'SmolLM2-360M-Instruct-q4f32_1-MLC',
    label: 'SmolLM2 360M · Ultra-Light Mobile (~250 MB)',
    size: 0.25e9,
    mobileSafe: true,
  },
  {
    name: 'Llama-3.2-1B-Instruct-q4f16_1-MLC',
    fallbackF32: 'Llama-3.2-1B-Instruct-q4f32_1-MLC',
    label: 'Llama 3.2 1B · Light & Articulated (~800 MB)',
    size: 0.8e9,
    mobileSafe: true,
  },
  {
    name: 'Qwen2.5-3B-Instruct-q4f16_1-MLC',
    fallbackF32: 'Qwen2.5-3B-Instruct-q4f32_1-MLC',
    label: 'Qwen 2.5 3B · Thoughtful & Calm (~1.9 GB, Desktop)',
    size: 1.9e9,
    mobileSafe: false,
  },
  {
    name: 'Llama-3.1-8B-Instruct-q4f16_1-MLC',
    fallbackF32: 'Llama-3.1-8B-Instruct-q4f32_1-MLC',
    label: 'Llama 3.1 8B · Deepest Nuance (~4.5 GB, 16GB+ Desktop)',
    size: 4.5e9,
    mobileSafe: false,
  },
];

export const CURATED_WASM_MODELS = [
  {
    name: 'wasm::onnx-community/Qwen2.5-0.5B-Instruct',
    hfId: 'onnx-community/Qwen2.5-0.5B-Instruct',
    label: 'Qwen 2.5 0.5B · Universal Mobile/Browser WASM (~380 MB, Recommended)',
    size: 0.38e9,
    mobileSafe: true,
  },
  {
    name: 'wasm::HuggingFaceTB/SmolLM2-360M-Instruct',
    hfId: 'HuggingFaceTB/SmolLM2-360M-Instruct',
    label: 'SmolLM2 360M · Ultra-Light Mobile WASM (~250 MB)',
    size: 0.25e9,
    mobileSafe: true,
  },
];

export function isMobileDevice() {
  if (typeof navigator === 'undefined') return false;
  return /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent || '')
    || (typeof window !== 'undefined' && window.innerWidth <= 820 && navigator.maxTouchPoints > 1);
}

let webllmModule = null;
let transformersModule = null;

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
    `Could not load WebLLM module (${lastError?.message || 'network unavailable'}).`
  );
}

async function loadTransformersModule() {
  if (transformersModule) return transformersModule;
  let lastError = null;
  for (const url of TRANSFORMERS_CDN_URLS) {
    try {
      transformersModule = await import(url);
      return transformersModule;
    } catch (err) {
      lastError = err;
    }
  }
  throw new Error(
    `Could not load WebAssembly AI engine (${lastError?.message || 'network unavailable'}).`
  );
}

export async function checkWebGpuCapabilities() {
  const mobile = isMobileDevice();
  const hasWasm = typeof WebAssembly === 'object';

  if (typeof navigator === 'undefined' || !navigator.gpu) {
    return {
      supported: hasWasm,
      webgpu: false,
      wasm: hasWasm,
      mobile,
      shaderF16: false,
      runtime: hasWasm ? 'wasm' : 'none',
      reason: hasWasm
        ? ''
        : 'This browser does not support WebGPU or WebAssembly.',
    };
  }
  try {
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) {
      return {
        supported: hasWasm,
        webgpu: false,
        wasm: hasWasm,
        mobile,
        shaderF16: false,
        runtime: hasWasm ? 'wasm' : 'none',
        reason: hasWasm ? '' : 'No WebGPU adapter or WebAssembly support detected.',
      };
    }
    const shaderF16 = adapter.features ? adapter.features.has('shader-f16') : false;
    return {
      supported: true,
      webgpu: true,
      wasm: hasWasm,
      mobile,
      shaderF16,
      runtime: 'webgpu',
      reason: '',
    };
  } catch (_) {
    return {
      supported: hasWasm,
      webgpu: false,
      wasm: hasWasm,
      mobile,
      shaderF16: false,
      runtime: hasWasm ? 'wasm' : 'none',
      reason: hasWasm ? '' : 'On-device AI runtime unavailable in this browser.',
    };
  }
}

export class BrowserWebGpuAI {
  constructor() {
    this.engine = null;
    this.wasmGenerator = null;
    this.activeRuntime = 'webgpu'; // 'webgpu' | 'wasm'
    this.loadedModelId = null;
    this.isLoading = false;
    this.capabilities = {
      supported: true,
      webgpu: false,
      wasm: true,
      mobile: false,
      shaderF16: true,
      runtime: 'wasm',
      reason: '',
    };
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

  getDefaultModelId() {
    const models = this.getAvailableModels();
    return models[0]?.name || CURATED_WASM_MODELS[0].name;
  }

  getAvailableModels() {
    if (!this.capabilities.webgpu) {
      return CURATED_WASM_MODELS.map((m) => ({
        name: m.name,
        label: m.label,
        size: m.size,
      }));
    }

    const useF32 = !this.capabilities.shaderF16;
    const webgpuModels = CURATED_WEBGPU_MODELS.map((m) => ({
      name: useF32 ? m.fallbackF32 : m.name,
      label: m.label,
      size: m.size,
      mobileSafe: m.mobileSafe,
    }));

    // On mobile browsers with WebGPU, list mobile-safe compact models first so phones don't OOM!
    if (this.capabilities.mobile) {
      webgpuModels.sort((a, b) => Number(b.mobileSafe) - Number(a.mobileSafe));
    }

    // Also include universal WASM fallback models at the bottom as an explicit option
    const wasmModels = CURATED_WASM_MODELS.map((m) => ({
      name: m.name,
      label: m.label,
      size: m.size,
    }));

    return [...webgpuModels, ...wasmModels];
  }

  _isWasmModel(modelId) {
    return typeof modelId === 'string' && modelId.startsWith('wasm::');
  }

  resolveModelId(requestedId, availablePrebuiltIds = null) {
    // If browser lacks WebGPU, force a WASM model
    if (!this.capabilities.webgpu) {
      if (this._isWasmModel(requestedId)) return requestedId;
      return CURATED_WASM_MODELS[0].name;
    }

    if (this._isWasmModel(requestedId)) {
      return requestedId;
    }

    const models = this.getAvailableModels();
    let target = requestedId || models[0].name;

    if (!this.capabilities.shaderF16 && target.includes('q4f16_1')) {
      const match = CURATED_WEBGPU_MODELS.find((m) => m.name === target);
      if (match) target = match.fallbackF32;
    }

    if (availablePrebuiltIds && !availablePrebuiltIds.has(target)) {
      const fallback = CURATED_WEBGPU_MODELS.find(
        (m) => availablePrebuiltIds.has(m.name) || availablePrebuiltIds.has(m.fallbackF32)
      );
      if (fallback) {
        target = availablePrebuiltIds.has(fallback.name) ? fallback.name : fallback.fallbackF32;
      }
    }
    return target;
  }

  async _loadWasmEngine(modelId) {
    const entry = CURATED_WASM_MODELS.find((m) => m.name === modelId) || CURATED_WASM_MODELS[0];
    this._emitProgress({
      state: 'loading',
      progress: 0.04,
      text: 'Initializing private WebAssembly AI (works on mobile & desktop)…',
      modelId: entry.name,
    });

    const tf = await loadTransformersModule();
    if (tf.env) {
      tf.env.allowLocalModels = false;
      tf.env.useBrowserCache = true;
    }

    const fileProgress = new Map();
    const generator = await tf.pipeline('text-generation', entry.hfId, {
      device: 'wasm',
      dtype: 'q4',
      progress_callback: (info) => {
        if (!info) return;
        if (info.status === 'progress' && info.file && typeof info.progress === 'number') {
          fileProgress.set(info.file, info.progress / 100);
          let sum = 0;
          for (const v of fileProgress.values()) sum += v;
          const avg = Math.min(0.96, Math.max(0.05, sum / Math.max(1, fileProgress.size)));
          this._emitProgress({
            state: 'loading',
            progress: avg,
            text: `Caching on-device model (${Math.round(avg * 100)}%)…`,
            modelId: entry.name,
          });
        } else if (info.status === 'initiate' && info.file) {
          this._emitProgress({
            state: 'loading',
            progress: 0.08,
            text: `Preparing ${info.file}…`,
            modelId: entry.name,
          });
        }
      },
    });

    this.wasmGenerator = generator;
    this.engine = null;
    this.activeRuntime = 'wasm';
    this.loadedModelId = entry.name;
    this._emitProgress({
      state: 'ready',
      progress: 1,
      text: `Ready on-device (WASM · ${entry.hfId.split('/').pop()})`,
      modelId: entry.name,
    });
    return generator;
  }

  async ensureLoaded(modelId) {
    if (!this.capabilities.supported) {
      await this.detectCapabilities();
      if (!this.capabilities.supported) {
        throw new Error(this.capabilities.reason);
      }
    }

    const targetModel = this.resolveModelId(modelId);
    if (this.loadedModelId === targetModel && (this.engine || this.wasmGenerator)) {
      return this.activeRuntime === 'wasm' ? this.wasmGenerator : this.engine;
    }
    if (this.isLoading) {
      throw new Error('Private AI model is already loading on your device—please wait a moment.');
    }

    this.isLoading = true;
    try {
      // Universal WASM path (used automatically on iOS/Android browsers without WebGPU)
      if (!this.capabilities.webgpu || this._isWasmModel(targetModel)) {
        return await this._loadWasmEngine(targetModel);
      }

      // WebGPU path (with automatic graceful fallback to WASM if WebGPU OOMs or fails on mobile!)
      this._emitProgress({
        state: 'loading',
        progress: 0.02,
        text: 'Initializing private WebGPU engine…',
        modelId: targetModel,
      });

      try {
        const webllm = await loadWebLLMModule();
        const prebuiltIds = new Set(
          (webllm.prebuiltAppConfig?.model_list || []).map((m) => m.model_id)
        );
        const resolvedId = this.resolveModelId(targetModel, prebuiltIds.size > 0 ? prebuiltIds : null);

        if (this.engine && typeof this.engine.unload === 'function') {
          try {
            await this.engine.unload();
          } catch (_) {
            // Ignore unload issue
          }
          this.engine = null;
          this.loadedModelId = null;
        }
        this.wasmGenerator = null;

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
        this.activeRuntime = 'webgpu';
        this.loadedModelId = resolvedId;
        this._emitProgress({
          state: 'ready',
          progress: 1,
          text: `Ready on-device (${resolvedId.replace(/-q4.*$/, '')})`,
          modelId: resolvedId,
        });
        return this.engine;
      } catch (webgpuErr) {
        // Graceful fallback to WASM if WebGPU fails on a mobile browser
        if (this.capabilities.wasm) {
          this.capabilities.webgpu = false;
          this.capabilities.runtime = 'wasm';
          return await this._loadWasmEngine(CURATED_WASM_MODELS[0].name);
        }
        throw webgpuErr;
      }
    } catch (err) {
      this._emitProgress({
        state: 'error',
        progress: 0,
        text: err?.message || 'Failed to load on-device AI model.',
        modelId: targetModel,
      });
      throw err;
    } finally {
      this.isLoading = false;
    }
  }

  async streamChat({ modelId, messages, signal, onToken }) {
    await this.ensureLoaded(modelId);

    if (this.activeRuntime === 'wasm' && this.wasmGenerator) {
      const tf = await loadTransformersModule();
      let fullText = '';

      const streamer = tf.TextStreamer
        ? new tf.TextStreamer(this.wasmGenerator.tokenizer, {
            skip_prompt: true,
            skip_special_tokens: true,
            callback_function: (tokenText) => {
              if (signal && signal.aborted) return;
              if (tokenText) {
                fullText += tokenText;
                if (typeof onToken === 'function') onToken(tokenText);
              }
            },
          })
        : undefined;

      // Keep prompt compact on WASM/mobile for smooth latency
      const compactMessages = [
        messages[0],
        ...messages.slice(1).slice(-8),
      ];

      const output = await this.wasmGenerator(compactMessages, {
        max_new_tokens: 260,
        temperature: 0.72,
        top_p: 0.9,
        do_sample: true,
        ...(streamer ? { streamer } : {}),
      });

      if (!fullText) {
        const generated = output?.[0]?.generated_text;
        if (Array.isArray(generated)) {
          const last = generated[generated.length - 1];
          fullText = typeof last?.content === 'string' ? last.content : '';
        } else if (typeof generated === 'string') {
          fullText = generated;
        }
        if (fullText && typeof onToken === 'function') onToken(fullText);
      }

      return fullText.trim();
    }

    // WebGPU streaming path
    const stream = await this.engine.chat.completions.create({
      messages,
      stream: true,
      temperature: 0.72,
      top_p: 0.9,
      max_tokens: this.capabilities.mobile ? 360 : 700,
    });

    let fullText = '';
    for await (const chunk of stream) {
      if (signal && signal.aborted) {
        if (typeof this.engine.interruptGenerate === 'function') {
          try {
            await this.engine.interruptGenerate();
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
    await this.ensureLoaded(modelId);

    if (this.activeRuntime === 'wasm' && this.wasmGenerator) {
      const output = await this.wasmGenerator(messages, {
        max_new_tokens: 240,
        temperature: 0.3,
        do_sample: false,
      });
      const generated = output?.[0]?.generated_text;
      let raw = '{}';
      if (Array.isArray(generated)) {
        raw = generated[generated.length - 1]?.content || '{}';
      } else if (typeof generated === 'string') {
        raw = generated;
      }
      const match = raw.match(/\{[\s\S]*\}/);
      return JSON.parse(match ? match[0] : raw);
    }

    const reply = await this.engine.chat.completions.create({
      messages,
      stream: false,
      temperature: 0.35,
      max_tokens: 420,
    });
    const raw = reply?.choices?.[0]?.message?.content || '{}';
    const match = raw.match(/\{[\s\S]*\}/);
    return JSON.parse(match ? match[0] : raw);
  }
}
