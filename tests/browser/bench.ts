/**
 * Measurements of the deterministic path on real Chromium. Prints JSON. Numbers depend on the machine: the
 * output names the CPU, memory, OS and browser it ran on. Nothing here downloads a model (see bench-ai.ts).
 *
 *   node tests/browser/bench.ts
 */
import { readdirSync, statSync } from "node:fs";
import { cpus, platform, release, totalmem } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import type { BrowserContext, Page } from "playwright";
import { buildExtension, EXT_RELEASE, launch, metrics, openFixture, serveFixtures, waitForUnderlines } from "./harness.ts";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright") as typeof import("playwright");

const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? Math.round(s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]! * 10) / 10 : null;
};
const stats = (xs: number[]) => ({ n: xs.length, median: pct(xs, 50), p95: pct(xs, 95), max: pct(xs, 100) });

function dirBytes(dir: string): number {
  let total = 0;
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    total += st.isDirectory() ? dirBytes(p) : st.size;
  }
  return total;
}

/** Keydown → next animation frame, per keystroke, plus long tasks: the delay a person would feel while typing. */
const TYPING_PROBE = () => {
  const w = window as unknown as { __lat: number[]; __long: number };
  w.__lat = [];
  w.__long = 0;
  addEventListener("keydown", () => {
    const t0 = performance.now();
    requestAnimationFrame(() => w.__lat.push(performance.now() - t0));
  }, true);
  new PerformanceObserver((list) => (w.__long += list.getEntries().length)).observe({ type: "longtask", buffered: true });
};

const SENTENCE = "Thanks for the update, i will recieve the files tomorow and send a short summary to the team. ";

async function typing(page: Page): Promise<{ latency: ReturnType<typeof stats>; longTasks: number; heapMB: number | null }> {
  await page.evaluate(TYPING_PROBE);
  await page.click("#ta");
  await page.keyboard.type(SENTENCE.repeat(3), { delay: 25 });
  await page.waitForTimeout(1200);
  const r = await page.evaluate(() => {
    const w = window as unknown as { __lat: number[]; __long: number };
    return { lat: w.__lat, long: w.__long, heap: (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? null };
  });
  return { latency: stats(r.lat), longTasks: r.long, heapMB: r.heap === null ? null : Math.round((r.heap / 1048576) * 10) / 10 };
}

async function bare(origin: string): Promise<Awaited<ReturnType<typeof typing>>> {
  const ctx: BrowserContext = await chromium.launchPersistentContext("", { channel: "chromium", headless: true, viewport: { width: 1280, height: 800 } });
  try {
    const page = await ctx.newPage();
    await page.goto(`${origin}/textarea.html`);
    return await typing(page);
  } finally {
    await ctx.close();
  }
}

buildExtension();
const server = await serveFixtures();
const out: Record<string, unknown> = {};
const cpu = cpus();
out.machine = { cpu: cpu[0]?.model, cores: cpu.length, memoryGB: Math.round(totalmem() / 1073741824), os: `${platform()} ${release()}`, gpu: "none (headless; WebGPU only via SwiftShader when enabled)" };

// Typing without any extension first: the baseline.
out.typingWithoutExtension = await bare(server.origin);

const l = await launch();
try {
  const page0 = await l.context.newPage();
  out.browser = await page0.evaluate(() => navigator.userAgent);
  await page0.close();

  // Content script readiness after navigation (it runs at document_idle).
  const readiness: number[] = [];
  for (let i = 0; i < 10; i++) {
    const p = await l.context.newPage();
    await p.addInitScript(() => {
      new MutationObserver((_, obs) => {
        if (document.documentElement.dataset.feltkitWriteReady) {
          (window as unknown as { __ready: number }).__ready = performance.now();
          obs.disconnect();
        }
      }).observe(document.documentElement, { attributes: true });
    });
    await p.goto(`${server.origin}/textarea.html`);
    await p.waitForFunction(() => (window as unknown as { __ready?: number }).__ready);
    readiness.push(await p.evaluate(() => (window as unknown as { __ready: number }).__ready));
    await p.close();
  }
  out.contentScriptReadyAfterNavigationMs = stats(readiness);

  // Typing with the extension: same text, same field. Then the first (cold) check and the rest.
  const page = await openFixture(l, server, "textarea.html");
  out.typingWithExtension = await typing(page);
  await waitForUnderlines(page, (u) => u.length > 0);
  const m = await metrics(page);
  out.checksWhileTyping = { coldFirstCheckMs: m.checkMs[0], warm: stats(m.checkMs.slice(1)) };

  // Host (offscreen document) startup, measured inside it.
  const opt = await l.context.newPage();
  await opt.goto(`chrome-extension://${l.extensionId}/options.html`);
  const call = (capability: string, input: unknown) =>
    opt.evaluate(async ([c, i]) => {
      const t0 = performance.now();
      const r = await chrome.runtime.sendMessage({ kind: "appport", envelope: { protocol: "appport/1", type: "request", requestId: `req_BENCH${Math.random().toString(36).slice(2, 12).toUpperCase()}`, capability: { name: c, version: 1 }, input: i } });
      return { ms: performance.now() - t0, r };
    }, [capability, input] as const);
  const hm = (await call("writing.host.metrics", {})).r as { response: { output: { timings: Record<string, number>; memory: number | null } } };
  out.host = { ...hm.response.output.timings, heapMB: hm.response.output.memory === null ? null : Math.round((hm.response.output.memory / 1048576) * 10) / 10 };

  // writing.check round trip (extension page → host → back) by text size.
  const words = (n: number) => Array.from({ length: Math.ceil(n / 17) }, () => SENTENCE.trim()).join(" ").split(" ").slice(0, n).join(" ");
  const bySize: Record<string, unknown> = {};
  for (const n of [20, 100, 500, 2000]) {
    const times: number[] = [];
    for (let i = 0; i < 15; i++) times.push((await call("writing.check", { text: `${words(n)} ${i}` })).ms);
    bySize[`${n}words`] = stats(times);
  }
  out.checkRoundTripMs = bySize;
} finally {
  await l.close();
  await server.close();
}

out.releaseBuildBytes = {
  total: dirBytes(EXT_RELEASE),
  loadedOnEveryPage: statSync(join(EXT_RELEASE, "content.js")).size,
  modelRuntimeChunks: readdirSync(join(EXT_RELEASE, "chunks")).filter((f) => /webllm|lib-|wasm/i.test(f)).reduce((a, f) => a + statSync(join(EXT_RELEASE, "chunks", f)).size, 0),
  dictionary: dirBytes(join(EXT_RELEASE, "dict")),
};

console.log(JSON.stringify(out, null, 2));
