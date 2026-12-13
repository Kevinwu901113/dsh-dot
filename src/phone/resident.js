// dsh-dot/phone resident apps (docs/PHONE-AGENT.md §8): apps kept open on a display of her phone's own that nobody
// looks at, so they stay in front (an app in front is not frozen, and keeps its connection), with what newly shows
// on that display told to her as a notice. Android does not post a notification for an app in front, and some apps
// (多闪) post none at all once they are in the background — this is how she still hears from them.
//
// The display belongs to the agent on the phone (agent.js): it is made by the agent and goes with it, and the apps
// on it come back to the main display then; the next check makes it again. Where the apps are and moving them is done
// over adb (`dumpsys activity`, `am start --display`, `am display move-stack`), which needs no UiAutomation.
//
// An app of these that she opens comes to the main display (front); it goes back when the hand that used the phone
// is done (putBack, from the trunk), or after the phone has been left alone a minute (the check every 15 s).

/** The tasks of `dumpsys activity activities`, each display's from the top: [{ display, task, pkg }]. */
export function tasksOf(text) {
  const out = [];
  const active = String(text ?? '').split('  ResumedActivity:')[0];
  const parts = active.split(/^Display #(\d+) \(activities from top to bottom\):/m);
  for (let i = 1; i < parts.length; i += 2) {
    for (const m of parts[i + 1].matchAll(/^\s*\* Task\{\S+ #(\d+) type=standard A=\d+:([\w.]+)[\s}]/gm)) out.push({ display: Number(parts[i]), task: Number(m[1]), pkg: m[2] });
  }
  return out;
}

/**
 * @param o.pkgs    () => the packages to keep there (the setting; [] = none, nothing is made)
 * @param o.shell   async (cmd) => stdout of `adb shell cmd`
 * @param o.agent   the agent (agent.js): json(cmd), listen(cmd, onFrame, onClose)
 * @param o.notice  ({ pkg, title, text }) => void — what showed on the display, an app's lines of `mergeMs` as one
 */
export function createResident({ pkgs, shell, agent, notice, audit = () => {}, logger = {}, now = Date.now, size = { w: 720, h: 1600, dpi: 280 }, mergeMs = 10_000, idleMs = 60_000, checkMs = 15_000 }) {
  let display = null, watching = null, lastUsed = 0, timer = null, running = null;
  let generation = 0; // stop invalidates even a check already waiting for the phone
  const pending = new Map(); let flushAt = null;

  // What she typed, the last ten minutes: a chat list shows her own last message as the conversation's newest line,
  // and that is not someone writing to her. Its start only, on one line: a list cuts a long message short.
  const typed = [];
  const hers = (line) => typed.some((w) => now() - w.at < 600_000 && line.includes(w.text));
  const flush = () => {
    flushAt = null;
    for (const [pkg, lines] of pending) { const text = lines.filter((l) => !hers(l)).join('\n'); if (text) notice({ pkg, title: '', text }); }
    pending.clear();
  };
  const heard = (buf) => {
    let w; try { w = JSON.parse(buf.toString('utf8')); } catch { return; }
    const lines = (w.added ?? []).map((l) => String(l).trim()).filter(Boolean);
    if (!w.pkg || !lines.length || !pkgs().includes(w.pkg)) return;
    pending.set(w.pkg, [...(pending.get(w.pkg) ?? []), ...lines]);
    if (!flushAt) { flushAt = setTimeout(flush, mergeMs); flushAt.unref?.(); }
  };

  async function ensureDisplay(run) {
    if (display !== null && (await agent.json('displays')).some((d) => d.id === display && d.owned)) return;
    if (run !== generation) return;
    watching?.(); watching = null;
    const created = (await agent.json(`display_create name=dsh-dot-resident w=${size.w} h=${size.h} dpi=${size.dpi}`)).id;
    if (run !== generation) return;
    display = created;
    audit({ kind: 'resident-display', display });
  }
  async function ensureWatch() {
    if (watching) return;
    const mine = display;
    let close;
    close = await agent.listen(`watch display=${mine} quiet_ms=1500`, heard, () => { if (watching === close) watching = null; }, { quietMs: 150_000 });
    if (display === mine) watching = close; else close();
  }
  const resolve = async (pkg) => String(await shell(`cmd package resolve-activity --brief -c android.intent.category.LAUNCHER ${pkg}`)).trim().split('\n').pop().trim();

  /** Make the display if it is not there, start the apps that are not running on it, and move back those on the
   * main display — unless the phone was used within the last minute (`force`: whatever). */
  async function check(run, { force = false } = {}) {
    const want = pkgs();
    if (!want.length || run !== generation) return;
    await ensureDisplay(run);
    if (run !== generation) return;
    await ensureWatch();
    const tasks = tasksOf(await shell('dumpsys activity activities'));
    for (const pkg of want) {
      if (run !== generation) return;
      const t = tasks.find((x) => x.pkg === pkg);
      if (!t) {
        const comp = await resolve(pkg);
        if (run !== generation) return;
        if (!comp.includes('/')) continue; // not installed
        await shell(`am start --display ${display} -n ${comp}`);
        audit({ kind: 'resident-start', pkg, display });
      } else if (t.display !== display && (force || now() - lastUsed >= idleMs)) {
        await shell(`am display move-stack ${t.task} ${display}`);
        audit({ kind: 'resident-back', pkg, from: t.display, display });
      }
    }
  }
  const safely = (o) => {
    // one at a time; a check asked for while one runs waits for it
    const run = generation;
    const checkNow = (running ?? Promise.resolve()).then(() => check(run, o));
    running = checkNow.catch((err) => { logger.debug?.(`resident apps: ${err.message}`); });
    return o?.report ? checkNow : running;
  };

  return {
    has: (pkg) => pkgs().includes(pkg),
    /** She typed this on her phone (any app): kept ten minutes, so it is not told to her as news. */
    wrote(text) {
      const start = String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, 12);
      if ([...start].length >= 2) { typed.push({ text: start, at: now() }); if (typed.length > 30) typed.shift(); }
    },
    /** The phone is being used (a tool, a tap in the live view): nothing is moved back for a minute. */
    used() { lastUsed = now(); },
    /** One of these apps to the main display, in front (opening it). → true if it was running on its display. */
    async front(pkg) {
      lastUsed = now();
      if (!pkgs().includes(pkg) || display === null) return false;
      const t = tasksOf(await shell('dumpsys activity activities')).find((x) => x.pkg === pkg);
      if (!t || t.display === 0) return false;
      await shell(`am display move-stack ${t.task} 0`);
      audit({ kind: 'resident-front', pkg });
      return true;
    },
    /** What the check every `checkMs` does: moved back only if the phone was left alone a minute. */
    check: () => safely(),
    /** The hand that used the phone is done: back to their display now. */
    putBack: () => safely({ force: true, report: true }),
    /** The phone is up: make it all, and check every `checkMs`. */
    start() {
      if (timer || !pkgs().length) return;
      void safely({ force: true });
      timer = setInterval(() => void safely(), checkMs); timer.unref?.();
    },
    /** The phone is going down (or the plugin): what was heard is told, the rest let go. */
    stop() {
      generation++; clearInterval(timer); timer = null;
      watching?.(); watching = null; display = null;
      if (flushAt) { clearTimeout(flushAt); flush(); }
    },
  };
}
