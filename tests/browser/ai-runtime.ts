/**
 * Opt-in (downloads a model): local AI through the RELEASE package, with evidence about what it loads.
 *
 *   node tests/browser/ai-runtime.ts [modelId] [--out dir]
 *
 * Phase 1 (online, filtered): every connection goes through a proxy that allows only Hugging Face hosts
 * (model weights and configuration, i.e. data) and refuses everything else, including GitHub and CDNs where
 * WebLLM would otherwise fetch model libraries (code). A Chromium NetLog records every URL from every context.
 * Measures download, initialization, first token, decode rate, total time and memory for several rewrite
 * tasks, then cancellation, queued requests, unload and reload.
 *
 * Phase 2 (offline): the same browser profile relaunched behind a proxy that refuses every connection. The
 * cached model is loaded and used.
 *
 * Prints one JSON document. On machines without a GPU, Chromium's software WebGPU (SwiftShader) is used and
 * the numbers describe that adapter only.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { cpus, platform, release, tmpdir, totalmem } from "node:os";
import { join } from "node:path";
import type { Page } from "playwright";
import { buildExtension, EXT_RELEASE, filteringProxy, launch, type Launched } from "./harness.ts";

const args = process.argv.slice(2);
const MODEL = args.find((a) => !a.startsWith("--")) ?? "SmolLM2-360M-Instruct-q4f32_1-MLC";
const outIdx = args.indexOf("--out");
const OUT = outIdx >= 0 ? args[outIdx + 1]! : mkdtempSync(join(tmpdir(), "fkw-ai-"));
mkdirSync(OUT, { recursive: true });
const HF = (h: string) => h === "huggingface.co" || h.endsWith(".huggingface.co") || h.endsWith(".hf.co");

type Reply = { ok: boolean; output?: Record<string, unknown>; error?: { code: string; message: string } };

/** Calls a capability from the Settings page exactly as the extension does. */
function caller(page: Page) {
  return async (capability: string, input: unknown, requestId = `req_AI${Math.random().toString(36).slice(2, 12).toUpperCase()}`) =>
    page.evaluate(
      async ([c, i, id]) => {
        const t0 = performance.now();
        const r = (await chrome.runtime.sendMessage({ kind: "appport", envelope: { protocol: "appport/1", type: "request", requestId: id, capability: { name: c, version: 1 }, input: i } })) as {
          ok: boolean;
          response?: { ok: boolean; output?: Record<string, unknown>; error?: { code: string; message: string } };
          error?: string;
        };
        const reply = r.ok ? r.response! : { ok: false, error: { code: "TRANSPORT", message: r.error ?? "" } };
        return { ms: Math.round(performance.now() - t0), ...reply } as { ms: number } & Reply;
      },
      [capability, input, requestId] as const,
    );
}

/** Resident memory of all Chromium processes (MB): includes the GPU process, where model weights live. */
function chromiumRssMB(): number | null {
  try {
    const out = execFileSync("ps", ["-eo", "rss,comm"], { encoding: "utf8" });
    return Math.round(out.split("\n").filter((l) => /chrom/i.test(l)).reduce((a, l) => a + Number(l.trim().split(/\s+/)[0] ?? 0), 0) / 1024);
  } catch {
    return null;
  }
}

async function enableAI(l: Launched): Promise<Page> {
  const page = await l.context.newPage();
  await page.goto(`chrome-extension://${l.extensionId}/options.html`);
  await page.evaluate(() => chrome.runtime.sendMessage({ kind: "host.ensure" }));
  const box = page.locator("#ai-enabled");
  if (!(await box.isChecked())) await box.check();
  await page.waitForTimeout(500);
  return page;
}

async function loadModel(call: ReturnType<typeof caller>, modelId: string) {
  const t0 = Date.now();
  const started = await call("writing.models.load", { modelId });
  if (!started.ok) return { ok: false, error: started.error };
  const phases: { state: string; atMs: number; text?: string }[] = [];
  for (;;) {
    await new Promise((r) => setTimeout(r, 500));
    const st = await call("writing.models.status", {});
    const s = (st.output?.provider as { status: { state: string; progressText?: string; error?: string } }).status;
    if (phases.at(-1)?.state !== s.state) phases.push({ state: s.state, atMs: Date.now() - t0, ...(s.progressText ? { text: s.progressText } : {}) });
    if (s.state === "ready" || s.state === "error" || Date.now() - t0 > 20 * 60_000) return { ok: s.state === "ready", phases, ...(s.error ? { error: s.error } : {}) };
  }
}

const CASES = [
  { name: "short correction", goal: "fix-grammar", text: "i recieve teh files tomorow and will send it back." },
  { name: "professional rewrite", goal: "professional", text: "hey, so i think we should maybe push the launch to next week because the tests are still kinda flaky." },
  { name: "friendly rewrite", goal: "friendly", text: "Send the report by Friday. Late submissions will not be reviewed." },
  {
    name: "meaning-preserving paragraph",
    goal: "improve-clarity",
    text: "The migration, which was planned by Dana's team for March 3, was delayed because of the fact that the vendor did not deliver the 12 licenses on time, and as a result of this the rollout to the 4 regional offices will now not happen before April 15.",
  },
];

function netLogUrls(file: string): string[] {
  try {
    const raw = readFileSync(file, "utf8");
    return [...new Set([...raw.matchAll(/"url":"([^"]+)"/g)].map((m) => m[1]!))];
  } catch {
    return [];
  }
}

buildExtension();
const result: Record<string, unknown> = {
  model: MODEL,
  build: "release (apps/extension/dist)",
  machine: { cpu: cpus()[0]?.model, cores: cpus().length, memoryGB: Math.round(totalmem() / 1073741824), os: `${platform()} ${release()}` },
  packagedLibraries: JSON.parse(readFileSync(join(EXT_RELEASE, "models/libs.json"), "utf8")),
};
const profileDir = mkdtempSync(join(tmpdir(), "fkw-ai-profile-"));

// ---- phase 1: online, only Hugging Face allowed ------------------------------------------------------------------
{
  const proxy = await filteringProxy(HF);
  const netLog = join(OUT, "netlog-online.json");
  const l = await launch({ extension: EXT_RELEASE, userDataDir: profileDir, webgpu: true, proxy: proxy.url, netLog });
  const phase: Record<string, unknown> = {};
  try {
    const page = await enableAI(l);
    phase.browser = await page.evaluate(() => navigator.userAgent);
    const call = caller(page);
    const status = await call("writing.models.status", {});
    phase.device = status.output?.device;
    phase.rssBeforeLoadMB = chromiumRssMB();
    phase.load = await loadModel(call, MODEL);
    phase.rssLoadedMB = chromiumRssMB();
    const after = await call("writing.models.status", {});
    phase.cache = (after.output?.models as { id: string; cache: unknown }[]).find((m) => m.id === MODEL)?.cache;

    const runs: unknown[] = [];
    for (const c of CASES) {
      const r = await call("writing.rewrite", { text: c.text, goal: c.goal, allowAI: true });
      runs.push({ case: c.name, goal: c.goal, roundTripMs: r.ms, ok: r.ok, error: r.error, generation: r.output?.generation, provenance: (r.output?.provenance as { origin?: string })?.origin, meaning: r.output?.meaning, output: r.output?.rewritten });
    }
    phase.rewrites = runs;
    phase.rssAfterRewritesMB = chromiumRssMB();

    // Cancellation: start a long rewrite, cancel after 3 s, measure until the call returns and the model is usable.
    const id = "req_CANCELTEST000000000001";
    const long = call("writing.rewrite", { text: CASES[3]!.text, goal: "professional", allowAI: true }, id);
    await page.waitForTimeout(3000);
    const tCancel = Date.now();
    await page.evaluate((rid) => chrome.runtime.sendMessage({ kind: "appport.cancel", requestId: rid }), id);
    const cancelled = await long;
    const returnedAfterMs = Date.now() - tCancel;
    const next = await call("writing.rewrite", { text: "thanks for the help", goal: "friendly", allowAI: true });
    phase.cancellation = { code: cancelled.error?.code ?? (cancelled.ok ? "COMPLETED" : "?"), returnedAfterCancelMs: returnedAfterMs, nextRequestOk: next.ok, nextRequestMs: next.ms };

    // Two requests at once: they queue (the engine is not reentrant); both must complete correctly.
    const [a, b] = await Promise.all([
      call("writing.rewrite", { text: "can u send me the deck", goal: "professional", allowAI: true }),
      call("writing.rewrite", { text: "the meeting is moved to 3pm", goal: "friendly", allowAI: true }),
    ]);
    phase.concurrent = [a, b].map((r) => ({ ok: r.ok, ms: r.ms, error: r.error, generation: r.output?.generation }));

    const tUnload = Date.now();
    await call("writing.models.unload", {});
    phase.unloadMs = Date.now() - tUnload;
    phase.rssAfterUnloadMB = chromiumRssMB();
    phase.reloadFromCache = await loadModel(call, MODEL);
    const hm = await call("writing.host.metrics", {});
    phase.hostJsHeapMB = typeof hm.output?.memory === "number" ? Math.round((hm.output.memory as number) / 1048576) : null;
  } catch (error) {
    phase.error = String((error as Error).stack ?? error);
  } finally {
    await l.close({ keepProfile: true });
    await proxy.close();
  }
  const urls = netLogUrls(netLog);
  const remote = urls.filter((u) => /^https?:/.test(u) && !/^https?:\/\/(localhost|127\.0\.0\.1)/.test(u));
  phase.network = {
    connectAttempts: proxy.attempts,
    remoteUrlCount: remote.length,
    remoteHosts: [...new Set(remote.map((u) => new URL(u).host))],
    remoteExecutable: remote.filter((u) => /\.(m?js|wasm)(\?|$)/i.test(new URL(u).pathname)),
    remoteFileTypes: [...new Set(remote.map((u) => (new URL(u).pathname.match(/\.([a-z0-9]+)$/i)?.[1] ?? "(none)").toLowerCase()))],
    extensionWasm: urls.filter((u) => u.startsWith("chrome-extension://") && u.endsWith(".wasm")).map((u) => u.replace(/^chrome-extension:\/\/[^/]+/, "")),
    netLog,
  };
  result.online = phase;
}

// ---- phase 2: offline -----------------------------------------------------------------------------------------------
{
  const proxy = await filteringProxy(() => false);
  const netLog = join(OUT, "netlog-offline.json");
  const l = await launch({ extension: EXT_RELEASE, userDataDir: profileDir, webgpu: true, proxy: proxy.url, netLog });
  const phase: Record<string, unknown> = {};
  try {
    const page = await enableAI(l);
    const call = caller(page);
    phase.load = await loadModel(call, MODEL);
    const r = await call("writing.rewrite", { text: CASES[0]!.text, goal: CASES[0]!.goal, allowAI: true });
    phase.rewrite = { ok: r.ok, ms: r.ms, error: r.error, generation: r.output?.generation, output: r.output?.rewritten };
    const check = await call("writing.check", { text: "We recieve it." });
    phase.deterministicCheckOk = check.ok;
  } catch (error) {
    phase.error = String((error as Error).stack ?? error);
  } finally {
    await l.close();
    await proxy.close();
  }
  phase.connectAttempts = proxy.attempts;
  phase.remoteUrls = netLogUrls(netLog).filter((u) => /^https?:/.test(u) && !/^https?:\/\/(localhost|127\.0\.0\.1)/.test(u));
  result.offline = phase;
}

console.log(JSON.stringify(result, null, 2));
