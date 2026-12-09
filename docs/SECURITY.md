# Security and privacy review

Scope: the Chromium extension (`apps/extension`) and the packages it ships. Reviewed against the
requirements: no remote transmission by default, no telemetry with content, no training collection,
explicit permissions, secure messaging, minimal page access, no arbitrary script execution, no unsafe HTML,
no automatic submission, separation of page content and extension UI, explicit opt-in for anything remote.

## What is verified by tests

| Property | Evidence |
|---|---|
| Typing and checking make no outbound connection | `extension.test.ts`: all browser traffic goes through a recording proxy; with the extension the outbound hosts are exactly those of the same browser with no extension (Chromium's own `accounts.google.com`, `redirector.gvt1.com`). No request URL or body contains the typed text. |
| Works offline | `extension.test.ts`: checks complete with the context offline. |
| No site access at install | `extension.test.ts`: release manifest has no `host_permissions`; no content script registered; nothing injected into a page. |
| Pages cannot reach the extension | No `externally_connectable`, no `web_accessible_resources`; `chrome.runtime` is absent in page scripts (tested). |
| Callers get only their grants | Popup is refused `writing.models.load`, `writing.rewrite`, `writing.audit.list` (FORBIDDEN, tested). Paused sites and the global off switch return no permissions (tested). |
| Nothing is edited without a click | Every field test asserts the text is unchanged after checking; rewrites are proposals until "Replace" (tested). |
| Edits that do not land are not compounded | A misapplying editor fixture: one failed edit, zero further edits, the person is told (tested). |
| Stored data holds no writing | "Ignore everywhere" stores a rule fingerprint (`rule:word`), and the test asserts the sentence is not in settings. The profile contains preferences only. |
| No model code without AI | With AI off the host's provider is `null`: the WebLLM module was never imported (tested). |
| No remotely hosted code | `inspect-package.ts` on the release package: CSP has no remote script source, there are no literal remote imports, and every WASM file matches `model-libs.lock.json` by SHA-256. Runtime (`ai-runtime.ts`, Chromium NetLog of every context, behind a proxy allowing only Hugging Face): the only hosts contacted for the model were `huggingface.co` and `us.aws.cdn.hf.co`, fetching JSON and `.bin` files (weights and config). No `.js`/`.wasm`/`.mjs` was fetched remotely, and `raw.githubusercontent.com` was never contacted. Chromium's own `accounts.google.com` attempts were refused and also occur without the extension. |
| Offline after caching | Same run, relaunched behind a proxy that refuses every connection: the cached model loaded in 2.2 s and deterministic checks worked. |

## Design controls (reviewed in code, not separately tested)

- **Identity** comes from the browser's `MessageSender` (origin, URL, tab), never from message content.
  Extension pages are recognized by extension origin + page URL (a page cannot claim either). Content
  scripts get `page:<origin>`. Cancels are honored only from the context that sent the request.
- **Storage** is `TRUSTED_CONTEXTS` only: content scripts cannot read settings, the profile or the audit log.
  Content scripts change settings only through two narrow messages (`user.ignore`, `user.accept-word`),
  length-capped.
- **Page UI** lives in a closed shadow root (open only in test builds). All text is set with `textContent`;
  there is no `innerHTML` anywhere in the content script. The overlay never covers or replaces page
  elements.
- **CSP** for extension pages: `script-src 'self' 'wasm-unsafe-eval'; object-src 'self'`. `wasm-unsafe-eval`
  is required to compile WebAssembly at all (WebLLM's tokenizer, grammar engine and model libraries). The build fails on inline scripts, inline event handlers, remote
  script URLs, remote `import()` and static `node:` imports.
- **Executable code inventory** (release package, from `inspect-package.ts` and a review of each loading site):
  - JavaScript: the extension's own bundles. Dynamic `import()` targets are local chunks only (`chunks/lib-*.js`,
    `chunks/webllm-*.js`).
  - Workers: `webllm-worker.js`, loaded via `chrome.runtime.getURL`. `@feltdb/webllm` also contains a default
    `new Worker("./worker.js")` fallback that the host never uses (it always passes its own worker). That file
    is not in the package, so the fallback could not load remote code anyway.
  - WebAssembly:
    - two modules embedded as base64 in the WebLLM chunk (tokenizer and grammar runtime);
    - the packaged model libraries `models/*.wasm`, each pinned by SHA-256 in `apps/extension/model-libs.lock.json`
      and checked at build time.
  - The FeltDB WASM loader that `@feltdb/core` imports dynamically is replaced by a stub that throws.
  - Without `--dev-remote-model-libs` (which is not a release build), the host refuses any model whose library is
    not packaged.
  - Static references to `huggingface.co` (the WebLLM model catalog) and one to `raw.githubusercontent.com`
    (WebLLM's default library prefix) remain in the bundle as strings. The host overrides every model's
    library URL. The runtime capture confirms neither reference leads to a code download.
- **Network**: the host fetches only its own packaged files (`chrome.runtime.getURL`). Model weights are
  downloaded from huggingface.co only after the person clicks Download and confirms a dialog that names
  the size and host. No remote inference provider exists; the registry refuses remote providers unless
  `allowRemote`, which is `false` and has no UI.
- **Prompt injection**: user text is delimited and the system prompt instructs the model to treat it as data.
  Model output is cleaned (no added preamble or quotes), passed through the meaning check and is only
  ever a proposal. A model cannot trigger any action.
- **Audit log** is off by default; when on it records capability, caller, outcome, duration and sizes, never
  text.
- **Limits**: 20,000 characters per check and 4,000 per rewrite, enforced by the capability schema.

## Findings

| # | Severity | Finding | Status |
|---|---|---|---|
| 1 | High (fixed) | WebLLM loaded model libraries (WASM) from `raw.githubusercontent.com` (a mutable `main` branch) at run time. | Fixed: libraries are packaged and SHA-256-pinned; unpackaged models are refused. Verified statically (package inspection) and at run time (NetLog). |
| 2 | Medium (fixed) | Settings runs in a tab, so a `!sender.tab` check refused the Settings page; a looser fix could have let tabs claim extension identity. | Fixed: origin + URL check. Tested. |
| 3 | Medium (fixed) | Edits applied through `execCommand` are invisible to editors that read `beforeinput` (Slate): the editor reverted fixes and lost later typing. Lexical applied edits at a stale caret (text corruption). | Fixed and verified on the live sites; verification after every edit added. |
| 4 | Low | `@feltdb/webllm` `shutdown()` during `initialize()` is a no-op, leaking the late engine. | Worked around in `WebLLMInferenceProvider`; should be fixed upstream. |
| 5 | Low | AppPort validates input before authorization, so an unauthorized caller learns `INVALID_INPUT` vs `FORBIDDEN`. | Upstream behavior; only extension contexts can call, so exposure is nil here. |
| 6 | Low | AppPort clamps capability timeouts to `maxTimeoutMs` (120 s default) silently; rewrites declared 180 s. | Fixed by setting `maxTimeoutMs: 180_000` on the application. |
| 7 | Info | `"scripting"` + `"activeTab"` permissions are used only for injecting into an already-open tab when the person enables a site from the popup. | Kept; required for that flow. |
| 8 | Info | Model weights in browser cache are readable by anyone with access to the browser profile, like any site data. They contain no user content. | Documented. |

| 9 | Medium (fixed) | A cancelled or timed-out generation kept the caller and the serialized queue waiting until WebLLM finished its current step. On a software GPU that is minutes, and every later request failed. | Fixed: the caller is released at once, status stays "generating" until the engine stops, and new requests fail fast with a "busy" reason. Unit-tested with an engine whose step ignores interrupts. |
| 10 | Low | Engine errors surfaced as an opaque "The writing engine failed." | Fixed: a safe reason and the engine's technical message (truncated, never user text) are in the error details. |
| 11 | Low (upstream) | WebLLM 0.2.89 `engine.unload()` can throw "Tokenizer instance already deleted" (double dispose). | The host bounds shutdown to 2 s, catches errors and terminates the worker. Reported here; not fixed upstream. |

| 12 | Medium (design change, reviewed) | Frame support: the content script now runs in all frames of granted origins and in about:blank/srcdoc frames they create. | Identity comes only from the browser (`sender.origin`, `shared/sender.ts`). An about:blank/srcdoc frame speaks for the origin that created it; opaque-origin frames (data:, blob:, sandboxed) are refused. A cross-origin frame gets the script only if its own origin was granted. Host and service worker share one rule. Tested with same-origin and srcdoc frames and TinyMCE classic; a hostile cross-origin frame was not tested. |

## Chrome Web Store readiness (checked against the published policies, 2026-12-09)

Sources: developer.chrome.com pages on MV3 requirements, remotely hosted code, program policies, publishing,
the user data FAQ and use of permissions.

| Requirement | Status |
|---|---|
| No remotely hosted code ("JavaScript and WASM"; data such as JSON is not code) | **Met** by the package and the runtime evidence above. |
| External resources "must not contain any logic" | **Open question.** Model weights are data (tensors), but a reviewer could see them differently. Raise it with the Web Store team before submitting. |
| Package ≤ 2 GB | Met (about 49 MB with seven model libraries). |
| Narrowest permissions; optional permissions also count | Met in design: no host permissions at install, site access is optional and per site. `scripting` and `activeTab` need written justification. |
| Privacy policy (required even when data stays on the device) | **Missing.** No privacy policy exists yet. |
| Prominent in-product disclosure of data handling, before collection | Partial. Settings explain local processing and the model download dialog names the host and size. This has not been reviewed against the policy wording. |
| Limited Use statement on the developer's website | **Missing.** |
| Single purpose | Plausible ("check and improve writing in text fields"). This needs a reviewer's judgment. |
| No obfuscation (minification allowed) | Met. The release bundles are minified but not obfuscated, and legal comments are kept. |

**Verdict: not ready for submission.** It needs a privacy policy, a Limited Use statement, permission
justifications and an answer on model weights. Nothing here claims store compliance.

Not done: a third-party review, fuzzing of the message handlers, and a line-by-line review of the ~6 MB WebLLM
bundle. The inspection above is a static scan plus a runtime capture, not an audit.
