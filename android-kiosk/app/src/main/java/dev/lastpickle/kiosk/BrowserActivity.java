package dev.lastpickle.kiosk;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.graphics.Insets;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.view.inputmethod.InputMethodManager;
import android.webkit.CookieManager;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;
import java.util.ArrayList;

public final class BrowserActivity extends Activity {
    private static final int MEDIA = 1;
    private static final int FILES = 2;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable releaseScreen = () ->
            getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    private final Runnable loadDeadline = this::timeOutPage;
    private final Runnable lockControls = this::lockAdminControls;

    private final Runnable dismissSwipeScreen = this::dismissSwipeScreen;
    private final BroadcastReceiver screenWakeReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            handler.removeCallbacks(dismissSwipeScreen);
            handler.postDelayed(dismissSwipeScreen, 350L);
        }
    };

    private BrowserSettings settings;
    private BrowserDiagnostics diagnostics;
    private KioskMode kiosk;
    private boolean resumed;
    private FrameLayout root;
    private WebView web;
    private ControlsView controls;
    private LinearLayout errorPanel;
    private TextView errorMessage;
    private String lastAddress;
    private String loadingAddress;
    private boolean loading;
    private SharedPreferences siteMedia;
    private PermissionRequest mediaRequest;
    private boolean rememberMedia;
    private AlertDialog mediaDialog;
    private boolean requestingAndroidPermissions;
    private ValueCallback<Uri[]> fileCallback;
    private View fullscreenView;
    private WebChromeClient.CustomViewCallback fullscreenCallback;
    private boolean picklePanelVisible;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        settings = BrowserSettings.read(this);
        diagnostics = new BrowserDiagnostics(this);
        diagnostics.record("Browser window opened");
        kiosk = new KioskMode(this);
        IntentFilter wakeFilter = new IntentFilter(Intent.ACTION_SCREEN_ON);
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(screenWakeReceiver, wakeFilter, Context.RECEIVER_NOT_EXPORTED);
        else registerReceiver(screenWakeReceiver, wakeFilter);
        siteMedia = getSharedPreferences("site_media", MODE_PRIVATE);
        getWindow().setDecorFitsSystemWindows(false);
        WindowManager.LayoutParams windowLayout = getWindow().getAttributes();
        windowLayout.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS;
        getWindow().setAttributes(windowLayout);
        root = new FrameLayout(this);
        root.setBackgroundColor(ControlsView.BACKGROUND);
        root.setOnApplyWindowInsetsListener((view, insets) -> {
            int types = WindowInsets.Type.ime();
            if (controls != null) {
                types |= WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout();
            } else if (showStatusBar()) {
                types |= WindowInsets.Type.statusBars();
            }
            Insets padding = insets.getInsets(types);
            view.setPadding(padding.left, padding.top, padding.right, padding.bottom);
            return new WindowInsets.Builder(insets).setInsets(types, Insets.NONE).build();
        });
        setContentView(root);
        createBrowser();
        createErrorPanel();
        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::handleBack);
        }

        applyOrientation();
        Bundle browserState = state == null ? null : state.getBundle("web");
        if (browserState != null && allowsPickleNavigation(Uri.parse(state.getString("address", "")), true)
                && web.restoreState(browserState) != null) {
            lastAddress = state.getString("address");
        } else if (!settings.home().isEmpty()) {
            openPage(settings.home());
        }
        if (!kiosk.requiresPin() && (!hasPage() || (state != null && state.getBoolean("controls")))) {
            showAuthorizedControls();
        }
        updateSystemBars();
    }

    // The hosted applications require JavaScript. This WebView exposes no native JavaScript bridge.
    @android.annotation.SuppressLint("SetJavaScriptEnabled")
    private void createBrowser() {
        web = new RefreshWebView(this,
                () -> settings.pullToRefresh() && !loading && controls == null
                        && errorPanel.getVisibility() != View.VISIBLE && hasPage(),
                () -> {
                    diagnostics.trace("Page refreshed by pull gesture");
                    reloadPage();
                });
        if (controls != null) web.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
        root.addView(web, 0, new FrameLayout.LayoutParams(-1, -1));
        WebSettings config = web.getSettings();
        config.setJavaScriptEnabled(true);
        config.setDomStorageEnabled(true);
        config.setAllowFileAccess(false);
        config.setAllowContentAccess(false);
        config.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        CookieManager.getInstance().setAcceptCookie(true);

        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                if (!allowsPickleNavigation(request.getUrl(), request.isForMainFrame())) {
                    diagnostics.trace("Navigation outside The Last Pickle blocked");
                    return true;
                }
                if (!request.isForMainFrame()) return false;
                String scheme = request.getUrl().getScheme();
                if (!"https".equalsIgnoreCase(scheme) && !"http".equalsIgnoreCase(scheme)) {
                    diagnostics.trace("External link blocked");
                    toast("This link requires another app.");
                    return true;
                }
                return false;
            }

            @Override
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap icon) {
                if (returnToPickle(view, url)) return;
                cancelMediaRequest(true);
                if (!loading || !url.equals(loadingAddress)) beginLoad(url);
                lastAddress = url;
            }

            @Override
            public void doUpdateVisitedHistory(WebView view, String url, boolean isReload) {
                if (!returnToPickle(view, url)) updatePickleLayout(view, url);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                if (loading && (url.equals(loadingAddress) || url.equals(view.getUrl()))) {
                    finishLoad();
                    diagnostics.trace("Page load finished");
                }
                updatePickleLayout(view, url);
                CookieManager.getInstance().flush();
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                String address = request.getUrl().toString();
                if (loading && request.isForMainFrame()
                        && (address.equals(loadingAddress) || address.equals(view.getUrl()))) {
                    diagnostics.record("Page load failed (WebView code " + error.getErrorCode() + ")");
                    failPage("The page could not be opened. Check the address and connection.");
                }
            }

            @Override
            public void onReceivedHttpError(WebView view, WebResourceRequest request,
                                            android.webkit.WebResourceResponse response) {
                if (request.isForMainFrame()) diagnostics.record("Page returned HTTP " + response.getStatusCode());
            }

            @Override
            public boolean onRenderProcessGone(WebView view, android.webkit.RenderProcessGoneDetail detail) {
                cancelMediaRequest(true);
                hideFullscreen();
                root.removeView(view);
                view.destroy();
                createBrowser();
                diagnostics.record(detail.didCrash() ? "WebView renderer crashed" : "WebView renderer stopped");
                failPage("The page closed unexpectedly.");
                return true;
            }
        });

        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(PermissionRequest request) {
                askForMedia(request);
            }

            @Override
            public void onPermissionRequestCanceled(PermissionRequest request) {
                if (request == mediaRequest) cancelMediaRequest(false);
            }

            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                                             FileChooserParams params) {
                if (kiosk.enabled() || kiosk.isScreenPinned() || kiosk.isDefaultHome()) {
                    callback.onReceiveValue(null);
                    toast("File uploads are unavailable while The Last Pickle Kiosk is locked to the screen.");
                    return true;
                }
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = callback;
                try {
                    startActivityForResult(params.createIntent(), FILES);
                } catch (ActivityNotFoundException error) {
                    fileCallback = null;
                    callback.onReceiveValue(null);
                }
                return true;
            }

            @Override
            public void onShowCustomView(View view, CustomViewCallback callback) {
                if (fullscreenView != null || controls != null) {
                    callback.onCustomViewHidden();
                    return;
                }
                fullscreenView = view;
                fullscreenCallback = callback;
                root.addView(view, new FrameLayout.LayoutParams(-1, -1));
                updateSystemBars();
            }

            @Override
            public void onHideCustomView() {
                hideFullscreen();
            }
        });
    }

    private void createErrorPanel() {
        errorPanel = new LinearLayout(this);
        errorPanel.setOrientation(LinearLayout.VERTICAL);
        errorPanel.setGravity(Gravity.CENTER);
        errorPanel.setBackgroundColor(ControlsView.BACKGROUND);
        errorPanel.setPadding(dp(24), dp(24), dp(24), dp(24));
        errorMessage = new TextView(this);
        errorMessage.setGravity(Gravity.CENTER);
        errorMessage.setTextSize(19);
        errorPanel.addView(errorMessage);
        Button retry = new Button(this);
        retry.setText(R.string.retry);
        retry.setOnClickListener(view -> reloadPage());
        errorPanel.addView(retry);
        Button settingsButton = new Button(this);
        settingsButton.setText(R.string.browser_controls);
        settingsButton.setOnClickListener(view -> showControls());
        errorPanel.addView(settingsButton);
        errorPanel.setVisibility(View.GONE);
        root.addView(errorPanel, new FrameLayout.LayoutParams(-1, -1));
    }

    private Uri picklePanelHome() {
        Uri home = Uri.parse(settings.home());
        String path = home.getPath();
        return "https".equalsIgnoreCase(home.getScheme()) && home.getHost() != null
                && home.getUserInfo() == null && path != null
                && path.matches("/(?:app/)?(?:[a-z0-9]+_)?last_pickle/?") ? home : null;
    }

    private static boolean sameHttpsOrigin(Uri home, Uri target) {
        return "https".equalsIgnoreCase(target.getScheme()) && home.getHost().equalsIgnoreCase(target.getHost())
                && httpsPort(home) == httpsPort(target) && target.getUserInfo() == null;
    }

    private void updatePickleLayout(WebView view, String address) {
        Uri home = picklePanelHome();
        Uri current = address == null ? null : Uri.parse(address);
        boolean sameOrigin = home != null && current != null && sameHttpsOrigin(home, current);
        boolean onPickle = sameOrigin && samePanelPath(home, current);
        if (picklePanelVisible != onPickle) {
            picklePanelVisible = onPickle;
            updateSystemBars();
        }
        if (!sameOrigin) return;
        view.evaluateJavascript("""
                (() => {
                  const home = new URL(PICKLE_HOME_URL);
                  if (location.origin !== home.origin) return;
                  const panel = path => path.replace(/\\/$/, '');
                  const root = () => document.querySelector('home-assistant')?.shadowRoot
                    ?.querySelector('home-assistant-main')?.shadowRoot;
                  const appRoot = main => main?.querySelector('partial-panel-resolver')
                    ?.querySelector('ha-panel-app')?.shadowRoot;
                  const sidebarStyle = 'last-pickle-kiosk-sidebar';
                  const appStyle = 'last-pickle-kiosk-fullscreen';
                  const onPickle = () => panel(location.pathname) === panel(home.pathname);
                  function addStyle(target, id, css) {
                    if (target.getElementById(id)) return;
                    const style = document.createElement('style');
                    style.id = id;
                    style.textContent = css;
                    target.append(style);
                  }
                  function applyLayout(attempts) {
                    if (!onPickle() || location.origin !== home.origin) return;
                    const main = root();
                    if (main) {
                      addStyle(main, sidebarStyle, `
                        :host { --ha-sidebar-width: 0px !important; --ha-top-app-bar-width: 100% !important; }
                        ha-sidebar { display: none !important; }
                      `);
                    }
                    const app = appRoot(main);
                    if (app) {
                      addStyle(app, appStyle, `
                        .header { display: none !important; }
                        iframe, .header + iframe { height: 100% !important; padding: 0 !important; }
                      `);
                    } else if (attempts > 0) {
                      setTimeout(() => applyLayout(attempts - 1), 250);
                    }
                  }
                  if (onPickle()) {
                    applyLayout(40);
                  } else {
                    const main = root();
                    main?.getElementById(sidebarStyle)?.remove();
                    appRoot(main)?.getElementById(appStyle)?.remove();
                  }
                })();
                """.replace("PICKLE_HOME_URL", org.json.JSONObject.quote(home.toString())), null);
    }

    private boolean allowsPickleNavigation(Uri target, boolean mainFrame) {
        if (!kiosk.requiresPin()) return true;
        Uri home = picklePanelHome();
        if (home == null) return true;
        if (!sameHttpsOrigin(home, target)) return false;
        String path = target.getPath();
        if (path == null) return false;
        if (!mainFrame) return path.startsWith("/api/hassio_ingress/");
        return samePanelPath(home, target) || path.equals("/auth/authorize") || path.equals("/auth/authorize/");
    }

    private static boolean samePanelPath(Uri home, Uri target) {
        String homePath = home.getPath();
        String path = target.getPath();
        return path != null && (path.equals(homePath) || (path + "/").equals(homePath) || path.equals(homePath + "/"));
    }

    private static int httpsPort(Uri address) {
        return address.getPort() == -1 ? 443 : address.getPort();
    }

    private boolean returnToPickle(WebView view, String address) {
        if (address == null || allowsPickleNavigation(Uri.parse(address), true)) return false;
        view.stopLoading();
        diagnostics.trace("Returned to The Last Pickle after navigation");
        openPage(settings.home());
        return true;
    }

    void openPage(String address) {
        if (!allowsPickleNavigation(Uri.parse(address), true)) {
            toast("This kiosk is locked to The Last Pickle.");
            return;
        }
        closeControls();
        lastAddress = address;
        beginLoad(address);
        web.loadUrl(address);
    }

    void reloadPage() {
        if (lastAddress == null) {
            openPage(settings.home());
        } else if (errorPanel.getVisibility() == View.VISIBLE || web.getUrl() == null) {
            openPage(lastAddress);
        } else {
            closeControls();
            beginLoad(web.getUrl());
            web.reload();
        }
    }

    boolean hasPage() {
        return lastAddress != null || web.getUrl() != null;
    }

    boolean canGoBack() {
        return web.canGoBack();
    }

    void previousPage() {
        if (!web.canGoBack()) return;
        closeControls();
        errorPanel.setVisibility(View.GONE);
        finishLoad();
        web.goBack();
    }

    private void beginLoad(String address) {
        errorPanel.setVisibility(View.GONE);
        handler.removeCallbacks(loadDeadline);
        loading = true;
        loadingAddress = address;
        diagnostics.trace("Page load started");
        if (settings.loadTimeout() > 0) {
            handler.postDelayed(loadDeadline, settings.loadTimeout() * 1000L);
        }
    }

    private void timeOutPage() {
        web.stopLoading();
        diagnostics.record("Page load timed out");
        failPage("This page took too long to load.");
    }

    private void finishLoad() {
        handler.removeCallbacks(loadDeadline);
        loading = false;
        loadingAddress = null;
    }

    private void failPage(String message) {
        finishLoad();
        errorMessage.setText(message);
        errorPanel.setVisibility(View.VISIBLE);
        if (controls != null) controls.bringToFront();
    }

    String pageStatus() {
        if (loading) return "Loading";
        if (errorPanel.getVisibility() == View.VISIBLE) return "Load failed";
        return hasPage() ? "Ready" : "No page open";
    }

    BrowserDiagnostics diagnostics() {
        return diagnostics;
    }

    KioskMode kiosk() {
        return kiosk;
    }

    private void showControls() {
        if (controls == null) kiosk.authenticate(() -> {
            if (resumed) showAuthorizedControls();
        });
    }

    private void showAuthorizedControls() {
        if (controls != null || isFinishing() || isDestroyed()) return;
        hideKeyboard();
        controls = new ControlsView(this, settings);
        web.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
        root.addView(controls, new FrameLayout.LayoutParams(-1, -1));
        controls.requestFocus();
        resetAdminTimeout();
        updateSystemBars();
    }

    void closeControls() {
        if (controls == null) return;
        handler.removeCallbacks(lockControls);
        hideKeyboard();
        root.removeView(controls);
        controls = null;
        web.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_AUTO);
        updateSystemBars();
        resetScreenTimer();
    }

    void saveSettings(BrowserSettings updated) {
        boolean openHome = !settings.home().equals(updated.home()) || !hasPage();
        boolean updateLoadTimer = settings.loadTimeout() != updated.loadTimeout();
        settings = updated;
        settings.save(this);
        diagnostics.record("Browser settings saved");
        applyOrientation();
        if (openHome) {
            openPage(settings.home());
        } else {
            closeControls();
            if (loading && updateLoadTimer) beginLoad(loadingAddress);
            toast("Settings saved");
        }
    }

    private void applyOrientation() {
        setRequestedOrientation(switch (settings.orientation()) {
            case 1 -> ActivityInfo.SCREEN_ORIENTATION_REVERSE_PORTRAIT;
            case 2 -> ActivityInfo.SCREEN_ORIENTATION_FULL_USER;
            default -> ActivityInfo.SCREEN_ORIENTATION_PORTRAIT;
        });
    }

    private void updateSystemBars() {
        WindowInsetsController controller = getWindow().getInsetsController();
        if (controller != null) {
            controller.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            int lightBars = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                    | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
            controller.setSystemBarsAppearance(controls == null ? 0 : lightBars, lightBars);
            boolean browsing = controls == null;
            int statusBars = WindowInsets.Type.statusBars();
            int otherBars = WindowInsets.Type.systemBars() & ~statusBars;
            if (browsing) controller.hide(otherBars);
            else controller.show(otherBars);

            if (showStatusBar()) controller.show(statusBars);
            else controller.hide(statusBars);
        }
        root.requestApplyInsets();
    }

    private boolean showStatusBar() {
        int mode = settings.statusBarMode();
        if (controls != null) return mode != BrowserSettings.STATUS_BAR_ALWAYS_HIDE;
        return !picklePanelVisible && mode == BrowserSettings.STATUS_BAR_ALWAYS_SHOW;
    }

    void hideKeyboard() {
        getSystemService(InputMethodManager.class).hideSoftInputFromWindow(root.getWindowToken(), 0);
        View focus = getCurrentFocus();
        if (focus != null) focus.clearFocus();
    }

    private void hideFullscreen() {
        if (fullscreenView == null) return;
        root.removeView(fullscreenView);
        fullscreenView = null;
        WebChromeClient.CustomViewCallback callback = fullscreenCallback;
        fullscreenCallback = null;
        callback.onCustomViewHidden();
        updateSystemBars();
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (event.getKeyCode() == KeyEvent.KEYCODE_VOLUME_DOWN) {
            if (event.isLongPress()) {
                hideFullscreen();
                showControls();
            } else if (event.getAction() == KeyEvent.ACTION_UP
                    && event.getEventTime() - event.getDownTime() < 500) {
                getSystemService(AudioManager.class).adjustSuggestedStreamVolume(
                        AudioManager.ADJUST_LOWER, AudioManager.USE_DEFAULT_STREAM_TYPE, AudioManager.FLAG_SHOW_UI);
            }
            return true;
        }
        return super.dispatchKeyEvent(event);
    }

    private void handleBack() {
        if (fullscreenView != null) hideFullscreen();
        else if (controls == null) showControls();
        else if (hasPage()) closeControls();
        else finish();
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        handleBack();
    }

    private void askForMedia(PermissionRequest request) {
        Uri origin = request.getOrigin();
        ArrayList<String> permissions = new ArrayList<>();
        for (String resource : request.getResources()) {
            String permission = mediaPermission(resource);
            if (permission != null) permissions.add(permission);
        }
        if (mediaRequest != null || requestingAndroidPermissions || permissions.isEmpty()
                || !"https".equalsIgnoreCase(origin.getScheme()) || origin.getHost() == null) {
            request.deny();
            return;
        }

        mediaRequest = request;
        boolean hasRememberedPermissions = permissions.stream().allMatch(permission ->
                siteMedia.getBoolean(siteMediaKey(origin, permission), false));
        boolean hasAndroidPermissions = permissions.stream().allMatch(this::hasAndroidPermission);
        if (hasRememberedPermissions && hasAndroidPermissions) {
            diagnostics.trace("Reused saved site media approval");
            grantAvailableMedia();
            return;
        }

        diagnostics.trace("Site requested camera or microphone approval");
        String devices = permissions.size() == 2 ? "camera and microphone"
                : permissions.contains(Manifest.permission.CAMERA) ? "camera" : "microphone";
        CheckBox remember = new CheckBox(this);
        remember.setText(R.string.remember_site_media);
        remember.setChecked(true);
        FrameLayout options = new FrameLayout(this);
        options.setPadding(dp(20), 0, dp(20), 0);
        options.addView(remember);
        mediaDialog = new AlertDialog.Builder(this)
                .setTitle("Allow " + devices + "?")
                .setMessage(origin + " wants to use your " + devices + ".")
                .setView(options)
                .setPositiveButton("Allow", (dialog, button) -> {
                    rememberMedia = remember.isChecked();
                    requestMediaPermissions(request, permissions);
                })
                .setNegativeButton("Deny", (dialog, button) -> cancelMediaRequest(true))
                .setOnCancelListener(dialog -> cancelMediaRequest(true))
                .create();
        mediaDialog.show();
    }

    private static String mediaPermission(String resource) {
        return switch (resource) {
            case PermissionRequest.RESOURCE_VIDEO_CAPTURE -> Manifest.permission.CAMERA;
            case PermissionRequest.RESOURCE_AUDIO_CAPTURE -> Manifest.permission.RECORD_AUDIO;
            default -> null;
        };
    }

    private static String siteMediaKey(Uri origin, String permission) {
        int port = origin.getPort() == -1 ? 443 : origin.getPort();
        return origin.getHost().toLowerCase(java.util.Locale.ROOT) + "|" + port + "|" + permission;
    }

    private boolean hasAndroidPermission(String permission) {
        return checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED;
    }

    boolean hasRememberedSiteMedia() {
        return !siteMedia.getAll().isEmpty();
    }

    void forgetSiteMedia() {
        siteMedia.edit().clear().apply();
        diagnostics.record("Saved site media approvals cleared");
        toast("Saved site permissions cleared");
    }

    private void requestMediaPermissions(PermissionRequest request, ArrayList<String> permissions) {
        if (request != mediaRequest) return;
        permissions.removeIf(this::hasAndroidPermission);
        if (permissions.isEmpty()) {
            grantAvailableMedia();
        } else {
            requestingAndroidPermissions = true;
            requestPermissions(permissions.toArray(new String[0]), MEDIA);
        }
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        if (code == MEDIA) {
            requestingAndroidPermissions = false;
            grantAvailableMedia();
        }
    }

    private void grantAvailableMedia() {
        PermissionRequest request = mediaRequest;
        if (request == null) return;
        ArrayList<String> grants = new ArrayList<>();
        SharedPreferences.Editor saved = siteMedia.edit();
        for (String resource : request.getResources()) {
            String permission = mediaPermission(resource);
            if (permission != null && hasAndroidPermission(permission)) {
                grants.add(resource);
                if (rememberMedia) saved.putBoolean(siteMediaKey(request.getOrigin(), permission), true);
            }
        }
        if (rememberMedia) saved.apply();
        cancelMediaRequest(false);
        diagnostics.trace("Site media resources granted: " + grants.size());
        if (grants.isEmpty()) request.deny();
        else request.grant(grants.toArray(new String[0]));
    }

    private void cancelMediaRequest(boolean deny) {
        PermissionRequest request = mediaRequest;
        mediaRequest = null;
        rememberMedia = false;
        if (mediaDialog != null) {
            mediaDialog.dismiss();
            mediaDialog = null;
        }
        if (request != null && deny) request.deny();
    }

    @Override
    protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code, result, data);
        if (code == KioskMode.HOME_ROLE_REQUEST) {
            kiosk.onHomeRoleResult();
        } else if (code == FILES && fileCallback != null) {
            ValueCallback<Uri[]> callback = fileCallback;
            fileCallback = null;
            Uri[] selections = WebChromeClient.FileChooserParams.parseResult(result, data);
            if (selections != null) {
                for (Uri uri : selections) {
                    if (!"content".equals(uri.getScheme())) {
                        selections = null;
                        break;
                    }
                }
            }
            callback.onReceiveValue(selections);
        }
    }

    @Override
    public void onUserInteraction() {
        super.onUserInteraction();
        resetScreenTimer();
        resetAdminTimeout();
    }

    private void resetAdminTimeout() {
        handler.removeCallbacks(lockControls);
        if (controls != null && kiosk.requiresPin()) handler.postDelayed(lockControls, 60_000L);
    }

    private void lockAdminControls() {
        kiosk.dismiss();
        closeControls();
    }

    private void resetScreenTimer() {
        handler.removeCallbacks(releaseScreen);
        int seconds = settings.screenTimeout();
        if (seconds == 0) {
            releaseScreen.run();
        } else {
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            if (seconds > 0) handler.postDelayed(releaseScreen, seconds * 1000L);
        }
    }

    private void dismissSwipeScreen() {
        kiosk.dismissSwipeScreen();
    }

    @Override
    protected void onResume() {
        super.onResume();
        resumed = true;
        if (controls != null && kiosk.requiresPin()) lockAdminControls();
        web.onResume();
        dismissSwipeScreen();
        resetScreenTimer();
        kiosk.startIfEnabled();
        updateSystemBars();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus && root != null) {
            kiosk.startIfEnabled();
            updateSystemBars();
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (intent.hasCategory(Intent.CATEGORY_HOME)) {
            kiosk.dismiss();
            dismissSwipeScreen();
            closeControls();
        }
    }

    @Override
    protected void onPause() {
        resumed = false;
        if (kiosk.requiresPin()) lockAdminControls();
        super.onPause();
    }

    @Override
    protected void onStop() {
        handler.removeCallbacks(releaseScreen);
        releaseScreen.run();
        web.onPause();
        CookieManager.getInstance().flush();
        super.onStop();
    }

    @Override
    protected void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        Bundle browserState = new Bundle();
        web.saveState(browserState);
        state.putBundle("web", browserState);
        state.putString("address", lastAddress);
        state.putBoolean("controls", controls != null);
    }

    @Override
    protected void onDestroy() {
        unregisterReceiver(screenWakeReceiver);
        kiosk.dismiss();
        handler.removeCallbacksAndMessages(null);
        cancelMediaRequest(true);
        if (fileCallback != null) fileCallback.onReceiveValue(null);
        hideFullscreen();
        root.removeView(web);
        web.destroy();
        super.onDestroy();
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private void toast(String message) {
        Toast.makeText(this, message, Toast.LENGTH_SHORT).show();
    }
}
