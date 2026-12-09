import { vocabularyOf } from "../vocabulary.ts";
import { capitalize, isSentenceStart, matchCase } from "../text.ts";
import { make, phrasePattern, type Rule, type RuleContext } from "./context.ts";
import type { Suggestion } from "../types.ts";

/** Doubled words that are grammatical ("that that", "had had"). */
const LEGIT_DOUBLES = new Set(["that", "had", "do", "can", "bye", "no", "so", "very", "really", "far", "ha", "la", "knock", "blah", "tut", "chop", "yada", "murmur", "pom"]);

const repeatedWord: Rule = {
  id: "grammar.repeated-word",
  category: "grammar",
  check(ctx) {
    const out: Suggestion[] = [];
    for (let i = 1; i < ctx.tokens.length; i++) {
      const a = ctx.tokens[i - 1]!;
      const b = ctx.tokens[i]!;
      if (a.text.toLowerCase() !== b.text.toLowerCase() || LEGIT_DOUBLES.has(b.text.toLowerCase())) continue;
      // "What it is is…", "All it is is…" are grammatical; "This is is…" is a typo.
      if (b.text.toLowerCase() === "is" && /^(?:what|all)$/i.test(ctx.tokens[i - 3]?.text ?? "")) continue;
      const between = ctx.text.slice(a.end, b.start);
      if (!/^[ \t]+$/.test(between)) continue;
      out.push(make({ rule: this.id, category: "grammar", range: { start: a.start, end: b.end }, text: ctx.text, replacement: a.text, explanation: `"${b.text}" is repeated.`, confidence: 0.95 }));
    }
    return out;
  },
};

// Words starting with a vowel letter but a consonant sound, and the reverse.
const A_BEFORE = /^(?:uni(?!nt|mp|nf|nh|ns|nd|nl|nv|nk|nc)|use|usu|uti|ura|uro|ure|eu|ewe|one|once|ubiq|ufo)/i;
const AN_BEFORE = /^(?:hour|honest|honou?r|heir|herb(?!al|s?t))/i;
// Acronyms read letter by letter: "an FBI agent", "an MBA", "a URL".
const AN_LETTERS = /^[AEFHILMNORSX]/;

function wantsAn(word: string): boolean | null {
  if (/^[A-Z]{2,}$/.test(word)) return AN_LETTERS.test(word);
  if (/^\d/.test(word)) return /^(?:8|11|18)/.test(word);
  if (AN_BEFORE.test(word)) return true;
  if (A_BEFORE.test(word)) return false;
  return /^[aeiou]/i.test(word);
}

const articles: Rule = {
  id: "grammar.article",
  category: "grammar",
  check(ctx) {
    const out: Suggestion[] = [];
    const re = /\b(a|an)([ \t]+)([A-Za-z0-9][\w-]*)/gi;
    for (let m = re.exec(ctx.text); m; m = re.exec(ctx.text)) {
      const article = m[1]!;
      const next = m[3]!;
      const range = { start: m.index, end: m.index + article.length };
      if (ctx.isProtected({ start: m.index, end: m.index + m[0].length })) continue;
      if (article === "A" && /^[A-Z]/.test(next) && !isSentenceStart(ctx.text, m.index)) continue; // "Plan A Is", initials
      const an = wantsAn(next);
      if (an === null) continue;
      const isAn = article.toLowerCase() === "an";
      if (an === isAn) continue;
      const fixed = matchCase(article, an ? "an" : "a");
      out.push(make({ rule: this.id, category: "grammar", range, text: ctx.text, replacement: fixed, explanation: an ? `Use "an" before a vowel sound ("an ${next}").` : `Use "a" before a consonant sound ("a ${next}").`, confidence: 0.9 }));
    }
    return out;
  },
};

const lowercaseI: Rule = {
  id: "grammar.pronoun-i",
  category: "grammar",
  check(ctx) {
    const out: Suggestion[] = [];
    for (const tok of ctx.tokens) {
      const m = /^i(['’](?:m|ve|ll|d))?$/.exec(tok.text);
      if (!m) continue;
      out.push(make({ rule: this.id, category: "grammar", range: tok, text: ctx.text, replacement: "I" + (m[1] ?? ""), explanation: 'The pronoun "I" is always capitalized.', confidence: 0.97 }));
    }
    return out;
  },
};

const sentenceCapital: Rule = {
  id: "grammar.sentence-capital",
  category: "grammar",
  check(ctx) {
    const out: Suggestion[] = [];
    const starts = ctx.sentences.map((s) => ctx.tokens.find((t) => t.start >= s.start && t.start < s.end && t.start === firstWordStart(ctx.text, s.start)));
    // Deliberate lowercase register (chat): no sentence starts with a capital. Still mentioned, below the default threshold.
    const lowercaseRegister = !starts.some((t) => t && /^[A-Z]/.test(t.text) && t.text !== "I");
    for (const [i, s] of ctx.sentences.entries()) {
      const tok = starts[i];
      if (!tok) continue;
      if (!/^[a-z]/.test(tok.text) || tok.text === "i") continue;
      // Only sentences that end like sentences: avoids flagging list items, fragments and lowercase brands in chat.
      if (!/[.!?]["'”’)]*$/.test(ctx.text.slice(s.start, s.end)) || ctx.sentences.length < 2 && s.end - s.start < 25) continue;
      // Chat abbreviations ("btw", "omg") are conventionally lowercase.
      const chat = vocabularyOf(tok.text, ["informal"]) !== null && tok.text.length <= 4;
      out.push(make({ rule: this.id, category: "grammar", range: tok, text: ctx.text, replacement: capitalize(tok.text), explanation: "Start a sentence with a capital letter.", confidence: lowercaseRegister || chat ? 0.5 : 0.85 }));
    }
    return out;
  },
};

function firstWordStart(text: string, from: number): number {
  let i = from;
  while (i < text.length && !/[A-Za-z]/.test(text[i]!)) i++;
  return i;
}

/** Fixed phrase corrections: [pattern, replacement, explanation, confidence]. */
const PHRASES: [string, string, string, number][] = [
  ["could of", "could have", 'Use "could have" ("could\'ve"), not "could of".', 0.95],
  ["would of", "would have", 'Use "would have" ("would\'ve"), not "would of".', 0.95],
  ["should of", "should have", 'Use "should have" ("should\'ve"), not "should of".', 0.95],
  ["must of", "must have", 'Use "must have" ("must\'ve"), not "must of".', 0.95],
  ["might of", "might have", 'Use "might have", not "might of".', 0.95],
  ["your welcome", "you're welcome", '"You\'re" (you are) is needed here.', 0.9],
  ["your the", "you're the", '"You\'re" (you are) is needed here.', 0.85],
  ["its been", "it's been", '"It\'s" (it has) needs an apostrophe.', 0.9],
  ["its a", "it's a", '"It\'s" (it is) needs an apostrophe.', 0.8],
  ["its not", "it's not", '"It\'s" (it is) needs an apostrophe.', 0.85],
  ["it's own", "its own", 'The possessive "its" has no apostrophe.', 0.95],
  ["more then", "more than", 'Use "than" for comparisons.', 0.92],
  ["less then", "less than", 'Use "than" for comparisons.', 0.92],
  ["better then", "better than", 'Use "than" for comparisons.', 0.92],
  ["rather then", "rather than", 'Use "than" for comparisons.', 0.92],
  ["other then", "other than", 'Use "than" for comparisons.', 0.92],
  ["greater then", "greater than", 'Use "than" for comparisons.', 0.92],
  ["fewer then", "fewer than", 'Use "than" for comparisons.', 0.92],
  ["alot of", "a lot of", '"A lot" is two words.', 0.95],
  ["for all intensive purposes", "for all intents and purposes", 'The idiom is "for all intents and purposes".', 0.97],
  ["irregardless", "regardless", '"Regardless" is the standard form.', 0.8],
  ["supposably", "supposedly", '"Supposedly" is the standard form.', 0.9],
  ["nevermind", "never mind", 'As a verb phrase, "never mind" is two words.', 0.6],
];

const phrases: Rule = {
  id: "grammar.phrase",
  category: "grammar",
  check(ctx) {
    const out: Suggestion[] = [];
    for (const [phrase, fix, why, confidence] of PHRASES) {
      const re = phrasePattern(phrase);
      for (let m = re.exec(ctx.text); m; m = re.exec(ctx.text)) {
        const range = { start: m.index, end: m.index + m[0].length };
        if (ctx.isProtected(range)) continue;
        out.push(make({ rule: `grammar.phrase.${phrase.replace(/\W+/g, "-")}`, category: "grammar", range, text: ctx.text, replacement: matchCase(m[0], fix), explanation: why, confidence }));
      }
    }
    return out;
  },
};

const COMPARATIVES = "higher|lower|faster|slower|bigger|smaller|larger|greater|better|worse|longer|shorter|cheaper|easier|harder|older|newer|stronger|weaker|wider|narrower|heavier|lighter|busier|riskier|safer|smarter|simpler|clearer|quicker|more|less|fewer|rather|other";
const POSSESSED = "help|patience|time|support|feedback|understanding|reply|response|email|message|input|attention|cooperation|consideration|business|interest|order|account|team|work|question|questions|comments|thoughts";
const CLAUSE_START = String.raw`(?:^|[.!?;:,]\s*|\b(?:so|ok|okay|now|then|well|yes|yeah|alright)\s+)`;
const LETS_VERBS = "go|try|do|get|see|make|start|discuss|talk|meet|sync|take|check|move|keep|focus|plan|review|look|circle|catch|grab|hop|chat|schedule|set|wrap|use|find|figure|aim|get|put|call";

/**
 * Commonly confused words, each only in a context where the intended word is unambiguous. The target word is the
 * whole match (context is in lookbehind/lookahead), so the suggestion replaces exactly one word or phrase.
 */
const CONFUSABLES: [RegExp, string, string, number][] = [
  [new RegExp(String.raw`(?<=\b(?:${COMPARATIVES})\s+)then\b(?=\s+(?:expected|anticipated|usual|normal|planned|predicted|forecast|projected|before|ever|last|average|budgeted|required|necessary|needed|we|i|you|they|he|she|it|the|a|an|our|their|that|this|in|on|at)\b)`, "gi"), "than", 'Use "than" for comparisons; "then" is about time.', 0.88],
  [/(?<=\b(?:new|policy|change|decision|issue|outage|bug|delay|rule|update|this|that|it|which|who)\s+)effects(?=\s+(?:every|all|our|your|their|my|his|her|us|them|him|me|everyone|everybody|anyone|customers|users|employees)\b)/gi, "affects", '"Affects" is the verb (to influence); "effects" is the noun.', 0.85],
  [/\bwhen ever\b/gi, "whenever", '"Whenever" is one word.', 0.85],
  [/\bwhere ever\b/gi, "wherever", '"Wherever" is one word.', 0.8],
  [/(?<=\b(?:for|of|with|about|on|from|by|appreciate|to)\s+)you(?:'|’)re(?=\s+(?!(?:welcome|right|wrong|not|going|able|on|in|here|there|the|a|an|so|very|too|all|both|still|now)\b)[a-z]+\b)/gi, "your", '"Your" is the possessive; "you\'re" means "you are".', 0.85],
  [new RegExp(String.raw`(?<=\b(?:for|of|with|to|on|about)\s+)you(?=\s+(?:${POSSESSED})\b)`, "gi"), "your", 'A possessive is needed here: "your".', 0.82],
  [/\bweather or not\b/gi, "whether or not", 'Use "whether" (if) here; "weather" is about the sky.', 0.95],
  [/(?<=\b(?:confirm|confirming|know|knowing|see|check|checking|decide|deciding|wonder|wondering|ask|asking|asked|unsure|sure|determine|tell|unclear|regardless of|question of)\s+)weather(?=\s+(?:the|we|you|they|it|i|this|that|to|there|he|she|our|your|their|anyone|someone)\b)/gi, "whether", 'Use "whether" (if) here; "weather" is about the sky.', 0.85],
  [new RegExp(String.raw`(?<=${CLAUSE_START})lets(?=\s+(?:${LETS_VERBS})\b)`, "gim"), "let's", '"Let\'s" (let us) needs an apostrophe.', 0.85],
  [/\btheir(?=\s+(?:is|are|was|were|isn't|aren't|wasn't|weren't)\b)/gi, "there", 'Use "there" with "is/are"; "their" is possessive.', 0.88],
  [/(?<=\b(?:see you|meet you|be|get|go|over|out|from|stay|wait)\s+)their(?=\s*(?:[.!?,]|$)|\s+(?:at|on|soon|later|tomorrow|today|tonight|by|around|early)\b)/gim, "there", 'Use "there" for a place; "their" is possessive.', 0.85],
];

const confusables: Rule = {
  id: "grammar.confusable",
  category: "grammar",
  check(ctx) {
    const out: Suggestion[] = [];
    for (const [re, fix, why, confidence] of CONFUSABLES) {
      re.lastIndex = 0;
      for (let m = re.exec(ctx.text); m; m = re.exec(ctx.text)) {
        const range = { start: m.index, end: m.index + m[0].length };
        if (ctx.isProtected(range)) continue;
        out.push(make({ rule: this.id, category: "grammar", range, text: ctx.text, replacement: matchCase(m[0], fix), explanation: why, confidence }));
      }
    }
    return out;
  },
};

const AUXILIARY = new Set(["does", "did", "do", "will", "would", "can", "could", "should", "shall", "may", "might", "must", "to", "let", "make", "makes", "made", "help", "helps", "why", "not", "doesn't", "didn't", "won't", "can't"]);

/** A small, conservative subject–verb agreement check for pronoun subjects. */
const agreement: Rule = {
  id: "grammar.agreement",
  category: "grammar",
  check(ctx) {
    const out: Suggestion[] = [];
    const pairs: Record<string, Record<string, string>> = {
      he: { have: "has", do: "does", "don't": "doesn't", are: "is", were: "was", go: "goes" },
      she: { have: "has", do: "does", "don't": "doesn't", are: "is", were: "was", go: "goes" },
      it: { have: "has", "don't": "doesn't", are: "is", were: "was" },
      they: { was: "were", is: "are", has: "have", "doesn't": "don't", "wasn't": "weren't", "isn't": "aren't" },
      we: { was: "were", is: "are", has: "have", "doesn't": "don't", "wasn't": "weren't", "isn't": "aren't" },
      you: { was: "were", is: "are", has: "have", "doesn't": "don't", "wasn't": "weren't", "isn't": "aren't" },
      i: { is: "am", are: "am", has: "have", "doesn't": "don't", "isn't": "am not" },
    };
    for (let i = 0; i + 1 < ctx.tokens.length; i++) {
      const subj = ctx.tokens[i]!;
      const verb = ctx.tokens[i + 1]!;
      const fixes = pairs[subj.text.toLowerCase()];
      if (!fixes) continue;
      const v = verb.text.toLowerCase().replace(/’/g, "'");
      const fix = fixes[v];
      if (!fix || !/^[ \t]+$/.test(ctx.text.slice(subj.end, verb.start))) continue;
      const prev = ctx.tokens[i - 1];
      // "Does he have", "will they", "to it": the verb is not the finite verb of this subject.
      if (prev && AUXILIARY.has(prev.text.toLowerCase().replace(/’/g, "'")) && ctx.text.slice(prev.end, subj.start).trim() === "") continue;
      // "it" as an object: "make it have", "is it" questions.
      if (subj.text.toLowerCase() === "it" && prev && /^(?:is|was|have|has|had|did|does)$/i.test(prev.text)) continue;
      // Questions and subjunctive-like constructions after "if" are left alone for "were".
      if ((v === "were" || v === "was") && prev && /^(?:if|as|wish|though)$/i.test(prev.text)) continue;
      out.push(make({ rule: this.id, category: "grammar", range: verb, text: ctx.text, replacement: matchCase(verb.text, fix), explanation: `With "${subj.text}", use "${fix}".`, confidence: 0.8 }));
    }
    return out;
  },
};

export const GRAMMAR_RULES: readonly Rule[] = [repeatedWord, articles, lowercaseI, sentenceCapital, phrases, confusables, agreement];

export type { RuleContext };
