/**
 * Inspects a built extension package (the directory or the files that would be zipped), not the build log:
 *   - every file with size, SHA-256 and detected kind (by content, not extension);
 *   - executable code: JS files, standalone WASM, WASM embedded in JS (raw or base64);
 *   - remote URLs referenced from shipped code and pages, grouped by host;
 *   - code-loading sites (dynamic import, importScripts, eval/new Function, WebAssembly compile, workers, script tags);
 *   - the manifest's CSP and permissions;
 *   - packaged model libraries against apps/extension/model-libs.lock.json.
 *
 * Usage: node apps/extension/scripts/inspect-package.ts [dist-dir] [--json out.json] [--md out.md]
 * Exit code 1 if the package can load code it does not contain (remote script-src, remote import/importScripts
 * targets, or a model library whose hash does not match the lock).
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const dist = args[0] && !args[0].startsWith("--") ? args[0] : join(here, "..", "dist");

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

const kindOf = (buf: Buffer, path: string): string => {
  if (buf.subarray(0, 4).equals(Buffer.from([0, 0x61, 0x73, 0x6d]))) return "wasm";
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (/\.m?js$/.test(path)) return "javascript";
  if (/\.html?$/.test(path)) return "html";
  if (/\.css$/.test(path)) return "css";
  if (/\.json$/.test(path)) return "json";
  if (/\.(txt|aff|dic)$|LICENSE$/.test(path)) return "text";
  return "binary";
};

const SITES: [string, RegExp][] = [
  ["dynamic import()", /\bimport\s*\(/g],
  ["importScripts()", /\bimportScripts\s*\(/g],
  ["eval()", /(?<![.\w])eval\s*\(/g],
  ["new Function()", /\bnew\s+Function\s*\(/g],
  ["WebAssembly.instantiate/compile", /WebAssembly\.(?:instantiate|instantiateStreaming|compile|compileStreaming|Module)\b/g],
  ["new Worker()", /\bnew\s+(?:Shared)?Worker\s*\(/g],
  ["script element", /createElement\(\s*["'`]script["'`]\s*\)/g],
  ["fetch()", /\bfetch\s*\(/g],
];

const files = walk(dist).sort();
const inventory = files.map((p) => {
  const buf = readFileSync(p);
  return { path: relative(dist, p), bytes: buf.length, sha256: createHash("sha256").update(buf).digest("hex"), kind: kindOf(buf, p) };
});

const urlHosts: Record<string, { count: number; files: string[]; examples: string[] }> = {};
const codeSites: Record<string, Record<string, number>> = {};
const embeddedWasm: Record<string, { base64: number; raw: number }> = {};
const remoteImports: string[] = [];
for (const f of inventory) {
  if (f.kind !== "javascript" && f.kind !== "html") continue;
  const text = readFileSync(join(dist, f.path), "utf8");
  for (const m of text.matchAll(/https?:\/\/[A-Za-z0-9.-]+(?::\d+)?[^\s"'`)<>\\]*/g)) {
    const url = m[0];
    const host = new URL(url).host;
    const h = (urlHosts[host] ??= { count: 0, files: [], examples: [] });
    h.count++;
    if (!h.files.includes(f.path)) h.files.push(f.path);
    if (h.examples.length < 3 && !h.examples.includes(url)) h.examples.push(url.slice(0, 120));
  }
  for (const [name, re] of SITES) {
    const n = [...text.matchAll(re)].length;
    if (n) (codeSites[f.path] ??= {})[name] = n;
  }
  // Literal remote targets of code loaders: import("https://…"), importScripts("https://…"), <script src="https://…">.
  for (const m of text.matchAll(/(?:import\s*\(|importScripts\s*\(|<script[^>]*src=)\s*["'`](https?:\/\/[^"'`]+)/g)) remoteImports.push(`${f.path}: ${m[1]}`);
  const b64 = [...text.matchAll(/AGFzbQ/g)].length;
  const raw = text.includes("\0asm") ? 1 : 0;
  if (b64 || raw) embeddedWasm[f.path] = { base64: b64, raw };
}

const manifest = JSON.parse(readFileSync(join(dist, "manifest.json"), "utf8"));
const csp: string = manifest.content_security_policy?.extension_pages ?? "(default)";
const scriptSrc = /script-src([^;]*)/.exec(csp)?.[1]?.trim().split(/\s+/) ?? [];
const remoteScriptSrc = scriptSrc.filter((s) => /^https?:|^\*|^data:|^blob:/.test(s));

// Packaged model libraries against the lock.
const lock = JSON.parse(readFileSync(join(here, "..", "model-libs.lock.json"), "utf8")) as { libraries: Record<string, { url: string; sha256: string; bytes: number; file?: string }> } | Record<string, { url: string; sha256: string; bytes: number }>;
const lockEntries = ("libraries" in lock ? lock.libraries : lock) as Record<string, { url: string; sha256: string; bytes: number }>;
const lockByHash = new Map(Object.values(lockEntries).map((e) => [e.sha256, e]));
const wasmFiles = inventory.filter((f) => f.kind === "wasm");
const unlockedWasm = wasmFiles.filter((f) => !lockByHash.has(f.sha256)).map((f) => f.path);

const totals = {
  files: inventory.length,
  bytes: inventory.reduce((n, f) => n + f.bytes, 0),
  byKind: inventory.reduce<Record<string, { files: number; bytes: number }>>((acc, f) => {
    const k = (acc[f.kind] ??= { files: 0, bytes: 0 });
    k.files++;
    k.bytes += f.bytes;
    return acc;
  }, {}),
};

const report = {
  dist,
  manifest: { version: manifest.version, permissions: manifest.permissions ?? [], optionalHostPermissions: manifest.optional_host_permissions ?? [], hostPermissions: manifest.host_permissions ?? [], csp, remoteScriptSrc },
  totals,
  executable: {
    javascript: inventory.filter((f) => f.kind === "javascript").map((f) => f.path),
    wasm: wasmFiles.map((f) => f.path),
    embeddedWasm,
    unlockedWasm,
  },
  remoteImports,
  urlHosts,
  codeSites,
  files: inventory,
};

const failures = [
  ...remoteScriptSrc.map((s) => `CSP allows remote script source ${s}`),
  ...remoteImports.map((s) => `remote code import ${s}`),
  ...unlockedWasm.map((p) => `WASM file not in model-libs.lock.json: ${p}`),
];

const kb = (n: number) => `${(n / 1024).toFixed(1)} KiB`;
const md = [
  `# Package inspection: ${relative(process.cwd(), dist) || dist}`,
  "",
  `Version ${manifest.version}. ${totals.files} files, ${(totals.bytes / 1048576).toFixed(1)} MiB.`,
  "",
  "## Manifest",
  `- permissions: ${report.manifest.permissions.join(", ") || "none"}`,
  `- host_permissions: ${report.manifest.hostPermissions.join(", ") || "none"}; optional: ${report.manifest.optionalHostPermissions.join(", ") || "none"}`,
  `- extension_pages CSP: \`${csp}\` (remote script sources: ${remoteScriptSrc.length ? remoteScriptSrc.join(", ") : "none"})`,
  "",
  "## Executable code in the package",
  `- JavaScript: ${report.executable.javascript.join(", ")}`,
  `- WebAssembly files: ${wasmFiles.length} (${wasmFiles.filter((f) => lockByHash.has(f.sha256)).length} match model-libs.lock.json by SHA-256)`,
  `- WebAssembly embedded in JS: ${Object.entries(embeddedWasm).map(([p, e]) => `${p} (${e.base64} base64, ${e.raw} raw)`).join("; ") || "none"}`,
  `- Literal remote code imports: ${remoteImports.length ? remoteImports.join("; ") : "none"}`,
  "",
  "## Code-loading sites (static scan; counts per file)",
  "| File | Sites |",
  "|---|---|",
  ...Object.entries(codeSites).map(([p, s]) => `| ${p} | ${Object.entries(s).map(([k, v]) => `${k} ×${v}`).join(", ")} |`),
  "",
  "## Remote hosts referenced in shipped code (static; references are not requests)",
  "| Host | Refs | Files | Example |",
  "|---|---|---|---|",
  ...Object.entries(urlHosts)
    .sort((a, b) => b[1].count - a[1].count)
    .map(([h, v]) => `| ${h} | ${v.count} | ${v.files.join(", ")} | ${v.examples[0]?.replace(/\|/g, "\\|")} |`),
  "",
  "## Files",
  "| Path | Kind | Size | SHA-256 |",
  "|---|---|---|---|",
  ...inventory.map((f) => `| ${f.path} | ${f.kind} | ${kb(f.bytes)} | \`${f.sha256.slice(0, 16)}…\` |`),
  "",
  `## Result: ${failures.length ? "FAIL" : "PASS"}`,
  ...(failures.length ? failures.map((f) => `- ${f}`) : ["- No remote script sources, no literal remote code imports, every WASM file is pinned in the lock."]),
  "",
].join("\n");

const jsonOut = flag("--json");
const mdOut = flag("--md");
if (jsonOut) writeFileSync(jsonOut, JSON.stringify(report, null, 2));
if (mdOut) writeFileSync(mdOut, md);
if (!jsonOut && !mdOut) console.log(md);
else console.log(`${failures.length ? "FAIL" : "PASS"}: ${totals.files} files, ${(totals.bytes / 1048576).toFixed(1)} MiB, ${wasmFiles.length} wasm, ${Object.keys(urlHosts).length} referenced hosts`);
process.exitCode = failures.length ? 1 : 0;
