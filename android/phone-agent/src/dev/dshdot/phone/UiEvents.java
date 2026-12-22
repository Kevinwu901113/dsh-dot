package dev.dshdot.phone;

import android.accessibilityservice.AccessibilityServiceInfo;
import android.app.UiAutomation;
import android.view.accessibility.AccessibilityEvent;

import java.util.concurrent.CopyOnWriteArrayList;

/**
 * The one listener UiAutomation allows, shared: every event goes to the per-display wait times
 * ({@link WaitRegistry}) and to whoever watches a display ({@link Watcher}).
 */
final class UiEvents {

    interface Consumer {
        void onEvent(AccessibilityEvent ev);
    }

    private final UiAutomation ua;
    private final WaitRegistry waits = new WaitRegistry();
    private final CopyOnWriteArrayList<Consumer> consumers = new CopyOnWriteArrayList<>();
    private volatile boolean installed;

    UiEvents(UiAutomation ua) {
        this.ua = ua;
        // The wait registry is always-on so we route every event to it.
        consumers.add(new Consumer() {
            @Override public void onEvent(AccessibilityEvent ev) { waits.onEvent(ev); }
        });
        install(); // the waits need events from the start, not from the first watcher
    }

    WaitRegistry waits() { return waits; }

    void subscribe(Consumer c) { consumers.add(c); }

    void unsubscribe(Consumer c) { consumers.remove(c); }

    /** Idempotent: only the first subscribe actually attaches the listener. */
    private synchronized void install() {
        if (installed) return;
        try {
            AccessibilityServiceInfo info = ua.getServiceInfo();
            if (info != null) {
                info.eventTypes |= AccessibilityEvent.TYPE_VIEW_SCROLLED
                                | AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED
                                | AccessibilityEvent.TYPE_WINDOWS_CHANGED
                                | AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED;
                ua.setServiceInfo(info);
            }
            ua.setOnAccessibilityEventListener(new UiAutomation.OnAccessibilityEventListener() {
                @Override public void onAccessibilityEvent(AccessibilityEvent ev) {
                    for (Consumer c : consumers) {
                        try { c.onEvent(ev); } catch (Throwable ignored) {}
                    }
                }
            });
            installed = true;
        } catch (Throwable t) {
            System.err.println("warn: UiEvents install failed: " + t);
        }
    }
}
