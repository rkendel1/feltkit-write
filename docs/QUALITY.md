# Writing quality

How well the deterministic checker (spelling, grammar, punctuation) does on labeled text, and what changed
in this phase. The scores come from `node packages/engine/test/quality.ts [dev|holdout|all] --verbose` and are
enforced by `packages/engine/test/quality.test.ts`.

## The corpus, and how far to trust it

- **dev**: 106 texts (64 correct as written), 43 labeled errors. **holdout**: 70 texts (45 correct), 26 errors.
- The categories are business, technical, email, casual, names/organizations, product terms, contractions and
  informal language ("gonna", "btw", "lol" are labeled correct).
- The rules were tuned on **dev** only. **holdout** was scored once after tuning (first-run numbers below).
  The only change made after seeing holdout results fixes a defect that applied everywhere: apostrophe
  candidates were compared with the apostrophe stripped, which turned "Thank's" into "T'hank's".
- **Disclosure:** one author wrote both sets, the rules and the vocabulary packs, so holdout is not blind.
  Treat the holdout numbers as an optimistic estimate. An independent, externally sourced corpus is the most
  valuable next step for quality (see "Not done").
- **Scoring:** an error counts as detected when a suggestion overlaps its span. A fix counts as correct only if
  applying the top suggestion gives exactly the labeled fix. A false positive is any suggestion that offers a
  replacement and meets the default confidence threshold (0.6) without overlapping a labeled error. Scoring
  goes through `WritingService`, so the merged output is what callers actually receive.

## Results

| Set | Precision | Recall | Top-1 fix rate | False positives per 100 correct texts |
|---|---|---|---|---|
| dev, before | 0.674 | 0.721 | 0.698 | 23.4 |
| dev, after (tuned on) | 1.000 | 1.000 | 1.000 | 0 |
| holdout, before | 0.667 | 0.846 | 0.769 | 24.4 |
| holdout, after (first run) | 0.958 | 0.885 | 0.808 | 2.2 |
| holdout, after the apostrophe defect fix | 0.958 | 0.885 | 0.846 | 2.2 |

The dev result shows the rules cover the cases they were written for, not that the checker is perfect.
The holdout result is the evidence that the change generalized. Precision went from 0.67 to 0.96 and false
positives fell about tenfold, while recall rose slightly.

### What still fails on holdout

| Text | Problem | Why |
|---|---|---|
| "Sales hit there target" | missed there→their | The their/there rule fixes only the unambiguous direction ("their is", "see you their"). "there" before a noun needs part-of-speech information the engine lacks. |
| "let me no if" | missed no→know | A real-word error. There is no rule for it, and a general one needs a language model or n-gram statistics. |
| "authentification" | missed | Beyond the edit distance the candidate search covers. |
| "garantee" | wrong fix: "grantee" instead of "guarantee" | Both candidates cost the same, and the ranking has no word-frequency data to break the tie. |
| "I've cc'd Ana" | false positive on "cc'd" | Abbreviation plus contraction. |

## What changed

**Spelling** (`packages/engine/src/rules/spelling.ts`, `src/vocabulary.ts`):

- **Vocabulary packs.** Business ("onboarded", "learnings", "roadmap"), technical ("async", "linter", "rebase",
  "env") and informal ("btw", "lol", "tbh"). Each pack lists real words of its domain that Hunspell en_US
  lacks; they are not a way to hide unknown words. The profile chooses which packs apply
  (`preferences.vocabularies`, default: all three).
- **Inflections.** "learnings" is "learning" + s. The check refuses forms that are classic misspellings
  ("begining", "makeing", "flys").
- **Ranking.** Candidates are one edit away (deletion, swap, substitution, insertion, apostrophe) and are scored
  with a typo model:
  - cheap: swapped letters, doubled or undoubled letters, vowel slips, neighbouring keys;
  - expensive: changing the first or last letter;
  - a candidate that appears elsewhere in the same text gets a bonus.

  Confidence depends on how close the best candidate is and how far ahead of the next one.
- **Unknown words vs misspellings.** A word with no close candidate is reported as unknown and offered for the
  dictionary, not "corrected". The same applies to a word used consistently in the text, and to a capitalized
  word that looks like a name. Mid-sentence capitalized unknowns (likely names) are never searched.
- **British spellings** ("colour", "organised", "travelling", "centre") are recognized as spellings, not typos.
  They are mentioned at 0.4 confidence, below the default threshold, with the American form.
- **Compounds of two dictionary words** ("rollout", "checkout") are accepted unless they are a near miss of a
  real word ("forcast" is for + cast, but "forecast" is one vowel away).
- **Explanations** name the kind of slip: swapped letters, missing letter, doubled letter, apostrophe.

**Grammar** (`packages/engine/src/rules/grammar.ts`):

- **Confusables, only in contexts where the intended word is unambiguous:**
  - then/than after a comparative ("higher then expected");
  - effects/affects as a verb before an object;
  - you're/your and you/your before a possessed noun ("for you're help", "for you patience");
  - weather/whether after verbs like confirm, know, decide;
  - lets/let's at a clause start before a verb;
  - their/there before is/are and as a place;
  - "when ever"/"where ever".

  Regression tests check that correct uses stay unflagged: "weather the storm", "dinner then the movie",
  "you're welcome", "the effects the change had", "the tool lets users", "their team is".
- **Sentence capitals.** Chat abbreviations ("btw") and texts written entirely in lowercase are mentioned below
  the default threshold instead of being flagged.

## Not done

- An externally sourced labeled corpus (for example, a public learner-error dataset with a compatible license)
  for a blind estimate.
- Word-frequency data for ranking (it would fix "garantee"), real-word error detection ("let me no") and
  part-of-speech context for their/there. Each needs data or a model; they are not shortcuts in the rules.
- Domain vocabulary beyond the three built-in packs. Users extend it with their own dictionary, which is
  durable across restarts and portable in the profile.
