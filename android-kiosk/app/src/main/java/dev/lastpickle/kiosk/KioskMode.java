package dev.lastpickle.kiosk;

import android.app.ActivityManager;
import android.app.AlertDialog;
import android.app.KeyguardManager;
import android.app.admin.DevicePolicyManager;
import android.app.role.RoleManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.UserManager;
import android.provider.Settings;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.text.InputFilter;
import android.text.InputType;
import android.util.Base64;
import android.util.Log;
import android.view.WindowManager;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.Toast;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyStore;
import java.security.MessageDigest;
import javax.crypto.KeyGenerator;
import javax.crypto.Mac;
import javax.crypto.SecretKey;

// Persist the PIN retry limit and mode changes before returning to the user.
@android.annotation.SuppressLint("ApplySharedPref")
final class KioskMode {
    static final int HOME_ROLE_REQUEST = 3;
    private static final String KEY_ALIAS = "countertop_kiosk_pin";
    private static final String[] RESTRICTIONS = {
            UserManager.DISALLOW_SAFE_BOOT, UserManager.DISALLOW_ADD_USER,
            UserManager.DISALLOW_FACTORY_RESET, UserManager.DISALLOW_CREATE_WINDOWS
    };

    private final BrowserActivity activity;
    private final DevicePolicyManager policy;
    private final ComponentName admin;
    private final ComponentName homeActivity;
    private final SharedPreferences state;
    private AlertDialog pinDialog;
    private AlertDialog exitDialog;

    KioskMode(BrowserActivity activity) {
        this.activity = activity;
        policy = activity.getSystemService(DevicePolicyManager.class);
        admin = new ComponentName(activity, KioskAdminReceiver.class);
        homeActivity = new ComponentName(activity.getPackageName(), activity.getPackageName() + ".KioskHome");
        state = activity.getSharedPreferences("kiosk", Context.MODE_PRIVATE);
    }

    boolean isOwner() {
        return policy != null && policy.isDeviceOwnerApp(activity.getPackageName());
    }

    boolean enabled() {
        return isOwner() && state.getBoolean("enabled", false);
    }

    boolean isScreenPinned() {
        return activity.getSystemService(ActivityManager.class).getLockTaskModeState()
                == ActivityManager.LOCK_TASK_MODE_PINNED;
    }

    boolean isDefaultHome() {
        RoleManager roles = activity.getSystemService(RoleManager.class);
        return roles.isRoleAvailable(RoleManager.ROLE_HOME) && roles.isRoleHeld(RoleManager.ROLE_HOME);
    }

    void requestHomeMode() {
        RoleManager roles = activity.getSystemService(RoleManager.class);
        if (enabled() || isScreenPinned() || isDefaultHome()) return;
        if (!roles.isRoleAvailable(RoleManager.ROLE_HOME)) {
            toast("This phone does not offer a default Home app setting.");
            return;
        }
        if (!hasPin()) {
            toast("Set a menu PIN under Menu access first.");
            return;
        }
        new AlertDialog.Builder(activity)
                .setTitle("Use The Last Pickle Kiosk as Home?")
                .setMessage("The Home gesture will return to The Last Pickle Kiosk. Android Settings, notifications, and Recents stay available.")
                .setNegativeButton("Cancel", null)
                .setPositiveButton("Choose Home app", (dialog, button) -> {
                    setHomeActivityAvailable(true);
                    activity.startActivityForResult(roles.createRequestRoleIntent(RoleManager.ROLE_HOME),
                            HOME_ROLE_REQUEST);
                })
                .show();
    }

    void onHomeRoleResult() {
        if (isDefaultHome()) {
            state.edit().putBoolean("standalone_home", true).apply();
            activity.diagnostics().record("The Last Pickle Kiosk selected as default Home");
            activity.closeControls();
            activity.startActivity(new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        } else if (!enabled()) {
            state.edit().remove("standalone_home").apply();
            setHomeActivityAvailable(false);
        }
    }

    void openHomeSettings() {
        activity.startActivity(new Intent(Settings.ACTION_HOME_SETTINGS));
    }

    void requestScreenPinning() {
        if (enabled() || isScreenPinned()) return;
        KeyguardManager keyguard = activity.getSystemService(KeyguardManager.class);
        if (!keyguard.isDeviceSecure()) {
            new AlertDialog.Builder(activity)
                    .setTitle("Set an Android screen lock")
                    .setMessage("In Android Settings, set a screen lock and turn on App pinning. Require the screen lock when unpinning.")
                    .setNegativeButton("Cancel", null)
                    .setPositiveButton("Security settings", (dialog, button) ->
                            activity.startActivity(new Intent(Settings.ACTION_SECURITY_SETTINGS)))
                    .show();
            return;
        }
        new AlertDialog.Builder(activity)
                .setTitle("Pin The Last Pickle Kiosk?")
                .setMessage("In Android Settings, enable App pinning and require your Android PIN, pattern, or password to unpin. Android controls how you exit a pinned app.")
                .setNegativeButton("Cancel", null)
                .setNeutralButton("Security settings", (dialog, button) ->
                        activity.startActivity(new Intent(Settings.ACTION_SECURITY_SETTINGS)))
                .setPositiveButton("Pin app", (dialog, button) -> {
                    activity.closeControls();
                    activity.diagnostics().record("Requested Android screen pinning");
                    activity.startLockTask();
                })
                .show();
    }

    void requestAppReturn() {
        if (!hasPin()) {
            toast("Set a menu PIN under Menu access first.");
            return;
        }
        new AlertDialog.Builder(activity)
                .setTitle("Return after app switches?")
                .setMessage("The Last Pickle Kiosk uses Android Accessibility to detect when you open another app and bring your site back. It does not read screen content or typing. Use the PIN-protected kiosk menu to turn it off or open Android Settings for maintenance.")
                .setNegativeButton("Cancel", null)
                .setPositiveButton("Turn on", (dialog, button) -> {
                    AppReturnService.setRequested(activity, true);
                    activity.diagnostics().record("App return enabled in The Last Pickle Kiosk");
                    activity.closeControls();
                    if (!AppReturnService.isAllowed(activity)) openAccessibilitySettings();
                })
                .show();
    }

    void openAccessibilitySettings() {
        activity.startActivity(new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS));
    }

    void openSettingsForMaintenance() {
        turnOffAppReturn();
        activity.startActivity(new Intent(Settings.ACTION_SETTINGS));
    }

    void turnOffAppReturn() {
        AppReturnService.setRequested(activity, false);
        activity.diagnostics().record("App return turned off");
        activity.closeControls();
    }

    boolean opensOnWake() {
        return state.getBoolean("open_on_wake", false);
    }

    boolean hasSecureScreenLock() {
        return activity.getSystemService(KeyguardManager.class).isKeyguardSecure();
    }

    void setOpensOnWake(boolean enabled) {
        state.edit().putBoolean("open_on_wake", enabled).apply();
        activity.diagnostics().record(enabled ? "Open on wake enabled" : "Open on wake disabled");
    }

    void dismissSwipeScreen() {
        if (!opensOnWake() || (!enabled() && !isDefaultHome())
                || activity.isFinishing() || activity.isDestroyed()) return;

        KeyguardManager keyguard = activity.getSystemService(KeyguardManager.class);
        if (!keyguard.isKeyguardLocked() || keyguard.isKeyguardSecure() || keyguard.isDeviceLocked()) return;
        keyguard.requestDismissKeyguard(activity, new KeyguardManager.KeyguardDismissCallback() {
            @Override
            public void onDismissSucceeded() {
                activity.diagnostics().trace("Android dismissed the swipe screen");
            }

            @Override
            public void onDismissError() {
                activity.diagnostics().trace("Swipe screen dismissal unavailable");
            }
        });
    }

    void openScreenLockSettings() {
        activity.startActivity(new Intent(Settings.ACTION_SECURITY_SETTINGS));
    }

    void startIfEnabled() {
        if (!enabled() || !policy.isLockTaskPermitted(activity.getPackageName())
                || activity.getSystemService(KeyguardManager.class).isKeyguardLocked()) return;
        ActivityManager manager = activity.getSystemService(ActivityManager.class);
        if (manager.getLockTaskModeState() == ActivityManager.LOCK_TASK_MODE_NONE) {
            activity.startLockTask();
        }
    }

    private boolean hasPin() {
        return state.contains("pin");
    }

    boolean requiresPin() {
        return hasPin() || enabled();
    }

    void requestEnable() {
        if (!isOwner() || enabled()) return;
        if (!hasPin()) {
            requestNewPin(true);
            return;
        }
        exitDialog = new AlertDialog.Builder(activity)
                .setTitle("Lock this phone to The Last Pickle Kiosk?")
                .setMessage("Use your current menu PIN to open controls and exit kiosk mode.")
                .setNegativeButton("Cancel", null)
                .setPositiveButton("Lock phone", (dialog, button) -> enable())
                .create();
        exitDialog.setOnDismissListener(dialog -> exitDialog = null);
        exitDialog.show();
    }

    void requestNewPin(boolean enableKiosk) {
        EditText pin = pinField("Menu PIN");
        EditText confirmation = pinField("Confirm PIN");
        showPinDialog(hasPin() ? "Change menu PIN" : "Set a menu PIN",
                "Use 6 to 12 digits. You’ll need this PIN to open the browser controls.",
                enableKiosk ? "Lock phone" : "Save PIN", pin, confirmation, () -> {
                    String value = pin.getText().toString();
                    if (!value.matches("[0-9]{6,12}")) {
                        pin.setError("Enter 6 to 12 digits.");
                        return false;
                    }
                    if (!value.contentEquals(confirmation.getText())) {
                        confirmation.setError("The PINs do not match.");
                        return false;
                    }
                    if (!savePin(value)) return false;
                    if (enableKiosk) enable();
                    activity.closeControls();
                    return true;
                });
    }

    void requestRemovePin() {
        if (enabled() || isDefaultHome() || AppReturnService.isRequested(activity)) return;
        exitDialog = new AlertDialog.Builder(activity)
                .setTitle("Remove menu PIN?")
                .setMessage("Anyone using The Last Pickle Kiosk will be able to open its browser controls.")
                .setNegativeButton("Cancel", null)
                .setPositiveButton("Remove PIN", (dialog, button) -> {
                    state.edit().remove("pin").remove("attempts").remove("retry_after").apply();
                    activity.closeControls();
                })
                .create();
        exitDialog.setOnDismissListener(dialog -> exitDialog = null);
        exitDialog.show();
    }

    private boolean savePin(String pin) {
        try {
            String encoded = Base64.encodeToString(pinCode(pin, true), Base64.NO_WRAP);
            if (state.edit().putString("pin", encoded).remove("attempts").remove("retry_after").commit()) {
                return true;
            }
        } catch (GeneralSecurityException | java.io.IOException error) {
            Log.e("LastPickleKiosk", "Could not save the menu PIN", error);
        }
        toast("The menu PIN could not be saved.");
        return false;
    }

    void authenticate(Runnable onSuccess) {
        if (!requiresPin()) {
            onSuccess.run();
            return;
        }
        EditText pin = pinField("Menu PIN");
        showPinDialog("Unlock browser controls", null, "Unlock controls", pin, null, () -> {
            long remaining = state.getLong("retry_after", 0) - System.currentTimeMillis();
            if (remaining > 0) {
                pin.setError("Try again in " + ((remaining + 999) / 1000) + " seconds.");
                return false;
            }
            try {
                byte[] expected = Base64.decode(state.getString("pin", ""), Base64.NO_WRAP);
                if (MessageDigest.isEqual(expected, pinCode(pin.getText().toString(), false))) {
                    state.edit().remove("attempts").remove("retry_after").apply();
                    activity.getWindow().getDecorView().post(onSuccess);
                    return true;
                }
            } catch (GeneralSecurityException | java.io.IOException | IllegalArgumentException error) {
                Log.e("LastPickleKiosk", "Could not verify the admin PIN", error);
                pin.setError("The admin PIN could not be verified.");
                return false;
            }
            int attempts = Math.min(20, state.getInt("attempts", 0) + 1);
            long delay = attempts < 5 ? 0 : Math.min(300_000L, 30_000L << Math.min(4, attempts - 5));
            state.edit().putInt("attempts", attempts)
                    .putLong("retry_after", System.currentTimeMillis() + delay).commit();
            pin.setText("");
            pin.setError(delay == 0 ? "Incorrect PIN." : "Try again in " + delay / 1000 + " seconds.");
            return false;
        });
    }

    void requestLeave() {
        boolean chooseLauncher = isDefaultHome() && (!enabled() || state.getBoolean("standalone_home", false));
        String message = chooseLauncher
                ? "Protection will turn off. Choose your usual Home app in Android Settings to return to your normal launcher."
                : "Turn off The Last Pickle Kiosk’s active protection and return to normal Android use.";
        exitDialog = new AlertDialog.Builder(activity)
                .setTitle("Leave The Last Pickle Kiosk?")
                .setMessage(message)
                .setNegativeButton("Cancel", null)
                .setPositiveButton("Leave", (dialog, button) -> leaveKiosk())
                .create();
        exitDialog.setOnDismissListener(dialog -> exitDialog = null);
        exitDialog.show();
    }

    private void leaveKiosk() {
        AppReturnService.setRequested(activity, false);
        if (enabled()) {
            stopManagedKiosk();
        } else if (isScreenPinned()) {
            tryStopLockTask();
            activity.getWindow().getDecorView().postDelayed(() -> {
                if (isScreenPinned()) {
                    toast("Use Android’s unpin gesture to leave the pinned app.");
                } else if (!activity.getSystemService(KeyguardManager.class).isDeviceLocked()) {
                    leaveBrowser();
                }
            }, 250L);
            return;
        }
        leaveBrowser();
    }

    private void leaveBrowser() {
        activity.closeControls();
        activity.diagnostics().record("Left The Last Pickle Kiosk from the menu");
        if (isDefaultHome()) {
            openHomeSettings();
        } else {
            activity.moveTaskToBack(true);
        }
    }

    private void tryStopLockTask() {
        try {
            activity.stopLockTask();
        } catch (SecurityException error) {
            // Android may require the original task or the system gesture to exit.
            activity.diagnostics().trace("Android requires its own lock-task exit");
        }
    }

    private void stopManagedKiosk() {
        if (activity.getSystemService(ActivityManager.class).getLockTaskModeState()
                == ActivityManager.LOCK_TASK_MODE_LOCKED) tryStopLockTask();
        clearPolicies();
        state.edit().remove("enabled").commit();
        activity.diagnostics().record("Managed kiosk mode turned off");
    }

    void requestDisable() {
        exitDialog = new AlertDialog.Builder(activity)
                .setTitle("Turn off kiosk mode?")
                .setMessage("Home, Overview, and other Android apps will be available again.")
                .setNegativeButton("Cancel", null)
                .setPositiveButton("Turn off", (dialog, button) -> {
                    stopManagedKiosk();
                    activity.closeControls();
                    toast("Kiosk mode is off");
                })
                .create();
        exitDialog.setOnDismissListener(dialog -> exitDialog = null);
        exitDialog.show();
    }

    private void enable() {
        try {
            policy.setLockTaskPackages(admin, new String[]{activity.getPackageName()});
            policy.setLockTaskFeatures(admin, DevicePolicyManager.LOCK_TASK_FEATURE_NONE);
            for (String restriction : RESTRICTIONS) policy.addUserRestriction(admin, restriction);
            IntentFilter home = new IntentFilter(Intent.ACTION_MAIN);
            home.addCategory(Intent.CATEGORY_HOME);
            home.addCategory(Intent.CATEGORY_DEFAULT);
            setHomeActivityAvailable(true);
            policy.addPersistentPreferredActivity(admin, home, homeActivity);
            if (!policy.isLockTaskPermitted(activity.getPackageName())) {
                throw new IllegalStateException("Android did not allow this package to enter lock task mode");
            }
            if (!state.edit().putBoolean("enabled", true).commit()) {
                throw new java.io.IOException("Could not save kiosk settings");
            }
            startIfEnabled();
            activity.diagnostics().record("Managed kiosk mode enabled");
            activity.closeControls();
        } catch (java.io.IOException | RuntimeException error) {
            Log.e("LastPickleKiosk", "Could not enable kiosk mode", error);
            clearPolicies();
            state.edit().remove("enabled").commit();
            activity.diagnostics().record("Android could not start managed kiosk mode");
            toast("Android could not start kiosk mode.");
        }
    }

    private void clearPolicies() {
        if (!isOwner()) return;
        policy.clearPackagePersistentPreferredActivities(admin, activity.getPackageName());
        setHomeActivityAvailable(state.getBoolean("standalone_home", false) && isDefaultHome());
        for (String restriction : RESTRICTIONS) policy.clearUserRestriction(admin, restriction);
        policy.setLockTaskPackages(admin, new String[0]);
    }

    private void setHomeActivityAvailable(boolean available) {
        activity.getPackageManager().setComponentEnabledSetting(homeActivity,
                available ? PackageManager.COMPONENT_ENABLED_STATE_ENABLED
                        : PackageManager.COMPONENT_ENABLED_STATE_DEFAULT,
                PackageManager.DONT_KILL_APP);
    }

    private byte[] pinCode(String pin, boolean create) throws GeneralSecurityException, java.io.IOException {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        SecretKey key = (SecretKey) store.getKey(KEY_ALIAS, null);
        if (key == null && create) {
            KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_HMAC_SHA256,
                    "AndroidKeyStore");
            generator.init(new KeyGenParameterSpec.Builder(KEY_ALIAS,
                    KeyProperties.PURPOSE_SIGN).build());
            key = generator.generateKey();
        }
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(key);
        return mac.doFinal(pin.getBytes(StandardCharsets.UTF_8));
    }

    private EditText pinField(String hint) {
        EditText field = new EditText(activity);
        field.setHint(hint);
        field.setSingleLine(true);
        field.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_VARIATION_PASSWORD);
        field.setFilters(new InputFilter[]{new InputFilter.LengthFilter(12)});
        return field;
    }

    private void showPinDialog(String title, String message, String action,
                               EditText pin, EditText confirmation, java.util.function.BooleanSupplier submit) {
        if (pinDialog != null) return;
        LinearLayout fields = new LinearLayout(activity);
        fields.setOrientation(LinearLayout.VERTICAL);
        int padding = Math.round(24 * activity.getResources().getDisplayMetrics().density);
        fields.setPadding(padding, 0, padding, 0);
        fields.addView(pin);
        if (confirmation != null) fields.addView(confirmation);

        AlertDialog dialog = new AlertDialog.Builder(activity)
                .setTitle(title)
                .setMessage(message)
                .setView(fields)
                .setNegativeButton("Cancel", null)
                .setPositiveButton(action, null)
                .create();
        pinDialog = dialog;
        dialog.setOnDismissListener(ignored -> pinDialog = null);
        dialog.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        dialog.show();
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(view -> {
            if (submit.getAsBoolean()) dialog.dismiss();
        });
    }

    void dismiss() {
        if (pinDialog != null) pinDialog.dismiss();
        if (exitDialog != null) exitDialog.dismiss();
    }

    private void toast(String text) {
        Toast.makeText(activity, text, Toast.LENGTH_LONG).show();
    }
}
