import type { WritingProfile } from "@feltkit-write/profile";
import { isProtected, protectedRanges, sentences, suggestionId, words, type Token } from "../text.ts";
import type { IssueCategory, Suggestion, SuggestionKind, TextRange } from "../types.ts";

export const RULES_ENGINE_ID = "feltkit-write.rules";
export const RULES_ENGINE_VERSION = "0.1.0";

export interface RuleContext {
  text: string;
  tokens: Token[];
  sentences: TextRange[];
  protected: TextRange[];
  profile: WritingProfile | undefined;
  isProtected(range: TextRange): boolean;
}

export interface Rule {
  id: string;
  category: IssueCategory;
  check(ctx: RuleContext): Suggestion[];
}

export function createContext(text: string, profile?: WritingProfile): RuleContext {
  const prot = protectedRanges(text);
  return {
    text,
    tokens: words(text).filter((t) => !isProtected(t, prot)),
    sentences: sentences(text),
    protected: prot,
    profile,
    isProtected: (r) => isProtected(r, prot),
  };
}

export interface MakeOptions {
  rule: string;
  category: IssueCategory;
  range: TextRange;
  text: string;
  replacement: string | null;
  explanation: string;
  confidence?: number;
  alternatives?: string[];
  kind?: SuggestionKind;
}

export function make(o: MakeOptions): Suggestion {
  const original = o.text.slice(o.range.start, o.range.end);
  return {
    id: suggestionId(o.rule, o.range, original),
    category: o.category,
    kind: o.kind ?? (o.replacement === null ? "observation" : "correction"),
    original,
    replacement: o.replacement,
    alternatives: o.alternatives ?? [],
    explanation: o.explanation,
    ...(o.confidence !== undefined ? { confidence: o.confidence } : {}),
    range: { start: o.range.start, end: o.range.end },
    requiresApproval: true,
    provenance: { origin: "deterministic", engine: RULES_ENGINE_ID, engineVersion: RULES_ENGINE_VERSION, rule: o.rule },
  };
}

/** Escapes a phrase for a case-insensitive whole-word regular expression; internal spaces match any run of spaces. */
export function phrasePattern(phrase: string): RegExp {
  const body = phrase
    .trim()
    .split(/\s+/)
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("[ \\t]+");
  return new RegExp(`(?<![\\w'’])${body}(?![\\w'’])`, "gi");
}
