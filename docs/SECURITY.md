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
  is required by WebLLM's WASM runtime. The build fails on inline scripts, inline event handlers, remote
  script URLs, remote `import()` and static `node:` imports.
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
| 1 | High (store blocker) | WebLLM loads model libraries (WASM) from `raw.githubusercontent.com` at run time. Chrome Web Store policy forbids remotely hosted code. | Build supports `--vendor-model-libs` (download, SHA-256 lock, rewrite to packaged URLs). The checked-in release build does **not** vendor yet. Must be done before any store submission. |
| 2 | Medium (fixed) | Settings runs in a tab, so a `!sender.tab` check refused the Settings page; a looser fix could have let tabs claim extension identity. | Fixed: origin + URL check. Tested. |
| 3 | Medium (fixed) | Edits applied through `execCommand` are invisible to editors that read `beforeinput` (Slate): the editor reverted fixes and lost later typing. Lexical applied edits at a stale caret (text corruption). | Fixed and verified on the live sites; verification after every edit added. |
| 4 | Low | `@feltdb/webllm` `shutdown()` during `initialize()` is a no-op, leaking the late engine. | Worked around in `WebLLMInferenceProvider`; should be fixed upstream. |
| 5 | Low | AppPort validates input before authorization, so an unauthorized caller learns `INVALID_INPUT` vs `FORBIDDEN`. | Upstream behavior; only extension contexts can call, so exposure is nil here. |
| 6 | Low | AppPort clamps capability timeouts to `maxTimeoutMs` (120 s default) silently; rewrites declared 180 s. | Fixed by setting `maxTimeoutMs: 180_000` on the application. |
| 7 | Info | `"scripting"` + `"activeTab"` permissions are used only for injecting into an already-open tab when the person enables a site from the popup. | Kept; required for that flow. |
| 8 | Info | Model weights in browser cache are readable by anyone with access to the browser profile, like any site data. They contain no user content. | Documented. |

Not done: a third-party review, fuzzing of the message handlers, and a review of the ~6 MB WebLLM bundle.
