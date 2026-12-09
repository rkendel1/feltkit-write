/**
 * The web origin a content script speaks for, from what the browser reports about the sender (never from the
 * message). A frame qualifies when it is in a tab and its origin is http(s). That includes about:blank and
 * about:srcdoc frames, which inherit the origin of the page that created them (editors such as TinyMCE render
 * into one). data:, blob: and sandboxed frames have an opaque origin ("null") and are refused.
 */
export function pageOrigin(sender: chrome.runtime.MessageSender): string | null {
  if (!sender.tab) return null;
  const url = sender.url ?? "";
  if (!/^https?:/.test(url) && !/^about:(blank|srcdoc)$/.test(url)) return null;
  const origin = sender.origin ?? (/^https?:/.test(url) ? new URL(url).origin : null);
  return origin && /^https?:\/\/[^/]+$/.test(origin) ? origin : null;
}
