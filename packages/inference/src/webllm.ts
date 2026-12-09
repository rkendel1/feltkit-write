import { WebLLMProvider, type EngineFactory } from "@feltdb/webllm";
import type { AppConfig } from "@mlc-ai/web-llm";
import { assessDevice } from "./device.ts";
import { abortError, InferenceError, type CacheInfo, type ChatMessage, type DeviceAssessment, type GenerateOptions, type GenerateResult, type InferenceProvider, type ModelDescriptor, type ProviderStatus } from "./types.ts";

/**
 * The models FeltKit Write offers. Download sizes were measured from each model's published
 * `ndarray-cache.json` (weights) plus its compiled WebGPU library, on 2026-12-09. VRAM figures are WebLLM's.
 */
/** Errors after which a WebGPU engine is unusable (observed with WebLLM on SwiftShader after ~9 minutes of work). */
const DEVICE_LOST = /device (?:was |is )?lost|external Instance reference no longer exists|already been disposed|GPUDevice.*destroyed/i;

export const WEBLLM_CATALOG: readonly ModelDescriptor[] = Object.freeze([
  { id: "SmolLM2-135M-Instruct-q0f32-MLC", label: "SmolLM2 135M", provider: "webllm", parameters: "135M", quantization: "q0f32", vramRequiredMB: 719, downloadMB: 269, requiresShaderF16: false, contextWindow: 4096, notes: "Smallest compute per token (unquantized f32). For short corrections on slow or software GPUs; not for rewriting.", profile: "lightweight" },
  { id: "SmolLM2-360M-Instruct-q4f16_1-MLC", label: "SmolLM2 360M (f16)", provider: "webllm", parameters: "360M", quantization: "q4f16_1", vramRequiredMB: 376, downloadMB: 200.5, requiresShaderF16: true, contextWindow: 4096, notes: "Smallest and fastest. Good for short fixes; weak at rewriting.", profile: "lightweight" },
  { id: "SmolLM2-360M-Instruct-q4f32_1-MLC", label: "SmolLM2 360M", provider: "webllm", parameters: "360M", quantization: "q4f32_1", vramRequiredMB: 580, downloadMB: 200.5, requiresShaderF16: false, contextWindow: 4096, notes: "Smallest model for GPUs without shader-f16. Weak at rewriting.", profile: "lightweight" },
  { id: "Qwen2.5-0.5B-Instruct-q4f16_1-MLC", label: "Qwen2.5 0.5B (f16)", provider: "webllm", parameters: "0.5B", quantization: "q4f16_1", vramRequiredMB: 945, downloadMB: 270.6, requiresShaderF16: true, contextWindow: 4096, notes: "Small; better instruction following than SmolLM2.", profile: "balanced" },
  { id: "Qwen2.5-0.5B-Instruct-q4f32_1-MLC", label: "Qwen2.5 0.5B", provider: "webllm", parameters: "0.5B", quantization: "q4f32_1", vramRequiredMB: 1060, downloadMB: 270.6, requiresShaderF16: false, contextWindow: 4096, notes: "Small; better instruction following than SmolLM2.", profile: "balanced" },
  { id: "Qwen2.5-1.5B-Instruct-q4f16_1-MLC", label: "Qwen2.5 1.5B (f16)", provider: "webllm", parameters: "1.5B", quantization: "q4f16_1", vramRequiredMB: 1630, downloadMB: 834.2, requiresShaderF16: true, contextWindow: 4096, notes: "Recommended for rewriting on capable GPUs.", profile: "quality" },
  { id: "Qwen2.5-1.5B-Instruct-q4f32_1-MLC", label: "Qwen2.5 1.5B", provider: "webllm", parameters: "1.5B", quantization: "q4f32_1", vramRequiredMB: 1889, downloadMB: 834.1, requiresShaderF16: false, contextWindow: 4096, notes: "Recommended for rewriting on capable GPUs without shader-f16.", profile: "quality" },
]);

/** Cache operations, injectable so the provider is testable outside a browser. */
export interface ModelCache {
  has(modelId: string, appConfig?: AppConfig): Promise<boolean>;
  remove(modelId: string, appConfig?: AppConfig): Promise<void>;
  /** Bytes held for the model, if the host can measure them. */
  bytes?(modelId: string): Promise<number | undefined>;
}

/** Cache Storage, as WebLLM uses it ("cache" backend). Measures bytes from stored responses. */
export const browserModelCache: ModelCache = {
  async has(modelId, appConfig) {
    const w = await import("@mlc-ai/web-llm");
    return w.hasModelInCache(modelId, appConfig);
  },
  async remove(modelId, appConfig) {
    const w = await import("@mlc-ai/web-llm");
    await w.deleteModelAllInfoInCache(modelId, appConfig);
  },
  async bytes(modelId) {
    if (typeof caches === "undefined") return undefined;
    let total = 0;
    for (const name of await caches.keys()) {
      if (!name.startsWith("webllm")) continue;
      const cache = await caches.open(name);
      for (const req of await cache.keys()) {
        if (!req.url.includes(`/${modelId}/`) && !req.url.includes(modelId.replace(/-MLC$/, ""))) continue;
        const res = await cache.match(req);
        const len = res?.headers.get("content-length");
        total += len ? Number(len) : ((await res?.blob())?.size ?? 0);
      }
    }
    return total;
  },
};

export interface WebLLMProviderOptions {
  /** Supplies the worker inference runs in (an extension bundles its own). Without one, inference runs on the calling thread. */
  createWorker?: () => Worker;
  /** WebLLM app config; the extension uses it to load vendored model libraries instead of remote ones. */
  appConfig?: AppConfig;
  catalog?: readonly ModelDescriptor[];
  cache?: ModelCache;
  /** Test hook passed to @feltdb/webllm; bypasses WebGPU. */
  engineFactory?: EngineFactory;
  /** Device assessment; injectable for tests. */
  assess?: () => Promise<DeviceAssessment>;
}

const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

/**
 * WebLLM, behind the provider contract. Built on FeltKit's `@feltdb/webllm` (worker hosting, interrupt,
 * shutdown); this class adds explicit lifecycle state, download vs. initialization progress, abortable
 * loads, serialized generation, and cache management.
 */
export class WebLLMInferenceProvider implements InferenceProvider {
  readonly id = "webllm";
  readonly displayName = "WebLLM (on this device)";
  readonly locality = "on-device" as const;

  #options: WebLLMProviderOptions;
  #status: ProviderStatus = { state: "idle", modelId: null };
  #listeners = new Set<(s: ProviderStatus) => void>();
  #llm: WebLLMProvider | null = null;
  #worker: Worker | null = null;
  #queue: Promise<unknown> = Promise.resolve();
  #draining: Promise<unknown> | null = null;
  #loadToken = 0;

  constructor(options: WebLLMProviderOptions = {}) {
    this.#options = options;
  }

  assess(): Promise<DeviceAssessment> {
    return (this.#options.assess ?? assessDevice)();
  }

  async listModels(): Promise<ModelDescriptor[]> {
    const catalog = this.#options.catalog ?? WEBLLM_CATALOG;
    const list = this.#options.appConfig?.model_list;
    return catalog.map((m) => {
      const entry = list?.find((e: { model_id: string }) => e.model_id === m.id);
      return entry?.vram_required_MB ? { ...m, vramRequiredMB: Math.round(entry.vram_required_MB) } : { ...m };
    });
  }

  status(): ProviderStatus {
    return { ...this.#status };
  }

  subscribe(listener: (s: ProviderStatus) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #set(next: ProviderStatus): void {
    this.#status = next;
    for (const l of this.#listeners) l({ ...next });
  }

  #cache(): ModelCache {
    return this.#options.cache ?? browserModelCache;
  }

  async cacheInfo(modelId: string): Promise<CacheInfo> {
    const cached = await this.#cache().has(modelId, this.#options.appConfig);
    const bytes = cached ? await this.#cache().bytes?.(modelId) : undefined;
    return { modelId, cached, ...(bytes !== undefined ? { bytes } : {}) };
  }

  async deleteCached(modelId: string): Promise<void> {
    if (this.#status.modelId === modelId) await this.unload();
    await this.#cache().remove(modelId, this.#options.appConfig);
  }

  async load(modelId: string, options: { signal?: AbortSignal } = {}): Promise<void> {
    const { signal } = options;
    signal?.throwIfAborted();
    if (this.#status.modelId === modelId && (this.#status.state === "ready" || this.#status.state === "generating")) return;
    const models = await this.listModels();
    if (!models.some((m) => m.id === modelId) && !this.#options.appConfig?.model_list.some((m: { model_id: string }) => m.model_id === modelId)) {
      throw new InferenceError("UNKNOWN_MODEL", `"${modelId}" is not in the model catalog.`);
    }
    if (!this.#options.engineFactory) {
      const device = await this.assess();
      if (!device.webgpu) {
        this.#set({ state: "unsupported", modelId: null, error: device.reasons.join(" ") });
        throw new InferenceError("UNSUPPORTED", device.reasons.join(" "));
      }
    }
    await this.unload();
    const token = ++this.#loadToken;
    const cached = await this.#cache().has(modelId, this.#options.appConfig).catch(() => false);
    this.#set({ state: cached ? "initializing" : "downloading", modelId, progress: 0, progressText: cached ? "Loading from the browser cache" : "Starting download" });

    const worker = this.#options.createWorker?.() ?? null;
    this.#worker = worker;
    const llm = new WebLLMProvider({
      model: modelId,
      ...(worker ? { worker } : { useWorker: false }),
      ...(this.#options.appConfig ? { appConfig: this.#options.appConfig } : {}),
      ...(this.#options.engineFactory ? { engineFactory: this.#options.engineFactory } : {}),
      onProgress: ({ progress, text }) => {
        if (token !== this.#loadToken) return;
        const initializing = cached || /cache|shader|finish|loading model|initializ/i.test(text) && !/fetch/i.test(text);
        this.#set({ state: initializing ? "initializing" : "downloading", modelId, progress, progressText: text });
      },
    });
    this.#llm = llm;
    const t0 = now();
    let onAbort: (() => void) | undefined;
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(abortError(signal?.reason));
      signal?.addEventListener("abort", onAbort, { once: true });
    });
    const init = llm.initialize();
    try {
      await Promise.race([init, aborted]);
    } catch (error) {
      // @feltdb/webllm's shutdown() is a no-op while initialize() is still running, so an abandoned load would
      // finish later and hold the model. Unload it whenever it does finish.
      init.then(() => llm.shutdown(), () => undefined);
      if (token === this.#loadToken) {
        await this.#teardown();
        const cancelled = signal?.aborted ?? false;
        this.#set(cancelled ? { state: "idle", modelId: null } : { state: "error", modelId, error: (error as Error).message });
      }
      if (signal?.aborted) throw abortError(signal.reason);
      throw new InferenceError("LOAD_FAILED", `Could not load ${modelId}: ${(error as Error).message}`, { cause: error });
    } finally {
      if (onAbort) signal?.removeEventListener("abort", onAbort);
    }
    if (token !== this.#loadToken) {
      await llm.shutdown().catch(() => undefined);
      throw abortError("Superseded by another load or unload.");
    }
    this.#set({ state: "ready", modelId, lastLoadMs: Math.round(now() - t0) });
  }

  generate(messages: ChatMessage[], options: GenerateOptions = {}): Promise<GenerateResult> {
    // A cancelled generation the engine could not stop yet (WebLLM interrupts between steps; on a slow GPU one step
    // can take minutes) still occupies the GPU. Refuse at once rather than queue invisibly behind it.
    if (this.#draining) return Promise.reject(new InferenceError("BUSY", "The model is still stopping a cancelled request. Try again shortly, or unload the model."));
    const run = async (): Promise<GenerateResult> => {
      const { signal } = options;
      signal?.throwIfAborted();
      const llm = this.#llm;
      const modelId = this.#status.modelId;
      if (!llm || !modelId || this.#status.state !== "ready") throw new InferenceError("NOT_LOADED", "No model is loaded.");
      this.#set({ ...this.#status, state: "generating" });
      const t0 = now();
      let first: number | null = null;
      let chunks = 0;
      // Streamed so every generation reports time to first token and decode rate.
      const consume = (async () => {
        let text = "";
        for await (const delta of llm.stream(messages, {
          ...(options.maxTokens !== undefined ? { maxTokens: options.maxTokens } : {}),
          ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
        })) {
          if (first === null) first = now();
          chunks++;
          text += delta;
          if (signal?.aborted) break;
        }
        return text;
      })();
      const settle = () => {
        if (this.#llm === llm && (this.#status.state as string) === "generating") this.#set({ ...this.#status, state: "ready" });
      };
      let onAbort: (() => void) | undefined;
      const aborted = new Promise<never>((_, reject) => {
        onAbort = () => {
          llm.interrupt();
          reject(abortError(signal?.reason));
        };
        if (signal?.aborted) onAbort();
        else signal?.addEventListener("abort", onAbort, { once: true });
      });
      try {
        const text = await Promise.race([consume, aborted]);
        const end = now();
        const durationMs = Math.round(end - t0);
        const decodeMs = first === null ? 0 : end - first;
        const stats = {
          firstTokenMs: first === null ? null : Math.round(first - t0),
          chunks,
          decodeChunksPerSecond: chunks > 1 && decodeMs > 0 ? Math.round(((chunks - 1) / decodeMs) * 1000 * 10) / 10 : null,
        };
        if (this.#llm === llm) this.#set({ ...this.#status, state: "ready", lastGenerateMs: durationMs });
        return { text, provider: this.id, model: modelId, durationMs, stats };
      } catch (error) {
        if (signal?.aborted) {
          // The caller is released now; the engine finishes its current step in the background.
          const drain = consume.catch(() => undefined).finally(() => {
            if (this.#draining === drain) this.#draining = null;
            settle();
          });
          this.#draining = drain;
          throw abortError(signal.reason);
        }
        const message = String((error as Error)?.message ?? error);
        if (DEVICE_LOST.test(message) && this.#llm === llm) {
          // The GPU device is gone (driver reset, watchdog, out of memory): the engine cannot recover. Free it and
          // say so, instead of reporting "ready" and failing every later request.
          await this.#teardown();
          this.#set({ state: "error", modelId, error: "The GPU stopped responding and the model was unloaded. Load it again; if this repeats, this device is too slow or short of memory for local AI." });
          throw new InferenceError("GENERATION_FAILED", `GPU device lost: ${message.slice(0, 160)}`, { cause: error });
        }
        settle();
        throw error instanceof InferenceError ? error : new InferenceError("GENERATION_FAILED", message, { cause: error });
      } finally {
        if (onAbort) signal?.removeEventListener("abort", onAbort);
        aborted.catch(() => undefined);
      }
    };
    // One generation at a time: the engine is not reentrant.
    const result = this.#queue.then(run, run);
    this.#queue = result.catch(() => undefined);
    return result;
  }

  cancel(): void {
    this.#llm?.interrupt();
  }

  async #teardown(): Promise<void> {
    const llm = this.#llm;
    const worker = this.#worker;
    this.#llm = null;
    this.#draining = null;
    this.#worker = null;
    try {
      await Promise.race([llm?.shutdown(), new Promise((r) => setTimeout(r, 2000))]);
    } catch {
      // a failed engine may not shut down cleanly; the worker is terminated below either way
    }
    worker?.terminate();
  }

  async unload(): Promise<void> {
    this.#loadToken++;
    if (!this.#llm && !this.#worker) {
      if (this.#status.state !== "unsupported") this.#set({ state: "idle", modelId: null });
      return;
    }
    await this.#teardown();
    this.#set({ state: "idle", modelId: null });
  }
}
