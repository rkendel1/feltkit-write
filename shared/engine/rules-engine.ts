import { createContext, RULES_ENGINE_ID, RULES_ENGINE_VERSION, type Rule } from "./rules/context.ts";
import { GRAMMAR_RULES } from "./rules/grammar.ts";
import { PUNCTUATION_RULES } from "./rules/punctuation.ts";
import { createSpellingRule, type HunspellDictionary } from "./rules/spelling.ts";
import { STYLE_RULES } from "./rules/style.ts";
import type { CheckRequest, IssueCategory, Suggestion, WritingEngine } from "./types.ts";

export interface RulesEngineOptions {
  /** Without a dictionary the engine still checks grammar, punctuation and style; spelling is omitted. */
  dictionary?: HunspellDictionary;
  /** Extra rules, e.g. a site- or organization-specific rule set. */
  rules?: readonly Rule[];
}

/** The deterministic engine: rules and a dictionary. No model, no network. */
export function createRulesEngine(options: RulesEngineOptions = {}): WritingEngine {
  const rules: Rule[] = [...(options.dictionary ? [createSpellingRule({ dictionary: options.dictionary })] : []), ...GRAMMAR_RULES, ...PUNCTUATION_RULES, ...STYLE_RULES, ...(options.rules ?? [])];
  const categories = [...new Set<IssueCategory>(["grammar", "punctuation", "clarity", "redundancy", "conciseness", "tone", "terminology", ...(options.dictionary ? (["spelling"] as const) : []), ...(options.rules ?? []).map((r) => r.category)])];
  return {
    id: RULES_ENGINE_ID,
    version: RULES_ENGINE_VERSION,
    origin: "deterministic",
    categories,
    async check(request: CheckRequest, signal?: AbortSignal): Promise<Suggestion[]> {
      const ctx = createContext(request.text, request.profile);
      const allowed = request.categories ? new Set(request.categories) : null;
      const out: Suggestion[] = [];
      for (const rule of rules) {
        signal?.throwIfAborted();
        for (const s of rule.check(ctx)) if (!allowed || allowed.has(s.category)) out.push(s);
      }
      return out;
    },
  };
}
