/**
 * The writing preferences the rules read. Stored per person in FeltDB (feltkit/app.ts `profiles`); this file only
 * holds their shape, defaults and the prompt guidance derived from them. No documents are ever stored.
 */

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

export interface WritingProfile {
  name: string;
  preferences: ProfilePreferences;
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

export function createProfile(name = "My writing profile"): WritingProfile {
  return { name, preferences: structuredClone({ ...DEFAULT_PREFERENCES }) as ProfilePreferences };
}

export function updatePreferences(profile: WritingProfile, changes: Partial<ProfilePreferences>): WritingProfile {
  return { ...profile, preferences: { ...profile.preferences, ...changes } };
}

/** Lines of guidance for a model rewrite, from the person's stated preferences only. */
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
  return lines;
}
