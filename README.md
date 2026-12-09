# FeltKit Write

A local-first writing assistant for the browser. It checks spelling, grammar, punctuation, clarity,
redundancy, conciseness and tone in text fields as you type, and proposes fixes that you accept or dismiss.
Everything runs on your device. An optional local model (WebLLM, on WebGPU) adds rewriting for tone and
voice; without it, every check and two rewrite goals (fix grammar, make concise) still work.

**Status: working vertical slice, not production-ready.** See [docs/RESULTS.md](docs/RESULTS.md) for
what is verified and what blocks a release.

## Layout

| Path | What |
|---|---|
| `packages/engine` | Deterministic writing engine, tone analysis, rewrite contracts. No model, no network. |
| `packages/profile` | Portable, user-owned writing profile (versioned JSON). |
| `packages/inference` | Provider-independent inference contract, device assessment, WebLLM provider. |
| `packages/capability` | AppPort capabilities (`writing.check`, `.correct`, `.rewrite`, `.tone.adjust`, `.analyze`, `.status`) with permissions and audit. |
| `apps/extension` | Chromium MV3 extension: in-page assistant, settings, model management. |
| `tests/browser` | Playwright tests and benchmarks against real Chromium. |
| `docs/` | [Install](docs/INSTALL.md) · [Architecture](docs/ARCHITECTURE.md) · [Compatibility](docs/COMPATIBILITY.md) · [Security](docs/SECURITY.md) · [Quality](docs/QUALITY.md) · [Results](docs/RESULTS.md) |

## Build and run

Requires Node ≥ 24 (TypeScript is run directly through Node's type stripping).

```bash
npm install
```

```bash
npm run build
```

Load `apps/extension/dist` as an unpacked extension (`chrome://extensions`, Developer mode). The extension
asks for no site access at install: open a page, click the toolbar icon and enable FeltKit Write for that
site.

Every build packages the model libraries (WebAssembly) inside the extension and checks each against the
SHA-256 in `apps/extension/model-libs.lock.json`. A library whose hash differs fails the build. The extension
never downloads executable code; only model weights (data) are downloaded, from Hugging Face, after you click
Download. To inspect the built package (files, hashes, executable code, referenced hosts):

```bash
npm run inspect
```

Adding a model to the catalog needs its library pinned once, after review:

```bash
node apps/extension/scripts/build.ts --update-lock
```

See [docs/INSTALL.md](docs/INSTALL.md) for installing, enabling sites and the optional local model.

## Test

```bash
npm run typecheck
```

```bash
npm test
```

```bash
npm run test:browser
```

```bash
npm run bench
```

```bash
npm run quality
```

```bash
npm run matrix
```

`npm run quality` scores the labeled writing corpus ([docs/QUALITY.md](docs/QUALITY.md)). `npm run matrix`
runs the real-editor compatibility probe and writes `test-results/editors-matrix.md`.

Opt-in, these download a model of 200–270 MB:
- `node tests/browser/ai-runtime.ts [modelId]` runs local AI through the release package and records network
  evidence (online, then offline).
- `node tests/browser/webllm-micro.ts [modelId]` times WebLLM directly (cold vs warm, prefill).

Browser tests use Playwright's Chromium (`playwright` is a pinned dev dependency).
