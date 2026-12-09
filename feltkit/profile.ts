/**
 * Each person's writing preferences, in FeltDB. The record is the person's own: only they read or change it.
 * Reading it is also the export (the JSON returned); `update` with those preferences is the import.
 */
import { s, type QueryCtx } from "@feltdb/feltkit";
import { app, profiles } from "./app.ts";
import { Profile } from "./schemas.ts";
import { DEFAULT_PREFERENCES, type ProfilePreferences, type WritingProfile } from "../shared/profile.ts";

export interface StoredProfile extends WritingProfile {
  aiEnabled: boolean;
  stored: boolean;
}

/** The caller's profile, or the defaults when they have not saved one (nothing is written by a read). */
export async function profileOf(ctx: Pick<QueryCtx, "db" | "auth">): Promise<StoredProfile> {
  const owner = ctx.auth.requirePrincipal().id;
  const [row] = await ctx.db.find(profiles, { owner });
  if (!row) return { name: "My writing profile", preferences: structuredClone({ ...DEFAULT_PREFERENCES }) as ProfilePreferences, aiEnabled: false, stored: false };
  const { name, aiEnabled, tone, formality, maxSentenceWords, acceptedWords, vocabularies, phrasesToAvoid, preferredTerms, contractions, passiveVoice, notes } = row;
  return { name, aiEnabled, stored: true, preferences: { tone, formality, maxSentenceWords, acceptedWords, vocabularies, phrasesToAvoid, preferredTerms, contractions, passiveVoice, notes } };
}

export const get = app.query({
  access: "profile.read",
  returns: Profile,
  capability: { name: "profile.get", description: "The caller's writing preferences (also their export)." },
  handler: async (ctx) => profileOf(ctx),
});

const preferenceArgs = {
  name: s.optional(s.string({ minLength: 1, maxLength: 120 })),
  aiEnabled: s.optional(s.boolean()),
  tone: s.optional(s.enum(["neutral", "friendly", "professional", "confident", "casual"] as const)),
  formality: s.optional(s.enum(["casual", "neutral", "formal"] as const)),
  maxSentenceWords: s.optional(s.integer({ minimum: 8, maximum: 120 })),
  acceptedWords: s.optional(s.array(s.string({ minLength: 1, maxLength: 64 }), { maxItems: 5000 })),
  vocabularies: s.optional(s.array(s.enum(["business", "technical", "informal"] as const))),
  phrasesToAvoid: s.optional(s.array(s.object({ phrase: s.string({ minLength: 1, maxLength: 200 }), suggestion: s.optional(s.string({ maxLength: 200 })), reason: s.optional(s.string({ maxLength: 300 })) }), { maxItems: 500 })),
  preferredTerms: s.optional(s.array(s.object({ use: s.string({ minLength: 1, maxLength: 100 }), insteadOf: s.array(s.string({ minLength: 1, maxLength: 100 }), { maxItems: 20 }) }), { maxItems: 500 })),
  contractions: s.optional(s.enum(["allow", "avoid"] as const)),
  passiveVoice: s.optional(s.enum(["flag", "ignore"] as const)),
  notes: s.optional(s.string({ maxLength: 2000 })),
};

/** Changes only the fields given. The first change creates the record from the defaults. */
export const update = app.mutation({
  access: "profile.write",
  args: preferenceArgs,
  returns: s.string(),
  capability: { name: "profile.update", description: "Change the caller's writing preferences (or import an exported profile)." },
  handler: async (ctx, changes) => {
    const owner = ctx.auth.requirePrincipal().id;
    const defined = Object.fromEntries(Object.entries(changes).filter(([, v]) => v !== undefined));
    const [row] = await ctx.db.find(profiles, { owner });
    if (row) {
      await ctx.db.patch(profiles, row.id, { ...defined, updatedAt: Date.now() });
      return row.id;
    }
    return ctx.db.insert(profiles, { owner, name: "My writing profile", aiEnabled: false, ...structuredClone({ ...DEFAULT_PREFERENCES }), ...defined, updatedAt: Date.now() });
  },
});

/** "Add to dictionary": the word is accepted as correctly spelled for this person from now on. */
export const addWord = app.mutation({
  access: "profile.write",
  args: { word: s.string({ minLength: 1, maxLength: 64, pattern: "^\\S+$" }) },
  returns: s.null(),
  capability: { name: "dictionary.add", description: "Accept a word as correctly spelled for the caller." },
  handler: async (ctx, { word }) => {
    const owner = ctx.auth.requirePrincipal().id;
    const [row] = await ctx.db.find(profiles, { owner });
    if (!row) {
      await ctx.db.insert(profiles, { owner, name: "My writing profile", aiEnabled: false, ...structuredClone({ ...DEFAULT_PREFERENCES }), acceptedWords: [word], updatedAt: Date.now() });
      return null;
    }
    if (!row.acceptedWords.includes(word)) await ctx.db.patch(profiles, row.id, { acceptedWords: [...row.acceptedWords, word], updatedAt: Date.now() });
    return null;
  },
});
