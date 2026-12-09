/**
 * Field adapters: one text model per writing surface, with positions, selection and replacement. Underlines
 * are never drawn inside the page's editor: adapters only read the DOM and measure.
 */
import type { TextRange } from "@feltkit-write/engine";
import { siteSupport } from "../shared/sites.ts";

export interface FieldAdapter {
  readonly element: HTMLElement;
  readonly kind: "textarea" | "contenteditable";
  getText(): string;
  getSelection(): TextRange | null;
  setSelection(range: TextRange): void;
  /**
   * Replaces a span as if the person typed it (undoable, seen by the editor's own model), waits for the editor
   * to finish its own update, and verifies the field now holds exactly the expected text. False means the edit
   * did not land as intended; callers must stop editing and tell the person.
   */
  replace(range: TextRange, text: string): Promise<boolean>;
  /** Viewport rectangles for each range. */
  rects(ranges: readonly TextRange[]): DOMRect[][];
  /** The visible area of the field, for clipping underlines. */
  clipRect(): DOMRect;
  dispose(): void;
}

const OPT_OUT = '[data-gramm="false"],[data-gramm_editor="false"],[data-enable-grammarly="false"],[data-feltkit-write="off"],[aria-hidden="true"]';
const CODE_EDITORS = ".cm-editor,.CodeMirror,.monaco-editor,.ace_editor,[role='code']";

/** The writing surface for a focused element, or null when it is not one we should touch. */
export function resolveEditable(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof HTMLElement)) return null;
  const site = siteSupport(location.hostname);
  if (site.status === "unsupported") return null;
  let el: HTMLElement | null = null;
  if (target instanceof HTMLTextAreaElement) {
    if (target.readOnly || target.disabled) return null;
    el = target;
  } else if (target.isContentEditable) {
    el = target;
    while (el.parentElement?.isContentEditable) el = el.parentElement;
  }
  if (!el) return null;
  if (el.closest(OPT_OUT) || el.closest(CODE_EDITORS)) return null;
  const role = el.getAttribute("role");
  if (role === "combobox" || role === "searchbox") return null;
  if (site.exclude?.(el)) return null;
  return site.editorRoot?.(el) ?? el;
}

/** Lets the page's editor run its own update cycle (microtasks, a frame) before we look at the result. */
const settle = () => new Promise<void>((r) => requestAnimationFrame(() => setTimeout(r, 0)));

/**
 * Offers an edit to the page's editor as a cancelable `beforeinput` event. Chromium does not fire `beforeinput` for
 * execCommand, and editors that build their model from `beforeinput` (Slate, for one) would otherwise never see
 * our edit and later re-render over it. An editor that takes the event prevents its default and applies the edit
 * through its own model. Returns whether it did.
 */
function offerToEditor(target: HTMLElement, text: string): boolean {
  const event = new InputEvent("beforeinput", {
    inputType: text === "" ? "deleteContentBackward" : "insertText",
    data: text === "" ? null : text,
    bubbles: true,
    cancelable: true,
    composed: true,
  });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

function insertText(text: string): boolean {
  // execCommand("insertText") is deprecated but remains the only way to edit as the user would: it fires
  // beforeinput/input, joins the undo stack, and editors (React, ProseMirror, Lexical, Quill) apply it to their models.
  return text === "" ? document.execCommand("delete") : document.execCommand("insertText", false, text);
}

// ---- textarea ----------------------------------------------------------------------------------------------------

const MIRRORED = [
  "boxSizing", "fontFamily", "fontSize", "fontWeight", "fontStyle", "fontVariant", "fontStretch", "letterSpacing", "lineHeight", "textTransform",
  "wordSpacing", "textIndent", "tabSize", "direction", "textAlign", "fontFeatureSettings", "fontKerning",
] as const;

export class TextareaAdapter implements FieldAdapter {
  readonly kind = "textarea" as const;
  readonly element: HTMLTextAreaElement;
  #mirror: HTMLDivElement;

  constructor(element: HTMLTextAreaElement, mirrorLayer: HTMLElement) {
    this.element = element;
    this.#mirror = document.createElement("div");
    this.#mirror.setAttribute("aria-hidden", "true");
    mirrorLayer.append(this.#mirror);
  }

  getText(): string {
    return this.element.value;
  }

  getSelection(): TextRange | null {
    const { selectionStart, selectionEnd } = this.element;
    return selectionStart === null || selectionEnd === null ? null : { start: selectionStart, end: selectionEnd };
  }

  setSelection(r: TextRange): void {
    this.element.setSelectionRange(r.start, r.end);
  }

  async replace(r: TextRange, text: string): Promise<boolean> {
    const el = this.element;
    const before = el.value;
    const expected = before.slice(0, r.start) + text + before.slice(r.end);
    if (document.activeElement !== el) el.focus({ preventScroll: true });
    el.setSelectionRange(r.start, r.end);
    const handled = insertText(text);
    if (!handled && el.value === before) {
      // Fallback for pages where execCommand is blocked: native edit + an input event for frameworks.
      el.setRangeText(text, r.start, r.end, "end");
      el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertReplacementText", data: text }));
    }
    await settle();
    return el.value === expected;
  }

  clipRect(): DOMRect {
    const b = this.element.getBoundingClientRect();
    const el = this.element;
    return new DOMRect(b.left + el.clientLeft, b.top + el.clientTop, el.clientWidth, el.clientHeight);
  }

  /** Measures with an invisible mirror that copies the textarea's text layout. */
  rects(ranges: readonly TextRange[]): DOMRect[][] {
    const el = this.element;
    const cs = getComputedStyle(el);
    const m = this.#mirror;
    const padL = parseFloat(cs.paddingLeft);
    const padT = parseFloat(cs.paddingTop);
    const padR = parseFloat(cs.paddingRight);
    for (const p of MIRRORED) (m.style as unknown as Record<string, string>)[p] = cs[p];
    Object.assign(m.style, {
      position: "fixed", top: "0px", left: "0px", visibility: "hidden", overflow: "hidden", boxSizing: "content-box",
      padding: "0px", border: "0px", margin: "0px", whiteSpace: "pre-wrap", overflowWrap: "break-word", wordBreak: cs.wordBreak,
      width: `${Math.max(0, el.clientWidth - padL - padR)}px`, height: "auto",
    });
    const text = el.value;
    const out: DOMRect[][] = ranges.map(() => []);
    // Overlapping ranges are measured in separate passes.
    const order = ranges.map((r, i) => ({ r, i })).sort((a, b) => a.r.start - b.r.start);
    let pending = order;
    while (pending.length) {
      const layer: typeof order = [];
      const rest: typeof order = [];
      let end = -1;
      for (const x of pending) (x.r.start >= end ? (layer.push(x), (end = x.r.end)) : rest.push(x));
      m.replaceChildren();
      let pos = 0;
      const spans: { span: HTMLSpanElement; i: number }[] = [];
      for (const { r, i } of layer) {
        m.append(document.createTextNode(text.slice(pos, r.start)));
        const span = document.createElement("span");
        span.textContent = text.slice(r.start, r.end);
        m.append(span);
        spans.push({ span, i });
        pos = r.end;
      }
      m.append(document.createTextNode(text.slice(pos) + "​"));
      const base = m.getBoundingClientRect();
      const box = el.getBoundingClientRect();
      const ox = box.left + el.clientLeft + padL - el.scrollLeft - base.left;
      const oy = box.top + el.clientTop + padT - el.scrollTop - base.top;
      for (const { span, i } of spans) for (const rr of span.getClientRects()) if (rr.width > 0) out[i]!.push(new DOMRect(rr.left + ox, rr.top + oy, rr.width, rr.height));
      pending = rest;
    }
    m.replaceChildren();
    return out;
  }

  dispose(): void {
    this.#mirror.remove();
  }
}

// ---- contenteditable ---------------------------------------------------------------------------------------------

interface Segment {
  node: Text;
  start: number;
  len: number;
  /** model index (relative) → raw offset in node.data; null when identical. */
  map: number[] | null;
  rawLength: number;
}

const BLOCK = /^(ADDRESS|ARTICLE|ASIDE|BLOCKQUOTE|DD|DIV|DL|DT|FIELDSET|FIGCAPTION|FIGURE|FOOTER|FORM|H[1-6]|HEADER|HR|LI|MAIN|NAV|OL|P|PRE|SECTION|TABLE|TBODY|TR|TD|TH|UL)$/;

export class ContentEditableAdapter implements FieldAdapter {
  readonly kind = "contenteditable" as const;
  readonly element: HTMLElement;
  #model: { text: string; segs: Segment[] } | null = null;
  #wsCache = new WeakMap<Element, boolean>();

  constructor(element: HTMLElement) {
    this.element = element;
  }

  /** Builds the text model. Collapsible whitespace is collapsed as it renders; blocks and <br> become "\n". */
  #build(): { text: string; segs: Segment[] } {
    let text = "";
    const segs: Segment[] = [];
    const collapses = (el: Element) => {
      let v = this.#wsCache.get(el);
      if (v === undefined) {
        const ws = getComputedStyle(el).whiteSpace;
        v = ws === "normal" || ws === "nowrap";
        this.#wsCache.set(el, v);
      }
      return v;
    };
    const newline = () => {
      if (text && !text.endsWith("\n")) text += "\n";
    };
    const walk = (node: Node) => {
      for (let child = node.firstChild; child; child = child.nextSibling) {
        if (child.nodeType === Node.TEXT_NODE) {
          const t = child as Text;
          const raw = t.data;
          if (!raw) continue;
          const parent = t.parentElement ?? this.element;
          if (!collapses(parent)) {
            segs.push({ node: t, start: text.length, len: raw.length, map: null, rawLength: raw.length });
            text += raw.replace(/ /g, " ");
            continue;
          }
          let out = "";
          const map: number[] = [];
          for (let i = 0; i < raw.length; i++) {
            const ch = raw[i]!;
            if (ch === " " || ch === "\n" || ch === "\t" || ch === "\r") {
              const prev = out ? out[out.length - 1] : text[text.length - 1];
              if (prev === undefined || prev === " " || prev === "\n") continue;
              out += " ";
            } else out += ch === " " ? " " : ch;
            map.push(i);
          }
          if (!out) continue;
          const identity = out.length === raw.length && map.every((v, i) => v === i);
          segs.push({ node: t, start: text.length, len: out.length, map: identity ? null : map, rawLength: raw.length });
          text += out;
        } else if (child.nodeType === Node.ELEMENT_NODE) {
          const el = child as HTMLElement;
          if (el.tagName === "BR") {
            text += "\n";
            continue;
          }
          if (el.hidden || el.style?.display === "none" || /^(SCRIPT|STYLE|TEMPLATE)$/.test(el.tagName)) continue;
          if (el.getAttribute("contenteditable") === "false") {
            text += "￼"; // an atomic object (mention chip, image): never part of a match
            continue;
          }
          const block = BLOCK.test(el.tagName);
          if (block) newline();
          walk(el);
          if (block) newline();
        }
      }
    };
    walk(this.element);
    return { text: text.replace(/\n$/, ""), segs };
  }

  #modelNow() {
    this.#model = this.#build();
    return this.#model;
  }

  getText(): string {
    return this.#modelNow().text;
  }

  #toPoint(offset: number): { node: Text; offset: number } | null {
    const { segs } = this.#model ?? this.#modelNow();
    if (!segs.length) return null;
    let best: Segment | undefined;
    for (const s of segs) {
      if (offset >= s.start && offset <= s.start + s.len) {
        best = s;
        if (offset < s.start + s.len) break;
      } else if (s.start > offset) {
        best ??= s; // in a virtual gap (newline): the start of the next text
        if (best === s) return { node: s.node, offset: s.map ? s.map[0]! : 0 };
        break;
      }
    }
    best ??= segs[segs.length - 1]!;
    const rel = Math.max(0, Math.min(offset - best.start, best.len));
    const raw = rel === best.len ? (best.map ? best.map[best.len - 1]! + 1 : best.len) : best.map ? best.map[rel]! : rel;
    return { node: best.node, offset: Math.min(raw, best.rawLength) };
  }

  #toOffset(node: Node, offset: number): number | null {
    const { segs, text } = this.#model ?? this.#modelNow();
    if (node.nodeType === Node.TEXT_NODE) {
      const s = segs.find((x) => x.node === node);
      if (!s) return null;
      if (!s.map) return s.start + Math.min(offset, s.len);
      let i = 0;
      while (i < s.map.length && s.map[i]! < offset) i++;
      return s.start + i;
    }
    const child = node.childNodes[offset];
    if (child) {
      const s = segs.find((x) => child === x.node || child.contains(x.node));
      if (s) return s.start;
    }
    const within = segs.filter((x) => node.contains(x.node));
    const last = within[within.length - 1];
    return last ? last.start + last.len : node === this.element ? text.length : null;
  }

  #selection(): Selection | null {
    const root = this.element.getRootNode() as Document | (ShadowRoot & { getSelection?: () => Selection | null });
    return ("getSelection" in root && typeof root.getSelection === "function" ? root.getSelection() : null) ?? document.getSelection();
  }

  getSelection(): TextRange | null {
    const sel = this.#selection();
    if (!sel || sel.rangeCount === 0) return null;
    const r = sel.getRangeAt(0);
    if (!this.element.contains(r.startContainer) || !this.element.contains(r.endContainer)) return null;
    this.#modelNow();
    const start = this.#toOffset(r.startContainer, r.startOffset);
    const end = this.#toOffset(r.endContainer, r.endOffset);
    return start === null || end === null ? null : { start: Math.min(start, end), end: Math.max(start, end) };
  }

  #range(r: TextRange): Range | null {
    const a = this.#toPoint(r.start);
    const b = this.#toPoint(r.end);
    if (!a || !b) return null;
    const range = document.createRange();
    range.setStart(a.node, a.offset);
    range.setEnd(b.node, b.offset);
    return range;
  }

  setSelection(r: TextRange): void {
    this.#modelNow();
    const range = this.#range(r);
    const sel = this.#selection();
    if (!range || !sel) return;
    sel.removeAllRanges();
    sel.addRange(range);
    // Editors such as Lexical learn about selection changes from this (normally asynchronous) event. Without it
    // they would apply our next edit at their stale caret.
    document.dispatchEvent(new Event("selectionchange"));
  }

  async replace(r: TextRange, text: string): Promise<boolean> {
    const before = this.#modelNow().text;
    const expected = before.slice(0, r.start) + text + before.slice(r.end);
    if (document.activeElement !== this.element && !this.element.contains(document.activeElement)) this.element.focus({ preventScroll: true });
    this.setSelection(r);
    await settle();
    // The editor may have re-rendered while settling: only edit if the text is still what we planned against.
    if (this.#modelNow().text !== before) return false;
    this.setSelection(r);
    if (!offerToEditor(this.element, text)) insertText(text);
    await settle();
    const after = this.#modelNow().text;
    // Editors may normalize whitespace around the edit; compare ignoring that.
    const norm = (s: string) => s.replace(/\s+/g, " ").trim();
    return norm(after) === norm(expected);
  }

  rects(ranges: readonly TextRange[]): DOMRect[][] {
    this.#modelNow();
    return ranges.map((r) => {
      const range = this.#range(r);
      return range ? [...range.getClientRects()].filter((x) => x.width > 0 && x.height > 0) : [];
    });
  }

  clipRect(): DOMRect {
    const b = this.element.getBoundingClientRect();
    return new DOMRect(b.left, b.top, this.element.clientWidth || b.width, this.element.clientHeight || b.height);
  }

  dispose(): void {
    this.#model = null;
  }
}
