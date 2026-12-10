package dev.dshdot.phone;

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

    void onEvent(AccessibilityEvent ev) {
        int d;
        try { d = ev.getDisplayId(); } catch (Throwable t) { d = 0; }
        touch(d < 0 ? 0 : d);
    }

    /** An action was just taken on {@code display}: quiet is measured from now, not from an older event. */
    void touch(int display) {
        synchronized (lock) {
            last.put(display, System.currentTimeMillis());
            lock.notifyAll();
        }
    }

    /** @return ms since {@code display} went quiet, or -1 when {@code timeoutMs} passed first. */
    long awaitIdle(int display, long idleMs, long timeoutMs) {
        long deadline = System.currentTimeMillis() + timeoutMs;
        synchronized (lock) {
            while (true) {
                long now = System.currentTimeMillis();
                long since = now - last.get(display, 0L);
                if (since >= idleMs) return since;
                if (now >= deadline) return -1;
                try { lock.wait(Math.min(idleMs - since, deadline - now)); }
                catch (InterruptedException ie) { return -1; }
            }
        }
    }
}
