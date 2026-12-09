/**
 * Scores the deterministic engine against the labeled corpus (test/corpus). Prints a report.
 *
 *   node packages/engine/test/quality.ts [dev|holdout|all] [--json] [--verbose]
 *
 * What counts: corrections a person sees by default (spelling, grammar, punctuation; confidence ≥ 0.6, the
 * extension's default threshold). Style observations (clarity, conciseness, tone…) are advice, reported
 * separately. A detection matches a labeled error when their character ranges overlap; a fix is correct when
 * applying the suggestion's replacement gives exactly the labeled correction.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRulesEngine, WritingService } from "../../shared/engine/index.ts";
import { loadEnglishDictionary } from "../../shared/engine/dictionary-node.ts";
import type { Suggestion } from "../../shared/engine/types.ts";

interface Entry {
  id: string;
  category: string;
  text: string;
  errors: { span: string; fix: string; nth?: number }[];
}

const here = dirname(fileURLToPath(import.meta.url));
const MIN_CONFIDENCE = 0.6;
const CORRECTION_CATEGORIES = new Set(["spelling", "grammar", "punctuation"]);

export function load(set: "dev" | "holdout"): Entry[] {
  return JSON.parse(readFileSync(join(here, "corpus", `${set}.json`), "utf8"));
}

function locate(text: string, span: string, nth = 0): { start: number; end: number } {
  // Whole-word match for word spans; plain match for spans with punctuation or spaces at the edges.
  const esc = span.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(/^\w/.test(span) && /\w$/.test(span) ? `(?<![\\w'])${esc}(?![\\w'])` : esc, "g");
  const hits = [...text.matchAll(re)];
  const m = hits[nth];
  if (!m) throw new Error(`span "${span}" #${nth} not found in: ${text}`);
  return { start: m.index!, end: m.index! + span.length };
}

const overlaps = (a: { start: number; end: number }, b: { start: number; end: number }) => a.start < b.end && b.start < a.end;
const apply = (text: string, r: { start: number; end: number }, rep: string) => text.slice(0, r.start) + rep + text.slice(r.end);

export interface Report {
  texts: number;
  cleanTexts: number;
  labeledErrors: number;
  detected: number;
  fixedTop1: number;
  fixedAnyCandidate: number;
  falsePositives: number;
  falsePositiveTexts: number;
  precision: number;
  recall: number;
  top1FixRate: number;
  falsePositivesPer100Clean: number;
  advisoryOnCleanTexts: number;
  byCategory: Record<string, { texts: number; errors: number; detected: number; falsePositives: number }>;
  falsePositiveList: { id: string; original: string; replacement: string | null; rule: string | undefined; confidence: number | undefined }[];
  missedList: { id: string; span: string; fix: string }[];
  wrongFixList: { id: string; span: string; expected: string; got: string | null }[];
}

export async function evaluate(entries: Entry[]): Promise<Report> {
  // The service merges overlapping suggestions from all rules, exactly as callers receive them.
  const service = new WritingService({ engines: [createRulesEngine({ dictionary: await loadEnglishDictionary() })] });
  const r: Report = {
    texts: entries.length, cleanTexts: 0, labeledErrors: 0, detected: 0, fixedTop1: 0, fixedAnyCandidate: 0, falsePositives: 0, falsePositiveTexts: 0,
    precision: 0, recall: 0, top1FixRate: 0, falsePositivesPer100Clean: 0, advisoryOnCleanTexts: 0, byCategory: {}, falsePositiveList: [], missedList: [], wrongFixList: [],
  };
  let cleanFP = 0;
  for (const e of entries) {
    const cat = (r.byCategory[e.category] ??= { texts: 0, errors: 0, detected: 0, falsePositives: 0 });
    cat.texts++;
    const all: Suggestion[] = (await service.check({ text: e.text })).suggestions;
    const visible = all.filter((s) => s.kind === "correction" && CORRECTION_CATEGORIES.has(s.category) && (s.confidence ?? 1) >= MIN_CONFIDENCE && s.range);
    const advisory = all.filter((s) => !(s.kind === "correction" && CORRECTION_CATEGORIES.has(s.category)));
    if (!e.errors.length) {
      r.cleanTexts++;
      if (advisory.length) r.advisoryOnCleanTexts++;
    }
    const labels = e.errors.map((x) => ({ ...x, range: locate(e.text, x.span, x.nth) }));
    r.labeledErrors += labels.length;
    cat.errors += labels.length;
    const used = new Set<Suggestion>();
    for (const l of labels) {
      const hit = visible.find((s) => overlaps(s.range!, l.range));
      if (!hit) {
        r.missedList.push({ id: e.id, span: l.span, fix: l.fix });
        continue;
      }
      used.add(hit);
      r.detected++;
      cat.detected++;
      const want = apply(e.text, l.range, l.fix);
      const candidates = [hit.replacement, ...hit.alternatives].filter((c): c is string => c !== null);
      if (hit.replacement !== null && apply(e.text, hit.range!, hit.replacement) === want) r.fixedTop1++;
      else r.wrongFixList.push({ id: e.id, span: l.span, expected: l.fix, got: hit.replacement });
      if (candidates.some((c) => apply(e.text, hit.range!, c) === want)) r.fixedAnyCandidate++;
    }
    const fps = visible.filter((s) => !used.has(s) && !labels.some((l) => overlaps(s.range!, l.range)));
    if (fps.length) r.falsePositiveTexts++;
    r.falsePositives += fps.length;
    cat.falsePositives += fps.length;
    if (!e.errors.length) cleanFP += fps.length;
    for (const s of fps) r.falsePositiveList.push({ id: e.id, original: s.original, replacement: s.replacement, rule: s.provenance.rule, confidence: s.confidence });
  }
  const round = (x: number) => Math.round(x * 1000) / 1000;
  r.precision = round(r.detected / Math.max(1, r.detected + r.falsePositives));
  r.recall = round(r.detected / Math.max(1, r.labeledErrors));
  r.top1FixRate = round(r.fixedTop1 / Math.max(1, r.labeledErrors));
  r.falsePositivesPer100Clean = round((cleanFP / Math.max(1, r.cleanTexts)) * 100);
  return r;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const which = (process.argv[2] ?? "dev") as "dev" | "holdout" | "all";
  const entries = which === "all" ? [...load("dev"), ...load("holdout")] : load(which);
  const r = await evaluate(entries);
  if (process.argv.includes("--json")) console.log(JSON.stringify(r, null, 2));
  else {
    console.log(`${which}: ${r.texts} texts (${r.cleanTexts} clean), ${r.labeledErrors} labeled errors`);
    console.log(`  precision ${r.precision}  recall ${r.recall}  top-1 fix ${r.top1FixRate}  (any candidate ${r.fixedAnyCandidate}/${r.labeledErrors})`);
    console.log(`  false positives ${r.falsePositives} in ${r.falsePositiveTexts} texts; ${r.falsePositivesPer100Clean} per 100 clean texts; clean texts with style advice: ${r.advisoryOnCleanTexts}`);
    for (const [c, v] of Object.entries(r.byCategory)) console.log(`  ${c.padEnd(13)} texts ${v.texts}  errors ${v.errors}  detected ${v.detected}  FP ${v.falsePositives}`);
    if (process.argv.includes("--verbose")) {
      console.log("false positives:", r.falsePositiveList);
      console.log("missed:", r.missedList);
      console.log("wrong fix:", r.wrongFixList);
    }
  }
}
