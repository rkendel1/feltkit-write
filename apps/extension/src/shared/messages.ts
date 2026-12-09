import type { AppRequest, AppResponse } from "@appport/protocol";
import type { WritingProfile } from "@feltkit-write/profile";
import type { Settings } from "./settings.ts";

/**
 * Every message the extension's contexts exchange. Each is a plain, structured-clonable object; no context
 * executes anything it receives. Web pages cannot send any of these (no externally_connectable).
 */
export type Message =
  /** Content/options/popup → host: an AppPort request envelope. */
  | { kind: "appport"; envelope: AppRequest }
  /** Content/options → host: cancel an in-flight request it sent. */
  | { kind: "appport.cancel"; requestId: string }
  /** Anyone → service worker: make sure the host document exists. */
  | { kind: "host.ensure" }
  /** Host → service worker: the host started and wants its configuration. */
  | { kind: "host.hello" }
  /** Service worker → host: current configuration. */
  | { kind: "host.config"; settings: Settings; profile: WritingProfile }
  /** Content → service worker: user decisions that change settings or the profile. */
  | { kind: "user.ignore"; fingerprint: string }
  | { kind: "user.accept-word"; word: string }
  /** Popup → service worker: site controls for the active tab. */
  | { kind: "site.state"; origin: string }
  | { kind: "site.enable"; origin: string; tabId: number }
  | { kind: "site.pause"; origin: string; paused: boolean }
  /** Service worker → content: the context menu asked to rewrite the selection. */
  | { kind: "content.rewrite-selection" };

export type AppPortReply = { ok: true; response: AppResponse } | { ok: false; error: string };

export interface SiteState {
  origin: string;
  granted: boolean;
  paused: boolean;
  supported: boolean;
  note?: string;
}

/** Throws on anything that is not one of our message shapes. */
export function isMessage(value: unknown): value is Message {
  if (typeof value !== "object" || value === null) return false;
  const kind = (value as { kind?: unknown }).kind;
  return typeof kind === "string" && /^(appport|appport\.cancel|host\.(ensure|hello|config)|user\.(ignore|accept-word)|site\.(state|enable|pause)|content\.rewrite-selection)$/.test(kind);
}
