# Installing FeltKit Write

FeltKit Write is not published in any extension store. You build it and load it unpacked.

## Requirements

- Chromium or Google Chrome 116 or later (tested: Chromium 158 on Linux). Edge and Brave are not tested.
- Node.js 24 or later and npm, to build.
- About 50 MB of disk for the extension. An optional local model adds 200–850 MB in the browser's storage.

## Build

```bash
npm install
```

```bash
npm run build
```

The build writes `apps/extension/dist`. It packages the model libraries and fails if any of them differs from
the hash in `apps/extension/model-libs.lock.json`. On the first build they are downloaded once into
`apps/extension/vendor`. Later builds use that copy and need no network access for code.

## Load the extension

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and choose `apps/extension/dist`.
3. Pin FeltKit Write to the toolbar if you like.

At install the extension has no access to any website.

## Turn it on for a site

1. Open the site where you write (for example your mail or CMS).
2. Click the FeltKit Write toolbar icon, then **Enable on _site name_**. Chrome asks for access to that one site.
3. Type in a text field. Underlines appear on likely mistakes. Click one to see the suggestion and accept or
   dismiss it. Nothing changes in your text unless you click.

You can pause a site from the same popup, or turn it off everywhere with the **Writing assistant** switch in the popup (**Check my writing on websites I allow** in Settings).

## Your dictionary and profile

- **Add to dictionary** on any spelling card keeps the word in your profile. The profile is stored in the
  extension's local storage and survives browser restarts.
- **Settings → Writing profile → My dictionary** lists those words; you can edit them there. **Also accept
  words from** chooses the built-in vocabularies (business, technical, informal), all on by default.
- **Export** and **Import…** in the same section save your profile (preferences, dictionary, vocabularies) as
  a JSON file and load one, for example on another computer. The profile never contains your writing.

## Optional: a local AI model

AI is **off** by default. Every check and the "Fix grammar" and "Make concise" rewrites work without it.

1. Open **Settings → Local AI (optional)** and turn on **Use a local model for rewriting**.
2. The page shows what your device supports. WebGPU is required. Without it, loading is refused and the reason
   is shown.
3. Choose a model and click **Download**. A dialog names the size and the host (huggingface.co). Weights are
   data, stored in the browser's cache, and the model runs entirely on your device.
4. After the first download, the model loads from the cache without network access.

Expect usable speed only with a real GPU. With a software WebGPU adapter (no GPU, or a blocked GPU), the
device is labeled "software" and rewriting is too slow to use. See [RESULTS.md](RESULTS.md) for measured
numbers.

To free memory use **Unload**; to remove a downloaded model use **Delete** in the same section. To remove everything: uninstall the extension. Chrome deletes
its storage, settings and cached models.
