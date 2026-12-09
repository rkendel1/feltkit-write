/**
 * Builds the extension into dist/ (or --out). Options:
 *   --test               test build: open shadow root and a metrics hook for browser tests (never shipped)
 *   --grant-hosts        grant all http(s) hosts at install (test builds; release builds ask per site)
 *   --update-lock        record hashes for model libraries not yet in model-libs.lock.json (after reviewing them)
 *   --dev-remote-model-libs
 *                        development only: do not package model libraries; WebLLM fetches them from GitHub at
 *                        load time. Such a build contains remotely loaded code and must never be distributed.
 *
 * Every other build packages the WebGPU model libraries (WASM) for the whole catalog, verified against
 * model-libs.lock.json, and the host refuses any model whose library is not packaged.
 */
import { build, type Plugin } from "esbuild";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
const outArg = args.indexOf("--out");
const OUT = resolve(ROOT, outArg >= 0 ? args[outArg + 1]! : "dist");
const TEST = flag("--test") || flag("--grant-hosts");
const REMOTE_MODEL_LIBS = flag("--dev-remote-model-libs");
const VERSION = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version as string;
const require = createRequire(import.meta.url);

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

/** @appport/core imports randomUUID from node:crypto; the browser has crypto.randomUUID. Other node: imports are
 *  dynamic and unreachable in a browser (Node-only code paths in @feltdb/core) and stay external. */
const browserShims: Plugin = {
  name: "browser-shims",
  setup(b) {
    // @feltdb/core's Node-side storage backend dynamically imports a wasm-bindgen module. It is unreachable in
    // the extension, but esbuild would still emit it as a chunk: replace it so no unused WASM loader ships.
    b.onResolve({ filter: /feltdb_wasm\.js$/ }, () => ({ path: "feltdb-wasm-stub", namespace: "shim" }));
    b.onLoad({ filter: /^feltdb-wasm-stub$/, namespace: "shim" }, () => ({ contents: "export default function init() { throw new Error('FeltDB WASM is not available in FeltKit Write'); }", loader: "js" }));
    b.onResolve({ filter: /^(node:)?crypto$/ }, () => ({ path: "crypto-shim", namespace: "shim" }));
    b.onLoad({ filter: /^crypto-shim$/, namespace: "shim" }, () => ({ contents: "export const randomUUID = () => globalThis.crypto.randomUUID();\nexport default { randomUUID };", loader: "js" }));
  },
};

const common = {
  bundle: true,
  platform: "browser" as const,
  target: "chrome116",
  sourcemap: false,
  minify: !TEST,
  legalComments: "linked" as const,
  define: { __TEST__: JSON.stringify(TEST), __REMOTE_MODEL_LIBS__: JSON.stringify(REMOTE_MODEL_LIBS), "process.env.NODE_ENV": '"production"' },
  external: ["node:*", "fs", "path", "os", "url", "child_process", "module", "worker_threads", "perf_hooks"],
  plugins: [browserShims],
  logLevel: "warning" as const,
  metafile: true,
};

const t0 = Date.now();
const metas = await Promise.all([
  // Classic scripts: content script and service worker.
  build({ ...common, entryPoints: { content: join(ROOT, "src/content/index.ts") }, format: "iife", outdir: OUT }),
  build({ ...common, entryPoints: { background: join(ROOT, "src/background.ts") }, format: "iife", outdir: OUT }),
  // Extension pages and the worker: modules with shared chunks; WebLLM is a lazily loaded chunk.
  build({
    ...common,
    entryPoints: { host: join(ROOT, "src/host/host.ts"), options: join(ROOT, "src/options/options.ts"), popup: join(ROOT, "src/popup/popup.ts"), "webllm-worker": join(ROOT, "src/host/webllm-worker.ts") },
    format: "esm",
    splitting: true,
    chunkNames: "chunks/[name]-[hash]",
    outdir: OUT,
  }),
]);

for (const f of ["host.html", "options.html", "popup.html", "pages.css"]) cpSync(join(ROOT, "static", f), join(OUT, f));

// Dictionary (Hunspell en_US, MIT/BSD): fetched by the host from inside the extension.
const dictDir = dirname(require.resolve("dictionary-en"));
mkdirSync(join(OUT, "dict"), { recursive: true });
cpSync(join(dictDir, "index.aff"), join(OUT, "dict/en_US.aff"));
cpSync(join(dictDir, "index.dic"), join(OUT, "dict/en_US.dic"));
cpSync(join(dictDir, "license"), join(OUT, "dict/LICENSE"));

// ---- icons: generated, so the repository holds no binary assets ---------------------------------------------------
function png(size: number): Buffer {
  const px = Buffer.alloc(size * size * 4);
  const r = size * 0.22;
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const dx = Math.max(r - x, x - (size - 1 - r), 0);
      const dy = Math.max(r - y, y - (size - 1 - r), 0);
      const inside = dx * dx + dy * dy <= r * r;
      const line = [0.32, 0.5, 0.68].some((f, i) => Math.abs(y - size * f) < size * 0.045 && x > size * 0.22 && x < size * (i === 2 ? 0.6 : 0.78));
      const i = (y * size + x) * 4;
      if (!inside) continue;
      [px[i], px[i + 1], px[i + 2], px[i + 3]] = line ? [255, 255, 255, 255] : [31, 111, 235, 255];
    }
  const rows = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) px.copy(rows, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type: string, data: Buffer) => { const t = Buffer.from(type); const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const c = Buffer.alloc(4); c.writeUInt32BE(crc(Buffer.concat([t, data]))); return Buffer.concat([len, t, data, c]); };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}
mkdirSync(join(OUT, "icons"), { recursive: true });
const icons: Record<string, string> = {};
for (const s of [16, 32, 48, 128]) {
  writeFileSync(join(OUT, `icons/icon${s}.png`), png(s));
  icons[String(s)] = `icons/icon${s}.png`;
}

// ---- model libraries (WebGPU WASM): bundled, hash-pinned ---------------------------------------------------------
if (!REMOTE_MODEL_LIBS) {
  const { WEBLLM_CATALOG } = await import("@feltkit-write/inference/webllm");
  const { prebuiltAppConfig } = await import("@mlc-ai/web-llm");
  const lockPath = join(ROOT, "model-libs.lock.json");
  const lock: Record<string, { url: string; sha256: string; bytes: number }> = existsSync(lockPath) ? JSON.parse(readFileSync(lockPath, "utf8")) : {};
  const cacheDir = join(ROOT, "vendor");
  mkdirSync(cacheDir, { recursive: true });
  mkdirSync(join(OUT, "models"), { recursive: true });
  const libs: Record<string, string> = {};
  for (const m of WEBLLM_CATALOG) {
    const entry = prebuiltAppConfig.model_list.find((e: { model_id: string; model_lib: string }) => e.model_id === m.id);
    if (!entry) throw new Error(`${m.id} is not in WebLLM's catalog`);
    const url = entry.model_lib;
    const file = url.split("/").pop()!;
    const cached = join(cacheDir, file);
    if (!existsSync(cached)) {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`Downloading ${url}: HTTP ${res.status}`);
      writeFileSync(cached, Buffer.from(await res.arrayBuffer()));
    }
    const bytes = readFileSync(cached);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const pinned = lock[m.id];
    if (pinned && (pinned.sha256 !== sha256 || pinned.url !== url)) throw new Error(`${file}: hash or URL differs from model-libs.lock.json; refusing to bundle.`);
    if (!pinned) {
      if (!flag("--update-lock")) throw new Error(`${m.id} has no pinned hash. Re-run with --update-lock after reviewing the source.`);
      lock[m.id] = { url, sha256, bytes: bytes.length };
    }
    cpSync(cached, join(OUT, "models", file));
    libs[m.id] = `models/${file}`;
  }
  writeFileSync(join(OUT, "models/libs.json"), JSON.stringify(libs, null, 2));
  if (flag("--update-lock")) writeFileSync(lockPath, JSON.stringify(lock, null, 2) + "\n");
}

// ---- manifest ------------------------------------------------------------------------------------------------------
const manifest = {
  manifest_version: 3,
  name: "FeltKit Write",
  version: VERSION,
  description: "Local-first writing assistant: spelling, grammar, clarity and tone, checked in your browser. Optional on-device AI.",
  minimum_chrome_version: "119", // scripting.registerContentScripts matchOriginAsFallback
  permissions: ["storage", "offscreen", "scripting", "contextMenus", "activeTab"],
  // No site access at install: the person grants sites one at a time (or all, explicitly).
  optional_host_permissions: ["https://*/*", "http://*/*"],
  ...(flag("--grant-hosts") ? { host_permissions: ["http://*/*", "https://*/*"] } : {}),
  background: { service_worker: "background.js" },
  action: { default_popup: "popup.html", default_title: "FeltKit Write", default_icon: icons },
  options_page: "options.html",
  icons,
  // wasm-unsafe-eval: WebLLM compiles bundled WebGPU kernels (WASM). No remote script, no eval of JavaScript.
  content_security_policy: { extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'" },
};
writeFileSync(join(OUT, "manifest.json"), JSON.stringify(manifest, null, 2));

// ---- validation: refuse what a store review (or our own principles) would refuse ----------------------------------
const problems: string[] = [];
const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : [join(dir, f)]));
for (const f of files(OUT)) {
  if (f.endsWith(".html")) {
    const html = readFileSync(f, "utf8");
    if (/<script(?![^>]*\bsrc=)[^>]*>[^<]+<\/script>/i.test(html)) problems.push(`${f}: inline script`);
    if (/<script[^>]+src=["']https?:/i.test(html)) problems.push(`${f}: remote script`);
    if (/\son[a-z]+=/i.test(html)) problems.push(`${f}: inline event handler`);
  }
  if (f.endsWith(".js")) {
    const js = readFileSync(f, "utf8");
    if (/^\s*import\s[^;]*from\s*["']node:/m.test(js) || /^\s*import\s*["']node:/m.test(js)) problems.push(`${f}: static node: import`);
    if (/import\(\s*["']https?:/.test(js)) problems.push(`${f}: remote import`);
  }
}
if (problems.length) {
  console.error(problems.join("\n"));
  process.exit(1);
}

const sizes = Object.fromEntries(["content.js", "background.js", "host.js", "options.js", "popup.js", "webllm-worker.js"].map((f) => [f, statSync(join(OUT, f)).size]));
const chunkBytes = existsSync(join(OUT, "chunks")) ? readdirSync(join(OUT, "chunks")).reduce((n, f) => n + statSync(join(OUT, "chunks", f)).size, 0) : 0;
void metas;
console.log(JSON.stringify({ out: OUT, test: TEST, ms: Date.now() - t0, bytes: sizes, chunkBytes }, null, 2));
