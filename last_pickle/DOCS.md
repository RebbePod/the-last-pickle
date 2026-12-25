# The Last Pickle

The Last Pickle runs a grocery scanner inside Home Assistant OS. It supports 64-bit x86 and ARM hosts with Home Assistant 2025.10 or newer.

## App Store installation

1. Add this source repository in **Settings → Apps → App store → ⋮ → Repositories**.
2. Install **The Last Pickle** from the new repository, then select **Start** and **Open Web UI**. The local photo model downloads in the background after startup. Barcode and label scanning work while it downloads.
3. For one Google Keep checklist, install [Google Keep Sync](https://github.com/watkins-matt/home-assistant-google-keep-sync) 1.3.0 or later through HACS. Select the checklist and turn off Auto Sort in the integration settings. Copy its `todo.*` entity ID from **Settings → Devices & services → Google Keep Sync → Entities**. In **The Last Pickle → Settings → Connect → Google Keep**, choose **One checklist with store headings**, enter the entity ID, and select **Connect list**.
4. Open **The Last Pickle** from the Home Assistant sidebar on your phone over HTTPS and allow camera access. Keep the sidebar page URL as the kiosk's start page. Home Assistant handles renewal of the app session.

On Home Assistant versions with app kiosk support, The Last Pickle automatically opens full screen. Use the app's sidebar URL for shortcuts so Home Assistant can create a new session when your phone wakes. Regular Home Assistant users can scan and manage shopping items. Changing sync connections, editing stores, and using developer tools require a Home Assistant administrator.

For a local install, copy the `last_pickle` folder into Home Assistant's `local_apps` folder and refresh the App Store. A local app archive can be built by running `npm run package:ha` inside `last_pickle`.

**Scan** starts the camera once the browser allows access. Use the store picker before scanning, or tap the keyboard or photo icon to add an item another way. Under **Settings → Scanning**, you can turn off **Start camera on Scan** or enable **Flashlight at startup**. The flashlight icon controls the light while the camera is running on supported phones.

Hold an item steady to see a suggestion. Local label and image recognition run first. If they can’t name the item and Gemini is configured, the app sends one captured photo to Google. Live fallback requests are at least 12 seconds apart. You can turn off **Detect items without a barcode** in Settings.

Named scans and voice entries show a countdown around **Add item** and auto-add after 10 seconds by default. Tap **Add item** to add immediately, edit the entry to stop the timer, or dismiss the sheet to cancel. Set **Auto-add after** in Settings to any number of seconds, or 0 to turn it off. Every store picker has a **+** button for a new store. Added items still offer Undo.

Connected stores display the open and completed items in Home Assistant. Additions, check-offs, and removals sync both ways. Tap an item's name to edit it; tap its checkbox to mark it done. New items from The Last Pickle are sent after the 15-second Undo window. If you upgraded from a single connection, that connection is linked to **Groceries**. The app uses the built-in Supervisor credential and opens through Home Assistant's authenticated sidebar.

In a shared checklist, a top-level heading with indented items appears as a store in the app, including sections hidden by an earlier app version. If an existing single connection already has store sections, the app detects the shared layout on upgrade. New scans go underneath the selected store heading, which the app creates when needed. Ungrouped items appear in Groceries, or in the first store if Groceries is removed. Use **Settings → Stores → +** to add a store. **Separate checklists** remains available for existing per-store connections. Switching layouts leaves items in their original checklists.

Change `keep_sync_interval_minutes` under **Settings → Apps → The Last Pickle → Configuration** to set how often the app requests updates for the shared checklist. The default is **1 minute**, and **0** uses the Google Keep Sync integration's own polling schedule. This setting governs incoming changes from Keep. New items still sync after the Undo window, and check-offs and removals are sent separately. Standalone installations can set `PANTRY_KEEP_SYNC_MINUTES`.

Opening the app refreshes every connected checklist and discovers store sections from the latest Keep data. Select **Refresh lists** beside the store picker to repeat the check and retry queued changes. The app reports any changes still waiting and also refreshes after sending a change to Home Assistant. New items remain queued until their Undo window ends. A separate Keep checklist must be selected in Google Keep Sync and connected in The Last Pickle to appear in the app.

Drag an item's grip up or down to reorder it within **To buy** or **Picked up**. You can also focus the grip and press Up or Down. Reordering connected lists requires Google Keep Sync 1.3.0 or later with Auto Sort off. Items keep their existing Google Keep heading.

For a synced store, the trash button offers **Delete from Keep**. Confirming this removes its heading and indented items from the shared checklist. The app keeps the other sections and ungrouped items. A store without a synced heading can be removed locally and brought back by adding its name again.

Removing a heading in Keep removes that store from the picker on the next refresh. If it had unsent items, add the store again by name to recover those items locally.

The Gemini key is saved in the app's Home Assistant configuration folder. Keep that folder when reinstalling the same app, or restore it from a Home Assistant backup. Home Assistant supplies a fresh Supervisor credential when the app starts. Standalone installations can keep the Gemini key and Home Assistant token by reusing their existing data path or setting `PANTRY_SECRETS_FILE` to a persistent private path prefix.

Barcode images and OCR stay in the browser. Local appearance recognition runs on Home Assistant. The model uses about 156 MB of app storage, persists across app restarts, and can be disabled with the `local_photo_recognition` app option. Previously unseen barcode numbers go to Open Food Facts. Google Gemini is optional.
