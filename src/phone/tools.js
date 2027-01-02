// dsh-dot/phone/tools: her phone as seven tools that are simply good to use (phone_look, phone_tap, phone_type,
// phone_swipe, phone_key, phone_open, phone_wait). Nothing about the phone is said anywhere else: the tools'
// descriptions (src/prompts/phone.*-tool.txt) and what they return are all a hand gets.
//
// One way of seeing the screen, in every result: the app in front on the first line, then one element a line,
// `[n] kind「words」(x,y)` — x, y the element's centre in screen pixels, the one coordinate convention there is. Every
// action answers with the screen after it (read once it has stopped changing, bounded), and says plainly when nothing
// changed. A number counts on the screen last given; a number or a text is looked up again in a fresh read just before
// the action (by window and control, or by words and position), so what is pressed is what was meant, and the line a valve reads
// (lands) names the same element the press goes to. A failure answers with the screen as it is and one sentence.
//
// The phone itself is a backend (phone.js: the agent on the phone, agent.js, else adb); tests give a fake one:
//   ready() → '' | why not          read() → { items (typing.js shape), app: { pkg, name? } | null, size?: { width, height, rotation } }
//   size() → { width, height }      apps() → [{ pkg, name }]
//   tap(x, y) · doubleTap(x, y) · longPress(x, y, ms) · swipe(x1, y1, x2, y2) · drag(x1, y1, x2, y2) · key(BACK | HOME |
//   ENTER | BACKSPACE | APP_SWITCH) · gesture({ points, holdMs, moveMs, stayMs, beforeUp }) → ms it took (one touch, down at the
//   first point, through the rest, up at the last) · launch(pkg) · stop(pkg) · openLink(url) · type(text, { clear, submit }) (typing.js)
//   picture(size) → { data, mediaType }  (the whole screen)   zoom({ x, y, w, h }, size, source?) → { data, mediaType, scale }
import { head } from '../cut.js';
import { deviceTools } from '../lands.js';
import { withPicture } from '../pictures.js';
import { fill, prompt, table } from '../prompts.js';
import { KNOWN_APPS } from './apps.js';
import { hasCursor, isField } from './typing.js';

export const LINES_MAX = 60, UNTIL_MAX = 8, WAIT_MAX_S = 60, HOLD_MAX_S = 10, MOVE_MAX_S = 20;
const LABEL_LIMIT = 40;
const TOP = 100; // the status bar (signal, battery, clock) is not what she is looking at
const KINDS = [['switch', /Switch|Toggle/i], ['check', /CheckBox/i], ['radio', /RadioButton/i], ['button', /Button/i], ['image', /Image/i], ['tab', /Tab/i], ['web', /WebView/i]];
const KEYS = { back: 'BACK', home: 'HOME', enter: 'ENTER', delete: 'BACKSPACE', recent: 'APP_SWITCH' };
const DISTANCE = { short: 0.25, half: 0.5, long: 0.75 };
const DIRECTIONS = ['up', 'down', 'left', 'right'];
// Copy any address as printed. A bare string of digits is text, including when no label matches.
function address(value) {
  if (typeof value !== 'string') return value;
  const s = value.trim();
  if (s.startsWith('「') && s.endsWith('」')) return s.slice(1, -1);
  if (/^\[[1-9]\d*\]$/.test(s)) return Number(s.slice(1, -1));
  if (/^\(.*\)$|^\[.*\]$/.test(s)) {
    const xy = s.slice(1, -1).split(',');
    if (xy.length === 2 && xy.every((v) => /^-?\d+(?:\.\d+)?$/.test(v.trim()))) return xy.map(Number);
  }
  return s;
}

function reference(value) {
  const target = address(value);
  if (Number.isSafeInteger(target) && target > 0) return value;
  if (Array.isArray(target) && target.length === 2 && target.every(Number.isFinite)) return value;
}

const squash = (s) => String(s ?? '').replace(/\s+/g, '').toLowerCase();
/** One line of phone.said (key=text), filled. */
export const said = (key, vars = {}) => { const t = table('phone.said')[key]; return t === undefined ? key : fill(t, vars, 'phone.said'); };

/** The kind word of an element (phone.kinds): by the class its reader names, else 字 for words, 框 for none. */
export function kindOf(it) {
  const k = table('phone.kinds');
  if (isField(it)) return k.input;
  const hit = KINDS.find(([, re]) => re.test(String(it?.type ?? '')))?.[0];
  return hit ? k[hit] : it?.words ? k.text : k.other;
}

const marksOf = (it) => ['focused', 'selected', 'checked', 'unchecked', 'disabled', 'password'].filter((k) => it[k]);

/**
 * What is on the screen as she is given it: app content including the top edge, the same words at the same
 * place once, top to bottom then left to right, numbered from 1; at most `max` listed, what is left out counted.
 * → { all: [{ n, words, kind, x, y, w?, h?, … }], list (the first `max`), rows, more: { below, above, cap }, sig }
 */
export function layout(items, { width = 0, height = 0, max = LINES_MAX, window } = {}) {
  const all = [], seen = new Set(), more = { below: 0, above: 0, side: 0, cap: 0 };
  for (const it of items ?? []) {
    if (height && it.y >= height) { more.below++; continue; }
    if (it.y < 0) { more.above++; continue; }
    if (it.y < TOP && (window == null || it.window !== window)) continue; // The app can extend under the status bar.
    if (width && (it.x < 0 || it.x >= width)) { more.side++; continue; }
    // A clickable parent and its caption can both announce the same label. A display row alone isn't a control.
    const owner = it.words && !isField(it) && it.control?.group;
    const key = `${it.window ?? ''}:${it.words}@${owner ? 'c' + owner : [Math.round(it.x / 20), Math.round(it.y / 20)]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    all.push({ ...it, kind: kindOf(it) });
  }
  all.sort((p, q) => Math.round(p.y / 20) - Math.round(q.y / 20) || p.x - q.x);
  all.forEach((it, i) => { it.n = i + 1; });
  const list = all.slice(0, max);
  more.cap = all.length - list.length;
  // Keep spatial numbers and tap targets. Only the presentation puts labels of one clickable control together.
  const rows = [...Map.groupBy(list, (i) => i.group ?? i).values()];
  const sig = JSON.stringify([more, rows.map((row) => row.map((i) => [i.n, i.window, i.kind, i.words, !!i.control, Math.round(i.x / 10), Math.round(i.y / 10), ...marksOf(i)]))]);
  return { all, list, rows, more, sig };
}

/** One element as she reads it: [n] kind「words」(x,y) and the states that hold. */
export function itemLine(it) {
  const words = it.words.length > LABEL_LIMIT ? `${head(it.words, LABEL_LIMIT)}…` : it.words;
  const st = table('phone.kinds');
  const marks = marksOf(it).map((k) => k === 'focused' && !isField(it) ? st.focus : st[k]);
  return `${it.n ? `[${it.n}] ` : ''}${it.kind}「${words}」(${it.x},${it.y})${marks.length ? ` ${marks.join(' ')}` : ''}`;
}

/** The lines of a screen under the first: one line per control, then one line for what was not listed. */
export function screenText(view) {
  if (!view) return said('unread');
  if (!view.list.length) return said('empty');
  const { below, above, side, cap } = view.more;
  const where = [below && said('more.below', { n: below }), above && said('more.above', { n: above }), side && said('more.side', { n: side }), cap && said('more.cap', { n: cap, max: LINES_MAX })].filter(Boolean);
  const lines = view.rows.map((row) => row.map(itemLine).join(' '));
  return [...lines, ...(where.length ? [said('more', { n: below + above + side + cap, where: where.join('、') })] : [])].join('\n');
}

/** The element a point is on: the smallest that holds it, else the nearest within a finger's reach. */
export function itemAt(items, x, y, reach = 120) {
  let inside = null, area = Infinity, best = null, bd = Infinity;
  for (const it of items ?? []) {
    if (!it?.words) continue;
    if (it.w > 0 && it.h > 0 && Math.abs(x - it.x) <= it.w / 2 && Math.abs(y - it.y) <= it.h / 2 && it.w * it.h < area) { inside = it; area = it.w * it.h; }
    const d = Math.hypot(it.x - x, it.y - y);
    if (d < bd) { bd = d; best = it; }
  }
  return inside ?? (best && bd <= reach ? best : null);
}

/** An app asked for by name or package, among the installed: { app } | { many: [...] } | {} (none). */
export function findApp(apps, asked) {
  const want = squash(asked);
  if (!want) return {};
  const byPkg = apps.find((a) => squash(a.pkg) === want);
  if (byPkg) return { app: byPkg };
  const exact = apps.filter((a) => squash(a.name) === want);
  if (exact.length === 1) return { app: exact[0] };
  const known = Object.entries(KNOWN_APPS.labels).find(([k]) => squash(k) === want)?.[1];
  const kept = known && apps.find((a) => a.pkg === known);
  if (kept) return { app: kept };
  const part = exact.length ? exact : apps.filter((a) => a.name && (squash(a.name).includes(want) || want.includes(squash(a.name))));
  return part.length === 1 ? { app: part[0] } : part.length ? { many: part } : {};
}

/**
 * The seven tools over a backend. → { run(tool, input) → { text, image?, error?, receipt? }, lands(tool, input) → line }.
 * `sleep`/`now`: the clock (tests give their own); `settle`: how the screen is waited on after an action.
 */
export function createPhoneTools(options) {
  return deviceTools(() => phoneView(options));
}

// A preview is local to this invocation. Its reader never touches the device.
function progress(exec) {
  if (!exec?.dotObserve) return;
  let latest = '', hasScreen = false;
  const read = () => {
    if (exec.signal?.aborted || exec.dotCurrent?.() === false || exec.dotPrivate?.() === false) return '';
    return latest;
  };
  return (text, screen = false) => {
    // Direct falls back to the first observation for an empty preview.
    // Invalidate only a previously visible screen, without disclosing the new one.
    if (!text && !hasScreen) return;
    hasScreen = screen && !!text;
    text ||= JSON.stringify({ screenAvailable: false });
    if (text === latest) return;
    latest = text;
    try {
      if (read()) exec.dotObserve(text, read);
    } catch { /* A failed observer must not change an action's outcome. */ }
  };
}

function phoneView({ backend, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now, settle = { firstMs: 150, gapMs: 150, maxMs: 1200, againMs: 300 }, audit = () => {}, secret = null }) {
  let latest = null;
  let shown = null;  // the screen last given: its numbers are the ones a hand may use
  let appsCache = { at: 0, list: [] };

  async function apps(maxAge = 60_000) {
    if (appsCache.list.length && now() - appsCache.at < maxAge) return appsCache.list;
    try { appsCache = { at: now(), list: (await backend.apps()).filter((a) => a?.pkg).map((a) => ({ pkg: String(a.pkg), name: String(a.name || a.pkg) })) }; } catch (err) { audit({ kind: 'phone-apps-unread', error: String(err?.message ?? err).slice(0, 200) }); }
    return appsCache.list;
  }
  // A pre-execution check can be followed by a wait or a change on the device.
  async function read() {
    let r;
    try { r = await backend.read(); } catch (err) { r = { items: null, app: null, error: String(err?.message ?? err) }; }
    return take(r);
  }
  /** A reading of the screen ({ items, app } from the backend) as the screen now. */
  async function take(r) {
    let app = r.app?.pkg ? { pkg: String(r.app.pkg), name: String(r.app.name ?? '') } : null;
    if (app && (!app.name || app.name === app.pkg)) app = { ...app, name: (await apps()).find((a) => a.pkg === app.pkg)?.name ?? app.pkg };
    // Agent readings include the current, rotated display bounds. Older backends only have wm size.
    const size = r.size ?? latest?.size ?? (await Promise.resolve(backend.size?.()).catch(() => null)) ?? {};
    latest = { app, size, window: r.window, busy: r.busy, scroll: r.scroll, items: r.items ?? [], view: r.items ? layout(r.items, { ...size, window: r.window }) : null };
    if (!r.items) audit({ kind: 'phone-screen-unread', error: r.error?.slice(0, 200) });
    return latest;
  }
  /**
   * Read until two reads in a row are the same screen, or maxMs has gone: the screen once it has settled. The waits
   * are short (most of an action's time was this); a screen that settles as the very one from before the action — it
   * may not have begun to change yet — is given againMs more, once, and read again.
   */
  async function settled({ opening, report } = {}) {
    const prior = sigOf(latest);
    // Android can go quiet between windows. A link can choose its own destination.
    const pending = (s) => opening && (!s.app || (opening.pkg && s.app.pkg !== opening.pkg));
    // A backend that can wait on the phone itself (the agent: until the screen has had no event for a moment) is
    // asked to, once; and once more when what it gives is the screen from before the action.
    if (backend.settle) {
      let r = await backend.settle().catch(() => null);
      if (r?.items) {
        let s = await take(r);
        // Android may already be quiet while the opened window is still expanding.
        const [left, top, right, bottom] = r.bounds ?? [];
        const inset = opening && left > 0 && top > 0 && right < s.size.width && bottom < s.size.height;
        if (!s.busy && !s.scroll && (pending(s) || inset || s.view.list.length && sigOf(s) === prior) && settle.againMs > 0) {
          if (pending(s)) report?.();
          else observeScreen(s, report);
          await sleep(settle.againMs);
          r = await backend.settle().catch(() => null);
          if (r?.items) s = await take(r);
        }
        return s;
      }
    }
    await sleep(settle.firstMs);
    let a = await read(), again = false;
    const end = now() + settle.maxMs;
    while (now() < end) {
      if (pending(a)) report?.();
      else observeScreen(a, report);
      await sleep(settle.gapMs);
      const b = await read();
      if (a.view && sigOf(a) === sigOf(b)) {
        if (again || (!pending(b) && sigOf(b) !== prior) || !(settle.againMs > 0)) return b;
        again = true;
        await sleep(settle.againMs);
      }
      a = b;
    }
    return a;
  }

  const appLine = (app) => (!app ? said('app.unknown') : app.name && app.name !== app.pkg ? said('app', { name: app.name, pkg: app.pkg }) : app.pkg);
  // Interim screens do not replace shown or grant new numbered addresses.
  // Keep the foreground labels and their actual positions, never form values.
  const visible = (r, item) => item && item.window === r.window && !item.password && !isField(item);
  function screenPreview(r) {
    if (!r.app || !r.view?.list.length || r.items.some(item => item.password)) return;
    const fields = new Set(r.items.filter(isField).map(item => item.control).filter(Boolean));
    const lines = r.view.list.filter(item => visible(r, item) && !fields.has(item.control))
      .map(item => itemLine({ ...item, n: undefined }));
    if (lines.length) return [appLine(r.app), r.busy && said('busy'), ...lines].filter(Boolean).join('\n');
  }
  function observeScreen(r, report) {
    report?.(screenPreview(r), true);
  }
  const geometry = (r) => `${r.size.width}x${r.size.height}/${r.size.rotation}`;
  const sigOf = (r) => (r?.view ? `${r.app?.pkg}\n${r.window}\n${geometry(r)}\n${r.view.sig}` : null);
  /** A screen given to her hand: the first line, "nothing changed" when it is the one given last, the elements. */
  function give(r, first, before = shown, image = false) {
    if (r.view) shown = r;
    const line = [appLine(r.app), first, r.busy && said('busy')].filter(Boolean).join(' ');
    // Two empty trees tell us nothing about whether the pictures changed.
    if (!r.view?.list.length) return `${line}\n${image && r.view ? said('visual') : screenText(r.view)}`;
    const same = before && sigOf(before) === sigOf(r);
    return [line, ...(same ? [said('same')] : []), screenText(r.view)].join('\n');
  }
  // The same frame is used for recognition, comparison and delivery.
  const frame = async (r) => r.frame ??= await backend.picture(r.size);
  async function picture(out, r, optional) {
    return withPicture(out, {
      backend: { picture: () => frame(r) }, name: 'phone-screen', optional,
      said: (key) => key === 'pictured' && r.size.rotation != null ? said('bounds', r.size) : said(key),
    });
  }
  const done = async (r, first, before, image, report) => {
    const implicit = image == null && r.view && !r.view.list.length;
    const out = { text: give(r, first, before, image || implicit) };
    if (!implicit && !image) return out;
    observeScreen(r, report);
    const result = await picture(out, r, true);
    if (result.image && before?.frame?.data.equals(result.image.data)) {
      if (image) return { ...result, text: result.text + '\n' + said('frame.same') };
      return { text: out.text + '\n' + said('frame.same') };
    }
    return result;
  };
  const fail = (r, why, vars) => ({ error: true, text: give(r, said(why, vars), null) });
  const failOn = async (r, t) => {
    const out = fail(r, t.why, t.vars);
    if (t.choices) shown = { ...r, choices: t.choices };
    return t.why === 'rotated' || t.picture ? { ...await picture(out, r, true), error: true } : out;
  };

  /** An element on the screen as she reads it, or a point. */
  // A point is "on" an element when it is on or beside it; inside something that spans a large part of the screen
  // (a page, a list) it is in that area, which is said as that and not as the thing at its far-off centre.
  const wide = (t) => t.under.w * t.under.h > 500 * 500 && Math.hypot(t.under.x - t.x, t.under.y - t.y) > 120;
  const sameControl = (a, b) => b?.control && a.window === b.window && a.kind === b.kind &&
    a.control.rid === b.control.rid && a.control.type === b.control.type &&
    a.control.name === b.control.name && a.control.row === b.control.row;
  const describe = (i) => i.control?.row ? `${i.control.row} · ${itemLine(i)}` : itemLine(i);
  const label = (t) => (t.item ? describe(t.item) : t.under ? said(wide(t) ? 'point.in' : 'point.on', { x: t.x, y: t.y, what: wide(t) ? `${kindOf(t.under)}「${head(t.under.words, 20)}」` : itemLine(t.under) }) : said('point', { x: t.x, y: t.y }));
  /**
   * What `target` names in the read `r`: { x, y, item?, under? } or { why, vars } (a line of phone.said). A number is the element of
   * that number on the screen last given, found again in `r` by its words, its kind and where it was. Text must
   * identify one element (digits require the whole label). [x, y] is that point.
   */
  function resolveNative(target, r) {
    const switched = (shown?.app && r.app && shown.app.pkg !== r.app.pkg) || (shown?.window != null && shown.window !== r.window);
    if (Array.isArray(target)) {
      if (switched) return { why: 'switched' };
      if (shown && geometry(shown) !== geometry(r)) return { why: 'rotated' };
      if (target.length !== 2 || !target.every(Number.isFinite)) return { why: 'bad.point' };
      const [x, y] = target.map(Math.round);
      const { width, height } = r.size;
      if (target[0] < 0 || target[1] < 0 || x >= width || y >= height) return { why: 'outside', vars: { width, height } };
      return { x, y, under: itemAt(r.view?.all ?? [], x, y) };
    }
    if (!r.view) return { why: 'unread.target' };
    const all = r.view.all;
    if (Number.isInteger(target)) {
      const was = shown?.view.list[target - 1] ?? shown?.choices?.find((i) => i.n === target);
      if (!was) return { why: shown ? 'no.number' : 'no.screen', vars: { n: target } };
      if (switched) return { why: 'switched' };
      // A field is the same field whatever is typed in it now; anything else is its words.
      const field = isField(was);
      if (was.control) {
        const isSame = (i) => sameControl(was, i) && (field || i.words === was.words);
        const matches = all.filter(isSame);
        if (matches.length !== 1 || shown.view.all.filter(isSame).length !== 1) return { why: 'uncertain', vars: { was: describe(was) } };
        const item = matches[0];
        return { x: item.x, y: item.y, item };
      }
      const same = all.filter((i) => i.kind === was.kind && (field || i.words === was.words)).map((i) => ({ i, d: Math.hypot(i.x - was.x, i.y - was.y) })).sort((a, b) => a.d - b.d)[0];
      if (!same || same.d > (was.words && !field ? 300 : 80)) return { why: 'gone', vars: { was: itemLine(was) } };
      return { x: same.i.x, y: same.i.y, item: same.i };
    }
    const text = typeof target === 'string' ? target.trim() : '';
    if (!text) return { why: 'no.target' };
    const want = squash(text);
    let hits = all.filter((i) => squash(i.words) === want);
    // A digit string is a complete label, never a numbered reference or part of a different number.
    if (!hits.length && !/^\p{Nd}+$/u.test(want)) {
      hits = all.filter((i) => i.words && squash(i.words).includes(want));
      if (!hits.length) hits = all.filter((i) => i.control?.row && squash(i.control.row + i.words) === want);
    }
    if (hits.length === 1) return { x: hits[0].x, y: hits[0].y, item: hits[0] };
    if (!hits.length) return { why: 'not.found', vars: { text } };
    const choices = hits.slice(0, 8);
    return { why: 'many', choices, vars: { text, count: hits.length, list: choices.map(describe).join('、') } };
  }

  const inside = (p, box) => box && p.x >= box.x && p.y >= box.y && p.x < box.x + box.w && p.y < box.y + box.h;
  // A visible caption can differ from the accessible name of its
  // clickable parent. Let every form of tap present the same evidence
  // to the valve without altering the screen text or the tap receipt.
  function tapLabel(t) {
    const item = t.item ?? t.under;
    const caption = label(t);
    if (!item || item.password || isField(item)) return caption;
    const evidence = [item.control?.name, item.control?.row, item.words]
      .filter(word => word && !caption.includes(word));
    return [caption, ...new Set(evidence)].join(' · ');
  }

  // A tap can quote an item we actually displayed. Never parse its label as a number.
  // The valve and execution use the same arguments object for one invocation.
  const checked = new WeakMap();

  // undefined leaves ordinary targets alone. null denotes a conflicting reference.
  function printedTap(value, r) {
    if (typeof value !== 'string' || !value.startsWith('[') || value !== value.trim()) return;
    const matches = shown?.view?.list.filter((i) => itemLine(i) === value);
    if (!matches?.length) return;
    const [was] = matches;
    const ref = '[' + was.n + ']';
    const literal = squash(value);
    const conflict = (screen) => screen.items.some((i) => {
      const words = squash(i.words);
      return words.includes(literal) || words === ref ||
        (i.control?.row && squash(i.control.row + i.words) === literal);
    });
    const current = r.view?.list[was.n - 1];
    const ambiguous = (screen) => screen.view.all.filter((i) =>
      i.kind === was.kind && i.words === was.words).length !== 1;
    if (matches.length !== 1 || !was.words || was.words.length > LABEL_LIMIT || isField(was) ||
        was.password || was.disabled || /[\p{Cc}\p{Cf}]/u.test(was.words) ||
        !current || current.words !== was.words || itemLine(current) !== value || current.window !== was.window ||
        !!current.control !== !!was.control || !shown.app?.pkg || geometry(shown) !== geometry(r) ||
        conflict(shown) || conflict(r) || ambiguous(shown) || ambiguous(r)) return null;
    return ref;
  }

  // The control may move between the two reads. Its row and accessible
  // action must still be the same. A point, unlike a label, stays fixed.
  function tapIdentity(a, r, t, ref) {
    const item = t.item ?? t.under;
    const control = item?.control;
    return JSON.stringify([
      a.target, a.hold, a.twice, ref, r.app?.pkg, r.app?.name, r.window, geometry(r),
      item?.window, item?.kind, item?.words, item && marksOf(item), !!control,
      control?.rid, control?.type, control?.name, control?.row,
    ]);
  }

  async function resolveTap(a, r, checking = false) {
    const prior = checked.get(a);
    checked.delete(a);
    const screen = shown;
    const ref = printedTap(a.target, r);
    // An unresolved address must not become a different action on the next read.
    if (checking) checked.set(a, { screen });
    if (ref === null || (ref && !checking && !prior)) {
      return { why: 'address.conflict', vars: { text: a.target } };
    }
    const t = await resolve(ref ?? a.target, r, true);
    if (t.why || (!checking && !prior)) return t;
    const identity = tapIdentity(a, r, t, ref);
    if (screen !== shown || (!checking && (prior.screen !== screen || prior.identity !== identity))) {
      return { why: 'visual.changed' };
    }
    if (checking) checked.set(a, { screen, identity });
    return t;
  }

  // A literal on a canvas is a request for that text, including any leading zeros.
  // Keep one recognition per frame for the gate and the action. Never pick the first of several.
  let scan;
  async function resolve(value, r, checkPoint = false) {
    const target = address(value);
    // A label looking like an address may disappear between the check and the touch.
    if (typeof value === 'string' && typeof target !== 'string' &&
      [shown, r].some((screen) => screen?.view?.all.some((i) => squash(i.words) === squash(value)))) {
      return { why: 'address.conflict', vars: { text: value } };
    }
    let t = resolveNative(target, r);
    if (checkPoint && shown && (shown.app?.pkg !== r.app?.pkg || shown.window !== r.window)) return { why: 'switched' };
    // A point read from the last screen can change hands before lands() gets its first look.
    if (checkPoint && !t.why && Array.isArray(target) && shown?.view?.list.length && r.view) {
      const under = itemAt(shown.view.all, t.x, t.y, 0);
      const current = itemAt(r.view.all, t.x, t.y, 0);
      if ((under?.control || current?.control) &&
        tapIdentity({ target }, shown, { under }) !== tapIdentity({ target }, r, { under: current })) {
        return { why: 'visual.changed' };
      }
    }
    if (!t.why && checkPoint && Array.isArray(target) && (shown?.frame || shown?.crop) && !shown.view.list.length && r.view?.list.length) return { why: 'visual.changed', picture: true };
    if (!r.view || r.view.list.length || t.why === 'switched' || t.why === 'rotated') return t;
    const { width, height } = r.size;
    if (typeof target === 'string' && squash(target) && backend.recognize && width && height) {
      const { data } = await frame(r);
      if (!scan?.data.equals(data)) {
        scan = { data, lines: await backend.recognize(data) };
        // Recognition takes time. Check the current pixels before executing a result.
        if (checkPoint) r.frame = await backend.picture(r.size);
      }
      const hits = scan.lines.filter(([words]) => squash(words) === squash(target)).map(([words, l, top, w, h]) => ({
        words, kind: table('phone.kinds').text, x: Math.round((l + w / 2) * width), y: Math.round((top + h / 2) * height),
      }));
      if (hits.length !== 1) return { why: hits.length ? 'visual.many' : 'visual.none', picture: true,
        vars: { text: target, list: hits.slice(0, 8).map(itemLine).join('、') } };
      const item = hits[0];
      t = { x: item.x, y: item.y, item };
    }
    // A repeated button can be unchanged while the whole row it belongs to has moved.
    // Include the row in the check. Positions on a swipe are deliberate physical positions.
    if (!checkPoint || t.why || !backend.sameRegion) return t;
    const changed = { why: 'visual.changed', picture: true };
    const detail = inside(t, shown?.crop) && shown.crop;
    const top = Math.min(t.y - height / 6, detail ? detail.y : t.y);
    const bottom = Math.max(t.y + height / 6, detail ? detail.y + detail.h : t.y);
    const band = [0, top / height, 1, (bottom - top) / height];
    if (t.item && scan && !backend.sameRegion(scan.data, (await frame(r)).data, band)) return changed;
    // A later crop may show a different object at the same position as an earlier overview.
    if (detail && !detail.source) {
      const { x, y, w, h, data } = detail;
      return data.equals((await backend.zoom({ x, y, w, h }, r.size)).data) ? t : changed;
    }
    const basis = detail?.source ?? shown?.frame;
    if (basis && !backend.sameRegion(basis.data, (await frame(r)).data, band)) return changed;
    return t;
  }

  const ready = () => backend.ready?.() || '';
  const sec = (v, max) => Math.min(Math.max(Number(v) || 0, 0), max);
  const holdDuration = h => sec(h === true ? 1 : h, HOLD_MAX_S);
  const has = (v) => v !== undefined && v !== null && v !== '';
  /** The point a swipe goes from and to, for content to come from `dir` (down: what is below — the finger moves up). */
  function stroke(dir, distance, from) {
    const size = latest?.size;
    const W = size?.width || 1080, H = size?.height || 2400;
    const vertical = dir === 'up' || dir === 'down';
    const d = (DISTANCE[distance] ?? DISTANCE.half) * (vertical ? H : W);
    const clamp = (v, lo, hi) => Math.round(Math.min(hi, Math.max(lo, v)));
    const x = from?.x ?? W / 2, y = from?.y ?? H / 2;
    // Off the edges, where a swipe is the system's (back, home, the notification shade), not the page's.
    const sign = dir === 'down' || dir === 'right' ? -1 : 1;
    if (vertical) return [clamp(x, 60, W - 60), clamp(y - (sign * d) / 2, H * 0.12, H * 0.88), clamp(x, 60, W - 60), clamp(y + (sign * d) / 2, H * 0.12, H * 0.88)];
    return [clamp(x - (sign * d) / 2, W * 0.08, W * 0.92), clamp(y, H * 0.12, H * 0.88), clamp(x + (sign * d) / 2, W * 0.08, W * 0.92), clamp(y, H * 0.12, H * 0.88)];
  }
  const match = (r, text) => text && r?.view?.all.find((i) => i.words && squash(i.words).includes(squash(text)));
  const sameWindow = (a, b) => a?.app?.pkg === b.app?.pkg && a?.window === b.window;
  function scrollRange(r) {
    const [first, last, total] = r.scroll ?? [];
    return first >= 0 && last >= first && last < total ? { first: first + 1, last: last + 1, total } : null;
  }
  function found(r, line, item) {
    // Don't make the hand search for a match beyond the display cap a second time.
    if (!item) return line;
    if (item.words.length > 40 && !item.password) line += '\n' + said('read.match', { text: item.words });
    if (r.view.list.includes(item)) return line;
    r.choices = [item];
    return line + '\n' + itemLine(item);
  }

  const tools = {
    async phone_look(a, _act, report) {
      const r = await read();
      const t = has(a.zoom) ? await resolve(a.zoom, r) : null;
      if (t?.why) return failOn(r, t);
      const image = a.image ?? (r.view && !r.view.list.length);
      const previous = shown;
      const out = { text: give(r, '', shown, !!t || image) };
      if (t || image) observeScreen(r, report);
      if (t) {
        const w = Math.max(360, (t.item?.w ?? 0) * 1.5), h = Math.max(360, (t.item?.h ?? 0) * 1.5);
        const area = { x: Math.max(0, t.x - w / 2), y: Math.max(0, t.y - h / 2), w, h };
        const same = previous && sameWindow(previous, r) && geometry(previous) === geometry(r);
        const recognized = r.frame;
        if (same && previous.frame) r.frame = previous.frame;
        // On a canvas the label beside a button can change independently of the button.
        // Cut the detail and its context from one exposure. Keep the overview for other points.
        const canvas = r.view && !r.view.list.length && backend.sameRegion && (r.frame || r.window != null);
        // A text target on a canvas was just recognized on this exposure.
        // The retained overview belongs to an earlier call and is only a comparison basis.
        const source = canvas && (recognized ?? await backend.picture(r.size));
        let region = area;
        const crop = same && previous.crop;
        const prior = crop?.source && crop.y === area.y && crop.h === area.h ? crop.source : r.frame;
        if (source && prior) {
          const { width, height } = r.size;
          const y = Math.max(0, Math.floor(area.y - height / 6));
          const bottom = Math.min(height, Math.ceil(area.y + h + height / 6));
          if (!backend.sameRegion(prior.data, source.data, [0, y / height, 1, (bottom - y) / height])) {
            region = { x: 0, y, w: width, h: bottom - y };
          }
        }
        const z = await backend.zoom(region, r.size.rotation == null ? null : r.size, source);
        if (z.w) r.crop = source ? { ...area, source } : z;
        const where = z.w ? said('crop', z) : said('zoomed', { what: label(t), scale: z.scale ?? '' });
        return { text: `${out.text}\n${found(r, where, t.item?.n && t.item)}`, image: { data: z.data, mediaType: z.mediaType, name: 'phone-zoom' } };
      }
      return image ? picture(out, r, false) : out;
    },
    async phone_tap(a, act, report) {
      const before = shown, r = await read();
      const t = await resolveTap(a, r);
      if (t.why) return failOn(r, t);
      const s = holdDuration(a.hold);
      if (s) await act('longPress', t.x, t.y, s * 1000);
      else if (a.twice) await act('doubleTap', t.x, t.y);
      else await act('tap', t.x, t.y);
      const action = s ? 'tapped.hold' : a.twice ? 'tapped.twice' : r.view?.list.length ? 'tapped' : 'tapped.once';
      const item = t.item ?? t.under;
      const point = said('point', t);
      const named = visible(r, item) && !r.items.some(i => i.password || (isField(i) && i.control && i.control === item.control));
      const target = named ? itemLine({ ...item, n: undefined }) : point;
      report?.(said(action, { what: named && (item.x !== t.x || item.y !== t.y) ? point + ' ' + target : target, s }));
      const out = await done(await settled({ report }), said(action, { what: label(t), s }), before, a.image, report);
      // Keep the actual target, never the screen, a nearby label or a field's contents.
      const what = t.item && !t.item.password && !isField(t.item) ? itemLine(t.item) : said('point', t);
      return { ...out, receipt: said(action, { what, s }) };
    },
    async phone_type(a, act) {
      const before = shown;
      let into = null;
      if (has(a.into)) {
        const r = await read();
        into = await resolve(a.into, r, true);
        if (into.why) return failOn(r, into);
        // Replacing the focused field needs no second touch. A point can deliberately place the caret.
        if (a.append || !into.item?.control || !hasCursor(into.item)) {
          await act('tap', into.x, into.y);
          await sleep(250);
        }
      }
      // Android writes to the focused field. It can change independently of the field we tapped.
      const intended = into ? into.item ?? into.under : before?.view?.all.find(hasCursor);
      const checkFocus = intended?.control && isField(intended);
      const password = has(a.account);
      const current = (checkFocus || password) && await read();
      if (checkFocus && !sameControl(intended, current.view?.all.find(hasCursor))) return fail(current, 'focus.changed');
      // account: that app's password, typed by this tool and never shown — into a password box only.
      if (password) {
        if (!secret) return fail(await read(), 'secret.none');
        if (!current.view?.all.some((i) => hasCursor(i) && i.password)) return fail(current, 'secret.field');
      }
      const text = password ? String(await secret(String(a.account))) : String(a.text ?? '');
      const v = await act('type', text, { clear: password || !a.append, submit: Boolean(a.enter) });
      if (password) audit({ kind: 'account-typed', app: String(a.account).slice(0, 80) });
      const where = into ? said('typed.into', { what: label(into) }) : '';
      // An app can consume or reformat the text before readback. Only the key has a submission receipt.
      const what = password ? said('typed.secret') : v.cleared ? said('typed.cleared')
        : v.field != null ? said('typed', { field: v.field }) : '';
      const enter = v.submitted ? said('typed.enter') : a.enter ? said('typed.noEnter') : '';
      const result = password || v.verified ? what + enter
        : [what, said('typed.unconfirmed', { enter })].filter(Boolean).join('，');
      const out = await done(await settled(), where + result, before);
      return v.submitted ? { ...out, receipt: said('key.enter') } : out;
    },
    async phone_swipe(a, act, report) {
      const before = shown;
      let r = await read();
      const from = has(a.on) ? await resolve(a.on, r) : null;
      if (from?.why) return failOn(r, from);
      if (has(a.to)) {
        if (!from) return fail(r, 'drag.from');
        const to = await resolve(a.to, r);
        if (to.why) return failOn(r, to);
        // A plain drag is the backend's own. With a hold before moving, points on the way, a time for the move or a
        // stay before lifting, it is one touch that stays down from the press to the release (backend.gesture).
        const via = [];
        for (const v of [].concat(a.via ?? [])) { const p = await resolve(v, r); if (p.why) return failOn(r, p); via.push(p); }
        const hold = holdDuration(a.hold), move = sec(a.seconds, MOVE_MAX_S), stay = sec(a.stay, HOLD_MAX_S);
        if (!via.length && !hold && !move && !stay) {
          await act('drag', from.x, from.y, to.x, to.y);
          return done(await settled({ report }), said('dragged', { from: label(from), to: label(to) }), before);
        }
        if (typeof backend.gesture !== 'function') return fail(r, 'gesture.none');
        // With the finger still down at the end, the screen is read once: what showed up while dragging (a place to
        // drop on, a bin, a highlight's words) is gone after the release, and she would never learn it was there.
        let held = null;
        const took = await act('gesture', { points: [from, ...via, to].map((p) => ({ x: p.x, y: p.y })), holdMs: hold * 1000, moveMs: move * 1000, stayMs: stay * 1000, beforeUp: async () => { try { held = await read(0); } catch { /* not read: nothing is said of it */ } } });
        const was = new Set((r.view?.all ?? []).map((i) => i.words)), came = [...new Set((held?.view?.all ?? []).map((i) => i.words).filter((w) => w && !was.has(w)))].slice(0, 8);
        const line = (came.length ? `${said('gesture.during', { list: came.map((w) => `「${head(w, 20)}」`).join('、') })} ` : '') + said('gestured', { from: label(from), to: label(to), hold: hold ? said('gesture.hold', { s: hold }) : '', via: via.length ? said('gesture.via', { n: via.length }) : '', stay: stay ? said('gesture.stay', { s: stay }) : '', took: (Number(took) / 1000).toFixed(1) });
        return done(await settled({ report }), line, before);
      }
      const dir = String(a.direction ?? '');
      if (!DIRECTIONS.includes(dir)) return fail(r, 'bad.direction');
      const where = said(`dir.${dir}`);
      const swipe = () => act('swipe', ...stroke(dir, a.distance, from));
      if (!has(a.until)) {
        await swipe();
        report?.(said('swiped', { where }));
        const next = await settled({ report });
        let line = said('swiped', { where });
        if (sameWindow(r, next) && !next.busy && next.view?.list.length) {
          const range = scrollRange(next);
          if (range) line += ' ' + said('until.range', range);
          else if (!next.scroll && sigOf(next) === sigOf(r)) line = said('swipe.still', { where });
        }
        return done(next, line, before);
      }
      const until = String(a.until);
      let n = 0;
      while (!match(r, until) && n < UNTIL_MAX) {
        await swipe();
        n++;
        const next = await settled();
        if (!sameWindow(r, next)) return fail(next, 'until.moved', { where, n });
        const rotated = geometry(r) !== geometry(next);
        const same = sigOf(next) === sigOf(r);
        r = next;
        if (match(r, until)) break;
        if (rotated) return fail(r, 'until.unknown', { where, n, text: until });
        const range = scrollRange(r);
        if (range && (dir === 'down' && range.last === range.total || dir === 'up' && range.first === 1)) {
          return fail(r, 'until.range', range);
        }
        const [, , , dx, dy] = r.scroll ?? [];
        if (r.busy || !r.view?.list.length) return fail(r, 'until.unknown', { where, n, text: until });
        if (same && !(dir === 'down' || dir === 'up' ? dy : dx)) return fail(r, 'until.end', { where, n, text: until });
        if (n < UNTIL_MAX) observeScreen(r, report);
      }
      const item = match(r, until);
      if (item) return done(r, found(r, said('until.found', { where, n, text: until }), item), before);
      return fail(r, 'until.not', { where, n, text: until });
    },
    async phone_key(a, act, report) {
      const before = shown, key = String(a.key ?? '');
      if (!KEYS[key]) return fail(await read(), 'bad.key');
      await act('key', KEYS[key]);
      const line = said(`key.${key}`);
      report?.(line);
      const out = await done(await settled({ report }), line, before);
      return key === 'enter' ? { ...out, receipt: line } : out;
    },
    async phone_open(a, act, report) {
      const before = shown;
      if (has(a.link)) {
        if (!latest) await read();
        await act('openLink', String(a.link));
        return done(await settled({ opening: {}, report }), said('opened.link', { link: String(a.link) }), before, a.image, report);
      }
      if (!has(a.app)) return fail(await read(), 'open.what');
      const list = await apps(0);
      if (!list.length) return fail(await read(), 'open.unread');
      const f = findApp(list, a.app);
      if (!f.app) {
        const names = (f.many ?? list).slice(0, 80).map((x) => (x.name !== x.pkg ? `${x.name}（${x.pkg}）` : x.pkg)).join('、');
        return fail(await read(), f.many ? 'open.many' : 'open.none', { app: String(a.app), list: names });
      }
      if (a.fresh) await act('stop', f.app.pkg);
      await act('launch', f.app.pkg);
      // The launch request returned. A subsequent screen will tell us
      // which app is actually in front, even if the request was redirected.
      report?.(JSON.stringify({ launchReturned: f.app.pkg }));
      return done(await settled({ opening: f.app, report }), said(a.fresh ? 'requested.fresh' : 'requested', { app: appLine(f.app) }), before, a.image, report);
    },
    async phone_wait(a, _check, report) {
      const before = shown;
      const want = has(a.appear) ? String(a.appear) : '', gone = has(a.gone) ? String(a.gone) : '';
      const limit = Math.min(WAIT_MAX_S, Math.max(1, Number(a.seconds) > 0 ? Number(a.seconds) : want || gone ? 15 : 3));
      const start = now();
      if (!want && !gone) { await sleep(limit * 1000); return done(await read(), said('waited', { s: limit }), before, a.image); }
      const what = want && gone ? said('wait.both', { appear: want, gone }) : want ? said('wait.appear', { text: want }) : said('wait.gone', { text: gone });
      let seen = match(before, gone) && before, previous, box, lines, r;
      const word = (text) => text && lines?.find(([w]) => squash(w).includes(squash(text)));
      // Use the same pixels at the same resolution. A missed word in a smaller image isn't a disappearance.
      // A brief label may already have gone by the time the next request reaches the phone.
      if (gone && !seen && before?.frame && !before.view.list.length && backend.recognize) {
        previous = before.frame.data;
        lines = await backend.recognize(previous);
        const prior = word(gone);
        if (prior) { seen = before; box = prior.slice(1); }
      }
      for (;;) {
        r = await read();
        // A hidden frame can spend time in OCR or end the wait at once.
        // Withdraw the old reading before either path can yield.
        const preview = report && screenPreview(r);
        if (!preview) report?.();
        // Once a picture supplied evidence, keep checking it even if an unrelated native label appears.
        const visual = r.view && (!r.view.list.length || previous != null);
        if (visual && backend.recognize) {
          const pixels = (await frame(r)).data;
          if (!previous || !(backend.sameRegion?.(previous, pixels, box) ?? previous.equals(pixels))) {
            lines = await backend.recognize(pixels);
            previous = pixels;
            // As long as the known word itself hasn't changed it cannot have disappeared.
            box = word(gone)?.slice(1);
          }
        }
        const find = (text) => match(r, text) || (visual && word(text)?.[0]);
        const here = find(want), still = find(gone);
        if (still) seen = r;
        const readable = r.view && (!visual || lines?.length);
        if ((!want || here) && (!gone || (seen && sameWindow(seen, r) && readable && !still))) {
          const line = said('wait.met', { what, s: Math.round((now() - start) / 1000) });
          return done(r, typeof here === 'string' ? line + '\n' + said('read.match', { text: here }) : found(r, line, here), before, a.image, report);
        }
        const left = limit * 1000 - (now() - start);
        if (left <= 0 || (visual && !backend.recognize) || (seen && !sameWindow(seen, r))) break;
        if (preview) report(preview, true);
        await sleep(Math.min(left, box ? 25 : backend.settle ? 140 : 1000));
      }
      if (!r.view?.list.length || (gone && !seen)) {
        return { ...await done(r, said('wait.unknown', { what }), before, a.image), error: true };
      }
      return fail(r, 'wait.timeout', { what, s: limit });
    },
  };

  /**
   * What a call would land on, as one line of facts (src/lands.js): where — the app in front, the element it resolves
   * to, the app or link being opened — never what is typed. Looking and waiting land nowhere (null). Reads the screen
   * fresh when the call points at something.
   */
  async function lands(tool, a = {}) {
    if (tool === 'phone_look' || tool === 'phone_wait') return null;
    const why = ready();
    if (why) return said('lands.off', { why });
    if (tool === 'phone_key' && ['back', 'home', 'recent'].includes(String(a.key))) return said(`lands.key.${a.key}`);
    if (tool === 'phone_open' && has(a.link)) return said('lands.link', { link: String(a.link) });
    if (tool === 'phone_open') {
      const f = findApp(await apps(), a.app);
      return f.app ? said(a.fresh ? 'opened.fresh' : 'opened', { app: appLine(f.app) }) : said('lands.app.none', { app: String(a.app ?? '') });
    }
    const r = await read();
    const at = async (target) => {
      const t = tool === 'phone_tap' ? await resolveTap(a, r, true) : await resolve(target, r, tool !== 'phone_swipe');
      if (t.why) return said('lands.unresolved', { target: JSON.stringify(target), why: said(`lands.why.${t.why}`, t.vars) });
      return tool === 'phone_tap' ? tapLabel(t) : label(t);
    };
    const app = appLine(r.app);
    let what = null;
    if (tool === 'phone_tap') { const s = holdDuration(a.hold); what = said(s ? 'lands.hold' : a.twice ? 'lands.twice' : 'lands.tap', { what: await at(a.target), s }); }
    else if (tool === 'phone_type') {
      const focused = r.view?.all.find(hasCursor);
      what = said('lands.type', { field: has(a.into) ? await at(a.into) : focused ? itemLine(focused) : said('lands.focused'), enter: a.enter ? said('lands.enter') : '' });
    } else if (tool === 'phone_swipe') what = has(a.to) ? said('lands.drag', { from: has(a.on) ? await at(a.on) : '?', to: await at(a.to) }) : said('lands.swipe', { where: said(`dir.${a.direction}`) });
    else if (tool === 'phone_key') what = said(`lands.key.${a.key}`);
    return what === null ? null : said('lands.in', { app, what });
  }

  return {
    names: Object.keys(tools),
    async run(tool, input = {}, exec) {
      const why = ready();
      if (why) return { error: true, text: why };
      const a = input && typeof input === 'object' ? input : {};
      // A fresh screen or a permission check can finish after a correction.
      // Recheck the same call at each dispatch, including successive swipes.
      const check = exec?.dotCurrent || exec?.signal ? () => {
        if (exec.dotCurrent?.() === false || exec.signal?.aborted) throw Error('判断已失效，停止后续手机动作');
      } : undefined;
      const act = (method, ...args) => {
        check?.();
        // Typing carries the same guard in its options for every character and Enter.
        if (check && method === 'type') args[1].check = check;
        else if (check) args.push(check);
        return backend[method](...args);
      };
      try { return await tools[tool](a, act, progress(exec)); } catch (err) {
        audit({ kind: 'phone-tool-error', tool, error: String(err?.message ?? err).slice(0, 300) });
        const r = await read(), why = String(err?.message ?? err).split('\n')[0].slice(0, 200);
        if (err?.unknown) return { ...await done(r, why, shown, a.image), error: true, receipt: why };
        return fail(r, 'broke', { why });
      }
    },
    lands,
  };
}

/** The tools' descriptions and parameters, as registered (descriptions in src/prompts/phone.<name>-tool.txt). */
export function toolDefs() {
  const target = { anyOf: [{ type: 'integer' }, { type: 'string' }, { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 }] };
  const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
  const pending = {
    phone_look: ({ zoom }) => reference(zoom) !== undefined && { zoom },
    phone_tap: ({ target, hold, twice }) => reference(target) !== undefined && { target, hold, twice },
    phone_key: ({ key }) => Object.hasOwn(KEYS, key) && { key },
    phone_swipe: ({ direction, on, to }) => to === undefined && DIRECTIONS.includes(direction) &&
      { direction, on: reference(on) },
  };
  return [
    ['phone_look', 'phone.look-tool', obj({ image: { type: 'boolean' }, zoom: target })],
    ['phone_tap', 'phone.tap-tool', obj({ target, hold: { anyOf: [{ type: 'number' }, { type: 'boolean' }] }, twice: { type: 'boolean' }, image: { type: 'boolean' } }, ['target'])],
    ['phone_type', 'phone.type-tool', obj({ text: { type: 'string' }, account: { type: 'string' }, into: target, append: { type: 'boolean' }, enter: { type: 'boolean' } })],
    ['phone_swipe', 'phone.swipe-tool', obj({ direction: { type: 'string', enum: DIRECTIONS }, distance: { type: 'string', enum: Object.keys(DISTANCE) }, on: target, until: { type: 'string' }, to: target, via: { type: 'array', items: target }, hold: { type: ['number', 'boolean'] }, seconds: { type: 'number' }, stay: { type: 'number' } })],
    ['phone_key', 'phone.key-tool', obj({ key: { type: 'string', enum: Object.keys(KEYS) } }, ['key'])],
    ['phone_open', 'phone.open-tool', obj({ app: { type: 'string' }, link: { type: 'string' }, fresh: { type: 'boolean' }, image: { type: 'boolean' } })],
    ['phone_wait', 'phone.wait-tool', obj({ appear: { type: 'string' }, gone: { type: 'string' }, seconds: { type: 'number', minimum: 1, maximum: WAIT_MAX_S }, image: { type: 'boolean' } })],
  ].map(([name, id, parameters]) => ({ name, parameters, dotPending: pending[name],
    ...(name === 'phone_look' && { dotParallelRead: ({ image, zoom }) => image === false && zoom === undefined }),
    description: prompt(id, { lines: LINES_MAX, until: UNTIL_MAX, max: WAIT_MAX_S, hold: HOLD_MAX_S, move: MOVE_MAX_S }) }));
}
