import { ISSUE_CATEGORIES, type IssueCategory } from "@feltkit-write/engine";

/** Extension settings, kept in chrome.storage.local (locked to trusted extension contexts). Never contains text. */
export interface Settings {
  version: 1;
  /** The writing assistant as a whole. */
  enabled: boolean;
  /** Local AI. Off until the user turns it on. */
  aiEnabled: boolean;
  /** The model the user chose. Loading is always explicit. */
  modelId: string | null;
  /** Load the chosen model from the browser cache when the browser starts. Never downloads. */
  loadModelOnStartup: boolean;
  categories: Record<IssueCategory, boolean>;
  /** Suggestions below this confidence are hidden. */
  minConfidence: number;
  /** Origins where the assistant stays off even though access was granted. */
  pausedSites: string[];
  /** "Ignore" decisions: rule + text fingerprints, never surrounding text. */
  ignored: string[];
  /** Keep a local, metadata-only log of capability calls (no text). */
  auditLog: boolean;
  /** Remote inference is not implemented; this stays false and is shown as such. */
  allowRemote: false;
}

export const DEFAULT_SETTINGS: Settings = Object.freeze({
  version: 1,
  enabled: true,
  aiEnabled: false,
  modelId: null,
  loadModelOnStartup: false,
  categories: Object.fromEntries(ISSUE_CATEGORIES.map((c) => [c, true])) as Record<IssueCategory, boolean>,
  minConfidence: 0.6,
  pausedSites: [],
  ignored: [],
  auditLog: false,
  allowRemote: false,
}) as Settings;

/** Normalizes whatever is stored (older versions, partial writes) into valid settings. */
export function normalizeSettings(value: unknown): Settings {
  const v = (typeof value === "object" && value ? value : {}) as Partial<Settings>;
  const cats = { ...DEFAULT_SETTINGS.categories };
  for (const c of ISSUE_CATEGORIES) if (typeof v.categories?.[c] === "boolean") cats[c] = v.categories[c];
  const strings = (a: unknown, max: number) => (Array.isArray(a) ? a.filter((x): x is string => typeof x === "string" && x.length <= 300).slice(0, max) : []);
  return {
    version: 1,
    enabled: typeof v.enabled === "boolean" ? v.enabled : DEFAULT_SETTINGS.enabled,
    aiEnabled: typeof v.aiEnabled === "boolean" ? v.aiEnabled : false,
    modelId: typeof v.modelId === "string" ? v.modelId : null,
    loadModelOnStartup: typeof v.loadModelOnStartup === "boolean" ? v.loadModelOnStartup : false,
    categories: cats,
    minConfidence: typeof v.minConfidence === "number" && v.minConfidence >= 0 && v.minConfidence <= 1 ? v.minConfidence : DEFAULT_SETTINGS.minConfidence,
    pausedSites: strings(v.pausedSites, 1000),
    ignored: strings(v.ignored, 5000),
    auditLog: typeof v.auditLog === "boolean" ? v.auditLog : false,
    allowRemote: false,
  };
}

export const STORAGE_KEYS = { settings: "settings", profile: "profile", audit: "audit" } as const;

/** Origins as permission patterns: "https://example.com" → "https://example.com/*". */
export const originPattern = (origin: string) => `${origin.replace(/\/$/, "")}/*`;
export const patternOrigin = (pattern: string) => pattern.replace(/\/\*$/, "");
