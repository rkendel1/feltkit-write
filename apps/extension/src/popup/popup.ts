/** The toolbar popup: this site on/off, the assistant on/off, AI state, and a link to settings. */
import type { Message, SiteState } from "../shared/messages.ts";
import { normalizeSettings, originPattern, STORAGE_KEYS, type Settings } from "../shared/settings.ts";
import { h, nodes } from "../content/ui.ts";

const root = document.getElementById("app")!;
const send = <T>(m: Message) => chrome.runtime.sendMessage(m) as Promise<T>;

async function render(): Promise<void> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const settings: Settings = normalizeSettings((await chrome.storage.local.get(STORAGE_KEYS.settings))[STORAGE_KEYS.settings]);
  const url = tab?.url && /^https?:/.test(tab.url) ? new URL(tab.url) : null;
  const site: SiteState | null = url ? await send<SiteState>({ kind: "site.state", origin: url.origin }) : null;

  const setSettings = async (patch: Partial<Settings>) => {
    await chrome.storage.local.set({ [STORAGE_KEYS.settings]: { ...settings, ...patch } });
    await render();
  };

  const siteSection = !url || !site
    ? h("p", { class: "muted", text: "FeltKit Write works on web pages (http and https)." })
    : !site.supported
      ? h("p", { class: "muted", text: site.note ?? "This site is not supported." })
      : !site.granted
        ? h("div", {},
            h("p", { text: `FeltKit Write has no access to ${url.hostname}.` }),
            h("button", {
              class: "primary", type: "button", id: "enable-site", text: `Enable on ${url.hostname}`,
              onclick: async () => {
                // Asked from the popup because the browser requires the person's click.
                const ok = await chrome.permissions.request({ origins: [originPattern(url.origin)] });
                if (ok && tab?.id !== undefined) await send({ kind: "site.enable", origin: url.origin, tabId: tab.id });
                await render();
              },
            }),
            h("p", { class: "muted", text: "Only this site is granted. Text is checked on this device." }),
          )
        : h("label", { class: "row" },
            h("input", { type: "checkbox", id: "site-on", checked: !site.paused ? "" : undefined, onchange: async (e: Event) => {
              await send({ kind: "site.pause", origin: url.origin, paused: !(e.target as HTMLInputElement).checked });
              await render();
            } }),
            h("span", { text: `Check writing on ${url.hostname}` }),
          );

  root.replaceChildren(...nodes(
    h("h1", { text: "FeltKit Write" }),
    h("label", { class: "row" },
      h("input", { type: "checkbox", id: "enabled", checked: settings.enabled ? "" : undefined, onchange: (e: Event) => setSettings({ enabled: (e.target as HTMLInputElement).checked }) }),
      h("span", { text: "Writing assistant" }),
    ),
    siteSection,
    site?.note && site.supported ? h("p", { class: "muted", text: site.note }) : null,
    h("p", { class: "muted", text: settings.aiEnabled ? `Local AI: on${settings.modelId ? ` (${settings.modelId})` : " (no model chosen)"}` : "Local AI: off. Rule-based checks only." }),
    h("button", { type: "button", text: "Settings", onclick: () => chrome.runtime.openOptionsPage() }),
  ));
}

void render();
