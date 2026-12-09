import { capitalize, isSentenceStart, matchCase, words } from "../text.ts";
import { make, phrasePattern, type Rule, type RuleContext } from "./context.ts";
import type { IssueCategory, Suggestion } from "../types.ts";

/** [phrase, replacement, explanation]. Replacement "" deletes the phrase. */
type PhraseFix = [string, string, string];

export const REDUNDANCIES: readonly PhraseFix[] = [
  ["absolutely essential", "essential", '"Essential" is already absolute.'],
  ["advance planning", "planning", "Planning is always done in advance."],
  ["basic fundamentals", "fundamentals", "Fundamentals are basic."],
  ["close proximity", "proximity", "Proximity already means closeness."],
  ["completely finished", "finished", "Finished is already complete."],
  ["end result", "result", "A result is an end."],
  ["final outcome", "outcome", "An outcome is final."],
  ["free gift", "gift", "Gifts are free."],
  ["future plans", "plans", "Plans are about the future."],
  ["past history", "history", "History is in the past."],
  ["each and every", "every", '"Every" says it once.'],
  ["unexpected surprise", "surprise", "Surprises are unexpected."],
  ["repeat again", "repeat", '"Repeat" already means again.'],
  ["revert back", "revert", '"Revert" already means go back.'],
  ["return back", "return", '"Return" already means go back.'],
  ["added bonus", "bonus", "A bonus is an addition."],
  ["join together", "join", '"Join" already means together.'],
  ["true fact", "fact", "Facts are true."],
  ["very unique", "unique", '"Unique" cannot be graded.'],
  ["sum total", "total", "Total is the sum."],
  ["first began", "began", "To begin is to do it first."],
  ["new innovation", "innovation", "Innovations are new."],
  ["still remains", "remains", '"Remains" already implies still.'],
  ["ATM machine", "ATM", 'The "M" in ATM is "machine".'],
  ["PIN number", "PIN", 'The "N" in PIN is "number".'],
  ["collaborate together", "collaborate", '"Collaborate" already means together.'],
  ["merge together", "merge", '"Merge" already means together.'],
  ["plan ahead", "plan", "Plans are made ahead."],
  ["brief summary", "summary", "A summary is brief."],
];

export const WORDY: readonly PhraseFix[] = [
  ["in order to", "to", '"To" says the same thing.'],
  ["due to the fact that", "because", '"Because" is shorter and clearer.'],
  ["owing to the fact that", "because", '"Because" is shorter and clearer.'],
  ["in spite of the fact that", "although", '"Although" is shorter.'],
  ["despite the fact that", "although", '"Although" is shorter.'],
  ["at this point in time", "now", '"Now" is shorter.'],
  ["at the present time", "now", '"Now" is shorter.'],
  ["in the event that", "if", '"If" is shorter.'],
  ["for the purpose of", "for", '"For" is shorter.'],
  ["a large number of", "many", '"Many" is shorter.'],
  ["a majority of", "most", '"Most" is shorter.'],
  ["the majority of", "most", '"Most" is shorter.'],
  ["with regard to", "about", '"About" is shorter.'],
  ["with respect to", "about", '"About" is shorter.'],
  ["in regard to", "about", '"About" is shorter.'],
  ["has the ability to", "can", '"Can" is shorter.'],
  ["have the ability to", "can", '"Can" is shorter.'],
  ["is able to", "can", '"Can" is shorter.'],
  ["are able to", "can", '"Can" is shorter.'],
  ["in the near future", "soon", '"Soon" is shorter.'],
  ["on a daily basis", "daily", '"Daily" is shorter.'],
  ["on a regular basis", "regularly", '"Regularly" is shorter.'],
  ["make a decision", "decide", 'The verb "decide" is more direct.'],
  ["make a decision to", "decide to", 'The verb "decide" is more direct.'],
  ["give consideration to", "consider", 'The verb "consider" is more direct.'],
  ["take into consideration", "consider", 'The verb "consider" is more direct.'],
  ["conduct an investigation", "investigate", 'The verb "investigate" is more direct.'],
  ["it is important to note that", "", "This phrase adds words without meaning."],
  ["it should be noted that", "", "This phrase adds words without meaning."],
  ["needless to say,", "", "If it needs no saying, it can go."],
  ["as a matter of fact,", "in fact,", '"In fact" is shorter.'],
  ["in my personal opinion", "in my opinion", "An opinion is personal."],
];

/** Finds phrase fixes. A deleted phrase at a sentence start takes the next word's capital with it. */
function phraseRule(id: string, category: IssueCategory, fixes: readonly PhraseFix[], confidence: number): Rule {
  return {
    id,
    category,
    check(ctx) {
      const out: Suggestion[] = [];
      for (const [phrase, fix, why] of fixes) {
        const re = phrasePattern(phrase.replace(/,$/, ""));
        for (let m = re.exec(ctx.text); m; m = re.exec(ctx.text)) {
          let range = { start: m.index, end: m.index + m[0].length };
          if (ctx.isProtected(range)) continue;
          let replacement = matchCase(m[0], fix);
          if (fix === "" || phrase.endsWith(",")) {
            // Swallow a following comma and space; if the phrase began a sentence, capitalize what follows.
            const tail = /^,?[ \t]*/.exec(ctx.text.slice(range.end))![0];
            range = { start: range.start, end: range.end + tail.length };
            if (fix === "") {
              const next = /^[A-Za-z]/.exec(ctx.text.slice(range.end));
              if (next && isSentenceStart(ctx.text, range.start)) {
                range = { start: range.start, end: range.end + 1 };
                replacement = capitalize(next[0]);
              }
            } else replacement = replacement + " ";
          }
          out.push(make({ rule: `${id}.${phrase.replace(/\W+/g, "-").replace(/-$/, "")}`, category, range, text: ctx.text, replacement, explanation: why, confidence }));
        }
      }
      return out;
    },
  };
}

const redundancy = phraseRule("redundancy", "redundancy", REDUNDANCIES, 0.85);
const conciseness = phraseRule("conciseness", "conciseness", WORDY, 0.8);

const BE = /^(?:am|is|are|was|were|be|been|being)$/i;
const IRREGULAR_PARTICIPLES = new Set(["done", "made", "given", "taken", "written", "seen", "known", "shown", "found", "built", "sent", "held", "told", "bought", "brought", "caught", "taught", "thought", "chosen", "driven", "eaten", "forgotten", "hidden", "spoken", "stolen", "broken", "frozen", "paid", "said", "sold", "kept", "left", "lost", "met", "put", "set", "run", "begun", "drawn", "grown", "thrown", "worn", "torn", "led", "fed", "read", "heard", "understood", "forgiven", "beaten", "bitten", "ridden", "risen", "shaken", "won"]);
const NOT_PARTICIPLES = new Set(["need", "speed", "feed", "seed", "bed", "red", "shed", "bred", "embed", "tired", "interested", "excited", "bored", "concerned", "married", "supposed", "used", "pleased", "scared", "worried", "involved", "based", "located", "prepared", "required", "satisfied", "surprised", "confused", "qualified", "advanced", "experienced", "detailed", "limited", "united", "talented", "dedicated", "committed", "related", "complicated", "sophisticated", "aged"]);

const passiveVoice: Rule = {
  id: "clarity.passive",
  category: "clarity",
  check(ctx) {
    if (ctx.profile?.preferences.passiveVoice === "ignore") return [];
    const out: Suggestion[] = [];
    for (let i = 0; i + 1 < ctx.tokens.length; i++) {
      const be = ctx.tokens[i]!;
      if (!BE.test(be.text)) continue;
      let j = i + 1;
      // Allow one adverb: "was quickly approved".
      if (/ly$/i.test(ctx.tokens[j]!.text) && ctx.tokens[j + 1]) j++;
      const part = ctx.tokens[j]!;
      const w = part.text.toLowerCase();
      if (NOT_PARTICIPLES.has(w) || !(IRREGULAR_PARTICIPLES.has(w) || /[a-z]{2,}ed$/.test(w))) continue;
      if (!/^[ \t]+$/.test(ctx.text.slice(be.end, ctx.tokens[i + 1]!.start))) continue;
      out.push(
        make({ rule: this.id, category: "clarity", range: { start: be.start, end: part.end }, text: ctx.text, replacement: null, explanation: `"${ctx.text.slice(be.start, part.end)}" is passive voice. Saying who did it is often clearer.`, confidence: 0.5 }),
      );
    }
    return out;
  },
};

const longSentence: Rule = {
  id: "clarity.long-sentence",
  category: "clarity",
  check(ctx) {
    const max = ctx.profile?.preferences.maxSentenceWords ?? 35;
    const out: Suggestion[] = [];
    for (const s of ctx.sentences) {
      const n = words(ctx.text.slice(s.start, s.end)).length;
      if (n <= max) continue;
      out.push(make({ rule: this.id, category: "clarity", range: s, text: ctx.text, replacement: null, explanation: `This sentence has ${n} words (your limit is ${max}). Consider splitting it.`, confidence: 0.7 }));
    }
    return out;
  },
};

const HEDGES: [string, string][] = [
  ["I just wanted to", "I wanted to"],
  ["just wanted to", "wanted to"],
  ["I was just wondering if", "Could"],
  ["I think that", ""],
  ["I feel like", ""],
  ["sort of", ""],
  ["kind of", ""],
  ["I guess", ""],
  ["hopefully", ""],
  ["sorry to bother you, but", ""],
];

/** Hedging is only flagged when the profile asks for a confident tone. */
const hedging: Rule = {
  id: "tone.hedge",
  category: "tone",
  check(ctx) {
    if (ctx.profile?.preferences.tone !== "confident") return [];
    const inner = phraseRule("tone.hedge", "tone", HEDGES.map(([p, f]) => [p, f, `"${p}" softens your point; your profile prefers a confident tone.`] as PhraseFix), 0.6);
    return inner.check(ctx);
  },
};

/** The user's own lists: phrases to avoid and preferred terminology. Deterministic, profile-driven. */
const profilePhrases: Rule = {
  id: "profile",
  category: "terminology",
  check(ctx: RuleContext) {
    const p = ctx.profile?.preferences;
    if (!p) return [];
    const out: Suggestion[] = [];
    for (const a of p.phrasesToAvoid) {
      const re = phrasePattern(a.phrase);
      for (let m = re.exec(ctx.text); m; m = re.exec(ctx.text)) {
        const range = { start: m.index, end: m.index + m[0].length };
        if (ctx.isProtected(range)) continue;
        out.push(make({ rule: "profile.avoid", category: "tone", range, text: ctx.text, replacement: a.suggestion !== undefined ? matchCase(m[0], a.suggestion) : null, explanation: a.reason ?? `You asked to avoid "${a.phrase}".`, confidence: 0.95 }));
      }
    }
    for (const t of p.preferredTerms) {
      for (const variant of t.insteadOf) {
        const re = phrasePattern(variant);
        for (let m = re.exec(ctx.text); m; m = re.exec(ctx.text)) {
          const range = { start: m.index, end: m.index + m[0].length };
          if (ctx.isProtected(range)) continue;
          out.push(make({ rule: "profile.term", category: "terminology", range, text: ctx.text, replacement: matchCase(m[0], t.use), explanation: `Your preferred term is "${t.use}".`, confidence: 0.95 }));
        }
      }
    }
    return out;
  },
};

export const STYLE_RULES: readonly Rule[] = [redundancy, conciseness, passiveVoice, longSentence, hedging, profilePhrases];
