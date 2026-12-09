/**
 * The portable, user-owned writing profile.
 *
 * A profile is plain JSON that the user can read, edit, export and import. It is independent of any engine,
 * model or provider. Two kinds of content are kept apart on purpose:
 *
 *   - `preferences`: what the user stated. Authoritative.
 *   - `inferred`: what a model proposed about the user's writing. Never applied until the user accepts it,
 *     always carries the provider/model that proposed it, and can be removed without touching preferences.
 *
 * Nothing in this package learns from, stores, or retains the user's documents.
 */

export const PROFILE_FORMAT = "feltkit-write.profile";
export const PROFILE_VERSION = 1;
/** Imports larger than this are refused: a profile is preferences, never documents. */
export const MAX_PROFILE_BYTES = 256 * 1024;

export type Tone = "neutral" | "friendly" | "professional" | "confident" | "casual";
export type Formality = "casual" | "neutral" | "formal";

export interface AvoidedPhrase {
  phrase: string;
  /** What to use instead, when the user has a preference. */
  suggestion?: string;
  reason?: string;
}

export interface PreferredTerm {
  /** The term the user wants. */
  use: string;
  /** Variants that should be replaced by `use`. */
  insteadOf: string[];
}

export interface ProfilePreferences {
  tone: Tone;
  formality: Formality;
  /** Sentences longer than this (in words) are flagged for clarity. */
  maxSentenceWords: number;
  /** Words the user accepts as correctly spelled (a personal dictionary). */
  acceptedWords: string[];
  /** Built-in vocabulary packs the spelling check treats as correct (business, technical, informal words). */
  vocabularies: VocabularyId[];
  phrasesToAvoid: AvoidedPhrase[];
  preferredTerms: PreferredTerm[];
  contractions: "allow" | "avoid";
  passiveVoice: "flag" | "ignore";
  /** Free-text guidance for rewriting ("I write to engineers; keep it direct"). Sent only to the provider the user enabled. */
  notes: string;
}

/** Built-in vocabulary packs. The words themselves live in the engine; the profile stores only the choice. */
export const VOCABULARY_IDS = ["business", "technical", "informal"] as const;
export type VocabularyId = (typeof VOCABULARY_IDS)[number];

export interface InferredPreference {
  key: string;
  value: string;
  status: "proposed" | "accepted" | "rejected";
  /** Who proposed it: always a model, never the user. */
  source: { provider: string; model: string; at: string };
}

export interface WritingProfile {
  format: typeof PROFILE_FORMAT;
  version: typeof PROFILE_VERSION;
  name: string;
  updatedAt: string;
  preferences: ProfilePreferences;
  inferred: InferredPreference[];
}

export const DEFAULT_PREFERENCES: Readonly<ProfilePreferences> = Object.freeze({
  tone: "neutral",
  formality: "neutral",
  maxSentenceWords: 35,
  acceptedWords: [],
  vocabularies: [...VOCABULARY_IDS],
  phrasesToAvoid: [],
  preferredTerms: [],
  contractions: "allow",
  passiveVoice: "flag",
  notes: "",
});

export function createProfile(name = "My writing profile", now: Date = new Date()): WritingProfile {
  return {
    format: PROFILE_FORMAT,
    version: PROFILE_VERSION,
    name,
    updatedAt: now.toISOString(),
    preferences: structuredClone({ ...DEFAULT_PREFERENCES }) as ProfilePreferences,
    inferred: [],
  };
}

export class ProfileError extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    super(`Invalid writing profile: ${problems.join("; ")}`);
    this.name = "ProfileError";
    this.problems = problems;
  }
}

const TONES: readonly Tone[] = ["neutral", "friendly", "professional", "confident", "casual"];
const FORMALITIES: readonly Formality[] = ["casual", "neutral", "formal"];
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isStr = (v: unknown, max = 500): v is string => typeof v === "string" && v.length <= max;

/** Validates a value as a profile, returning a normalized copy. Unknown keys are dropped, never interpreted. */
export function validateProfile(value: unknown): WritingProfile {
  const problems: string[] = [];
  if (!isObj(value)) throw new ProfileError(["profile must be a JSON object"]);
  if (value.format !== PROFILE_FORMAT) problems.push(`format must be "${PROFILE_FORMAT}"`);
  if (value.version !== PROFILE_VERSION) problems.push(`version ${String(value.version)} is not supported (expected ${PROFILE_VERSION})`);
  if (!isStr(value.name, 120) || !value.name.trim()) problems.push("name must be a non-empty string of at most 120 characters");
  const p = isObj(value.preferences) ? value.preferences : (problems.push("preferences must be an object"), {} as Record<string, unknown>);

  const tone = p.tone ?? DEFAULT_PREFERENCES.tone;
  if (!TONES.includes(tone as Tone)) problems.push(`preferences.tone must be one of ${TONES.join(", ")}`);
  const formality = p.formality ?? DEFAULT_PREFERENCES.formality;
  if (!FORMALITIES.includes(formality as Formality)) problems.push(`preferences.formality must be one of ${FORMALITIES.join(", ")}`);
  const maxSentenceWords = p.maxSentenceWords ?? DEFAULT_PREFERENCES.maxSentenceWords;
  if (typeof maxSentenceWords !== "number" || !Number.isInteger(maxSentenceWords) || maxSentenceWords < 8 || maxSentenceWords > 120)
    problems.push("preferences.maxSentenceWords must be an integer from 8 to 120");

  const acceptedWords = p.acceptedWords ?? [];
  if (!Array.isArray(acceptedWords) || acceptedWords.length > 5000 || !acceptedWords.every((w) => isStr(w, 64) && /^\S+$/.test(w)))
    problems.push("preferences.acceptedWords must be at most 5000 single words");

  const vocabularies = p.vocabularies ?? [...VOCABULARY_IDS];
  if (!Array.isArray(vocabularies) || !vocabularies.every((v) => VOCABULARY_IDS.includes(v as VocabularyId)))
    problems.push(`preferences.vocabularies must be a list of ${VOCABULARY_IDS.join(", ")}`);

  const phrasesToAvoid = p.phrasesToAvoid ?? [];
  if (
    !Array.isArray(phrasesToAvoid) ||
    phrasesToAvoid.length > 500 ||
    !phrasesToAvoid.every((a) => isObj(a) && isStr(a.phrase, 120) && a.phrase.trim() !== "" && (a.suggestion === undefined || isStr(a.suggestion, 120)) && (a.reason === undefined || isStr(a.reason, 200)))
  )
    problems.push("preferences.phrasesToAvoid must be at most 500 entries of { phrase, suggestion?, reason? }");

  const preferredTerms = p.preferredTerms ?? [];
  if (
    !Array.isArray(preferredTerms) ||
    preferredTerms.length > 500 ||
    !preferredTerms.every((t) => isObj(t) && isStr(t.use, 80) && t.use.trim() !== "" && Array.isArray(t.insteadOf) && t.insteadOf.length > 0 && t.insteadOf.every((i) => isStr(i, 80) && i.trim() !== ""))
  )
    problems.push("preferences.preferredTerms must be at most 500 entries of { use, insteadOf: [..] }");

  const contractions = p.contractions ?? DEFAULT_PREFERENCES.contractions;
  if (contractions !== "allow" && contractions !== "avoid") problems.push('preferences.contractions must be "allow" or "avoid"');
  const passiveVoice = p.passiveVoice ?? DEFAULT_PREFERENCES.passiveVoice;
  if (passiveVoice !== "flag" && passiveVoice !== "ignore") problems.push('preferences.passiveVoice must be "flag" or "ignore"');
  const notes = p.notes ?? "";
  if (!isStr(notes, 2000)) problems.push("preferences.notes must be a string of at most 2000 characters");

  const inferred = value.inferred ?? [];
  if (
    !Array.isArray(inferred) ||
    inferred.length > 200 ||
    !inferred.every(
      (i) =>
        isObj(i) &&
        isStr(i.key, 80) &&
        isStr(i.value, 500) &&
        (i.status === "proposed" || i.status === "accepted" || i.status === "rejected") &&
        isObj(i.source) &&
        isStr(i.source.provider, 80) &&
        isStr(i.source.model, 200) &&
        isStr(i.source.at, 40),
    )
  )
    problems.push("inferred must be at most 200 entries, each with key, value, status and a model source");

  const updatedAt = isStr(value.updatedAt, 40) && !Number.isNaN(Date.parse(value.updatedAt)) ? value.updatedAt : null;
  if (!updatedAt) problems.push("updatedAt must be an ISO-8601 timestamp");

  if (problems.length) throw new ProfileError(problems);

  return {
    format: PROFILE_FORMAT,
    version: PROFILE_VERSION,
    name: (value.name as string).trim(),
    updatedAt: updatedAt!,
    preferences: {
      tone: tone as Tone,
      formality: formality as Formality,
      maxSentenceWords: maxSentenceWords as number,
      acceptedWords: dedupe((acceptedWords as string[]).map((w) => w.trim())),
      vocabularies: dedupe(vocabularies as string[]) as VocabularyId[],
      phrasesToAvoid: (phrasesToAvoid as AvoidedPhrase[]).map((a) => ({
        phrase: a.phrase.trim(),
        ...(a.suggestion !== undefined ? { suggestion: a.suggestion } : {}),
        ...(a.reason !== undefined ? { reason: a.reason } : {}),
      })),
      preferredTerms: (preferredTerms as PreferredTerm[]).map((t) => ({ use: t.use.trim(), insteadOf: dedupe(t.insteadOf.map((i) => i.trim())) })),
      contractions: contractions as "allow" | "avoid",
      passiveVoice: passiveVoice as "flag" | "ignore",
      notes: notes as string,
    },
    inferred: (inferred as InferredPreference[]).map((i) => ({ key: i.key, value: i.value, status: i.status, source: { provider: i.source.provider, model: i.source.model, at: i.source.at } })),
  };
}

function dedupe(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))];
}

/** Serializes a profile for export: validated, stable key order, human-readable. */
export function exportProfile(profile: WritingProfile): string {
  return JSON.stringify(validateProfile(profile), null, 2) + "\n";
}

/** Parses and validates an exported profile. Refuses oversized input before parsing it. */
export function importProfile(json: string): WritingProfile {
  if (new TextEncoder().encode(json).byteLength > MAX_PROFILE_BYTES) throw new ProfileError([`profile is larger than ${MAX_PROFILE_BYTES} bytes`]);
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (error) {
    throw new ProfileError([`not valid JSON: ${(error as Error).message}`]);
  }
  return validateProfile(parsed);
}

/** Returns a new profile with the given preference changes applied and validated. */
export function updatePreferences(profile: WritingProfile, changes: Partial<ProfilePreferences>, now: Date = new Date()): WritingProfile {
  return validateProfile({ ...profile, updatedAt: now.toISOString(), preferences: { ...profile.preferences, ...changes } });
}

/** Adds a word to the personal dictionary (user action: "Add to dictionary"). */
export function acceptWord(profile: WritingProfile, word: string, now: Date = new Date()): WritingProfile {
  const w = word.trim();
  if (!w || profile.preferences.acceptedWords.includes(w)) return profile;
  return updatePreferences(profile, { acceptedWords: [...profile.preferences.acceptedWords, w] }, now);
}

/** Records a model-proposed preference. It has no effect until the user accepts it. */
export function proposeInferred(profile: WritingProfile, proposal: Omit<InferredPreference, "status">, now: Date = new Date()): WritingProfile {
  return validateProfile({ ...profile, updatedAt: now.toISOString(), inferred: [...profile.inferred, { ...proposal, status: "proposed" }] });
}

export function decideInferred(profile: WritingProfile, key: string, decision: "accepted" | "rejected", now: Date = new Date()): WritingProfile {
  return validateProfile({ ...profile, updatedAt: now.toISOString(), inferred: profile.inferred.map((i) => (i.key === key ? { ...i, status: decision } : i)) });
}

/**
 * The guidance a rewriter may use: the user's stated preferences plus inferred preferences the user accepted.
 * Proposed and rejected inferences are never included.
 */
export function rewriteGuidance(profile: WritingProfile | undefined): string[] {
  if (!profile) return [];
  const p = profile.preferences;
  const lines: string[] = [];
  if (p.tone !== "neutral") lines.push(`Preferred tone: ${p.tone}.`);
  if (p.formality !== "neutral") lines.push(`Formality: ${p.formality}.`);
  lines.push(`Keep sentences under ${p.maxSentenceWords} words.`);
  if (p.contractions === "avoid") lines.push("Do not use contractions.");
  for (const t of p.preferredTerms) lines.push(`Write "${t.use}", not ${t.insteadOf.map((i) => `"${i}"`).join(" or ")}.`);
  for (const a of p.phrasesToAvoid) lines.push(`Avoid the phrase "${a.phrase}"${a.suggestion ? `; use "${a.suggestion}"` : ""}.`);
  if (p.notes.trim()) lines.push(`Writer's notes: ${p.notes.trim()}`);
  for (const i of profile.inferred) if (i.status === "accepted") lines.push(`${i.key}: ${i.value}`);
  return lines;
}
