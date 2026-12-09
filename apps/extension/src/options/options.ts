/**
 * Settings and model management. Writes settings and the profile to storage directly (a trusted extension
 * page); talks to the host only through AppPort capabilities.
 */
import { ISSUE_CATEGORIES, type Suggestion } from "@feltkit-write/engine";
import type { CacheInfo, DeviceAssessment, ModelDescriptor, ProviderStatus } from "@feltkit-write/inference";
import { createProfile, exportProfile, importProfile, ProfileError, updatePreferences, validateProfile, VOCABULARY_IDS, type VocabularyId, type WritingProfile, decideInferred } from "@feltkit-write/profile";
import { call } from "../shared/appport-runtime.ts";
import { normalizeSettings, patternOrigin, STORAGE_KEYS, type Settings } from "../shared/settings.ts";
import { h, nodes } from "../content/ui.ts";

type ModelRow = ModelDescriptor & { ok: boolean; reasons: string[]; cache: CacheInfo & { error?: string } };
interface ModelsStatus {
  device: DeviceAssessment;
  models: ModelRow[];
  recommended: string | null;
  provider: { id: string; displayName: string; locality: string; status: ProviderStatus };
  vendoredLibraries: string[];
  timings: Record<string, number>;
}

const app = document.getElementById("app")!;
let settings: Settings;
let profile: WritingProfile;
let poll: ReturnType<typeof setInterval> | undefined;

async function load(): Promise<void> {
  const stored = await chrome.storage.local.get([STORAGE_KEYS.settings, STORAGE_KEYS.profile]);
  settings = normalizeSettings(stored[STORAGE_KEYS.settings]);
  try {
    profile = stored[STORAGE_KEYS.profile] ? validateProfile(stored[STORAGE_KEYS.profile]) : createProfile();
  } catch {
    profile = createProfile();
  }
}

async function saveSettings(patch: Partial<Settings>): Promise<void> {
  settings = normalizeSettings({ ...settings, ...patch });
  await chrome.storage.local.set({ [STORAGE_KEYS.settings]: settings });
}

async function saveProfile(next: WritingProfile): Promise<void> {
  profile = validateProfile(next);
  await chrome.storage.local.set({ [STORAGE_KEYS.profile]: profile });
}

const checkbox = (id: string, label: string, checked: boolean, onchange: (v: boolean) => void, hint?: string) =>
  h("label", { class: "row" }, h("input", { type: "checkbox", id, checked: checked ? "" : undefined, onchange: (e: Event) => onchange((e.target as HTMLInputElement).checked) }), h("span", { text: label }), hint ? h("span", { class: "muted", text: hint }) : null);

// ---- sections ------------------------------------------------------------------------------------------------------

function generalSection(): HTMLElement {
  const sites = h("div", { id: "sites" });
  void renderSites(sites);
  return h("section", { id: "general" },
    h("h2", { text: "Writing assistant" }),
    checkbox("enabled", "Check my writing on websites I allow", settings.enabled, (v) => void saveSettings({ enabled: v })),
    h("div", { class: "row" },
      h("span", { text: "Show suggestions in:" }),
      ...ISSUE_CATEGORIES.map((c) => h("label", { class: "row" }, h("input", { type: "checkbox", "data-category": c, checked: settings.categories[c] ? "" : undefined, onchange: (e: Event) => void saveSettings({ categories: { ...settings.categories, [c]: (e.target as HTMLInputElement).checked } }) }), h("span", { text: c }))),
    ),
    h("label", { class: "row" },
      h("span", { text: "Hide suggestions less confident than" }),
      h("input", { type: "number", id: "min-confidence", min: "0", max: "100", step: "5", value: String(Math.round(settings.minConfidence * 100)), onchange: (e: Event) => void saveSettings({ minConfidence: Number((e.target as HTMLInputElement).value) / 100 }) }),
      h("span", { text: "%" }),
    ),
    h("h2", { text: "Websites" }),
    sites,
  );
}

async function renderSites(box: HTMLElement): Promise<void> {
  const origins = (await chrome.permissions.getAll()).origins ?? [];
  const all = origins.some((o) => o === "<all_urls>" || o === "https://*/*");
  box.replaceChildren(...nodes(
    h("p", { class: "muted", text: "FeltKit Write runs only on sites you allow. Allow a site from the toolbar button while you are on it, or allow all sites here." }),
    origins.length
      ? h("ul", {}, ...origins.map((o) => h("li", {},
          h("code", { text: o }), " ",
          settings.pausedSites.includes(patternOrigin(o)) ? h("span", { class: "warn", text: "(paused) " }) : null,
          h("button", { type: "button", text: "Remove access", onclick: async () => { await chrome.permissions.remove({ origins: [o] }); await renderSites(box); } }),
        )))
      : h("p", { text: "No sites allowed yet." }),
    all ? null : h("button", { type: "button", id: "allow-all", text: "Allow on all websites", onclick: async () => {
      if (await chrome.permissions.request({ origins: ["https://*/*", "http://*/*"] })) await renderSites(box);
    } }),
  ));
}

function aiSection(): HTMLElement {
  const body = h("div", { id: "models" }, h("p", { class: "muted", text: "Loading device and model information…" }));
  const section = h("section", { id: "ai" },
    h("h2", { text: "Local AI (optional)" }),
    h("p", { class: "muted", text: "Spelling, grammar, punctuation, clarity and tone checks never need AI. A local model adds rewriting (clarity, tone, voice). Models run on this device with WebGPU; nothing is sent anywhere. Downloads happen only when you click Download." }),
    checkbox("ai-enabled", "Use a local model for rewriting", settings.aiEnabled, async (v) => {
      await saveSettings({ aiEnabled: v });
      if (!v) await call("writing.models.unload", {}).catch(() => undefined);
      await render();
    }),
    settings.aiEnabled ? body : h("p", { class: "muted", id: "ai-off", text: "AI is off. No model code is loaded and no model is downloaded." }),
    h("p", { class: "muted", text: "Remote inference providers: none installed. Your text is never sent to a server by FeltKit Write." }),
  );
  if (settings.aiEnabled) void renderModels(body);
  return section;
}

async function renderModels(box: HTMLElement): Promise<void> {
  let st: ModelsStatus;
  try {
    st = await call<ModelsStatus>("writing.models.status", {});
  } catch (error) {
    box.replaceChildren(h("p", { class: "bad", text: `Model status unavailable: ${(error as Error).message}` }));
    return;
  }
  const d = st.device;
  const status = st.provider.status;
  const busy = status.state === "downloading" || status.state === "initializing";
  const fmt = (mb?: number) => (mb === undefined ? "?" : mb >= 1000 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`);
  box.replaceChildren(
    h("div", { class: "grid", id: "device" },
      h("span", { text: "WebGPU" }), h("span", { class: d.webgpu ? "ok" : "bad", text: d.webgpu ? `available (${d.adapter?.vendor || "unknown vendor"} ${d.adapter?.architecture ?? ""})` : "not available" }),
      h("span", { text: "Device tier" }), h("span", { text: d.tier }),
      h("span", { text: "shader-f16" }), h("span", { text: d.adapter ? (d.adapter.shaderF16 ? "yes" : "no") : "–" }),
      h("span", { text: "Browser storage" }), h("span", { text: d.storage ? `${fmt(d.storage.usageMB)} used of ${fmt(d.storage.quotaMB)}` : "unknown" }),
      h("span", { text: "Model libraries" }), h("span", { text: st.vendoredLibraries.length ? `bundled with the extension (${st.vendoredLibraries.length})` : "downloaded at load time (development build)" }),
    ),
    ...d.reasons.map((r) => h("p", { class: "muted", text: r })),
    h("div", { id: "provider-status" },
      h("p", {}, h("strong", { text: `Status: ${status.state}` }), status.modelId ? ` · ${status.modelId}` : "", status.lastLoadMs ? ` · loaded in ${(status.lastLoadMs / 1000).toFixed(1)} s` : "", status.lastGenerateMs ? ` · last rewrite ${(status.lastGenerateMs / 1000).toFixed(1)} s` : ""),
      busy ? h("div", { class: "bar" }, h("div", { style: { width: `${Math.round((status.progress ?? 0) * 100)}%` } })) : null,
      busy ? h("p", { class: "muted", text: status.progressText ?? "" }) : null,
      busy ? h("button", { type: "button", id: "cancel-load", text: "Cancel", onclick: async () => { await call("writing.models.cancel", {}); await renderModels(box); } }) : null,
      status.state === "ready" ? h("button", { type: "button", id: "unload", text: "Unload (free memory)", onclick: async () => { await call("writing.models.unload", {}); await renderModels(box); } }) : null,
      status.error ? h("p", { class: "bad", text: status.error }) : null,
    ),
    h("table", { id: "model-table" },
      h("thead", {}, h("tr", {}, ...["Model", "Download", "GPU memory", "On this device", ""].map((t) => h("th", { text: t })))),
      h("tbody", {}, ...st.models.map((m) =>
        h("tr", { "data-model": m.id },
          h("td", {}, h("div", { text: `${m.label}${m.id === st.recommended ? " (recommended)" : ""}` }), h("div", { class: "muted", text: m.notes })),
          h("td", { text: fmt(m.downloadMB) }),
          h("td", { text: fmt(m.vramRequiredMB) }),
          h("td", {}, m.cache.cached ? h("span", { class: "ok", text: `downloaded${m.cache.bytes ? ` (${fmt(m.cache.bytes / 1048576)})` : ""}` }) : h("span", { class: "muted", text: "not downloaded" }), ...(!m.ok ? m.reasons.map((r) => h("div", { class: "warn", text: r })) : [])),
          h("td", {},
            h("button", {
              type: "button", class: m.cache.cached ? "" : "primary", "data-action": "load", disabled: busy || !m.ok ? "" : undefined,
              text: status.modelId === m.id && status.state === "ready" ? "Loaded" : m.cache.cached ? "Load" : `Download ${fmt(m.downloadMB)}`,
              onclick: async () => {
                if (!m.cache.cached && !confirm(`Download ${m.label} (${fmt(m.downloadMB)}) from huggingface.co? It is stored in this browser and can be deleted here.`)) return;
                await saveSettings({ modelId: m.id });
                await call("writing.models.load", { modelId: m.id });
                await renderModels(box);
              },
            }),
            m.cache.cached ? h("button", { type: "button", class: "danger", "data-action": "delete", text: "Delete", onclick: async () => { await call("writing.models.delete", { modelId: m.id }); await renderModels(box); } }) : null,
          ),
        ),
      )),
    ),
    checkbox("load-on-startup", "Load the chosen model from this browser's cache when the browser starts (never downloads)", settings.loadModelOnStartup, (v) => void saveSettings({ loadModelOnStartup: v })),
  );
  clearInterval(poll);
  if (busy) poll = setInterval(() => void renderModels(box), 1000);
}

function profileSection(): HTMLElement {
  const p = profile.preferences;
  const err = h("p", { class: "bad", id: "profile-error" });
  const field = (label: string, input: HTMLElement) => [h("span", { text: label }), input];
  const select = (id: string, value: string, options: string[]) => h("select", { id }, ...options.map((o) => h("option", { value: o, selected: o === value ? "" : undefined, text: o })));
  const tone = select("tone", p.tone, ["neutral", "friendly", "professional", "confident", "casual"]);
  const formality = select("formality", p.formality, ["casual", "neutral", "formal"]);
  const contractions = select("contractions", p.contractions, ["allow", "avoid"]);
  const passive = select("passive", p.passiveVoice, ["flag", "ignore"]);
  const maxWords = h("input", { type: "number", id: "max-words", min: "8", max: "120", value: String(p.maxSentenceWords) });
  const words = h("textarea", { id: "accepted-words", placeholder: "One word per line" });
  words.value = p.acceptedWords.join("\n");
  const VOCAB_LABELS: Record<VocabularyId, string> = { business: "Business (onboard, roadmap, stakeholder…)", technical: "Technical (async, linter, rebase…)", informal: "Informal (btw, lol, tbh…)" };
  const vocab = h("div", { id: "vocabularies" }, ...VOCABULARY_IDS.map((v) =>
    h("label", { class: "row" }, h("input", { type: "checkbox", "data-vocabulary": v, checked: p.vocabularies.includes(v) ? "" : undefined }), VOCAB_LABELS[v])));
  const avoid = h("textarea", { id: "avoid", placeholder: "circle back => follow up" });
  avoid.value = p.phrasesToAvoid.map((a) => (a.suggestion ? `${a.phrase} => ${a.suggestion}` : a.phrase)).join("\n");
  const terms = h("textarea", { id: "terms", placeholder: "sign in <= log in, login" });
  terms.value = p.preferredTerms.map((t) => `${t.use} <= ${t.insteadOf.join(", ")}`).join("\n");
  const notes = h("textarea", { id: "notes", placeholder: "e.g. I write to engineers; keep it direct." });
  notes.value = p.notes;
  const lines = (t: HTMLTextAreaElement) => t.value.split("\n").map((l) => l.trim()).filter(Boolean);

  const save = async () => {
    try {
      await saveProfile(updatePreferences(profile, {
        tone: (tone as HTMLSelectElement).value as never,
        formality: (formality as HTMLSelectElement).value as never,
        contractions: (contractions as HTMLSelectElement).value as never,
        passiveVoice: (passive as HTMLSelectElement).value as never,
        maxSentenceWords: Number(maxWords.value),
        acceptedWords: lines(words),
        vocabularies: [...vocab.querySelectorAll<HTMLInputElement>("input[data-vocabulary]")].filter((c) => c.checked).map((c) => c.dataset.vocabulary as VocabularyId),
        phrasesToAvoid: lines(avoid).map((l) => { const [phrase, suggestion] = l.split("=>").map((x) => x.trim()); return suggestion ? { phrase: phrase!, suggestion } : { phrase: phrase! }; }),
        preferredTerms: lines(terms).flatMap((l) => { const [use, rest] = l.split("<=").map((x) => x.trim()); return use && rest ? [{ use, insteadOf: rest.split(",").map((x) => x.trim()).filter(Boolean) }] : []; }),
        notes: notes.value,
      }));
      err.textContent = "";
      saved.textContent = "Saved.";
      setTimeout(() => (saved.textContent = ""), 1500);
    } catch (e) {
      err.textContent = e instanceof ProfileError ? e.problems.join("; ") : (e as Error).message;
    }
  };
  const saved = h("span", { class: "ok", id: "profile-saved" });
  const fileInput = h("input", { type: "file", accept: "application/json,.json", id: "import-file", style: { display: "none" }, onchange: async () => {
    const f = fileInput.files?.[0];
    if (!f) return;
    try {
      await saveProfile(importProfile(await f.text()));
      await render();
    } catch (e) {
      err.textContent = `Import refused: ${e instanceof ProfileError ? e.problems.join("; ") : (e as Error).message}`;
    }
  } });

  return h("section", { id: "profile" },
    h("h2", { text: "Writing profile" }),
    h("p", { class: "muted", text: "Your preferences, in a file you own. FeltKit Write does not learn from or keep your writing. The profile works the same with or without AI." }),
    h("div", { class: "grid" },
      ...field("Preferred tone", tone), ...field("Formality", formality), ...field("Contractions", contractions), ...field("Passive voice", passive),
      ...field("Longest sentence (words)", maxWords), ...field("My dictionary", words), ...field("Also accept words from", vocab), ...field("Phrases to avoid (phrase => instead)", avoid),
      ...field("Preferred terms (use <= instead of, ...)", terms), ...field("Notes for rewriting (sent only to your local model)", notes),
    ),
    profile.inferred.length
      ? h("div", {}, h("h2", { text: "Suggested by a model (not applied until you accept)" }), ...profile.inferred.map((i) => h("div", { class: "row" },
          h("span", { text: `${i.key}: ${i.value} (${i.status}, from ${i.source.model})` }),
          h("button", { type: "button", text: "Accept", onclick: async () => { await saveProfile(decideInferred(profile, i.key, "accepted")); await render(); } }),
          h("button", { type: "button", text: "Reject", onclick: async () => { await saveProfile(decideInferred(profile, i.key, "rejected")); await render(); } }),
        )))
      : null,
    h("div", { class: "row" },
      h("button", { class: "primary", type: "button", id: "save-profile", text: "Save profile", onclick: save }), saved,
      h("button", { type: "button", id: "export-profile", text: "Export", onclick: () => {
        const blob = new Blob([exportProfile(profile)], { type: "application/json" });
        const a = h("a", { href: URL.createObjectURL(blob), download: "feltkit-write-profile.json" });
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      } }),
      h("button", { type: "button", id: "import-profile", text: "Import…", onclick: () => fileInput.click() }), fileInput,
      h("button", { type: "button", class: "danger", text: "Reset", onclick: async () => { if (confirm("Reset your writing profile?")) { await saveProfile(createProfile()); await render(); } } }),
    ),
    err,
  );
}

function privacySection(): HTMLElement {
  const storage = h("span", { text: "…" });
  void navigator.storage.estimate().then((e) => (storage.textContent = `${Math.round((e.usage ?? 0) / 1048576)} MB used by FeltKit Write in this browser (models included).`));
  const auditBox = h("div", { id: "audit" });
  return h("section", { id: "privacy" },
    h("h2", { text: "Privacy and storage" }),
    h("ul", {},
      h("li", { text: "Text is checked inside your browser. Nothing you write is sent to a server, logged, or used for training." }),
      h("li", { text: "FeltKit Write runs only on sites you allow, and only after you focus a text field." }),
      h("li", { text: "Model files come from huggingface.co, only when you click Download." }),
    ),
    h("p", {}, storage),
    h("div", { class: "row" },
      h("button", { type: "button", id: "clear-ignored", text: `Forget ignored issues (${settings.ignored.length})`, onclick: async () => { await saveSettings({ ignored: [] }); await render(); } }),
    ),
    checkbox("audit-log", "Keep a local activity log (which capability ran, when, how long; never text). Kept in memory only.", settings.auditLog, async (v) => { await saveSettings({ auditLog: v }); await render(); }),
    settings.auditLog ? h("button", { type: "button", text: "Show activity", onclick: async () => {
      const r = await call<{ records: { at: string; capability: string; principal: string; outcome: string; durationMs: number; textLength: number; origin?: string; model?: string }[] }>("writing.audit.list", {});
      auditBox.replaceChildren(h("table", {}, ...r.records.slice(-50).reverse().map((x) => h("tr", {}, ...[x.at.slice(11, 19), x.capability, x.principal, x.outcome, `${x.durationMs} ms`, `${x.textLength} chars`, x.origin ?? "", x.model ?? ""].map((t) => h("td", { text: t }))))));
    } }) : null,
    auditBox,
  );
}

function trySection(): HTMLElement {
  const input = h("textarea", { id: "try-text", placeholder: "Type or paste text to check it here." });
  const out = h("div", { id: "try-results" });
  return h("section", { id: "try" },
    h("h2", { text: "Try it" }),
    input,
    h("div", { class: "row" }, h("button", { type: "button", id: "try-check", text: "Check", onclick: async () => {
      try {
        const r = await call<{ suggestions: Suggestion[]; durationMs: number }>("writing.check", { text: input.value });
        out.replaceChildren(
          h("p", { class: "muted", text: `${r.suggestions.length} suggestion(s) in ${r.durationMs} ms` }),
          ...r.suggestions.map((s) => h("div", { class: "suggestion" }, h("strong", { text: `${s.category}: ` }), `"${s.original}"${s.replacement !== null ? ` → "${s.replacement}"` : ""} — ${s.explanation}`)),
        );
      } catch (e) {
        out.replaceChildren(h("p", { class: "bad", text: (e as Error).message }));
      }
    } })),
    out,
  );
}

async function render(): Promise<void> {
  await load();
  app.replaceChildren(
    h("h1", { text: "FeltKit Write settings" }),
    generalSection(),
    aiSection(),
    profileSection(),
    privacySection(),
    trySection(),
  );
}

void render();
