/**
 * Browser test harness: builds the test variant of the extension, serves local fixture pages, and launches
 * Chromium (Playwright's build) with the unpacked extension loaded. Nothing here reaches the network except
 * the local fixture server; real-site tests opt in separately.
 */
import { execFileSync } from "node:child_process";
import { createReadStream, existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { BrowserContext, Page, Worker } from "playwright";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright") as typeof import("playwright");

const here = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(here, "../..");
export const EXT_TEST = join(ROOT, "apps/extension/dist-test");
export const EXT_RELEASE = join(ROOT, "apps/extension/dist");
const FIXTURES = join(here, "fixtures");

let built = false;
/** Builds both extension variants once per process so tests always run against the current source. */
export function buildExtension(): void {
  if (built) return;
  const cwd = join(ROOT, "apps/extension");
  execFileSync(process.execPath, ["scripts/build.ts", "--out", "dist-test", "--test", "--grant-hosts"], { cwd, stdio: "pipe" });
  execFileSync(process.execPath, ["scripts/build.ts"], { cwd, stdio: "pipe" });
  built = true;
}

export interface FixtureServer {
  origin: string;
  /** Every request the fixture server received: method, URL and body length (bodies are kept for privacy checks). */
  requests: { method: string; url: string; body: string }[];
  close(): Promise<void>;
}

export async function serveFixtures(): Promise<FixtureServer> {
  const requests: FixtureServer["requests"] = [];
  const server: Server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      requests.push({ method: req.method ?? "", url: req.url ?? "", body });
      const file = join(FIXTURES, decodeURIComponent((req.url ?? "/").split("?")[0]!));
      if (!file.startsWith(FIXTURES) || !existsSync(file)) {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { "content-type": extname(file) === ".html" ? "text/html; charset=utf-8" : "application/octet-stream" });
      createReadStream(file).pipe(res);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  // "localhost" rather than 127.0.0.1: a secure context, like the https sites the extension is meant for.
  return { origin: `http://localhost:${port}`, requests, close: () => new Promise((r) => server.close(() => r())) };
}

export interface Launched {
  context: BrowserContext;
  worker: Worker;
  extensionId: string;
  userDataDir: string;
  /** Every request any page or extension context made, as seen by the browser. */
  requests: { url: string; postData: string | null; resourceType: string }[];
  close(opts?: { keepProfile?: boolean }): Promise<void>;
}

export interface LaunchOptions {
  extension?: string;
  userDataDir?: string;
  webgpu?: boolean;
  /** Route every non-loopback connection from every browser context (pages, service worker, offscreen document) here. */
  proxy?: string;
}

/**
 * A proxy that refuses everything and records what was attempted. Chromium sends all outbound traffic, from
 * every extension context too, through it; loopback (the fixture server) bypasses proxies by default.
 */
export async function recordingProxy(): Promise<{ url: string; attempts: string[]; close(): Promise<void> }> {
  const attempts: string[] = [];
  const server = createServer((req, res) => {
    attempts.push(`${req.method} ${req.url}`);
    res.writeHead(502).end();
  });
  server.on("connect", (req, socket) => {
    attempts.push(`CONNECT ${req.url}`);
    socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  return { url: `http://127.0.0.1:${port}`, attempts, close: () => new Promise((r) => server.close(() => r())) };
}

/** The same browser and flags with no extension at all: the baseline for network comparisons. */
export async function launchBare(opts: { proxy: string }): Promise<BrowserContext> {
  const dir = mkdtempSync(join(tmpdir(), "fkw-bare-"));
  return chromium.launchPersistentContext(dir, { channel: "chromium", headless: true, args: proxyArgs(opts.proxy), viewport: { width: 1280, height: 800 } });
}

function proxyArgs(proxy: string): string[] {
  // Chromium's own background traffic (component updates, account checks) is not the extension's; switch it off.
  return [`--proxy-server=${proxy}`, "--disable-component-update", "--disable-background-networking", "--disable-sync", "--no-pings"];
}

export async function launch(opts: LaunchOptions = {}): Promise<Launched> {
  const extension = opts.extension ?? EXT_TEST;
  const userDataDir = opts.userDataDir ?? mkdtempSync(join(tmpdir(), "fkw-profile-"));
  const args = [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`];
  if (opts.webgpu) args.push("--enable-unsafe-webgpu");
  if (opts.proxy) args.push(...proxyArgs(opts.proxy));
  const context = await chromium.launchPersistentContext(userDataDir, { channel: "chromium", headless: true, args, viewport: { width: 1280, height: 800 } });
  const requests: Launched["requests"] = [];
  context.on("request", (r) => requests.push({ url: r.url(), postData: r.postData(), resourceType: r.resourceType() }));
  let worker = context.serviceWorkers().find((w) => w.url().endsWith("/background.js"));
  worker ??= await context.waitForEvent("serviceworker", { predicate: (w) => w.url().endsWith("/background.js") });
  const extensionId = new URL(worker.url()).host;
  // Content-script registration is asynchronous after install; tests must not race it.
  if (extension === EXT_TEST) {
    const deadline = Date.now() + 10_000;
    while (!(await worker.evaluate(() => chrome.scripting.getRegisteredContentScripts())).length) {
      if (Date.now() > deadline) throw new Error("content script was never registered");
      await new Promise((r) => setTimeout(r, 50));
    }
  }
  return {
    context,
    worker,
    extensionId,
    userDataDir,
    requests,
    async close({ keepProfile = false } = {}) {
      await context.close();
      if (!keepProfile) rmSync(userDataDir, { recursive: true, force: true });
    },
  };
}

// ---- page helpers -------------------------------------------------------------------------------------------------

export const OVERLAY = "[data-feltkit-write=overlay]";

export async function openFixture(l: Launched, server: FixtureServer, name: string): Promise<Page> {
  const page = await l.context.newPage();
  await page.goto(`${server.origin}/${name}`);
  await page.waitForFunction(() => document.documentElement.dataset.feltkitWriteReady === "1", undefined, { timeout: 10_000 });
  return page;
}

export interface Underline {
  left: number;
  top: number;
  width: number;
  kind: "correction" | "observation";
}

/** The underlines currently drawn (test builds use an open shadow root so they can be read). */
export function underlines(page: Page): Promise<Underline[]> {
  return page.evaluate((sel) => {
    const root = document.querySelector(sel)?.shadowRoot;
    if (!root) return [];
    return [...root.querySelectorAll<HTMLElement>(".u")].map((u) => {
      const r = u.getBoundingClientRect();
      return { left: r.left, top: r.top, width: r.width, kind: u.classList.contains("observation") ? "observation" : "correction" } as Underline;
    });
  }, OVERLAY);
}

export async function waitForUnderlines(page: Page, predicate: (u: Underline[]) => boolean, timeout = 8000): Promise<Underline[]> {
  const deadline = Date.now() + timeout;
  for (;;) {
    const u = await underlines(page);
    if (predicate(u)) return u;
    if (Date.now() > deadline) throw new Error(`underlines never matched; last: ${JSON.stringify(u)}`);
    await page.waitForTimeout(50);
  }
}

/** Where a substring of a textarea's value is drawn, measured independently of the extension (Range on a clone). */
export function textRect(page: Page, selector: string, needle: string): Promise<{ left: number; right: number; bottom: number } | null> {
  return page.evaluate(
    ([sel, n]) => {
      const el = document.querySelector(sel) as HTMLElement | null;
      if (!el) return null;
      if (el instanceof HTMLTextAreaElement) {
        // A visible-position probe: put the same text in an absolutely positioned div over the textarea.
        const cs = getComputedStyle(el);
        const d = document.createElement("div");
        for (const p of ["fontFamily", "fontSize", "lineHeight", "letterSpacing", "paddingLeft", "paddingTop", "paddingRight", "borderLeftWidth", "borderTopWidth", "boxSizing", "whiteSpace", "wordSpacing"] as const) d.style[p] = cs[p];
        const b = el.getBoundingClientRect();
        Object.assign(d.style, { position: "fixed", left: `${b.left}px`, top: `${b.top}px`, width: `${b.width}px`, whiteSpace: "pre-wrap", borderStyle: "solid", borderColor: "transparent", visibility: "hidden" });
        const i = el.value.indexOf(n);
        if (i < 0) return null;
        d.append(el.value.slice(0, i));
        const s = document.createElement("span");
        s.textContent = n;
        d.append(s, el.value.slice(i + n.length));
        document.body.append(d);
        const r = s.getBoundingClientRect();
        d.remove();
        return { left: r.left, right: r.right, bottom: r.bottom };
      }
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let t = walker.nextNode() as Text | null; t; t = walker.nextNode() as Text | null) {
        const i = t.data.indexOf(n);
        if (i >= 0) {
          const range = document.createRange();
          range.setStart(t, i);
          range.setEnd(t, i + n.length);
          const r = range.getBoundingClientRect();
          return { left: r.left, right: r.right, bottom: r.bottom };
        }
      }
      return null;
    },
    [selector, needle] as const,
  );
}

/** Clicks the underlined word (on the text, as a person would) and waits for its card. */
export async function openCardFor(page: Page, selector: string, word: string): Promise<void> {
  const r = await textRect(page, selector, word);
  if (!r) throw new Error(`"${word}" not found in ${selector}`);
  await page.mouse.click((r.left + r.right) / 2, r.bottom - 4);
  await page.locator(`${OVERLAY} .card`).waitFor({ timeout: 5000 });
}

export async function metrics(page: Page): Promise<{ checks: number; checkMs: number[]; renders: number; applied: number; stale: number; failed: number }> {
  return page.evaluate(() => {
    dispatchEvent(new Event("feltkit-write:metrics"));
    return JSON.parse(document.documentElement.dataset.feltkitWriteMetrics ?? "{}");
  });
}

/** Opens an extension page and sends an AppPort request from it, exactly as the extension's own pages do. */
export async function callFromExtensionPage(l: Launched, pagePath: string, capability: string, input: unknown): Promise<unknown> {
  const page = await l.context.newPage();
  await page.goto(`chrome-extension://${l.extensionId}/${pagePath}`);
  try {
    // As the extension's own runtime does: make sure the host document exists before the first request.
    await page.evaluate(() => chrome.runtime.sendMessage({ kind: "host.ensure" }));
    return await page.evaluate(
      ([name, inp]) =>
        chrome.runtime.sendMessage({
          kind: "appport",
          envelope: { protocol: "appport/1", type: "request", requestId: `req_TEST${Math.random().toString(36).slice(2, 12).toUpperCase()}`, capability: { name, version: 1 }, input: inp },
        }),
      [capability, input] as const,
    );
  } finally {
    await page.close();
  }
}

export async function settingsOf(l: Launched): Promise<Record<string, unknown>> {
  return (await l.worker.evaluate(() => chrome.storage.local.get("settings"))).settings as Record<string, unknown>;
}

/** Edits are applied asynchronously (each one is verified after the page's editor settles): wait until they stop. */
export async function editsDone(page: Page, quietMs = 250, timeout = 5000): Promise<void> {
  const key = async () => {
    const m = await metrics(page);
    return `${m.applied}/${m.failed}/${m.stale}`;
  };
  const deadline = Date.now() + timeout;
  let last = await key();
  let since = Date.now();
  while (Date.now() < deadline) {
    await page.waitForTimeout(50);
    const k = await key();
    if (k !== last) {
      last = k;
      since = Date.now();
    } else if (Date.now() - since >= quietMs) return;
  }
}
