# Architecture

FeltKit Write is a FeltKit application. FeltKit provides the platform; this repository holds the product logic:
the writing rules, the capabilities that expose them, and the screens.

| Concern | Provided by |
|---|---|
| Server, functions, reload, build, start, deploy | FeltKit (`feltkit dev/build/start/deploy`) |
| Capabilities, permissions, roles, output contracts | AppPort through FeltKit (`app.query` / `app.mutation` with `capability`, `access`, `returns`) |
| Storage of preferences and the personal dictionary | FeltDB (`profiles` collection), schema enforced by FeltDB |
| Accounts, sessions, dev users | FeltKit auth |
| Model selection, credential custody, generation, streaming, cancellation, evidence | FeltKit `ctx.model` over AppPort Services Intelligence (`feltkit model set`, Studio → Models) |
| Client, live queries, streamed actions | `@feltdb/feltkit/client`, `@feltdb/feltkit/react` |
| Tests on a real FeltDB per test | `feltkit test`, `@feltdb/feltkit/testing` |
| Browser extension | `feltkit target:browser-extension`: side panel, plus page scripts on the sites a person allows (permission, registration, relay of capability calls with the extension's session) |
| Spelling, grammar, punctuation, style, tone rules; rewrite prompts; meaning check | **This repo**: `shared/engine` |
| Finding the field being typed in, underlines, the card, applying a fix in place | **This repo**: `extension/page.ts`, `extension/page/` |

## In the page

FeltKit bundles `extension/page.ts` into the extension. The page script never calls the server itself. It calls
`invoke("writing.check", …)` from `@feltdb/feltkit/extension`; the extension's service worker relays the call with
the extension's session, so the page never holds a token, and the server's capability rules apply as they do for the
side panel. It runs only on the sites the person allowed from the side panel (`pageAccess` in FeltKit), never on the
FeltKit instance itself.

- **Which fields:** textareas and contenteditable editors, with adapters for Quill, CKEditor 5, TinyMCE and
  ProseMirror. Not `<input>` fields (so never passwords), read-only or disabled fields. Gmail: the compose body only
  (not search, recipients or subject). Google Docs is unsupported: it draws text on a canvas.
- **Fixes are applied only on a click**, through the editor's own input path so undo works. If the text changed
  since the check, the fix is not applied.
- **Ignore** is local to the page and forgotten when it reloads. **Add to dictionary** writes to the person's FeltDB
  profile (`dictionary.add`).
- **AI rewrites stay in the side panel.** They are FeltKit actions, and the page relay carries capabilities only.
  The card's AI goals say so; Fix grammar and Make concise are deterministic and work in the page.

## Data

- **Text is never stored by a check.** `writing.check`, `writing.correct`, `writing.analyze` and `writing.rewrite`
  are queries: the text is an argument, and the result goes back to the caller.
- **Preferences** (tone, sentence length, contractions, passive voice, vocabulary packs, phrases, terms, notes,
  the personal dictionary, `aiEnabled`) are one FeltDB record per person, read and changed only by that person.
  `profile.get` is the export; `profile.update` with those fields is the import. FeltKit's schema rejects
  anything that does not match.
- **Model rewrites** run in an action through `ctx.model.generate`. FeltKit records each generation in FeltDB as
  evidence: provider, model, timings and the bounded output. The input is kept as a digest only. That is the
  reason AI is off per person until they turn it on, and the Settings screen says so.

## The model

There is no inference code in this repository. The model is whatever the environment selects:
- an OpenAI-compatible server (Ollama, llama.cpp, vLLM; local keeps text on the machine);
- OpenAI;
- Anthropic.

FeltKit's in-browser WebLLM support is an operator opt-in for Studio's own browser. It is not an application API
(`runtime/browser-inference.d.ts`), so this app does not run a model in the browser.

The rewrite prompt, output cleaning and meaning check are product logic (`shared/engine/rewrite.ts`). The model's
text is always a proposal, and the person accepts or discards it.

## What this version does not do

- **No in-page checking with the FeltKit release this depends on (0.6.1).** It needs FeltKit's page scripts,
  which are in a FeltKit pull request and not released.
- **No on-device WebGPU inference.** See "The model".

## Evidence

Verified in this container (Linux x64, Node 26.15.0, Chromium from Playwright 1.63), on the date of this change:

| What | Result |
|---|---|
| `npx feltkit build` | 9 functions, 7 capabilities, 1 collection compiled to a FeltDB state contract, frontend built |
| `npx feltkit test` | 29 tests pass: 7 app tests through `createTestApp` and the engine and corpus tests |
| `npm run typecheck` | clean |
| `npx feltkit dev` + Chromium (Playwright) | suggestions appear; Apply edits the text; a model rewrite with AI off is refused with the reason; with AI on and `feltkit model set --provider custom` pointed at a loopback OpenAI-compatible **test fixture**, the action streamed a proposal that changed the text only on Accept; no console errors |
| `npx feltkit target:browser-extension` | generated and self-verified; loaded unpacked in Chromium; the side panel signed in to the local instance and returned suggestions |
| `npm run e2e` (FeltKit built from the page-scripts branch) | three runs in a row pass. The extension, loaded in Chromium, registered its page script for the allowed test site only (not the instance). On a local test page it underlined errors in a textarea and a contenteditable field; the card opened, and Apply fixed the text in place ("recieve" → "receive"). Add to dictionary wrote the word to the person's FeltDB profile, and the side panel's Settings showed it; the test then removes it |

Not verified:
- Chrome's own permission prompt: automation cannot press it, so the test grants the test site in a test copy of
  the manifest. The button that asks is in the side panel;
- Gmail, Outlook or Slack signed in. Those adapters are written from their DOM, not checked against a live account;
- Chrome, Edge or Brave as installed by a person (only Playwright's Chromium);
- a real model (Ollama, llama.cpp or a hosted provider): only the loopback fixture was used;
- `feltkit deploy` or a production environment;
- account sign-up and sign-in (dev users only);
- Chrome Web Store submission;
- browsers other than Chromium.
