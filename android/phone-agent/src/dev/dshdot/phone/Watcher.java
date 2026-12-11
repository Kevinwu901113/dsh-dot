package dev.dshdot.phone;

import android.view.accessibility.AccessibilityEvent;

import java.io.DataOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * One display watched for what changes on it: after its screen changed and then stayed quiet for {@code quietMs},
 * the lines of text that are on it now and were not before are sent, as {"display","ts","pkg","added":[…]}.
 * Nothing is read in between (no polling): the accessibility events say when to look.
 *
 * It does not know any app: no unread badges, no conversation order. Whether "added" means someone wrote to her is
 * hers to judge. When another app comes onto the display (moved there, or back after she used it on the main
 * screen), what it shows is taken as the new baseline and not sent: she has seen it, or it was already there. What
 * counts as new: Lines.
 */
final class Watcher implements UiEvents.Consumer {

    private final Dumper dumper;
    private final UiEvents events;
    private final int display;
    private final long quietMs;
    private final Object lock = new Object();
    private boolean dirty;
    private final Lines lines = new Lines();
    private String baselinePkg;
    private long arrivedAt;
    /** How long after an app comes onto the display what it shows is still taken as the baseline: it draws its list in
     *  steps (12-11: a whole 多闪 list sent as news right after it was moved back). */
    private static final long ARRIVING_MS = 5_000;

    Watcher(Dumper dumper, UiEvents events, int display, long quietMs) {
        this.dumper = dumper;
        this.events = events;
        this.display = display;
        this.quietMs = Math.max(100, quietMs);
    }

    @Override public void onEvent(AccessibilityEvent ev) {
        int d;
        try { d = ev.getDisplayId(); } catch (Throwable t) { return; }
        if (d != display) return;
        synchronized (lock) { dirty = true; lock.notifyAll(); }
    }

    /** Runs on the connection's thread until the connection closes. */
    void serve(DataOutputStream out) {
        events.subscribe(this);
        try {
            rebase();
            while (true) {
                boolean changed;
                synchronized (lock) {
                    if (!dirty) lock.wait(30_000);
                    changed = dirty;
                    dirty = false;
                }
                byte[] msg = null;
                if (changed) {
                    events.waits().awaitIdle(display, quietMs, 60_000);
                    msg = check();
                }
                // An empty frame at least every 30 s: the host knows the watch is alive, and a closed connection shows
                // here, not on the next change.
                Server.writeFrame(out, msg == null ? new byte[0] : msg);
            }
        } catch (IOException | InterruptedException closed) {
            // the host went away
        } finally {
            events.unsubscribe(this);
        }
    }

    private void rebase() {
        baselinePkg = dumper.top(display);
        lines.rebase(dumper.lines(display));
        arrivedAt = System.currentTimeMillis();
    }

    private byte[] check() {
        String pkg = dumper.top(display);
        List<String> now = dumper.lines(display);
        List<String> added;
        if (pkg == null || !pkg.equals(baselinePkg)) { lines.rebase(now); arrivedAt = System.currentTimeMillis(); added = new ArrayList<String>(); }
        else {
            added = lines.news(now);
            if (System.currentTimeMillis() - arrivedAt < ARRIVING_MS) added.clear();
        }
        baselinePkg = pkg;
        if (added.isEmpty()) return null;
        StringBuilder sb = new StringBuilder(256);
        JsonOut out = new JsonOut(sb);
        out.beginObj();
        out.num("display", display);
        out.num("ts", System.currentTimeMillis());
        out.str("pkg", pkg);
        out.key("added").beginArr();
        for (String line : added) out.value(line);
        out.endArr();
        out.endObj();
        return out.finish().getBytes(StandardCharsets.UTF_8);
    }

}
