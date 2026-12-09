/**
 * Opt-in: downloads a real model (~200 MB from huggingface.co) and measures download, initialization and
 * rewrite latency through the extension's own capabilities. Prints JSON. On machines without a GPU this runs on
 * Chromium's software WebGPU (SwiftShader), which is far slower than any real GPU: the numbers are a floor, not
 * a forecast.
 *
 *   node tests/browser/bench-ai.ts [modelId]
 */
import { cpus, totalmem } from "node:os";
import { buildExtension, launch } from "./harness.ts";

const MODEL = process.argv[2] ?? "SmolLM2-360M-Instruct-q4f32_1-MLC";

buildExtension();
const l = await launch({ webgpu: true });
const out: Record<string, unknown> = { model: MODEL, machine: { cpu: cpus()[0]?.model, cores: cpus().length, memoryGB: Math.round(totalmem() / 1073741824) } };
try {
  const opt = await l.context.newPage();
  await opt.goto(`chrome-extension://${l.extensionId}/options.html`);
  out.browser = await opt.evaluate(() => navigator.userAgent);
  await opt.locator("#ai-enabled").check();
  await opt.waitForTimeout(500);
  const call = (capability: string, input: unknown) =>
    opt.evaluate(async ([c, i]) => {
      const t0 = performance.now();
      const r = (await chrome.runtime.sendMessage({ kind: "appport", envelope: { protocol: "appport/1", type: "request", requestId: `req_AI${Math.random().toString(36).slice(2, 12).toUpperCase()}`, capability: { name: c, version: 1 }, input: i, timeoutMs: 600000 } })) as { ok: boolean; response?: { ok: boolean; output?: unknown; error?: unknown }; error?: string };
      return { ms: performance.now() - t0, ok: r.ok && r.response?.ok, output: r.response?.output, error: r.response?.error ?? r.error };
    }, [capability, input] as const);

  const before = (await call("writing.models.status", {})).output as { device: unknown };
  out.device = before.device;
  const t0 = Date.now();
  const started = await call("writing.models.load", { modelId: MODEL });
  if (!started.ok) throw new Error(`load refused: ${JSON.stringify(started.error)}`);
  const phases: { state: string; at: number; progress?: number }[] = [];
  let status: { state: string; progress?: number; error?: string } = { state: "" };
  while (Date.now() - t0 < 30 * 60_000) {
    await opt.waitForTimeout(1000);
    const st = (await call("writing.models.status", {})).output as { provider: { status: typeof status } };
    status = st.provider.status;
    if (phases.at(-1)?.state !== status.state) phases.push({ state: status.state, at: Date.now() - t0 });
    if (status.state === "ready" || status.state === "error") break;
  }
  out.phasesMs = phases;
  if (status.state !== "ready") throw new Error(`model not ready: ${JSON.stringify(status)}`);
  const firstInit = phases.find((p) => p.state === "initializing")?.at;
  out.downloadMs = firstInit ?? null;
  out.initializeMs = firstInit === undefined ? null : phases.find((p) => p.state === "ready")!.at - firstInit;

  const st = (await call("writing.models.status", {})).output as { models: { id: string; cache: { cached: boolean; bytes?: number } }[] };
  out.cachedBytes = st.models.find((m) => m.id === MODEL)?.cache ?? null;

  const text = "hey, so i think we should maybe push the launch to next week because the tests are still kinda flaky.";
  const runs: unknown[] = [];
  for (const goal of ["professional", "concise", "friendly"]) {
    const r = await call("writing.rewrite", { text, goal, allowAI: true });
    const after = ((await call("writing.models.status", {})).output as { provider: { status: { state: string } } }).provider.status.state;
    runs.push({ goal, roundTripMs: Math.round(r.ms), ok: r.ok, output: r.output, error: r.error, providerStateAfter: after });
  }
  out.rewrites = runs;
  const hm = (await call("writing.host.metrics", {})).output as { memory: number | null };
  out.hostHeapMB = hm.memory === null ? null : Math.round(hm.memory / 1048576);
  await call("writing.models.unload", {});
} catch (error) {
  out.error = String((error as Error).message ?? error);
} finally {
  await l.close();
}
console.log(JSON.stringify(out, null, 2));
