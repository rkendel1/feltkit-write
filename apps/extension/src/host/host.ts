/**
 * The writing host: an offscreen document that owns the writing engine, the AppPort application, and the
 * local model. Content scripts, the options page and the popup reach it only through AppPort envelopes over
 * extension messaging. It holds no settings of its own: the service worker sends them.
 */
import { pageOrigin } from "../shared/sender.ts";
import { defineCapability, type AnyCapability } from "@appport/core";
import { createServer, type Identity } from "@appport/server";
import { AppPortError } from "@appport/protocol";
import { s } from "@appport/schema";
import { CancellationRegistry, createWritingApplication, WRITING_PERMISSIONS, type AuditRecord } from "@feltkit-write/capability";
import { createAIRewriter, createDeterministicRewriter, createRulesEngine, fingerprint, WritingService, type WritingEngine } from "@feltkit-write/engine";
import { asTextGenerator, compatibility, ProviderRegistry, selectModel, type InferenceProvider } from "@feltkit-write/inference";
import { createProfile, type WritingProfile } from "@feltkit-write/profile";
import { isMessage, type AppPortReply } from "../shared/messages.ts";
import { DEFAULT_SETTINGS, type Settings } from "../shared/settings.ts";

const ADMIN = "writing.admin";
const t0 = performance.now();
let settings: Settings = DEFAULT_SETTINGS;
let profile: WritingProfile = createProfile();
const audit: AuditRecord[] = [];
const cancellation = new CancellationRegistry();
const owners = new Map<string, string>();
const timings: Record<string, number> = {};

// ---- configuration from the service worker ---------------------------------------------------------------------

let resolveConfigured!: () => void;
const configured = new Promise<void>((r) => (resolveConfigured = r));

async function applyConfig(next: Settings, nextProfile: WritingProfile): Promise<void> {
  const aiWasOn = settings.aiEnabled;
  settings = next;
  profile = nextProfile;
  resolveConfigured();
  if (aiWasOn && !next.aiEnabled) await registry.deactivate().catch(() => undefined); // AI off: free the model now
  if (!next.auditLog) audit.length = 0;
}

// ---- engine ------------------------------------------------------------------------------------------------------

async function loadDictionary() {
  const [aff, dic] = await Promise.all(["dict/en_US.aff", "dict/en_US.dic"].map((p) => fetch(chrome.runtime.getURL(p)).then((r) => r.text())));
  return { aff: aff!, dic: dic! };
}

const dictionaryStart = performance.now();
const rules = createRulesEngine({ dictionary: await loadDictionary() });
timings.engineReadyMs = Math.round(performance.now() - dictionaryStart);

/** The rules engine, filtered by the user's settings: enabled categories, minimum confidence, ignored issues. */
const settingsAwareRules: WritingEngine = {
  ...rules,
  async check(request, signal) {
    const enabled = new Set(Object.entries(settings.categories).filter(([, on]) => on).map(([c]) => c));
    const out = await rules.check({ ...request, categories: (request.categories ?? rules.categories).filter((c) => enabled.has(c)) }, signal);
    const ignored = new Set(settings.ignored);
    return out.filter((s) => (s.confidence ?? 1) >= settings.minConfidence && !ignored.has(fingerprint(s)));
  },
};

// ---- inference (created on first use: no model code loads while AI is unused) -----------------------------------

const registry = new ProviderRegistry({ allowRemote: false });
let webllm: InferenceProvider | null = null;
let loadController: AbortController | null = null;

declare const __REMOTE_MODEL_LIBS__: boolean;

/** Model libraries (WebGPU WASM) packaged in this build, by model id. */
let packagedLibs: Promise<Record<string, string>> | null = null;
const packaged = (): Promise<Record<string, string>> =>
  (packagedLibs ??= fetch(chrome.runtime.getURL("models/libs.json")).then((r) => (r.ok ? (r.json() as Promise<Record<string, string>>) : {}), () => ({})));

/** Why a model cannot be used in this build, or null. Distributed builds never load model code from the network. */
async function notPackaged(modelId: string): Promise<string | null> {
  if (__REMOTE_MODEL_LIBS__ || (await packaged())[modelId]) return null;
  return "This model's runtime library is not included in this build of FeltKit Write.";
}

async function provider(): Promise<InferenceProvider> {
  if (webllm) return webllm;
  const [{ WebLLMInferenceProvider }, webllmLib] = await Promise.all([import("@feltkit-write/inference/webllm"), import("@mlc-ai/web-llm")]);
  const vendored = await packaged();
  const appConfig = {
    ...webllmLib.prebuiltAppConfig,
    cacheBackend: "cache" as const,
    // Packaged libraries replace WebLLM's GitHub URLs. Unless this is a development build, models without a
    // packaged library are removed, so WebLLM has no remote code URL to fetch.
    model_list: webllmLib.prebuiltAppConfig.model_list
      .filter((m: { model_id: string }) => (__REMOTE_MODEL_LIBS__ ? true : m.model_id in vendored))
      .map((m: { model_id: string; model_lib: string }) => (vendored[m.model_id] ? { ...m, model_lib: chrome.runtime.getURL(vendored[m.model_id]!) } : m)),
  };
  webllm = new WebLLMInferenceProvider({
    createWorker: () => new Worker(chrome.runtime.getURL("webllm-worker.js"), { type: "module" }),
    appConfig,
  });
  registry.register(webllm);
  await registry.activate(webllm.id);
  return webllm;
}

const generator = asTextGenerator(registry);
const service = new WritingService({ engines: [settingsAwareRules], rewriters: [createDeterministicRewriter(rules), createAIRewriter(generator)] });

// ---- model management capabilities (options page only) ----------------------------------------------------------

const ModelId = s.string({ minLength: 1, maxLength: 120 });
const modelCapabilities: AnyCapability[] = [
  defineCapability({
    name: "writing.models.status",
    version: 1,
    description: "Device assessment, model catalog with compatibility and cache state, and the provider's status.",
    effect: "observation",
    authorization: [ADMIN],
    input: s.object({}),
    output: s.unknown(),
    handler: async () => {
      const p = await provider();
      const device = await p.assess();
      const models = await p.listModels();
      const withState = await Promise.all(
        models.map(async (m) => {
          const c = compatibility(m, device);
          const missing = await notPackaged(m.id);
          return { ...m, ...c, ...(missing ? { ok: false, reasons: [missing, ...c.reasons] } : {}), packaged: !missing, cache: await p.cacheInfo(m.id).catch((e: Error) => ({ modelId: m.id, cached: false, error: e.message })) };
        }),
      );
      return { device, models: withState, recommended: selectModel(models, device)?.id ?? null, provider: { id: p.id, displayName: p.displayName, locality: p.locality, status: p.status() }, vendoredLibraries: Object.keys(await packaged()), timings };
    },
  }),
  defineCapability({
    name: "writing.models.load",
    version: 1,
    description: "Start downloading (if needed) and initializing a model. Returns at once; follow progress with writing.models.status.",
    effect: "consequential",
    authorization: [ADMIN],
    input: s.object({ modelId: ModelId }),
    output: s.object({ started: s.boolean() }),
    handler: async ({ modelId }) => {
      const p = await provider();
      // Refuse up front rather than report a start that can only fail.
      const missing = await notPackaged(modelId);
      if (missing) throw new AppPortError("writing.UNAVAILABLE", missing, { details: { reason: "not-packaged" } });
      const device = await p.assess();
      if (!device.webgpu) throw new AppPortError("writing.UNAVAILABLE", `This device cannot run local models: ${device.reasons.join(" ")}`, { details: { reason: "unsupported" } });
      loadController?.abort();
      const controller = new AbortController();
      loadController = controller;
      p.load(modelId, { signal: controller.signal }).catch(() => undefined).finally(() => {
        if (loadController === controller) loadController = null;
      });
      return { started: true };
    },
  }),
  defineCapability({
    name: "writing.models.cancel",
    version: 1,
    description: "Cancel a model download/initialization or the current generation.",
    effect: "consequential",
    authorization: [ADMIN],
    input: s.object({}),
    output: s.object({ cancelled: s.boolean() }),
    handler: async () => {
      const had = Boolean(loadController);
      loadController?.abort();
      webllm?.cancel();
      return { cancelled: had };
    },
  }),
  defineCapability({
    name: "writing.models.unload",
    version: 1,
    description: "Unload the model and free its memory. The download stays cached.",
    effect: "consequential",
    authorization: [ADMIN],
    input: s.object({}),
    output: s.object({ unloaded: s.boolean() }),
    handler: async () => {
      await webllm?.unload();
      return { unloaded: true };
    },
  }),
  defineCapability({
    name: "writing.models.delete",
    version: 1,
    description: "Delete a model's cached files from this browser.",
    effect: "consequential",
    authorization: [ADMIN],
    input: s.object({ modelId: ModelId }),
    output: s.object({ deleted: s.boolean() }),
    handler: async ({ modelId }) => {
      await (await provider()).deleteCached(modelId);
      return { deleted: true };
    },
  }),
  defineCapability({
    name: "writing.audit.list",
    version: 1,
    description: "The local, metadata-only record of writing calls (when enabled). Never contains text.",
    effect: "observation",
    authorization: [ADMIN],
    input: s.object({}),
    output: s.unknown(),
    handler: async () => ({ enabled: settings.auditLog, records: audit.slice(-200) }),
  }),
  defineCapability({
    name: "writing.host.metrics",
    version: 1,
    description: "Host startup timings and memory, for diagnostics.",
    effect: "observation",
    authorization: [ADMIN],
    input: s.object({}),
    output: s.unknown(),
    handler: async () => ({ timings, memory: (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? null, provider: webllm?.status() ?? null }),
  }),
];

const application = createWritingApplication({
  service,
  ai: () => ({ enabled: settings.aiEnabled, locality: "on-device", ready: generator.describe().ready }),
  allowRemote: () => false,
  profile: () => profile,
  audit: (r) => {
    if (!settings.auditLog) return;
    audit.push(r);
    if (audit.length > 500) audit.splice(0, audit.length - 500);
  },
  cancellation,
  extraCapabilities: modelCapabilities,
});
const server = createServer({ application });

// ---- identity: from the browser's account of the sender, never from the message ---------------------------------

const BASE = [WRITING_PERMISSIONS.check, WRITING_PERMISSIONS.correct, WRITING_PERMISSIONS.rewrite, WRITING_PERMISSIONS.analyze];

function identityFor(sender: chrome.runtime.MessageSender): Identity | null {
  if (sender.id !== chrome.runtime.id) return null;
  const ai = settings.aiEnabled ? [WRITING_PERMISSIONS.ai] : [];
  const session = (id: string, permissions: string[]): Identity => {
    const principal = { id, type: "application" as const };
    return { principal, session: { id: `session:${id}`, applicationId: "com.feltkit.write", createdAt: new Date().toISOString(), permissions, principal } };
  };
  const url = sender.url ?? "";
  // Extension pages can run in a tab (Settings always does): recognize them by origin and URL, not by `sender.tab`.
  const ours = sender.origin === new URL(chrome.runtime.getURL("")).origin;
  if (ours && url.startsWith(chrome.runtime.getURL("options.html"))) return session("extension:settings", [...BASE, ...ai, ADMIN]);
  if (ours && url.startsWith(chrome.runtime.getURL("popup.html"))) return session("extension:popup", [WRITING_PERMISSIONS.check, WRITING_PERMISSIONS.analyze]);
  const origin = pageOrigin(sender);
  if (origin) {
    const allowed = settings.enabled && !settings.pausedSites.includes(origin);
    return session(`page:${origin}`, allowed ? [...BASE, ...ai] : []);
  }
  return null;
}

const senderKey = (sender: chrome.runtime.MessageSender) => `${sender.tab?.id ?? "x"}:${sender.frameId ?? 0}:${sender.url ?? ""}`;
const fromServiceWorker = (sender: chrome.runtime.MessageSender) => sender.id === chrome.runtime.id && !sender.tab && sender.url === chrome.runtime.getURL("background.js");

async function handleAppPort(envelope: unknown, sender: chrome.runtime.MessageSender): Promise<AppPortReply> {
  await configured;
  const identity = identityFor(sender);
  if (!identity) return { ok: false, error: "Unknown sender." };
  const requestId = (envelope as { requestId?: unknown })?.requestId;
  if (typeof requestId === "string") owners.set(requestId, senderKey(sender));
  try {
    const response = await server.handleUnary(envelope, { identity, transport: "extension-messaging" });
    return { ok: true, response };
  } finally {
    if (typeof requestId === "string") owners.delete(requestId);
  }
}

chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  if (!isMessage(message) || sender.id !== chrome.runtime.id) return false;
  switch (message.kind) {
    case "appport":
      handleAppPort(message.envelope, sender).then(sendResponse, (e: Error) => sendResponse({ ok: false, error: e.message } satisfies AppPortReply));
      return true;
    case "appport.cancel":
      // Only the context that sent a request may cancel it.
      if (owners.get(message.requestId) === senderKey(sender)) cancellation.cancel(message.requestId);
      return false;
    case "host.config":
      if (fromServiceWorker(sender)) void applyConfig(message.settings, message.profile);
      return false;
    default:
      return false;
  }
});

// Ask for configuration; the service worker answers with host.config.
const config = (await chrome.runtime.sendMessage({ kind: "host.hello" })) as { settings: Settings; profile: WritingProfile } | undefined;
if (config) await applyConfig(config.settings, config.profile);
timings.hostReadyMs = Math.round(performance.now() - t0);

// Optional: reload the chosen model from the browser cache at startup (never downloads).
if (settings.aiEnabled && settings.loadModelOnStartup && settings.modelId) {
  const p = await provider();
  if ((await p.cacheInfo(settings.modelId)).cached) void p.load(settings.modelId).catch(() => undefined);
}
