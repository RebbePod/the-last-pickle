package dev.lastpickle.kiosk;

import android.content.Context;
import android.content.SharedPreferences;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;

final class BrowserDiagnostics {
    private static final int MAX_EVENTS = 100;
    private static final DateTimeFormatter TIME = DateTimeFormatter.ofPattern("MM-dd HH:mm:ss");
    private final SharedPreferences preferences;

    BrowserDiagnostics(Context context) {
        preferences = context.getSharedPreferences("browser_diagnostics", Context.MODE_PRIVATE);
    }

    boolean isVerbose() {
        return preferences.getBoolean("verbose", false);
    }

    void setVerbose(boolean enabled) {
        preferences.edit().putBoolean("verbose", enabled).apply();
        record(enabled ? "Detailed logging enabled" : "Detailed logging disabled");
    }

    // Callers supply fixed event labels and numeric status codes.
    synchronized void record(String event) {
        String entries = read() + LocalDateTime.now().format(TIME) + "  " + event + "\n";
        int start = entries.length();
        for (int count = 0; count < MAX_EVENTS && start > 0; count++) {
            start = entries.lastIndexOf('\n', start - 2) + 1;
        }
        preferences.edit().putString("events", entries.substring(start)).apply();
    }

    void trace(String event) {
        if (isVerbose()) record(event);
    }

    String read() {
        return preferences.getString("events", "");
    }

    synchronized void clear() {
        preferences.edit().remove("events").apply();
    }
}
