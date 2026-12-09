/**
 * The in-page assistant in a real Chromium: the extension FeltKit generated, its page script on an allowed site,
 * and every call answered by the running FeltKit Write server.
 *
 *   npx feltkit dev                    (another terminal)
 *   npm run extension                  (dist/extension, for http://localhost:3000)
 *   npm run e2e
 *
 * Automation cannot press Chrome's permission prompt, so the test loads a copy of the extension whose manifest grants
 * the fixture site at install: what Chrome records when a person clicks "Allow". Everything after that is the real
 * extension: FeltKit registers the page script from the grant, the page script calls the app's capabilities through
 * the extension, and the instance answers as the signed-in dev user.
 */
import { createServer } from "node:http";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright";

const SITE = "http://127.0.0.1:4100";
const page = `<!doctype html><meta charset="utf-8"><title>Compose</title>
<textarea id="ta" rows="6" cols="60"></textarea>
<div id="ce" contenteditable="true" role="textbox" style="border:1px solid #ccc;min-height:80px;margin-top:12px"></div>`;
const site = createServer((_, res) => (res.writeHead(200, { "content-type": "text/html" }), res.end(page))).listen(4100, "127.0.0.1");

const work = mkdtempSync(join(tmpdir(), "feltkit-write-e2e-"));
const ext = join(work, "extension");
cpSync("dist/extension", ext, { recursive: true });
const manifest = JSON.parse(readFileSync(join(ext, "manifest.json"), "utf8"));
assert.ok(manifest.permissions.includes("scripting"), "dist/extension has no page script: run `npm run extension` with the FeltKit that supports it");
manifest.host_permissions = [...(manifest.host_permissions ?? []), `${SITE}/*`];
writeFileSync(join(ext, "manifest.json"), JSON.stringify(manifest));

const overlay = (p) =>
  p.evaluate(() => {
    const root = document.querySelector('[data-feltkit-write="overlay"]')?.shadowRoot;
    return root ? { marks: [...root.querySelectorAll(".u")].map((u) => { const r = u.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y - 4 }; }), card: root.querySelector(".card")?.innerText ?? null } : null;
  });
const press = (p, selector) => p.evaluate((s) => document.querySelector('[data-feltkit-write="overlay"]').shadowRoot.querySelector(s)?.click(), selector);
const text = (p, selector) => p.evaluate((s) => { const e = document.querySelector(s); return e.value ?? e.innerText; }, selector);
const underlined = (p, n) => p.waitForFunction((n) => (document.querySelector('[data-feltkit-write="overlay"]')?.shadowRoot?.querySelectorAll(".u").length ?? 0) >= n, n, { timeout: 15000 });

// The full Chromium (channel "chromium"): the headless shell does not load extensions.
const context = await chromium.launchPersistentContext(join(work, "profile"), { channel: "chromium", args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`], viewport: { width: 1200, height: 800 } });
try {
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  const id = new URL(worker.url()).host;
  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${id}/sidepanel.html`);
  await panel.getByLabel("Your text").waitFor({ timeout: 20000 }); // signed in as the first dev user

  const registered = await worker.evaluate(() => chrome.scripting.getRegisteredContentScripts());
  assert.deepEqual(registered.map((s) => s.matches), [[`${SITE}/*`]], "registered on the allowed site only");

  const tab = await context.newPage();
  const problems = [];
  tab.on("console", (m) => /FeltKit Write/.test(m.text()) && (problems.push(m.text()), console.log("page:", m.text())));
  await tab.goto(SITE);
  await tab.waitForFunction(() => document.documentElement.dataset.feltkitWrite === "ready", null, { timeout: 15000 });
  console.log("✔ the page script runs on the allowed site");

  for (const field of ["#ta", "#ce"]) {
    await tab.locator(field).click();
    await tab.keyboard.type("I will recieve the report tomorow.");
    await underlined(tab, 2);
    const o = await overlay(tab);
    await tab.mouse.click(o.marks[0].x, o.marks[0].y);
    await tab.waitForFunction(() => document.querySelector('[data-feltkit-write="overlay"]').shadowRoot.querySelector(".card"));
    assert.match((await overlay(tab)).card, /receive/);
    await press(tab, '[data-action="apply"]');
    await tab.waitForTimeout(300);
    assert.equal(await text(tab, field), "I will receive the report tomorow.", `${field}: the fix was applied in place, and only that one`);
    console.log(`✔ ${field}: underlined, card opened, fix applied in place`);
  }

  // Add to dictionary from the page: kept in FeltDB (dictionary.add) and shown in the panel's Settings.
  const word = `Zorb${Date.now().toString(36).replace(/\d/g, "q")}`;
  await tab.locator("#ta").fill("");
  await tab.locator("#ta").click();
  await tab.keyboard.type(`Our ${word} cluster.`);
  // Wait for the check of this text (not the previous one's underlines), and make sure the card is about the word.
  let card = null;
  for (let tries = 0; tries < 20 && !card?.includes(word); tries++) {
    await tab.waitForTimeout(500);
    const o = await overlay(tab);
    if (!o?.marks.length) continue;
    await tab.mouse.click(o.marks[0].x, o.marks[0].y);
    await tab.waitForTimeout(200);
    card = (await overlay(tab)).card;
    if (!card?.includes(word)) await tab.keyboard.press("Escape");
  }
  assert.match(card ?? "", new RegExp(word), "the card is about the new word");
  await press(tab, '[data-action="add-word"]');
  await panel.bringToFront();
  await panel.getByRole("button", { name: "Settings", exact: true }).click();
  await panel.getByText(word).waitFor({ timeout: 10000 });
  console.log(`✔ add to dictionary: "${word}" is in the person's FeltDB profile`);
  // Leave the dev user's dictionary as it was.
  await panel.getByRole("button", { name: `Remove ${word}` }).click();
  await panel.getByText(word).waitFor({ state: "detached", timeout: 10000 });
  assert.deepEqual(problems, [], "no failed calls from the page script");
} finally {
  await context.close();
  site.close();
  rmSync(work, { recursive: true, force: true });
}
