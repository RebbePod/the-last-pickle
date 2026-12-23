package dev.lastpickle.kiosk;

import android.content.Context;
import android.content.SharedPreferences;
import java.net.URI;
import java.util.LinkedHashSet;
import java.util.Locale;

record BrowserSettings(String home, String pages, int orientation, int loadTimeout, int screenTimeout,
                       boolean pullToRefresh, int statusBarMode) {
    static final int STATUS_BAR_HIDE_WHILE_BROWSING = 0;
    static final int STATUS_BAR_ALWAYS_HIDE = 1;
    static final int STATUS_BAR_ALWAYS_SHOW = 2;

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences("browser_settings", Context.MODE_PRIVATE);
    }

    static BrowserSettings read(Context context) {
        SharedPreferences prefs = prefs(context);
        return new BrowserSettings(
                prefs.getString("home", ""),
                prefs.getString("pages", ""),
                prefs.getInt("orientation", 0),
                prefs.getInt("load_timeout", 30),
                prefs.getInt("screen_timeout", 0),
                prefs.getBoolean("pull_to_refresh", false),
                prefs.getInt("status_bar_mode", STATUS_BAR_HIDE_WHILE_BROWSING)
        );
    }

    void save(Context context) {
        prefs(context).edit()
                .putString("home", home)
                .putString("pages", pages)
                .putInt("orientation", orientation)
                .putInt("load_timeout", loadTimeout)
                .putInt("screen_timeout", screenTimeout)
                .putBoolean("pull_to_refresh", pullToRefresh)
                .putInt("status_bar_mode", statusBarMode)
                .apply();
    }

    static String normalizeUrl(String input) {
        String value = input.trim();
        if (!value.matches("(?s)^[a-zA-Z][a-zA-Z0-9+.-]*://.*")) {
            value = "https://" + value;
        }

        URI uri = URI.create(value);
        String scheme = uri.getScheme().toLowerCase(Locale.ROOT);
        if ((!scheme.equals("https") && !scheme.equals("http"))
                || uri.getHost() == null || uri.getRawUserInfo() != null
                || uri.getPort() == 0 || uri.getPort() > 65535) {
            throw new IllegalArgumentException("Enter a valid HTTP or HTTPS address.");
        }
        return scheme + uri.toASCIIString().substring(uri.getScheme().length());
    }

    static String normalizePages(String input) {
        LinkedHashSet<String> pages = new LinkedHashSet<>();
        for (String line : input.split("\\R")) {
            if (!line.trim().isEmpty()) pages.add(normalizeUrl(line));
        }
        return String.join("\n", pages);
    }
}
