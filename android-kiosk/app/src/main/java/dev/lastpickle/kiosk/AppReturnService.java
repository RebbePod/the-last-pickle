package dev.lastpickle.kiosk;

import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.AccessibilityServiceInfo;
import android.app.ActivityManager;
import android.app.KeyguardManager;
import android.app.role.RoleManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.provider.Settings;
import android.telecom.TelecomManager;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityManager;

public final class AppReturnService extends AccessibilityService {
    private static final String ACTIVE = "return_after_switch";
    private static final String RETURN_FROM_SETTINGS = "return_from_settings";
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable returnToBrowser = this::returnToBrowser;
    private final SharedPreferences.OnSharedPreferenceChangeListener preferenceListener =
            (preferences, key) -> {
                if (ACTIVE.equals(key) || RETURN_FROM_SETTINGS.equals(key)) updateSubscription();
            };
    private SharedPreferences preferences;
    private long nextReturn;
    private String settingsPackage;

    static boolean isRequested(Context context) {
        return preferences(context).getBoolean(ACTIVE, false);
    }

    static void setRequested(Context context, boolean enabled) {
        preferences(context).edit().putBoolean(ACTIVE, enabled).apply();
    }

    static boolean returnsFromSettings(Context context) {
        return preferences(context).getBoolean(RETURN_FROM_SETTINGS, false);
    }

    static void setReturnsFromSettings(Context context, boolean enabled) {
        preferences(context).edit().putBoolean(RETURN_FROM_SETTINGS, enabled).apply();
    }

    static boolean isAllowed(Context context) {
        ComponentName expected = new ComponentName(context, AppReturnService.class);
        AccessibilityManager manager = context.getSystemService(AccessibilityManager.class);
        for (AccessibilityServiceInfo service :
                manager.getEnabledAccessibilityServiceList(AccessibilityServiceInfo.FEEDBACK_ALL_MASK)) {
            if (expected.equals(ComponentName.unflattenFromString(service.getId()))) return true;
        }
        return false;
    }

    private static SharedPreferences preferences(Context context) {
        return context.getSharedPreferences("app_return", MODE_PRIVATE);
    }

    @Override
    protected void onServiceConnected() {
        super.onServiceConnected();
        preferences = preferences(this);
        preferences.registerOnSharedPreferenceChangeListener(preferenceListener);
        Intent intent = new Intent(Settings.ACTION_SETTINGS);
        ComponentName component = intent.resolveActivity(getPackageManager());
        settingsPackage = component == null ? "com.android.settings" : component.getPackageName();
        updateSubscription();
    }

    private void updateSubscription() {
        handler.removeCallbacks(returnToBrowser);
        AccessibilityServiceInfo config = getServiceInfo();
        config.eventTypes = isRequested(this) ? AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED : 0;
        setServiceInfo(config);
    }

    @Override
    public void onAccessibilityEvent(AccessibilityEvent event) {
        if (event.getEventType() != AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED || !isRequested(this)
                || event.getPackageName() == null || event.getClassName() == null) return;

        String publisher = event.getPackageName().toString();
        TelecomManager telecom = getSystemService(TelecomManager.class);
        if (publisher.equals(getPackageName()) || publisher.equals("com.android.systemui")
                || (telecom != null && publisher.equals(telecom.getDefaultDialerPackage()))) {
            handler.removeCallbacks(returnToBrowser);
            return;
        }

        PackageManager packages = getPackageManager();
        try {
            packages.getActivityInfo(new ComponentName(publisher, event.getClassName().toString()), 0);
        } catch (PackageManager.NameNotFoundException notAnActivity) {
            return;
        }
        handler.removeCallbacks(returnToBrowser);
        if (publisher.equals(settingsPackage) || publisher.equals("com.android.settings")) {
            if (returnsFromSettings(this)) handler.postDelayed(returnToBrowser, 400L);
            return;
        }
        Intent home = new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME).setPackage(publisher);
        if (!packages.queryIntentActivities(home, 0).isEmpty()) return;
        Intent launcher = new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER).setPackage(publisher);
        if (!packages.queryIntentActivities(launcher, 0).isEmpty()) handler.postDelayed(returnToBrowser, 400L);
    }

    private void returnToBrowser() {
        if (!isRequested(this)
                || getSystemService(ActivityManager.class).getLockTaskModeState() != ActivityManager.LOCK_TASK_MODE_NONE
                || !getSystemService(PowerManager.class).isInteractive()
                || getSystemService(KeyguardManager.class).isKeyguardLocked()) return;
        long now = SystemClock.elapsedRealtime();
        if (now < nextReturn) {
            handler.postDelayed(returnToBrowser, nextReturn - now);
            return;
        }
        nextReturn = now + 1200L;

        RoleManager roles = getSystemService(RoleManager.class);
        Intent intent = roles.isRoleAvailable(RoleManager.ROLE_HOME) && roles.isRoleHeld(RoleManager.ROLE_HOME)
                ? new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME).setPackage(getPackageName())
                : new Intent(this, BrowserActivity.class);
        startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP));
        new BrowserDiagnostics(this).trace("Requested return after an app switch");
    }

    @Override
    public void onInterrupt() {
        handler.removeCallbacks(returnToBrowser);
    }

    @Override
    public void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        if (preferences != null) preferences.unregisterOnSharedPreferenceChangeListener(preferenceListener);
        super.onDestroy();
    }
}
