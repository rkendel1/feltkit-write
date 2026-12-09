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

## The Chrome side panel

FeltKit generates the extension from this app's frontend:

```bash
npx feltkit target:browser-extension --surface sidepanel --instance http://localhost:3000
```

It writes `dist/extension` and a Web Store zip, and verifies the manifest itself:
- Manifest V3;
- permissions `storage` and `sidePanel`;
- the one instance origin as its only host permission;
- `script-src 'self'`;
- no content scripts.

To load it: chrome://extensions → Developer mode → Load unpacked → `dist/extension`. The panel talks to the
FeltKit instance you run (`feltkit dev` or `feltkit start`); without `--instance`, it asks for the address.

The side panel is the app itself: paste or type text there. It does **not** underline text inside other web pages'
editors. See [ARCHITECTURE.md](ARCHITECTURE.md#what-this-version-does-not-do).
