package dev.dshdot.phone;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.graphics.Point;
import android.hardware.display.DisplayManager;
import android.net.LocalServerSocket;
import android.net.LocalSocket;
import android.os.SystemClock;
import android.util.Base64;
import android.view.Display;
import android.view.accessibility.AccessibilityNodeInfo;

import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.List;

/**
 * The phone agent's commands (docs/PHONE-AGENT.md §5), on an abstract local socket that only adb can reach: each
 * connection is first checked to come from the shell or root user, because the agent runs as the shell user and
 * anything on the phone that could reach it would act with that. Handsets listened on 127.0.0.1:9008 for anyone
 * and carried shell, messages, contacts and install commands; none of those is here.
 *
 * A request is a 4-byte big-endian length and one UTF-8 line "verb key=value …"; an answer is a 4-byte length and
 * the bytes, "ERR:" first when it failed. `stream` and `watch` keep their connection and only send.
 */
final class Server {

    static final class Handlers {
        Context ctx;
        Dumper dumper;
        Screenshot shot;
        Input input;
        NodeActions nodes;
        Am am;
        UiEvents uiEvents;
    }

    private static final int MAX_CMD = 1 << 20;
    private static final int SHELL_UID = 2000;

    private final Handlers h;
    private final String name;

    Server(Handlers h, String name) {
        this.h = h;
        this.name = name;
    }

    void serve() throws IOException {
        LocalServerSocket ss = new LocalServerSocket(name);
        System.out.println("dsh-dot-phone listening on @" + name);
        while (true) {
            final LocalSocket s = ss.accept();
            int uid;
            try { uid = s.getPeerCredentials().getUid(); } catch (IOException e) { uid = -1; }
            if (uid != 0 && uid != SHELL_UID) {
                System.err.println("refused a connection from uid " + uid);
                try { s.close(); } catch (IOException ignored) {}
                continue;
            }
            Thread t = new Thread(new Runnable() {
                @Override public void run() { handle(s); }
            }, "dsh-dot-phone-conn");
            t.setDaemon(true);
            t.start();
        }
    }

    private void handle(LocalSocket s) {
        try {
            DataInputStream in = new DataInputStream(s.getInputStream());
            DataOutputStream out = new DataOutputStream(s.getOutputStream());
            while (true) {
                int len;
                try { len = in.readInt(); } catch (IOException eof) { break; }
                if (len <= 0 || len > MAX_CMD) { writeFrame(out, err("bad-length:" + len)); break; }
                byte[] buf = new byte[len];
                in.readFully(buf);
                String cmd = new String(buf, StandardCharsets.UTF_8).trim();
                String head = cmd.indexOf(' ') < 0 ? cmd : cmd.substring(0, cmd.indexOf(' '));
                if ("stream".equals(head)) { stream(cmd, out); return; }
                if ("watch".equals(head)) {
                    new Watcher(h.dumper, h.uiEvents, (int) num(cmd, "display", 0), num(cmd, "quiet_ms", 1500)).serve(out);
                    return;
                }
                if ("quit".equals(head)) { writeFrame(out, utf8("bye")); System.exit(0); }
                byte[] resp;
                try { resp = run(head, cmd); }
                catch (Input.Unconfirmed e) { resp = err("input-unconfirmed"); }
                catch (Throwable t) { resp = err(head + ":" + t.getClass().getSimpleName() + ":" + t.getMessage()); }
                writeFrame(out, resp);
            }
        } catch (IOException ignored) {
            // the host went away
        } finally {
            try { s.close(); } catch (IOException ignored) {}
        }
    }

    private byte[] run(String head, String cmd) throws Exception {
        int display = (int) num(cmd, "display", 0);
        switch (head) {
            case "ping":
                return utf8("pong " + Version.NAME + " " + Version.SOURCE);
            case "dump":
                return utf8(h.dumper.dump(display));
            case "top": {
                String pkg = h.dumper.top(display);
                return utf8(pkg == null ? "{}" : "{\"pkg\":" + quote(pkg) + "}");
            }
            case "settle": {
                long waited = h.uiEvents.waits().awaitIdle(display, num(cmd, "idle_ms", 200), num(cmd, "timeout_ms", 1500));
                String dump = h.dumper.dump(display);
                return utf8("{\"waited\":" + waited + "," + h.uiEvents.waits().scroll(display) + dump.substring(1));
            }
            case "apps":
                return utf8(apps());
            // A long press can outlast the quiet window. Start it at release.
            case "tap":
                h.input.tap(xy(cmd, "x"), xy(cmd, "y")); touched(); return ok();
            case "doubletap":
                h.input.tap(xy(cmd, "x"), xy(cmd, "y")); SystemClock.sleep(90); h.input.tap(xy(cmd, "x"), xy(cmd, "y")); touched(); return ok();
            case "longpress":
                h.input.pointerDown(xy(cmd, "x"), xy(cmd, "y")); SystemClock.sleep(num(cmd, "ms", 800)); h.input.pointerUp(xy(cmd, "x"), xy(cmd, "y")); touched(); return ok();
            // Keep the scroll range reported during a swipe.
            case "swipe":
                touched(); h.input.swipe(xy(cmd, "x1"), xy(cmd, "y1"), xy(cmd, "x2"), xy(cmd, "y2"), (int) num(cmd, "ms", 300)); return ok();
            case "drag": {
                // A drag is a long press that then moves: the press picks the thing up, the move carries it.
                int x1 = xy(cmd, "x1"), y1 = xy(cmd, "y1"), x2 = xy(cmd, "x2"), y2 = xy(cmd, "y2");
                long ms = num(cmd, "ms", 600);
                h.input.pointerDown(x1, y1);
                SystemClock.sleep(600);
                for (int i = 1; i <= 12; i++) {
                    SystemClock.sleep(ms / 12);
                    h.input.pointerMove(x1 + (x2 - x1) * i / 12, y1 + (y2 - y1) * i / 12);
                }
                h.input.pointerUp(x2, y2);
                touched(); return ok();
            }
            case "touch": {
                String what = str(cmd, "do", "");
                int x = xy(cmd, "x"), y = xy(cmd, "y");
                if ("down".equals(what)) h.input.pointerDown(x, y);
                else if ("move".equals(what)) h.input.pointerMove(x, y);
                else if ("up".equals(what)) h.input.pointerUp(x, y);
                else return err("touch:do=down|move|up");
                touched(); return ok();
            }
            case "key":
                h.input.keyByName(str(cmd, "name", "")); touched(); return ok();
            case "text":
                touched(); return text(new String(Base64.decode(str(cmd, "b64", ""), Base64.DEFAULT), StandardCharsets.UTF_8));
            case "submit":
                touched(); return h.nodes.imeAction(null);
            case "start": {
                touched();
                String url = str(cmd, "url", null);
                return url != null ? h.am.openUrl(url) : h.am.start(str(cmd, "pkg", null), null, null, 0);
            }
            case "stop":
                return h.am.forceStop(str(cmd, "pkg", ""));
            case "screenshot": {
                if (display == 0 && num(cmd, "w", 0) > 0) {
                    return h.shot.crop(xy(cmd, "x"), xy(cmd, "y"), xy(cmd, "w"), xy(cmd, "h"),
                            xy(cmd, "outW"), xy(cmd, "outH"));
                }
                Screenshot.CaptureArgs a = new Screenshot.CaptureArgs();
                a.longEdge = (int) num(cmd, "size", 0);
                a.format = str(cmd, "format", a.format);
                a.quality = (int) num(cmd, "q", a.quality);
                return h.shot.capture(a, display);
            }
            case "displays":
                return utf8(displays());
            case "display_create": {
                int id = h.shot.createDisplay(str(cmd, "name", "dsh-dot"), (int) num(cmd, "w", 720), (int) num(cmd, "h", 1600), (int) num(cmd, "dpi", 280));
                return utf8("{\"id\":" + id + "}");
            }
            default:
                return err("unknown:" + head);
        }
    }

    /** Set what the focused field holds; what it holds after, or for a password field only how long it is. */
    private byte[] text(String value) {
        AccessibilityNodeInfo f = h.nodes.findInputFocus();
        if (f == null) return err("no-focused-input");
        try {
            if (!h.nodes.setText(f, value)) return err("set_text-rejected");
            // Read back the field that accepted the write, even when another one takes focus.
            if (!f.refresh() || !f.isFocused()) return err("input-unconfirmed");
            CharSequence now = f.isShowingHintText() ? "" : f.getText();
            if (f.isPassword()) return utf8("{\"ok\":true,\"password\":true,\"length\":" + (now == null ? 0 : now.length()) + "}");
            return utf8("{\"ok\":true,\"now\":" + quote(now == null ? "" : now.toString()) + "}");
        } catch (RuntimeException e) { throw new Input.Unconfirmed(); }
    }

    private String apps() {
        PackageManager pm = h.ctx.getPackageManager();
        Intent main = new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER);
        List<ResolveInfo> found = pm.queryIntentActivities(main, 0);
        StringBuilder sb = new StringBuilder(4096);
        JsonOut out = new JsonOut(sb);
        out.beginArr();
        for (ResolveInfo r : found) {
            out.beginObj();
            out.str("pkg", r.activityInfo.packageName);
            CharSequence label;
            try { label = r.loadLabel(pm); } catch (Throwable t) { label = null; }
            out.str("label", label == null ? r.activityInfo.packageName : label);
            out.endObj();
        }
        out.endArr();
        return out.finish();
    }

    private String displays() {
        DisplayManager dm = (DisplayManager) h.ctx.getSystemService(Context.DISPLAY_SERVICE);
        StringBuilder sb = new StringBuilder(512);
        JsonOut out = new JsonOut(sb);
        out.beginArr();
        for (Display d : dm.getDisplays()) {
            Point p = new Point();
            d.getRealSize(p);
            out.beginObj();
            out.num("id", d.getDisplayId());
            out.num("w", p.x);
            out.num("h", p.y);
            out.bool("owned", h.shot.ownedDisplays().contains(d.getDisplayId()));
            out.endObj();
        }
        out.endArr();
        return out.finish();
    }

    private void stream(String cmd, DataOutputStream out) {
        try {
            Screenshot.CaptureArgs a = new Screenshot.CaptureArgs();
            a.longEdge = (int) num(cmd, "size", 0);
            a.quality = (int) num(cmd, "q", a.quality);
            a.fps = (int) num(cmd, "fps", 0);
            if (a.longEdge == 0) a.max = true;
            new Streamer(h.shot, (int) num(cmd, "display", 0), a, out).serve();
        } catch (Throwable t) {
            try { writeFrame(out, err("stream:" + t.getMessage())); } catch (IOException ignored) {}
        }
    }

    /** Actions happen on the main display; quiet is measured from the action, not from an older event. */
    private void touched() { h.uiEvents.waits().touch(0); }

    static void writeFrame(DataOutputStream out, byte[] bytes) throws IOException {
        synchronized (out) {
            out.writeInt(bytes.length);
            out.write(bytes);
            out.flush();
        }
    }

    // ---------- arguments: key=value, a value in double quotes may hold spaces ----------

    static String str(String cmd, String key, String dflt) {
        String pat = key + "=";
        int i = 0;
        while ((i = cmd.indexOf(pat, i)) >= 0) {
            if (i > 0 && Character.isWhitespace(cmd.charAt(i - 1))) {
                int start = i + pat.length();
                if (start < cmd.length() && cmd.charAt(start) == '"') {
                    int end = cmd.indexOf('"', start + 1);
                    return end > 0 ? cmd.substring(start + 1, end) : dflt;
                }
                int end = start;
                while (end < cmd.length() && !Character.isWhitespace(cmd.charAt(end))) end++;
                return cmd.substring(start, end);
            }
            i += pat.length();
        }
        return dflt;
    }

    static long num(String cmd, String key, long dflt) {
        String v = str(cmd, key, null);
        if (v == null) return dflt;
        try { return Long.parseLong(v); } catch (NumberFormatException e) { return dflt; }
    }

    private static int xy(String cmd, String key) {
        String v = str(cmd, key, null);
        if (v == null) throw new IllegalArgumentException("needs " + key);
        return Integer.parseInt(v);
    }

    private static String quote(String s) {
        StringBuilder sb = new StringBuilder();
        new JsonOut(sb).value(s);
        sb.setLength(sb.length() - 1);
        return sb.toString();
    }

    private static byte[] ok() { return utf8("ok"); }
    private static byte[] utf8(String s) { return s.getBytes(StandardCharsets.UTF_8); }
    private static byte[] err(String tail) { return utf8("ERR:" + tail); }
}
