import type { WritingProfile } from "@feltkit-write/profile";

/** What kind of problem a suggestion addresses. */
export type IssueCategory =
  | "spelling"
  | "grammar"
  | "punctuation"
  | "clarity"
  | "redundancy"
  | "conciseness"
  | "tone"
  | "terminology";

export const ISSUE_CATEGORIES: readonly IssueCategory[] = ["spelling", "grammar", "punctuation", "clarity", "redundancy", "conciseness", "tone", "terminology"];

/**
 * - `correction`: a specific replacement for a specific span.
 * - `rewrite`: a replacement for a whole sentence, paragraph or selection.
 * - `observation`: something worth knowing, with no automatic replacement (e.g. "this sentence is long").
 */
export type SuggestionKind = "correction" | "rewrite" | "observation";

/** Deterministic suggestions come from rules and dictionaries; AI suggestions come from a model. */
export type SuggestionOrigin = "deterministic" | "ai";

/** UTF-16 code-unit offsets into the text that was checked. `end` is exclusive. */
export interface TextRange {
  start: number;
  end: number;
}

export interface Provenance {
  origin: SuggestionOrigin;
  /** The engine or rewriter that produced it (e.g. "feltkit-write.rules"). */
  engine: string;
  engineVersion: string;
  /** The rule that fired, for deterministic suggestions. */
  rule?: string;
  /** The inference provider and model, for AI suggestions. */
  provider?: string;
  model?: string;
}

/** The normalized suggestion format every engine returns. */
export interface Suggestion {
  /** Stable for the same rule, span and text: lets a consumer dismiss or ignore it. */
  id: string;
  category: IssueCategory;
  kind: SuggestionKind;
  /** The exact text the suggestion is about. */
  original: string;
  /** The proposed replacement, or null for an observation. */
  replacement: string | null;
  /** Other acceptable replacements, best first. */
  alternatives: string[];
  /** A short, human explanation of why. */
  explanation: string;
  /** 0..1 where meaningful; omitted where a number would be invented. */
  confidence?: number;
  range?: TextRange;
  /**
   * Whether applying it needs the user's approval. Always true in this version: FeltKit Write never changes
   * user content on its own.
   */
  requiresApproval: boolean;
  provenance: Provenance;
}

export interface CheckRequest {
  text: string;
  /** Restrict to these categories. Default: all the engine supports. */
  categories?: readonly IssueCategory[];
  profile?: WritingProfile;
}

/** A source of suggestions. Add an engine without changing any consumer. */
export interface WritingEngine {
  readonly id: string;
  readonly version: string;
  readonly origin: SuggestionOrigin;
  readonly categories: readonly IssueCategory[];
  check(request: CheckRequest, signal?: AbortSignal): Promise<Suggestion[]>;
}

export type RewriteGoal =
  | "fix-grammar"
  | "improve-clarity"
  | "concise"
  | "professional"
  | "friendly"
  | "confident"
  | "preserve-voice";

export const REWRITE_GOALS: readonly RewriteGoal[] = ["fix-grammar", "improve-clarity", "concise", "professional", "friendly", "confident", "preserve-voice"];

export type RewriteScope = "sentence" | "paragraph" | "selection";

export interface RewriteRequest {
  text: string;
  goal: RewriteGoal;
  scope: RewriteScope;
  profile?: WritingProfile;
}

/** A deterministic check that a rewrite kept what must not change (numbers, names, links, negations...). */
export interface MeaningCheck {
  preserved: boolean;
  warnings: string[];
}

/** How a model generation went, as measured by the provider. */
export interface GenerationStats {
  /** Time from request to the first streamed text. */
  firstTokenMs: number | null;
  /** Streamed text deltas (about one token each for WebLLM). */
  chunks: number;
  decodeChunksPerSecond: number | null;
  /** The generation limit that applied. */
  maxTokens: number;
}

export interface RewriteResult {
  original: string;
  rewritten: string;
  goal: RewriteGoal;
  /** True when the rewriter produced no change. */
  unchanged: boolean;
  meaning: MeaningCheck;
  requiresApproval: true;
  provenance: Provenance;
  durationMs: number;
  /** Present for model rewrites. */
  generation?: GenerationStats;
}

export interface Rewriter {
  readonly id: string;
  readonly version: string;
  readonly origin: SuggestionOrigin;
  readonly goals: readonly RewriteGoal[];
  /** Whether it can run now (e.g. a model is loaded). */
  available(): boolean;
  rewrite(request: RewriteRequest, signal?: AbortSignal): Promise<RewriteResult>;
}

export type ToneLabel = "formal" | "casual" | "confident" | "tentative" | "friendly" | "direct" | "urgent" | "negative" | "apologetic";

export interface ToneSignal {
  label: ToneLabel;
  /** The phrase that indicates it, and where. */
  evidence: { text: string; range: TextRange }[];
}

export interface ToneReport {
  /** -1 (very casual) .. 1 (very formal). */
  formality: number;
  /** -1 (very tentative) .. 1 (very confident). */
  confidence: number;
  /** Labels with evidence, strongest first. */
  signals: ToneSignal[];
  readability: {
    words: number;
    sentences: number;
    averageSentenceWords: number;
    longestSentenceWords: number;
    /** Flesch reading ease (higher is easier). Omitted for fewer than 3 words. */
    fleschReadingEase?: number;
  };
  provenance: Provenance;
}

/**
 * The narrow interface an AI rewriter needs from an inference provider. Any provider (WebLLM, WASM, remote,
 * organization-managed) that satisfies it can be used; the engine never imports a provider.
 */
export interface TextGenerator {
  describe(): { provider: string; model: string | null; locality: "on-device" | "remote"; ready: boolean };
  generate(
    messages: { role: "system" | "user" | "assistant"; content: string }[],
    options: { signal?: AbortSignal; maxTokens?: number; temperature?: number },
  ): Promise<{ text: string; stats?: Omit<GenerationStats, "maxTokens"> }>;
}
