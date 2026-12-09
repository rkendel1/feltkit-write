import type { Suggestion, TextRange } from "./types.ts";

export interface Token extends TextRange {
  text: string;
}

const WORD = /[A-Za-zÀ-ɏ]+(?:['’][A-Za-zÀ-ɏ]+)*/g;

/** Spans that are not prose: links, e-mail addresses, @mentions, #tags, `code`, file paths. Never checked. */
const PROTECTED = [
  /\b(?:https?:\/\/|www\.)[^\s<>"']+/gi,
  /\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g,
  /(?<![\w@])[@#][\w.-]+/g,
  /`[^`\n]*`/g,
  /(?:^|\s)(?:\.{0,2}\/)?(?:[\w.-]+\/)+[\w.-]+/g,
];

export function protectedRanges(text: string): TextRange[] {
  const out: TextRange[] = [];
  for (const re of PROTECTED) {
    re.lastIndex = 0;
    for (let m = re.exec(text); m; m = re.exec(text)) out.push({ start: m.index, end: m.index + m[0].length });
  }
  return out.sort((a, b) => a.start - b.start);
}

export function overlaps(a: TextRange, b: TextRange): boolean {
  return a.start < b.end && b.start < a.end;
}

export function isProtected(range: TextRange, protectedList: readonly TextRange[]): boolean {
  return protectedList.some((p) => overlaps(p, range));
}

export function words(text: string): Token[] {
  const out: Token[] = [];
  WORD.lastIndex = 0;
  for (let m = WORD.exec(text); m; m = WORD.exec(text)) out.push({ text: m[0], start: m.index, end: m.index + m[0].length });
  return out;
}

const ABBREVIATIONS = new Set(["mr", "mrs", "ms", "dr", "prof", "sr", "jr", "st", "vs", "etc", "e.g", "i.e", "inc", "ltd", "co", "no", "approx", "dept", "fig", "jan", "feb", "mar", "apr", "jun", "jul", "aug", "sep", "sept", "oct", "nov", "dec", "u.s", "a.m", "p.m"]);

/** Sentence ranges. Paragraph breaks always end a sentence; common abbreviations do not. */
export function sentences(text: string): TextRange[] {
  const out: TextRange[] = [];
  let start = 0;
  const push = (end: number) => {
    let s = start;
    let e = end;
    while (s < e && /\s/.test(text[s]!)) s++;
    while (e > s && /\s/.test(text[e - 1]!)) e--;
    if (e > s) out.push({ start: s, end: e });
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === "\n") {
      push(i);
      start = i + 1;
      continue;
    }
    if (ch === "." || ch === "!" || ch === "?") {
      let j = i;
      while (j + 1 < text.length && /[.!?"'”’)]/.test(text[j + 1]!)) j++;
      const next = text[j + 1];
      if (next !== undefined && !/\s/.test(next)) continue;
      if (ch === ".") {
        const before = /([A-Za-z.]+)$/.exec(text.slice(start, i));
        if (before && ABBREVIATIONS.has(before[1]!.toLowerCase())) continue;
        if (before && /^[A-Z]$/.test(before[1]!)) continue; // initials: "J. Smith"
      }
      push(j + 1);
      start = j + 1;
      i = j;
    }
  }
  push(text.length);
  return out;
}

/** True when `index` is the first word character of a sentence. */
export function isSentenceStart(text: string, index: number): boolean {
  let i = index - 1;
  while (i >= 0 && (text[i] === " " || text[i] === "\t" || text[i] === '"' || text[i] === "“" || text[i] === "(")) i--;
  if (i < 0 || text[i] === "\n") return true;
  if (text[i] === "!" || text[i] === "?") return true;
  if (text[i] === ".") {
    const before = /([A-Za-z.]+)\.$/.exec(text.slice(Math.max(0, i - 12), i + 1));
    if (before && ABBREVIATIONS.has(before[1]!.toLowerCase())) return false;
    return i > 0 && text[i - 1] !== "."; // not an ellipsis
  }
  return false;
}

export function capitalize(s: string): string {
  return s ? s[0]!.toUpperCase() + s.slice(1) : s;
}

/** Makes `replacement` follow the capitalization of `original` ("Due to the fact" → "Because"). */
export function matchCase(original: string, replacement: string): string {
  if (!replacement) return replacement;
  const letters = original.replace(/[^A-Za-z]/g, "");
  if (letters.length > 1 && letters === letters.toUpperCase()) return replacement.toUpperCase();
  if (/^[A-Z]/.test(original.trimStart())) return capitalize(replacement);
  return replacement;
}

/** FNV-1a, 32-bit, hex. Deterministic ids without a crypto dependency. */
export function hash(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

export function suggestionId(rule: string, range: TextRange | undefined, original: string): string {
  return `${rule}:${hash(`${rule}|${range?.start ?? ""}|${range?.end ?? ""}|${original}`)}`;
}

/** Identifies "the same issue" independent of where it is: used for "Ignore" lists. */
export function fingerprint(s: Pick<Suggestion, "provenance" | "original" | "category">): string {
  return `${s.provenance.rule ?? s.provenance.engine}:${s.original.toLowerCase()}`;
}

export class StaleSuggestionError extends Error {
  constructor(expected: string, found: string) {
    super(`The text changed since this suggestion was made (expected "${expected}", found "${found}").`);
    this.name = "StaleSuggestionError";
  }
}

export interface AppliedEdit {
  text: string;
  /** The range the replacement now occupies. */
  range: TextRange;
  /** Length change: new length minus old length. */
  delta: number;
}

/**
 * Applies one suggestion to `text` after verifying the span still holds the original text. Never guesses:
 * a changed span throws {@link StaleSuggestionError}.
 */
export function applySuggestion(text: string, suggestion: Suggestion, replacement: string | null = suggestion.replacement): AppliedEdit {
  if (!suggestion.range) throw new Error("This suggestion has no position; it cannot be applied automatically.");
  if (replacement === null) throw new Error("This suggestion is an observation; there is nothing to apply.");
  const { start, end } = suggestion.range;
  const found = text.slice(start, end);
  if (found !== suggestion.original) throw new StaleSuggestionError(suggestion.original, found);
  return { text: text.slice(0, start) + replacement + text.slice(end), range: { start, end: start + replacement.length }, delta: replacement.length - (end - start) };
}

/** Where a caret at `offset` belongs after an edit replaced `range` (old coordinates) and shifted by `delta`. */
export function mapOffset(offset: number, range: TextRange, delta: number): number {
  if (offset <= range.start) return offset;
  if (offset >= range.end) return offset + delta;
  return range.end + delta; // inside the replaced span: end of the replacement
}

/** Splits text into paragraphs with their offsets, for incremental checking. */
export function paragraphs(text: string): Token[] {
  const out: Token[] = [];
  const re = /[^\n]+/g;
  for (let m = re.exec(text); m; m = re.exec(text)) out.push({ text: m[0], start: m.index, end: m.index + m[0].length });
  return out;
}
