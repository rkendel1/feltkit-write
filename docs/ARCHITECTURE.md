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
| Browser extension | `feltkit target:browser-extension` (side panel) |
| Spelling, grammar, punctuation, style, tone rules; rewrite prompts; meaning check | **This repo**: `shared/engine` |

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

- **No underlines inside other sites' editors.** FeltKit's extension target generates a side panel, popup or tab.
  It has no content scripts ("nothing runs inside web pages", FeltKit docs/EXTENSION-HOSTS.md). The earlier
  in-page integration (Quill, CKEditor 5, TinyMCE, ProseMirror, textarea and contenteditable adapters) was custom
  extension code outside FeltKit and was removed. It is in git history before this change. Bringing it back
  needs either a content-script surface in FeltKit's extension target or a separate extension that calls this
  app's capabilities (`POST /appport` with a session). Either is a decision for the owner.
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

Not verified:
- a real model (Ollama, llama.cpp or a hosted provider): only the loopback fixture was used;
- `feltkit deploy` or a production environment;
- account sign-up and sign-in (dev users only);
- Chrome Web Store submission;
- browsers other than Chromium.
