# Security and privacy

This app's own code holds no credentials, no network clients and no storage. FeltKit and FeltDB own those, and their
guarantees are FeltKit's (`node_modules/@feltdb/feltkit/docs/GUARANTEES.md`, `SECURITY.md`). What this app adds:

| Property | How |
|---|---|
| Checks store no text | Checks are queries; the text is an argument, not a record. Tested: a check leaves no profile record (`tests/writing.test.ts`). |
| Each person's preferences are theirs | Every profile function reads and writes by `ctx.auth.requirePrincipal().id`; tested, including across a restart. |
| Least privilege | Members: `writing.*`, `profile.*`, `feltkit.agent.read/write` (FeltKit needs the last two for model generations). Agents: check, correct and analyze only, with no profile access (tested). Admins: model and credentials. |
| No model without consent | `rewriteWithModel` refuses unless the person turned AI on **and** a model is configured (tested); nothing falls back silently. |
| Model output is a proposal | The person accepts or discards it; a deterministic meaning check warns about lost numbers, names, links and negations. |
| What a model rewrite leaves behind | FeltKit records each generation (provider, model, timings, bounded output; the input as a digest) in FeltDB. This is disclosed in Settings. |
| Validated input | Argument and output schemas on every capability; text capped at 100,000 characters (rewrites at 20,000). |
| No unsafe HTML | React renders all text; there is no `dangerouslySetInnerHTML`. |
| Extension | Generated and verified by FeltKit: `storage` and `sidePanel`, one host permission, `script-src 'self'`, no content scripts, session in `TRUSTED_CONTEXTS` storage. |

Not reviewed: production deployment (TLS, reverse proxy, operator access), which is outside this app (FeltKit
docs/PATH-TO-PRODUCTION.md).
