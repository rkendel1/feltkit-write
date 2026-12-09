/**
 * Everything FeltKit Write draws on a page lives in one closed shadow root attached to <html>, separate from
 * the page's content and styles. All text is set with textContent: nothing from the page or a model is ever
 * parsed as HTML.
 */
import type { IssueCategory } from "../../shared/engine/types.ts";

type Child = Node | string | null | undefined | false;
/** Children without the empty ones: replaceChildren(null) would insert the text "null". */
export const nodes = (...c: Child[]): (Node | string)[] => c.filter((x): x is Node | string => x !== null && x !== undefined && x !== false);
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") el.className = String(v);
    else if (k === "text") el.textContent = String(v);
    else if (k.startsWith("on") && typeof v === "function") (el as HTMLElement).addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
    else el.setAttribute(k, String(v));
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

const CSS = `
:host { all: initial; }
* { box-sizing: border-box; }
.badge, .card, .panel { font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
/* The measuring mirror must lay text out exactly like the page field: its spans inherit everything. */
.layer span { font: inherit; letter-spacing: inherit; word-spacing: inherit; }
.layer { position: fixed; inset: 0; pointer-events: none; overflow: visible; }
.u { position: fixed; height: 2px; border-radius: 1px; pointer-events: none; }
.u.correction { background: var(--c); }
.u.observation { height: 0; border-bottom: 2px dotted var(--c); opacity: .8; }
.badge { position: fixed; pointer-events: auto; min-width: 22px; height: 22px; padding: 0 6px; border-radius: 11px; border: 0;
  background: #1f6feb; color: #fff; font-size: 12px; font-weight: 600; cursor: pointer; box-shadow: 0 1px 3px rgba(0,0,0,.3); }
.badge.clean { background: #2da44e; }
.badge.busy { background: #6e7781; }
.card, .panel { position: fixed; pointer-events: auto; width: 320px; max-height: 70vh; overflow: auto; background: #fff; color: #1f2328;
  border: 1px solid #d0d7de; border-radius: 10px; box-shadow: 0 8px 24px rgba(0,0,0,.18); padding: 12px; font-size: 13px; line-height: 1.4; }
@media (prefers-color-scheme: dark) { .card, .panel { background: #161b22; color: #e6edf3; border-color: #30363d; } .muted { color: #8b949e !important; } .orig { color: #ff7b72 !important; } }
.head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 6px; }
.cat { font-size: 11px; text-transform: uppercase; letter-spacing: .04em; font-weight: 700; color: var(--c); }
.x { border: 0; background: transparent; font-size: 16px; cursor: pointer; color: inherit; padding: 0 4px; }
.orig { text-decoration: line-through; color: #cf222e; margin-right: 6px; word-break: break-word; }
.fix { display: inline-block; margin: 2px 4px 2px 0; padding: 4px 10px; border-radius: 6px; border: 1px solid #1f6feb; background: #1f6feb; color: #fff; cursor: pointer; font-size: 13px; }
.fix.alt { background: transparent; color: #1f6feb; }
.why { margin: 8px 0; }
.muted { color: #57606a; font-size: 12px; }
.actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
.btn { padding: 4px 8px; border-radius: 6px; border: 1px solid #d0d7de; background: transparent; color: inherit; cursor: pointer; font-size: 12px; }
.btn:disabled { opacity: .45; cursor: not-allowed; }
.btn.primary { background: #1f6feb; border-color: #1f6feb; color: #fff; }
.details { margin-top: 8px; padding: 8px; border-radius: 6px; background: rgba(127,127,127,.1); font-size: 12px; }
.list { list-style: none; margin: 6px 0; padding: 0; }
.list li { padding: 4px 6px; border-radius: 6px; cursor: pointer; display: flex; gap: 6px; align-items: baseline; }
.list li:hover { background: rgba(127,127,127,.12); }
.dot { width: 8px; height: 8px; border-radius: 4px; background: var(--c); flex: none; }
.section { border-top: 1px solid rgba(127,127,127,.25); margin-top: 10px; padding-top: 8px; }
.goals { display: flex; flex-wrap: wrap; gap: 6px; }
.proposal { white-space: pre-wrap; word-break: break-word; padding: 8px; border-radius: 6px; background: rgba(46,160,67,.12); margin: 6px 0; }
.warn { color: #9a6700; font-size: 12px; margin: 4px 0; }
.spinner { display: inline-block; width: 12px; height: 12px; border: 2px solid rgba(127,127,127,.4); border-top-color: #1f6feb; border-radius: 50%; animation: s 1s linear infinite; vertical-align: -2px; margin-right: 6px; }
@keyframes s { to { transform: rotate(360deg); } }
`;

export const CATEGORY_COLORS: Record<IssueCategory, string> = {
  spelling: "#cf222e", grammar: "#cf222e", punctuation: "#cf222e",
  clarity: "#1f6feb", redundancy: "#1f6feb", conciseness: "#1f6feb",
  tone: "#8250df", terminology: "#8250df",
};

export interface UnderlineItem {
  key: string;
  rects: DOMRect[];
  category: IssueCategory;
  observation: boolean;
}

export class Overlay {
  readonly host: HTMLDivElement;
  readonly root: ShadowRoot;
  readonly mirrorLayer: HTMLDivElement;
  #layer: HTMLDivElement;
  #badge: HTMLButtonElement;
  #popup: HTMLElement | null = null;
  hitboxes: { key: string; rect: DOMRect }[] = [];

  /** "closed" in release builds; test builds use "open" so browser tests can inspect what is drawn. */
  constructor(mode: ShadowRootMode = "closed") {
    this.host = document.createElement("div");
    this.host.setAttribute("data-feltkit-write", "overlay");
    this.host.style.cssText = "all:initial;position:fixed;top:0;left:0;width:0;height:0;z-index:2147483646;";
    this.root = this.host.attachShadow({ mode });
    this.#layer = h("div", { class: "layer" });
    this.mirrorLayer = h("div", { class: "layer", "aria-hidden": "true" });
    this.#badge = h("button", { class: "badge", type: "button", title: "FeltKit Write", style: { display: "none" } });
    this.#badge.addEventListener("mousedown", (e) => e.preventDefault()); // keep the editor's focus and selection
    this.root.append(h("style", { text: CSS }), this.mirrorLayer, this.#layer, this.#badge);
    document.documentElement.append(this.host);
  }

  /** Draws underlines, clipped to the field's visible area. Reuses elements to avoid churn. */
  drawUnderlines(items: UnderlineItem[], clip: DOMRect): void {
    const want: { left: number; top: number; width: number; color: string; obs: boolean }[] = [];
    this.hitboxes = [];
    for (const it of items) {
      for (const r of it.rects) {
        const top = r.bottom - 1;
        if (r.right < clip.left || r.left > clip.right || top < clip.top || top > clip.bottom + 1) continue;
        const left = Math.max(r.left, clip.left);
        const width = Math.min(r.right, clip.right) - left;
        if (width <= 0) continue;
        want.push({ left, top, width, color: CATEGORY_COLORS[it.category], obs: it.observation });
        this.hitboxes.push({ key: it.key, rect: r });
      }
    }
    const nodes = this.#layer.children;
    while (nodes.length > want.length) nodes[nodes.length - 1]!.remove();
    want.forEach((w, i) => {
      const n = (nodes[i] as HTMLDivElement | undefined) ?? this.#layer.appendChild(h("div"));
      n.className = `u ${w.obs ? "observation" : "correction"}`;
      n.style.cssText = `left:${w.left}px;top:${w.top}px;width:${w.width}px;--c:${w.color}`;
    });
  }

  clearUnderlines(): void {
    this.#layer.replaceChildren();
    this.hitboxes = [];
  }

  hit(x: number, y: number): string | null {
    for (const b of this.hitboxes) if (x >= b.rect.left - 1 && x <= b.rect.right + 1 && y >= b.rect.top - 2 && y <= b.rect.bottom + 4) return b.key;
    return null;
  }

  showBadge(field: DOMRect, label: string, state: "issues" | "clean" | "busy", onClick: () => void): void {
    const b = this.#badge;
    b.textContent = label;
    b.className = `badge${state === "clean" ? " clean" : state === "busy" ? " busy" : ""}`;
    b.style.display = "block";
    b.style.left = `${Math.max(0, field.right - 30)}px`;
    b.style.top = `${Math.max(0, field.bottom - 30)}px`;
    b.onclick = onClick;
    b.setAttribute("aria-label", `FeltKit Write: ${label}`);
  }

  hideBadge(): void {
    this.#badge.style.display = "none";
  }

  /** Shows a card or panel near an anchor; returns the container. Only one is open at a time. */
  popup(kind: "card" | "panel", anchor: DOMRect, content: Child[], onClose: () => void): HTMLElement {
    this.closePopup();
    const close = h("button", { class: "x", type: "button", "aria-label": "Close", text: "×", onclick: () => { this.closePopup(); onClose(); } });
    const box = h("div", { class: kind, role: "dialog", "aria-label": "FeltKit Write" }, ...nodes(...content));
    box.firstElementChild?.classList.contains("head") ? box.firstElementChild.append(close) : box.prepend(h("div", { class: "head" }, h("span"), close));
    box.addEventListener("mousedown", (e) => {
      // Keep the editor focused; still allow selecting text in our own popup.
      if ((e.target as HTMLElement).closest("button")) e.preventDefault();
    });
    this.root.append(box);
    const w = box.offsetWidth;
    const hgt = box.offsetHeight;
    const left = Math.min(Math.max(8, anchor.left), innerWidth - w - 8);
    const below = anchor.bottom + 6;
    const top = below + hgt > innerHeight - 8 ? Math.max(8, anchor.top - hgt - 6) : below;
    box.style.left = `${left}px`;
    box.style.top = `${top}px`;
    this.#popup = box;
    return box;
  }

  get popupOpen(): boolean {
    return this.#popup !== null;
  }

  closePopup(): void {
    this.#popup?.remove();
    this.#popup = null;
  }

  dispose(): void {
    this.host.remove();
  }
}
