/**
 * The writing capabilities. Checks, corrections and rule-based rewrites are deterministic queries over the
 * rules engine in shared/engine: no model, no network, no stored text. Model rewrites are an action that uses
 * the environment's model through FeltKit (`ctx.model.generate`), only when the person turned AI on and an admin
 * configured a model.
 */
import { fail, s } from "@feltdb/feltkit";
import { app } from "./app.ts";
import { profileOf } from "./profile.ts";
import { CheckResult, CorrectResult, RewriteResult, ToneReport } from "./schemas.ts";
import { api } from "./_generated/api.ts";
import { loadEnglishDictionary } from "../shared/engine/dictionary-node.ts";
import { createAIRewriter, createDeterministicRewriter, createRulesEngine, RewriteUnavailableError, WritingService } from "../shared/engine/index.ts";
import type { IssueCategory, RewriteGoal, TextGenerator } from "../shared/engine/types.ts";

/** Longest text one call checks: a long document, not a corpus. */
const MAX_TEXT = 100_000;

let service: Promise<WritingService> | undefined;
/** The engine is built once per process: the Hunspell dictionary takes a moment to load. */
function writing(): Promise<WritingService> {
  service ??= loadEnglishDictionary().then((dictionary) => {
    const engine = createRulesEngine({ dictionary });
    return new WritingService({ engines: [engine], rewriters: [createDeterministicRewriter(engine)] });
  });
  return service;
}

const text = s.string({ maxLength: MAX_TEXT });

export const check = app.query({
  access: "writing.check",
  returns: CheckResult,
  args: { text, categories: s.optional(s.array(s.enum(["spelling", "grammar", "punctuation", "clarity", "redundancy", "conciseness", "tone", "terminology"] as const satisfies readonly IssueCategory[]))) },
  capability: { name: "writing.check", description: "Check text for spelling, grammar, punctuation, clarity and style. Returns suggestions; changes nothing." },
  handler: async (ctx, { text, categories }) => {
    const profile = ctx.auth.principal?.type === "user" ? await profileOf(ctx) : undefined;
    return (await writing()).check({ text, ...(categories ? { categories } : {}), ...(profile ? { profile } : {}) });
  },
});

export const correct = app.query({
  access: "writing.correct",
  returns: CorrectResult,
  args: { text },
  capability: { name: "writing.correct", description: "Propose the text with confident spelling, grammar and punctuation fixes applied. A proposal: nothing is changed." },
  handler: async (ctx, { text }) => {
    const profile = ctx.auth.principal?.type === "user" ? await profileOf(ctx) : undefined;
    return (await writing()).correct({ text, ...(profile ? { profile } : {}) });
  },
});

export const analyze = app.query({
  access: "writing.analyze",
  returns: ToneReport,
  args: { text },
  capability: { name: "writing.analyze", description: "Tone and readability of the text." },
  handler: async (_ctx, { text }) => (await writing()).analyze(text),
});

const goal = s.enum(["fix-grammar", "improve-clarity", "concise", "professional", "friendly", "confident", "preserve-voice"] as const satisfies readonly RewriteGoal[]);
const scope = s.enum(["sentence", "paragraph", "selection"] as const);

/** Rule-based rewrites ("fix-grammar", "concise"): always available, AI or not. */
export const rewrite = app.query({
  access: "writing.rewrite",
  returns: RewriteResult,
  args: { text: s.string({ minLength: 1, maxLength: 20_000 }), goal, scope },
  capability: { name: "writing.rewrite", description: "Rewrite text with rules only (fix-grammar, concise). Returns a proposal." },
  handler: async (ctx, { text, goal, scope }) => {
    const profile = await profileOf(ctx);
    try {
      return await (await writing()).rewrite({ text, goal, scope, profile }, { allowAI: false });
    } catch (error) {
      if (error instanceof RewriteUnavailableError) fail("FAILED_PRECONDITION", error.message);
      throw error;
    }
  },
});

/** What the model path can do for the caller right now, and why not when it cannot. */
export const aiStatus = app.action({
  access: "writing.rewrite",
  args: {},
  handler: async (ctx) => {
    const profile = await ctx.runQuery(api.profile.get);
    const model = await ctx.model.status();
    return { enabled: profile.aiEnabled, ready: model.ready, provider: model.provider, model: model.model, problems: model.problems };
  },
});

/**
 * A model rewrite. The model's text is a proposal with a deterministic meaning check; nothing is applied.
 * FeltKit records the generation (provider, model, timings, output) as evidence in FeltDB: that is why AI is
 * off until the person turns it on, and the settings say so.
 */
export const rewriteWithModel = app.action({
  access: "writing.rewrite",
  args: { text: s.string({ minLength: 1, maxLength: 20_000 }), goal, scope },
  handler: async (ctx, { text, goal, scope }) => {
    const profile = await ctx.runQuery(api.profile.get);
    if (!profile.aiEnabled) fail("FAILED_PRECONDITION", "AI rewrites are turned off. Turn them on in Settings, or use Fix grammar or Make concise, which use rules only.");
    const status = await ctx.model.status();
    if (!status.ready) fail("FAILED_PRECONDITION", `No model is configured: ${status.problems.map((p) => `${p.message} ${p.fix}`).join(" ") || "an admin chooses one in Studio → Models."}`);
    const generator: TextGenerator = {
      describe: () => ({ provider: status.provider ?? "unknown", model: status.model, locality: "remote", ready: true }),
      async generate(messages, options) {
        const g = await ctx.model.generate({ messages, ...(options.maxTokens ? { maxTokens: options.maxTokens } : {}), ...(options.temperature !== undefined ? { temperature: options.temperature } : {}) });
        // FeltKit records the generation's timings itself; the engine's own stream stats do not apply here.
        return { text: g.text ?? "" };
      },
    };
    try {
      return await createAIRewriter(generator).rewrite({ text, goal, scope, profile }, ctx.signal);
    } catch (error) {
      if (error instanceof RewriteUnavailableError) fail("FAILED_PRECONDITION", error.message);
      throw error;
    }
  },
});
