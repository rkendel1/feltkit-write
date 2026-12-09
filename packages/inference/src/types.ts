export type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

/** Where inference runs. Remote providers are never used unless policy explicitly allows them. */
export type Locality = "on-device" | "remote";

export type ProviderState = "unsupported" | "idle" | "downloading" | "initializing" | "ready" | "generating" | "error";

export interface ProviderStatus {
  state: ProviderState;
  modelId: string | null;
  /** 0..1 during download/initialization. */
  progress?: number;
  progressText?: string;
  error?: string;
  /** Milliseconds the last successful load took (download + initialization). */
  lastLoadMs?: number;
  /** Milliseconds the last generation took. */
  lastGenerateMs?: number;
}

export type DeviceTier = "none" | "software" | "low" | "standard" | "high";

export interface DeviceAssessment {
  webgpu: boolean;
  adapter?: {
    vendor: string;
    architecture: string;
    description: string;
    /** A CPU implementation (e.g. SwiftShader): works, but far too slow for interactive use. */
    isFallback: boolean;
    shaderF16: boolean;
    maxBufferSizeMB: number;
    maxStorageBufferBindingSizeMB: number;
  };
  /** navigator.deviceMemory, rounded and capped by the browser (at most 8 in Chromium). */
  deviceMemoryGB?: number;
  storage?: { quotaMB: number; usageMB: number };
  tier: DeviceTier;
  /** Plain-language reasons for the tier. */
  reasons: string[];
}

export interface ModelDescriptor {
  id: string;
  label: string;
  provider: string;
  parameters: string;
  quantization: string;
  /** From the provider's catalog. */
  vramRequiredMB?: number;
  /** Measured from the model's published manifest (weights) plus its compiled library. */
  downloadMB?: number;
  requiresShaderF16: boolean;
  contextWindow?: number;
  /** What it is good for, honestly. */
  notes: string;
  /** Which profile it serves (see selectModel): lightweight, balanced or quality. */
  profile: ModelProfile;
}

export type ModelProfile = "lightweight" | "balanced" | "quality";

export interface GenerateOptions {
  signal?: AbortSignal;
  maxTokens?: number;
  temperature?: number;
}

export interface GenerateResult {
  text: string;
  provider: string;
  model: string;
  durationMs: number;
  /** Measured on this generation. Chunks are the streamed text deltas (about one token each in WebLLM). */
  stats?: { firstTokenMs: number | null; chunks: number; decodeChunksPerSecond: number | null };
}

export interface CacheInfo {
  modelId: string;
  cached: boolean;
  /** Bytes the browser holds for this model, when measurable. */
  bytes?: number;
}

/**
 * A replaceable inference provider. The writing engine never sees this interface: it sees a TextGenerator
 * built from it (see `asTextGenerator`). WebLLM is the first implementation.
 */
export interface InferenceProvider {
  readonly id: string;
  readonly displayName: string;
  readonly locality: Locality;
  assess(): Promise<DeviceAssessment>;
  listModels(): Promise<ModelDescriptor[]>;
  status(): ProviderStatus;
  subscribe(listener: (status: ProviderStatus) => void): () => void;
  cacheInfo(modelId: string): Promise<CacheInfo>;
  deleteCached(modelId: string): Promise<void>;
  /** Explicit: downloads (if not cached) and initializes. Never called implicitly. */
  load(modelId: string, options?: { signal?: AbortSignal }): Promise<void>;
  generate(messages: ChatMessage[], options?: GenerateOptions): Promise<GenerateResult>;
  /** Interrupts the current generation, if any. */
  cancel(): void;
  /** Frees the model and its worker. */
  unload(): Promise<void>;
}

export class InferenceError extends Error {
  readonly code: "UNSUPPORTED" | "NOT_LOADED" | "LOAD_FAILED" | "GENERATION_FAILED" | "POLICY" | "UNKNOWN_MODEL" | "BUSY";
  constructor(code: InferenceError["code"], message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "InferenceError";
    this.code = code;
  }
}

export const abortError = (reason?: unknown): Error =>
  reason instanceof Error && reason.name === "AbortError" ? reason : new DOMException(typeof reason === "string" ? reason : "The operation was cancelled.", "AbortError");
