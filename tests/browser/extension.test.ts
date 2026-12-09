/**
 * Extension-level behavior on real Chromium: permissions and identity boundaries, settings and profile
 * persistence, AI off by default, WebGPU detection, privacy (no outbound requests with text), offline operation.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import {
  buildExtension, callFromExtensionPage, editsDone, launchBare, recordingProxy, EXT_RELEASE, launch, OVERLAY, openCardFor, openFixture, serveFixtures, settingsOf, underlines, waitForUnderlines,
  type FixtureServer, type Launched,
} from "./harness.ts";

let server: FixtureServer;
before(async () => {
  buildExtension();
  server = await serveFixtures();
});
after(async () => server?.close());

type Reply = { ok: boolean; response?: { ok: boolean; output?: Record<string, unknown>; error?: { code: string; message: string } }; error?: string };

describe("permissions and identity", () => {
  test("release build: no site access at install, no content script, nothing injected", async () => {
    const manifest = JSON.parse(readFileSync(join(EXT_RELEASE, "manifest.json"), "utf8"));
    assert.deepEqual(manifest.permissions, ["storage", "offscreen", "scripting", "contextMenus", "activeTab"]);
    assert.equal(manifest.host_permissions, undefined);
    assert.equal(manifest.externally_connectable, undefined);
    assert.equal(manifest.web_accessible_resources, undefined);
    const l = await launch({ extension: EXT_RELEASE });
    try {
      await l.worker.evaluate(() => new Promise((r) => setTimeout(r, 500)));
      assert.deepEqual(await l.worker.evaluate(() => chrome.permissions.getAll().then((p) => p.origins)), []);
      assert.deepEqual(await l.worker.evaluate(() => chrome.scripting.getRegisteredContentScripts()), []);
      const page = await l.context.newPage();
      await page.goto(`${server.origin}/textarea.html`);
      await page.click("#ta");
      await page.keyboard.type("i recieve teh files");
      await page.waitForTimeout(1000);
      assert.equal(await page.locator("[data-feltkit-write]").count(), 0);
    } finally {
      await l.close();
    }
  });

  test("web pages cannot message the extension", async () => {
    const l = await launch();
    try {
      const page = await openFixture(l, server, "textarea.html");
      assert.equal(await page.evaluate(() => typeof (globalThis as { chrome?: { runtime?: { sendMessage?: unknown } } }).chrome?.runtime?.sendMessage), "undefined");
    } finally {
      await l.close();
    }
  });

  test("callers get only the capabilities their context grants", async () => {
    const l = await launch();
    try {
      const popupCheck = (await callFromExtensionPage(l, "popup.html", "writing.check", { text: "We recieve it." })) as Reply;
      assert.equal(popupCheck.response?.ok, true);
      for (const cap of ["writing.models.load", "writing.rewrite", "writing.audit.list"]) {
        const r = (await callFromExtensionPage(l, "popup.html", cap, cap === "writing.rewrite" ? { text: "x", goal: "concise" } : cap === "writing.audit.list" ? {} : { modelId: "SmolLM2-360M-Instruct-q4f16_1-MLC" })) as Reply;
        assert.equal(r.response?.ok, false, cap);
        assert.equal(r.response?.error?.code, "FORBIDDEN", cap);
      }
      const opt = (await callFromExtensionPage(l, "options.html", "writing.host.metrics", {})) as Reply;
      assert.equal(opt.response?.ok, true);
      // AI is off by default, so the model runtime was never even loaded.
      assert.equal(opt.response?.output?.provider, null);
    } finally {
      await l.close();
    }
  });
});

describe("AI is optional", () => {
  test("off by default: status says so, rewrite goals that need a model are unavailable, deterministic ones work", async () => {
    const l = await launch();
    try {
      const st = (await callFromExtensionPage(l, "options.html", "writing.status", {})) as Reply;
      const out = st.response!.output as { ai: { enabled: boolean }; goals: Record<string, string> };
      assert.equal(out.ai.enabled, false);
      assert.equal(out.goals.professional, "unavailable");
      assert.equal(out.goals.concise, "deterministic");
      const page = await openFixture(l, server, "textarea.html");
      await page.click("#ta");
      await page.keyboard.type("In order to win, the end result matters.");
      await waitForUnderlines(page, (u) => u.length >= 2);
      await page.locator(`${OVERLAY} .badge`).click();
      const panel = page.locator(`${OVERLAY} .panel`);
      await panel.locator('[data-goal="professional"]').waitFor();
      assert.equal(await panel.locator('[data-goal="professional"]').isDisabled(), true);
      await panel.locator('[data-goal="concise"]').click();
      const proposal = panel.locator('[data-role="proposal"]');
      await proposal.waitFor();
      assert.equal(await proposal.innerText(), "To win, the result matters.");
      assert.equal(await page.inputValue("#ta"), "In order to win, the end result matters.", "a rewrite is only a proposal");
      await panel.locator('[data-action="replace"]').click();
      await editsDone(page);
      assert.equal(await page.inputValue("#ta"), "To win, the result matters.");
      const metrics = (await callFromExtensionPage(l, "options.html", "writing.host.metrics", {})) as Reply;
      assert.equal(metrics.response?.output?.provider, null, "no model runtime loaded for deterministic rewrites");
    } finally {
      await l.close();
    }
  });

  test("without WebGPU the device is assessed as unsupported and loading is refused, typing still works", async () => {
    const l = await launch();
    try {
      const options = await l.context.newPage();
      await options.goto(`chrome-extension://${l.extensionId}/options.html`);
      await options.locator("#ai-enabled").check();
      await options.locator("#device").waitFor();
      assert.match(await options.locator("#device").innerText(), /WebGPU\s+not available/);
      const status = ((await callFromExtensionPage(l, "options.html", "writing.models.status", {})) as Reply).response!.output as { device: { webgpu: boolean; tier: string } };
      assert.deepEqual([status.device.webgpu, status.device.tier], [false, "none"]);
      const load = (await callFromExtensionPage(l, "options.html", "writing.models.load", { modelId: "SmolLM2-360M-Instruct-q4f16_1-MLC" })) as Reply;
      assert.equal(load.response?.ok, false);
      assert.equal(load.response?.error?.code, "writing.UNAVAILABLE");
      assert.match(load.response!.error!.message, /WebGPU/);
      const page = await openFixture(l, server, "textarea.html");
      await page.click("#ta");
      await page.keyboard.type("We recieve it.");
      await waitForUnderlines(page, (u) => u.length === 1);
    } finally {
      await l.close();
    }
  });

  test("with a WebGPU adapter (SwiftShader here) the device is assessed as software-only", async () => {
    const l = await launch({ webgpu: true });
    try {
      const options = await l.context.newPage();
      await options.goto(`chrome-extension://${l.extensionId}/options.html`);
      await options.locator("#ai-enabled").check();
      await options.locator("#device").waitFor();
      const status = ((await callFromExtensionPage(l, "options.html", "writing.models.status", {})) as Reply).response!.output as { device: { webgpu: boolean; tier: string; adapter?: { architecture?: string } } };
      assert.equal(status.device.webgpu, true);
      assert.equal(status.device.tier, "software");
      assert.match(await options.locator("#device").innerText(), /available/);
    } finally {
      await l.close();
    }
  });
});

describe("settings and profile", () => {
  test("turning a category off in Settings applies to pages and survives a browser restart", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fkw-persist-"));
    let l = await launch({ userDataDir: dir });
    const options = await l.context.newPage();
    await options.goto(`chrome-extension://${l.extensionId}/options.html`);
    await options.locator('[data-category="spelling"]').uncheck();
    await options.waitForFunction(() => true);
    await l.worker.evaluate(() => new Promise((r) => setTimeout(r, 300)));
    assert.equal(((await settingsOf(l)).categories as Record<string, boolean>).spelling, false);
    let page = await openFixture(l, server, "textarea.html");
    await page.click("#ta");
    await page.keyboard.type("We recieve a apple.");
    await waitForUnderlines(page, (u) => u.length === 1); // the article, not the spelling
    await l.close({ keepProfile: true });

    l = await launch({ userDataDir: dir });
    try {
      assert.equal(((await settingsOf(l)).categories as Record<string, boolean>).spelling, false);
      page = await openFixture(l, server, "textarea.html");
      await page.click("#ta");
      await page.keyboard.type("We recieve a apple.");
      await waitForUnderlines(page, (u) => u.length === 1);
    } finally {
      await l.close();
    }
  });

  test("pausing a site stops checks there; turning the assistant off stops them everywhere", async () => {
    const l = await launch();
    try {
      const popup = await l.context.newPage();
      await popup.goto(`chrome-extension://${l.extensionId}/popup.html`);
      await popup.evaluate((origin) => chrome.runtime.sendMessage({ kind: "site.pause", origin, paused: true }), server.origin);
      let page = await openFixture(l, server, "textarea.html");
      await page.click("#ta");
      await page.keyboard.type("We recieve it.");
      await page.waitForTimeout(1200);
      assert.deepEqual(await underlines(page), []);
      await popup.evaluate((origin) => chrome.runtime.sendMessage({ kind: "site.pause", origin, paused: false }), server.origin);
      page = await openFixture(l, server, "textarea.html");
      await page.click("#ta");
      await page.keyboard.type("We recieve it.");
      await waitForUnderlines(page, (u) => u.length === 1);

      const options = await l.context.newPage();
      await options.goto(`chrome-extension://${l.extensionId}/options.html`);
      await options.locator("#enabled").uncheck();
      await l.worker.evaluate(() => new Promise((r) => setTimeout(r, 300)));
      page = await openFixture(l, server, "textarea.html");
      await page.click("#ta");
      await page.keyboard.type("We recieve it.");
      await page.waitForTimeout(1200);
      assert.deepEqual(await underlines(page), []);
    } finally {
      await l.close();
    }
  });

  test("'Ignore everywhere' and 'Add to dictionary' persist, apply to new pages and survive a browser restart", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fkw-dict-"));
    let l = await launch({ userDataDir: dir });
    try {
      let page = await openFixture(l, server, "textarea.html");
      await page.click("#ta");
      await page.keyboard.type("We recieve the dogfooded builds.");
      await waitForUnderlines(page, (u) => u.length === 2);
      await openCardFor(page, "#ta", "recieve");
      await page.locator(`${OVERLAY} .card [data-action="ignore"]`).click();
      await openCardFor(page, "#ta", "dogfooded");
      await page.locator(`${OVERLAY} .card [data-action="add-word"]`).click();
      await l.worker.evaluate(() => new Promise((r) => setTimeout(r, 400)));
      const settings = await settingsOf(l);
      assert.ok((settings.ignored as string[]).some((f) => f.endsWith(":recieve")), JSON.stringify(settings.ignored));
      const profile = (await l.worker.evaluate(() => chrome.storage.local.get("profile"))).profile as { preferences: { acceptedWords: string[] } };
      assert.deepEqual(profile.preferences.acceptedWords, ["dogfooded"]);
      // The stored settings hold a rule fingerprint, never the surrounding text.
      assert.ok(!JSON.stringify(settings).includes("We recieve"));

      page = await openFixture(l, server, "textarea.html");
      await page.click("#ta");
      await page.keyboard.type("They recieve dogfooded builds too. teh end.");
      const u = await waitForUnderlines(page, (u) => u.length >= 1);
      await page.waitForTimeout(600);
      assert.equal((await underlines(page)).length, u.length);
      assert.equal(u.length, 1, "only 'teh' is left");
      await l.close({ keepProfile: true });

      // The personal dictionary and ignore rules are durable: a new browser session on the same profile keeps them.
      l = await launch({ userDataDir: dir });
      page = await openFixture(l, server, "textarea.html");
      await page.click("#ta");
      await page.keyboard.type("They recieve dogfooded builds. teh end.");
      await waitForUnderlines(page, (u) => u.length >= 1);
      await page.waitForTimeout(600);
      assert.equal((await underlines(page)).length, 1, "after restart, only 'teh' is flagged");
    } finally {
      await l.close();
    }
  });

  test("a profile exported from one browser imports into another and drives checks there", async () => {
    const work = mkdtempSync(join(tmpdir(), "fkw-profile-file-"));
    const file = join(work, "profile.json");
    writeFileSync(file, JSON.stringify({
      format: "feltkit-write.profile", version: 1, name: "Team voice", updatedAt: "2026-12-01T00:00:00.000Z",
      preferences: { tone: "neutral", formality: "neutral", maxSentenceWords: 30, acceptedWords: ["flarbix"], phrasesToAvoid: [{ phrase: "circle back", suggestion: "follow up" }], preferredTerms: [{ use: "customer", insteadOf: ["client"] }], contractions: "allow", passiveVoice: "flag", notes: "" },
      inferred: [],
    }));
    let l = await launch();
    let exported: string;
    try {
      const options = await l.context.newPage();
      await options.goto(`chrome-extension://${l.extensionId}/options.html`);
      await options.locator("#import-file").setInputFiles(file);
      await l.worker.evaluate(() => new Promise((r) => setTimeout(r, 400)));
      const page = await openFixture(l, server, "textarea.html");
      await page.click("#ta");
      await page.keyboard.type("Our client asked us to circle back about the flarbix.");
      await waitForUnderlines(page, (u) => u.length === 2);
      await openCardFor(page, "#ta", "client");
      assert.match(await page.locator(`${OVERLAY} .card`).innerText(), /customer/);

      await options.reload();
      const [download] = await Promise.all([options.waitForEvent("download"), options.locator("#export-profile").click()]);
      exported = readFileSync((await download.path())!, "utf8");
    } finally {
      await l.close();
    }
    const parsed = JSON.parse(exported);
    assert.equal(parsed.format, "feltkit-write.profile");
    assert.deepEqual(parsed.preferences.preferredTerms, [{ use: "customer", insteadOf: ["client"] }]);

    // A different browser profile: import the exported file and get the same behavior.
    writeFileSync(file, exported);
    l = await launch();
    try {
      const options = await l.context.newPage();
      await options.goto(`chrome-extension://${l.extensionId}/options.html`);
      await options.locator("#import-file").setInputFiles(file);
      await l.worker.evaluate(() => new Promise((r) => setTimeout(r, 400)));
      const page = await openFixture(l, server, "textarea.html");
      await page.click("#ta");
      await page.keyboard.type("Our client asked us to circle back about the flarbix.");
      await waitForUnderlines(page, (u) => u.length === 2);
    } finally {
      await l.close();
    }
  });

  test("a malformed profile is rejected and the current one is kept", async () => {
    const work = mkdtempSync(join(tmpdir(), "fkw-profile-bad-"));
    const file = join(work, "bad.json");
    writeFileSync(file, JSON.stringify({ format: "something-else", version: 9 }));
    const l = await launch();
    try {
      const before = (await l.worker.evaluate(() => chrome.storage.local.get("profile"))).profile;
      const options = await l.context.newPage();
      await options.goto(`chrome-extension://${l.extensionId}/options.html`);
      await options.locator("#import-file").setInputFiles(file);
      await options.waitForTimeout(400);
      assert.deepEqual((await l.worker.evaluate(() => chrome.storage.local.get("profile"))).profile, before);
    } finally {
      await l.close();
    }
  });
});

describe("privacy and offline", () => {
  test("typing and checking send nothing off the device: every request stays local and none carries the text", async () => {
    const proxy = await recordingProxy();
    const l = await launch({ proxy: proxy.url });
    try {
      const sentinel = "Zyqvexi recieve confidential-7731 figures";
      const page = await openFixture(l, server, "textarea.html");
      await page.click("#ta");
      await page.keyboard.type(`${sentinel}.`);
      await waitForUnderlines(page, (u) => u.length >= 1);
      await page.locator(`${OVERLAY} .badge`).click();
      await page.locator(`${OVERLAY} .panel [data-goal="concise"]`).click();
      await page.waitForTimeout(800);
      const external = l.requests.filter((r) => !r.url.startsWith(server.origin) && !r.url.startsWith("chrome-extension://") && !r.url.startsWith("data:"));
      assert.deepEqual(external, []);
      for (const r of l.requests) {
        assert.ok(!r.url.includes("confidential") && !(r.postData ?? "").includes("confidential"), r.url);
      }
      assert.ok(server.requests.every((r) => r.method === "GET" && !r.url.includes("confidential")));
    } finally {
      await l.close();
    }
    // Network-level evidence covering every context, including the offscreen host and the service worker:
    // the same flow in the same browser without the extension makes the same outbound attempts (Chromium's own).
    const withExtension = new Set(proxy.attempts.map((a) => a.split(" ")[1]));
    proxy.attempts.length = 0;
    const bare = await launchBare({ proxy: proxy.url });
    try {
      const page = await bare.newPage();
      await page.goto(`${server.origin}/textarea.html`);
      await page.click("#ta");
      await page.keyboard.type("Zyqvexi recieve confidential-7731 figures.");
      await page.waitForTimeout(2500);
    } finally {
      await bare.close();
    }
    const baseline = new Set(proxy.attempts.map((a) => a.split(" ")[1]));
    await proxy.close();
    const added = [...withExtension].filter((h) => !baseline.has(h));
    assert.deepEqual(added, [], `outbound hosts only seen with the extension: ${[...withExtension].join(", ")} (baseline: ${[...baseline].join(", ")})`);
  });

  test("works with the network offline", async () => {
    const l = await launch();
    try {
      const page = await openFixture(l, server, "textarea.html");
      await l.context.setOffline(true);
      await page.click("#ta");
      await page.keyboard.type("We recieve it.");
      await waitForUnderlines(page, (u) => u.length === 1);
    } finally {
      await l.close();
    }
  });
});
