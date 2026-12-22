package dev.dshdot.phone;

import android.accessibilityservice.AccessibilityServiceInfo;
import android.app.UiAutomation;
import android.os.HandlerThread;
import android.os.Looper;

import java.lang.reflect.Constructor;
import java.lang.reflect.Method;

public final class Main {

    /** Started by the host over adb: {@code app_process / dev.dshdot.phone.Main [--socket=name]}. */
    public static void main(String[] args) {
        String socket = "dsh-dot-phone";
        for (String a : args) {
            if (a.startsWith("--socket=")) socket = a.substring("--socket=".length());
        }

        try {
            disableHiddenApiRestrictions();
            if (Looper.getMainLooper() == null) {
                Looper.prepareMainLooper();
            }

            HandlerThread ht = new HandlerThread("dsh-dot-phone-ua");
            ht.start();
            Looper looper = ht.getLooper();

            Class<?> connCls = Class.forName("android.app.UiAutomationConnection");
            Constructor<?> connCtor = connCls.getDeclaredConstructor();
            connCtor.setAccessible(true);
            Object conn = connCtor.newInstance();

            Class<?> iConnCls = Class.forName("android.app.IUiAutomationConnection");

            UiAutomation ua = createUiAutomation(looper, conn, iConnCls);
            connectWithRetry(ua);
            registerShutdownHook(ua);
            enableInteractiveWindows(ua);
            try {
                ua.setRunAsMonkey(true);
            } catch (Throwable t) {
                System.err.println("warn: setRunAsMonkey failed: " + t);
            }

            android.content.Context sysCtx = Binders.systemContext();
            Server.Handlers h = new Server.Handlers();
            h.ctx = sysCtx;
            h.shot = new Screenshot(ua);
            h.dumper = new Dumper(ua, h.shot.displayManager());
            h.input = new Input(ua);
            h.nodes = new NodeActions(ua);
            h.am = new Am(sysCtx);
            h.uiEvents = new UiEvents(ua);
            Server server = new Server(h, socket);

            // The first dump on a cold process costs about a second (class loading); pay it now, not on her first look.
            final Dumper warm = h.dumper;
            Thread warmup = new Thread(new Runnable() {
                @Override public void run() {
                    try { warm.dump(0); } catch (Throwable t) { System.err.println("warn: warmup failed: " + t); }
                }
            }, "dsh-dot-phone-warmup");
            warmup.setDaemon(true);
            warmup.start();

            System.out.println("dsh-dot-phone " + Version.NAME + " ready (sdk=" + android.os.Build.VERSION.SDK_INT + ")");
            server.serve();
        } catch (Throwable t) {
            t.printStackTrace();
            System.exit(2);
        }
    }

    private static UiAutomation createUiAutomation(Looper looper, Object conn, Class<?> iConnCls)
            throws Exception {
        Constructor<UiAutomation> ctor;
        try {
            ctor = UiAutomation.class.getDeclaredConstructor(Looper.class, iConnCls);
        } catch (NoSuchMethodException e) {
            // Newer SDKs may only expose (Context, IUiAutomationConnection); fall back.
            try {
                Class<?> contextCls = Class.forName("android.content.Context");
                Constructor<UiAutomation> ctorCtx =
                        UiAutomation.class.getDeclaredConstructor(contextCls, iConnCls);
                ctorCtx.setAccessible(true);
                Object ctx = getSystemContext();
                return ctorCtx.newInstance(ctx, conn);
            } catch (Throwable t) {
                throw new IllegalStateException(
                        "no usable UiAutomation constructor on SDK "
                                + android.os.Build.VERSION.SDK_INT, t);
            }
        }
        ctor.setAccessible(true);
        return ctor.newInstance(looper, conn);
    }

    private static void enableInteractiveWindows(UiAutomation ua) {
        try {
            AccessibilityServiceInfo info = ua.getServiceInfo();
            if (info == null) return;
            info.flags |= AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS;
            ua.setServiceInfo(info);
        } catch (Throwable t) {
            System.err.println("warn: enableInteractiveWindows failed: " + t);
        }
    }

    private static void connectWithRetry(UiAutomation ua) throws Exception {
        Throwable last = null;
        for (int attempt = 0; attempt < 20; attempt++) {
            try {
                invokeConnect(ua);
                return;
            } catch (java.lang.reflect.InvocationTargetException ite) {
                last = ite.getCause() != null ? ite.getCause() : ite;
                String msg = last.toString();
                if (msg.contains("already registered")) {
                    Thread.sleep(250);
                    continue;
                }
                throw ite;
            }
        }
        throw new IllegalStateException("connect failed after retries", last);
    }

    private static void invokeConnect(UiAutomation ua) throws Exception {
        Method connect;
        try {
            connect = UiAutomation.class.getDeclaredMethod("connect", int.class);
            connect.setAccessible(true);
            connect.invoke(ua, 1);
            return;
        } catch (NoSuchMethodException ignored) {
        }
        connect = UiAutomation.class.getDeclaredMethod("connect");
        connect.setAccessible(true);
        connect.invoke(ua);
    }

    private static void registerShutdownHook(final UiAutomation ua) {
        Runtime.getRuntime().addShutdownHook(new Thread("hs-shutdown") {
            @Override public void run() {
                try {
                    Method disconnect = UiAutomation.class.getDeclaredMethod("disconnect");
                    disconnect.setAccessible(true);
                    disconnect.invoke(ua);
                } catch (Throwable ignored) {}
            }
        });
    }

    private static Object getSystemContext() throws Exception {
        Class<?> at = Class.forName("android.app.ActivityThread");
        Method systemMain = at.getMethod("systemMain");
        Object thread = systemMain.invoke(null);
        Method getSystemContext = at.getMethod("getSystemContext");
        return getSystemContext.invoke(thread);
    }

    private static void disableHiddenApiRestrictions() {
        try {
            Class<?> vmRuntime = Class.forName("dalvik.system.VMRuntime");
            Method getRuntime = vmRuntime.getDeclaredMethod("getRuntime");
            Object runtime = getRuntime.invoke(null);
            Method setExemptions = vmRuntime.getDeclaredMethod(
                    "setHiddenApiExemptions", String[].class);
            setExemptions.invoke(runtime, (Object) new String[]{"L"});
        } catch (Throwable t) {
            System.err.println("warn: could not lift hidden-api restrictions: " + t);
        }
    }

    private Main() {}
}
