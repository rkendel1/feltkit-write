/**
 * The service worker: the extension's control plane. It owns settings and the profile (storage locked to trusted
 * contexts), the host document's lifecycle, which sites the content script runs on, and the context menu.
 * It never sees writing: text goes from the content script to the host.
 */
import { pageOrigin } from "./shared/sender.ts";
import { acceptWord, createProfile, validateProfile, type WritingProfile } from "@feltkit-write/profile";
import { isMessage, type Message, type SiteState } from "./shared/messages.ts";
import { normalizeSettings, originPattern, STORAGE_KEYS, type Settings } from "./shared/settings.ts";
import { siteSupport } from "./shared/sites.ts";

const CONTENT_SCRIPT_ID = "feltkit-write";

// Content scripts run inside web pages: they must not read settings or the profile directly.
void chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" }).catch(() => undefined);

async function getSettings(): Promise<Settings> {
  return normalizeSettings((await chrome.storage.local.get(STORAGE_KEYS.settings))[STORAGE_KEYS.settings]);
}
async function getProfile(): Promise<WritingProfile> {
  const raw = (await chrome.storage.local.get(STORAGE_KEYS.profile))[STORAGE_KEYS.profile];
  try {
    return raw ? validateProfile(raw) : createProfile();
  } catch {
    return createProfile();
  }
}
async function saveSettings(change: (s: Settings) => Settings): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEYS.settings]: change(await getSettings()) });
}

// ---- the host document ---------------------------------------------------------------------------------------------

let creating: Promise<void> | null = null;
async function ensureHost(): Promise<void> {
  const url = chrome.runtime.getURL("host.html");
  const contexts = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT" as chrome.runtime.ContextType], documentUrls: [url] });
  if (contexts.length) return;
  creating ??= chrome.offscreen
    .createDocument({ url, reasons: ["WORKERS" as chrome.offscreen.Reason], justification: "Runs the local writing engine and, if the user enables it, an on-device model in a worker." })
    .catch((e: Error) => {
      if (!/single offscreen/i.test(e.message)) throw e;
    })
    .finally(() => (creating = null));
  await creating;
}

async function pushConfig(): Promise<void> {
  const message: Message = { kind: "host.config", settings: await getSettings(), profile: await getProfile() };
  await chrome.runtime.sendMessage(message).catch(() => undefined); // no host yet: it asks on start
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && (changes[STORAGE_KEYS.settings] || changes[STORAGE_KEYS.profile])) void pushConfig();
});

// ---- where the content script runs: exactly the origins the user granted ------------------------------------------

async function syncContentScripts(): Promise<string[]> {
  const origins = ((await chrome.permissions.getAll()).origins ?? []).filter((o) => /^(https?|\*):\/\/|^<all_urls>$/.test(o));
  const existing = await chrome.scripting.getRegisteredContentScripts({ ids: [CONTENT_SCRIPT_ID] });
  if (!origins.length) {
    if (existing.length) await chrome.scripting.unregisterContentScripts({ ids: [CONTENT_SCRIPT_ID] });
    return [];
  }
  // All frames of granted origins, plus about:blank/srcdoc frames those origins create (editors such as TinyMCE
  // render into one). Frames from other origins still get nothing: each frame is matched against the grants.
  const script = { id: CONTENT_SCRIPT_ID, matches: origins, js: ["content.js"], runAt: "document_idle" as const, allFrames: true, matchOriginAsFallback: true, persistAcrossSessions: true };
  if (existing.length) await chrome.scripting.updateContentScripts([script]);
  else await chrome.scripting.registerContentScripts([script]);
  return origins;
}

chrome.permissions.onAdded.addListener(() => void syncContentScripts());
chrome.permissions.onRemoved.addListener(() => void syncContentScripts());

async function siteState(origin: string): Promise<SiteState> {
  const support = siteSupport(new URL(origin).hostname);
  const granted = /^https?:/.test(origin) && (await chrome.permissions.contains({ origins: [originPattern(origin)] }));
  const settings = await getSettings();
  return { origin, granted, paused: settings.pausedSites.includes(origin), supported: support.status !== "unsupported", ...(support.note ? { note: support.note } : {}) };
}

// ---- context menu ----------------------------------------------------------------------------------------------------

function setupMenus(): void {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: "feltkit-write.rewrite", title: "Rewrite with FeltKit Write", contexts: ["selection", "editable"] });
  });
}
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === "feltkit-write.rewrite" && tab?.id !== undefined) {
    void chrome.tabs.sendMessage(tab.id, { kind: "content.rewrite-selection" } satisfies Message, { frameId: info.frameId ?? 0 }).catch(() => undefined);
  }
});

chrome.runtime.onInstalled.addListener(() => {
  setupMenus();
  void syncContentScripts();
});
chrome.runtime.onStartup.addListener(() => void syncContentScripts());

// ---- messages ----------------------------------------------------------------------------------------------------

// Extension pages may run in a tab (Settings always does), so `sender.tab` says nothing about who sent a message.
// Our own pages are recognized by origin and URL, which a web page or content script cannot claim.
const isExtensionPage = (sender: chrome.runtime.MessageSender, page: string) =>
  sender.origin === new URL(chrome.runtime.getURL("")).origin && (sender.url ?? "").startsWith(chrome.runtime.getURL(page));
const isOurPageScript = (sender: chrome.runtime.MessageSender) => pageOrigin(sender) !== null;

chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  if (!isMessage(message) || sender.id !== chrome.runtime.id) return false;
  const reply = (p: Promise<unknown>) => {
    p.then(sendResponse, (e: Error) => sendResponse({ error: e.message }));
    return true;
  };
  switch (message.kind) {
    case "host.hello":
      if (!isExtensionPage(sender, "host.html")) return false;
      return reply(Promise.all([getSettings(), getProfile()]).then(([settings, profile]) => ({ settings, profile })));
    case "host.ensure":
      return reply(ensureHost().then(() => true));
    case "user.ignore":
      if (!isOurPageScript(sender) && !isExtensionPage(sender, "options.html")) return false;
      return reply(saveSettings((s) => ({ ...s, ignored: s.ignored.includes(message.fingerprint) ? s.ignored : [...s.ignored, message.fingerprint.slice(0, 300)] })).then(() => true));
    case "user.accept-word":
      if (!isOurPageScript(sender) && !isExtensionPage(sender, "options.html")) return false;
      return reply(getProfile().then((p) => chrome.storage.local.set({ [STORAGE_KEYS.profile]: acceptWord(p, message.word.slice(0, 64)) })).then(() => true));
    case "site.state":
      if (!isExtensionPage(sender, "popup.html") && !isExtensionPage(sender, "options.html")) return false;
      return reply(siteState(message.origin));
    case "site.enable":
      if (!isExtensionPage(sender, "popup.html")) return false;
      // The popup already obtained the permission (it needs the user's click); register and inject now.
      return reply(
        syncContentScripts().then(async () => {
          if (await chrome.permissions.contains({ origins: [originPattern(message.origin)] })) {
            await chrome.scripting.executeScript({ target: { tabId: message.tabId }, files: ["content.js"] }).catch(() => undefined);
          }
          return siteState(message.origin);
        }),
      );
    case "site.pause":
      if (!isExtensionPage(sender, "popup.html") && !isExtensionPage(sender, "options.html")) return false;
      return reply(
        saveSettings((s) => ({ ...s, pausedSites: message.paused ? [...new Set([...s.pausedSites, message.origin])] : s.pausedSites.filter((o) => o !== message.origin) })).then(() => siteState(message.origin)),
      );
    default:
      return false; // "appport" and "appport.cancel" are for the host.
  }
});

