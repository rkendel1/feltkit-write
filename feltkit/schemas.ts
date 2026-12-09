/**
 * Output contracts of the writing capabilities: AppPort publishes and enforces them. They mirror the engine's
 * types in shared/engine/types.ts.
 */
import { s } from "@feltdb/feltkit";

const range = s.object({ start: s.integer(), end: s.integer() });

const provenance = s.object({
  origin: s.enum(["deterministic", "ai"] as const),
  engine: s.string(),
  engineVersion: s.string(),
  rule: s.optional(s.string()),
  provider: s.optional(s.string()),
  model: s.optional(s.string()),
});

export const Suggestion = s.object({
  id: s.string(),
  category: s.string(),
  kind: s.enum(["correction", "rewrite", "observation"] as const),
  original: s.string(),
  replacement: s.nullable(s.string()),
  alternatives: s.array(s.string()),
  explanation: s.string(),
  confidence: s.optional(s.number()),
  range: s.optional(range),
  requiresApproval: s.boolean(),
  provenance,
});

export const CheckResult = s.object({
  suggestions: s.array(Suggestion),
  engines: s.array(s.object({ engine: s.string(), version: s.string(), origin: s.enum(["deterministic", "ai"] as const), durationMs: s.number(), error: s.optional(s.string()) })),
  durationMs: s.number(),
});

export const CorrectResult = s.object({
  original: s.string(),
  corrected: s.string(),
  applied: s.array(Suggestion),
  needsReview: s.array(Suggestion),
  requiresApproval: s.literal(true),
});

export const ToneReport = s.object({
  formality: s.number(),
  confidence: s.number(),
  signals: s.array(s.object({ label: s.string(), evidence: s.array(s.object({ text: s.string(), range })) })),
  readability: s.object({ words: s.integer(), sentences: s.integer(), averageSentenceWords: s.number(), longestSentenceWords: s.integer(), fleschReadingEase: s.optional(s.number()) }),
  provenance,
});

export const RewriteResult = s.object({
  original: s.string(),
  rewritten: s.string(),
  goal: s.string(),
  unchanged: s.boolean(),
  meaning: s.object({ preserved: s.boolean(), warnings: s.array(s.string()) }),
  requiresApproval: s.literal(true),
  provenance,
  durationMs: s.number(),
});

const preferences = s.object({
  tone: s.enum(["neutral", "friendly", "professional", "confident", "casual"] as const),
  formality: s.enum(["casual", "neutral", "formal"] as const),
  maxSentenceWords: s.integer(),
  acceptedWords: s.array(s.string()),
  vocabularies: s.array(s.enum(["business", "technical", "informal"] as const)),
  phrasesToAvoid: s.array(s.object({ phrase: s.string(), suggestion: s.optional(s.string()), reason: s.optional(s.string()) })),
  preferredTerms: s.array(s.object({ use: s.string(), insteadOf: s.array(s.string()) })),
  contractions: s.enum(["allow", "avoid"] as const),
  passiveVoice: s.enum(["flag", "ignore"] as const),
  notes: s.string(),
});

export const Profile = s.object({ name: s.string(), aiEnabled: s.boolean(), stored: s.boolean(), preferences });
