import { InferenceError, type ChatMessage, type GenerateOptions, type InferenceProvider, type Locality } from "./types.ts";

export interface ExecutionPolicy {
  /** Remote providers may be registered, but are refused unless the user explicitly opted in. */
  allowRemote: boolean;
}

/**
 * Holds the available providers and the one in use. Replacing the active provider unloads the previous one,
 * so two models never hold memory at once. Consumers use {@link asTextGenerator} and never learn which
 * provider or model is behind it.
 */
export class ProviderRegistry {
  #providers = new Map<string, InferenceProvider>();
  #active: InferenceProvider | null = null;
  #policy: ExecutionPolicy;

  constructor(policy: ExecutionPolicy = { allowRemote: false }) {
    this.#policy = { ...policy };
  }

  register(provider: InferenceProvider): void {
    if (this.#providers.has(provider.id)) throw new Error(`Provider "${provider.id}" is already registered.`);
    this.#providers.set(provider.id, provider);
  }

  list(): { id: string; displayName: string; locality: Locality; allowed: boolean; active: boolean }[] {
    return [...this.#providers.values()].map((p) => ({ id: p.id, displayName: p.displayName, locality: p.locality, allowed: this.allowed(p), active: p === this.#active }));
  }

  get(id: string): InferenceProvider | undefined {
    return this.#providers.get(id);
  }

  get active(): InferenceProvider | null {
    return this.#active;
  }

  get policy(): Readonly<ExecutionPolicy> {
    return this.#policy;
  }

  allowed(provider: InferenceProvider): boolean {
    return provider.locality === "on-device" || this.#policy.allowRemote;
  }

  async setPolicy(policy: ExecutionPolicy): Promise<void> {
    this.#policy = { ...policy };
    if (this.#active && !this.allowed(this.#active)) await this.deactivate();
  }

  async activate(id: string): Promise<InferenceProvider> {
    const next = this.#providers.get(id);
    if (!next) throw new InferenceError("UNKNOWN_MODEL", `No provider "${id}".`);
    if (!this.allowed(next)) throw new InferenceError("POLICY", `"${next.displayName}" runs remotely. Remote inference is off; enable it explicitly in settings first.`);
    if (this.#active && this.#active !== next) await this.#active.unload();
    this.#active = next;
    return next;
  }

  async deactivate(): Promise<void> {
    const a = this.#active;
    this.#active = null;
    await a?.unload();
  }
}

/** The engine's TextGenerator contract, implemented over whichever provider is active. */
export function asTextGenerator(registry: ProviderRegistry) {
  return {
    describe() {
      const p = registry.active;
      const s = p?.status();
      return { provider: p?.id ?? "none", model: s?.modelId ?? null, locality: p?.locality ?? ("on-device" as Locality), ready: s?.state === "ready" || s?.state === "generating" }; // busy is still loaded: requests queue
    },
    async generate(messages: ChatMessage[], options: GenerateOptions) {
      const p = registry.active;
      if (!p) throw new InferenceError("NOT_LOADED", "No inference provider is active.");
      if (!registry.allowed(p)) throw new InferenceError("POLICY", "The active provider is not allowed by the execution policy.");
      return p.generate(messages, options);
    },
  };
}
