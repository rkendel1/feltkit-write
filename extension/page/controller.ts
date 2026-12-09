/**
 * One controller per writing surface the person focuses. It checks incrementally (changed paragraphs only,
 * after a pause in typing), draws underlines, and applies a suggestion only when the person clicks it, after
 * verifying the text it was made for is still there.
 */
import { invoke as call } from "@feltdb/feltkit/extension";
import { mapOffset, paragraphs } from "../../shared/engine/index.ts";
import type { RewriteGoal, RewriteResult, Suggestion, TextRange, ToneReport } from "../../shared/engine/types.ts";
import type { FieldAdapter } from "./adapters.ts";
import { CATEGORY_COLORS, h, type Overlay } from "./ui.ts";

export const CHECK_DELAY_MS = 450;
const MAX_PARAGRAPHS_PER_PASS = 60;
const CACHE_LIMIT = 400;

interface Placed {
  key: string;
  s: Suggestion;
  range: TextRange;
}

type GoalAvailability = Record<RewriteGoal, "ai" | "deterministic" | "unavailable">;

const GOAL_LABELS: [RewriteGoal, string][] = [
  ["fix-grammar", "Fix grammar"],
  ["improve-clarity", "Improve clarity"],
  ["concise", "Make concise"],
  ["professional", "Make professional"],
  ["friendly", "Make friendly"],
  ["confident", "Make confident"],
  ["preserve-voice", "Preserve my voice"],
];

/** Instrumentation for tests and benchmarks; holds timings only, never text. */
export const metrics = { checks: 0, checkMs: [] as number[], renders: 0, applied: 0, stale: 0, failed: 0 };

export class FieldController {
  readonly adapter: FieldAdapter;
  #ui: Overlay;
  #cache = new Map<string, Suggestion[]>();
  #dismissed = new Set<string>();
  #ignored = new Set<string>();
  #timer: ReturnType<typeof setTimeout> | undefined;
  #inflight: AbortController | null = null;
  #rewriteAbort: AbortController | null = null;
  #placed: Placed[] = [];
  #busy = false;
  #disposed = false;
  #goals: GoalAvailability | null = null;
  onDisabled: () => void = () => undefined;

  constructor(adapter: FieldAdapter, ui: Overlay) {
    this.adapter = adapter;
    this.#ui = ui;
  }

  // ---- checking ----------------------------------------------------------------------------------------------

  /** Called on every input event: cheap. The check itself waits for a pause in typing. */
  onInput(): void {
    clearTimeout(this.#timer);
    this.#inflight?.abort();
    if (this.#ui.popupOpen && !this.#rewriteAbort) this.#ui.closePopup();
    this.render();
    this.#timer = setTimeout(() => void this.check(), CHECK_DELAY_MS);
  }

  async check(): Promise<void> {
    if (this.#disposed) return;
    const text = this.adapter.getText();
    const missing = [...new Set(paragraphs(text).map((p) => p.text))].filter((p) => !this.#cache.has(p) && p.trim().length > 1).slice(0, MAX_PARAGRAPHS_PER_PASS);
    if (!missing.length) return this.render();
    const ac = new AbortController();
    this.#inflight = ac;
    this.#busy = true;
    this.render();
    try {
      for (const p of missing) {
        if (ac.signal.aborted) return;
        if (p.length > 20_000) {
          this.#cache.set(p, []);
          continue;
        }
        const t0 = performance.now();
        const r = await call<{ suggestions: Suggestion[] }>("writing.check", { text: p }, { signal: ac.signal });
        metrics.checks++;
        metrics.checkMs.push(Math.round((performance.now() - t0) * 10) / 10);
        this.#cache.set(p, r.suggestions);
        if (this.#cache.size > CACHE_LIMIT) this.#cache.delete(this.#cache.keys().next().value!);
      }
    } catch (error) {
      if (ac.signal.aborted) return;
      // Not signed in to the extension, or not allowed to check: stop on this page instead of retrying on every key.
      const code = (error as { code?: string }).code;
      if (code === "FORBIDDEN" || code === "UNAUTHORIZED") return this.onDisabled();
      console.debug("[FeltKit Write] check failed:", (error as Error).message);
    } finally {
      if (this.#inflight === ac) {
        this.#inflight = null;
        this.#busy = false;
      }
    }
    this.render();
  }

  /** Suggestions placed on the current text: paragraphs are matched by content, so edits elsewhere never misplace them. */
  #place(): Placed[] {
    const text = this.adapter.getText();
    const out: Placed[] = [];
    for (const p of paragraphs(text)) {
      const list = this.#cache.get(p.text);
      if (!list) continue;
      for (const s of list) {
        if (!s.range) continue;
        const key = `${p.text.length}:${p.start}:${s.id}`;
        const dismissKey = `${p.text}\u0000${s.id}`;
        if (this.#dismissed.has(dismissKey) || this.#ignored.has(`${s.provenance.rule}:${s.original.toLowerCase()}`)) continue;
        out.push({ key, s, range: { start: p.start + s.range.start, end: p.start + s.range.end } });
      }
    }
    return out;
  }

  render(): void {
    if (this.#disposed) return;
    if (!this.adapter.element.isConnected) return this.dispose();
    metrics.renders++;
    this.#placed = this.#place();
    const shown = this.#placed.filter((p) => p.s.provenance.rule !== "clarity.long-sentence");
    const rects = this.adapter.rects(shown.map((p) => p.range));
    this.#ui.drawUnderlines(
      shown.map((p, i) => ({ key: p.key, rects: rects[i]!, category: p.s.category, observation: p.s.replacement === null })),
      this.adapter.clipRect(),
    );
    const fixes = this.#placed.filter((p) => p.s.replacement !== null).length;
    this.#ui.showBadge(this.adapter.clipRect(), this.#busy ? "…" : fixes ? String(fixes) : "✓", this.#busy ? "busy" : fixes ? "issues" : "clean", () => void this.openPanel());
  }

  // ---- interaction -------------------------------------------------------------------------------------------

  /** A click in the field: open the card for the underline under the pointer, if any. */
  onClick(x: number, y: number): boolean {
    const key = this.#ui.hit(x, y);
    const p = key ? this.#placed.find((q) => q.key === key) : undefined;
    if (!p) return false;
    this.openCard(p);
    return true;
  }

  openCard(p: Placed): void {
    const s = p.s;
    const anchor = this.adapter.rects([p.range])[0]?.[0] ?? this.adapter.clipRect();
    const color = CATEGORY_COLORS[s.category];
    const details = h("div", { class: "details", style: { display: "none" } },
      h("div", { text: `Source: ${s.provenance.origin === "ai" ? `on-device model ${s.provenance.model ?? ""}` : "rules"} (${s.provenance.rule ?? s.provenance.engine})` }),
      s.confidence !== undefined ? h("div", { text: `Confidence: ${Math.round(s.confidence * 100)}%` }) : null,
      h("div", { text: "Nothing changes until you choose a fix." }),
    );
    const replacements = s.replacement === null ? [] : [s.replacement, ...s.alternatives].slice(0, 4);
    const content = [
      h("div", { class: "head" }, h("span", { class: "cat", text: s.category })),
      h("div", {}, h("span", { class: "orig", text: s.original.trim() || "(space)" }),
        ...replacements.map((r, i) =>
          h("button", { class: i ? "fix alt" : "fix", type: "button", "data-action": "apply", text: r === "" ? "Remove" : r.trim() === "" ? "(space)" : r, onclick: () => void this.apply(p, r) }),
        )),
      h("div", { class: "why", text: s.explanation }),
      h("div", { class: "actions" },
        h("button", { class: "btn", type: "button", "data-action": "dismiss", text: "Dismiss", onclick: () => this.dismiss(p) }),
        h("button", { class: "btn", type: "button", "data-action": "ignore", text: "Ignore", title: "Stop flagging this on this page", onclick: () => this.ignore(p) }),
        s.category === "spelling" ? h("button", { class: "btn", type: "button", "data-action": "add-word", text: "Add to dictionary", onclick: () => this.addWord(p) }) : null,
        h("button", { class: "btn", type: "button", "data-action": "explain", text: "Explain", onclick: () => (details.style.display = details.style.display === "none" ? "block" : "none") }),
      ),
      details,
    ];
    content[0]!.firstElementChild!.setAttribute("style", `--c:${color}`);
    this.#ui.popup("card", anchor, content, () => undefined);
  }

  /** Applies a replacement the person chose. Verifies the span, keeps the caret where it belongs. */
  async apply(p: Placed, replacement: string): Promise<boolean> {
    const text = this.adapter.getText();
    this.#ui.closePopup();
    if (text.slice(p.range.start, p.range.end) !== p.s.original) {
      metrics.stale++;
      this.onInput();
      return false;
    }
    const sel = this.adapter.getSelection();
    const ok = await this.adapter.replace(p.range, replacement);
    if (ok) {
      metrics.applied++;
      const delta = replacement.length - (p.range.end - p.range.start);
      if (sel) this.adapter.setSelection({ start: mapOffset(sel.start, p.range, delta), end: mapOffset(sel.end, p.range, delta) });
    }
    this.onInput(); // re-check the edited text (this also closes open cards, so report a failure after it)
    if (!ok) this.#editFailed();
    return ok;
  }

  /** Tells the person an edit did not land as intended. Nothing more is edited after this. */
  #editFailed(): void {
    metrics.failed++;
    this.#ui.popup("card", this.adapter.clipRect(), [
      h("div", { class: "head" }, h("span", { class: "cat", text: "FeltKit Write" })),
      h("div", { class: "warn", "data-role": "edit-failed", text: "This page's editor did not take the change as expected, so FeltKit Write stopped editing. Check the text; Ctrl+Z (⌘Z) undoes the last change." }),
    ], () => undefined);
  }

  dismiss(p: Placed): void {
    const para = paragraphs(this.adapter.getText()).find((q) => p.range.start >= q.start && p.range.end <= q.end);
    if (para) this.#dismissed.add(`${para.text}\u0000${p.s.id}`);
    this.#ui.closePopup();
    this.render();
  }

  ignore(p: Placed): void {
    const fp = `${p.s.provenance.rule}:${p.s.original.toLowerCase()}`;
    this.#ignored.add(fp);
    this.#ui.closePopup();
    this.render();
  }

  addWord(p: Placed): void {
    // The person's dictionary is in FeltDB (dictionary.add): the next check on any page or device honours it.
    void call("dictionary.add", { word: p.s.original }).catch((e: Error) => console.debug("[FeltKit Write] add to dictionary failed:", e.message));
    this.#ignored.add(`${p.s.provenance.rule}:${p.s.original.toLowerCase()}`);
    this.#cache.clear(); // re-check with the updated dictionary
    this.#ui.closePopup();
    this.onInput();
  }

  // ---- panel: issues, tone, rewrite ----------------------------------------------------------------------------

  async openPanel(): Promise<void> {
    const anchor = this.adapter.clipRect();
    const list = h("ul", { class: "list" });
    for (const p of this.#placed.slice(0, 30)) {
      list.append(
        h("li", { onclick: () => this.openCard(p), title: p.s.explanation },
          h("span", { class: "dot", style: { background: CATEGORY_COLORS[p.s.category] } }),
          h("span", { text: p.s.replacement !== null ? `${p.s.original.trim()} → ${p.s.replacement.trim() || "(remove)"}` : p.s.explanation }),
        ),
      );
    }
    const clear = this.#placed.filter((p) => p.s.replacement !== null && (p.s.confidence ?? 0) >= 0.85 && ["spelling", "grammar", "punctuation"].includes(p.s.category));
    const tone = h("div", { class: "muted", text: "Analyzing tone…" });
    const goals = h("div", { class: "goals" });
    const result = h("div");
    const content = [
      h("div", { class: "head" }, h("strong", { text: "FeltKit Write" })),
      h("div", { class: "muted", text: this.#placed.length ? `${this.#placed.length} suggestion${this.#placed.length === 1 ? "" : "s"}` : "No issues found." }),
      list,
      clear.length ? h("button", { class: "btn primary", type: "button", "data-action": "fix-clear", text: `Fix ${clear.length} clear error${clear.length === 1 ? "" : "s"}`, onclick: () => void this.applyMany(clear) }) : null,
      h("div", { class: "section" }, h("div", { class: "muted", text: "Tone" }), tone),
      h("div", { class: "section" }, h("div", { class: "muted", text: this.adapter.getSelection()?.start !== this.adapter.getSelection()?.end ? "Rewrite the selection" : "Rewrite this paragraph" }), goals, result),
    ];
    this.#ui.popup("panel", anchor, content, () => this.#rewriteAbort?.abort());
    const target = this.#rewriteTarget();
    call<ToneReport>("writing.analyze", { text: target.text.slice(0, 20_000) })
      .then((t) => (tone.textContent = describeTone(t)))
      .catch(() => (tone.textContent = "Tone analysis unavailable."));
    await this.#renderGoals(goals, result);
  }

  async #renderGoals(goals: HTMLElement, result: HTMLElement): Promise<void> {
    // Rule rewrites are capabilities the page can call. Model rewrites are FeltKit actions, which are not
    // capabilities: they run from the app (side panel), where the person sees the model and its output stream.
    this.#goals = Object.fromEntries(GOAL_LABELS.map(([g]) => [g, g === "fix-grammar" || g === "concise" ? "deterministic" : "unavailable"])) as GoalAvailability;
    goals.replaceChildren(
      ...GOAL_LABELS.map(([goal, label]) => {
        const how = this.#goals?.[goal] ?? "unavailable";
        return h("button", {
          class: "btn", type: "button", "data-goal": goal, text: label, disabled: how === "unavailable" ? "" : undefined,
          title: how === "deterministic" ? "Rule-based (no AI)" : "Uses a model: open FeltKit Write's side panel to rewrite with AI",
          onclick: () => void this.rewrite(goal, result),
        });
      }),
    );
  }

  #rewriteTarget(): { range: TextRange; text: string } {
    const text = this.adapter.getText();
    const sel = this.adapter.getSelection();
    if (sel && sel.end > sel.start) return { range: sel, text: text.slice(sel.start, sel.end) };
    const caret = sel?.start ?? 0;
    const para = paragraphs(text).find((p) => caret >= p.start && caret <= p.end) ?? paragraphs(text)[0];
    return para ? { range: { start: para.start, end: para.end }, text: para.text } : { range: { start: 0, end: 0 }, text: "" };
  }

  /** Context menu entry: open the panel for the current selection. */
  rewriteSelection(): void {
    void this.openPanel();
  }

  async rewrite(goal: RewriteGoal, result: HTMLElement): Promise<void> {
    const target = this.#rewriteTarget();
    if (!target.text.trim()) return void result.replaceChildren(h("div", { class: "warn", text: "Nothing to rewrite here." }));
    this.#rewriteAbort?.abort();
    const ac = new AbortController();
    this.#rewriteAbort = ac;
    result.replaceChildren(
      h("div", {}, h("span", { class: "spinner" }), document.createTextNode("Rewriting…")),
      h("button", { class: "btn", type: "button", "data-action": "cancel", text: "Cancel", onclick: () => ac.abort() }),
    );
    try {
      const r = await call<RewriteResult>("writing.rewrite", { text: target.text.slice(0, 4000), goal, scope: target.range.end - target.range.start === target.text.length ? "selection" : "paragraph" }, { signal: ac.signal });
      if (ac.signal.aborted) return;
      const source = r.provenance.origin === "ai" ? `Model: ${r.provenance.model ?? "unknown"}` : "Rule-based rewrite (no AI)";
      result.replaceChildren(
        r.unchanged ? h("div", { class: "muted", text: "No changes suggested." }) : h("div", { class: "proposal", "data-role": "proposal", text: r.rewritten }),
        ...r.meaning.warnings.map((w) => h("div", { class: "warn", text: `⚠ ${w}` })),
        h("div", { class: "muted", text: `${source} · ${r.durationMs} ms` }),
        h("div", { class: "actions" },
          r.unchanged ? null : h("button", { class: "btn primary", type: "button", "data-action": "replace", text: "Replace", onclick: () => void this.#applyRewrite(target, r.rewritten, result) }),
          h("button", { class: "btn", type: "button", "data-action": "discard", text: "Discard", onclick: () => result.replaceChildren() }),
        ),
      );
    } catch (error) {
      if (ac.signal.aborted) return void result.replaceChildren(h("div", { class: "muted", text: "Cancelled." }));
      result.replaceChildren(h("div", { class: "warn", text: (error as Error).message }));
    } finally {
      if (this.#rewriteAbort === ac) this.#rewriteAbort = null;
    }
  }

  async #applyRewrite(target: { range: TextRange; text: string }, rewritten: string, result: HTMLElement): Promise<void> {
    if (this.adapter.getText().slice(target.range.start, target.range.end) !== target.text) {
      result.replaceChildren(h("div", { class: "warn", text: "The text changed since this rewrite was made. Run it again." }));
      return;
    }
    this.#ui.closePopup();
    const ok = await this.adapter.replace(target.range, rewritten);
    if (ok) this.adapter.setSelection({ start: target.range.start + rewritten.length, end: target.range.start + rewritten.length });
    this.onInput();
    if (!ok) this.#editFailed();
  }

  /** "Fix clear errors": applies confident spelling/grammar/punctuation fixes, last first, each verified. Stops at the first edit that does not land. */
  async applyMany(items: Placed[]): Promise<void> {
    this.#ui.closePopup();
    // The person's caret/selection, mapped through every replacement. Back-to-front keeps earlier ranges valid.
    let sel = this.adapter.getSelection();
    let failed = false;
    for (const p of [...items].sort((a, b) => b.range.start - a.range.start)) {
      const text = this.adapter.getText();
      if (text.slice(p.range.start, p.range.end) !== p.s.original) {
        metrics.stale++;
        continue;
      }
      if (!(await this.adapter.replace(p.range, p.s.replacement!))) {
        failed = true;
        break;
      }
      metrics.applied++;
      const delta = p.s.replacement!.length - (p.range.end - p.range.start);
      if (sel) sel = { start: mapOffset(sel.start, p.range, delta), end: mapOffset(sel.end, p.range, delta) };
    }
    if (!failed && sel) this.adapter.setSelection(sel);
    this.onInput();
    if (failed) this.#editFailed();
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    clearTimeout(this.#timer);
    this.#inflight?.abort();
    this.#rewriteAbort?.abort();
    this.#ui.clearUnderlines();
    this.#ui.hideBadge();
    this.#ui.closePopup();
    this.adapter.dispose();
  }

  get disposed(): boolean {
    return this.#disposed;
  }
}

function describeTone(t: ToneReport): string {
  const f = t.formality > 0.25 ? "formal" : t.formality < -0.25 ? "casual" : "neutral";
  const c = t.confidence > 0.25 ? "confident" : t.confidence < -0.25 ? "tentative" : "balanced";
  const labels = t.signals.slice(0, 3).map((s) => `${s.label} (“${s.evidence[0]!.text}”)`);
  return `Sounds ${f} and ${c}.${labels.length ? ` Signals: ${labels.join(", ")}.` : ""} Readability ${t.readability.fleschReadingEase ?? "n/a"}.`;
}
