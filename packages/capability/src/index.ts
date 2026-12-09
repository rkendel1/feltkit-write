/**
 * Writing as an AppPort capability.
 *
 * Any FeltKit or non-FeltKit application can consume writing intelligence through these capabilities over any
 * AppPort transport (in-process, extension messaging, HTTP). Consumers never learn which engine or model runs:
 * results carry provenance, which is data, not a dependency.
 *
 *   writing.check        suggestions for a text                          permission writing.check
 *   writing.correct      a proposed text with confident error fixes      permission writing.correct
 *   writing.rewrite      a proposed rewrite for a goal                   permission writing.rewrite (+ writing.ai for models)
 *   writing.tone.adjust  a rewrite toward a tone                         permission writing.rewrite (+ writing.ai)
 *
 * (The operation first proposed as "writing.adjust_tone" is not a valid AppPort name: names are lowercase
 * letters and digits in dot-separated segments. It is "writing.tone.adjust".)
 *   writing.analyze      tone and readability                            permission writing.analyze
 *   writing.status       what is available now (rules, AI, goals)        permission writing.check
 *
 * Every capability is an `observation`: none of them changes user content. Applying a result is the consumer's
 * decision, made with the person's approval.
 */
import { createApplication, defineCapability, type AnyCapability, type AppPortApplication } from "@appport/core";
import { AppPortError } from "@appport/protocol";
import { permissionAuthorizer } from "@appport/authorization";
import { s } from "@appport/schema";
import { ISSUE_CATEGORIES, REWRITE_GOALS, RewriteUnavailableError, type RewriteResult, type WritingService } from "@feltkit-write/engine";
import type { WritingProfile } from "@feltkit-write/profile";

export const WRITING_APPLICATION_ID = "com.feltkit.write";
export const WRITING_APPLICATION_VERSION = "0.1.0";

export const WRITING_PERMISSIONS = Object.freeze({
  check: "writing.check",
  correct: "writing.correct",
  rewrite: "writing.rewrite",
  analyze: "writing.analyze",
  /** Use of a model. Granted to a caller only while the user has AI enabled. */
  ai: "writing.ai",
});

/** Inputs are bounded: a check request is a paragraph-sized unit, a rewrite is a selection. */
export const LIMITS = Object.freeze({ checkChars: 20_000, rewriteChars: 4_000 });

export interface AIState {
  /** The user turned AI on. */
  enabled: boolean;
  locality: "on-device" | "remote";
  ready: boolean;
}

export interface AuditRecord {
  at: string;
  capability: string;
  principal: string;
  outcome: "ok" | "error";
  errorCode?: string;
  durationMs: number;
  /** Length only. The text itself is never recorded. */
  textLength: number;
  origin?: "deterministic" | "ai";
  provider?: string;
  model?: string;
}

/** Out-of-band cancellation for unary calls: the host cancels by request id. */
export class CancellationRegistry {
  #controllers = new Map<string, AbortController>();
  signalFor(requestId: string, base?: AbortSignal): { signal: AbortSignal; done: () => void } {
    const c = new AbortController();
    this.#controllers.set(requestId, c);
    const signal = base ? AbortSignal.any([base, c.signal]) : c.signal;
    return { signal, done: () => this.#controllers.delete(requestId) };
  }
  cancel(requestId: string): boolean {
    const c = this.#controllers.get(requestId);
    c?.abort(new DOMException("Cancelled by the caller.", "AbortError"));
    return Boolean(c);
  }
  get pending(): number {
    return this.#controllers.size;
  }
  pendingIds(): string[] {
    return [...this.#controllers.keys()];
  }
}

export interface WritingApplicationOptions {
  service: WritingService;
  /** The current AI state, read on every call (the user can turn AI off at any moment). */
  ai: () => AIState;
  /** Whether remote inference is allowed. Default: never. */
  allowRemote?: () => boolean;
  /** The user's profile, applied when the caller does not send one. */
  profile?: () => WritingProfile | undefined;
  audit?: (record: AuditRecord) => void;
  cancellation?: CancellationRegistry;
  /** Host-specific capabilities (e.g. model management) served by the same application. */
  extraCapabilities?: readonly AnyCapability[];
}

// ---- schemas ----------------------------------------------------------------------------------------------------

const Range = s.object({ start: s.integer({ minimum: 0 }), end: s.integer({ minimum: 0 }) });
const Provenance = s.object({
  origin: s.enum(["deterministic", "ai"]),
  engine: s.string(),
  engineVersion: s.string(),
  rule: s.optional(s.string()),
  provider: s.optional(s.string()),
  model: s.optional(s.string()),
});
const Category = s.enum([...ISSUE_CATEGORIES] as [string, ...string[]]);
const Suggestion = s.object({
  id: s.string(),
  category: Category,
  kind: s.enum(["correction", "rewrite", "observation"]),
  original: s.string(),
  replacement: s.nullable(s.string()),
  alternatives: s.array(s.string()),
  explanation: s.string(),
  confidence: s.optional(s.number({ minimum: 0, maximum: 1 })),
  range: s.optional(Range),
  requiresApproval: s.boolean(),
  provenance: Provenance,
});
const EngineRun = s.object({ engine: s.string(), version: s.string(), origin: s.enum(["deterministic", "ai"]), durationMs: s.number(), error: s.optional(s.string()) });
const Goal = s.enum([...REWRITE_GOALS] as [string, ...string[]]);
const Scope = s.enum(["sentence", "paragraph", "selection"]);
const RewriteOutput = s.object({
  original: s.string(),
  rewritten: s.string(),
  goal: Goal,
  unchanged: s.boolean(),
  meaning: s.object({ preserved: s.boolean(), warnings: s.array(s.string()) }),
  requiresApproval: s.literal(true),
  provenance: Provenance,
  durationMs: s.number(),
  generation: s.optional(s.object({ firstTokenMs: s.nullable(s.number()), chunks: s.number(), decodeChunksPerSecond: s.nullable(s.number()), maxTokens: s.number() })),
});
const ToneOutput = s.object({
  formality: s.number(),
  confidence: s.number(),
  signals: s.array(s.object({ label: s.string(), evidence: s.array(s.object({ text: s.string(), range: Range })) })),
  readability: s.object({ words: s.integer(), sentences: s.integer(), averageSentenceWords: s.number(), longestSentenceWords: s.integer(), fleschReadingEase: s.optional(s.number()) }),
  provenance: Provenance,
});

// ---- application ------------------------------------------------------------------------------------------------

export function createWritingCapabilities(o: WritingApplicationOptions): AnyCapability[] {
  const cancellation = o.cancellation ?? new CancellationRegistry();
  const principalOf = (ctx: { principal?: { id: string } }) => ctx.principal?.id ?? "anonymous";

  /** Runs a handler with cancellation, audit and error mapping. */
  async function run<T>(name: string, ctx: { requestId: string; signal: AbortSignal; principal?: { id: string } }, textLength: number, fn: (signal: AbortSignal) => Promise<T>, prov?: (r: T) => { origin?: "deterministic" | "ai"; provider?: string; model?: string }): Promise<T> {
    const t0 = Date.now();
    const { signal, done } = cancellation.signalFor(ctx.requestId, ctx.signal);
    try {
      const result = await fn(signal);
      o.audit?.({ at: new Date().toISOString(), capability: name, principal: principalOf(ctx), outcome: "ok", durationMs: Date.now() - t0, textLength, ...(prov?.(result) ?? {}) });
      return result;
    } catch (error) {
      const mapped = toAppPortError(error, signal);
      o.audit?.({ at: new Date().toISOString(), capability: name, principal: principalOf(ctx), outcome: "error", errorCode: mapped.code, durationMs: Date.now() - t0, textLength });
      throw mapped;
    } finally {
      done();
    }
  }

  /** AI may be used only if the user enabled it, this caller holds writing.ai, and the provider's locality is allowed. */
  function aiAllowed(ctx: { authorization: { has(p: string): boolean } }, requested: boolean | undefined): boolean {
    if (requested === false) return false;
    const ai = o.ai();
    if (!ai.enabled || !ctx.authorization.has(WRITING_PERMISSIONS.ai)) return false;
    if (ai.locality === "remote" && !(o.allowRemote?.() ?? false)) return false;
    return true;
  }

  const profileFor = (input: { useProfile?: boolean }) => (input.useProfile === false ? undefined : o.profile?.());
  const rewriteProv = (r: RewriteResult) => ({ origin: r.provenance.origin, ...(r.provenance.provider ? { provider: r.provenance.provider } : {}), ...(r.provenance.model ? { model: r.provenance.model } : {}) });

  const check = defineCapability({
    name: "writing.check",
    version: 1,
    description: "Find spelling, grammar, punctuation, clarity, redundancy, conciseness, tone and terminology issues in a text. Returns suggestions with positions; changes nothing.",
    effect: "observation",
    authorization: [WRITING_PERMISSIONS.check],
    input: s.object({ text: s.string({ maxLength: LIMITS.checkChars }), categories: s.optional(s.array(Category)), minConfidence: s.optional(s.number({ minimum: 0, maximum: 1 })), useProfile: s.optional(s.boolean()) }),
    output: s.object({ suggestions: s.array(Suggestion), engines: s.array(EngineRun), durationMs: s.number() }),
    handler: (input, ctx) =>
      run("writing.check", ctx, input.text.length, async (signal) => {
        const profile = profileFor(input);
        const r = await o.service.check({ text: input.text, ...(input.categories ? { categories: input.categories as never } : {}), ...(profile ? { profile } : {}) }, signal);
        const min = input.minConfidence ?? 0;
        return { ...r, suggestions: r.suggestions.filter((x) => (x.confidence ?? 1) >= min) } as never;
      }),
  });

  const correct = defineCapability({
    name: "writing.correct",
    version: 1,
    description: "Propose a corrected text: confident, rule-based spelling, grammar and punctuation fixes only. Never rewords. The result is a proposal for the person to approve.",
    effect: "observation",
    authorization: [WRITING_PERMISSIONS.correct],
    input: s.object({ text: s.string({ maxLength: LIMITS.checkChars }), useProfile: s.optional(s.boolean()) }),
    output: s.object({ original: s.string(), corrected: s.string(), applied: s.array(Suggestion), needsReview: s.array(Suggestion), requiresApproval: s.literal(true) }),
    handler: (input, ctx) =>
      run("writing.correct", ctx, input.text.length, (signal) => {
        const profile = profileFor(input);
        return o.service.correct({ text: input.text, ...(profile ? { profile } : {}) }, signal) as never;
      }, () => ({ origin: "deterministic" })),
  });

  const rewriteInput = s.object({ text: s.string({ minLength: 1, maxLength: LIMITS.rewriteChars }), goal: Goal, scope: s.optional(Scope), allowAI: s.optional(s.boolean()), useProfile: s.optional(s.boolean()) });
  const rewrite = defineCapability({
    name: "writing.rewrite",
    version: 1,
    description: "Propose a rewrite of a sentence, paragraph or selection for a goal (fix-grammar, improve-clarity, concise, professional, friendly, confident, preserve-voice). Uses a local model when the user enabled AI; otherwise rules where they can serve the goal. Includes a deterministic meaning check.",
    effect: "observation",
    authorization: [WRITING_PERMISSIONS.rewrite],
    timeoutMs: 180_000,
    input: rewriteInput,
    output: RewriteOutput,
    handler: (input, ctx) =>
      run("writing.rewrite", ctx, input.text.length, (signal) => {
        const profile = profileFor(input);
        return o.service.rewrite({ text: input.text, goal: input.goal as never, scope: (input.scope ?? "selection") as never, ...(profile ? { profile } : {}) }, { allowAI: aiAllowed(ctx, input.allowAI) }, signal) as never;
      }, rewriteProv as never),
  });

  const adjustTone = defineCapability({
    name: "writing.tone.adjust",
    version: 1,
    description: "Propose a rewrite of a text toward a tone: professional, friendly or confident. Needs a local model.",
    effect: "observation",
    authorization: [WRITING_PERMISSIONS.rewrite],
    timeoutMs: 180_000,
    input: s.object({ text: s.string({ minLength: 1, maxLength: LIMITS.rewriteChars }), tone: s.enum(["professional", "friendly", "confident"]), scope: s.optional(Scope), useProfile: s.optional(s.boolean()) }),
    output: RewriteOutput,
    handler: (input, ctx) =>
      run("writing.tone.adjust", ctx, input.text.length, (signal) => {
        const profile = profileFor(input);
        return o.service.rewrite({ text: input.text, goal: input.tone as never, scope: (input.scope ?? "selection") as never, ...(profile ? { profile } : {}) }, { allowAI: aiAllowed(ctx, true) }, signal) as never;
      }, rewriteProv as never),
  });

  const analyze = defineCapability({
    name: "writing.analyze",
    version: 1,
    description: "Analyze tone (formality, confidence, labeled signals with evidence) and readability. Rule-based; no model.",
    effect: "observation",
    authorization: [WRITING_PERMISSIONS.analyze],
    input: s.object({ text: s.string({ maxLength: LIMITS.checkChars }) }),
    output: ToneOutput,
    handler: (input, ctx) => run("writing.analyze", ctx, input.text.length, async () => o.service.analyze(input.text) as never, () => ({ origin: "deterministic" })),
  });

  const status = defineCapability({
    name: "writing.status",
    version: 1,
    description: "What this writing capability can do for the caller right now: engines, whether AI may be used, and how each rewrite goal would be served.",
    effect: "observation",
    authorization: [WRITING_PERMISSIONS.check],
    input: s.object({}),
    output: s.object({
      engines: s.array(s.object({ id: s.string(), version: s.string(), origin: s.enum(["deterministic", "ai"]), categories: s.array(s.string()) })),
      ai: s.object({ enabled: s.boolean(), allowedForCaller: s.boolean(), ready: s.boolean(), locality: s.enum(["on-device", "remote"]) }),
      goals: s.record(s.enum(["ai", "deterministic", "unavailable"])),
    }),
    handler: async (_input, ctx) => {
      const allowed = aiAllowed(ctx, true);
      const ai = o.ai();
      return { engines: o.service.describe().engines, ai: { enabled: ai.enabled, allowedForCaller: allowed, ready: ai.ready, locality: ai.locality }, goals: o.service.rewriteAvailability(allowed) } as never;
    },
  });

  return [check, correct, rewrite, adjustTone, analyze, status, ...(o.extraCapabilities ?? [])];
}

/** The writing application: capabilities plus permission-based authorization. */
export function createWritingApplication(o: WritingApplicationOptions & { mode?: "development" | "production" }): AppPortApplication {
  return createApplication({
    application: { id: WRITING_APPLICATION_ID, name: "FeltKit Write", version: WRITING_APPLICATION_VERSION, description: "Local-first writing intelligence: checks, corrections, rewrites and tone analysis." },
    capabilities: createWritingCapabilities(o),
    authorizer: permissionAuthorizer(),
    mode: o.mode ?? "production",
    // AppPort clamps every capability timeout to this (default 120 s); local rewrites declare 180 s.
    maxTimeoutMs: 180_000,
  });
}

function toAppPortError(error: unknown, signal: AbortSignal): AppPortError {
  if (AppPortError.is?.(error)) return error as AppPortError;
  if (signal.aborted || (error as Error)?.name === "AbortError") return new AppPortError("CANCELLED", "The request was cancelled.");
  if (error instanceof RewriteUnavailableError) return new AppPortError("writing.UNAVAILABLE", error.message, { details: { reason: "unavailable" } });
  const code = (error as { code?: string })?.code;
  if (code === "UNSUPPORTED" || code === "NOT_LOADED" || code === "POLICY" || code === "BUSY") return new AppPortError("writing.UNAVAILABLE", (error as Error).message, { details: { reason: code.toLowerCase() } });
  // Engine and model failures carry their technical message (device lost, out of memory…), never the user's text:
  // only error messages from the engine are passed on, truncated.
  const technical = String((error as Error)?.message ?? error).slice(0, 200);
  if (code === "GENERATION_FAILED") return new AppPortError("INTERNAL_ERROR", "The local model failed while generating. Unload and reload it, or use a rule-based rewrite.", { cause: error, details: { reason: "generation-failed", error: technical } });
  return new AppPortError("INTERNAL_ERROR", "The writing engine failed.", { cause: error, details: { reason: "engine-error", error: technical } });
}

export { WRITING_APPLICATION_ID as APPLICATION_ID };
