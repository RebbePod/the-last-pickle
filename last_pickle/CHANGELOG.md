# 0.1.37

- Choose the front-facing camera in Scan settings. The choice is saved on each device.
- Drag shopping items to reorder them and sync the new order to Google Keep when Auto Sort is off.
- Remove the add-on's upside-down display setting.

# 0.1.36

- Fill the Home Assistant kiosk panel to the screen edges, including the area around the camera cutout.

# 0.1.35

- Open full screen automatically from the Home Assistant sidebar.
- Include the Android kiosk companion, which can restrict browsing to The Last Pickle when its menu PIN is set.

# 0.1.34

- Add full-screen mode and session recovery through the Home Assistant sidebar. Let regular Home Assistant users scan and manage shopping items.
- Make Settings a page with persistent bottom navigation.
- Use a neutral charcoal palette for the dark theme.

# 0.1.33

- Search and edit the saved barcode catalog, delete one or several entries, or clear the catalog.
- Show sync queue details, request timings, and filterable activity logs in Developer tools.
- Show the selected store's logo in Add item and improve visibility in the camera and shopping list.

# 0.1.32

- Tap the version in Settings to reveal developer diagnostics, recent app activity, and controls to clear the saved barcode catalog or Walmart links.

# 0.1.31

- Search Walmart by brand and product name, and remember detected brands across syncs and restarts.

# 0.1.30

- Save raw barcodes on the server as soon as they are scanned, even before adding an item.
- Remember Walmart product links and send all matched, unchecked items to Walmart in one cart link with reviewed quantities.

# 0.1.29

- Send sharp, steady photos to Gemini immediately when no barcode is found, and show recognition results as they arrive.
- Shorten barcode lookup delays and fall back to photo recognition when a product lookup stalls.

# 0.1.28

- Give the microphone its own colors and let voice entry take over while a scan is checking with Gemini.
- Sync empty stores as headings in the shared Google Keep checklist.
- Move the Add store button to the right end of the camera store strip.

# 0.1.27

- Look up logos for new stores through Wikidata. In Edit store, upload a logo, choose the default icon, or switch back to automatic lookup.
- Add a device-specific setting to flip the app upside down.

# 0.1.26

- Use a muted fill and outline for active flashlight and sound buttons, with clear icons in both themes.
- Check camera frames more often and automatically submit a photo as soon as the view is steady and sharp.

# 0.1.25

- Put Barcode to the left of Photo, with keyboard and voice entry on the same bottom row.
- Stack flashlight and sound controls along the right edge and integrate Add store into the top-left corner of the store strip.

# 0.1.24

- Let the camera preview show through the store strip with a soft blur.
- Show one store logo in the Shopping list selector, with a storefront icon as a fallback.

# 0.1.23

- Organize Settings into Scan, Audio, Stores, Connect, and Theme tabs.
- Save scanner preferences on the server so the auto-add delay, voice entry, and other settings carry over to a fresh browser. Import existing browser preferences and keep each device's selected store separate.

# 0.1.22

- Widen the swipeable store strip and move the add-store button out of it.
- Group sound with the flashlight, put manual entry on the right, and lower the scan buttons. Keep the icon buttons circular.
- Pull prebuilt Home Assistant images for amd64 and arm64.

# 0.1.21

- Use Home Assistant sign-in for the add-on and retry automatically while its Ingress session renews.
- Resume the camera when the phone returns to Scan with **Start camera on Scan** enabled.
- Let a tap on the preview wake the idle camera.

# 0.1.20

- Add stores directly with the **+** beside the scan destination. Hide the swipe tip after a few seconds.
- Use **Photo** or **Barcode** for a manual scan. Automatic scanning continues while the camera is on.
- Move the flashlight onto the preview and put the automatic barcode-only option in Settings.

# 0.1.19

- Center the active store in a swipeable selector and move scanner controls below the preview. Show logos for recognized retailers.
- Use **Focus & rescan** to retry without stopping the camera. Request autofocus when supported.
- Show a scan result as soon as a local recognizer finds a name. Shorten the default auto-add delay to five seconds.
- Put the camera to sleep after two idle minutes and let the phone's screen timeout take over. Tap **Wake camera** to resume.

# 0.1.18

- Swipe across the live camera or tap a store in the scrolling row to switch the scan destination.
- Detect items automatically while the camera is on and show a captured photo in the review. Barcode only replaces photo upload.
- Rename stores in Settings, including store headings in a shared Google Keep checklist. Remove brand routing and store website links.
- Keep the store form above the phone keyboard and show the auto-add countdown ring separately from the button's focus outline.

# 0.1.17

- Make the auto-add countdown ring move evenly around the Add item button using an SVG perimeter path.

# 0.1.16

- Tap an item's name to edit its name and quantity. Only the checkbox marks an item done.
- Enter any number of seconds for auto-add, or 0 to turn it off.
- Use the same store picker everywhere, with more room on phones and an always-visible + button for new stores.
- Sync item edits to Home Assistant.

# 0.1.15

- Show the auto-add countdown around the entire Add item button and default to 10 seconds.
- Open the quantity picker on the first tap. Choose or create a store from the entry sheet.
- Refresh the dark palette and show the app icon, name, and version in Settings.

# 0.1.14

- Suggest names for non-barcode items held steady in the live camera. Use Gemini as a fallback when local recognition cannot name the item and Gemini is configured.
- Auto-add named scans and voice entries after a configurable delay. Editing cancels the countdown. Undo remains available after adding.

# 0.1.13

- Share one System, Light, or Dark theme across Scan and Lists. Move Settings to the bottom bar and add a quick chime toggle beside photo upload.
- Append an optional quantity, size, or custom detail to a list item.
- Review and edit voice entries before adding them. Focus the name field when the entry sheet opens.

# 0.1.12

- Open to a full-screen scanner on phones. Start the camera automatically after permission is granted, and select the destination store on the Scan screen.
- Add recognized barcodes immediately with Undo. Review photos and labels in a compact sheet.
- Put store management and integrations in Settings.
- Split server responsibilities into modules and reuse recent Gemini results for identical photos.

# 0.1.11

- Remove a synced store from the app picker when its heading is removed from Google Keep.
- Preserve unsent items locally without recreating a deleted heading in Keep.

# 0.1.10

- Show every store section in the connected Keep checklist, including sections hidden by older versions.
- Require explicit confirmation to delete a synced store from Keep.

# 0.1.9

- Refresh all connected checklists when opening the app so existing Keep store sections are discovered from a fresh snapshot.

# 0.1.8

- **Refresh lists** now retries pending writes that have finished their Undo window and reports writes that are still pending.
- A failed Keep refresh no longer stops reconciliation with Home Assistant or prevents the app from attempting pending writes.

# 0.1.7

- Add a **Refresh lists** button to pull the latest connected lists on demand.
- Refresh after synced changes while preserving the Undo window for new items.
- Choose whether to remove a store from the app only or also delete its heading and items from the shared Keep checklist.

# 0.1.6

- Restore store sections found in Keep that older versions hid in the app.
- Configure how often The Last Pickle requests changes from Keep. The default is one minute. Check-offs and removals still sync to Keep as they happen.

# 0.1.5

- Detect store sections on an existing single Google Keep connection and show them as separate stores in the app.
- Preserve pending edits when switching the same checklist to shared mode.

# 0.1.4

- Connect one Google Keep checklist and group scans under store headings. Requires Google Keep Sync 1.3.0 or later with Auto Sort off.
- Add or remove stores in the app. Re-add a store by name to restore it.
- Keep the Gemini key across reinstalls that retain the Home Assistant app configuration folder. Home Assistant supplies the app with its Supervisor credential at startup.
