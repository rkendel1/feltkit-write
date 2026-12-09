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
| `docs/` | [Architecture](docs/ARCHITECTURE.md) · [Compatibility](docs/COMPATIBILITY.md) · [Security](docs/SECURITY.md) · [Results](docs/RESULTS.md) |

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

Release builds that should include model libraries inside the package (required for the Chrome Web Store):

```bash
node apps/extension/scripts/build.ts --vendor-model-libs
```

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

`node tests/browser/bench-ai.ts` downloads a ~200 MB model and measures on-device rewriting (opt-in).

Browser tests use Playwright's Chromium (`playwright` is a pinned dev dependency).
