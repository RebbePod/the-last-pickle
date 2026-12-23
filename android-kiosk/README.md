# The Last Pickle Kiosk for Android

The Last Pickle Kiosk displays a website edge to edge, including the display area alongside a camera cutout. It can run The Last Pickle, a Home Assistant dashboard, or any ordinary HTTP or HTTPS page. It requires Android 11 or later.

## Install and use

Install the APK on the phone, open **The Last Pickle Kiosk**, enter your home URL, and choose **Save and open**. The home page opens each time the browser starts fresh. Use the same URL and hostname to return to the same site session. Android’s Back button or back gesture opens browser controls. You can also hold **Volume Down** to open them. In controls, you can resume, reload, go back in page history, or open a saved page.

- **Saved pages** accepts one URL per line. These are shortcuts in the browser controls.
- **Orientation** supports upright portrait, upside-down portrait, and following the device. Upside-down mode uses Android’s native reverse portrait so the system keyboard rotates along with the page on supported phones.
- **Page load timeout** stops a slow load and offers a retry. It defaults to 30 seconds and can be turned off.
- **Keep screen on** uses Android’s normal timeout by default. Select a duration to keep the screen awake after interaction, or choose **While browsing**. Once the selected duration elapses, Android controls when the display goes to sleep.
- **Camera and microphone** require an HTTPS page with a trusted certificate. Approve the displayed website and the Android permissions when prompted. Leave **Remember for this site** checked to reuse that approval across reloads and app restarts. Use **Forget saved site permissions** in browser controls to reset saved approvals.
- **Logins** use the app’s persistent WebView cookies and site storage. Sign in within The Last Pickle Kiosk. Websites control when their sessions expire and whether a login survives an app restart.

## Settings and diagnostics

Hold **Volume Down** or use Android **Back** to open the menu. **Browser** contains pages, load timeout, pull to refresh, and site permissions. Turn on **Pull to refresh** and save settings to reload by pulling down from the top of a web page. **Display** contains orientation, keep-awake settings, and status bar visibility. **Always hide** hides the Android clock and status icons in both the web page and browser controls. **Hide while browsing** keeps them visible in browser controls. **Device** contains the menu PIN, Home mode, app pinning, and managed kiosk settings.

**Developer** contains a local event log with refresh, copy, and clear controls. Turn on **Detailed logging** for page-load milestones and media permission decisions. The last 100 events stay on the device and exclude URLs, page content, and PINs. **About** shows the app build, Android version, and WebView version.

## Keep the kiosk on The Last Pickle

The configured Home Assistant panel opens full screen automatically. While it is open, the kiosk hides the Android status bar, the Home Assistant sidebar and header, and the panel's outer frame padding.

Set the home URL to The Last Pickle’s HTTPS sidebar page, such as `https://home.example.com/abc123_last_pickle`, then set a PIN for the kiosk menu. The Last Pickle Kiosk keeps browsing on that panel and allows Home Assistant’s sign-in on the same hostname. Use a regular Home Assistant account. For phone-wide confinement, combine this with managed kiosk mode below.

## Protect the browser menu

Open browser controls and choose **Device → Set menu PIN** under **Menu access**. Enter and confirm 6–12 digits. Opening controls now requires the PIN. Unlock controls to change or remove the PIN. Kiosk mode requires the PIN and keeps it active when you turn kiosk mode off.

## Build and install over USB

With JDK 17 and Android SDK Platform 35 installed, run these commands from this directory. Set `ANDROID_HOME` to the SDK path or provide it through a local `local.properties` file.

```sh
./gradlew assembleDebug lintDebug
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

To check a phone setup, open the target website and sign in. Reopen the app and check that the website still recognizes the session. Switch to **Upside down** and focus a text field to check the keyboard. Open the site's camera and microphone features to confirm permissions, and check the keep-awake behavior with the desired screen timeout.

## Leave The Last Pickle Kiosk for normal phone use

Hold **Volume Down**, enter the menu PIN, and choose **Leave** at the top of the menu. This turns off App return and managed kiosk mode if they are active. If The Last Pickle Kiosk is your default Home app, Android opens the Home app picker so you can choose your usual launcher. If Android controls an active screen pin, follow its unpin gesture and unlock prompt.

Managed kiosk mode blocks the Android notification shade and Settings at the system level. App return can redirect after Settings opens. The notification shade remains available in App return mode. [Android lock task mode](https://developer.android.com/work/dpc/dedicated-devices/lock-task-mode)

## Set the Home app with gesture navigation

With the home website configured, hold **Volume Down**, set a PIN under **Device → Menu access**, then choose **Device → Use as Home app**. Choose **The Last Pickle Kiosk** in Android’s Home app picker. The Home gesture now brings you back to your fullscreen page. Android can open The Last Pickle Kiosk as Home after startup. This setup uses Android’s [default Home app setting](https://developer.android.com/reference/android/app/role/RoleManager#ROLE_HOME) and needs no ADB or device-owner enrollment.

This mode protects the kiosk menu and keeps your site as the Home screen. It leaves Android’s Recents, notification shade, and Settings available. To switch back, unlock the menu, select **Device → Change default Home app**, and choose your normal launcher.

## Return to The Last Pickle Kiosk after switching apps

With a menu PIN set, open **Device → App return → Turn on app return**, then enable **Last Pickle App Return** under Android Accessibility. Pair this with **Use as Home app** so the Home gesture also returns to your site. The service reacts to app window changes and does not read on-screen content, typing, or other app data. Android can still show Recents, notifications, and system controls. To redirect from Settings too, enable **Return from Android Settings** in the same card. **Open Android Settings** in the PIN-protected menu turns off App return and opens Settings for maintenance.

To stop it, unlock the kiosk menu and choose **Device → Turn off app return**, or disable **Last Pickle App Return** in Android Accessibility. If Android flags Accessibility as a restricted setting for the installed APK, see [Android’s restricted settings guide](https://support.google.com/android/answer/12623953). This setup uses no ADB. Android’s legacy Device Admin toggle and device-owner enrollment are separate. System-enforced kiosk mode requires device-owner enrollment.

## Open The Last Pickle Kiosk at startup and on wake

Use **Device → Use as Home app** on a dedicated phone. Android then opens The Last Pickle Kiosk as its launcher when it starts and the phone is unlocked. If you want the website to appear directly after a reboot, use Android’s **Security → Screen lock → None**, if available. Android asks for the current credential before changing its screen-lock setting. With **None**, anyone holding the phone can access Android; the kiosk PIN still protects its menu. [Android screen-lock settings](https://support.google.com/android/answer/9079129)

If Android is set to **Swipe**, enable **Device → Startup and wake → Open directly on wake** to skip the swipe screen when The Last Pickle Kiosk is in front. Android PIN, pattern, password, and locked SIM screens continue to require normal authentication.

## Pin The Last Pickle Kiosk without device-owner access

In Android Settings, search for **App pinning** or **Screen pinning**, turn it on, and require your Android screen-lock PIN, pattern, or password before unpinning. Open The Last Pickle Kiosk and choose **Browser controls → Device → Pin this app**, then confirm Android’s prompt. Keep the separate kiosk menu PIN enabled to protect browser settings. Android handles the unpin gesture and screen-lock challenge. Pin again after restarting the phone. [Android screen pinning](https://support.google.com/android/answer/9455138)

## Lock a dedicated phone to The Last Pickle Kiosk

Kiosk mode uses Android’s managed [lock task mode](https://developer.android.com/work/dpc/dedicated-devices/lock-task-mode). The Last Pickle Kiosk becomes the Home app while kiosk mode is on and opens again when Android starts. Home, Overview, notifications, and launching other apps are restricted. Saved pages and approved camera and microphone access still work. File picking is disabled in kiosk mode.

Use an Android phone you own and intend to dedicate to this task. Android requires The Last Pickle Kiosk to be the device owner. For the ADB setup below, the phone must have no Google or other accounts, secondary users, work profiles, or existing device management. If Android rejects provisioning on a previously configured phone, back up its data before resetting it. Skip adding accounts during initial setup. See [Android’s device-owner setup requirements](https://developer.android.com/work/dpc/dedicated-devices/cookbook#development-setup).

1. Enable USB debugging on the phone and authorize your computer. Build and install the non-debuggable local APK, then make The Last Pickle Kiosk the device owner.

   ```sh
   ./gradlew assembleLocalRelease lintLocalRelease
   adb install -r app/build/outputs/apk/localRelease/app-localRelease.apk
   adb shell dpm set-device-owner dev.lastpickle.kiosk/.KioskAdminReceiver
   ```

   The local APK is signed with the same local development key as the debug build so it can update a debug APK built on the same computer and preserve its settings and web sessions.

2. Open The Last Pickle Kiosk, confirm the home URL works, and test any site permissions you need. Open browser controls and choose **Set up kiosk mode**. Use your existing menu PIN or set a new 6–12 digit PIN, then choose **Lock phone**.
3. While locked, use Android **Back** or hold **Volume Down** to ask for the PIN. Test that the PIN opens controls and that **Turn off kiosk mode** restores normal navigation. Disable USB debugging in Android Settings, then turn kiosk mode back on before putting the phone into service.

Turning off kiosk mode restores normal phone navigation and leaves The Last Pickle Kiosk enrolled as the device owner so you can enable kiosk mode again. Keep the admin PIN somewhere safe. If you forget it or need to permanently remove device management, plan for a factory reset using the phone manufacturer’s recovery procedure.

### Enroll without ADB using a QR code

On a compatible phone, Android’s setup wizard can enroll a device owner by QR from a new or factory-reset device. This needs a direct HTTPS download of the signed APK that the phone can reach during setup. Back up an existing phone before considering a reset. Google Play Protect may block locally signed builds during enterprise enrollment on Google-certified phones. Check the [Android Enterprise DPC approval requirements](https://support.google.com/work/android/answer/16694822) before resetting a phone for this route.

1. Host the signed APK at a direct HTTPS download URL. The generated payload must match the exact APK that URL serves.
2. From this directory, generate the enrollment QR using Python 3 and `qrencode`.

   ```sh
   python3 tools/enrollment_payload.py app/build/outputs/apk/localRelease/app-localRelease.apk 'https://your-server.example/last-pickle-kiosk.apk' | qrencode -o countertop-enrollment.png
   ```

3. On the Android setup welcome screen, tap the same spot six times to open the QR scanner. Connect to Wi-Fi when prompted, scan the QR, and follow Android’s management setup. Then open The Last Pickle Kiosk, set the home URL, and choose **Set up kiosk mode**. [Android QR provisioning](https://source.android.com/docs/devices/admin/provision) · [QR setup steps](https://github.com/googlesamples/android-testdpc#qr-code-method)

A supported Android Enterprise management provider can also enroll the phone without ADB and designate The Last Pickle Kiosk as the kiosk app.
