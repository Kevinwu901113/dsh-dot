package dev.dshdot.phone;

import android.app.UiAutomation;
import android.graphics.Point;
import android.graphics.Rect;
import android.hardware.display.DisplayManager;
import android.view.Display;
import android.util.SparseArray;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityWindowInfo;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/**
 * The screen of one display as accessibility sees it: every window on it (the app, the keyboard, a dialog), from
 * the top. One display at a time, because a second display keeps apps running that she is not using, and what
 * they show is not what she is looking at. (Handsets read the windows of the default display only.)
 */
public final class Dumper {

    static final int TYPE_APPLICATION = AccessibilityWindowInfo.TYPE_APPLICATION;

    private final UiAutomation ua;
    private final DisplayManager displays;
    private final StringBuilder buf = new StringBuilder(64 * 1024);

    public Dumper(UiAutomation ua, DisplayManager displays) {
        this.ua = ua;
        this.displays = displays;
    }

    /** The windows on {@code display}, topmost first; empty when the display has none or is gone. */
    List<AccessibilityWindowInfo> windows(int display) {
        // A quiet window can still contain cached children from a previous frame.
        if (android.os.Build.VERSION.SDK_INT >= 34) ua.clearCache();
        SparseArray<List<AccessibilityWindowInfo>> all = ua.getWindowsOnAllDisplays();
        List<AccessibilityWindowInfo> ws = all == null ? null : all.get(display);
        if (ws == null) return Collections.emptyList();
        List<AccessibilityWindowInfo> out = new ArrayList<>(ws);
        Collections.sort(out, new java.util.Comparator<AccessibilityWindowInfo>() {
            @Override public int compare(AccessibilityWindowInfo a, AccessibilityWindowInfo b) {
                return Integer.compare(b.getLayer(), a.getLayer());
            }
        });
        return out;
    }

    /** {"display":N,"ts":…,"windows":[{"type","focused","pkg","root":{…}}]} */
    public synchronized String dump(int display) {
        buf.setLength(0);
        JsonOut out = new JsonOut(buf);
        out.beginObj();
        out.num("display", display);
        out.num("ts", System.currentTimeMillis());
        Display d = displays == null ? null : displays.getDisplay(display);
        if (d != null) {
            Point p = new Point();
            d.getRealSize(p);
            out.key("size").beginObj();
            out.num("width", p.x);
            out.num("height", p.y);
            out.num("rotation", d.getRotation());
            out.endObj();
        }
        out.key("windows").beginArr();
        for (AccessibilityWindowInfo w : windows(display)) {
            AccessibilityNodeInfo root = rootOf(w);
            out.beginObj();
            out.num("id", w.getId());
            out.num("type", w.getType());
            out.bool("focused", w.isFocused());
            if (root != null && root.getPackageName() != null) out.str("pkg", root.getPackageName());
            Rect r = new Rect();
            w.getBoundsInScreen(r);
            out.rect("bounds", r.left, r.top, r.right, r.bottom);
            out.key("root");
            Traverse.writeNode(root, out);
            out.endObj();
        }
        out.endArr();
        out.endObj();
        return out.finish();
    }

    /** The package of the topmost app window on {@code display}, or null. */
    public String top(int display) {
        for (AccessibilityWindowInfo w : windows(display)) {
            if (w.getType() != TYPE_APPLICATION) continue;
            AccessibilityNodeInfo root = rootOf(w);
            if (root != null && root.getPackageName() != null) return root.getPackageName().toString();
        }
        return null;
    }

    /** Every piece of visible text on {@code display} (text, then description), one line each, top to bottom. */
    public List<String> lines(int display) {
        List<String> out = new ArrayList<>();
        for (AccessibilityWindowInfo w : windows(display)) collect(rootOf(w), out, 0);
        return out;
    }

    private static void collect(AccessibilityNodeInfo n, List<String> out, int depth) {
        if (n == null || depth > 64) return;
        if (n.isVisibleToUser()) {
            CharSequence t = n.getText();
            if (t != null && t.length() > 0 && !n.isPassword()) out.add(t.toString());
            else {
                CharSequence d = n.getContentDescription();
                if (d != null && d.length() > 0) out.add(d.toString());
            }
        }
        for (int i = 0; i < n.getChildCount(); i++) {
            AccessibilityNodeInfo c;
            try { c = n.getChild(i); } catch (Throwable t) { c = null; }
            collect(c, out, depth + 1);
        }
    }

    private static AccessibilityNodeInfo rootOf(AccessibilityWindowInfo w) {
        try { return w.getRoot(); } catch (Throwable t) { return null; }
    }
}
