import nspell from "nspell";
import { isSentenceStart, matchCase } from "../text.ts";
import { make, type Rule, type RuleContext } from "./context.ts";
import type { Suggestion } from "../types.ts";
import { VOCABULARY_IDS, vocabularyOf, type VocabularyId } from "../vocabulary.ts";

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

// ---- candidate ranking ------------------------------------------------------------------------------------------

const KEYBOARD = ["qwertyuiop", "asdfghjkl", "zxcvbnm"];
const KEY_POS = new Map<string, [number, number]>();
KEYBOARD.forEach((row, r) => [...row].forEach((c, i) => KEY_POS.set(c, [r, i + r * 0.5])));
const adjacentKeys = (a: string, b: string) => {
  const p = KEY_POS.get(a);
  const q = KEY_POS.get(b);
  return !!p && !!q && Math.abs(p[0] - q[0]) <= 1 && Math.abs(p[1] - q[1]) <= 1.01;
};
const VOWELS = new Set("aeiouy");

type Edit = "transposition" | "missing letter" | "extra letter" | "doubled letter" | "wrong letter" | "apostrophe" | "several letters";

/**
 * Weighted Damerau–Levenshtein cost of turning the typed word into a candidate. Weights follow how people
 * mistype: swapped letters, doubled or undoubled letters, vowel slips and neighbouring keys are cheap; changing
 * the first letter is expensive (people rarely get it wrong).
 */
export function typoCost(typed: string, cand: string): { cost: number; edit: Edit } {
  const a = typed;
  const b = cand;
  const n = a.length;
  const m = b.length;
  const d: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  const op: Edit[][] = Array.from({ length: n + 1 }, () => new Array<Edit>(m + 1).fill("wrong letter"));
  const ins = (j: number) => (b[j - 1] === "'" ? 0.3 : b[j - 1] === b[j - 2] || b[j - 1] === b[j] ? 0.5 : VOWELS.has(b[j - 1]!) ? 0.8 : 1);
  const del = (i: number) => (a[i - 1] === "'" ? 0.3 : a[i - 1] === a[i - 2] || a[i - 1] === a[i] ? 0.5 : VOWELS.has(a[i - 1]!) ? 0.8 : 1);
  for (let i = 1; i <= n; i++) (d[i]![0] = d[i - 1]![0]! + del(i)), (op[i]![0] = "extra letter");
  for (let j = 1; j <= m; j++) (d[0]![j] = d[0]![j - 1]! + ins(j)), (op[0]![j] = "missing letter");
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const x = a[i - 1]!;
      const y = b[j - 1]!;
      const sub = x === y ? 0 : adjacentKeys(x, y) ? 0.6 : VOWELS.has(x) && VOWELS.has(y) ? 0.7 : 1;
      let best = d[i - 1]![j - 1]! + sub;
      let o: Edit = x === y ? op[i - 1]![j - 1]! : "wrong letter";
      const di = d[i - 1]![j]! + del(i);
      if (di < best) (best = di), (o = a[i - 1] === "'" ? "apostrophe" : a[i - 1] === a[i - 2] || a[i - 1] === a[i] ? "doubled letter" : "extra letter");
      const ij = d[i]![j - 1]! + ins(j);
      if (ij < best) (best = ij), (o = b[j - 1] === "'" ? "apostrophe" : b[j - 1] === b[j - 2] || b[j - 1] === b[j] ? "doubled letter" : "missing letter");
      if (i > 1 && j > 1 && x === b[j - 2] && a[i - 2] === y && d[i - 2]![j - 2]! + 0.6 < best) (best = d[i - 2]![j - 2]! + 0.6), (o = "transposition");
      d[i]![j] = best;
      op[i]![j] = o;
    }
  }
  let cost = d[n]![m]!;
  if (a[0] !== b[0]) cost += 0.4;
  if (a[n - 1] !== b[m - 1]) cost += 0.2; // word endings are usually typed right ("flakey" → flaky, not flake)
  return { cost: Math.round(cost * 100) / 100, edit: cost > 1.2 ? "several letters" : op[n]![m]! };
}

const LETTERS = "abcdefghijklmnopqrstuvwxyz";

/** British spellings → American, for an en-US dictionary: "colour", "organise", "travelling", "centre", "catalogue". */
const BRITISH: [RegExp, string][] = [
  [/our(s|ed|ing|ful|ite|ites|able)?$/, "or$1"],
  [/is(e|es|ed|ing|ation|ations|er|ers)$/, "iz$1"],
  [/ys(e|es|ed|ing)$/, "yz$1"],
  [/([^aeiou])re(s|d)?$/, "$1er$2"],
  [/ll(ed|ing|er|ers|or|ors)$/, "l$1"],
  [/ogue(s)?$/, "og$1"],
  [/ence(s)?$/, "ense$1"],
  [/mme(s)?$/, "m$1"],
];

/** Every string one edit away (deletion, transposition, substitution, insertion incl. an apostrophe). */
function edits1(w: string): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i <= w.length; i++) {
    const l = w.slice(0, i);
    const r = w.slice(i);
    if (r) out.add(l + r.slice(1));
    if (r.length > 1) out.add(l + r[1] + r[0] + r.slice(2));
    for (const c of LETTERS) {
      if (r) out.add(l + c + r.slice(1));
      out.add(l + c + r);
    }
    if (i > 0 && i < w.length) out.add(`${l}'${r}`);
  }
  out.delete(w);
  return out;
}

const EXPLAIN: Record<Edit, string> = {
  transposition: "two letters look swapped",
  "missing letter": "a letter looks missing",
  "extra letter": "there looks to be an extra letter",
  "doubled letter": "a letter looks doubled or undoubled",
  "wrong letter": "one letter looks mistyped",
  apostrophe: "the apostrophe is missing or misplaced",
  "several letters": "it is not in the dictionary",
};

/**
 * Dictionary spell checking (Hunspell en_US via nspell) with vocabulary packs, the user's dictionary,
 * inflection awareness and typo-model ranking. Policy, to keep false positives rare without hiding real typos:
 *   - words in the user's dictionary or a selected vocabulary pack are correct;
 *   - acronyms, words with digits and CamelCase identifiers are not checked;
 *   - a regular inflection of a known word ("learnings", "onboarded") is correct, unless the inflection is
 *     itself a classic misspelling of another known form ("begining" for "beginning");
 *   - an unknown Capitalized word in mid-sentence is probably a name: low confidence, no search;
 *   - candidates are ranked by how people mistype and by the rest of the document; confidence depends on how
 *     close and how clearly ahead the best candidate is;
 *   - an unknown word with no close candidate, or one used consistently throughout the text, is reported as an
 *     unknown word (add it to your dictionary), not as a misspelling.
 */
export function createSpellingRule(options: SpellingRuleOptions): Rule {
  const spell = nspell(options.dictionary.aff, options.dictionary.dic);
  const suggestCache = new Map<string, string[]>();
  const suggest = (w: string): string[] => {
    const hit = suggestCache.get(w);
    if (hit) return hit;
    const found = spell.suggest(w).slice(0, 8);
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
      const prefs = ctx.profile?.preferences;
      const accepted = new Set((prefs?.acceptedWords ?? []).map((w) => w.toLowerCase()));
      const packs = (prefs?.vocabularies ?? VOCABULARY_IDS) as readonly VocabularyId[];
      const known = (w: string) => spell.correct(w) || accepted.has(w) || vocabularyOf(w, packs) !== null;

      /** "learnings" = learning + s; guarded against "begining" (beginning), "makeing" (making), "flys" (flies). */
      const isInflection = (w: string): boolean => {
        if (!/^[a-z]+$/.test(w)) return false;
        for (const suffix of ["ings", "ers", "ing", "ed", "er", "es", "s"]) {
          if (!w.endsWith(suffix)) continue;
          const stem = w.slice(0, -suffix.length);
          for (const s of [stem, `${stem}e`]) {
            if (s.length < 4 || !known(s)) continue;
            const last = s[s.length - 1]!;
            if (/^[aeiou]/.test(suffix) && /[^aeiou][aeiou][^aeiouwxy]$/.test(s) && spell.correct(s + last + suffix)) return false;
            if (/^[aeiou]/.test(suffix) && last === "e" && s === stem) return false;
            if (/[^aeiou]y$/.test(s) && /^(s|ed|er)$/.test(suffix)) return false;
            return true;
          }
        }
        return false;
      };

      // Words written the same way more than once: consistent usage suggests a deliberate term.
      const counts = new Map<string, number>();
      for (const t of ctx.tokens) counts.set(t.text, (counts.get(t.text) ?? 0) + 1);
      const docWords = new Set(ctx.tokens.map((t) => t.text.toLowerCase()));

      const unknownWord = (tok: { start: number; end: number }, w: string, confidence: number) =>
        make({ rule: "spelling.unknown", category: "spelling", range: tok, text: ctx.text, replacement: null, explanation: `"${w}" isn't in the dictionary. If it's spelled correctly, add it to your dictionary.`, confidence });

      const out: Suggestion[] = [];
      for (const tok of ctx.tokens) {
        const w = tok.text.replace(/’/g, "'");
        const lower = w.toLowerCase();
        if (w.length < 2 || accepted.has(lower)) continue;
        if (/^[A-Z]{2,}s?$/.test(w) || /[A-Z]/.test(w.slice(1)) && /[a-z]/.test(w)) continue; // ACRONYM, CamelCase
        const common = COMMON_MISSPELLINGS[lower];
        if (common) {
          out.push(make({ rule: "spelling.common", category: "spelling", range: tok, text: ctx.text, replacement: matchCase(w, common), explanation: `"${w}" is a common misspelling of "${common}".`, confidence: 0.97 }));
          continue;
        }
        if (spell.correct(w) || vocabularyOf(lower, packs)) continue;
        const capitalized = /^[A-Z]/.test(w);
        if (capitalized && known(lower)) continue;
        if (isInflection(lower)) continue;
        const american = BRITISH.map(([re, to]) => lower.replace(re, to)).find((c) => c !== lower && spell.correct(c));
        if (american) {
          // A correct British spelling, not a typo: mentioned for consistency, below the default threshold.
          const fix = matchCase(w, american);
          out.push(make({ rule: "spelling.variant", category: "spelling", range: tok, text: ctx.text, replacement: fix, explanation: `"${w}" is the British spelling; American English uses "${fix}".`, confidence: 0.4 }));
          continue;
        }
        const atStart = isSentenceStart(ctx.text, tok.start);
        if (capitalized && !atStart) {
          out.push(make({ rule: "spelling.unknown-name", category: "spelling", range: tok, text: ctx.text, replacement: null, explanation: `"${w}" isn't in the dictionary. If it's a name, add it to your dictionary.`, confidence: 0.3 }));
          continue;
        }

        // Candidates: everything one edit away that is a known word; the dictionary's own (slower, wider) search
        // only when there is none, and not for capitalized words (often names; the search is slow for them).
        let pool = [...edits1(lower)].filter((c) => known(c));
        if (!pool.length && !capitalized && lower.length <= 14) pool = suggest(lower).map((c) => c.toLowerCase());
        const ranked = [...new Set(pool)]
          .map((c) => {
            const { cost, edit } = typoCost(lower, c);
            // The same word elsewhere in the text is strong evidence for it.
            const score = cost - (docWords.has(c) ? 0.3 : 0);
            return { c, cost, score, edit };
          })
          .sort((x, y) => x.score - y.score || x.c.localeCompare(y.c));
        const best = ranked[0];
        // A closed compound of two dictionary words ("rollout") is fine unless it is a near miss of a real word
        // ("forcast" is for+cast, but forecast is one vowel away).
        if ((!best || best.cost > 0.8) && isCompound(lower)) continue;
        if (!best || best.cost > 2.2) {
          // Shown (no replacement) so the person can add it to their dictionary; names stay quiet.
          out.push(unknownWord(tok, w, capitalized ? 0.3 : 0.6));
          continue;
        }
        if ((counts.get(tok.text) ?? 0) > 1 && best.cost > 0.6) {
          out.push(unknownWord(tok, w, 0.45));
          continue;
        }
        if (capitalized && atStart && best.cost > 1) {
          // Probably a name at the start of a sentence ("Zainab joined…"): no confident correction.
          out.push(unknownWord(tok, w, 0.3));
          continue;
        }
        const gap = ranked[1] ? ranked[1].score - best.score : Infinity;
        const confidence = best.cost <= 0.6 && gap >= 0.3 ? 0.92 : best.cost <= 1 && gap >= 0.3 ? 0.86 : best.cost <= 1 ? 0.72 : 0.62;
        const shown = ranked.slice(0, 4).map((r) => (capitalized ? matchCase(w, r.c) : r.c));
        out.push(
          make({
            rule: "spelling.dictionary",
            category: "spelling",
            range: tok,
            text: ctx.text,
            replacement: shown[0]!,
            alternatives: shown.slice(1),
            explanation: `"${w}" isn't in the dictionary; ${EXPLAIN[best.edit]}. Did you mean "${shown[0]}"?`,
            confidence,
          }),
        );
      }
      return out;
    },
  };
}
