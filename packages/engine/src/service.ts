import type { WritingProfile } from "@feltkit-write/profile";
import { applyNonOverlapping, mergeSuggestions } from "./merge.ts";
import { RewriteUnavailableError } from "./rewrite.ts";
import { analyzeTone } from "./tone.ts";
import type { CheckRequest, IssueCategory, RewriteGoal, RewriteRequest, RewriteResult, Rewriter, Suggestion, ToneReport, WritingEngine } from "./types.ts";

const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

export interface EngineRun {
  engine: string;
  version: string;
  origin: "deterministic" | "ai";
  durationMs: number;
  /** Set when this engine failed; the other engines' suggestions are still returned. */
  error?: string;
}

export interface CheckResult {
  suggestions: Suggestion[];
  engines: EngineRun[];
  durationMs: number;
}

export interface CorrectResult {
  original: string;
  /** The text with every confident, meaning-preserving correction applied: a proposal, not applied anywhere. */
  corrected: string;
  applied: Suggestion[];
  /** Corrections that need the person's judgment (lower confidence, several alternatives). */
  needsReview: Suggestion[];
  requiresApproval: true;
}

export interface RewriteOptions {
  /** When false, AI rewriters are not used even if available. */
  allowAI: boolean;
}

export interface WritingServiceOptions {
  engines: readonly WritingEngine[];
  rewriters?: readonly Rewriter[];
}

/** Corrections that only fix errors (never reword): what "correct" may apply. */
const CORRECTION_CATEGORIES: readonly IssueCategory[] = ["spelling", "grammar", "punctuation"];
const CORRECT_THRESHOLD = 0.85;

/**
 * The writing capability as consumers see it: check, correct, rewrite, analyze. It composes any number of
 * engines and rewriters; adding one changes no consumer.
 */
export class WritingService {
  #engines: WritingEngine[];
  #rewriters: Rewriter[];

  constructor(options: WritingServiceOptions) {
    this.#engines = [...options.engines];
    this.#rewriters = [...(options.rewriters ?? [])];
  }

  describe() {
    return {
      engines: this.#engines.map((e) => ({ id: e.id, version: e.version, origin: e.origin, categories: [...e.categories] })),
      rewriters: this.#rewriters.map((r) => ({ id: r.id, version: r.version, origin: r.origin, goals: [...r.goals], available: r.available() })),
    };
  }

  async check(request: CheckRequest, signal?: AbortSignal): Promise<CheckResult> {
    const t0 = now();
    const runs: EngineRun[] = [];
    const lists = await Promise.all(
      this.#engines.map(async (engine) => {
        const t = now();
        try {
          const list = await engine.check(request, signal);
          runs.push({ engine: engine.id, version: engine.version, origin: engine.origin, durationMs: Math.round((now() - t) * 10) / 10 });
          return list;
        } catch (error) {
          if (signal?.aborted) throw error;
          runs.push({ engine: engine.id, version: engine.version, origin: engine.origin, durationMs: Math.round(now() - t), error: (error as Error).message });
          return [];
        }
      }),
    );
    return { suggestions: mergeSuggestions(lists), engines: runs, durationMs: Math.round((now() - t0) * 10) / 10 };
  }

  /** Proposes a corrected text from deterministic, high-confidence error fixes only. Never rewords. */
  async correct(request: { text: string; profile?: WritingProfile }, signal?: AbortSignal): Promise<CorrectResult> {
    const { suggestions } = await this.check({ text: request.text, categories: CORRECTION_CATEGORIES, ...(request.profile ? { profile: request.profile } : {}) }, signal);
    const safe = suggestions.filter((s) => s.replacement !== null && s.provenance.origin === "deterministic" && (s.confidence ?? 0) >= CORRECT_THRESHOLD);
    const { text, applied } = applyNonOverlapping(request.text, safe);
    return {
      original: request.text,
      corrected: text,
      applied,
      needsReview: suggestions.filter((s) => s.replacement !== null && !applied.includes(s)),
      requiresApproval: true,
    };
  }

  /** Chooses a rewriter: an available AI rewriter when allowed, otherwise a deterministic one for the goal. */
  async rewrite(request: RewriteRequest, options: RewriteOptions, signal?: AbortSignal): Promise<RewriteResult> {
    const candidates = this.#rewriters.filter((r) => r.goals.includes(request.goal) && r.available() && (options.allowAI || r.origin !== "ai"));
    const chosen = candidates.find((r) => r.origin === "ai") ?? candidates[0];
    if (!chosen) {
      const aiCould = this.#rewriters.some((r) => r.origin === "ai" && r.goals.includes(request.goal));
      throw new RewriteUnavailableError(
        options.allowAI
          ? `"${request.goal}" needs a local model. Download and load one in FeltKit Write settings.`
          : aiCould
            ? `"${request.goal}" needs AI, which is turned off. Turn it on in FeltKit Write settings, or use "Fix grammar" or "Make concise", which work without AI.`
            : `No rewriter supports "${request.goal}".`,
      );
    }
    return chosen.rewrite(request, signal);
  }

  /** Which goals can be served right now, and how. */
  rewriteAvailability(allowAI: boolean): Record<RewriteGoal, "ai" | "deterministic" | "unavailable"> {
    const goals: RewriteGoal[] = ["fix-grammar", "improve-clarity", "concise", "professional", "friendly", "confident", "preserve-voice"];
    return Object.fromEntries(
      goals.map((g) => {
        const rs = this.#rewriters.filter((r) => r.goals.includes(g) && r.available() && (allowAI || r.origin !== "ai"));
        return [g, rs.some((r) => r.origin === "ai") ? "ai" : rs.length ? "deterministic" : "unavailable"];
      }),
    ) as Record<RewriteGoal, "ai" | "deterministic" | "unavailable">;
  }

  analyze(text: string): ToneReport {
    return analyzeTone(text);
  }
}
