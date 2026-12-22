package dev.dshdot.phone;

import android.os.SystemClock;
import android.util.SparseLongArray;
import android.view.accessibility.AccessibilityEvent;

/**
 * When each display last showed an accessibility event, and "wait until this display has been quiet for N ms".
 * Kept per display: an app kept running on a second display (a busy group chat) sends events all the time, and
 * the display she is using would never count as quiet if those counted. (Handsets kept one time for all.)
 */
final class WaitRegistry {

    private final Object lock = new Object();
    private final SparseLongArray last = new SparseLongArray();

    // Input is on display 0 only. Save facts from this gesture, not the events or their source nodes.
    private String scroll = "";

    void onEvent(AccessibilityEvent ev) {
        int d;
        try { d = ev.getDisplayId(); } catch (Throwable t) { d = 0; }
        synchronized (lock) {
            if (d <= 0 && ev.getEventType() == AccessibilityEvent.TYPE_VIEW_SCROLLED) {
                scroll = "\"scroll\":[" + ev.getWindowId() + "," + ev.getFromIndex() + "," + ev.getToIndex()
                        + "," + ev.getItemCount() + "," + ev.getScrollDeltaX() + "," + ev.getScrollDeltaY() + "],";
            }
            mark(d < 0 ? 0 : d);
        }
    }

    String scroll(int display) {
        synchronized (lock) { return display == 0 ? scroll : ""; }
    }

    private void mark(int display) {
        last.put(display, SystemClock.uptimeMillis());
        lock.notifyAll();
    }

    /** An action was just taken on {@code display}: quiet is measured from now, not from an older event. */
    void touch(int display) {
        synchronized (lock) {
            if (display == 0) scroll = "";
            mark(display);
        }
    }

    /** @return ms since {@code display} went quiet, or -1 when {@code timeoutMs} passed first. */
    long awaitIdle(int display, long idleMs, long timeoutMs) {
        long deadline = SystemClock.uptimeMillis() + timeoutMs;
        synchronized (lock) {
            while (true) {
                long now = SystemClock.uptimeMillis();
                long since = now - last.get(display, 0L);
                if (since >= idleMs) return since;
                if (now >= deadline) return -1;
                try { lock.wait(Math.min(idleMs - since, deadline - now)); }
                catch (InterruptedException ie) { return -1; }
            }
        }
    }
}
