package dev.lastpickle.kiosk;

import android.app.Activity;
import android.app.admin.DevicePolicyManager;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import java.util.ArrayList;

public final class EnrollmentActivity extends Activity {
    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        String action = getIntent().getAction();
        if (Build.VERSION.SDK_INT >= 31 && DevicePolicyManager.ACTION_GET_PROVISIONING_MODE.equals(action)) {
            returnFullyManagedMode();
        } else if (DevicePolicyManager.ACTION_ADMIN_POLICY_COMPLIANCE.equals(action)) {
            DevicePolicyManager policy = getSystemService(DevicePolicyManager.class);
            if (policy.isDeviceOwnerApp(getPackageName())) setResult(RESULT_OK);
        }
        finish();
    }

    private void returnFullyManagedMode() {
        if (Build.VERSION.SDK_INT < 31) return;
        int mode = DevicePolicyManager.PROVISIONING_MODE_FULLY_MANAGED_DEVICE;
        ArrayList<Integer> supported = getIntent().getIntegerArrayListExtra(
                DevicePolicyManager.EXTRA_PROVISIONING_ALLOWED_PROVISIONING_MODES);
        if (supported != null && !supported.contains(mode)) return;
        setResult(RESULT_OK, new Intent()
                .putExtra(DevicePolicyManager.EXTRA_PROVISIONING_MODE, mode)
                .putExtra(DevicePolicyManager.EXTRA_PROVISIONING_SENSORS_PERMISSION_GRANT_OPT_OUT, true));
    }
}
