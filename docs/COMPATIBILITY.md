# Compatibility

"Works" below means a browser test or a recorded browser run showed it. "Works" for a rich editor means:
underlines aligned with the words, "Fix clear errors" applied three fixes, and text typed **after** the
fix kept it. That last check proves the editor's own model accepted the edit, not just the DOM.

All runs: Chromium 158 (Playwright's build, headless), Linux, 4 vCPU Intel Xeon 2.1 GHz, 16 GB, no GPU.
Run date 2026-12-09.

## Browser

| Browser | Status |
|---|---|
| Chromium / Chrome ≥ 116 (MV3, offscreen documents) | Tested (Chromium 158 only). |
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

## Real websites (recorded runs, 2026-12-09)

| Site | Editor | Result |
|---|---|---|
| pastebin.com | `<textarea>` | Works |
| prosemirror.net (basic example) | ProseMirror | Works |
| playground.lexical.dev | Lexical | Works (after the selection fix: before it, fix-all corrupted text) |
| slatejs.org (rich text example) | Slate | Works (after the `beforeinput` fix: before it, Slate reverted fixes) |
| draftjs.org | Draft.js | Works |
| tiny.cloud | TinyMCE (in an iframe) | **Not checked**: content scripts run in the top frame only |
| ckeditor.com demo | CKEditor 5 | **No verdict**: the test script did not focus the editor |
| quilljs.com | Quill | **No verdict**: the homepage editor is covered by an embedded frame |
| editorjs.io | Editor.js | **No verdict**: editor not found by the script |
| Wikipedia edit page | `<textarea>` | **Not testable from the test machine** (HTTP 429) |

These runs used the test build (all sites granted). They are recorded, not yet a repeatable test file.

## Known limitations

| Surface | Status and reason |
|---|---|
| Cross-origin iframes (TinyMCE, many email/CMS editors, embedded comment widgets) | Not supported. The content script is registered with `allFrames: false`; enabling frames needs per-frame overlays and per-origin permission decisions. |
| Closed shadow roots | Not supported: the field cannot be reached. Open shadow roots work. |
| Google Docs | Not supported (marked unsupported in the site table). Docs renders text to canvas; there is no DOM text to check. |
| Gmail, Outlook (web), Slack | Marked **experimental**. The compose fixture mirrors their structure (contenteditable with `div` lines and non-editable chips), but none were tested signed in. No claim of compatibility. |
| Rich editors not listed above | Unknown. The verified-edit safety net limits harm (it stops and reports when an edit does not land), but an editor that accepts an edit into the DOM and silently drops it from its model later would not be detected. |
| Tabs open before a site is granted | Content scripts are registered for future loads; already-open tabs are injected only via the popup's "enable" action. |
| Very long fields | Each paragraph up to 20,000 characters; at most 60 changed paragraphs per pass. |
| Languages | English (en-US dictionary) only. |
