import nspell from "nspell";
import { isSentenceStart, matchCase } from "../text.ts";
import { make, type Rule, type RuleContext } from "./context.ts";
import type { Suggestion } from "../types.ts";

/** A Hunspell dictionary as text. Loaded by the host (fs in Node, fetch in an extension). */
export interface HunspellDictionary {
  aff: string;
  dic: string;
}

/** Frequent misspellings with one unambiguous correction: fixed with high confidence and no dictionary search. */
export const COMMON_MISSPELLINGS: Readonly<Record<string, string>> = Object.freeze({
  teh: "the", adn: "and", recieve: "receive", recieved: "received", beleive: "believe", definately: "definitely",
  definatly: "definitely", seperate: "separate", seperately: "separately", occured: "occurred", occurence: "occurrence",
  untill: "until", wich: "which", acheive: "achieve", accross: "across", adress: "address", agian: "again",
  begining: "beginning", calender: "calendar", collegue: "colleague", commited: "committed", concious: "conscious",
  enviroment: "environment", existance: "existence", goverment: "government", grammer: "grammar", happend: "happened",
  immediatly: "immediately", independant: "independent", knowlege: "knowledge", neccessary: "necessary", necesary: "necessary",
  noticable: "noticeable", occassion: "occasion", posession: "possession", publically: "publicly", realy: "really",
  recomend: "recommend", refered: "referred", relevent: "relevant", remeber: "remember", responsability: "responsibility",
  succesful: "successful", successfull: "successful", suprise: "surprise", tommorow: "tomorrow", tomorow: "tomorrow",
  truely: "truly", wierd: "weird", writting: "writing", thier: "their", alot: "a lot", becuase: "because", beacuse: "because",
  freind: "friend", buisness: "business", busines: "business", arguement: "argument", basicly: "basically", completly: "completely",
  finaly: "finally", foward: "forward", fourty: "forty", greatful: "grateful", interupt: "interrupt", libary: "library",
  maintainance: "maintenance", millenium: "millennium", mispell: "misspell", occuring: "occurring", persue: "pursue",
  prefered: "preferred", priviledge: "privilege", reccomend: "recommend", sincerly: "sincerely", thanx: "thanks", truley: "truly",
});

export interface SpellingRuleOptions {
  dictionary: HunspellDictionary;
}

/**
 * Dictionary spell checking (Hunspell en_US via nspell). Policy, to keep false positives rare:
 *   - words in the user's personal dictionary are correct;
 *   - acronyms, words with digits and CamelCase identifiers are not checked;
 *   - an unknown Capitalized word in mid-sentence is probably a name: reported with low confidence, no search.
 */
export function createSpellingRule(options: SpellingRuleOptions): Rule {
  const spell = nspell(options.dictionary.aff, options.dictionary.dic);
  const suggestCache = new Map<string, string[]>();
  const suggest = (w: string): string[] => {
    const hit = suggestCache.get(w);
    if (hit) return hit;
    const found = spell.suggest(w).slice(0, 4);
    if (suggestCache.size > 2000) suggestCache.clear();
    suggestCache.set(w, found);
    return found;
  };

  /** Closed compounds the dictionary lacks ("rollout", "checkout", "setup"): two dictionary words of 3+ letters. */
  const isCompound = (w: string): boolean => {
    if (w.length < 6 || !/^[a-z]+$/.test(w)) return false;
    for (let i = 3; i <= w.length - 3; i++) if (spell.correct(w.slice(0, i)) && spell.correct(w.slice(i))) return true;
    return false;
  };

  return {
    id: "spelling",
    category: "spelling",
    check(ctx: RuleContext): Suggestion[] {
      const accepted = new Set((ctx.profile?.preferences.acceptedWords ?? []).map((w) => w.toLowerCase()));
      const out: Suggestion[] = [];
      for (const tok of ctx.tokens) {
        const w = tok.text.replace(/’/g, "'");
        if (w.length < 2 || accepted.has(w.toLowerCase())) continue;
        if (/^[A-Z]{2,}s?$/.test(w) || /[A-Z]/.test(w.slice(1)) && /[a-z]/.test(w)) continue; // ACRONYM, CamelCase
        const common = COMMON_MISSPELLINGS[w.toLowerCase()];
        if (common) {
          out.push(make({ rule: "spelling.common", category: "spelling", range: tok, text: ctx.text, replacement: matchCase(w, common), explanation: `"${w}" is a common misspelling of "${common}".`, confidence: 0.97 }));
          continue;
        }
        if (spell.correct(w) || isCompound(w.toLowerCase())) continue;
        const capitalized = /^[A-Z]/.test(w);
        const atStart = isSentenceStart(ctx.text, tok.start);
        if (capitalized && !atStart) {
          out.push(make({ rule: "spelling.unknown-name", category: "spelling", range: tok, text: ctx.text, replacement: null, explanation: `"${w}" is not in the dictionary. If it is a name, add it to your dictionary.`, confidence: 0.3 }));
          continue;
        }
        const lower = w.toLowerCase();
        if (capitalized && spell.correct(lower)) continue;
        // Dictionary search is slow for long unknown words, which at a sentence start are usually names.
        if (capitalized && w.length > 9) {
          out.push(make({ rule: "spelling.unknown-name", category: "spelling", range: tok, text: ctx.text, replacement: null, explanation: `"${w}" is not in the dictionary. If it is a name, add it to your dictionary.`, confidence: 0.3 }));
          continue;
        }
        const candidates = suggest(lower).map((c) => (capitalized ? matchCase(w, c) : c));
        const [best, ...rest] = candidates;
        out.push(
          make({
            rule: "spelling.dictionary",
            category: "spelling",
            range: tok,
            text: ctx.text,
            replacement: best ?? null,
            alternatives: rest,
            explanation: best ? `"${w}" is not in the dictionary. Did you mean "${best}"?` : `"${w}" is not in the dictionary.`,
            confidence: best ? (rest.length === 0 ? 0.9 : 0.75) : 0.5,
          }),
        );
      }
      return out;
    },
  };
}
