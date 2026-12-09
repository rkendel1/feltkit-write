# FeltKit Write

A local-first writing assistant, built as a **FeltKit application**. It checks spelling, grammar, punctuation,
clarity, redundancy, conciseness and tone, and proposes fixes that you accept or dismiss. The checks are
deterministic rules and a Hunspell dictionary. A model is used only for tone and voice rewrites, and only when
you turn AI on and an admin has configured a model (a local Ollama or llama.cpp server keeps text on your machine).

**Status: working application, not production-ready.** What is verified, and what is not, is in
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#evidence).

## Run it

Requires Node ≥ 26 (FeltKit's requirement).

```bash
npm install
```

```bash
npx feltkit dev
```

Open http://localhost:3000. In development you are signed in as a dev user. Paste text and the suggestions appear.

| Command | What |
|---|---|
| `npx feltkit dev` | App, functions, AppPort, Studio (Dashboard) and FeltDB, with reload |
| `npx feltkit build` | Backend bundle, schema contract, frontend (`dist/client`) |
| `npx feltkit start` | Run the build |
| `npx feltkit test` | App tests (`tests/writing.test.ts`) and engine tests (`tests/engine`), each test app on its own FeltDB |
| `npx feltkit inspect` | The FeltDB state: collections, functions, capabilities |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run quality` | Detection and false-positive rates on the labelled corpus ([docs/QUALITY.md](docs/QUALITY.md)) |
| `npm run extension` | `feltkit target:browser-extension`: the app as a Chrome side panel ([docs/INSTALL.md](docs/INSTALL.md)) |

### AI rewrites (optional)

```bash
npx feltkit model set --provider ollama --model llama3.2 --endpoint http://localhost:11434/v1
```

Or choose a model in Studio → Models. Then turn on "Use a model for rewrites" in the app's Settings.

## Layout

| Path | What |
|---|---|
| `feltkit/app.ts` | The application: roles, auth, dev users, Intelligence service, the `profiles` collection |
| `feltkit/writing.ts` | Capabilities `writing.check`, `writing.correct`, `writing.analyze`, `writing.rewrite` (queries over the rules); actions `rewriteWithModel` and `aiStatus` (`ctx.model`) |
| `feltkit/profile.ts` | Capabilities `profile.get`, `profile.update`, `dictionary.add`: each person's preferences in FeltDB |
| `feltkit/schemas.ts` | Output contracts AppPort publishes and enforces |
| `shared/engine` | The rules engine: spelling (nspell, vocabulary packs, confusables), grammar, punctuation, style, tone, rewrite prompts and meaning check. No model, no network |
| `shared/profile.ts` | The preference shape and defaults the rules read |
| `src/` | React frontend on `@feltdb/feltkit/react` |
| `tests/` | `feltkit test` suites and the labelled corpus |
| `extension/identity.json` | The stable extension ID FeltKit generated (committed, as FeltKit asks) |
