# The Last Pickle

The Last Pickle runs a grocery scanner inside Home Assistant OS. It supports 64-bit x86 and ARM hosts with Home Assistant 2025.10 or newer.

## App Store installation

1. Add this source repository in **Settings → Apps → App store → ⋮ → Repositories**.
2. Install **The Last Pickle** from the new repository, then select **Start** and **Open Web UI**. The local photo model downloads in the background after startup. Barcode and label scanning work while it downloads.
3. For Google Keep, install [Google Keep Sync](https://github.com/watkins-matt/home-assistant-google-keep-sync) through HACS and select your checklists. Copy each `todo.*` entity ID from **Settings → Devices & services → Google Keep Sync → Entities**. In **The Last Pickle → Settings → Google Keep via Home Assistant**, choose a **Store list**, enter its entity ID, then select **Connect list**. Repeat for the other stores. You can add stores with the **+** button beside **Shopping list**.
4. Open Home Assistant over HTTPS on your phone and allow camera access. If the companion app or sidebar frame does not offer it, select the app's open-in-new-tab button in your browser.

For a local install, copy the `last_pickle` folder into Home Assistant's `local_apps` folder and refresh the App Store. A local app archive can be built by running `npm run package:ha` inside `last_pickle`.

On supported phones, tap the flashlight icon in the live scanner to toggle the light. To start with it on, enable **Turn flashlight on when camera starts** under **Settings → Camera and sound** on that phone.

Connected stores display the open and completed items in Home Assistant. Additions, check-offs, and removals sync both ways. New items from The Last Pickle are sent after the 15-second Undo window. If you upgraded from a single connection, that connection is linked to **Groceries**. The app uses the built-in Supervisor credential and opens through Home Assistant's authenticated sidebar.

Barcode images and OCR stay in the browser. Local appearance recognition runs on Home Assistant. The model uses about 156 MB of app storage, persists across app restarts, and can be disabled with the `local_photo_recognition` app option. Previously unseen barcode numbers go to Open Food Facts. Google Gemini is optional.
