package dev.lastpickle.kiosk;

import android.app.AlertDialog;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.res.ColorStateList;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.os.Build;
import android.text.InputType;
import android.text.TextUtils;
import android.view.Gravity;
import android.view.View;
import android.webkit.WebView;
import android.widget.ArrayAdapter;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.HorizontalScrollView;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.Spinner;
import android.widget.Switch;
import android.widget.TextView;
import android.widget.Toast;

// Constructed with the browser's current settings.
@android.annotation.SuppressLint("ViewConstructor")
final class ControlsView extends LinearLayout {
    static final int BACKGROUND = 0xfff4f6f3;
    private static final int SURFACE = Color.WHITE;
    private static final int BUTTON = 0xffe6efe7;
    private static final int BORDER = 0xffdce4dd;
    private static final int TEXT = 0xff18241e;
    private static final int MUTED = 0xff52615a;
    private static final int ACCENT = 0xff226245;
    private static final int[] LOAD_SECONDS = {0, 15, 30, 60, 120};
    private static final int[] SCREEN_SECONDS = {0, 60, 120, 300, 900, 1800, -1};
    private static final int BROWSER = 0;
    private static final int DISPLAY = 1;
    private static final int DEVICE = 2;
    private static final int DEVELOPER = 3;
    private static final int ABOUT = 4;

    private final BrowserActivity browser;
    private final ScrollView scroller;
    private final Button[] tabs = new Button[5];
    private final LinearLayout[] panels = new LinearLayout[5];
    private final Button save;
    private EditText home;
    private EditText pages;
    private Spinner load;
    private Switch pullToRefresh;
    private Spinner orientation;
    private Spinner statusBar;
    private static final int[] STATUS_BAR_MODES = {
            BrowserSettings.STATUS_BAR_HIDE_WHILE_BROWSING,
            BrowserSettings.STATUS_BAR_ALWAYS_HIDE,
            BrowserSettings.STATUS_BAR_ALWAYS_SHOW
    };
    private Spinner screen;
    private TextView pageStatus;
    private TextView logText;

    ControlsView(BrowserActivity browser, BrowserSettings settings) {
        super(browser);
        this.browser = browser;
        setOrientation(VERTICAL);
        setFocusableInTouchMode(true);
        setBackgroundColor(BACKGROUND);
        addHeader();
        addTabs();

        scroller = new ScrollView(browser);
        scroller.setFillViewport(true);
        addView(scroller, new LayoutParams(-1, 0, 1));
        FrameLayout viewport = new FrameLayout(browser);
        scroller.addView(viewport);
        for (int index = 0; index < panels.length; index++) {
            LinearLayout panel = column();
            panel.setPadding(dp(18), dp(12), dp(18), dp(20));
            panel.setVisibility(GONE);
            panels[index] = panel;
            viewport.addView(panel, new FrameLayout.LayoutParams(-1, -2));
        }

        buildBrowser(settings);
        buildDisplay(settings);
        buildDevice(!settings.home().isEmpty());
        buildDeveloper();
        buildAbout();

        save = button(settings.home().isEmpty() ? "Save and open" : "Save settings", true,
                this::saveSettings);
        LayoutParams footer = new LayoutParams(-1, -2);
        footer.setMargins(dp(18), dp(6), dp(18), dp(12));
        addView(save, footer);
        selectTab(BROWSER);
    }

    private void addHeader() {
        LinearLayout header = new LinearLayout(browser);
        header.setGravity(Gravity.CENTER_VERTICAL);
        header.setPadding(dp(18), dp(12), dp(18), dp(8));
        addView(header, new LayoutParams(-1, -2));

        ImageView icon = new ImageView(browser);
        icon.setImageResource(R.drawable.pickle_mark);
        header.addView(icon, new LayoutParams(dp(42), dp(42)));
        TextView title = label(browser.getString(R.string.app_name), 19, TEXT, true);
        title.setMaxLines(2);
        title.setEllipsize(TextUtils.TruncateAt.END);
        LayoutParams titleLayout = new LayoutParams(0, -2, 1);
        titleLayout.setMarginStart(dp(8));
        header.addView(title, titleLayout);
        if (browser.hasPage()) {
            header.addView(button("Resume", false, browser::closeControls), new LayoutParams(-2, -2));
            LayoutParams leave = new LayoutParams(-2, -2);
            leave.setMarginStart(dp(6));
            header.addView(button("Leave", false, browser.kiosk()::requestLeave), leave);
        }
    }

    private void addTabs() {
        HorizontalScrollView strip = new HorizontalScrollView(browser);
        strip.setHorizontalScrollBarEnabled(false);
        strip.setFillViewport(true);
        addView(strip, new LayoutParams(-1, -2));
        LinearLayout row = new LinearLayout(browser);
        row.setPadding(dp(18), dp(4), dp(18), dp(8));
        strip.addView(row);
        String[] titles = {"Browser", "Display", "Device", "Developer", "About"};
        for (int index = 0; index < tabs.length; index++) {
            int target = index;
            Button tab = button(titles[index], false, () -> {
                browser.hideKeyboard();
                selectTab(target);
            });
            tab.setTextSize(13);
            tab.setSingleLine(true);
            tab.setMinimumWidth(0);
            tab.setMinWidth(0);
            LayoutParams layout = new LayoutParams(-2, -2, 1);
            if (index > 0) layout.setMarginStart(dp(4));
            row.addView(tab, layout);
            tabs[index] = tab;
        }
    }

    private void selectTab(int index) {
        for (int current = 0; current < tabs.length; current++) {
            boolean selected = current == index;
            tabs[current].setSelected(selected);
            styleButton(tabs[current], selected, selected ? ACCENT : BACKGROUND);
            panels[current].setVisibility(selected ? VISIBLE : GONE);
        }
        scroller.scrollTo(0, 0);
        save.setVisibility(index == BROWSER || index == DISPLAY ? VISIBLE : GONE);
        if (index == DEVELOPER) refreshLogs();
    }

    private void buildBrowser(BrowserSettings settings) {
        LinearLayout panel = panels[BROWSER];
        if (!settings.home().isEmpty()) {
            LinearLayout browsing = card(panel, "Navigation");
            LinearLayout row = new LinearLayout(browser);
            add(browsing, row, 10);
            rowButton(row, "Home", () -> browser.openPage(settings.home()));
            rowButton(row, "Reload", browser::reloadPage);
            rowButton(row, "Go back", browser::previousPage).setEnabled(browser.canGoBack());
            for (String page : settings.pages().split("\n")) {
                if (page.isEmpty()) continue;
                Button shortcut = action(browsing, page, 8, () -> browser.openPage(page));
                shortcut.setSingleLine(true);
                shortcut.setEllipsize(TextUtils.TruncateAt.END);
            }
        }
        LinearLayout addresses = card(panel, "Pages");
        home = field(addresses, "Home page URL", "https://your-server.example", settings.home(), false);
        pages = field(addresses, "Saved pages", "One URL per line", settings.pages(), true);
        load = options(addresses, "Page load timeout",
                new String[]{"Off", "15 seconds", "30 seconds", "1 minute", "2 minutes"},
                indexOf(LOAD_SECONDS, settings.loadTimeout()));

        pullToRefresh = new Switch(browser);
        pullToRefresh.setText(R.string.pull_to_refresh);
        pullToRefresh.setTextColor(TEXT);
        pullToRefresh.setMinHeight(dp(48));
        pullToRefresh.setChecked(settings.pullToRefresh());
        add(addresses, pullToRefresh, 4);

        LinearLayout permissions = card(panel, "Site permissions");
        description(permissions, "Camera and microphone approvals can be saved for each HTTPS site.", 6);
        if (browser.hasRememberedSiteMedia()) {
            action(permissions, "Forget saved site permissions", 10, browser::forgetSiteMedia);
        }
    }

    private void buildDisplay(BrowserSettings settings) {
        LinearLayout display = card(panels[DISPLAY], "Screen");
        orientation = options(display, "Orientation",
                new String[]{"Upright", "Upside down", "Follow device"}, settings.orientation());
        statusBar = options(display, "Status bar",
                new String[]{"Hide while browsing", "Always hide", "Always show"},
                indexOf(STATUS_BAR_MODES, settings.statusBarMode()));
        screen = options(display, "Keep screen on",
                new String[]{"Use Android timeout", "1 minute", "2 minutes", "5 minutes",
                        "15 minutes", "30 minutes", "While browsing"},
                indexOf(SCREEN_SECONDS, settings.screenTimeout()));
        description(display, "After this period, Android controls when the display turns off.", 8);
    }

    private void buildDevice(boolean configured) {
        LinearLayout panel = panels[DEVICE];
        if (!configured) {
            description(card(panel, "Device"), "Save a home page URL before setting up device controls.", 8);
            return;
        }
        KioskMode kiosk = browser.kiosk();
        LinearLayout access = card(panel, "Menu access");
        description(access, "Hold Volume Down or use Android Back to open the menu.", 6);
        if (kiosk.requiresPin()) {
            action(access, "Change menu PIN", 10, () -> kiosk.requestNewPin(false));
            if (!kiosk.enabled() && !kiosk.isDefaultHome() && !AppReturnService.isRequested(browser)) {
                action(access, "Remove menu PIN", 8, kiosk::requestRemovePin);
            }
        } else {
            action(access, "Set menu PIN", 10, () -> kiosk.requestNewPin(false));
        }

        LinearLayout modes = card(panel, "Device mode");
        if (kiosk.enabled()) {
            description(modes, "Managed kiosk mode blocks Android Settings and the notification shade.", 6);
            action(modes, "Turn off kiosk mode", 10, kiosk::requestDisable);
        } else if (kiosk.isScreenPinned()) {
            description(modes, "The Last Pickle Kiosk is pinned. Use Android’s unpin gesture to exit.", 6);
        } else {
            if (kiosk.isDefaultHome()) {
                description(modes, "The Last Pickle Kiosk is the default Home app.", 6);
                action(modes, "Change default Home app", 10, kiosk::openHomeSettings);
            } else {
                action(modes, "Use as Home app", 10, kiosk::requestHomeMode);
            }
            action(modes, "Pin this app", 8, kiosk::requestScreenPinning);
            if (kiosk.isOwner()) action(modes, "Set up kiosk mode", 8, kiosk::requestEnable);
            else description(modes, "Blocking Android Settings and the notification shade requires managed kiosk mode and device-owner enrollment.", 10);
        }

        if (!kiosk.enabled() && !kiosk.isScreenPinned()) {
            LinearLayout appReturn = card(panel, "App return");
            if (AppReturnService.isRequested(browser)) {
                if (AppReturnService.isAllowed(browser)) {
                    description(appReturn, "On. The Last Pickle Kiosk comes back after app switches. Android can still show notifications.", 6);
                    Switch returnFromSettings = new Switch(browser);
                    returnFromSettings.setText(R.string.return_from_settings);
                    returnFromSettings.setTextColor(TEXT);
                    returnFromSettings.setMinHeight(dp(48));
                    returnFromSettings.setChecked(AppReturnService.returnsFromSettings(browser));
                    returnFromSettings.setOnCheckedChangeListener((view, checked) ->
                            AppReturnService.setReturnsFromSettings(browser, checked));
                    add(appReturn, returnFromSettings, 4);
                    action(appReturn, "Open Android Settings", 6, kiosk::openSettingsForMaintenance);
                } else {
                    description(appReturn, "Allow Last Pickle App Return in Android Accessibility to finish setup.", 6);
                    action(appReturn, "Open Accessibility settings", 10, kiosk::openAccessibilitySettings);
                }
                action(appReturn, "Turn off app return", 10, kiosk::turnOffAppReturn);
            } else {
                description(appReturn, "Bring The Last Pickle Kiosk back after an app switch using Android Accessibility.", 6);
                action(appReturn, "Turn on app return", 10, kiosk::requestAppReturn);
            }
        }

        LinearLayout startup = card(panel, "Startup and wake");
        if (kiosk.enabled() || kiosk.isDefaultHome()) {
            description(startup, "Android opens The Last Pickle Kiosk as Home at startup when the device is unlocked.", 6);
            Switch wake = new Switch(browser);
            wake.setText(R.string.open_on_wake);
            wake.setTextColor(TEXT);
            wake.setMinHeight(dp(48));
            boolean secureLock = kiosk.hasSecureScreenLock();
            wake.setChecked(kiosk.opensOnWake() && !secureLock);
            wake.setEnabled(!secureLock);
            wake.setOnCheckedChangeListener((view, checked) -> kiosk.setOpensOnWake(checked));
            add(startup, wake, 4);
            description(startup, secureLock
                    ? "Android requires your existing screen lock to unlock this phone."
                    : "Skip Android’s swipe screen when this display wakes.", 4);
            if (!kiosk.enabled()) action(startup, "Android security settings", 10, kiosk::openScreenLockSettings);
        } else {
            description(startup, "Set this as the Home app to open your site when Android starts.", 6);
        }
    }

    private void buildDeveloper() {
        BrowserDiagnostics diagnostics = browser.diagnostics();
        LinearLayout developer = card(panels[DEVELOPER], "Diagnostics");
        Switch verbose = new Switch(browser);
        verbose.setText(R.string.detailed_logging);
        verbose.setTextColor(TEXT);
        verbose.setMinHeight(dp(48));
        verbose.setChecked(diagnostics.isVerbose());
        verbose.setOnCheckedChangeListener((view, checked) -> {
            diagnostics.setVerbose(checked);
            refreshLogs();
        });
        add(developer, verbose, 4);
        description(developer, "Include page load milestones and permission decisions.", 4);
        detailLabel(developer, "Page status");
        pageStatus = label("", 14, MUTED, false);
        add(developer, pageStatus, 3);

        LinearLayout logs = card(panels[DEVELOPER], "Event log");
        description(logs, "Up to 100 events stored on this device. Page URLs and page content are excluded.", 6);
        LinearLayout actions = new LinearLayout(browser);
        add(logs, actions, 10);
        rowButton(actions, "Refresh", this::refreshLogs);
        rowButton(actions, "Copy", () -> {
            String entries = diagnostics.read();
            if (entries.isEmpty()) return;
            browser.getSystemService(ClipboardManager.class)
                    .setPrimaryClip(ClipData.newPlainText("Last Pickle Kiosk event log", entries));
            if (Build.VERSION.SDK_INT < 33) Toast.makeText(browser, "Log copied", Toast.LENGTH_SHORT).show();
        });
        rowButton(actions, "Clear", () -> new AlertDialog.Builder(browser)
                .setTitle("Clear the event log?")
                .setNegativeButton("Cancel", null)
                .setPositiveButton("Clear", (dialog, button) -> {
                    diagnostics.clear();
                    refreshLogs();
                }).show());
        logText = label("", 12, TEXT, false);
        logText.setTypeface(Typeface.MONOSPACE);
        logText.setTextIsSelectable(true);
        logText.setPadding(dp(10), dp(10), dp(10), dp(10));
        logText.setBackground(surface(BACKGROUND, 10));
        add(logs, logText, 10);
    }

    private void buildAbout() {
        LinearLayout about = card(panels[ABOUT], "Version information");
        try {
            PackageInfo app = browser.getPackageManager().getPackageInfo(browser.getPackageName(), 0);
            detail(about, "The Last Pickle Kiosk", app.versionName + " (build " + app.getLongVersionCode() + ")");
        } catch (PackageManager.NameNotFoundException error) {
            detail(about, "The Last Pickle Kiosk", "Version unavailable");
        }
        detail(about, "Android", Build.VERSION.RELEASE + " (API " + Build.VERSION.SDK_INT + ")");
        PackageInfo webView = WebView.getCurrentWebViewPackage();
        detail(about, "Android System WebView", webView == null ? "Version unavailable"
                : webView.versionName + "\n" + webView.packageName);
        detail(about, "App package", browser.getPackageName());
    }

    private void refreshLogs() {
        pageStatus.setText(browser.pageStatus());
        String entries = browser.diagnostics().read();
        if (entries.isEmpty()) {
            logText.setText(R.string.empty_event_log);
            return;
        }
        String[] rows = entries.split("\n");
        StringBuilder newestFirst = new StringBuilder(entries.length());
        for (int index = rows.length - 1; index >= 0; index--) {
            if (newestFirst.length() > 0) newestFirst.append('\n');
            newestFirst.append(rows[index]);
        }
        logText.setText(newestFirst);
    }

    private void saveSettings() {
        String homeUrl;
        String savedPages;
        try {
            homeUrl = BrowserSettings.normalizeUrl(home.getText().toString());
        } catch (IllegalArgumentException error) {
            selectTab(BROWSER);
            home.setError("Enter a valid HTTP or HTTPS URL.");
            home.requestFocus();
            return;
        }
        try {
            savedPages = BrowserSettings.normalizePages(pages.getText().toString());
        } catch (IllegalArgumentException error) {
            selectTab(BROWSER);
            pages.setError("Use one valid HTTP or HTTPS URL per line.");
            pages.requestFocus();
            return;
        }
        browser.saveSettings(new BrowserSettings(homeUrl, savedPages,
                orientation.getSelectedItemPosition(), LOAD_SECONDS[load.getSelectedItemPosition()],
                SCREEN_SECONDS[screen.getSelectedItemPosition()], pullToRefresh.isChecked(),
                STATUS_BAR_MODES[statusBar.getSelectedItemPosition()]));
    }

    private EditText field(LinearLayout section, String title, String hint, String value, boolean multiline) {
        EditText input = new EditText(browser);
        input.setId(View.generateViewId());
        detailLabel(section, title).setLabelFor(input.getId());
        input.setInputType(InputType.TYPE_CLASS_TEXT | (multiline
                ? InputType.TYPE_TEXT_FLAG_MULTI_LINE | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
                : InputType.TYPE_TEXT_VARIATION_URI));
        input.setTextSize(15);
        input.setTextColor(TEXT);
        input.setHintTextColor(MUTED);
        input.setText(value);
        input.setHint(hint);
        input.setMinLines(multiline ? 2 : 1);
        input.setMinHeight(dp(48));
        input.setPadding(dp(12), dp(10), dp(12), dp(10));
        input.setBackground(surface(BACKGROUND, 10));
        add(section, input, 5);
        return input;
    }

    private Spinner options(LinearLayout section, String title, String[] values, int selection) {
        Spinner spinner = new Spinner(browser);
        spinner.setId(View.generateViewId());
        detailLabel(section, title).setLabelFor(spinner.getId());
        ArrayAdapter<String> adapter = new ArrayAdapter<>(browser, android.R.layout.simple_spinner_item, values);
        adapter.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item);
        spinner.setAdapter(adapter);
        spinner.setSelection(selection);
        spinner.setMinimumHeight(dp(48));
        add(section, spinner, 4);
        return spinner;
    }

    private int indexOf(int[] values, int selected) {
        for (int index = 0; index < values.length; index++) {
            if (values[index] == selected) return index;
        }
        return 0;
    }

    private LinearLayout column() {
        LinearLayout layout = new LinearLayout(browser);
        layout.setOrientation(VERTICAL);
        return layout;
    }

    private LinearLayout card(LinearLayout panel, String title) {
        LinearLayout section = column();
        section.setPadding(dp(14), dp(14), dp(14), dp(14));
        section.setBackground(surface(SURFACE, 16));
        add(section, label(title, 18, TEXT, true), 0);
        add(panel, section, panel.getChildCount() == 0 ? 0 : 12);
        return section;
    }

    private GradientDrawable surface(int color, int radius) {
        GradientDrawable shape = new GradientDrawable();
        shape.setCornerRadius(dp(radius));
        shape.setColor(color);
        shape.setStroke(dp(1), BORDER);
        return shape;
    }

    private TextView label(String value, float size, int color, boolean bold) {
        TextView view = new TextView(browser);
        view.setText(value);
        view.setTextSize(size);
        view.setTextColor(color);
        if (bold) view.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        return view;
    }

    private TextView detailLabel(LinearLayout section, String title) {
        TextView view = label(title, 14, TEXT, true);
        add(section, view, 12);
        return view;
    }

    private void detail(LinearLayout section, String title, String value) {
        detailLabel(section, title);
        description(section, value, 3);
    }

    private void description(LinearLayout section, String value, int top) {
        add(section, label(value, 14, MUTED, false), top);
    }

    private Button action(LinearLayout section, String title, int top, Runnable callback) {
        Button button = button(title, false, callback);
        add(section, button, top);
        return button;
    }

    private Button rowButton(LinearLayout row, String title, Runnable callback) {
        Button button = button(title, false, callback);
        LayoutParams layout = new LayoutParams(0, -2, 1);
        if (row.getChildCount() > 0) layout.setMarginStart(dp(6));
        row.addView(button, layout);
        return button;
    }

    private Button button(String title, boolean primary, Runnable callback) {
        Button button = new Button(browser);
        button.setText(title);
        button.setAllCaps(false);
        button.setMinimumHeight(dp(48));
        button.setMinHeight(dp(48));
        button.setPadding(dp(8), dp(6), dp(8), dp(6));
        styleButton(button, primary, primary ? ACCENT : BUTTON);
        button.setOnClickListener(view -> callback.run());
        return button;
    }

    private void styleButton(Button button, boolean primary, int background) {
        int[][] states = {{-android.R.attr.state_enabled}, {}};
        button.setTextColor(new ColorStateList(states, new int[]{MUTED, primary ? Color.WHITE : TEXT}));
        button.setBackground(new RippleDrawable(ColorStateList.valueOf(0x33226245), surface(background, 12), null));
    }

    private void add(LinearLayout parent, View view, int top) {
        LayoutParams layout = new LayoutParams(-1, -2);
        layout.topMargin = dp(top);
        parent.addView(view, layout);
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }
}
