import { useCallback, useEffect, useRef, useState } from "react";
import { ALL_SITES, pageAccess } from "@feltdb/feltkit/extension";

/** Where the app runs inside the extension (side panel): the browser's permissions API is there. */
const inExtension = () => Boolean((globalThis as { chrome?: { permissions?: unknown } }).chrome?.permissions);

interface ChromeEvents {
  tabs?: { onActivated?: { addListener(l: () => void): void; removeListener(l: () => void): void }; onUpdated?: { addListener(l: () => void): void; removeListener(l: () => void): void } };
  permissions?: { onAdded?: { addListener(l: () => void): void; removeListener(l: () => void): void }; onRemoved?: { addListener(l: () => void): void; removeListener(l: () => void): void } };
}

/**
 * Which sites FeltKit Write checks as you type. A site is allowed when the browser granted it (FeltKit's page surface):
 * nothing runs in any page before that, and removing it here or in chrome://extensions stops it.
 */
export function PageAccess({ onError }: { onError: (e: unknown) => void }) {
  const [site, setSite] = useState<{ origin: string; allowed: boolean } | null>(null);
  const [sites, setSites] = useState<string[]>([]);
  const report = useRef(onError);
  report.current = onError;
  const refresh = useCallback(() => {
    void Promise.all([pageAccess.activeSite(), pageAccess.list()])
      .then(([s, l]) => (setSite(s), setSites(l)))
      .catch((e: unknown) => report.current(e));
  }, []);

  useEffect(() => {
    if (!inExtension()) return;
    refresh();
    const chrome = (globalThis as unknown as { chrome: ChromeEvents }).chrome;
    const events = [chrome.tabs?.onActivated, chrome.tabs?.onUpdated, chrome.permissions?.onAdded, chrome.permissions?.onRemoved];
    events.forEach((e) => e?.addListener(refresh));
    addEventListener("focus", refresh);
    return () => {
      events.forEach((e) => e?.removeListener(refresh));
      removeEventListener("focus", refresh);
    };
  }, [refresh]);

  if (!inExtension()) return null;
  const everywhere = ALL_SITES.every((p) => sites.includes(p));
  // The browser shows its own prompt; these must run from the click.
  const allow = (origins: string[]) => void pageAccess.allow(origins).then(refresh).catch(onError);
  const remove = (origins: string[]) => void pageAccess.remove(origins).then(refresh).catch(onError);

  return (
    <section className="card page-access" aria-label="Sites">
      {site ? (
        site.allowed ? (
          <p className="small">
            ✓ Checking as you type on <strong>{new URL(site.origin).host}</strong>.{" "}
            {!everywhere && <button className="ghost" onClick={() => remove([site.origin])}>Stop</button>}
          </p>
        ) : (
          <button onClick={() => allow([site.origin])}>Check my writing on {new URL(site.origin).host}</button>
        )
      ) : (
        <p className="small muted">Open a page you write on, then click the FeltKit Write button to check it here.</p>
      )}
      <details>
        <summary className="small muted">
          {everywhere ? "All sites" : `${sites.length} site${sites.length === 1 ? "" : "s"}`} · your text goes only to your FeltKit Write server
        </summary>
        <ul className="words">
          {sites.map((p) => (
            <li key={p}>
              {p.replace(/\/\*$/, "")} <button className="ghost" aria-label={`Stop on ${p}`} onClick={() => remove([p])}>×</button>
            </li>
          ))}
        </ul>
        {!everywhere && <button className="secondary" onClick={() => allow([...ALL_SITES])}>Check on every site</button>}
      </details>
    </section>
  );
}
