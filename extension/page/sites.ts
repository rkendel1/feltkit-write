/**
 * Site-specific compatibility adapters. The generic adapter handles ordinary textareas and contenteditable
 * editors; a site adapter narrows what counts as a writing surface on that site and records what is known.
 * "experimental" means: designed from the site's documented/observed DOM, not verified in a signed-in browser.
 */
export interface SiteAdapter {
  id: string;
  hostnames: RegExp;
  status: "supported" | "experimental" | "unsupported";
  note?: string;
  /** Extra exclusions on this site (search boxes, recipients...). */
  exclude?: (el: Element) => boolean;
  /** The element that holds the text, from the focused element. */
  editorRoot?: (el: HTMLElement) => HTMLElement | null;
}

export const SITE_ADAPTERS: readonly SiteAdapter[] = [
  {
    id: "google-docs",
    hostnames: /^docs\.google\.com$/,
    status: "unsupported",
    note: "Google Docs draws text on a canvas; its text is not in the page's DOM, so no browser extension can read or underline it this way.",
  },
  {
    id: "gmail",
    hostnames: /^mail\.google\.com$/,
    status: "experimental",
    note: "Gmail's message body is a contenteditable element. Not verified signed in.",
    // Only the compose body: never the search box, recipients or subject.
    exclude: (el) => !(el as HTMLElement).isContentEditable || el.closest('[role="search"], [role="combobox"]') !== null,
    editorRoot: (el) => el.closest<HTMLElement>('div[contenteditable="true"][role="textbox"]') ?? el,
  },
  {
    id: "outlook",
    hostnames: /^(outlook\.live\.com|outlook\.office\.com|outlook\.office365\.com)$/,
    status: "experimental",
    note: "Outlook on the web composes in a contenteditable element. Not verified signed in.",
    exclude: (el) => el.closest('[role="search"], [role="combobox"]') !== null,
  },
  {
    id: "slack",
    hostnames: /^app\.slack\.com$/,
    status: "experimental",
    note: "Slack's message box is a Quill-style contenteditable editor (.ql-editor). Not verified signed in.",
    editorRoot: (el) => el.closest<HTMLElement>(".ql-editor") ?? el,
  },
];

export function siteSupport(hostname: string): SiteAdapter {
  return SITE_ADAPTERS.find((a) => a.hostnames.test(hostname)) ?? { id: "generic", hostnames: /.*/, status: "supported" };
}
