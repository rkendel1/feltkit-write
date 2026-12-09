/**
 * The in-page assistant on real Chromium: textareas, contenteditable, cursor preservation, dynamic and shadow DOM,
 * opt-outs, and the "never change text without approval" rule. Local fixture pages only.
 */
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { buildExtension, editsDone, launch, metrics, OVERLAY, openCardFor, openFixture, serveFixtures, textRect, underlines, waitForUnderlines, type FixtureServer, type Launched } from "./harness.ts";

let server: FixtureServer;
let l: Launched;

before(async () => {
  buildExtension();
  server = await serveFixtures();
  l = await launch();
});
after(async () => {
  await l?.close();
  await server?.close();
});

const TYPO_TEXT = "i recieve teh files tomorow and it is a apple.";

describe("textarea", () => {
  test("underlines land on the misspelled words, and nothing changes without approval", async () => {
    const page = await openFixture(l, server, "textarea.html");
    await page.click("#ta");
    await page.keyboard.type(TYPO_TEXT);
    const u = await waitForUnderlines(page, (u) => u.length >= 5);
    // Each flagged word has an underline whose horizontal extent matches the word as the browser draws it.
    for (const word of ["recieve", "teh", "tomorow"]) {
      const r = (await textRect(page, "#ta", word))!;
      const match = u.find((x) => Math.abs(x.left - r.left) <= 2 && Math.abs(x.left + x.width - r.right) <= 2);
      assert.ok(match, `no underline aligned with "${word}" (${JSON.stringify(r)}) in ${JSON.stringify(u)}`);
      assert.ok(Math.abs(match.top - r.bottom) <= 3, `underline for "${word}" not at the text baseline`);
    }
    assert.equal(await page.inputValue("#ta"), TYPO_TEXT, "checking must never edit the text");
    await page.close();
  });

  test("accepting a card replaces exactly that word, is undoable, and keeps the field focused", async () => {
    const page = await openFixture(l, server, "textarea.html");
    await page.click("#ta");
    await page.keyboard.type(TYPO_TEXT);
    await waitForUnderlines(page, (u) => u.length >= 5);
    await openCardFor(page, "#ta", "recieve");
    const card = page.locator(`${OVERLAY} .card`);
    assert.match(await card.innerText(), /spelling/i);
    await card.locator('[data-action="apply"]', { hasText: "receive" }).first().click();
    await editsDone(page);
    assert.equal(await page.inputValue("#ta"), "i receive teh files tomorow and it is a apple.");
    assert.equal(await page.evaluate(() => document.activeElement?.id), "ta");
    // The edit went through the browser's editing pipeline, so the page's own undo reverts it.
    await page.keyboard.press("Control+z");
    assert.equal(await page.inputValue("#ta"), TYPO_TEXT);
    await page.close();
  });

  test("'Fix clear errors' keeps the caret where the person left it", async () => {
    const page = await openFixture(l, server, "textarea.html");
    await page.click("#ta");
    await page.keyboard.type(TYPO_TEXT);
    await waitForUnderlines(page, (u) => u.length >= 5);
    // Caret right after "files" (inside the text, after two errors that change length).
    const caret = TYPO_TEXT.indexOf("files") + "files".length;
    await page.evaluate((c) => (document.getElementById("ta") as HTMLTextAreaElement).setSelectionRange(c, c), caret);
    await page.locator(`${OVERLAY} .badge`).click();
    const fix = page.locator(`${OVERLAY} .panel [data-action="fix-clear"]`);
    await fix.waitFor();
    await fix.click();
    await editsDone(page);
    await page.waitForFunction(() => !/recieve|tomorow|teh| a apple/.test((document.getElementById("ta") as HTMLTextAreaElement).value));
    const value = await page.inputValue("#ta");
    assert.match(value, /^I receive the files tomorrow and it is an apple\.$/);
    const sel = await page.evaluate(() => {
      const t = document.getElementById("ta") as HTMLTextAreaElement;
      return [t.selectionStart, t.selectionEnd, document.activeElement?.id];
    });
    const expected = value.indexOf("files") + "files".length;
    assert.deepEqual(sel, [expected, expected, "ta"]);
    await page.close();
  });

  test("dismissing a suggestion removes it and changes nothing", async () => {
    const page = await openFixture(l, server, "textarea.html");
    await page.click("#ta");
    await page.keyboard.type("We will recieve it.");
    await waitForUnderlines(page, (u) => u.length === 1);
    await openCardFor(page, "#ta", "recieve");
    await page.locator(`${OVERLAY} .card [data-action="dismiss"]`).click();
    await waitForUnderlines(page, (u) => u.length === 0);
    assert.equal(await page.inputValue("#ta"), "We will recieve it.");
    await page.close();
  });

  test("opted-out, read-only and single-line fields are left alone", async () => {
    const page = await openFixture(l, server, "textarea.html");
    await page.click("#optout");
    await page.keyboard.type("i recieve teh files.");
    await page.click("#search");
    await page.keyboard.type(" recieve");
    await page.click("#ro");
    await page.waitForTimeout(1200);
    assert.deepEqual(await underlines(page), []);
    assert.equal((await metrics(page)).checks, 0, "no text from opted-out fields was sent for checking");
    await page.close();
  });

  test("Escape and clicking elsewhere close the card without changing text", async () => {
    const page = await openFixture(l, server, "textarea.html");
    await page.click("#ta");
    await page.keyboard.type("We will recieve it.");
    await waitForUnderlines(page, (u) => u.length === 1);
    await openCardFor(page, "#ta", "recieve");
    await page.keyboard.press("Escape");
    assert.equal(await page.locator(`${OVERLAY} .card`).count(), 0);
    await openCardFor(page, "#ta", "recieve");
    await page.mouse.click(1000, 700);
    assert.equal(await page.locator(`${OVERLAY} .card`).count(), 0);
    assert.equal(await page.inputValue("#ta"), "We will recieve it.");
    await page.close();
  });
});

describe("contenteditable", () => {
  test("checks typed text and applies a fix without disturbing the DOM around it", async () => {
    const page = await openFixture(l, server, "contenteditable.html");
    await page.click("#ce");
    await page.keyboard.type("This is is a tset of the editor.");
    await waitForUnderlines(page, (u) => u.length >= 2);
    await openCardFor(page, "#ce", "tset");
    await page.locator(`${OVERLAY} .card [data-action="apply"]`, { hasText: "test" }).first().click();
    await editsDone(page);
    assert.equal(await page.locator("#ce").innerText(), "This is is a test of the editor.");
    assert.equal(await page.evaluate(() => document.activeElement?.id), "ce");
    await page.close();
  });

  test("code editors are not checked", async () => {
    const page = await openFixture(l, server, "contenteditable.html");
    await page.click("#code");
    await page.keyboard.type(" teh recieve");
    await page.waitForTimeout(1000);
    assert.deepEqual(await underlines(page), []);
    await page.close();
  });

  test("email-style compose body: multi-line divs, a non-editable chip, fix-all keeps structure and never sends", async () => {
    const page = await openFixture(l, server, "compose.html");
    const before = await page.evaluate(() => document.getElementById("body")!.innerHTML);
    await page.click("#body div:nth-child(3)");
    await page.keyboard.press("End");
    await waitForUnderlines(page, (u) => u.length >= 3);
    const caretBefore = await page.evaluate(() => {
      const s = getSelection()!;
      return { node: s.anchorNode?.textContent, offset: s.anchorOffset };
    });
    await page.locator(`${OVERLAY} .badge`).click();
    await page.locator(`${OVERLAY} .panel [data-action="fix-clear"]`).click();
    await editsDone(page);
    await page.waitForFunction(() => !/recieve|tomorow/.test(document.getElementById("body")!.textContent!));
    const after = await page.evaluate(() => document.getElementById("body")!.innerHTML);
    // Only the words changed: same lines, same chip element.
    assert.equal(after, before.replace("and i will recieve the files tomorow", "and I will receive the files tomorrow"));
    const caretAfter = await page.evaluate(() => {
      const s = getSelection()!;
      return { node: s.anchorNode?.textContent, offset: s.anchorOffset };
    });
    assert.equal(caretAfter.node, caretBefore.node!.replace("and i will recieve the files tomorow", "and I will receive the files tomorrow"));
    assert.equal(caretAfter.offset, caretAfter.node!.length, "caret stays at the end of the line");
    assert.notEqual(await page.title(), "SENT");
    await page.close();
  });
});

describe("dynamic pages", () => {
  test("fields added after load are checked", async () => {
    const page = await openFixture(l, server, "dynamic.html");
    await page.click("#add");
    await page.click("#late");
    await page.keyboard.type("We recieve it.");
    await waitForUnderlines(page, (u) => u.length === 1);
    await page.close();
  });

  test("contenteditable inside an open shadow root is checked and fixable", async () => {
    const page = await openFixture(l, server, "dynamic.html");
    await page.locator("#shadow-ce").click();
    await page.keyboard.type("We recieve it.");
    await waitForUnderlines(page, (u) => u.length === 1);
    await page.locator(`${OVERLAY} .badge`).click();
    await page.locator(`${OVERLAY} .panel [data-action="fix-clear"]`).click();
    await editsDone(page);
    assert.equal(await page.locator("#shadow-ce").innerText(), "We receive it.");
    await page.close();
  });

  test("a framework-controlled textarea's state sees the fix", async () => {
    const page = await openFixture(l, server, "dynamic.html");
    await page.click("#controlled");
    await page.keyboard.type("We recieve it.");
    await waitForUnderlines(page, (u) => u.length === 1);
    await page.locator(`${OVERLAY} .badge`).click();
    await page.locator(`${OVERLAY} .panel [data-action="fix-clear"]`).click();
    await editsDone(page);
    assert.equal(await page.inputValue("#controlled"), "We receive it.");
    assert.equal(await page.evaluate(() => (window as unknown as { __controlledState: { value: string } }).__controlledState.value), "We receive it.");
    await page.close();
  });

  test("stale suggestions are not applied after the text changes underneath them", async () => {
    const page = await openFixture(l, server, "textarea.html");
    await page.click("#ta");
    await page.keyboard.type("We recieve it.");
    await waitForUnderlines(page, (u) => u.length === 1);
    await openCardFor(page, "#ta", "recieve");
    // The page rewrites the field (as an app might) while the card is open.
    await page.evaluate(() => ((document.getElementById("ta") as HTMLTextAreaElement).value = "Completely different."));
    await page.locator(`${OVERLAY} .card [data-action="apply"]`).first().click();
    await editsDone(page);
    assert.equal(await page.inputValue("#ta"), "Completely different.");
    assert.equal((await metrics(page)).stale, 1);
    await page.close();
  });

  test("when a page's editor does not take an edit as intended, FeltKit Write stops and says so", async () => {
    const page = await openFixture(l, server, "misapplying-editor.html");
    await page.click("#ed");
    await page.keyboard.type("We recieve teh files tomorow.");
    await waitForUnderlines(page, (u) => u.length === 3);
    const typed = await page.locator("#ed").innerText();
    assert.equal(typed, "We recieve teh files tomorow.");
    await page.locator(`${OVERLAY} .badge`).click();
    await page.locator(`${OVERLAY} .panel [data-action="fix-clear"]`).click();
    await editsDone(page);
    await page.locator(`${OVERLAY} [data-role="edit-failed"]`).waitFor();
    const m = await metrics(page);
    assert.equal(m.failed, 1);
    assert.equal(m.applied, 0, "no further edits after the first one went wrong");
    await page.close();
  });

  test("the page's DOM is only touched by one overlay element", async () => {
    const page = await openFixture(l, server, "textarea.html");
    await page.evaluate(() => {
      const log: string[] = [];
      (window as unknown as { __mut: string[] }).__mut = log;
      new MutationObserver((ms) => {
        for (const m of ms) {
          if (m.type === "attributes" && m.target === document.documentElement && m.attributeName?.startsWith("data-feltkit-write")) continue;
          for (const n of m.addedNodes) log.push(`add ${(n as Element).getAttribute?.("data-feltkit-write") ?? n.nodeName}`);
          for (const n of m.removedNodes) log.push(`remove ${n.nodeName}`);
          if (m.type === "attributes") log.push(`attr ${(m.target as Element).id || (m.target as Element).nodeName} ${m.attributeName}`);
        }
      }).observe(document.documentElement, { subtree: true, childList: true, attributes: true });
    });
    await page.click("#ta");
    await page.keyboard.type(TYPO_TEXT);
    await waitForUnderlines(page, (u) => u.length >= 5);
    const log = await page.evaluate(() => (window as unknown as { __mut: string[] }).__mut);
    assert.deepEqual(log, ["add overlay"]);
    await page.close();
  });
});
