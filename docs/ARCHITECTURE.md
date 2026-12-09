# FeltKit Write — architecture

FeltKit Write is a writing assistant that runs in the browser. Spelling, grammar, punctuation, clarity,
redundancy, conciseness, tone analysis and two rewrite goals are deterministic and need no model. An
optional on-device model (WebLLM) adds the rewrite goals that need language generation. Nothing is sent
off the device.

## Phase 0 assessment (what existed, what was reused, what was built)

Investigated: `create-feltkit` 0.6.1, `@feltdb/feltkit` 0.6.1, the AppPort packages it pins
(`@appport/core` 1.14.0, `schema` 1.2.2, `server` 1.5.1, `protocol` 1.8.0, `authorization` 1.4.0),
`@feltdb/webllm` 0.26.0 and `@mlc-ai/web-llm` 0.2.89.

| Need | What existed | Decision |
|---|---|---|
| Capability contract, validation, authorization, errors | AppPort (`defineCapability`, `createApplication`, `createServer().handleUnary`, `@appport/schema`, `AppPortError`) | **Reused as is.** Writing capabilities are AppPort capabilities. |
| Transport between extension contexts | AppPort has in-process and HTTP transports, none for `chrome.runtime` | **Small adapter**: `appport` messages carry real AppPort request envelopes; the host calls `server.handleUnary(envelope, {identity, transport})`. Identity comes from the browser's `MessageSender`, never from the message. |
| Cancellation | AppPort's unary client abort only abandons the promise | **`CancellationRegistry`** in the capability package: `appport.cancel` aborts the handler's signal (owner-only). |
| WebLLM loading | `@feltdb/webllm` `WebLLMProvider` | **Reused for its engine factory and catalog knowledge**, wrapped by `WebLLMInferenceProvider` behind a provider-independent `InferenceProvider` contract. Found a bug: `shutdown()` during `initialize()` is a no-op, so a late engine leaks; worked around (late engines are shut down when they arrive). |
| Browser extension target | FeltKit's `target:browser-extension` is a *remote* UI to a deployed instance (no content scripts, bearer session) | **Not suitable** for a local-first in-page assistant. Adopted its precedents: `storage.setAccessLevel(TRUSTED_CONTEXTS)`, its manifest validation rules. |
| Node-only imports | `@feltdb/core` / `@appport/core` import `node:crypto` | Build shim (`randomUUID` → `crypto.randomUUID`), other `node:*` externalized and verified absent from output. |
| Naming | AppPort names must match `^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*)+$` | The proposed `writing.adjust_tone` is invalid; it is **`writing.tone.adjust`**. |

Not used and why: no FeltKit database, server or deployment is involved. The product works without any
service, and adding one would add a network path with no user value.

## Packages and dependencies

```
                    ┌──────────────────────────────┐
                    │ @feltkit-write/profile       │  portable user profile (JSON, versioned)
                    └──────────────▲───────────────┘
                                   │
┌──────────────────────────────────┴───────────────┐
│ @feltkit-write/engine                            │  deterministic rules, tone, rewrite contracts,
│  nspell + dictionary-en (no model, no network)   │  WritingService, TextGenerator interface
└──────────────▲─────────────────────────▲─────────┘
               │                         │ (TextGenerator, optional)
┌──────────────┴──────────────┐  ┌───────┴──────────────────────────────┐
│ @feltkit-write/capability   │  │ @feltkit-write/inference             │
│  AppPort capabilities,      │  │  InferenceProvider contract,         │
│  permissions, audit,        │  │  device assessment, ProviderRegistry │
│  cancellation               │  │  ./webllm → @feltdb/webllm,          │
│  (@appport/* as pinned by   │  │             @mlc-ai/web-llm          │
│   FeltKit)                  │  └───────▲──────────────────────────────┘
└──────────────▲──────────────┘          │ dynamic import, only when AI is on
               │                         │
┌──────────────┴─────────────────────────┴──────────────────────────────┐
│ apps/extension (Chromium MV3)                                         │
│                                                                       │
│  content.js (per granted site)   background.js (service worker)       │
│   UI only: underlines, cards,     permissions, content-script         │
│   panel; AppPort client           registration, settings, menus       │
│        │ chrome.runtime                   │                           │
│        ▼                                  ▼                           │
│  host.html (offscreen document) — AppPort server, engine, profile,    │
│   identity from MessageSender, audit, model management                │
│        │ Web Worker                                                   │
│        ▼                                                              │
│  webllm-worker.js — model execution on WebGPU (only if loaded)        │
│                                                                       │
│  options.html (settings, models, profile, privacy) · popup.html       │
└───────────────────────────────────────────────────────────────────────┘
```

The engine has no dependency on inference, AppPort or the browser. Inference depends on the engine only
for the `TextGenerator` shape. The extension is the only package that knows about Chrome.

## Contracts

### Suggestion (engine)

`{ id, category, kind: correction|rewrite|observation, original, replacement|null, alternatives[],
explanation, confidence?, range?, requiresApproval, provenance: { origin: deterministic|ai, engine,
engineVersion, rule?, provider?, model? } }`.
Categories: spelling, grammar, punctuation, clarity, redundancy, conciseness, tone, terminology.
Every suggestion requires approval; nothing is applied by the engine.

### WritingEngine / Rewriter / TextGenerator (engine)

Engines are pluggable (`check(request, signal)`), results from several engines are merged. Rewriters
produce `RewriteResult { original, rewritten, goal, unchanged, meaning: { preserved, warnings },
requiresApproval: true, provenance, durationMs }`. Deterministic rewriters cover `fix-grammar` and
`concise`; `createAIRewriter` covers every goal given a `TextGenerator`. A meaning check (numbers, names,
negations, URLs) warns when a rewrite may have changed meaning.

### InferenceProvider (inference)

`describe()`, `assess()`, `models()`, `status()` / `onStatus()`, `load(modelId, {signal})`,
`generate(messages, {signal, maxTokens, temperature})`, `cancel()`, `unload()`, `cacheInfo()`,
`deleteCached()`. States: `unsupported | idle | downloading | initializing | ready | generating | error`.
`ProviderRegistry` holds providers, enforces the local/remote policy (`allowRemote` is off and no remote
provider exists) and unloads the previous provider on switch.

Generation is streamed. Each result reports time to first token, chunk count and decode rate, so the numbers in
RESULTS.md come from the product's own path. Generations are serialized because the engine is not reentrant.
Cancellation and timeouts behave as follows:

- The caller is released immediately.
- The engine is asked to interrupt. WebLLM can stop only between steps, and on a slow GPU a single prefill step
  can take minutes.
- Until the engine actually stops, status stays `generating`, and new requests fail at once with `BUSY`
  ("still stopping a cancelled request") instead of waiting invisibly in the queue.
- `unload()` always works: it terminates the worker if the engine does not shut down within 2 s.

**Code vs data.** Model libraries (the compiled WebGPU kernels, WebAssembly) are code. They are part of the
extension package and pinned by SHA-256 in `apps/extension/model-libs.lock.json`. The host rewrites every
catalog entry's `model_lib` to the packaged file and refuses models that have none. Weights and model
configuration are data, downloaded from Hugging Face only after the person confirms.

### AppPort capabilities (capability)

| Capability | Effect | Permission |
|---|---|---|
| `writing.check` | observation | `writing.check` |
| `writing.correct` | observation | `writing.correct` |
| `writing.rewrite` | observation | `writing.rewrite` (+ `writing.ai` for model goals) |
| `writing.tone.adjust` | observation | `writing.rewrite` (+ `writing.ai`) |
| `writing.analyze` | observation | `writing.analyze` |
| `writing.status` | observation | `writing.check` |

All are `observation`: they return proposals and never change the caller's text. Model use requires the
person's AI switch, the caller's `writing.ai` grant and a provider whose locality the policy allows.
Limits: 20,000 characters per check, 4,000 per rewrite. Audit records hold capability, caller, outcome,
duration and sizes — never text.

Extension-only capabilities (permission `writing.admin`, Settings page only):
`writing.models.status|load|cancel|unload|delete`, `writing.audit.list`, `writing.host.metrics`.

Callers and what they get (derived in the host from `MessageSender`):

| Caller | Permissions |
|---|---|
| Settings page (`options.html`) | check, correct, rewrite, analyze, + ai if on, + admin |
| Popup | check, analyze |
| Content script on a granted site | check, correct, rewrite, analyze, + ai if on; none if the site is paused or the assistant is off |
| Anything else | refused |

### WritingProfile (profile)

`{ format: "feltkit-write.profile", version: 1, name, updatedAt, preferences: { tone, formality,
maxSentenceWords, acceptedWords, phrasesToAvoid, preferredTerms, contractions, passiveVoice, notes },
inferred: [{ key, value, status: proposed|accepted|rejected, source }] }`. Only accepted inferred values
reach a model prompt. Import validates and drops unknown keys (256 KB cap). The profile contains no
writing samples.

## Editing a page's field

The content script never sets `innerHTML` and never edits without a click. To apply a change it:

1. checks that the span still holds the text the suggestion was made for (otherwise: stale, re-check);
2. selects the span and notifies the editor (`selectionchange`);
3. offers the edit as a cancelable `beforeinput` event — editors that own their model (Slate, Lexical,
   ProseMirror) apply it themselves; otherwise uses `execCommand("insertText")`, which joins the page's
   undo stack and fires `input` for frameworks;
4. waits for the editor to settle and verifies the field holds exactly the expected text; a batch stops
   at the first edit that does not land, and the person is told;
5. restores the caret, mapped through the change.
