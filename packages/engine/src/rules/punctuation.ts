import { matchCase } from "../text.ts";
import { make, type Rule } from "./context.ts";
import type { Suggestion } from "../types.ts";

const spaceBeforePunctuation: Rule = {
  id: "punctuation.space-before",
  category: "punctuation",
  check(ctx) {
    const out: Suggestion[] = [];
    const re = /(\w)([ \t]+)([,.;:!?])(?=\s|$)/g;
    for (let m = re.exec(ctx.text); m; m = re.exec(ctx.text)) {
      const start = m.index + m[1]!.length;
      const range = { start, end: start + m[2]!.length + 1 };
      if (ctx.isProtected(range)) continue;
      // French-style spacing before ! ? : ; is a convention, not an error; only flag , and . with certainty.
      const certain = m[3] === "," || m[3] === ".";
      out.push(make({ rule: this.id, category: "punctuation", range, text: ctx.text, replacement: m[3]!, explanation: `Remove the space before "${m[3]}".`, confidence: certain ? 0.9 : 0.6 }));
    }
    return out;
  },
};

const missingSpaceAfter: Rule = {
  id: "punctuation.space-after",
  category: "punctuation",
  check(ctx) {
    const out: Suggestion[] = [];
    // A comma or semicolon followed directly by a letter: "one,two". Numbers ("1,000") and protected spans are skipped.
    const re = /([A-Za-z]{2,})([,;])([A-Za-z]{2,})/g;
    for (let m = re.exec(ctx.text); m; m = re.exec(ctx.text)) {
      const at = m.index + m[1]!.length;
      const range = { start: at, end: at + 1 };
      if (ctx.isProtected({ start: m.index, end: m.index + m[0].length })) continue;
      out.push(make({ rule: this.id, category: "punctuation", range, text: ctx.text, replacement: `${m[2]} `, explanation: `Add a space after "${m[2]}".`, confidence: 0.85 }));
      re.lastIndex = at + 1;
    }
    return out;
  },
};

const repeatedPunctuation: Rule = {
  id: "punctuation.repeated",
  category: "punctuation",
  check(ctx) {
    const out: Suggestion[] = [];
    const re = /([,;:])\1+|([!?])\2{1,}/g;
    for (let m = re.exec(ctx.text); m; m = re.exec(ctx.text)) {
      const range = { start: m.index, end: m.index + m[0].length };
      if (ctx.isProtected(range)) continue;
      const ch = m[0][0]!;
      const emphatic = ch === "!" || ch === "?";
      out.push(make({ rule: this.id, category: "punctuation", range, text: ctx.text, replacement: ch, explanation: emphatic ? `Repeated "${ch}" reads as informal; one is enough.` : `"${ch}" is repeated.`, confidence: emphatic ? 0.6 : 0.95 }));
    }
    return out;
  },
};

const multipleSpaces: Rule = {
  id: "punctuation.multiple-spaces",
  category: "punctuation",
  check(ctx) {
    const out: Suggestion[] = [];
    const re = /(?<=\S) {2,}(?=\S)/g;
    for (let m = re.exec(ctx.text); m; m = re.exec(ctx.text)) {
      const range = { start: m.index, end: m.index + m[0].length };
      if (ctx.isProtected(range)) continue;
      // Two spaces after a full stop is a deliberate style for some writers.
      const afterStop = /[.!?]$/.test(ctx.text.slice(0, m.index));
      out.push(make({ rule: this.id, category: "punctuation", range, text: ctx.text, replacement: " ", explanation: "Use a single space between words.", confidence: afterStop ? 0.4 : 0.85 }));
    }
    return out;
  },
};

/** Contractions written without the apostrophe. Words that are also real words ("cant", "wont", "well") are excluded or low-confidence. */
const CONTRACTIONS: Record<string, [string, number]> = {
  dont: ["don't", 0.95], doesnt: ["doesn't", 0.97], didnt: ["didn't", 0.97], isnt: ["isn't", 0.97], arent: ["aren't", 0.95],
  wasnt: ["wasn't", 0.97], werent: ["weren't", 0.95], havent: ["haven't", 0.97], hasnt: ["hasn't", 0.97], hadnt: ["hadn't", 0.97],
  couldnt: ["couldn't", 0.97], shouldnt: ["shouldn't", 0.97], wouldnt: ["wouldn't", 0.97], mustnt: ["mustn't", 0.95],
  im: ["I'm", 0.9], ive: ["I've", 0.85], youre: ["you're", 0.95], youve: ["you've", 0.95], youll: ["you'll", 0.95],
  theyre: ["they're", 0.95], theyve: ["they've", 0.95], thats: ["that's", 0.95], whats: ["what's", 0.95], lets: ["let's", 0.4],
  cant: ["can't", 0.8], wont: ["won't", 0.75], shouldve: ["should've", 0.95], wouldve: ["would've", 0.95], couldve: ["could've", 0.95],
};

const missingApostrophe: Rule = {
  id: "punctuation.contraction",
  category: "punctuation",
  check(ctx) {
    const out: Suggestion[] = [];
    for (const tok of ctx.tokens) {
      const hit = CONTRACTIONS[tok.text.toLowerCase()];
      if (!hit) continue;
      const [fix, confidence] = hit;
      const replacement = fix.startsWith("I'") ? fix : matchCase(tok.text, fix);
      out.push(make({ rule: this.id, category: "punctuation", range: tok, text: ctx.text, replacement, explanation: `"${replacement}" needs an apostrophe.`, confidence }));
    }
    return out;
  },
};

/** The user asked to avoid contractions (profile). Reported as tone, never as an error. */
const EXPANSIONS: Record<string, string> = {
  "don't": "do not", "doesn't": "does not", "didn't": "did not", "isn't": "is not", "aren't": "are not", "wasn't": "was not",
  "weren't": "were not", "haven't": "have not", "hasn't": "has not", "can't": "cannot", "won't": "will not", "couldn't": "could not",
  "shouldn't": "should not", "wouldn't": "would not", "it's": "it is", "that's": "that is", "I'm": "I am", "you're": "you are",
  "we're": "we are", "they're": "they are", "I've": "I have", "we've": "we have", "I'll": "I will", "we'll": "we will", "let's": "let us",
};

const avoidContractions: Rule = {
  id: "tone.contraction",
  category: "tone",
  check(ctx) {
    if (ctx.profile?.preferences.contractions !== "avoid") return [];
    const out: Suggestion[] = [];
    for (const [c, full] of Object.entries(EXPANSIONS)) {
      const pattern = new RegExp(`(?<![\\w'’])${c.replace("'", "['’]")}(?![\\w'’])`, "gi");
      for (let m = pattern.exec(ctx.text); m; m = pattern.exec(ctx.text)) {
        const range = { start: m.index, end: m.index + m[0].length };
        if (ctx.isProtected(range)) continue;
        out.push(make({ rule: this.id, category: "tone", range, text: ctx.text, replacement: full.startsWith("I ") ? full : matchCase(m[0], full), explanation: "Your profile prefers no contractions.", confidence: 0.9 }));
      }
    }
    return out;
  },
};

export const PUNCTUATION_RULES: readonly Rule[] = [spaceBeforePunctuation, missingSpaceAfter, repeatedPunctuation, multipleSpaces, missingApostrophe, avoidContractions];
