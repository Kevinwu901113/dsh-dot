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
 * screen), what it shows is taken as the new baseline and not sent: she has seen it, or it was already there.
 */
final class Watcher implements UiEvents.Consumer {

    private final Dumper dumper;
    private final UiEvents events;
    private final int display;
    private final long quietMs;
    private final Object lock = new Object();
    private boolean dirty;
    private List<String> baseline;
    private String baselinePkg;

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
                synchronized (lock) {
                    while (!dirty) lock.wait(30_000);
                    dirty = false;
                }
                events.waits().awaitIdle(display, quietMs, 60_000);
                byte[] msg = check();
                // An empty frame now and then: a closed connection shows here, not on the next change.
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
        baseline = dumper.lines(display);
    }

    private byte[] check() {
        String pkg = dumper.top(display);
        List<String> now = dumper.lines(display);
        boolean sameApp = pkg != null && pkg.equals(baselinePkg);
        List<String> added = sameApp ? added(baseline, now) : new ArrayList<String>();
        baseline = now;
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

    /** The lines of {@code now} beyond those of {@code before}, counted: a line shown twice now and once before is one. */
    static List<String> added(List<String> before, List<String> now) {
        Map<String, Integer> had = new HashMap<>();
        for (String l : before) had.put(l, had.containsKey(l) ? had.get(l) + 1 : 1);
        List<String> out = new ArrayList<>();
        for (String l : now) {
            Integer n = had.get(l);
            if (n != null && n > 0) had.put(l, n - 1);
            else out.add(l);
        }
        return out;
    }
}
