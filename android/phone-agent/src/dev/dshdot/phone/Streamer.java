package dev.dshdot.phone;

import java.io.DataOutputStream;
import java.io.IOException;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;

/**
 * One streaming session over one client socket. Subscribes to a {@link
 * Screenshot.Mirror}'s frame events; each new frame is encoded as JPEG and
 * pushed as a length-prefixed payload over {@code out}. Blocks the calling
 * thread until the client disconnects.
 */
final class Streamer {

    private static final Object WAKE = new Object();

    private final Screenshot shot;
    private final int display;
    private final Screenshot.CaptureArgs args;
    private final DataOutputStream out;

    Streamer(Screenshot shot, int display, Screenshot.CaptureArgs args, DataOutputStream out) {
        this.shot = shot;
        this.display = display;
        this.args = args;
        this.out = out;
    }

    /** Upper bound on time between wake checks. Doubles as a keep-alive on
     *  idle screens: we always re-encode and send the cached frame, which
     *  also surfaces a closed socket within this interval. */
    private static final long IDLE_INTERVAL_MS = 500L;

    void serve() throws Exception {
        // capacity 1 — multiple frame events coalesce into one wake.
        final LinkedBlockingQueue<Object> wake = new LinkedBlockingQueue<>(1);
        Screenshot.FrameListener listener = new Screenshot.FrameListener() {
            @Override public void onFrame() {
                wake.offer(WAKE);
            }
        };
        Screenshot.Mirror mirror = null;
        long interval = args.fps > 0 ? 1_000_000_000L / args.fps : 0L;
        try {
            while (true) {
                Screenshot.Mirror current = shot.mirrorFor(args, display);
                if (interval == 0 && current != mirror) {
                    if (mirror != null) mirror.unsubscribe(listener);
                    mirror = current;
                    mirror.subscribe(listener);
                }
                long start = System.nanoTime();
                sendOne(current);
                if (interval > 0) {
                    // With a requested rate, sample the latest frame once per tick.
                    TimeUnit.NANOSECONDS.sleep(interval - (System.nanoTime() - start));
                } else {
                    wake.poll(IDLE_INTERVAL_MS, TimeUnit.MILLISECONDS);
                }
            }
        } catch (IOException disconnected) {
            // Normal: client closed the socket.
        } catch (InterruptedException ie) {
            Thread.currentThread().interrupt();
        } finally {
            if (mirror != null) mirror.unsubscribe(listener);
        }
    }

    private void sendOne(Screenshot.Mirror mirror) throws IOException {
        byte[] jpeg;
        try {
            jpeg = mirror.encodeLatest("jpeg", args.quality);
        } catch (IllegalStateException noFrame) {
            // Mirror hasn't received a frame yet — skip this tick.
            return;
        }
        out.writeInt(jpeg.length);
        out.write(jpeg);
        out.flush();
    }
}
