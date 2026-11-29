// dsh-dot/howto: the know-how book (手艺簿) — what her hands learn using her phone and computer, written after a
// thing from what was actually done, read back the next time they are there. 越用越快、越准、越省.
//
// Places: 'phone' (the phone itself: home screen, settings, notification shade, keyboard, system dialogs),
// 'computer', and each app on the phone. The unit is a thing (dot/ledger.js): every device call her hands make
// while a thing runs is a step of that thing in the place it happened (the app in front after it; a batch counts
// its steps), with the short error type of a step that failed.
//   record   when the thing ends: one line per place in <home>/her/howto/_log.jsonl — steps, errors, the thing's
//            outcome (the book's, not anyone's report), its time and cost, and its share of the thing's steps
//   reflect  a place worth learning from (real errors, clearly more steps than usual, a first long run, or a run
//            that broke off): one small call reads the calls made there (never the screen's text), the outcome,
//            the notes, and the runs before, and rewrites the notes — pitfalls, and the short ways that worked
//            (only from a run that was done). It also names the task, so the same task's runs line up: done how
//            often, in how many steps, at what cost. A call one of her own rules refused (src/refusals.js) is
//            marked ⊘ and is no lesson. Notes from before refusals were told apart (no _meta.json) are read over
//            once (`review`) before they are given again. One reflection per place at a time; at most one per
//            place per hour and a few a day.
//   route    each run that was done keeps its way there (the calls that went through, words typed left out); per
//            task the shortest way that was done is its shortcut, with how many times it was walked — counted by code
//   recall   the first time her hands are in a place in a thing, its notes come along with the call's result,
//            with how the tasks there went and their shortcuts — as reference, not instructions
//   help     each line says whether that place's notes (`notes`) and shortcut (`shortcut`; `route` is the way walked)
//            were given to the thing's hands: given · none (nothing to give) · review (old notes, being read over) ·
//            withheld (the trial, below); places whose notes came along where the thing took no step of its own (the
//            phone itself, beside an app) are in `beside`. A line without `notes` is from before this was written down.
//   trial    (dot.howtoTrial, 11-25: test with and without before deciding whether the notes and the night's check stay)
//            a thing is given the notes or not by a coin fixed by its id (`gives`); `/dot howto trial` reads the two arms
//            from the log (`trialReading`). While it is on, the log is not cut, so its first days are still there to read.
// The notes are plain files (<home>/her/howto/<place>.md): she, or he, can edit them.
import { readJson, writeText } from '../fsstore.js';
import { mkdirSync, readFileSync, readdirSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { wasRefused } from '../refusals.js';
import { head } from '../cut.js';
import { yuanText } from '../price.js';

const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${head(t, n)}…` : t; };
const read = (f) => { try { return readFileSync(f, 'utf8'); } catch (error) { void error; return ''; } };
/** Write whole, or not at all (tmp + rename). */
const writeAtomic = (f, text) => writeText(f, text);
/** A file name for a place: no path separators or oddities. */
export const fileOf = (app) => `${String(app || 'phone').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 60)}.md`;
/** Web addresses never go into the notes. */
const noUrls = (s) => String(s ?? '').replace(/\bhttps?:\/\/\S+|\bwww\.\S+/gi, '（链接）');
/** An error as a short type: the first line, no addresses, no quoted text from the screen. */
export const errorType = (e) => clip(noUrls(String(e ?? '').split('\n')[0]).replace(/[「“"].{12,}?[」”"]/g, '"…"'), 100);
/** Refusals (gates, his yes, the phone busy) are not mistakes in the app. */
export const isRefusal = (e) => wasRefused(e) || /denied|rejected|not allowed|approval|审批|批准|拒绝|被拦|用不了|lease|另一个会话|同一件事已经试了|要先问过他|要他本人来|这一步不做|dsh-interlude:|dsh-dot/i.test(String(e ?? ''));
/** What a place is called where it is read: the phone itself and the computer have no app name. */
export const placeName = (app) => (app === 'phone' ? '这台手机（桌面、设置、通知栏、输入法、系统弹窗）' : app === 'computer' ? '这台电脑' : app);
/** Outcomes that are a run that broke off: worth a lesson even when short. */
const BROKE = new Set(['failed', 'timeout']);
/** A way longer than this is no shortcut: not kept as a route. */
const ROUTE_MAX = 30;

/** One call as it is read back: "launch_app(com.max.xiaoheihe)", "click(421,428)", "type(浮游世界)". */
function callLine(tool, input) {
  const short = String(tool).replace(/^.*__/, '').replace(/^mobile_/, '');
  const a = input && typeof input === 'object' ? input : {};
  const bits = [];
  for (const k of ['packageName', 'text', 'button', 'direction', 'url', 'command', 'x', 'y']) if (a[k] !== undefined && a[k] !== '') bits.push(k === 'x' || k === 'y' ? a[k] : clip(k === 'url' ? noUrls(a[k]) : a[k], 30));
  const list = batchSteps(a);
  if (list) bits.push(list.map((s) => String(s?.name ?? s?.tool ?? '').replace(/^mobile_/, '')).join('+'));
  return `${short}(${bits.join(',')})`;
}
/** A step of a route: the call without the words typed (they belong to that one time), coordinates as they were. */
const routeLine = (tool, input) => callLine(tool, input && typeof input === 'object' && input.text ? { ...input, text: '…' } : input);
/** Two routes are the same way when their steps match, taps no more than a little off (30 px). */
const NUM = /(?<=[(,])(\d{1,4})(?=[,)])/g;
function sameWay(a, b) {
  if (a.length !== b.length) return false;
  return a.every((l, i) => {
    if (l.replace(NUM, '#') !== b[i].replace(NUM, '#')) return false;
    const x = l.match(NUM) ?? [], y = b[i].match(NUM) ?? [];
    return x.every((n, j) => Math.abs(Number(n) - Number(y[j])) <= 30);
  });
}
/** The steps of a mobile_batch_commands call, or null. */
const batchSteps = (a) => { const l = a?.steps ?? a?.commands; return Array.isArray(l) ? l : null; };
/** The app a batch opens, if it does. */
export const batchLaunch = (a) => (batchSteps(a) ?? []).map((s) => s?.arguments?.packageName ?? s?.args?.packageName ?? s?.packageName).find(Boolean) ?? '';
/** Failed steps reported inside a batch's text result ("Step 3 (…) failed: …"). */
export const batchFailures = (text) => [...String(text ?? '').matchAll(/Step \d+[^\n]*?\) failed:([^\n]*)/g)].map((m) => m[1].trim());

/** The reply tool of the reflection: provider-validated JSON. */
export function howtoTool() {
  return {
    name: 'howto',
    description: 'The rewritten notes for this place. Call it exactly once.',
    parameters: {
      type: 'object',
      properties: {
        task: { type: 'string', description: '这次在这里做的事的短名（八个字以内，如「登录」「发帖」「看消息」）；和 knownTasks 里某个是同一件事，就用那个名字' },
        notes: { type: 'string', description: '这里的经验笔记全文（Markdown，中文）' },
      },
      required: ['notes'],
    },
  };
}

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : 0; };
const day = (at) => `${new Date(at).getMonth() + 1}-${new Date(at).getDate()}`;

// The trial's coin: one bit of a hash of the thing's id. The same thing gets the same side however often it is asked
// (nothing kept), and neighbouring things (t41, t42) fall independently, so no rhythm of his days lines up with it.
// What it does not separate is the night's check (nightcheck.js): it only changes notes, and without notes there is
// nothing for it to check — "given" means the notes as the check left them, which is what is to be kept or not.
export const gives = (thing) => (createHash('sha1').update(String(thing ?? '')).digest()[0] & 1) === 0;
/** How much help a place's line says came, least to most: a later visit in the same thing can only raise it. */
const HELP = { none: 0, review: 1, withheld: 2, given: 3 };
/** Fewer runs than this in an arm and its numbers cannot be told from the other's yet: said so, not tested — he reads counts, not a verdict. */
export const TRIAL_FEW = 10;
const ARMS = new Set(['given', 'withheld']);

/**
 * The trial, read from the log: runs while it was on, at places that had notes then, per arm (given · withheld) — over
 * things (all of a thing's places together: its outcome, time and cost; its steps and errors added up) and per place
 * (that place's steps and errors, its share of the cost; the time is the whole thing's). Medians are the middle one
 * (the upper of two). Lines from before the arm was written down, or with the trial off, are counted apart.
 * → { things: { given, withheld }, places: [{ app, given, withheld }], outside: { old, off, none, review }, unused: [{ app, runs, withheld, review }], from, to }
 *   each arm: { n, reached: [done, of those with an outcome], steps, errors, ms, tokens, yuan (null: none known) }
 * @param noted the places that have notes now (a place never visited is a candidate for removal too)
 */
export function trialReading(lines, { noted = [] } = {}) {
  const marked = lines.filter((r) => typeof r.notes === 'string');
  const outside = { old: lines.length - marked.length, off: 0, none: 0, review: 0 };
  const arms = () => ({ given: [], withheld: [] });
  const byPlace = new Map(), byThing = new Map(), seen = new Map(); // seen: place → { runs, given, withheld, review }
  const saw = (app, notes) => { if (notes === 'none') return; const s = seen.get(app) ?? { runs: 0, given: 0, withheld: 0, review: 0 }; s.runs++; s[notes]++; seen.set(app, s); };
  for (const r of marked) {
    saw(r.app, r.notes);
    for (const [app, b] of Object.entries(r.beside ?? {})) saw(app, b?.notes);
    if (!r.trial) { outside.off++; continue; }
    if (r.notes === 'none' || r.notes === 'review') outside[r.notes]++;
    const share = typeof r.share === 'number' ? r.share : 1;
    if (ARMS.has(r.notes)) (byPlace.get(r.app) ?? byPlace.set(r.app, arms()).get(r.app))[r.notes].push({ outcome: r.outcome, steps: r.steps, errors: r.errors, ms: r.ms, tokens: (r.tokens ?? 0) * share, yuan: typeof r.yuan === 'number' ? r.yuan * share : null });
    if (r.thing) (byThing.get(r.thing) ?? byThing.set(r.thing, []).get(r.thing)).push(r);
  }
  const things = arms();
  for (const rows of byThing.values()) {
    const helped = rows.flatMap((r) => [r.notes, ...Object.values(r.beside ?? {}).map((b) => b?.notes)]);
    const arm = helped.includes('given') ? 'given' : helped.includes('withheld') ? 'withheld' : '';
    if (!arm) continue;
    const [r] = rows;
    things[arm].push({ outcome: r.outcome, steps: rows.reduce((n, x) => n + x.steps, 0), errors: rows.reduce((n, x) => n + x.errors, 0), ms: r.ms, tokens: r.tokens ?? 0, yuan: typeof r.yuan === 'number' ? r.yuan : null });
  }
  const sum = (runs) => {
    const ended = runs.filter((x) => x.outcome), ys = runs.map((x) => x.yuan).filter((y) => typeof y === 'number');
    return { n: runs.length, reached: [ended.filter((x) => x.outcome === 'done').length, ended.length], steps: median(runs.map((x) => x.steps)), errors: median(runs.map((x) => x.errors)), ms: median(runs.map((x) => x.ms ?? 0)), tokens: Math.round(median(runs.map((x) => x.tokens))), yuan: ys.length ? median(ys) : null };
  };
  const both = (a) => ({ given: sum(a.given), withheld: sum(a.withheld) });
  for (const app of noted) if (!seen.has(app)) seen.set(app, { runs: 0, given: 0, withheld: 0, review: 0 });
  return {
    things: both(things),
    places: [...byPlace].map(([app, a]) => ({ app, ...both(a) })).sort((a, b) => b.given.n + b.withheld.n - a.given.n - a.withheld.n),
    outside,
    unused: [...seen].filter(([, s]) => !s.given).map(([app, s]) => ({ app, runs: s.runs, withheld: s.withheld, review: s.review })).sort((a, b) => (a.app < b.app ? -1 : a.app > b.app ? 1 : 0)),
    from: marked.length ? Math.min(...marked.map((x) => x.at)) : null, to: marked.length ? Math.max(...marked.map((x) => x.at)) : null,
  };
}

/** The reading as he reads it: counts and medians, and where an arm is too small to say anything, that it is. */
export function trialText(r, { on = false } = {}) {
  const word = { given: '给了笔记', withheld: '没给（试验）' };
  const secs = (ms) => (ms >= 60000 ? `${Math.floor(ms / 60000)} 分 ${Math.round((ms % 60000) / 1000)} 秒` : `${Math.round(ms / 1000)} 秒`);
  const row = (a, unit = '次') => (a.n ? `${a.n} ${unit} · 做到 ${a.reached[0]}/${a.reached[1]} · 步数 ${a.steps} · 错 ${a.errors} · 用时 ${secs(a.ms)} · 花费 ${Math.round(a.tokens / 1000)}k 折算 token${a.yuan !== null ? `（${yuanText(a.yuan)}）` : ''}${a.n < TRIAL_FEW ? `（不到 ${TRIAL_FEW} ${unit}）` : ''}` : `0 ${unit}`);
  const out = [`手艺簿有/无对照（dot.howtoTrial ${on ? '开着' : '关着'}）${r.from ? `：记录 ${day(r.from)} 到 ${day(r.to)}` : ''}；下面是中位数`];
  const { given, withheld } = r.things;
  if (!given.n && !withheld.n) out.push('试验开着的时候，还没有哪件事到过有笔记的地方');
  else {
    out.push('按件（一件事所有地方合起来）：', `  ${word.given}：${row(given, '件')}`, `  ${word.withheld}：${row(withheld, '件')}`);
    const few = ['given', 'withheld'].filter((k) => r.things[k].n < TRIAL_FEW);
    if (few.length) out.push(`  （${few.map((k) => word[k]).join('、')}不到 ${TRIAL_FEW} 件：现在这些数还分不出两边有没有差别）`);
    const shown = r.places.filter((p) => p.given.n + p.withheld.n >= TRIAL_FEW), rest = r.places.length - shown.length;
    if (shown.length) out.push('按地方（这个地方的步数、错和花费份额；用时是整件事的）：', ...shown.flatMap((p) => [`  ${p.app}`, `    ${word.given}：${row(p.given)}`, `    ${word.withheld}：${row(p.withheld)}`]));
    if (rest) out.push(`  另有 ${rest} 处合起来不到 ${TRIAL_FEW} 次，没按地方列`);
  }
  const o = r.outside, apart = [o.old && `旧记录 ${o.old} 行（那时没记给没给）`, o.off && `试验没开时 ${o.off} 行`, o.none && `到的地方还没有笔记 ${o.none} 行`, o.review && `笔记在等重读 ${o.review} 行`].filter(Boolean);
  if (apart.length) out.push(`不在对照里：${apart.join(' · ')}`);
  if (r.unused.length) out.push(`这段记录里笔记一次也没给到手上的地方（无用功的候选）：${r.unused.map((u) => `${u.app}（${u.runs ? `到过 ${u.runs} 次${u.withheld ? `，试验没给 ${u.withheld} 次` : ''}${u.review ? `，等重读 ${u.review} 次` : ''}` : '没到过'}）`).join('、')}`);
  return out.join('\n');
}

export function createHowto({ dir, minSteps = 12, maxChars = 800, keepRuns = 400, cooldownMs = 3600000, dailyReflections = 8, trial = false, now = () => Date.now() } = {}) {
  mkdirSync(dir, { recursive: true });
  const logFile = join(dir, '_log.jsonl');
  const runs = new Map();    // session id → Map(place → { steps, errors: [], calls: [], refused })
  const shown = new Map();   // session id → Set(places whose notes it has been given)
  const help = new Map();    // session id → Map(place → { notes, shortcut }): what its hands were given there (HELP), for the log
  const mark = (sessionId, app, notes, shortcut) => {
    const m = help.get(sessionId) ?? help.set(sessionId, new Map()).get(sessionId), was = m.get(app);
    if (!was || HELP[notes] > HELP[was.notes] || (notes === was.notes && HELP[shortcut] > HELP[was.shortcut])) m.set(app, { notes, shortcut });
  };
  const lastReflect = new Map(); // place → when
  const lines = () => read(logFile).split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch (error) { void error; return null; } }).filter(Boolean);
  // A log from before things had outcomes said "worked" (the reflection's judgement): read once as an outcome.
  { const all = lines(); if (all.some((r) => 'worked' in r)) { try { writeAtomic(logFile, `${all.map(({ worked, ...r }) => JSON.stringify(r.outcome || worked === undefined ? r : { ...r, outcome: worked ? 'done' : 'failed' })).join('\n')}\n`); } catch (error) { void error; } } }
  // Notes written before refusals were told apart from the app's own errors may teach ways around a rule
  // of ours: each is read over once before it is given again. A new folder has nothing to read over.
  const metaFile = join(dir, '_meta.json');
  let meta = null;
  meta = readJson(metaFile, null).value;
  if (!meta || !Array.isArray(meta.review)) {
    let old = [];
    try { old = readdirSync(dir).filter((f) => f.endsWith('.md') && read(join(dir, f)).trim()).map((f) => f.slice(0, -3)); } catch (error) { void error; }
    meta = { rules: 2, review: old };
    try { writeAtomic(metaFile, `${JSON.stringify(meta)}\n`); } catch (error) { void error; }
  }
  const reviewed = (app) => { const f = fileOf(app).slice(0, -3); if (!meta.review.includes(f)) return; meta.review = meta.review.filter((a) => a !== f); try { writeAtomic(metaFile, `${JSON.stringify(meta)}\n`); } catch (error) { void error; } };
  let today = '', reflectedToday = 0;
  const runsOf = (app) => lines().filter((r) => r.app === app);
  let seq = 0;
  const api = {
    dir,
    notes: (app) => read(join(dir, fileOf(app))).trim(),
    /** Whether the notes for `app` are still to be read over (see above). */
    needsReview: (app) => meta.review.includes(fileOf(app).slice(0, -3)),
    /**
     * Whether a reading over of `app`'s old notes may start now, at the reflection's own pace: a place once in cooldownMs
     * and the day's cap, counted with the reflections — a reading over that failed is not asked again at her hands' next step there.
     */
    reviewDue(app) {
      if (!api.needsReview(app) || now() - (lastReflect.get(app) ?? 0) < cooldownMs) return false;
      const d = new Date(now()).toDateString();
      if (d !== today) { today = d; reflectedToday = 0; }
      if (reflectedToday >= dailyReflections) return false;
      lastReflect.set(app, now()); reflectedToday++;
      return true;
    },
    /** How each task named in `app` went, oldest first: [{ task, runs, done, steps: [n, …], tokens: [n, …] }] (steps and cost of the runs that were done). */
    tasks(app) {
      const by = new Map();
      for (const r of runsOf(app)) {
        if (!r.task) continue;
        // A thing is known where most of it happened: the two steps it took on the way through another place are
        // not "how it is done" there (11-23: 「发短信查流量」, 39 steps in the messaging app, stood on the phone
        // itself as done in 2 steps by listing the devices).
        if (typeof r.share === 'number' && r.share < 0.5) continue;
        const t = by.get(r.task) ?? { task: r.task, runs: 0, done: 0, steps: [], tokens: [] };
        t.runs++;
        if (r.outcome === 'done') { t.done++; t.steps.push(r.steps); if (r.tokens) t.tokens.push(Math.round(r.tokens * (r.share ?? 1))); }
        if (r.outcome === 'done' && Array.isArray(r.route) && r.route.length) {
          const ways = (t.ways ??= []), w = ways.find((x) => sameWay(x.route, r.route));
          if (w) w.n++; else ways.push({ route: r.route, n: 1 });
        }
        by.set(r.task, t);
      }
      // The shortcut: the shortest way that was done, and how many times it was (most times among equally short).
      return [...by.values()].map(({ ways, ...t }) => {
        const best = ways ? [...ways].sort((a, b) => a.route.length - b.route.length || b.n - a.n)[0] : null;
        return best ? { ...t, route: best.route, walked: best.n } : t;
      });
    },
    /** The last few runs in `app`: [{ id, at, thing, steps, errors, outcome, task, ms, tokens, share }]. */
    recent: (app, n = 5) => runsOf(app).slice(-n),
    /** Places with notes or runs. */
    apps() {
      let names = [];
      try { names = readdirSync(dir).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3)); } catch (error) { void error; }
      return [...new Set([...names, ...lines().map((r) => r.app)])].sort();
    },
    /** A device call of a thing under way in this session, after it ran, in `app` ('phone' for the phone itself). → app */
    step(sessionId, app, tool, input, { isError = false, error = '' } = {}) {
      if (!sessionId) return '';
      const run = runs.get(sessionId) ?? new Map();
      runs.set(sessionId, run);
      const a = run.get(app) ?? { steps: 0, errors: [], calls: [], route: [], refused: 0 };
      const batch = batchSteps(input);
      a.steps += batch ? Math.max(1, batch.length) : 1;
      const failures = [...(isError ? [error] : []), ...(batch ? batchFailures(error) : [])].filter((e) => e && !isRefusal(e)).map(errorType);
      a.errors.push(...failures);
      const refused = isError && !failures.length && isRefusal(error);
      if (refused) a.refused++;
      if (!failures.length && !refused && a.route.length <= ROUTE_MAX) a.route.push(routeLine(tool, input));
      const mark = failures.length ? ` ✗ ${failures.join('；')}` : refused ? ' ⊘' : '';
      if (a.calls.length < 60) { a.calls.push(`${callLine(tool, input)}${mark}`); (a.kept ??= []).push(`${routeLine(tool, input)}${mark}`); } // kept: the same steps with the words typed left out
      run.set(app, a);
      return app;
    },
    /**
     * The first time this session is in `app` and it has notes: them, and how its tasks went; else null. What was
     * given — or why not — is marked for the log (help). With the trial on, `thing` (its ledger id) decides by the coin.
     */
    take(sessionId, app, { thing = '' } = {}) {
      if (!sessionId || !app) return null;
      const seen = shown.get(sessionId) ?? new Set();
      if (seen.has(app) || help.get(sessionId)?.get(app)?.notes === 'withheld') return null; // the coin of a thing does not change
      const notes = api.notes(app);
      if (!notes) { mark(sessionId, app, 'none', 'none'); return null; } // nothing learned here yet: try again next time
      const tasks = api.tasks(app), last = api.recent(app, 3).filter((r) => !r.task);
      // A shortcut is only ever given with the notes, as a line of `said` below: the last six tasks are what would be said.
      const routed = tasks.slice(-6).some((t) => t.route);
      if (api.needsReview(app)) { mark(sessionId, app, 'review', routed ? 'review' : 'none'); return null; }   // old notes, not read over yet: not given as they are
      // Withheld: neither the notes nor the shortcut nor how the tasks went — nothing of the book reaches these hands here.
      if (trial && !gives(thing)) { mark(sessionId, app, 'withheld', routed ? 'withheld' : 'none'); return null; }
      seen.add(app); shown.set(sessionId, seen);
      mark(sessionId, app, 'given', routed ? 'given' : 'none');
      const said = [
        ...tasks.slice(-6).map((t) => `「${t.task}」做成 ${t.done}/${t.runs} 次${t.steps.length ? `，步数 ${t.steps.slice(-4).join('→')}` : ''}${t.route ? `；捷径（这样走成过 ${t.walked} 次）：${t.route.join(' → ')}` : ''}`),
        ...last.map((r) => `${day(r.at)} ${r.steps} 步${r.errors ? `、错 ${r.errors} 次` : ''}${r.outcome && r.outcome !== 'done' ? '、没做成' : ''}`),
      ];
      // The cap is where the notes are used: the file is hers to write (she can, or he), what her hands are given is at
      // most maxChars of it (11-26: computer.md had grown to 2,355 characters past an 800 cap kept only on one way in).
      const given = notes.length > maxChars ? `${notes.slice(0, maxChars)}\n（后面还有 ${notes.length - maxChars} 字没给：笔记太长了）` : notes;
      return { app, notes: given, recent: said.join('；') };
    },
    /**
     * The thing in this session ended: log each place's run; a place worth learning from comes back as
     * { id, app, task, outcome, steps, errors, calls, tokens } for the reflection. Worth it: real errors, a run
     * that broke off, or clearly more steps than usual there (≥ minSteps and above 1.5× the median), or a first
     * long run in a place with no notes yet — and the place not reflected on within cooldownMs, and the day's cap not hit.
     * @param end.task the thing as it was given  @param end.outcome the book's  @param end.ms, end.tokens, end.yuan the whole thing's
     */
    end(sessionId, { thing = '', task = '', name = '', outcome = '', ms = 0, tokens = 0, yuan = null } = {}) {
      const run = runs.get(sessionId), helped = help.get(sessionId) ?? new Map();
      runs.delete(sessionId); shown.delete(sessionId); help.delete(sessionId);
      if (!run) return [];
      // What each place's line says its hands were given there; places whose notes came along without a step there, on every line.
      const beside = Object.fromEntries([...helped].filter(([p]) => !run.has(p)));
      const given = (app) => ({ ...(helped.has(app) ? helped.get(app) : {}), ...(Object.keys(beside).length ? { beside } : {}), ...(trial ? { trial: true } : {}) });
      const out = [];
      const d = new Date(now()).toDateString();
      if (d !== today) { today = d; reflectedToday = 0; }
      const total = [...run.values()].reduce((n, a) => n + a.steps, 0) || 1;
      for (const [app, a] of run) {
        const before = runsOf(app).map((r) => r.steps);
        const id = `${now().toString(36)}${(seq++).toString(36)}`;
        const share = Math.round((a.steps / total) * 100) / 100;
        const long = a.steps >= minSteps && (!before.length || !api.notes(app) || a.steps > 1.5 * median(before.slice(-8)));
        const broke = BROKE.has(outcome) && a.steps >= 3;
        const reflect = Boolean(long || broke || a.errors.length) && now() - (lastReflect.get(app) ?? 0) >= cooldownMs && reflectedToday < dailyReflections;
        // A run the notes are written from keeps its steps as they were (calls): what the notes say can be held
        // against them later (nightcheck.js) — notes with nothing on record behind them are only someone's say-so.
        try { appendFileSync(logFile, `${JSON.stringify({ id, at: now(), ...(thing ? { thing } : {}), app, steps: a.steps, errors: a.errors.length, ...(outcome ? { outcome } : {}), ...(name ? { task: clip(noUrls(name), 12) } : {}), ...(outcome === 'done' && a.route.length && a.route.length <= ROUTE_MAX ? { route: a.route } : {}), ms: Math.round(ms), tokens: Math.round(tokens), ...(typeof yuan === 'number' ? { yuan } : {}), share, ...given(app), ...(reflect ? { calls: a.kept ?? [] } : {}) })}\n`); } catch (error) { void error; }
        if (!reflect) continue;
        lastReflect.set(app, now()); reflectedToday++;
        out.push({ id, app, task: clip(noUrls(task), 160), ...(name ? { name: clip(noUrls(name), 12) } : {}), outcome, steps: a.steps, errors: a.errors, calls: a.calls, tokens: Math.round(tokens * share) });
      }
      try { const all = read(logFile).split('\n').filter(Boolean); if (!trial && all.length > keepRuns) writeAtomic(logFile, `${all.slice(-keepRuns).join('\n')}\n`); } catch (error) { void error; }
      return out;
    },
    /** What the reflection reads (the notes as they are when it starts). */
    input(r) {
      if (r.review) return { place: placeName(r.app), notesNow: api.notes(r.app) || null, limits: { notesMaxChars: maxChars } };
      return {
        place: placeName(r.app), thingWas: r.task, ...(r.name ? { named: r.name } : {}), outcome: r.outcome || 'unknown', steps: r.steps, tokens: r.tokens, errors: r.errors, calls: r.calls,
        notesNow: api.notes(r.app) || null, knownTasks: api.tasks(r.app).map(({ task, runs, done, steps, route, walked }) => ({ task, runs, done, steps: steps.slice(-4), ...(route ? { route, walked } : {}) })),
        recentRuns: api.recent(r.app, 8).map(({ steps, errors, outcome, task, tokens, share }) => ({ steps, errors, outcome, ...(task ? { task } : {}), ...(tokens ? { tokens: Math.round(tokens * (share ?? 1)) } : {}) })),
        limits: { notesMaxChars: maxChars },
      };
    },
    /** Keep a reflection's result: the notes (no addresses, capped), and the task's name onto that run's log line. */
    keep(app, { notes, task } = {}, runId = '') {
      const text = noUrls(notes).trim();
      if (!text) return false;
      const name = clip(noUrls(task), 12);
      writeAtomic(join(dir, fileOf(app)), `${text.length > maxChars ? text.slice(0, maxChars) : text}\n`);
      for (const seen of shown.values()) seen.delete(app); // new notes: given again on the next visit
      reviewed(app);
      if (runId && name) {
        try {
          const all = read(logFile).split('\n').filter(Boolean).map((l) => { try { const j = JSON.parse(l); if (j.id === runId && !j.task) return JSON.stringify({ ...j, task: name }); } catch (error) { void error; } return l; });
          writeAtomic(logFile, `${all.join('\n')}\n`);
        } catch (error) { void error; }
      }
      return true;
    },
    /** What is on record about a place, for holding its notes against (nightcheck.js): its last runs, with their steps where kept. */
    records: (app, n = 30) => runsOf(app).slice(-n).map(({ id, at, task, outcome, steps, errors, route, calls, share }) => ({ id, day: day(at), ...(task ? { task } : {}), outcome: outcome || 'unknown', steps, errors, ...(typeof share === 'number' ? { share } : {}), ...(calls ? { calls } : route ? { route } : {}) })),
    /** The notes of a place, rewritten by the code from a check of them (not by a model's rewriting): given again on the next visit. */
    amend(app, text) {
      const t = noUrls(text).trim();
      writeAtomic(join(dir, fileOf(app)), t ? `${t}\n` : '');
      for (const seen of shown.values()) seen.delete(app);
      return true;
    },
    /** For the panel: each place, whether it has notes, how its tasks went. */
    summary: () => api.apps().map((app) => ({ app, notes: Boolean(api.notes(app)), tasks: api.tasks(app), last: api.recent(app, 10).map((r) => r.steps) })),
    forget(sessionId) { runs.delete(sessionId); shown.delete(sessionId); help.delete(sessionId); },
    /** The trial as it stands (trialReading), and as he reads it (/dot howto trial). */
    trial: () => trialReading(lines(), { noted: api.apps().filter((a) => api.notes(a)) }),
    trialText: () => trialText(api.trial(), { on: trial }),
  };
  return api;
}
