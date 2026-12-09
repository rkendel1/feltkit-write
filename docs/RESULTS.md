# Results and release assessment

What was measured on the current branch, and what each finding is worth. All numbers come from runs on this
branch on 2026-12-09. None are estimates.

**Machine:** 4 vCPU Intel Xeon @ 2.1 GHz, 16 GB RAM, Linux 6.18, **no GPU**. **Browser:** Chromium
158.0.8127.88 (Playwright 1.63.0), headless. WebGPU is available only as Chromium's software adapter
(SwiftShader: `isFallback: true`, no shader-f16). Nothing here describes a real GPU.

## Test runs (this build)

| Suite | Command | Result |
|---|---|---|
| Typecheck | `npm run typecheck` | clean |
| Unit (engine, profile, inference, capability, quality corpus) | `npm test` | 46/46 pass |
| Browser: extension (permissions, identity, AI off, WebGPU assessment, settings and dictionary across restart, profile portability, privacy proxy, offline) | `node --test tests/browser/extension.test.ts` | 13/13 pass |
| Browser: fields (textarea, contenteditable, compose, dynamic, shadow DOM, controlled, stale, misapplying editor) | `tests/browser/fields.test.ts` | 15/15 pass |
| Browser: real editors at pinned versions | `tests/browser/editors.test.ts` | 7/7 match the matrix |
| Package inspection (release build) | `npm run inspect` | PASS |

The first full browser run on this build had one failure, which was fixed and the affected suites re-run.
Unknown words were scored below the display threshold, so a person could not add one to their dictionary from
the page. Fix: unknown words without a likely correction are shown, with no replacement. The corpus
false-positive rate did not change.

## Deterministic checking (`npm run bench`)

| Measure | Result |
|---|---|
| Typing latency without / with the extension (median, p95; 282 keystrokes) | 1.3 / 15.8 ms (second run) vs 2.1 / 16.2 ms |
| Long tasks while typing | 0 |
| Page JS heap without / with the extension | 1.6 MB vs 3.6 MB |
| Content script ready after navigation (median, p95) | 38 / 49 ms (second run) |
| Host startup: engine ready, host ready, host heap | 107 ms, 127 ms, 13.1 MB |
| Cold first check | 175 ms |
| Check round trip, median (p95): 20 / 100 / 500 / 2,000 words | 3.9 (6.1) / 4.0 (6.4) / 5.2 (8.4) / 12.3 (19.3) ms |
| Code loaded on every page | 58 KB (`content.js`) |
| Release package | 50.4 MB (48 MiB); 7 model libraries ≈ 42 MB of it; WebLLM chunk 6.2 MB, loaded only by the host when AI is on |

"Second run": the benchmark was run twice in a row on the same build, and these two rows come from the second.
The "warm checks while typing" measure recorded 0 samples in this run (a benchmark defect, not fixed), so typing
cost comes from the latency rows, not from it.

## Writing quality

See [QUALITY.md](QUALITY.md). Holdout before → after: precision 0.67 → 0.96, recall 0.85 → 0.89, false
positives per 100 correct texts 24.4 → 2.2. One author wrote the corpus, the rules and the packs, so holdout
is not blind.

## Local AI (WebLLM) on this machine

| Measure | SmolLM2-360M q4f32, through the release extension (`ai-runtime.ts`) | SmolLM2-135M q0f32, WebLLM direct (`webllm-micro.ts`) |
|---|---|---|
| Download + initialize (first load) | 6.4 s (205.8 MB cached) | 7.1 s |
| Reload from cache | 2.1 s online, 2.2 s offline | — |
| Short correction (fix-grammar) | **no result within 180 s** (timeout) | — |
| Professional, friendly rewrites | **no result within 180 s** | — |
| Meaning-preserving paragraph | **failed after 118 s** (engine error; device loss is the likely cause, not captured in that run) | — |
| Tiny prompt, 8 tokens | — | **no token in 561 s, then the WebGPU device was lost** |
| Cancellation, queued requests | failed: the engine was unusable after the timeouts | — |
| Unload | 7 ms | WebLLM's `unload()` threw "Tokenizer instance already deleted" |
| Memory | Chromium RSS 986 MB before load, 1,362 MB loaded, 976 MB after unload. The GPU process reached about 11 GB RSS (68% of RAM) during generation. | GPU process about 1 GB |
| Host JS heap | 23 MB | — |

**Bottleneck.** The software adapter, not the product: Chromium's GPU process runs WebGPU compute on the CPU,
holding about 1.5 cores at 100% for minutes. Even the 135M model did not produce one token in 9 minutes, and the
device was then lost. This run cannot separate first-use pipeline compilation from execution, because the first
generation never finished. Timeouts were kept: AppPort caps rewrites at 180 s, and the browser runs were not
given longer ones to make a result look possible.

**Product fixes that came out of this:**

- A cancelled or timed-out generation used to hold every later request in the queue. Now:
  - the caller is released at once;
  - while the engine finishes its current step, new requests fail fast as "busy";
  - unload always works.
- A lost GPU device now unloads the model and reports an error that tells the person what to do.
- No model is recommended on a software adapter.

**Model profiles** are defined by fitness and cost per token, not parameter count. "Lightweight" picks the
fewest weight bytes per token (SmolLM2-360M q4 at about 200 MB, ahead of SmolLM2-135M f32 at about 269 MB). They are
**not validated on a GPU**.

| Profile | Model (f16 GPU / no f16) | For |
|---|---|---|
| Lightweight | SmolLM2-360M q4f16 / q4f32 | short corrections |
| Balanced | Qwen2.5-0.5B q4f16 / q4f32 | rewriting at interactive speed (expected) |
| Quality | Qwen2.5-1.5B q4f16 / q4f32 (high-tier GPUs only) | best rewriting in the catalog |

## Remote code and network (P1)

See [SECURITY.md](SECURITY.md#what-is-verified-by-tests):
- **statically**, the package has no remote script sources, no remote imports, and all WASM is pinned;
- **at run time**, only Hugging Face hosts were contacted, for JSON and `.bin` (data) files;
- **offline**, the cached model loads.

## Release assessment

| # | Area | Finding | Classification |
|---|---|---|---|
| 1 | Remote code | Package and runtime load no remote JS/WASM; model libraries pinned by SHA-256 | **Verified** |
| 2 | Offline | Deterministic checks offline; cached model loads offline | **Verified** (inference output offline not shown: no output on this hardware) |
| 3 | Privacy | Typing sends nothing off the device (proxy comparison with a no-extension baseline); no telemetry; storage holds no writing | **Verified** |
| 4 | AI off by default; fully disableable | Off at install; WebLLM never imported while off | **Verified** |
| 5 | Permissions | No host access at install; per-site optional grants; content-script identity from the browser | **Verified** for top frames, same-origin and srcdoc frames; **Untested** for a hostile cross-origin frame |
| 6 | Never corrupt text | Verified edits, stop on first mismatch, every editor in the matrix ends exact | **Verified** for the listed editors; **Untested** elsewhere |
| 7 | Editor compatibility | Quill, CKEditor 5, ProseMirror, iframe textareas Supported; TinyMCE Partially (undo) | **Partially verified** (Lexical, Slate, Draft.js only on live sites; Gmail, Outlook, Slack untested) |
| 8 | User dictionary and profile | Survive restart; export/import across browsers; validated | **Verified** |
| 9 | Writing quality | Holdout precision 0.96, recall 0.89 | **Partially verified** (non-blind corpus written by the same author) |
| 10 | Local AI usefulness | No output on software WebGPU (any model) | **Failed** on this machine; **Untested** on a real GPU |
| 11 | AI robustness | Cancellation, timeouts, busy, device loss handled | **Verified** in unit tests with fake engines; **Partially verified** in the browser (device loss observed, the new handling not re-observed live) |
| 12 | Model profiles | Defined and unit-tested | **Untested** for speed or quality on any GPU |
| 13 | Chrome Web Store | No remote code, size OK; no privacy policy, no Limited Use statement, weights-as-data unconfirmed | **Failed** (not submittable) |
| 14 | Other browsers | Edge, Brave, Firefox, Safari | **Untested** |
| 15 | Benchmark defect | "Warm checks while typing" records no samples | **Failed** (measure not usable) |

**Overall:** dependable as a local, deterministic writing checker on Chromium for the tested surfaces. The
optional AI is not demonstrated to work on any hardware available here. **Not production-ready**, and not ready
for store submission.

## Not verified here, and what it needs

- **Real-GPU inference** (first token, decode rate, memory, profile validation) needs a machine with a GPU:
  run `node tests/browser/ai-runtime.ts <modelId>` and `node tests/browser/webllm-micro.ts <modelId>`.
- **Signed-in webmail and chat editors** (Gmail, Outlook, Slack) need test accounts.
- **Store submission** needs a privacy policy, a Limited Use statement, permission justifications and a question
  to the Web Store team about downloadable model weights.
