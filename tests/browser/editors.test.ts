/**
 * Real editors at pinned npm versions, run locally (see editors.ts for the ten checks). Expectations are the
 * documented compatibility matrix (docs/COMPATIBILITY.md): a change in either direction fails, so the matrix
 * cannot drift from what the browser shows. Whatever the expected status, no editor may end with a document
 * that differs from what was typed plus accepted fixes, unless the extension never touched it.
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { buildEditors, buildExtension, launch, serveFixtures, type FixtureServer, type Launched } from "./harness.ts";
import { ITEMS, probe, TARGETS, type ProbeResult } from "./editors.ts";

/** Expected status per editor, from the full run recorded in docs/COMPATIBILITY.md. */
export const EXPECTED: Record<string, ProbeResult["status"]> = {
  quill: "Supported",
  ckeditor5: "Supported",
  prosemirror: "Supported",
  // TinyMCE never records the fix in its undo history: one Ctrl+Z also removes the typing before it. Fixing that
  // needs TinyMCE-specific code (its undoManager), which the extension deliberately does not carry.
  "tinymce-inline": "Partially supported",
  "tinymce-iframe": "Partially supported",
  "iframe-textarea": "Supported",
  "srcdoc-textarea": "Supported",
};

let server: FixtureServer;
let l: Launched;
before(async () => {
  buildExtension();
  await buildEditors();
  server = await serveFixtures();
  l = await launch();
});
after(async () => {
  await l?.close();
  await server?.close();
});

for (const t of TARGETS) {
  test(`${t.name}: ${EXPECTED[t.id]}`, async () => {
    const r = await probe(l, server, t);
    const failed = ITEMS.filter((i) => r.items[i].ok === false).map((i) => `${i}: ${r.items[i].detail}`);
    // Never corrupt: if the extension acted at all (a fix was attempted), the final document must be exact.
    if (r.items["single fix"].ok !== null) assert.notEqual(r.items["no corruption"].ok, false, `corruption: ${r.items["no corruption"].detail}`);
    assert.equal(r.status, EXPECTED[t.id], `status changed. Failed items: ${failed.join("; ") || "none"}. Log: ${r.log.join("; ")}`);
  });
}
