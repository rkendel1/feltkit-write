/**
 * Real-editor compatibility probe. Each editor is an exact npm version (package.json), bundled locally
 * (fixtures/editors), so results are repeatable offline. For each editor the probe runs ten checks and reads the
 * editor's own document model, not only the DOM: an edit the DOM shows but the editor reverts or never takes in is
 * a failure.
 *
 *   1 detection      underlines appear for typed misspellings
 *   2 highlighting   the underline lies on the misspelled word as the browser draws it
 *   3 single fix     accepting one card changes exactly that word, in the model
 *   4 multiple fixes "Fix clear errors" applies every clear fix, in the model
 *   5 cursor         after "Fix clear errors", typing lands where the caret was
 *   6 selection      a selection the person made survives a fix elsewhere
 *   7 undo           the editor's own undo reverts an accepted fix
 *   8 typing after   text typed after a fix stays, and the fix is not reverted afterwards
 *   9 model          the editor's model and the DOM agree after every step
 *  10 no corruption  the final document is exactly what was typed plus the accepted fixes
 *
 * CLI: node tests/browser/editors.ts [--out dir]   writes editors-matrix.json and .md
 */
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Frame, Page } from "playwright";
import { buildEditors, buildExtension, editsDone, launch, OVERLAY, serveFixtures, type FixtureServer, type Launched } from "./harness.ts";

export interface EditorTarget {
  id: string;
  name: string;
  page: string;
  /** The editable element, in the frame named by `frame` (or the page). */
  selector: string;
  /** CSS selector of the iframe that holds the editable element, when it is in a frame. */
  frame?: string;
}

export const TARGETS: EditorTarget[] = [
  { id: "quill", name: "Quill 2.0.3", page: "editors/quill.html", selector: ".ql-editor" },
  { id: "ckeditor5", name: "CKEditor 5 49.2.1 (classic)", page: "editors/ckeditor5.html", selector: ".ck-editor__editable" },
  { id: "prosemirror", name: "ProseMirror (view 1.44.3, example setup)", page: "editors/prosemirror.html", selector: ".ProseMirror" },
  { id: "tinymce-inline", name: "TinyMCE 8.11.1 (inline mode)", page: "editors/tinymce.html?mode=inline", selector: "#editor" },
  { id: "tinymce-iframe", name: "TinyMCE 8.11.1 (classic iframe mode)", page: "editors/tinymce.html", selector: "body#tinymce", frame: "iframe.tox-edit-area__iframe" },
  { id: "iframe-textarea", name: "Textarea in a same-origin iframe", page: "editors/frames.html", selector: "#t", frame: "iframe#same" },
  { id: "srcdoc-textarea", name: "Textarea in a srcdoc iframe", page: "editors/frames.html", selector: "#t", frame: "iframe#srcdoc" },
];

export const ITEMS = ["detection", "highlighting", "single fix", "multiple fixes", "cursor", "selection", "undo", "typing after", "model", "no corruption"] as const;
export type Item = (typeof ITEMS)[number];
export interface ItemResult {
  ok: boolean | null; // null: not reached (an earlier step failed)
  detail: string;
}
export interface ProbeResult {
  id: string;
  name: string;
  items: Record<Item, ItemResult>;
  status: "Supported" | "Partially supported" | "Unsupported";
  log: string[];
}

const norm = (s: string) => s.replace(/ /g, " ").replace(/[​﻿]/g, "").replace(/\n{2,}/g, "\n").replace(/[ \t]+\n/g, "\n").trim();

async function frameOf(page: Page, t: EditorTarget): Promise<{ frame: Frame; dx: number; dy: number }> {
  if (!t.frame) return { frame: page.mainFrame(), dx: 0, dy: 0 };
  const handle = await page.waitForSelector(t.frame, { timeout: 15_000 });
  const frame = (await handle.contentFrame())!;
  const box = (await handle.boundingBox())!;
  const border = await handle.evaluate((el) => {
    const cs = getComputedStyle(el);
    return { x: parseFloat(cs.borderLeftWidth) + parseFloat(cs.paddingLeft), y: parseFloat(cs.borderTopWidth) + parseFloat(cs.paddingTop) };
  });
  return { frame, dx: box.x + border.x, dy: box.y + border.y };
}

/** Text as the DOM shows it and as the editor's model holds it (textareas: the value is the model). */
async function texts(frame: Frame, page: Page, sel: string): Promise<{ dom: string; model: string }> {
  const dom = await frame.evaluate((s) => {
    const el = document.querySelector(s) as HTMLElement & { value?: string };
    return el instanceof HTMLTextAreaElement ? el.value : el.innerText;
  }, sel);
  const model = await page.evaluate(() => ((window as any).editorModelText ? (window as any).editorModelText() : null));
  return { dom: norm(dom), model: model === null ? norm(dom) : norm(model) };
}

async function wordRect(frame: Frame, sel: string, word: string, nth = 0) {
  return frame.evaluate(
    ([s, w, n]) => {
      const el = document.querySelector(s) as HTMLElement;
      if (el instanceof HTMLTextAreaElement) {
        const cs = getComputedStyle(el);
        const d = document.createElement("div");
        for (const p of ["fontFamily", "fontSize", "lineHeight", "letterSpacing", "paddingLeft", "paddingTop", "paddingRight", "borderLeftWidth", "borderTopWidth", "boxSizing", "wordSpacing"] as const) d.style[p] = cs[p];
        const b = el.getBoundingClientRect();
        Object.assign(d.style, { position: "fixed", left: `${b.left}px`, top: `${b.top - el.scrollTop}px`, width: `${b.width}px`, whiteSpace: "pre-wrap", borderStyle: "solid", borderColor: "transparent", visibility: "hidden" });
        let i = -1;
        for (let k = 0; k <= (n as number); k++) i = el.value.indexOf(w as string, i + 1);
        if (i < 0) return null;
        const span = document.createElement("span");
        span.textContent = w as string;
        d.append(el.value.slice(0, i), span, el.value.slice(i + (w as string).length));
        document.body.append(d);
        const r = span.getBoundingClientRect();
        d.remove();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
      }
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let seen = 0;
      for (let t = walker.nextNode() as Text | null; t; t = walker.nextNode() as Text | null) {
        for (let i = t.data.indexOf(w as string); i >= 0; i = t.data.indexOf(w as string, i + 1)) {
          if (seen++ < (n as number)) continue;
          const range = document.createRange();
          range.setStart(t, i);
          range.setEnd(t, i + (w as string).length);
          const r = range.getBoundingClientRect();
          return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
        }
      }
      return null;
    },
    [sel, word, nth] as const,
  );
}

async function underlinesIn(frame: Frame) {
  return frame.evaluate((o) => {
    const root = document.querySelector(o)?.shadowRoot;
    if (!root) return [];
    return [...root.querySelectorAll<HTMLElement>(".u")].map((u) => {
      const r = u.getBoundingClientRect();
      return { left: r.left, width: r.width, top: r.top };
    });
  }, OVERLAY);
}

async function until<T>(fn: () => Promise<T>, ok: (v: T) => boolean, timeout = 8000): Promise<T> {
  const end = Date.now() + timeout;
  for (;;) {
    const v = await fn();
    if (ok(v) || Date.now() > end) return v;
    await new Promise((r) => setTimeout(r, 60));
  }
}

const TYPED = "We recieve teh files tomorow.";
const FIRST = "Status update for the team.";

export async function probe(l: Launched, server: FixtureServer, t: EditorTarget): Promise<ProbeResult> {
  const items = Object.fromEntries(ITEMS.map((i) => [i, { ok: null, detail: "not reached" }])) as Record<Item, ItemResult>;
  const log: string[] = [];
  const set = (i: Item, ok: boolean, detail: string) => {
    // "model" accumulates: one disagreement fails it.
    if (i === "model" && items.model.ok === false) return;
    items[i] = { ok, detail };
  };
  const page = await l.context.newPage();
  try {
    await page.goto(`${server.origin}/${t.page}`);
    await page.waitForFunction(() => document.body?.dataset.editorReady === "1", undefined, { timeout: 20_000 });
    const { frame, dx, dy } = await frameOf(page, t);
    const ready = await frame.evaluate(() => document.documentElement.dataset.feltkitWriteReady ?? null).catch(() => null);
    log.push(`content script in editor document: ${ready ? "yes" : "no"}`);
    const el = frame.locator(t.selector).first();
    await el.waitFor({ timeout: 10_000 });
    const isTextarea = await el.evaluate((e) => e instanceof HTMLTextAreaElement);
    const checkModel = async (step: string, expected?: string) => {
      const x = await texts(frame, page, t.selector);
      const agree = x.dom === x.model;
      set("model", agree, agree ? "model and DOM agreed at every step" : `${step}: DOM ${JSON.stringify(x.dom)} vs model ${JSON.stringify(x.model)}`);
      return { ...x, matches: expected === undefined || x.model === norm(expected) };
    };

    // Type a sentence with three misspellings at the end of the document.
    await el.click();
    await page.keyboard.press("Control+End");
    if (!isTextarea) await page.keyboard.press("Enter");
    await page.keyboard.type(TYPED, { delay: 15 });
    const base = isTextarea ? TYPED : `${FIRST}\n${TYPED}`;
    await checkModel("after typing", base);

    // 1 detection
    const u = await until(() => underlinesIn(frame), (u) => u.length >= 3);
    set("detection", u.length >= 3, `${u.length} underlines (expected ≥3)`);
    if (u.length < 3) throw new Error("no detection");

    // 2 highlighting
    const r = (await wordRect(frame, t.selector, "recieve"))!;
    const aligned = u.find((x) => Math.abs(x.left - r.left) <= 2 && Math.abs(x.left + x.width - r.right) <= 2 && Math.abs(x.top - r.bottom) <= 4);
    set("highlighting", !!aligned, aligned ? "underline within 2px of the word" : `word at ${JSON.stringify(r)}, underlines ${JSON.stringify(u)}`);

    // 3 single fix (click the word as a person would, accept the card)
    await page.mouse.click(dx + (r.left + r.right) / 2, dy + r.bottom - 4);
    const card = frame.locator(`${OVERLAY} .card`);
    await card.waitFor({ timeout: 5000 });
    await card.locator('[data-action="apply"]', { hasText: "receive" }).first().click();
    await editsDone(page);
    const afterOne = base.replace("recieve", "receive");
    const s1 = await checkModel("after single fix", afterOne);
    set("single fix", s1.matches, s1.matches ? "model has exactly the accepted change" : `model ${JSON.stringify(s1.model)}`);

    // 7 undo (the editor's own undo, from the keyboard)
    await el.focus();
    await page.keyboard.press("Control+z");
    await page.waitForTimeout(300);
    const s7 = await checkModel("after undo");
    set("undo", s7.model === norm(base), s7.model === norm(base) ? "editor undo reverted the fix" : `one undo gave ${JSON.stringify(s7.model)} instead of the text before the fix`);
    if (s7.model !== norm(base) && s7.model !== norm(afterOne)) {
      // Undo went further than the fix (or elsewhere). Does redo restore the document? Record it and carry on.
      await page.keyboard.press("Control+y");
      await page.waitForTimeout(300);
      const redo = await checkModel("after redo");
      if (redo.model !== norm(afterOne)) {
        await page.keyboard.press("Control+Shift+z");
        await page.waitForTimeout(300);
      }
      const back = await checkModel("after redo");
      items.undo.detail += back.model === norm(afterOne) ? "; redo restored the document" : `; redo gave ${JSON.stringify(back.model)}`;
    }
    // Put the document back into the "one fix applied" state the remaining steps expect, by the same path.
    if ((await texts(frame, page, t.selector)).model === norm(base)) {
      const r2 = await until(() => wordRect(frame, t.selector, "recieve"), (v) => v !== null);
      await until(() => underlinesIn(frame), (v) => v.length >= 3);
      await page.mouse.click(dx + (r2!.left + r2!.right) / 2, dy + r2!.bottom - 4);
      await card.waitFor({ timeout: 5000 });
      await card.locator('[data-action="apply"]', { hasText: "receive" }).first().click();
      await editsDone(page);
    }
    const s7b = await checkModel("re-applied", afterOne);
    if (!s7b.matches) throw new Error(`could not return to the one-fix state: ${s7b.model}`);

    // 4 multiple fixes + 5 cursor: caret at the end, "Fix clear errors" from the panel, then type.
    await el.focus();
    await page.keyboard.press("Control+End");
    await until(() => underlinesIn(frame), (v) => v.length >= 2);
    await frame.locator(`${OVERLAY} .badge`).click();
    await frame.locator(`${OVERLAY} .panel [data-action="fix-clear"]`).click();
    await editsDone(page);
    const fixedAll = afterOne.replace("teh", "the").replace("tomorow", "tomorrow");
    const s4 = await checkModel("after fix all", fixedAll);
    set("multiple fixes", s4.matches, s4.matches ? "every clear fix applied in the model" : `model ${JSON.stringify(s4.model)}`);
    await page.keyboard.type(" Done", { delay: 15 });
    await page.waitForTimeout(400);
    const typed = `${fixedAll} Done`;
    const s5 = await checkModel("after typing", typed);
    set("cursor", s5.matches, s5.matches ? "typing continued at the caret" : `expected typing at the end; model ${JSON.stringify(s5.model)}`);

    // 8 typing after: wait, then confirm the editor did not revert the fixes or drop the typing.
    await page.waitForTimeout(1500);
    const s8 = await checkModel("1.5 s later", typed);
    set("typing after", s8.matches, s8.matches ? "fixes and later typing still in the model 1.5 s later" : `model ${JSON.stringify(s8.model)}`);

    // 6 selection: a word the person selected stays selected through a fix elsewhere.
    if (isTextarea) await page.keyboard.press("Enter");
    else await page.keyboard.press("Enter");
    await page.keyboard.type("Plaese review the plan.", { delay: 15 });
    await until(() => underlinesIn(frame), (v) => v.length >= 1);
    const rv = (await wordRect(frame, t.selector, "review"))!;
    await page.mouse.dblclick(dx + (rv.left + rv.right) / 2, dy + (rv.top + rv.bottom) / 2);
    const selectedBefore = await frame.evaluate((s) => {
      const el = document.querySelector(s) as HTMLTextAreaElement;
      return el instanceof HTMLTextAreaElement ? el.value.slice(el.selectionStart, el.selectionEnd) : String(getSelection());
    }, t.selector);
    await frame.locator(`${OVERLAY} .badge`).click();
    await frame.locator(`${OVERLAY} .panel [data-action="fix-clear"]`).click();
    await editsDone(page);
    const selectedAfter = await frame.evaluate((s) => {
      const el = document.querySelector(s) as HTMLTextAreaElement;
      return el instanceof HTMLTextAreaElement ? el.value.slice(el.selectionStart, el.selectionEnd) : String(getSelection());
    }, t.selector);
    const finalText = `${typed}\nPlease review the plan.`;
    const s6 = await checkModel("after fix with selection", finalText);
    const selOk = selectedBefore.trim() === "review" && selectedAfter.trim() === "review" && s6.matches;
    set("selection", selOk, `selected before ${JSON.stringify(selectedBefore)}, after ${JSON.stringify(selectedAfter)}; fix ${s6.matches ? "applied" : `not applied (${JSON.stringify(s6.model)})`}`);

    // 10 no corruption
    await page.waitForTimeout(800);
    const s10 = await checkModel("final", finalText);
    set("no corruption", s10.matches, s10.matches ? "final document exactly as expected" : `final model ${JSON.stringify(s10.model)} expected ${JSON.stringify(norm(finalText))}`);
  } catch (e) {
    log.push(`stopped: ${(e as Error).message.split("\n")[0]}`);
    if (process.env.PROBE_SHOTS) await page.screenshot({ path: join(process.env.PROBE_SHOTS, `${t.id}.png`) }).catch(() => undefined);
  } finally {
    await page.close();
  }
  const oks = ITEMS.map((i) => items[i].ok);
  const status = oks.every((o) => o === true) ? "Supported" : items.detection.ok !== true ? "Unsupported" : "Partially supported";
  return { id: t.id, name: t.name, items, status, log };
}

export function matrixMarkdown(results: ProbeResult[], env: string): string {
  const mark = (r: ItemResult) => (r.ok === true ? "✅" : r.ok === false ? "❌" : "—");
  return [
    `Environment: ${env}`,
    "",
    `| Editor | Status | ${ITEMS.join(" | ")} |`,
    `|---|---|${ITEMS.map(() => "---").join("|")}|`,
    ...results.map((r) => `| ${r.name} | **${r.status}** | ${ITEMS.map((i) => mark(r.items[i])).join(" | ")} |`),
    "",
    "Details:",
    ...results.flatMap((r) => [
      "",
      `**${r.name}** (${r.status})`,
      ...r.log.map((x) => `- ${x}`),
      ...ITEMS.filter((i) => r.items[i].ok !== true).map((i) => `- ${i}: ${r.items[i].detail}`),
    ]),
    "",
  ].join("\n");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const out = process.argv.includes("--out") ? process.argv[process.argv.indexOf("--out") + 1]! : join(process.cwd(), "test-results");
  const only = process.argv.find((a) => TARGETS.some((t) => t.id === a));
  mkdirSync(out, { recursive: true });
  buildExtension();
  await buildEditors();
  const server = await serveFixtures();
  const l = await launch();
  const results: ProbeResult[] = [];
  for (const t of TARGETS.filter((t) => !only || t.id === only)) {
    const r = await probe(l, server, t);
    console.error(`${t.id}: ${r.status}`);
    results.push(r);
  }
  const env = `${await l.context.browser()?.version?.() ?? "Chromium"} (Playwright ${(await import("playwright/package.json", { with: { type: "json" } })).default.version}), headless, ${process.platform}`;
  await l.close();
  await server.close();
  writeFileSync(join(out, "editors-matrix.json"), JSON.stringify({ env, results }, null, 2));
  writeFileSync(join(out, "editors-matrix.md"), matrixMarkdown(results, env));
  console.log(matrixMarkdown(results, env));
}
