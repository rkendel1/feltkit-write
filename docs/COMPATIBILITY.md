# Compatibility

"Works" below means a browser test or a recorded browser run showed it. "Works" for a rich editor means:
underlines aligned with the words, "Fix clear errors" applied three fixes, and text typed **after** the
fix kept it. That last check proves the editor's own model accepted the edit, not just the DOM.

All runs: Chromium 158 (Playwright's build, headless), Linux, 4 vCPU Intel Xeon 2.1 GHz, 16 GB, no GPU.
Run date 2026-12-09.

## Browser

| Browser | Status |
|---|---|
| Chromium / Chrome ≥ 119 (MV3, offscreen documents, content scripts in about:blank/srcdoc frames) | Tested (Chromium 158 only). |
| Edge, Brave, other Chromium browsers | Not tested. Same APIs; expected to load, unverified. |
| Firefox | **Not supported yet, not tested.** Firefox has no `chrome.offscreen`; its MV3 background is an event page with a DOM, so the host could run there instead. WebGPU availability on Firefox varies by platform. Needs a build target and its own test run. |
| Safari | Not investigated. |

WebGPU is never assumed. Without it (tested), the device is assessed as unsupported, model loading is
refused with a reason, and every deterministic feature works. With Chromium's software adapter
(SwiftShader, tested) the device is assessed as `software`, and models load but generate very slowly.

## Field types (local fixtures, `tests/browser/fields.test.ts`)

| Field | Status |
|---|---|
| `<textarea>` | Works: underlines, cards, fix-all, caret preserved, native undo. |
| `contenteditable` (plain, multi-line `div` lines, non-editable chips) | Works: DOM structure and chips preserved. |
| Fields added after page load | Works. |
| `contenteditable` inside an **open** shadow root | Works. |
| Framework-controlled textarea (state re-applied on input) | Works: state sees the fix. |
| Editor that mis-applies programmatic edits (fixture) | Detected: FeltKit Write stops and tells the person. |
| `<input type=text>`, search boxes, comboboxes | Not checked (by design). |
| Read-only fields, `data-gramm="false"`, `data-feltkit-write="off"`, `aria-hidden` | Not checked (by design). |
| Code editors (CodeMirror, Monaco, Ace) | Not checked (by design). |

## Rich editors (repeatable, `tests/browser/editors.test.ts`)

Each editor is an exact npm version (see `package.json`), bundled locally and served from a local test server,
so the run needs no network and reproduces exactly. The probe types a sentence with three misspellings into the
editor and runs ten checks. It reads the **editor's own document model**, not only the DOM:

1. **detection**: underlines appear.
2. **highlighting**: the underline is within 2 px of the word.
3. **single fix**: accepting one card changes exactly that word in the model.
4. **multiple fixes**: "Fix clear errors" applies every clear fix.
5. **cursor**: typing afterwards lands at the caret.
6. **selection**: a word the person selected stays selected through a fix elsewhere.
7. **undo**: one Ctrl+Z in the editor reverts exactly the fix.
8. **typing after**: later typing and the fixes are still in the model 1.5 s later.
9. **model**: the model and the DOM agree after every step.
10. **no corruption**: the final document is exactly the typed text plus the accepted fixes.

An edit that the DOM shows but the editor reverts or never takes in fails 3, 4, 8, 9 or 10.

Run 2026-12-09, Chromium 158.0.8127.88 (Playwright 1.63.0), headless, Linux:

| Editor | Status | detection | highlighting | single fix | multiple fixes | cursor | selection | undo | typing after | model | no corruption |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Quill 2.0.3 | **Supported** | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| CKEditor 5 49.2.1 (classic) | **Supported** | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| ProseMirror (view 1.44.3, example setup) | **Supported** | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| TinyMCE 8.11.1 (inline mode) | **Partially supported** | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ❌ | ✅ | ✅ | ✅ |
| TinyMCE 8.11.1 (classic iframe mode) | **Partially supported** | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ❌ | ✅ | ✅ | ✅ |
| Textarea in a same-origin iframe | **Supported** | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Textarea in a srcdoc iframe | **Supported** | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |

- **TinyMCE (both modes), undo.** The fix applies correctly and stays in TinyMCE's model, but TinyMCE does not
  record it in its undo history. One Ctrl+Z removes the fix *and* the sentence typed before it, and Ctrl+Y
  brings back the sentence without the fix. No text is lost permanently, but undo is not exact. Fixing it would
  need TinyMCE-specific calls (`editor.undoManager`); this phase deliberately added no per-editor code.
- **Frames** are supported since this phase. The content script runs in every frame of a site the person
  granted, and in about:blank/srcdoc frames created by such a site (TinyMCE's classic mode uses one). The
  browser decides which origin a frame speaks for (`sender.origin`). Frames from other origins get nothing
  unless that origin is granted too; data:, blob: and sandboxed frames never do. Before the change TinyMCE
  classic, the same-origin iframe and the srcdoc iframe were all **Unsupported** (no detection).

Reproduce:

```bash
npm install
```

```bash
npm run matrix
```

`npm run matrix` writes `test-results/editors-matrix.md` and `.json`; `npm run test:browser` asserts the
statuses above.

| Editor | Status |
|---|---|
| Quill 2.0.3, CKEditor 5 49.2.1, ProseMirror (view 1.44.3) | **Supported** (all ten checks) |
| TinyMCE 8.11.1, inline and classic (iframe) | **Partially supported** (undo is not exact) |
| Textareas in same-origin and srcdoc iframes | **Supported** |
| Lexical, Slate, Draft.js | Live-site runs worked (below). **Untested** in the repeatable suite: they need React and were not bundled. |
| Editor.js, CodeMirror, Monaco, Ace | **Untested** (code editors are excluded by design). |
| Gmail, Outlook, Slack, Google Docs | **Untested** signed in. Google Docs renders to a canvas and is unsupported by design. |

## Real websites (exploratory runs, 2026-12-09; not repeatable, sites change)

| Site | Editor | Result |
|---|---|---|
| pastebin.com | `<textarea>` | Worked |
| prosemirror.net (basic example) | ProseMirror | Worked |
| playground.lexical.dev | Lexical | Worked, after the selection fix (before it, fix-all corrupted text) |
| slatejs.org (rich text example) | Slate | Worked, after the `beforeinput` fix (before it, Slate reverted fixes) |
| draftjs.org | Draft.js | Worked |
| quilljs.com, ckeditor.com, tiny.cloud | Quill, CKEditor 5, TinyMCE | No verdict from the live pages (marketing pages, overlays, frames). Covered by the repeatable suite above instead. |
| editorjs.io | Editor.js | No verdict: the script did not find the editor |
| Wikipedia edit page | `<textarea>` | Not testable from the test machine (HTTP 429) |

## Known limitations

| Surface | Status and reason |
|---|---|
| Cross-origin iframes (embedded comment widgets, third-party editors) | Work only if the person grants that frame's origin too. Each frame shows its own overlay. A cross-origin frame was not part of the repeatable suite: **Untested**. |
| Closed shadow roots | Not supported: the field cannot be reached. Open shadow roots work. |
| Google Docs | Not supported (marked unsupported in the site table). Docs renders text to canvas; there is no DOM text to check. |
| Gmail, Outlook (web), Slack | Marked **experimental**. The compose fixture mirrors their structure (contenteditable with `div` lines and non-editable chips), but none were tested signed in. No claim of compatibility. |
| Rich editors not listed above | Unknown. The verified-edit safety net limits harm (it stops and reports when an edit does not land), but an editor that accepts an edit into the DOM and silently drops it from its model later would not be detected. |
| Tabs open before a site is granted | Content scripts are registered for future loads; already-open tabs are injected only via the popup's "enable" action. |
| Very long fields | Each paragraph up to 20,000 characters; at most 60 changed paragraphs per pass. |
| Languages | English (en-US dictionary) only. |
