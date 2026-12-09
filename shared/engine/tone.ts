import { phrasePattern, RULES_ENGINE_ID, RULES_ENGINE_VERSION } from "./rules/context.ts";
import { protectedRanges, isProtected, sentences, words } from "./text.ts";
import type { ToneLabel, ToneReport, ToneSignal } from "./types.ts";

/** Lexicon signals: label → phrases, with a weight on the formality (f) and confidence (c) axes. */
const LEXICON: { label: ToneLabel; f: number; c: number; phrases: string[] }[] = [
  { label: "tentative", f: 0, c: -1, phrases: ["I think", "I guess", "maybe", "perhaps", "possibly", "sort of", "kind of", "I'm not sure", "I am not sure", "just wondering", "hopefully", "might be", "I feel like", "if that's okay", "if that is okay", "does that make sense"] },
  { label: "confident", f: 0, c: 1, phrases: ["I recommend", "we will", "I will", "I'm confident", "I am confident", "definitely", "certainly", "clearly", "I'm certain", "we should", "the next step is"] },
  { label: "apologetic", f: 0, c: -0.5, phrases: ["sorry", "apologies", "I apologize", "my apologies", "my bad", "sorry to bother"] },
  { label: "casual", f: -1, c: 0, phrases: ["hey", "gonna", "wanna", "gotta", "kinda", "lol", "btw", "fyi", "stuff", "cool", "awesome", "yeah", "yep", "nope", "ok", "okay", "super", "tbh", "omg", "haha", "thx", "cheers"] },
  { label: "formal", f: 1, c: 0.2, phrases: ["furthermore", "moreover", "therefore", "regarding", "pursuant to", "sincerely", "dear", "kind regards", "best regards", "accordingly", "hereby", "consequently", "nevertheless", "with respect to", "I would like to"] },
  { label: "friendly", f: -0.2, c: 0, phrases: ["thanks", "thank you", "appreciate", "glad", "happy to", "hope you're well", "hope you are well", "great to", "looking forward", "please"] },
  { label: "urgent", f: 0, c: 0.5, phrases: ["asap", "urgent", "immediately", "right away", "as soon as possible", "deadline", "critical", "by end of day", "eod"] },
  { label: "negative", f: 0, c: 0, phrases: ["unfortunately", "disappointed", "frustrated", "unacceptable", "problem", "failed", "issue", "concerned", "upset", "annoyed"] },
  { label: "direct", f: 0, c: 0.5, phrases: ["please send", "please review", "I need", "we need", "do not", "must"] },
];

const COMPILED = LEXICON.map((l) => ({ ...l, patterns: l.phrases.map((p) => phrasePattern(p)) }));

function syllables(word: string): number {
  const w = word.toLowerCase().replace(/[^a-z]/g, "");
  if (w.length <= 3) return 1;
  const groups = w.replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, "").replace(/^y/, "").match(/[aeiouy]{1,2}/g);
  return Math.max(1, groups?.length ?? 1);
}

/** Deterministic tone and readability analysis. No model involved; every label carries its evidence. */
export function analyzeTone(text: string): ToneReport {
  const prot = protectedRanges(text);
  const signals = new Map<ToneLabel, ToneSignal>();
  let f = 0;
  let c = 0;
  let hits = 0;
  for (const l of COMPILED) {
    for (const re of l.patterns) {
      re.lastIndex = 0;
      for (let m = re.exec(text); m; m = re.exec(text)) {
        const range = { start: m.index, end: m.index + m[0].length };
        if (isProtected(range, prot)) continue;
        const s = signals.get(l.label) ?? { label: l.label, evidence: [] };
        s.evidence.push({ text: m[0], range });
        signals.set(l.label, s);
        f += l.f;
        c += l.c;
        hits++;
      }
    }
  }
  const contractions = (text.match(/\b\w+['’](?:t|re|ve|ll|d|m|s)\b/gi) ?? []).length;
  const exclamations = (text.match(/!/g) ?? []).length;
  const emoji = (text.match(/\p{Extended_Pictographic}/gu) ?? []).length;
  f -= 0.3 * contractions + 0.5 * exclamations + 0.5 * emoji;
  hits += contractions + exclamations + emoji;

  const ws = words(text);
  const ss = sentences(text);
  const perSentence = ss.map((s) => words(text.slice(s.start, s.end)).length).filter((n) => n > 0);
  const nWords = ws.length;
  const nSentences = Math.max(1, perSentence.length);
  const syl = ws.reduce((n, w) => n + syllables(w.text), 0);
  const squash = (x: number) => Math.round(Math.tanh(x / Math.max(3, Math.sqrt(hits + 1))) * 100) / 100;

  return {
    formality: squash(f),
    confidence: squash(c),
    signals: [...signals.values()].sort((a, b) => b.evidence.length - a.evidence.length),
    readability: {
      words: nWords,
      sentences: perSentence.length,
      averageSentenceWords: Math.round((nWords / nSentences) * 10) / 10,
      longestSentenceWords: perSentence.length ? Math.max(...perSentence) : 0,
      ...(nWords >= 3 ? { fleschReadingEase: Math.round(206.835 - 1.015 * (nWords / nSentences) - 84.6 * (syl / nWords)) } : {}),
    },
    provenance: { origin: "deterministic", engine: RULES_ENGINE_ID, engineVersion: RULES_ENGINE_VERSION, rule: "tone.lexicon" },
  };
}
