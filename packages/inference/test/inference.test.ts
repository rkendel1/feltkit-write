import { test } from "node:test";
import assert from "node:assert/strict";
import type { MLCEngineInterface } from "@mlc-ai/web-llm";
import { asTextGenerator, assessDevice, compatibility, InferenceError, ProviderRegistry, selectModel, type DeviceAssessment, type InferenceProvider, type ProviderStatus } from "../src/index.ts";
import { WEBLLM_CATALOG, WebLLMInferenceProvider, type ModelCache } from "../src/webllm.ts";

// A fake MLC engine: the only seam is @feltdb/webllm's documented `engineFactory` test hook.
function fakeEngine(opts: { reply?: string; delayMs?: number; loadMs?: number; failLoad?: boolean; stuckFirstMs?: number; loseDevice?: boolean } = {}) {
  const log: string[] = [];
  let interrupted = false;
  const factory = async ({ model, onProgress }: { model: string; onProgress: (p: { progress: number; text: string }) => void }) => {
    log.push(`create:${model}`);
    onProgress({ progress: 0.5, text: "Fetching param cache[1/2]: 100MB fetched" });
    await new Promise((r) => setTimeout(r, opts.loadMs ?? 5));
    if (opts.failLoad) throw new Error("GPU device lost");
    onProgress({ progress: 1, text: "Finish loading on WebGPU" });
    const engine = {
      chat: {
        completions: {
          create: async (req: { messages: { content: string }[]; max_tokens?: number; stream?: boolean }) => {
            log.push(`generate:max=${req.max_tokens}`);
            interrupted = false;
            const reply = opts.reply ?? "ok";
            const words = reply.split(/(?= )/);
            const perToken = (opts.delayMs ?? 0) / Math.max(1, words.length);
            // Streams one word per chunk, like the real engine streams tokens; an interrupt ends the stream.
            async function* chunks() {
              // A first step that ignores interrupts (on a software GPU, prefill can take minutes).
              if (opts.stuckFirstMs) await new Promise((r) => setTimeout(r, opts.stuckFirstMs));
              if (opts.loseDevice) throw new Error("Failed to execute 'mapAsync' on 'GPUBuffer': A valid external Instance reference no longer exists.");
              for (const w of words) {
                const end = Date.now() + perToken;
                while (Date.now() < end && !interrupted) await new Promise((r) => setTimeout(r, 5));
                if (interrupted) return;
                yield { choices: [{ delta: { content: w } }] };
              }
            }
            if (req.stream) return chunks();
            let out = "";
            for await (const c of chunks()) out += c.choices[0]!.delta.content;
            return { choices: [{ message: { content: interrupted ? "partial" : out } }] };
          },
        },
      },
      interruptGenerate: () => { interrupted = true; log.push("interrupt"); },
      unload: async () => { log.push("unload"); },
    };
    return engine as unknown as MLCEngineInterface;
  };
  return { factory, log };
}

const memCache = (cached = new Set<string>()): ModelCache & { cached: Set<string> } => ({
  cached,
  has: async (id) => cached.has(id),
  remove: async (id) => { cached.delete(id); },
  bytes: async (id) => (cached.has(id) ? 123 : undefined),
});

const gpu = (overrides: Partial<{ f16: boolean; arch: string; fallback: boolean; maxBuf: number; maxStorage: number }> = {}) => ({
  gpu: {
    requestAdapter: async () => ({
      features: { has: (f: string) => f === "shader-f16" && (overrides.f16 ?? true) },
      limits: { maxBufferSize: (overrides.maxBuf ?? 4096) * 1048576, maxStorageBufferBindingSize: (overrides.maxStorage ?? 2048) * 1048576 },
      info: { vendor: "acme", architecture: overrides.arch ?? "rdna", description: "", isFallbackAdapter: overrides.fallback ?? false },
    }),
  },
  deviceMemory: 8,
  storage: { estimate: async () => ({ quota: 10_000 * 1048576, usage: 0 }) },
});

// ---- 4. unsupported WebGPU / device assessment ----------------------------------------------------------------

test("device assessment: no WebGPU, no adapter, software adapter, capable GPU", async () => {
  const none = await assessDevice({});
  assert.equal(none.webgpu, false);
  assert.equal(none.tier, "none");
  assert.match(none.reasons[0]!, /does not expose WebGPU/);
  const noAdapter = await assessDevice({ gpu: { requestAdapter: async () => null } });
  assert.equal(noAdapter.webgpu, false);
  const sw = await assessDevice(gpu({ arch: "swiftshader", f16: false }));
  assert.equal(sw.tier, "software");
  assert.ok(sw.reasons.some((r) => /software/.test(r)));
  const hi = await assessDevice(gpu());
  assert.equal(hi.tier, "high");
  assert.equal(hi.adapter!.shaderF16, true);
});

test("model selection is deterministic, by profile, respects shader-f16, storage and tier", async () => {
  const hi = await assessDevice(gpu());
  assert.equal(selectModel(WEBLLM_CATALOG, hi)!.id, "Qwen2.5-0.5B-Instruct-q4f16_1-MLC", "balanced by default");
  assert.equal(selectModel(WEBLLM_CATALOG, hi, "quality")!.id, "Qwen2.5-1.5B-Instruct-q4f16_1-MLC");
  // Lightweight is the fewest weight bytes per token, not the fewest parameters: 360M q4 (200 MB) beats 135M f32 (269 MB).
  assert.equal(selectModel(WEBLLM_CATALOG, hi, "lightweight")!.id, "SmolLM2-360M-Instruct-q4f16_1-MLC");
  const noF16 = await assessDevice(gpu({ f16: false }));
  assert.ok(!selectModel(WEBLLM_CATALOG, noF16)!.requiresShaderF16);
  assert.equal(selectModel(WEBLLM_CATALOG, noF16, "lightweight")!.id, "SmolLM2-360M-Instruct-q4f32_1-MLC");
  const standard = await assessDevice({ ...gpu(), deviceMemory: 6 });
  assert.equal(selectModel(WEBLLM_CATALOG, standard, "quality")!.profile, "balanced", "quality needs a high-tier device");
  // Measured: no model produces output on a software adapter, so none is recommended.
  const sw = await assessDevice(gpu({ arch: "swiftshader", f16: false }));
  assert.equal(selectModel(WEBLLM_CATALOG, sw), null);
  assert.equal(selectModel(WEBLLM_CATALOG, await assessDevice({})), null);
  const tiny: DeviceAssessment = { ...hi, storage: { quotaMB: 100, usageMB: 0 } };
  assert.equal(selectModel(WEBLLM_CATALOG, tiny), null);
  const f16Only = WEBLLM_CATALOG.find((m) => m.id === "SmolLM2-360M-Instruct-q4f16_1-MLC")!;
  assert.deepEqual(compatibility(f16Only, noF16).reasons, ["Needs shader-f16, which this GPU lacks."]);
  assert.ok(WEBLLM_CATALOG.every((m) => ["lightweight", "balanced", "quality"].includes(m.profile)));
});

test("load refuses without WebGPU and reports unsupported, with no engine created", async () => {
  const p = new WebLLMInferenceProvider({ cache: memCache(), assess: () => assessDevice({}) });
  await assert.rejects(p.load(WEBLLM_CATALOG[0]!.id), (e: InferenceError) => e.code === "UNSUPPORTED");
  assert.equal(p.status().state, "unsupported");
  await assert.rejects(p.generate([{ role: "user", content: "hi" }]), (e: InferenceError) => e.code === "NOT_LOADED");
});

// ---- 3/5. WebLLM provider behavior, model loading and failure -------------------------------------------------

test("load: download vs cache states, progress, readiness, then generation with provenance", async () => {
  const { factory, log } = fakeEngine({ reply: "Hello." });
  const cache = memCache();
  const p = new WebLLMInferenceProvider({ engineFactory: factory, cache });
  const states: ProviderStatus[] = [];
  p.subscribe((s) => states.push(s));
  await p.load("SmolLM2-360M-Instruct-q4f32_1-MLC");
  assert.equal(states.find((s) => s.state !== "idle")!.state, "downloading");
  assert.ok(states.some((s) => s.progress === 0.5 && /Fetching/.test(s.progressText!)));
  assert.equal(p.status().state, "ready");
  assert.equal(typeof p.status().lastLoadMs, "number");
  const r = await p.generate([{ role: "user", content: "hi" }], { maxTokens: 16 });
  assert.deepEqual([r.text, r.provider, r.model], ["Hello.", "webllm", "SmolLM2-360M-Instruct-q4f32_1-MLC"]);
  assert.ok(log.includes("generate:max=16"));
  // Cached models start in "initializing", not "downloading".
  cache.cached.add("Qwen2.5-0.5B-Instruct-q4f32_1-MLC");
  states.length = 0;
  await p.load("Qwen2.5-0.5B-Instruct-q4f32_1-MLC");
  assert.equal(states.find((s) => s.modelId === "Qwen2.5-0.5B-Instruct-q4f32_1-MLC")!.state, "initializing");
  // Switching models unloaded the previous engine.
  assert.ok(log.includes("unload"));
});

test("load failure is reported, cleaned up, and recoverable", async () => {
  const bad = fakeEngine({ failLoad: true });
  const p = new WebLLMInferenceProvider({ engineFactory: bad.factory, cache: memCache() });
  await assert.rejects(p.load(WEBLLM_CATALOG[1]!.id), (e: InferenceError) => e.code === "LOAD_FAILED" && /GPU device lost/.test(e.message));
  assert.equal(p.status().state, "error");
  await assert.rejects(p.load("not-a-model"), (e: InferenceError) => e.code === "UNKNOWN_MODEL");
});

// ---- 6. cancellation ------------------------------------------------------------------------------------------

test("cancellation: an aborted load returns to idle and unloads the late engine; an aborted generation interrupts", async () => {
  const slowLoad = fakeEngine({ loadMs: 200 });
  const p = new WebLLMInferenceProvider({ engineFactory: slowLoad.factory, cache: memCache() });
  const ac = new AbortController();
  const loading = p.load(WEBLLM_CATALOG[1]!.id, { signal: ac.signal });
  setTimeout(() => ac.abort(), 20);
  await assert.rejects(loading, { name: "AbortError" });
  assert.equal(p.status().state, "idle");
  await new Promise((r) => setTimeout(r, 250));
  assert.ok(slowLoad.log.includes("unload"), "the engine that finished after cancel was unloaded");

  const slowGen = fakeEngine({ delayMs: 2000 });
  const q = new WebLLMInferenceProvider({ engineFactory: slowGen.factory, cache: memCache() });
  await q.load(WEBLLM_CATALOG[1]!.id);
  const ac2 = new AbortController();
  const t0 = Date.now();
  const gen = q.generate([{ role: "user", content: "x" }], { signal: ac2.signal });
  setTimeout(() => ac2.abort(), 30);
  await assert.rejects(gen, { name: "AbortError" });
  assert.ok(Date.now() - t0 < 1000, "interrupted promptly");
  assert.ok(slowGen.log.includes("interrupt"));
  // The engine stops at its next step; until then status says "generating". Then the model is still loaded.
  for (let i = 0; i < 40 && q.status().state !== "ready"; i++) await new Promise((r) => setTimeout(r, 5));
  assert.equal(q.status().state, "ready", "the model stays loaded after a cancelled generation");
});

test("generations are serialized; unload frees resources", async () => {
  const { factory, log } = fakeEngine({ delayMs: 30 });
  const p = new WebLLMInferenceProvider({ engineFactory: factory, cache: memCache() });
  await p.load(WEBLLM_CATALOG[1]!.id);
  const [a, b] = await Promise.all([p.generate([{ role: "user", content: "1" }]), p.generate([{ role: "user", content: "2" }])]);
  assert.equal(a.text, "ok");
  assert.ok(b.durationMs >= 25);
  await p.unload();
  assert.equal(p.status().state, "idle");
  assert.ok(log.includes("unload"));
});

// ---- 8. cache behavior ----------------------------------------------------------------------------------------

test("cache: info, deletion unloads a loaded model first", async () => {
  const cache = memCache(new Set([WEBLLM_CATALOG[1]!.id]));
  const { factory } = fakeEngine();
  const p = new WebLLMInferenceProvider({ engineFactory: factory, cache });
  assert.deepEqual(await p.cacheInfo(WEBLLM_CATALOG[1]!.id), { modelId: WEBLLM_CATALOG[1]!.id, cached: true, bytes: 123 });
  await p.load(WEBLLM_CATALOG[1]!.id);
  await p.deleteCached(WEBLLM_CATALOG[1]!.id);
  assert.equal(p.status().state, "idle");
  assert.equal((await p.cacheInfo(WEBLLM_CATALOG[1]!.id)).cached, false);
});

// ---- 12 (provider replacement) and execution policy -----------------------------------------------------------

function stubProvider(id: string, locality: "on-device" | "remote", log: string[]): InferenceProvider {
  let state: ProviderStatus = { state: "ready", modelId: `${id}-model` };
  return {
    id, displayName: id, locality,
    assess: async () => ({ webgpu: true, tier: "high", reasons: [] }),
    listModels: async () => [], status: () => state, subscribe: () => () => undefined,
    cacheInfo: async (m) => ({ modelId: m, cached: false }), deleteCached: async () => undefined,
    load: async () => undefined,
    generate: async () => ({ text: `from ${id}`, provider: id, model: `${id}-model`, durationMs: 1 }),
    cancel: () => undefined,
    unload: async () => { log.push(`unload:${id}`); state = { state: "idle", modelId: null }; },
  };
}

test("provider replacement: the consumer's TextGenerator keeps working and never names the provider", async () => {
  const log: string[] = [];
  const reg = new ProviderRegistry();
  reg.register(stubProvider("webllm", "on-device", log));
  reg.register(stubProvider("wasm-local", "on-device", log));
  const generator = asTextGenerator(reg);
  assert.equal(generator.describe().ready, false);
  await reg.activate("webllm");
  assert.equal((await generator.generate([{ role: "user", content: "x" }], {})).text, "from webllm");
  await reg.activate("wasm-local");
  assert.deepEqual(log, ["unload:webllm"]);
  assert.equal((await generator.generate([{ role: "user", content: "x" }], {})).text, "from wasm-local");
});

test("remote providers are refused unless the user explicitly allows them; revoking unloads", async () => {
  const log: string[] = [];
  const reg = new ProviderRegistry({ allowRemote: false });
  reg.register(stubProvider("org-hosted", "remote", log));
  await assert.rejects(reg.activate("org-hosted"), (e: InferenceError) => e.code === "POLICY");
  await reg.setPolicy({ allowRemote: true });
  await reg.activate("org-hosted");
  await reg.setPolicy({ allowRemote: false });
  assert.equal(reg.active, null);
  assert.deepEqual(log, ["unload:org-hosted"]);
});

test("generation streams and reports time to first token and decode rate", async () => {
  const { factory } = fakeEngine({ reply: "one two three four five", delayMs: 100 });
  const p = new WebLLMInferenceProvider({ engineFactory: factory, cache: memCache(), assess: async () => ({ webgpu: true, tier: "standard", reasons: [] }) as unknown as DeviceAssessment });
  await p.load(WEBLLM_CATALOG[0]!.id);
  const r = await p.generate([{ role: "user", content: "x" }]);
  assert.equal(r.text, "one two three four five");
  assert.equal(r.stats?.chunks, 5);
  assert.ok(r.stats!.firstTokenMs !== null && r.stats!.firstTokenMs < r.durationMs);
  assert.ok(r.stats!.decodeChunksPerSecond! > 0);
  await p.unload();
});

test("a cancelled generation the engine cannot stop at once releases the caller, and later requests fail fast as busy", async () => {
  const { factory, log } = fakeEngine({ reply: "slow reply", stuckFirstMs: 400 });
  const p = new WebLLMInferenceProvider({ engineFactory: factory, cache: memCache(), assess: async () => ({ webgpu: true, tier: "software", reasons: [] }) as unknown as DeviceAssessment });
  await p.load(WEBLLM_CATALOG[0]!.id);
  const ac = new AbortController();
  const pending = p.generate([{ role: "user", content: "x" }], { signal: ac.signal });
  setTimeout(() => ac.abort(), 50);
  const t0 = Date.now();
  await assert.rejects(pending, (e: Error) => e.name === "AbortError");
  assert.ok(Date.now() - t0 < 200, "the caller is released when it cancels, not when the engine finishes its step");
  assert.ok(log.includes("interrupt"));
  assert.equal(p.status().state, "generating", "status tells the truth: the GPU is still busy");
  await assert.rejects(p.generate([{ role: "user", content: "y" }]), (e: InferenceError) => e.code === "BUSY" && /still stopping/.test(e.message));
  // Once the engine finishes the step, the model is usable again.
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(p.status().state, "ready");
  const ok = await p.generate([{ role: "user", content: "z" }]);
  assert.ok(ok.text.length > 0);
  await p.unload();
});

test("a lost GPU device unloads the model and reports an error state, instead of staying 'ready'", async () => {
  const { factory } = fakeEngine({ loseDevice: true });
  const p = new WebLLMInferenceProvider({ engineFactory: factory, cache: memCache(), assess: async () => ({ webgpu: true, tier: "software", reasons: [] }) as unknown as DeviceAssessment });
  await p.load(WEBLLM_CATALOG[0]!.id);
  await assert.rejects(p.generate([{ role: "user", content: "x" }]), (e: InferenceError) => e.code === "GENERATION_FAILED" && /GPU device lost/.test(e.message));
  assert.equal(p.status().state, "error");
  assert.match(p.status().error ?? "", /GPU stopped responding/);
  await assert.rejects(p.generate([{ role: "user", content: "y" }]), (e: InferenceError) => e.code === "NOT_LOADED");
});
