/**
 * The application through FeltKit (`npm test` = `feltkit test`): each test app has its own FeltDB instance.
 * The engine's own rules and corpus are tested in tests/engine.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createTestApp } from "@feltdb/feltkit/testing";
import { api } from "../feltkit/_generated/api.ts";

test("check returns deterministic suggestions and stores nothing", async () => {
  const t = await createTestApp();
  try {
    const ada = t.as("ada");
    const r = await ada.query(api.writing.check, { text: "I will recieve it tomorow." });
    assert.deepEqual(r.suggestions.map((s) => [s.original, s.replacement]), [["recieve", "receive"], ["tomorow", "tomorrow"]]);
    assert.ok(r.suggestions.every((s) => s.requiresApproval && s.provenance.origin === "deterministic"));
    // A check writes nothing: no profile record appears.
    assert.equal((await ada.query(api.profile.get)).stored, false);
  } finally {
    await t.close();
  }
});

test("the personal dictionary lives in FeltDB, per person, and changes the next check", async () => {
  const t = await createTestApp();
  try {
    const ada = t.as("ada");
    const grace = t.as("grace");
    const text = "Our Kubrnetes cluster is fine.";
    const before = await ada.query(api.writing.check, { text });
    assert.ok(before.suggestions.some((s) => s.original === "Kubrnetes"));
    await ada.mutation(api.profile.addWord, { word: "Kubrnetes" });
    const after = await ada.query(api.writing.check, { text });
    assert.ok(!after.suggestions.some((s) => s.original === "Kubrnetes"));
    // Grace's dictionary is her own.
    assert.ok((await grace.query(api.writing.check, { text })).suggestions.some((s) => s.original === "Kubrnetes"));
    assert.deepEqual((await ada.query(api.profile.get)).preferences.acceptedWords, ["Kubrnetes"]);
    // It survives a restart: it is FeltDB state, not memory.
    await t.restart();
    assert.deepEqual((await t.as("ada").query(api.profile.get)).preferences.acceptedWords, ["Kubrnetes"]);
  } finally {
    await t.close();
  }
});

test("preferences change what the rules report", async () => {
  const t = await createTestApp();
  try {
    const ada = t.as("ada");
    const text = "We can't ship it today.";
    assert.ok(!(await ada.query(api.writing.check, { text })).suggestions.some((s) => s.provenance.rule === "contractions.avoid"));
    await ada.mutation(api.profile.update, { contractions: "avoid" });
    const r = await ada.query(api.writing.check, { text });
    assert.ok(r.suggestions.some((s) => s.original === "can't" && s.replacement === "cannot"), JSON.stringify(r.suggestions));
  } finally {
    await t.close();
  }
});

test("an imported profile is validated by the schema", async () => {
  const t = await createTestApp();
  try {
    const ada = t.as("ada");
    await assert.rejects(ada.mutation(api.profile.update, { maxSentenceWords: 2 }), (e: { code?: string }) => e.code === "INVALID_ARGUMENT" || e.code === "VALIDATION_FAILED");
    await assert.rejects(ada.mutation(api.profile.update, { tone: "angry" as never }), (e: { code?: string }) => e.code === "INVALID_ARGUMENT" || e.code === "VALIDATION_FAILED");
    await ada.mutation(api.profile.update, { name: "Work", tone: "professional", maxSentenceWords: 25 });
    const p = await ada.query(api.profile.get);
    assert.equal(p.name, "Work");
    assert.equal(p.preferences.maxSentenceWords, 25);
  } finally {
    await t.close();
  }
});

test("correct and rule rewrites are proposals; the original is untouched", async () => {
  const t = await createTestApp();
  try {
    const ada = t.as("ada");
    const original = "I recieve alot of email.";
    const c = await ada.query(api.writing.correct, { text: original });
    assert.equal(c.original, original);
    assert.equal(c.requiresApproval, true);
    assert.match(c.corrected, /receive/);
    const r = await ada.query(api.writing.rewrite, { text: "In order to finish, we need to start.", goal: "concise", scope: "sentence" });
    assert.equal(r.requiresApproval, true);
    assert.equal(r.provenance.origin, "deterministic");
    assert.ok(r.rewritten.length < r.original.length, r.rewritten);
    // Goals that need a model are refused by the rules path, with the reason.
    await assert.rejects(ada.query(api.writing.rewrite, { text: "hello there", goal: "friendly", scope: "sentence" }), { code: "FAILED_PRECONDITION" });
  } finally {
    await t.close();
  }
});

test("model rewrites are refused while AI is off, and while no model is configured", async () => {
  const t = await createTestApp();
  try {
    const ada = t.as("ada");
    await assert.rejects(ada.action(api.writing.rewriteWithModel, { text: "hello there", goal: "friendly", scope: "sentence" }), (e: { code?: string; message?: string }) => e.code === "FAILED_PRECONDITION" && /turned off/.test(e.message ?? ""));
    await ada.mutation(api.profile.update, { aiEnabled: true });
    await assert.rejects(ada.action(api.writing.rewriteWithModel, { text: "hello there", goal: "friendly", scope: "sentence" }), (e: { code?: string; message?: string }) => e.code === "FAILED_PRECONDITION" && /No model is configured/.test(e.message ?? ""));
    const status = await ada.action(api.writing.aiStatus, {});
    assert.equal(status.enabled, true);
    assert.equal(status.ready, false);
  } finally {
    await t.close();
  }
});

test("access: anonymous callers are refused; agents may check but have no profile", async () => {
  const t = await createTestApp();
  try {
    await assert.rejects(t.query(api.writing.check, { text: "hi" }), { code: "UNAUTHORIZED" });
    const agent = t.as({ id: "checker", type: "agent", roles: ["agent"] });
    const r = await agent.query(api.writing.check, { text: "I will recieve it." });
    assert.equal(r.suggestions[0]?.replacement, "receive");
    await assert.rejects(agent.query(api.profile.get), { code: "FORBIDDEN" });
    await assert.rejects(agent.mutation(api.profile.update, { tone: "casual" }), { code: "FORBIDDEN" });
  } finally {
    await t.close();
  }
});
