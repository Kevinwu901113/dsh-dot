// dsh-dot/phone/tools: her phone as seven tools that are simply good to use (phone_look, phone_tap, phone_type,
// phone_swipe, phone_key, phone_open, phone_wait). Nothing about the phone is said anywhere else: the tools'
// descriptions (src/prompts/phone.*-tool.txt) and what they return are all a hand gets.
//
// One way of seeing the screen, in every result: the app in front on the first line, then one element a line,
// `[n] kind「words」(x,y)` — x, y the element's centre in screen pixels, the one coordinate convention there is. Every
// action answers with the screen after it (read once it has stopped changing, bounded), and says plainly when nothing
// changed. A number counts on the screen last given; a number or a text is looked up again in a fresh read just before
// the action (by its words and where it was), so what is pressed is what was meant, and the line a valve reads
// (lands) names the same element the press goes to. A failure answers with the screen as it is and one sentence.
//
// The phone itself is a backend (phone.js: the agent on the phone, agent.js, else adb); tests give a fake one:
//   ready() → '' | why not          read() → { items (typing.js shape), app: { pkg, name? } | null }
//   size() → { width, height }      apps() → [{ pkg, name }]
//   tap(x, y) · doubleTap(x, y) · longPress(x, y, ms) · swipe(x1, y1, x2, y2) · drag(x1, y1, x2, y2) · key(BACK | HOME |
//   ENTER | BACKSPACE | APP_SWITCH) · gesture({ points, holdMs, moveMs, stayMs, beforeUp }) → ms it took (one touch, down at the
//   first point, through the rest, up at the last) · launch(pkg) · stop(pkg) · openLink(url) · type(text, { clear, submit }) (typing.js)
//   picture() → { data, mediaType }  (the whole screen, made small)   zoom({ x, y, w, h }) → { data, mediaType, scale }
import { head } from '../cut.js';
import { fill, prompt, table } from '../prompts.js';
import { KNOWN_APPS } from './apps.js';

export const LINES_MAX = 60, UNTIL_MAX = 8, WAIT_MAX_S = 60, HOLD_MAX_S = 10, MOVE_MAX_S = 20;
const TOP = 100; // the status bar (signal, battery, clock) is not what she is looking at
const FIELD = /EditText|TextField|TextInput|SearchView|AutoComplete/i;
const KINDS = [['input', FIELD], ['switch', /Switch|Toggle/i], ['check', /CheckBox/i], ['radio', /RadioButton/i], ['button', /Button/i], ['image', /Image/i], ['tab', /Tab/i], ['web', /WebView/i]];
const KEYS = { back: 'BACK', home: 'HOME', enter: 'ENTER', delete: 'BACKSPACE', recent: 'APP_SWITCH' };
const DISTANCE = { short: 0.25, half: 0.5, long: 0.75 };
const DIRECTIONS = ['up', 'down', 'left', 'right'];
const squash = (s) => String(s ?? '').replace(/\s+/g, '').toLowerCase();
/** One line of phone.said (key=text), filled. */
export const said = (key, vars = {}) => { const t = table('phone.said')[key]; return t === undefined ? key : fill(t, vars, 'phone.said'); };

/** The kind word of an element (phone.kinds): by the class its reader names, else 字 for words, 框 for none. */
export function kindOf(it) {
  const k = table('phone.kinds');
  const hit = KINDS.find(([, re]) => re.test(String(it?.type ?? '')))?.[0];
  return hit ? k[hit] : it?.words ? k.text : k.other;
}

const marksOf = (it) => ['focused', 'selected', 'checked', 'disabled', 'password'].filter((k) => it[k]);

/**
 * What is on the screen as she is given it: the elements inside it below the status bar, the same words at the same
 * place once, top to bottom then left to right, numbered from 1; at most `max` listed, what is left out counted.
 * → { all: [{ n, words, kind, x, y, w?, h?, … }], list (the first `max`), rows, more: { below, above, cap }, sig }
 */
export function layout(items, { width = 0, height = 0, max = LINES_MAX } = {}) {
  const all = [], seen = new Set(), more = { below: 0, above: 0, side: 0, cap: 0 };
  for (const it of items ?? []) {
    if (height && it.y > height) { more.below++; continue; }
    if (it.y < 0) { more.above++; continue; }
    if (it.y < TOP) continue;
    if (width && (it.x < 0 || it.x > width)) { more.side++; continue; }
    const key = `${it.words}@${Math.round(it.x / 20)},${Math.round(it.y / 20)}`;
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
  const sig = JSON.stringify(rows.map((row) => row.map((i) => [i.n, i.kind, i.words, Math.round(i.x / 10), Math.round(i.y / 10), ...marksOf(i)])));
  return { all, list, rows, more, sig };
}

/** One element as she reads it: [n] kind「words」(x,y) and the states that hold. */
export function itemLine(it) {
  const words = it.words.length > 40 ? `${head(it.words, 40)}…` : it.words;
  const st = table('phone.kinds');
  const marks = marksOf(it).map((k) => st[k]);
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
 * The seven tools over a backend. → { run(tool, input) → { text, image?, error? }, lands(tool, input) → line }.
 * `sleep`/`now`: the clock (tests give their own); `settle`: how the screen is waited on after an action.
 */
export function createPhoneTools({ backend, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now, settle = { firstMs: 150, gapMs: 150, maxMs: 1200, againMs: 300 }, freshMs = 1500, audit = () => {}, secret = null }) {
  let shown = null;  // the screen last given: its numbers are the ones a hand may use
  let latest = null; // the last read, reused by an action within freshMs of it (the read its lands line was made from)
  let size = null, appsCache = { at: 0, list: [] };

  async function apps(maxAge = 60_000) {
    if (appsCache.list.length && now() - appsCache.at < maxAge) return appsCache.list;
    try { appsCache = { at: now(), list: (await backend.apps()).filter((a) => a?.pkg).map((a) => ({ pkg: String(a.pkg), name: String(a.name || a.pkg) })) }; } catch (err) { audit({ kind: 'phone-apps-unread', error: String(err?.message ?? err).slice(0, 200) }); }
    return appsCache.list;
  }
  /** The screen now (or the last read, when it is younger than maxAge). Never throws: an unread screen has no view. */
  async function read(maxAge = 0) {
    if (maxAge && latest && now() - latest.at <= maxAge) return latest;
    size ??= (await Promise.resolve(backend.size?.()).catch(() => null)) ?? {}; // asked once; {} when it cannot be told
    let r;
    try { r = await backend.read(); } catch (err) { r = { items: null, app: null, error: String(err?.message ?? err) }; }
    return take(r);
  }
  /** A reading of the screen ({ items, app } from the backend) as the screen now. */
  async function take(r) {
    let app = r.app?.pkg ? { pkg: String(r.app.pkg), name: String(r.app.name ?? '') } : null;
    if (app && (!app.name || app.name === app.pkg)) app = { ...app, name: (await apps()).find((a) => a.pkg === app.pkg)?.name ?? app.pkg };
    latest = { app, items: r.items ?? [], view: r.items ? layout(r.items, size) : null, at: now() };
    if (!r.items) audit({ kind: 'phone-screen-unread', error: r.error?.slice(0, 200) });
    return latest;
  }
  /**
   * Read until two reads in a row are the same screen, or maxMs has gone: the screen once it has settled. The waits
   * are short (most of an action's time was this); a screen that settles as the very one from before the action — it
   * may not have begun to change yet — is given againMs more, once, and read again.
   */
  async function settled() {
    const prior = sigOf(latest);
    // A backend that can wait on the phone itself (the agent: until the screen has had no event for a moment) is
    // asked to, once; and once more when what it gives is the screen from before the action.
    if (backend.settle) {
      size ??= (await Promise.resolve(backend.size?.()).catch(() => null)) ?? {};
      let r = await backend.settle().catch(() => null);
      if (r?.items) {
        let s = await take(r);
        if (prior !== null && sigOf(s) === prior && settle.againMs > 0) { await sleep(settle.againMs); r = await backend.settle().catch(() => null); if (r?.items) s = await take(r); }
        return s;
      }
    }
    await sleep(settle.firstMs);
    let a = await read(), again = false;
    const end = now() + settle.maxMs;
    while (now() < end) {
      await sleep(settle.gapMs);
      const b = await read();
      if (a.view && b.view && a.view.sig === b.view.sig && a.app?.pkg === b.app?.pkg) {
        if (again || prior === null || sigOf(b) !== prior || !(settle.againMs > 0)) return b;
        again = true;
        await sleep(settle.againMs);
      }
      a = b;
    }
    return a;
  }

  const appLine = (app) => (!app ? said('app.unknown') : app.name && app.name !== app.pkg ? said('app', { name: app.name, pkg: app.pkg }) : app.pkg);
  const sigOf = (r) => (r?.view ? `${r.app?.pkg}\n${r.view.sig}` : null);
  /** A screen given to her hand: the first line, "nothing changed" when it is the one given last, the elements. */
  function give(r, first, before = shown) {
    const same = before && sigOf(r) !== null && before.sig === sigOf(r);
    shown = r.view ? { all: r.view.all, sig: sigOf(r) } : shown;
    return [first ? `${appLine(r.app)} ${first}` : appLine(r.app), ...(same ? [said('same')] : []), screenText(r.view)].join('\n');
  }
  const done = (r, first, before) => ({ text: give(r, first, before) });
  const fail = (r, why, vars) => ({ error: true, text: give(r, said(why, vars), null) });
  const failOn = (r, t) => fail(r, t.why, t.vars);

  /** An element on the screen as she reads it, or a point. */
  // A point is "on" an element when it is on or beside it; inside something that spans a large part of the screen
  // (a page, a list) it is in that area, which is said as that and not as the thing at its far-off centre.
  const wide = (t) => t.under.w * t.under.h > 500 * 500 && Math.hypot(t.under.x - t.x, t.under.y - t.y) > 120;
  const label = (t) => (t.item ? itemLine(t.item) : t.under ? said(wide(t) ? 'point.in' : 'point.on', { x: t.x, y: t.y, what: wide(t) ? `${kindOf(t.under)}「${head(t.under.words, 20)}」` : itemLine(t.under) }) : said('point', { x: t.x, y: t.y }));
  /**
   * What `target` names in the read `r`: { x, y, item?, under? } or { why, vars } (a line of phone.said). A number is the element of
   * that number on the screen last given, found again in `r` by its words, its kind and where it was; a text is the
   * element whose words are it (else contain it), one only; [x, y] is that point.
   */
  function resolve(target, r) {
    if (Array.isArray(target)) {
      const [x, y] = target.map(Number);
      if (target.length !== 2 || !Number.isFinite(x) || !Number.isFinite(y)) return { why: 'bad.point' };
      return { x: Math.round(x), y: Math.round(y), under: itemAt(r.view?.all ?? [], x, y) };
    }
    if (!r.view) return { why: 'unread.target' };
    const all = r.view.all;
    const text = typeof target === 'string' ? target.trim() : '';
    const asNumber = typeof target === 'number' ? target : /^\d+$/.test(text) && !all.some((i) => squash(i.words) === text) ? Number(text) : null;
    if (asNumber !== null) {
      const was = shown?.all.find((i) => i.n === asNumber);
      if (!was) return { why: shown ? 'no.number' : 'no.screen', vars: { n: asNumber } };
      // A field is the same field whatever is typed in it now; anything else is its words.
      const field = FIELD.test(String(was.type ?? ''));
      const same = all.filter((i) => i.kind === was.kind && (field || i.words === was.words)).map((i) => ({ i, d: Math.hypot(i.x - was.x, i.y - was.y) })).sort((a, b) => a.d - b.d)[0];
      if (!same || same.d > (was.words && !field ? 300 : 80)) return { why: 'gone', vars: { was: itemLine(was) } };
      return { x: same.i.x, y: same.i.y, item: same.i };
    }
    if (!text) return { why: 'no.target' };
    const want = squash(text);
    let hits = all.filter((i) => squash(i.words) === want);
    if (!hits.length) hits = all.filter((i) => i.words && squash(i.words).includes(want));
    if (hits.length === 1) return { x: hits[0].x, y: hits[0].y, item: hits[0] };
    if (!hits.length) return { why: 'not.found', vars: { text } };
    return { why: 'many', vars: { text, count: hits.length, list: hits.slice(0, 8).map(itemLine).join('、') } };
  }

  const ready = () => backend.ready?.() || '';
  const hold = (h) => (h === true ? 1 : Number(h) > 0 ? Math.min(HOLD_MAX_S, Number(h)) : 0);
  const has = (v) => v !== undefined && v !== null && v !== '';
  /** The point a swipe goes from and to, for content to come from `dir` (down: what is below — the finger moves up). */
  function stroke(dir, distance, from) {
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
  const visible = (r, text) => Boolean(r.view?.all.some((i) => i.words && squash(i.words).includes(squash(text))));

  const tools = {
    async phone_look(a) {
      const r = await read();
      const out = { text: give(r, '') };
      if (has(a.zoom)) {
        const t = resolve(a.zoom, r);
        if (t.why) return failOn(r, t);
        const w = Math.max(360, (t.item?.w ?? 0) * 1.5), h = Math.max(360, (t.item?.h ?? 0) * 1.5);
        const z = await backend.zoom({ x: t.x - w / 2, y: t.y - h / 2, w, h });
        return { text: `${out.text}\n${said('zoomed', { what: label(t), scale: z.scale ?? '' })}`, image: { data: z.data, mediaType: z.mediaType, name: 'phone-zoom' } };
      }
      if (a.image) {
        const p = await backend.picture();
        return { text: `${out.text}\n${said('pictured')}`, image: { data: p.data, mediaType: p.mediaType, name: 'phone-screen' } };
      }
      return out;
    },
    async phone_tap(a) {
      const before = shown, r = await read(freshMs);
      const t = resolve(a.target, r);
      if (t.why) return failOn(r, t);
      const s = hold(a.hold);
      if (s) await backend.longPress(t.x, t.y, s * 1000);
      else if (a.twice) await backend.doubleTap(t.x, t.y);
      else await backend.tap(t.x, t.y);
      return done(await settled(), said(s ? 'tapped.hold' : a.twice ? 'tapped.twice' : 'tapped', { what: label(t), s }), before);
    },
    async phone_type(a) {
      const before = shown;
      const text = String(a.text ?? '');
      let into = null;
      if (has(a.into)) {
        const r = await read(freshMs);
        into = resolve(a.into, r);
        if (into.why) return failOn(r, into);
        await backend.tap(into.x, into.y);
        await sleep(250);
      }
      // account: that app's password, typed by this tool and never shown — into a password box only.
      if (has(a.account)) {
        if (!secret) return fail(await read(), 'secret.none');
        const r = await read();
        if (!r.view?.all.some((i) => i.focused && i.password)) return fail(r, 'secret.field');
        const v = await backend.type(String(await secret(String(a.account))), { clear: true, submit: Boolean(a.enter) });
        audit({ kind: 'account-typed', app: String(a.account).slice(0, 80) });
        return done(await settled(), `${into ? said('typed.into', { what: label(into) }) : ''}${said('typed.secret')}${v.submitted ? said('typed.enter') : ''}`, before);
      }
      const v = await backend.type(text, { clear: !a.append, submit: Boolean(a.enter) });
      const what = v.verified === false ? said('typed.not', { field: v.field ?? '' }) : v.verified === true ? said('typed', { text, field: v.field ?? '' }) : v.cleared ? said('typed.cleared') : said('typed.unread', { n: v.typed ?? 0 });
      const where = into ? said('typed.into', { what: label(into) }) : '';
      const r = await settled(), line = `${where}${what}${v.submitted ? said('typed.enter') : ''}`;
      return v.verified === false ? { error: true, text: give(r, line, null) } : done(r, line, before);
    },
    async phone_swipe(a) {
      const before = shown;
      let r = await read(freshMs);
      const from = has(a.on) ? resolve(a.on, r) : null;
      if (from?.why) return failOn(r, from);
      if (has(a.to)) {
        if (!from) return fail(r, 'drag.from');
        const to = resolve(a.to, r);
        if (to.why) return failOn(r, to);
        // A plain drag is the backend's own. With a hold before moving, points on the way, a time for the move or a
        // stay before lifting, it is one touch that stays down from the press to the release (backend.gesture).
        const via = [];
        for (const v of [].concat(a.via ?? [])) { const p = resolve(v, r); if (p.why) return failOn(r, p); via.push(p); }
        const sec = (v, max) => Math.min(Math.max(Number(v) || 0, 0), max);
        const hold = sec(a.hold === true ? 1 : a.hold, HOLD_MAX_S), move = sec(a.seconds, MOVE_MAX_S), stay = sec(a.stay, HOLD_MAX_S);
        if (!via.length && !hold && !move && !stay) {
          await backend.drag(from.x, from.y, to.x, to.y);
          return done(await settled(), said('dragged', { from: label(from), to: label(to) }), before);
        }
        if (typeof backend.gesture !== 'function') return fail(r, 'gesture.none');
        // With the finger still down at the end, the screen is read once: what showed up while dragging (a place to
        // drop on, a bin, a highlight's words) is gone after the release, and she would never learn it was there.
        let held = null;
        const took = await backend.gesture({ points: [from, ...via, to].map((p) => ({ x: p.x, y: p.y })), holdMs: hold * 1000, moveMs: move * 1000, stayMs: stay * 1000, beforeUp: async () => { try { held = await read(0); } catch { /* not read: nothing is said of it */ } } });
        const was = new Set((r.view?.all ?? []).map((i) => i.words)), came = [...new Set((held?.view?.all ?? []).map((i) => i.words).filter((w) => w && !was.has(w)))].slice(0, 8);
        const line = (came.length ? `${said('gesture.during', { list: came.map((w) => `「${head(w, 20)}」`).join('、') })} ` : '') + said('gestured', { from: label(from), to: label(to), hold: hold ? said('gesture.hold', { s: hold }) : '', via: via.length ? said('gesture.via', { n: via.length }) : '', stay: stay ? said('gesture.stay', { s: stay }) : '', took: (Number(took) / 1000).toFixed(1) });
        return done(await settled(), line, before);
      }
      const dir = String(a.direction ?? '');
      if (!DIRECTIONS.includes(dir)) return fail(r, 'bad.direction');
      const where = said(`dir.${dir}`);
      if (!has(a.until)) {
        await backend.swipe(...stroke(dir, a.distance, from));
        return done(await settled(), said('swiped', { where }), before);
      }
      const until = String(a.until);
      let n = 0;
      while (!visible(r, until) && n < UNTIL_MAX) {
        await backend.swipe(...stroke(dir, a.distance, from));
        n++;
        const next = await settled();
        const stuck = sigOf(next) !== null && sigOf(next) === sigOf(r);
        r = next;
        if (stuck) return fail(r, 'until.end', { where, n, text: until });
      }
      if (visible(r, until)) return done(r, said('until.found', { where, n, text: until }), before);
      return fail(r, 'until.not', { where, n, text: until });
    },
    async phone_key(a) {
      const before = shown, key = String(a.key ?? '');
      if (!KEYS[key]) return fail(await read(freshMs), 'bad.key');
      await backend.key(KEYS[key]);
      return done(await settled(), said(`key.${key}`), before);
    },
    async phone_open(a) {
      const before = shown;
      if (has(a.link)) {
        await backend.openLink(String(a.link));
        return done(await settled(), said('opened.link', { link: String(a.link) }), before);
      }
      if (!has(a.app)) return fail(await read(freshMs), 'open.what');
      const list = await apps(0);
      const f = findApp(list, a.app);
      if (!f.app) {
        const names = (f.many ?? list).slice(0, 80).map((x) => (x.name !== x.pkg ? `${x.name}（${x.pkg}）` : x.pkg)).join('、');
        return fail(await read(freshMs), f.many ? 'open.many' : 'open.none', { app: String(a.app), list: names });
      }
      if (a.fresh) await backend.stop(f.app.pkg);
      await backend.launch(f.app.pkg);
      return done(await settled(), said(a.fresh ? 'opened.fresh' : 'opened', { app: appLine(f.app) }), before);
    },
    async phone_wait(a) {
      const before = shown;
      const want = has(a.appear) ? String(a.appear) : '', gone = has(a.gone) ? String(a.gone) : '';
      const limit = Math.min(WAIT_MAX_S, Math.max(1, Number(a.seconds) > 0 ? Number(a.seconds) : want || gone ? 15 : 3));
      const start = now();
      if (!want && !gone) { await sleep(limit * 1000); return done(await read(), said('waited', { s: limit }), before); }
      const met = (r) => (want ? visible(r, want) : true) && (gone ? r.view && !visible(r, gone) : true);
      let r = await read();
      while (!met(r) && now() - start < limit * 1000) { await sleep(1000); r = await read(); }
      const s = Math.round((now() - start) / 1000);
      const what = want && gone ? said('wait.both', { appear: want, gone }) : want ? said('wait.appear', { text: want }) : said('wait.gone', { text: gone });
      return met(r) ? done(r, said('wait.met', { what, s }), before) : fail(r, 'wait.timeout', { what, s: limit });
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
    const at = (target) => { const t = resolve(target, r); return t.why ? said('lands.unresolved', { target: JSON.stringify(target), why: said(`lands.why.${t.why}`, t.vars) }) : label(t); };
    const app = appLine(r.app);
    let what = null;
    if (tool === 'phone_tap') { const s = hold(a.hold); what = said(s ? 'lands.hold' : a.twice ? 'lands.twice' : 'lands.tap', { what: at(a.target), s }); }
    else if (tool === 'phone_type') {
      const focused = r.view?.all.find((i) => i.focused);
      what = said('lands.type', { field: has(a.into) ? at(a.into) : focused ? itemLine(focused) : said('lands.focused'), enter: a.enter ? said('typed.enter') : '' });
    } else if (tool === 'phone_swipe') what = has(a.to) ? said('lands.drag', { from: has(a.on) ? at(a.on) : '?', to: at(a.to) }) : said('lands.swipe', { where: said(`dir.${a.direction}`) });
    else if (tool === 'phone_key') what = said(`lands.key.${a.key}`);
    return what === null ? null : said('lands.in', { app, what });
  }

  return {
    names: Object.keys(tools),
    async run(tool, input = {}) {
      const why = ready();
      if (why) return { error: true, text: why };
      const a = input && typeof input === 'object' ? input : {};
      try { return await tools[tool](a); } catch (err) {
        audit({ kind: 'phone-tool-error', tool, error: String(err?.message ?? err).slice(0, 300) });
        return fail(await read(), 'broke', { why: String(err?.message ?? err).split('\n')[0].slice(0, 200) });
      }
    },
    lands,
  };
}

/** The tools' descriptions and parameters, as registered (descriptions in src/prompts/phone.<name>-tool.txt). */
export function toolDefs() {
  const target = { anyOf: [{ type: 'integer' }, { type: 'string' }, { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 }] };
  const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
  return [
    ['phone_look', 'phone.look-tool', obj({ image: { type: 'boolean' }, zoom: target })],
    ['phone_tap', 'phone.tap-tool', obj({ target, hold: { anyOf: [{ type: 'number' }, { type: 'boolean' }] }, twice: { type: 'boolean' } }, ['target'])],
    ['phone_type', 'phone.type-tool', obj({ text: { type: 'string' }, account: { type: 'string' }, into: target, append: { type: 'boolean' }, enter: { type: 'boolean' } })],
    ['phone_swipe', 'phone.swipe-tool', obj({ direction: { type: 'string', enum: DIRECTIONS }, distance: { type: 'string', enum: Object.keys(DISTANCE) }, on: target, until: { type: 'string' }, to: target, via: { type: 'array', items: target }, hold: { type: ['number', 'boolean'] }, seconds: { type: 'number' }, stay: { type: 'number' } })],
    ['phone_key', 'phone.key-tool', obj({ key: { type: 'string', enum: Object.keys(KEYS) } }, ['key'])],
    ['phone_open', 'phone.open-tool', obj({ app: { type: 'string' }, link: { type: 'string' }, fresh: { type: 'boolean' } })],
    ['phone_wait', 'phone.wait-tool', obj({ appear: { type: 'string' }, gone: { type: 'string' }, seconds: { type: 'number', minimum: 1, maximum: WAIT_MAX_S } })],
  ].map(([name, id, parameters]) => ({ name, parameters, description: prompt(id, { lines: LINES_MAX, until: UNTIL_MAX, max: WAIT_MAX_S, hold: HOLD_MAX_S, move: MOVE_MAX_S }) }));
}
