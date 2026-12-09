import { test } from "node:test";
import assert from "node:assert/strict";
import {
  acceptWord, createProfile, decideInferred, exportProfile, importProfile, MAX_PROFILE_BYTES, ProfileError,
  proposeInferred, rewriteGuidance, updatePreferences, validateProfile,
} from "../src/index.ts";

const now = new Date("2026-12-01T00:00:00Z");

test("export → import round-trips a profile exactly (portability)", () => {
  let p = createProfile("Work", now);
  p = updatePreferences(p, { tone: "professional", contractions: "avoid", preferredTerms: [{ use: "sign in", insteadOf: ["log in", "login"] }], phrasesToAvoid: [{ phrase: "circle back", suggestion: "follow up" }] }, now);
  p = acceptWord(p, "FeltKit", now);
  const json = exportProfile(p);
  assert.deepEqual(importProfile(json), p);
  assert.equal(importProfile(json).preferences.acceptedWords[0], "FeltKit");
});

test("import refuses malformed, unknown-version and oversized profiles with reasons", () => {
  assert.throws(() => importProfile("{not json"), ProfileError);
  assert.throws(() => importProfile(JSON.stringify({ ...createProfile("x", now), version: 99 })), /version 99/);
  assert.throws(() => importProfile(JSON.stringify({ ...createProfile("x", now), preferences: { tone: "angry" } })), /tone/);
  assert.throws(() => importProfile(" ".repeat(MAX_PROFILE_BYTES + 1)), /larger than/);
});

test("unknown keys are dropped, never interpreted", () => {
  const raw = { ...createProfile("x", now), documents: ["secret text"], preferences: { ...createProfile("x", now).preferences, evil: "<script>" } };
  const v = validateProfile(raw) as unknown as Record<string, unknown>;
  assert.equal("documents" in v, false);
  assert.equal("evil" in (v.preferences as object), false);
});

test("model-proposed preferences do not influence rewriting until the user accepts them", () => {
  let p = createProfile("x", now);
  p = proposeInferred(p, { key: "Greeting", value: "Starts emails with 'Hi'", source: { provider: "webllm", model: "m", at: now.toISOString() } }, now);
  assert.equal(p.inferred[0]!.status, "proposed");
  assert.ok(!rewriteGuidance(p).some((l) => l.includes("Greeting")));
  p = decideInferred(p, "Greeting", "accepted", now);
  assert.ok(rewriteGuidance(p).some((l) => l.includes("Greeting")));
  p = decideInferred(p, "Greeting", "rejected", now);
  assert.ok(!rewriteGuidance(p).some((l) => l.includes("Greeting")));
  // Preferences stay untouched by inference decisions.
  assert.deepEqual(p.preferences, createProfile("x", now).preferences);
});

test("vocabulary packs: default to all, validated, and survive export/import", () => {
  const p = createProfile("v", now);
  assert.deepEqual(p.preferences.vocabularies, ["business", "technical", "informal"]);
  const q = updatePreferences(p, { vocabularies: ["technical"] }, now);
  assert.deepEqual(importProfile(exportProfile(q)).preferences.vocabularies, ["technical"]);
  const bad = JSON.parse(exportProfile(p));
  bad.preferences.vocabularies = ["medical"];
  assert.throws(() => importProfile(JSON.stringify(bad)), ProfileError);
  const legacy = JSON.parse(exportProfile(p));
  delete legacy.preferences.vocabularies;
  assert.deepEqual(importProfile(JSON.stringify(legacy)).preferences.vocabularies, ["business", "technical", "informal"]);
});
