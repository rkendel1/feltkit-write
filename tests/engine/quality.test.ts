/**
 * Writing-quality regression tests: the labeled corpora (see corpus/README.md) and targeted negatives for the
 * context rules. Thresholds sit just below measured values so a regression fails, not so that tuning passes.
 */
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { createProfile, updatePreferences } from "../../shared/profile.ts";
import { createRulesEngine, WritingService } from "../../shared/engine/index.ts";
import { loadEnglishDictionary } from "../../shared/engine/dictionary-node.ts";
import { evaluate, load } from "./quality.ts";

let service: WritingService;
before(async () => {
  service = new WritingService({ engines: [createRulesEngine({ dictionary: await loadEnglishDictionary() })] });
});
const shown = async (text: string, profile?: ReturnType<typeof createProfile>) =>
  (await service.check({ text, ...(profile ? { profile } : {}) })).suggestions.filter((s) => s.replacement !== null && (s.confidence ?? 0) >= 0.6).map((s) => [s.original, s.replacement]);

test("corpus: dev and holdout precision, recall and false-positive rate stay at measured levels", async () => {
  const dev = await evaluate(load("dev"));
  const holdout = await evaluate(load("holdout"));
  assert.ok(dev.precision >= 0.95 && dev.recall >= 0.95, `dev ${dev.precision}/${dev.recall}`);
  assert.ok(holdout.precision >= 0.9, `holdout precision ${holdout.precision}`);
  assert.ok(holdout.recall >= 0.8, `holdout recall ${holdout.recall}`);
  assert.ok(holdout.falsePositivesPer100Clean <= 5, `holdout FP/100 ${holdout.falsePositivesPer100Clean}`);
});

test("vocabulary packs: domain words are accepted, and only when the profile keeps the pack", async () => {
  assert.deepEqual(await shown("Our learnings from onboarding were useful, so we rebased the branch and fixed the linter."), []);
  const noTech = updatePreferences(createProfile("p"), { vocabularies: ["business", "informal"] });
  assert.deepEqual(await shown("We moved the auth flow to an async queue."), []);
  assert.ok((await shown("We moved the auth flow to an async queue.", noTech)).some(([w]) => w === "async"));
});

test("misspellings near a real word are still caught; inflection acceptance does not hide classic doublings", async () => {
  assert.deepEqual(await shown("The forcast changed."), [["forcast", "forecast"]]);
  assert.deepEqual(await shown("Set the paramater first."), [["paramater", "parameter"]]);
  assert.deepEqual(await shown("The test is flakey."), [["flakey", "flaky"]]);
  assert.ok((await shown("We are begining now.")).some(([w, r]) => w === "begining" && r === "beginning"));
});

test("unknown words vs misspellings: names and British spellings are not 'corrected'", async () => {
  assert.deepEqual(await shown("Zainab and Okonkwo joined the call."), []);
  assert.deepEqual(await shown("The colour of the centre was organised."), []);
  const variant = (await service.check({ text: "We are travelling." })).suggestions.find((s) => s.original === "travelling");
  assert.equal(variant?.confidence, 0.4, "mentioned below the default threshold, with the American form");
  assert.equal(variant?.replacement, "traveling");
});

test("confusables: fixed in unambiguous contexts, left alone where the word is right", async () => {
  assert.deepEqual(await shown("Revenue was higher then expected."), [["then", "than"]]);
  assert.deepEqual(await shown("Thanks for you're help."), [["you're", "your"]]);
  assert.deepEqual(await shown("Can you confirm weather the call is on?"), [["weather", "whether"]]);
  assert.deepEqual(await shown("See you their at noon."), [["their", "there"]]);
  for (const ok of [
    "We will weather the storm.",
    "We had dinner then the movie.",
    "You're welcome to join.",
    "The effects the change had were small.",
    "The tool lets users export data.",
    "Their team is great.",
    "Let me know if you're going.",
  ])
    assert.deepEqual(await shown(ok), [], ok);
});
