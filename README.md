# The Last Pickle

The Last Pickle is a phone-first restock station for one household. Open it on a phone mounted with its rear camera pointing down, choose a list, and start the camera.

- While the camera is on, scanning runs automatically. It checks for a barcode first, then uses printed text and appearance to identify items held steady in the frame. The review shows a photo from the camera. Enable **Automatic barcode only** in Settings to limit automatic scans to barcode lookup. Confirming a name for an unknown barcode teaches the app that match.
- Review uncertain scans, edit the name or destination, and add or reject the suggestion. **Undo** is available after adding. A short chime is on by default. Voice entry and spoken confirmations are separate opt-ins.
- Slide the store names at the top or swipe across the camera to switch the scan destination. Recognized retailers show their site icon.
- Tap **Photo** to identify the current camera frame by its label and appearance, or tap **Barcode** for a barcode lookup. Use **+** beside the store names to add a store. Named scans use a five-second auto-add delay by default, which you can change in Settings.
- After two minutes without interaction or a scan, the camera sleeps and lets your phone screen turn off. With **Start camera on Scan** enabled, it resumes when you return to the Scan screen after waking the phone. You can also tap the preview or **Wake camera**.
- Open **Settings → Stores** to create, rename, or remove a store. Choose the destination when you review an item.

## Install from the Home Assistant App Store

1. In Home Assistant OS, open **Settings → Apps → App store → ⋮ → Repositories** and add the URL of this GitHub repository.
2. Find **The Last Pickle**, select **Install**, and start it. The local photo model downloads in the background after startup. Barcode and label scanning are available while it downloads.
3. To share one checklist across stores, install [Google Keep Sync](https://github.com/watkins-matt/home-assistant-google-keep-sync) 1.3.0 or later through HACS, select the checklist, and turn off Auto Sort. In The Last Pickle, open **Settings → Connect → Google Keep**, choose **One checklist with store headings**, enter the checklist's `todo.*` entity ID, and select **Connect list**. Home Assistant supplies the app's internal credential.
4. Open Home Assistant over HTTPS on your phone and grant camera access. The app is available through Home Assistant's sidebar.

For a dedicated scanner phone, leave the Home Assistant sidebar panel open. A home-screen shortcut should point to that panel so Home Assistant can renew its Ingress session when the phone wakes.

Scanner preferences such as the auto-add delay, voice entry, and theme are saved by the app and available when you open it on another phone. Existing browser settings are copied over the first time you open the updated app. The selected store is remembered separately on each device.

[App requirements and local installation](last_pickle/DOCS.md)

For a dedicated Android scanner phone, [The Last Pickle Kiosk](android-kiosk/README.md) opens your scanner page fullscreen and supports a PIN-protected menu.

## Run locally

Use Node.js 24 or newer.

```sh
cd last_pickle
ONNXRUNTIME_NODE_INSTALL_CUDA=skip npm ci
npm run setup:vision
npm run build
npm start
```

Open http://localhost:3000 on the same computer. Regular startup starts with empty lists. `npm run preview:household` starts on port 3000 with example items in a separate data file.

`npm run setup:vision` downloads about 156 MB once to `models/clip`. Set `PANTRY_VISION_MODEL_DIR` at setup and runtime to use another location. The [local CLIP model](https://huggingface.co/Xenova/clip-vit-base-patch32) covers common produce and grocery staples. OCR, barcode lookup, and configured Google recognition also work when the local model files are unavailable.

## Use it at home

1. Put the app behind a trusted HTTPS reverse proxy or use a private HTTPS host. A phone browser requires a secure origin for camera access. The server binds to `127.0.0.1` by default. Set `HOST` and `PORT` for your proxy or container, and serve the app at the root of its hostname.
2. Set `PANTRY_ACCESS_KEY` to a strong random household key of at least 16 characters before exposing the app. Give household members the HTTPS link and key. They can open the same lists and check off items on their phones.
3. Open the site on your pantry phone. Add it to the Home Screen from the browser menu if available.

Set `PANTRY_DATA_FILE` to a file on a persistent volume. The default is `data/household.json`. Back up this file to preserve lists and learned barcode names. Run one server process per data file.

## Connect Google Gemini

Open **Settings → Connect → Gemini** and paste a [Google AI Studio API key](https://aistudio.google.com/apikey). The app verifies the key and stores it on the server next to the data file, in a separate private file. You can replace or disconnect it in Settings. You can also set `PANTRY_GEMINI_KEY` directly in the server’s environment to manage it outside the site. The key is never returned by the app API. The default model is [Gemini 3.5 Flash-Lite](https://aistudio.google.com/docs/models/gemini-3.5-flash-lite). To use another available Gemini model that accepts images and structured output, set `PANTRY_GEMINI_MODEL`.

A scan that needs image recognition sends the resized image to Gemini if connected. Local OCR runs in the browser and local visual recognition runs on the app server. The Last Pickle processes images in memory. It stores item names and recognized barcodes after confirmation. For a previously unseen barcode, the app sends only the barcode number to [Open Food Facts](https://world.openfoodfacts.org/). Browser voice entry, when enabled, may send audio to the browser vendor.

## Use on another website

Link to `https://your-pantry.example/?embed=1` for a compact scanner view. For an iframe, add the host page’s HTTPS origin to the server’s comma-separated `PANTRY_FRAME_ORIGINS`, then explicitly allow camera access.

```html
<iframe
  title="The Last Pickle scanner"
  src="https://your-pantry.example/?embed=1"
  allow="camera; microphone"
  width="100%"
  height="740">
</iframe>
```

For a household-key-protected station, host the iframe and parent on the same site so browser session cookies can work. If a browser blocks camera or session access in the iframe, use its **Open The Last Pickle in a new tab** button.

A same-origin web page or a server-side integration can use `GET /api/state` to read lists and `POST /api/items` with `name`, `listId`, and optionally `source` to add items. A protected server returns a session cookie from `POST /api/session` with the household key. Keep that key on the server side of integrations.

## Sync shopping lists with Google Keep

[Google Keep Sync](https://github.com/watkins-matt/home-assistant-google-keep-sync) is a community integration installed through HACS. It uses `gkeepapi` on the Home Assistant server. Select the shared Keep checklists in the integration. In Home Assistant, open **Settings → Devices & services → Google Keep Sync → Entities** to find each list's ID, such as `todo.groceries`.

1. Set `PANTRY_HA_URL` on the app server. Use the address reachable **from that server**. A private `.local` address normally requires hosting The Last Pickle on the home network or using an existing private network connection.
2. Create a Home Assistant long-lived access token for an account with access to the lists. Enter it when connecting the first store in **The Last Pickle → Settings → Connect → Google Keep**. For server-managed installations, set `PANTRY_HA_TOKEN` instead. Web-entered tokens stay on the server in a separate private file beside `PANTRY_DATA_FILE`.
3. Choose **One checklist with store headings** to use one entity for all stores. Name the top-level Keep headings to match the stores in the app. Use **Separate checklists** to connect a different entity to each store.

Connected stores display the open and completed items from Home Assistant and refresh automatically. Check-offs and removals sync to the corresponding list. New items are sent after the 15-second Undo window. Changes made in Keep appear after Google Keep Sync updates Home Assistant. If sync fails, the app shows the last known list and retries.

Choose a destination on **Scan** to add items. To manage stores, open **Settings → Stores**. Use **+** to add a store. Removing a synced store asks you to confirm deletion from Keep.

## Run the whole app on Home Assistant OS

Build a local Home Assistant app archive with `npm run package:ha`. The app opens through Home Assistant's sidebar and uses its Supervisor credential to access the connected to-do lists. [Installation guide](last_pickle/DOCS.md)

For a release, bump the version in the add-on config and npm metadata, add its changelog entry, and push the matching `v` tag. GitHub Actions builds and checks both Docker images, then advances `main` and publishes the GitHub release.
