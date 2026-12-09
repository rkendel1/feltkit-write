/**
 * FeltKit Write: who may do what, and the one thing it stores (each person's writing preferences).
 *
 * Documents are never stored: text arrives as a function argument, is checked, and the result goes back.
 * Everything that is stored lives in this environment's FeltDB instance (.feltkit/development/state in
 * development; `npx feltkit inspect` shows it).
 */
import { feltkit, s } from "@feltdb/feltkit";
import { VOCABULARY_IDS } from "../shared/profile.ts";

export const app = feltkit({
  name: "feltkit-write",
  description: "Local-first writing assistant: deterministic spelling, grammar and style checks, and model rewrites only when you turn them on.",
  roles: {
    // Writers check and rewrite their own text and keep their own preferences. feltkit.agent.read/write: FeltKit
    // records each model generation as agent work owned by the caller, and refuses an action without them.
    member: ["writing.*", "profile.*", "feltkit.agent.read", "feltkit.agent.write"],
    // Agents (MCP, other applications) may check text through the same capabilities. They have no profile.
    agent: ["writing.check", "writing.correct", "writing.analyze"],
    // Admins choose the model (Studio → Models) and hold its credential. Nothing else needs a model.
    admin: ["intelligence.*", "credential.*", "feltkit.operations.*"],
  },
  // Accounts are this app's own (FeltDB holds a password hash only). A new account is a member.
  auth: { accounts: { roles: ["member"] } },
  // Development-only identities.
  dev: {
    users: [
      { id: "ada", name: "Ada Lovelace", roles: ["member", "admin"] },
      { id: "grace", name: "Grace Hopper", roles: ["member"] },
    ],
  },
  // The model for AI rewrites: AppPort Services Intelligence, configured in Studio → Models. Point it at a
  // local OpenAI-compatible server (Ollama, llama.cpp, vLLM) to keep text on this machine.
  services: { intelligence: true },
});

const tone = s.enum(["neutral", "friendly", "professional", "confident", "casual"] as const);

/** One record per person: their stated preferences. Never their documents. */
export const profiles = app.collection("profiles", {
  owner: s.string(),
  name: s.string({ minLength: 1, maxLength: 120 }),
  tone,
  formality: s.enum(["casual", "neutral", "formal"] as const),
  maxSentenceWords: s.integer({ minimum: 8, maximum: 120 }),
  acceptedWords: s.array(s.string({ minLength: 1, maxLength: 64 }), { maxItems: 5000 }),
  vocabularies: s.array(s.enum(VOCABULARY_IDS)),
  phrasesToAvoid: s.array(s.object({ phrase: s.string({ minLength: 1, maxLength: 200 }), suggestion: s.optional(s.string({ maxLength: 200 })), reason: s.optional(s.string({ maxLength: 300 })) }), { maxItems: 500 }),
  preferredTerms: s.array(s.object({ use: s.string({ minLength: 1, maxLength: 100 }), insteadOf: s.array(s.string({ minLength: 1, maxLength: 100 }), { maxItems: 20 }) }), { maxItems: 500 }),
  contractions: s.enum(["allow", "avoid"] as const),
  passiveVoice: s.enum(["flag", "ignore"] as const),
  notes: s.string({ maxLength: 2000 }),
  /** AI rewrites are off until the person turns them on, even when an admin has configured a model. */
  aiEnabled: s.boolean(),
  updatedAt: s.number(),
});
