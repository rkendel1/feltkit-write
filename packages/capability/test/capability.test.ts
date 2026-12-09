import { test, before } from "node:test";
import assert from "node:assert/strict";
import { createClient } from "@appport/client";
import { createServer } from "@appport/server";
import { createInProcessTransport } from "@appport/transport-inprocess";
import { createAIRewriter, createDeterministicRewriter, createRulesEngine, WritingService, type TextGenerator } from "@feltkit-write/engine";
import { loadEnglishDictionary } from "@feltkit-write/engine/dictionary";
import { createProfile, updatePreferences } from "@feltkit-write/profile";
import { CancellationRegistry, createWritingApplication, WRITING_PERMISSIONS, type AIState, type AuditRecord } from "../src/index.ts";

let service: WritingService;
let gen: TextGenerator & { calls: number; hang?: boolean };
const ai: AIState = { enabled: false, locality: "on-device", ready: true };
const audit: AuditRecord[] = [];
const cancellation = new CancellationRegistry();
let profile = createProfile();

before(async () => {
  const engine = createRulesEngine({ dictionary: await loadEnglishDictionary() });
  gen = {
    calls: 0,
    describe: () => ({ provider: "webllm", model: "Qwen2.5-0.5B-Instruct-q4f16_1-MLC", locality: "on-device", ready: true }),
    async generate(_m, o) {
      gen.calls++;
      if (gen.hang) await new Promise((_, rej) => o.signal?.addEventListener("abort", () => rej(o.signal!.reason)));
      return { text: "Could you please send the report by Friday?" };
    },
  };
  service = new WritingService({ engines: [engine], rewriters: [createDeterministicRewriter(engine), createAIRewriter(gen)] });
});

function clientFor(permissions: string[], principal = "test-page") {
  const application = createWritingApplication({ service, ai: () => ai, profile: () => profile, audit: (r) => audit.push(r), cancellation });
  const server = createServer({ application });
  const identity = {
    principal: { id: principal, type: "application" as const },
    session: { id: `s-${principal}`, applicationId: "com.feltkit.write", createdAt: new Date().toISOString(), permissions, principal: { id: principal, type: "application" as const } },
  };
  return { client: createClient({ transport: createInProcessTransport({ server, identity }) }), server };
}

const ALL = [WRITING_PERMISSIONS.check, WRITING_PERMISSIONS.correct, WRITING_PERMISSIONS.rewrite, WRITING_PERMISSIONS.analyze];

test("manifest declares every writing capability with permissions and observation effect", async () => {
  const { server } = clientFor(ALL);
  const m = server.manifest();
  const caps = Object.fromEntries(m.capabilities.map((c) => [c.name, c]));
  for (const name of ["writing.check", "writing.correct", "writing.rewrite", "writing.tone.adjust", "writing.analyze", "writing.status"]) {
    assert.ok(caps[name], name);
    assert.equal(caps[name]!.effect, "observation", name);
  }
  assert.deepEqual(caps["writing.check"]!.authorization, ["writing.check"]);
  assert.deepEqual(caps["writing.rewrite"]!.authorization, ["writing.rewrite"]);
  assert.deepEqual(caps["writing.tone.adjust"]!.authorization, ["writing.rewrite"]);
  assert.deepEqual(caps["writing.analyze"]!.authorization, ["writing.analyze"]);
  assert.equal(m.application.id, "com.feltkit.write");
});

test("writing.check over a real AppPort transport returns normalized, positioned suggestions", async () => {
  const { client } = clientFor(ALL);
  await client.connect();
  const r = await client.call<{ suggestions: { original: string; replacement: string; provenance: { origin: string } }[] }>("writing.check", { text: "I recieve alot of mail." });
  assert.deepEqual(r.suggestions.map((s) => [s.original, s.replacement, s.provenance.origin]), [["recieve", "receive", "deterministic"], ["alot", "a lot", "deterministic"]]);
});

test("the user's profile is applied by the host; a caller can opt out", async () => {
  profile = updatePreferences(createProfile(), { preferredTerms: [{ use: "sign in", insteadOf: ["log in"] }] });
  const { client } = clientFor(ALL);
  const withProfile = await client.call<{ suggestions: { replacement: string }[] }>("writing.check", { text: "Please log in first." });
  assert.equal(withProfile.suggestions[0]!.replacement, "sign in");
  const without = await client.call<{ suggestions: unknown[] }>("writing.check", { text: "Please log in first.", useProfile: false });
  assert.equal(without.suggestions.length, 0);
  profile = createProfile();
});

test("permission boundaries: missing permission is FORBIDDEN; oversized input is INVALID_INPUT", async () => {
  const { client } = clientFor([WRITING_PERMISSIONS.check]);
  await assert.rejects(client.call("writing.rewrite", { text: "hi", goal: "concise" }), { code: "FORBIDDEN" });
  await assert.rejects(client.call("writing.check", { text: "x".repeat(20_001) }), { code: "INVALID_INPUT" });
});

test("AI needs both the user's switch and the caller's writing.ai grant; otherwise rules or a clear refusal", async () => {
  ai.enabled = false;
  const { client: withoutGrant } = clientFor(ALL);
  const viaRules = await withoutGrant.call<{ rewritten: string; provenance: { origin: string } }>("writing.rewrite", { text: "In order to win, we plan ahead.", goal: "concise" });
  assert.equal(viaRules.provenance.origin, "deterministic");
  assert.equal(viaRules.rewritten, "To win, we plan.");
  await assert.rejects(withoutGrant.call("writing.tone.adjust", { text: "can u send it", tone: "professional" }), (e: { code: string; message: string }) => e.code === "writing.UNAVAILABLE" && /turned off/.test(e.message));
  assert.equal(gen.calls, 0, "the model was never called while AI was off");

  ai.enabled = true;
  const { client: granted } = clientFor([...ALL, WRITING_PERMISSIONS.ai]);
  const r = await granted.call<{ rewritten: string; provenance: { origin: string; model: string }; requiresApproval: boolean }>("writing.tone.adjust", { text: "can u send the report by friday", tone: "professional" });
  assert.equal(r.provenance.origin, "ai");
  assert.equal(r.requiresApproval, true);
  // Enabled by the user but not granted to this caller: still no model.
  const before = gen.calls;
  await withoutGrant.call("writing.rewrite", { text: "In order to win.", goal: "concise" });
  assert.equal(gen.calls, before);
  // Remote providers are refused by default even with AI on.
  ai.locality = "remote";
  const st = await granted.call<{ ai: { allowedForCaller: boolean } }>("writing.status", {});
  assert.equal(st.ai.allowedForCaller, false);
  ai.locality = "on-device";
  ai.enabled = false;
});

test("cancellation by request id reaches the model, and the audit log never contains text", async () => {
  ai.enabled = true;
  gen.hang = true;
  const { client } = clientFor([...ALL, WRITING_PERMISSIONS.ai]);
  const p = client.call("writing.rewrite", { text: "secret plans for the merger", goal: "friendly" });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(cancellation.pending, 1);
  // The host cancels by request id (from the extension's cancel message).
  for (const id of cancellation.pendingIds()) cancellation.cancel(id);
  await assert.rejects(p, { code: "CANCELLED" });
  gen.hang = false;
  ai.enabled = false;
  const json = JSON.stringify(audit);
  assert.ok(!json.includes("secret"), "audit contains no user text");
  assert.ok(audit.some((a) => a.capability === "writing.rewrite" && a.outcome === "error" && a.errorCode === "CANCELLED"));
  assert.ok(audit.some((a) => a.origin === "ai" && a.model === "Qwen2.5-0.5B-Instruct-q4f16_1-MLC"));
});
