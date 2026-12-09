# Install

## The app

```bash
npm install
```

```bash
npx feltkit build
```

```bash
npx feltkit start
```

Node ≥ 26. State lives in one FeltDB instance per environment (`.feltkit/<environment>/state`).
Production deployment is FeltKit's (`npx feltkit deploy`); it has not been done for this app.

## The Chrome extension

FeltKit generates the extension from this app's frontend and `extension/page.ts`:

```bash
npx feltkit target:browser-extension --surface sidepanel --instance http://localhost:3000
```

It writes `dist/extension` and a Web Store zip (`dist/` is build output and not in git). It also verifies the
manifest itself:
- Manifest V3;
- permissions `storage`, `sidePanel`, `scripting` and `activeTab`;
- the instance origin as the only host permission granted at install;
- other sites only as optional host permissions, which Chrome asks for one at a time;
- `script-src 'self'`;
- no static content scripts.

To load it: chrome://extensions → Developer mode → Load unpacked → `dist/extension`. The panel talks to the
FeltKit instance you run (`feltkit dev` or `feltkit start`); without `--instance`, it asks for the address.

Sign in in the side panel first. Then, on the page where you write (say Gmail), open the panel and press
**Check my writing on mail.google.com**. Chrome asks for that site. After you allow it, the fields there get
underlines. "Allowed sites" in the panel lists them; Remove withdraws the permission, and the page script stops
running there.

In-page checking needs FeltKit's page scripts, which are not in a FeltKit release yet. With FeltKit 0.6.1,
the same command builds the side panel only.

## The browser test

```bash
npx feltkit dev
```

```bash
npm run extension && npm run e2e
```

The test serves a local page on port 4100, loads `dist/extension` in Playwright's Chromium (a copy with the test
page pre-granted, because automation cannot press Chrome's permission prompt), and checks underlines, Apply and
Add to dictionary.
