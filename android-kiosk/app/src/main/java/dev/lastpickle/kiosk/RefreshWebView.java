package dev.lastpickle.kiosk;

import android.content.Context;
import android.view.MotionEvent;
import android.view.ViewConfiguration;
import android.webkit.WebView;
import java.util.function.BooleanSupplier;

@android.annotation.SuppressLint("ViewConstructor")
final class RefreshWebView extends WebView {
    private final BooleanSupplier canRefresh;
    private final Runnable refresh;
    private final int touchSlop;
    private final float refreshDistance;
    private boolean tracking;
    private float startX;
    private float startY;

    RefreshWebView(Context context, BooleanSupplier canRefresh, Runnable refresh) {
        super(context);
        this.canRefresh = canRefresh;
        this.refresh = refresh;
        touchSlop = ViewConfiguration.get(context).getScaledTouchSlop();
        refreshDistance = 96 * getResources().getDisplayMetrics().density;
    }

    @Override
    public boolean dispatchTouchEvent(MotionEvent event) {
        switch (event.getActionMasked()) {
            case MotionEvent.ACTION_DOWN -> {
                tracking = event.getToolType(0) == MotionEvent.TOOL_TYPE_FINGER
                        && canRefresh.getAsBoolean() && !canScrollVertically(-1);
                startX = event.getX();
                startY = event.getY();
            }
            case MotionEvent.ACTION_MOVE -> {
                float down = event.getY() - startY;
                float sideways = Math.abs(event.getX() - startX);
                if (canScrollVertically(-1) || down < -touchSlop
                        || sideways > Math.max(touchSlop, down)) tracking = false;
            }
            case MotionEvent.ACTION_UP -> {
                float down = event.getY() - startY;
                boolean pulled = tracking && down >= refreshDistance
                        && down > Math.abs(event.getX() - startX);
                tracking = false;
                if (pulled && !canScrollVertically(-1) && canRefresh.getAsBoolean()) {
                    MotionEvent cancel = MotionEvent.obtain(event);
                    cancel.setAction(MotionEvent.ACTION_CANCEL);
                    super.dispatchTouchEvent(cancel);
                    cancel.recycle();
                    refresh.run();
                    return true;
                }
            }
            case MotionEvent.ACTION_POINTER_DOWN, MotionEvent.ACTION_CANCEL -> tracking = false;
            default -> { }
        }
        return super.dispatchTouchEvent(event);
    }
}
