# The Last Pickle

The Last Pickle runs a grocery scanner inside Home Assistant OS. It supports 64-bit x86 and ARM hosts with Home Assistant 2025.10 or newer.

## App Store installation

1. Add this source repository in **Settings → Apps → App store → ⋮ → Repositories**.
2. Install **The Last Pickle** from the new repository, then select **Start** and **Open Web UI**. The local photo model downloads in the background after startup. Barcode and label scanning work while it downloads.
3. For Google Keep, install [Google Keep Sync](https://github.com/watkins-matt/home-assistant-google-keep-sync) through HACS and sync your checklist. Copy its `todo.*` entity ID from **Settings → Devices & services → Google Keep Sync → Entities**. Enter it in **The Last Pickle → Settings → Google Keep via Home Assistant**, then select **Connect list**. You can also prefill the ID in the app's **Configuration** tab.
4. Open Home Assistant over HTTPS on your phone and allow camera access. If the companion app or sidebar frame does not offer it, select the app's open-in-new-tab button in your browser.

For a local install, copy the `last_pickle` folder into Home Assistant's `local_apps` folder and refresh the App Store. A local app archive can be built by running `npm run package:ha` inside `last_pickle`.

On supported phones, tap the flashlight icon in the live scanner to toggle the light. To start with it on, enable **Turn flashlight on when camera starts** under **Settings → Camera and sound** on that phone.

New items are sent after the 15-second Undo window. Existing items can be checked off in Google Keep or Home Assistant. The app opens through Home Assistant's authenticated sidebar and publishes no host port. The Supervisor credential stays inside the app. It only uses the Home Assistant Core API to read and add to to-do lists.

Barcode images and OCR stay in the browser. Local appearance recognition runs on Home Assistant. The model uses about 156 MB of app storage, persists across app restarts, and can be disabled with the `local_photo_recognition` app option. Previously unseen barcode numbers go to Open Food Facts. Google Gemini is optional.
