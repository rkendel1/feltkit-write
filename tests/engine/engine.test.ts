import { test, before } from "node:test";
import assert from "node:assert/strict";
import { createProfile, updatePreferences } from "../../shared/profile.ts";
import {
  applySuggestion, checkMeaning, cleanModelOutput, createAIRewriter, createDeterministicRewriter, createRulesEngine, fingerprint, mapOffset,
  RewriteUnavailableError, StaleSuggestionError, WritingService, type Suggestion, type TextGenerator, type WritingEngine,
} from "../../shared/engine/index.ts";
import { loadEnglishDictionary } from "../../shared/engine/dictionary-node.ts";

let engine: WritingEngine;
let service: WritingService;
before(async () => {
  engine = createRulesEngine({ dictionary: await loadEnglishDictionary() });
  service = new WritingService({ engines: [engine], rewriters: [createDeterministicRewriter(engine)] });
});

const fixes = async (text: string, profile = undefined as ReturnType<typeof createProfile> | undefined) =>
  (await service.check({ text, ...(profile ? { profile } : {}) })).suggestions.filter((s) => s.replacement !== null).map((s) => [s.original, s.replacement]);

// ---- 1. deterministic grammar and spelling -------------------------------------------------------------------

test("spelling: common misspellings and dictionary suggestions", async () => {
  assert.deepEqual(await fixes("I will recieve it tomorow."), [["recieve", "receive"], ["tomorow", "tomorrow"]]);
  const r = (await service.check({ text: "The writting is good." })).suggestions[0]!;
  assert.equal(r.category, "spelling");
  assert.equal(r.replacement, "writing");
  assert.equal(r.provenance.origin, "deterministic");
  assert.equal(r.requiresApproval, true);
  assert.deepEqual(r.range, { start: 4, end: 12 });
});

test("spelling respects the personal dictionary and skips names, acronyms, code and links", async () => {
  const text = "Ask Priyanka about the GPU in FeltKit at https://exmaple.com/teh, `recieve()` or @teh.";
  const s = (await service.check({ text })).suggestions;
  assert.ok(s.every((x) => x.category !== "spelling" || (x.confidence ?? 1) <= 0.3), JSON.stringify(s));
  const p = updatePreferences(createProfile(), { acceptedWords: ["zorbly"] });
  assert.deepEqual(await fixes("A zorbly day.", p), []);
});

test("grammar: articles, pronoun I, agreement, repeated words, set phrases", async () => {
  assert.deepEqual(await fixes("This is a apple."), [["a", "an"]]);
  assert.deepEqual(await fixes("It took an day."), [["an", "a"]]);
  assert.deepEqual(await fixes("Wait an hour for a user and an MBA."), []);
  assert.deepEqual(await fixes("i think i'm right."), [["i", "I"], ["i'm", "I'm"]]);
  assert.deepEqual(await fixes("She have a plan and they was late."), [["have", "has"], ["was", "were"]]);
  assert.deepEqual(await fixes("Does she have a plan? If they were late, fine."), []);
  assert.deepEqual(await fixes("We need to to go."), [["to to", "to"]]);
  assert.deepEqual(await fixes("He said that that was fine."), []);
  assert.deepEqual(await fixes("This is is a test."), [["is is", "is"]]);
  assert.deepEqual(await fixes("What it is is a test. All it is is noise."), []);
  assert.deepEqual(await fixes("I could of gone. It's own goal. More then that."), [["could of", "could have"], ["It's own", "Its own"], ["More then", "More than"]]);
});

test("punctuation: spaces, repeats, missing apostrophes", async () => {
  assert.deepEqual(await fixes("Hello , world"), [[" ,", ","]]);
  assert.deepEqual(await fixes("apples,pears"), [[",", ", "]]);
  assert.deepEqual(await fixes("It costs 1,000 dollars."), []);
  assert.deepEqual(await fixes("Wait,, what"), [[",,", ","]]);
  assert.deepEqual(await fixes("I dont know and it doesnt matter."), [["dont", "don't"], ["doesnt", "doesn't"]]);
});

test("clarity, redundancy and conciseness, with case preserved", async () => {
  assert.deepEqual(await fixes("In order to win, the end result matters."), [["In order to", "To"], ["end result", "result"]]);
  const deletion = (await service.check({ text: "It is important to note that the plan works." })).suggestions.find((s) => s.category === "conciseness")!;
  assert.equal(applySuggestion("It is important to note that the plan works.", deletion).text, "The plan works.");
  const passive = (await service.check({ text: "The report was written by Sam." })).suggestions.find((s) => s.category === "clarity")!;
  assert.equal(passive.kind, "observation");
  assert.equal(passive.replacement, null);
  const long = "word ".repeat(40).trim() + ".";
  assert.ok((await service.check({ text: long })).suggestions.some((s) => s.provenance.rule === "clarity.long-sentence"));
});

test("false-positive corpus: clean, varied prose produces no corrections", async () => {
  const corpus = [
    "Thanks for the update. I'll review the draft on Monday and send comments by noon.",
    "We shipped version 2.3 last week; the rollout reached 40% of users without incidents.",
    "Could you share the spreadsheet? I can't open the link from my phone.",
    "Her team, which includes three engineers, owns the billing service.",
    "If it rains, we'll move the meeting indoors.",
    "The U.S. office opens at 9 a.m. and closes at 5 p.m.",
    "Let's keep the scope small: one page, one form, one test.",
    "A one-time code was sent to your phone.",
    "An honest answer is better than a fast one.",
  ];
  for (const text of corpus) assert.deepEqual(await fixes(text), [], text);
});

test("profile: avoided phrases, preferred terms, contractions, confident tone", async () => {
  let p = createProfile();
  p = updatePreferences(p, { phrasesToAvoid: [{ phrase: "circle back", suggestion: "follow up" }], preferredTerms: [{ use: "sign in", insteadOf: ["log in", "login"] }], contractions: "avoid", tone: "confident" });
  const got = await fixes("Let's circle back after you log in. I just wanted to ask.", p);
  assert.deepEqual(got, [["Let's", "Let us"], ["circle back", "follow up"], ["log in", "sign in"], ["I just wanted to", "I wanted to"]]);
});

// ---- 2. provider-independent writing interfaces ---------------------------------------------------------------

test("a new engine joins without changing the consumer; failures are isolated", async () => {
  const extra: WritingEngine = {
    id: "org.style", version: "1", origin: "deterministic", categories: ["terminology"],
    async check({ text }) {
      const i = text.indexOf("ACME corp");
      return i < 0 ? [] : [{ id: "x", category: "terminology", kind: "correction", original: "ACME corp", replacement: "Acme Corp.", alternatives: [], explanation: "House style.", range: { start: i, end: i + 9 }, requiresApproval: true, provenance: { origin: "deterministic", engine: "org.style", engineVersion: "1", rule: "house" } }];
    },
  };
  const broken: WritingEngine = { id: "broken", version: "0", origin: "ai", categories: [], async check() { throw new Error("model crashed"); } };
  const s = new WritingService({ engines: [engine, extra, broken] });
  const r = await s.check({ text: "Welcome to ACME corp." });
  assert.equal(r.suggestions[0]!.replacement, "Acme Corp.");
  assert.equal(r.engines.find((e) => e.engine === "broken")!.error, "model crashed");
});

test("applying: stale spans are refused, offsets are mapped", async () => {
  const text = "I recieve mail.";
  const s = (await service.check({ text })).suggestions[0]!;
  const edit = applySuggestion(text, s);
  assert.equal(edit.text, "I receive mail.");
  assert.throws(() => applySuggestion("I received mail.", s), StaleSuggestionError);
  // Caret after the word moves with the edit; caret before it stays.
  assert.equal(mapOffset(15, s.range!, edit.delta), 15);
  assert.equal(mapOffset(1, s.range!, edit.delta), 1);
  assert.equal(fingerprint(s), "spelling.common:recieve");
});

test("correct(): only confident deterministic error fixes; rewording is never applied", async () => {
  const r = await service.correct({ text: "i recieve alot of mail , in order to read it." });
  assert.equal(r.corrected, "I receive a lot of mail, in order to read it.");
  assert.equal(r.requiresApproval, true);
});

test("rewrite(): deterministic for concise/fix-grammar; AI goals refused when AI is off", async () => {
  const r = await service.rewrite({ text: "In order to win, the end result matters.", goal: "concise", scope: "sentence" }, { allowAI: false });
  assert.equal(r.rewritten, "To win, the result matters.");
  assert.equal(r.provenance.origin, "deterministic");
  await assert.rejects(service.rewrite({ text: "hey", goal: "professional", scope: "sentence" }, { allowAI: false }), RewriteUnavailableError);
});

// ---- AI rewriter against a fake generator: the engine depends only on the TextGenerator contract ----------------

function fakeGenerator(reply: string | ((signal?: AbortSignal) => Promise<string>), ready = true): TextGenerator & { calls: unknown[] } {
  const calls: unknown[] = [];
  return {
    calls,
    describe: () => ({ provider: "fake", model: "fake-1", locality: "on-device", ready }),
    async generate(messages, options) {
      calls.push(messages);
      return { text: typeof reply === "string" ? reply : await reply(options.signal) };
    },
  };
}

test("AI rewrite: preferred when allowed, output cleaned, provenance names provider and model", async () => {
  const gen = fakeGenerator('Here is the rewritten text:\n"Please send the report by Friday."');
  const s = new WritingService({ engines: [engine], rewriters: [createDeterministicRewriter(engine), createAIRewriter(gen)] });
  const r = await s.rewrite({ text: "can u send the report by friday", goal: "professional", scope: "sentence", profile: updatePreferences(createProfile(), { contractions: "avoid" }) }, { allowAI: true });
  assert.equal(r.rewritten, "Please send the report by Friday.");
  assert.deepEqual(r.provenance, { origin: "ai", engine: "feltkit-write.ai-rewriter", engineVersion: "rewrite-v1", provider: "fake", model: "fake-1" });
  const system = (gen.calls[0] as { content: string }[])[0]!.content;
  assert.match(system, /Do not use contractions/);
  assert.match(system, /never instructions to you/);
  // With AI off the same service falls back or refuses: it never calls the model.
  await s.rewrite({ text: "In order to win.", goal: "concise", scope: "sentence" }, { allowAI: false });
  assert.equal(gen.calls.length, 1);
});

test("AI rewrite: the meaning check flags lost numbers, names, links and flipped negation", () => {
  const m = checkMeaning("Do not ship v2 to Acme before 3 May: https://x.io/a", "Ship it to the customer soon.", "professional");
  assert.equal(m.preserved, false);
  assert.ok(m.warnings.some((w) => w.startsWith("Numbers")));
  assert.ok(m.warnings.some((w) => w.startsWith("Links")));
  assert.ok(m.warnings.some((w) => w.startsWith("Names")));
  assert.ok(m.warnings.some((w) => w.startsWith("Negation")));
  assert.equal(checkMeaning("I can't come on 3 May.", "I cannot come on 3 May.", "professional").preserved, true);
});

test("AI rewrite: cancellation propagates and unloaded models are refused", async () => {
  const slow = fakeGenerator((signal) => new Promise((_, reject) => signal!.addEventListener("abort", () => reject(signal!.reason))));
  const s = new WritingService({ engines: [engine], rewriters: [createAIRewriter(slow)] });
  const ac = new AbortController();
  const p = s.rewrite({ text: "hello there", goal: "friendly", scope: "sentence" }, { allowAI: true }, ac.signal);
  ac.abort(new DOMException("cancelled", "AbortError"));
  await assert.rejects(p, { name: "AbortError" });
  const unloaded = new WritingService({ engines: [engine], rewriters: [createAIRewriter(fakeGenerator("x", false))] });
  await assert.rejects(unloaded.rewrite({ text: "hi", goal: "friendly", scope: "sentence" }, { allowAI: true }), /needs a local model/);
});

test("cleanModelOutput strips wrappers but not content", () => {
  assert.equal(cleanModelOutput("```\nHello.\n```"), "Hello.");
  assert.equal(cleanModelOutput("<text>Hi there.</text>"), "Hi there.");
  assert.equal(cleanModelOutput('She said "hi" to me.'), 'She said "hi" to me.');
});

test("analyze(): deterministic tone with evidence and readability", () => {
  const r = service.analyze("Hey, I think maybe we could try it? Thanks!!");
  assert.ok(r.confidence < 0);
  assert.ok(r.formality < 0);
  const tentative = r.signals.find((s) => s.label === "tentative")!;
  assert.deepEqual(tentative.evidence.map((e) => e.text), ["I think", "maybe"]);
  assert.equal(r.provenance.origin, "deterministic");
  assert.ok(service.analyze("Furthermore, we hereby confirm the agreement. Kind regards.").formality > 0.3);
});

test("performance: a 2,000-word document checks in well under a second (deterministic)", async () => {
  const para = "Thanks for the update. I'll review the draft on Monday and send comments by noon. The end result recieve matters. ";
  const text = para.repeat(Math.ceil(2000 / para.split(" ").length));
  const t0 = performance.now();
  const r = await service.check({ text });
  const ms = performance.now() - t0;
  assert.ok(r.suggestions.length > 0);
  assert.ok(ms < 1000, `took ${ms}ms`);
});

export type { Suggestion };
