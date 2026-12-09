# Writing-quality corpus

Hand-written and hand-labeled for FeltKit Write's own evaluation. It is not an external benchmark: the
sentences were written to resemble everyday business, technical, email and casual writing, including names,
product terms, contractions and informal language.

Each entry: `{ "id", "category", "text", "errors": [{ "span", "fix", "nth"? }] }`.

- `errors` lists every real mistake a careful editor would correct (spelling, grammar, punctuation), whether
  or not FeltKit Write can detect it. An empty list means the text is correct as written; informal but valid
  usage ("gonna", "btw") is correct.
- `span` is the exact text of the mistake (the `nth` occurrence, default 0) and `fix` its correction.

`dev.json` is used while tuning the engine. `holdout.json` is only scored, never tuned against.
Run `node packages/engine/test/quality.ts` for the report.
