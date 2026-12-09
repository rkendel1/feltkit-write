/**
 * The content script. It does nothing until the person focuses a writing surface: no page scan, no observers
 * on the whole document. Dynamically created fields work because activation follows focus, wherever the
 * field came from (including open shadow roots).
 */
import type { Message } from "../shared/messages.ts";
import { siteSupport } from "../shared/sites.ts";
import { ContentEditableAdapter, resolveEditable, TextareaAdapter } from "./adapters.ts";
import { FieldController, metrics } from "./controller.ts";
import { Overlay } from "./ui.ts";

declare const __TEST__: boolean;

const g = globalThis as { __feltkitWrite?: boolean };
if (!g.__feltkitWrite && siteSupport(location.hostname).status !== "unsupported") {
  g.__feltkitWrite = true;
  main();
}

function main(): void {
  let overlay: Overlay | null = null;
  const controllers = new WeakMap<HTMLElement, FieldController>();
  let active: FieldController | null = null;
  let disabled = false;
  let frame = 0;
  const resize = new ResizeObserver(() => schedule());

  const ui = () => (overlay ??= new Overlay(__TEST__ ? "open" : "closed"));
  const schedule = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      active?.render();
    });
  };

  function attach(el: HTMLElement): void {
    let c = controllers.get(el);
    if (!c || c.disposed) {
      const adapter = el instanceof HTMLTextAreaElement ? new TextareaAdapter(el, ui().mirrorLayer) : new ContentEditableAdapter(el);
      const controller = new FieldController(adapter, ui());
      controller.onDisabled = () => {
        disabled = true; // the assistant is off or paused for this site
        controller.dispose();
      };
      el.addEventListener("input", () => {
        controller.onInput();
      });
      if (!(el instanceof HTMLTextAreaElement)) {
        // Some editors change their DOM without input events (paste handlers, collaborative updates).
        new MutationObserver(() => controller.onInput()).observe(el, { subtree: true, childList: true, characterData: true });
      }
      controllers.set(el, controller);
      c = controller;
    }
    if (active !== c) {
      if (active) resize.unobserve(active.adapter.element);
      active = c;
      resize.observe(el);
      ui().closePopup();
    }
    void c.check();
  }

  document.addEventListener(
    "focusin",
    (e) => {
      if (disabled) return;
      const el = resolveEditable(e.composedPath()[0] ?? null);
      if (el) attach(el);
    },
    true,
  );

  // Clicks on an underline open its card; the click still reaches the page as usual.
  document.addEventListener(
    "click",
    (e) => {
      if (!active || !overlay) return;
      const path = e.composedPath();
      if (path.includes(overlay.host)) return;
      if (path.includes(active.adapter.element)) active.onClick(e.clientX, e.clientY);
    },
    true,
  );
  document.addEventListener(
    "mousedown",
    (e) => {
      if (overlay?.popupOpen && !e.composedPath().includes(overlay.host)) overlay.closePopup();
    },
    true,
  );
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && overlay?.popupOpen) overlay.closePopup();
  });
  addEventListener("scroll", schedule, { capture: true, passive: true });
  addEventListener("resize", schedule, { passive: true });

  // A field that already has focus when the script arrives (injected after the page loaded).
  const focused = resolveEditable(deepActive());
  if (focused) attach(focused);

  chrome.runtime.onMessage.addListener((message: Message) => {
    if (message?.kind === "content.rewrite-selection") {
      const el = resolveEditable(deepActive());
      if (el) attach(el);
      active?.rewriteSelection();
    }
    return false;
  });

  if (__TEST__) {
    // Test builds only: expose a readiness marker and timings (never text) to the page for browser tests.
    document.documentElement.dataset.feltkitWriteReady = "1";
    document.documentElement.dataset.feltkitWriteReadyAt = String(Math.round(performance.now()));
    addEventListener("feltkit-write:metrics", () => {
      document.documentElement.dataset.feltkitWriteMetrics = JSON.stringify(metrics);
    });
  }
}

function deepActive(): Element | null {
  let el = document.activeElement;
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
  return el;
}
