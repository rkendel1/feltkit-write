import { overlaps } from "./text.ts";
import type { Suggestion } from "./types.ts";

/**
 * Normalizes the suggestions of several engines into one list:
 *   - exact duplicates (same span, same replacement) collapse, keeping the more confident one;
 *   - overlapping corrections keep only the most confident (deterministic wins a tie: it is reproducible);
 *   - observations (no replacement) are kept unless a correction covers exactly the same span.
 * Sorted by position.
 */
export function mergeSuggestions(lists: readonly Suggestion[][]): Suggestion[] {
  const all = lists.flat();
  const rank = (s: Suggestion) => (s.confidence ?? 0.5) + (s.provenance.origin === "deterministic" ? 0.001 : 0);
  const corrections = all.filter((s) => s.replacement !== null && s.range).sort((a, b) => rank(b) - rank(a));
  const kept: Suggestion[] = [];
  for (const s of corrections) if (!kept.some((k) => overlaps(k.range!, s.range!))) kept.push(s);
  for (const s of all) {
    if (s.replacement !== null && s.range) continue;
    if (s.range && kept.some((k) => k.range!.start === s.range!.start && k.range!.end === s.range!.end)) continue;
    if (kept.some((k) => k.id === s.id)) continue;
    kept.push(s);
  }
  return kept.sort((a, b) => (a.range?.start ?? Infinity) - (b.range?.start ?? Infinity) || (a.range?.end ?? 0) - (b.range?.end ?? 0));
}

/** Applies non-overlapping corrections from the end of the text backwards, verifying each span. */
export function applyNonOverlapping(text: string, suggestions: readonly Suggestion[]): { text: string; applied: Suggestion[]; skipped: Suggestion[] } {
  const merged = mergeSuggestions([suggestions.filter((s) => s.replacement !== null && s.range)]).filter((s) => s.replacement !== null);
  const applied: Suggestion[] = [];
  const skipped: Suggestion[] = [];
  let out = text;
  for (const s of [...merged].sort((a, b) => b.range!.start - a.range!.start)) {
    if (out.slice(s.range!.start, s.range!.end) !== s.original) {
      skipped.push(s);
      continue;
    }
    out = out.slice(0, s.range!.start) + s.replacement + out.slice(s.range!.end);
    applied.push(s);
  }
  return { text: out, applied: applied.reverse(), skipped };
}
