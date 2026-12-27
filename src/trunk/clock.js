// dsh-dot/trunk/clock: time — her reminders (the host's schedule tools, kept to her one conversation) and a chance:
// after a quiet while, a message giving her time of her own and the last time each of them spoke.
// Settings: dot.chance; what is kept: dsh-dot-trunk.json "chance". And the tidy-up: once a day, in
// a quiet hour, she gets a turn to put her things in order, and then her conversation may be folded (dot.night; "night").
import { prompt, table } from '../prompts.js';
import { head, oneLine } from '../cut.js';
import { setAt, stampOf } from './text.js';
import { textOf } from './probe.js';

/** The host's schedule tools in her preset: a reminder she sets comes back into her conversation as a message. */
export const SCHEDULE_TOOLS = ['schedule_create', 'schedule_list', 'schedule_view', 'schedule_edit'];
export const CHANCE_DEFAULTS = Object.freeze({ off: false, quietMin: 90, everyMin: 120, perDay: 3, hours: [9, 23] });
export const chanceSettings = (c) => ({ ...CHANCE_DEFAULTS, ...(c && typeof c === 'object' ? c : {}) });
const MIN = 60_000;
export const dayOf = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };
const hourOf = (ms, h, plusDays = 0) => { const d = new Date(ms); d.setDate(d.getDate() + plusDays); d.setHours(h, 0, 0, 0); return d.getTime(); };

/**
 * The earliest the next chance may come (Infinity: none). `st`: { at, day, n, jit, him, her } — the last chance, its
 * local day and that day's count, a random 0–1 drawn at each chance (the gap is everyMin ±30%, a day's window opens up
 * to 45 minutes late), and when he and she last spoke.
 */
export function nextChance(s, st, now) {
  const jit = st.jit ?? 0.5;
  let t = Math.max(now, (st.him ?? 0) + s.quietMin * MIN, (st.her ?? 0) + s.quietMin * MIN, (st.at ?? 0) + s.everyMin * MIN * (0.7 + 0.6 * jit));
  for (let i = 0; i < 3; i++, t = hourOf(t, 0, 1)) {
    t = Math.max(t, hourOf(t, s.hours[0]) + jit * 45 * MIN);
    if (t < hourOf(t, s.hours[1]) && (dayOf(t) === st.day ? st.n ?? 0 : 0) < s.perDay) return t;
  }
  return Infinity;
}

/** When it was and how long ago, in the words of dot.trunk.chance.ago. */
const ago = (ms, now) => {
  const m = Math.max(0, Math.round((now - ms) / MIN));
  const w = table('dot.trunk.chance.ago', { stamp: ms ? stampOf(ms) : '', days: Math.floor(m / 1440), hours: Math.floor(m / 60), minutes: m % 60 });
  return !ms ? w.none : m >= 1440 ? w.days : m >= 60 ? (m % 60 ? w['hours-minutes'] : w.hours) : w.minutes;
};
/** What she reads under the system line (dot.trunk.chance). `hands`: how many hands are busy. */
export const chanceText = ({ now, him, her, hands = 0 }) => {
  const h = table('dot.trunk.chance.hands', { n: hands });
  return prompt('dot.trunk.chance', { him: ago(him, now), her: ago(her, now), hands: hands ? h.busy : h.idle }).trim();
};

/**
 * A message the host's schedule put into her conversation (dsh-schedule: a reminder due, several due at once, a task of
 * hers changed elsewhere) as one thing she reads; what cannot be read is given as it is, said to be so. `toOf(id)`:
 * where a send went when she set the reminder of that id (index.js keeps it): the reminder says so, and a send without
 * `to` after it goes back there. Not known, or several due at once that were set in different places: said so, and a
 * send after it must name its `to`.
 */
export function scheduleEvent(m, toOf = () => undefined, owner = '') {
  const raw = textOf(m?.content).trim(), line = (k) => raw.split('\n').find((l) => l.startsWith(`${k}: `))?.slice(k.length + 2);
  const json = (k) => { try { return JSON.parse(line(k) ?? ''); } catch { return undefined; } };
  if (raw.startsWith('[SCHEDULE CHANGE]')) {
    const hows = table('dot.trunk.reminder.how', {}), c = line('change') ?? '', how = Object.hasOwn(hows, c) ? hows[c] : undefined, title = json('schedule_title_json');
    return { kind: 'system', replyTo: 'owner', text: how && typeof title === 'string' ? prompt('dot.trunk.reminder.change', { title: oneLine(title), how }) : prompt('dot.trunk.reminder.change.raw', { raw }) };
  }
  const batch = raw.startsWith('[SCHEDULE REMINDER BATCH]') ? json('reminders_json') : null;
  const due = Array.isArray(batch) ? batch.map((r) => ({ id: r?.schedule_id, what: r?.reminder_prompt })) : raw.startsWith('[SCHEDULE REMINDER]') ? [{ id: json('schedule_id_json'), what: json('reminder_prompt_json') }] : [];
  const what = due.map((d) => d.what).filter((x) => typeof x === 'string');
  if (!what.length) return { kind: 'reminder', replyTo: '', text: prompt('dot.trunk.reminder.raw', { raw }) };
  const tos = new Set(due.map((d) => String(toOf(String(d.id ?? '')) ?? ''))), to = tos.size === 1 ? [...tos][0] : '';
  return { kind: 'reminder', replyTo: to, text: prompt('dot.trunk.reminder', { where: setAt(to, owner), what: what.length > 1 ? `\n${what.map((w) => `- ${w}`).join('\n')}` : what[0] }) };
}

/** How she sets a reminder, with this machine's time zone. */
export const clockUsage = () => ({ name: 'clock', owner: 'us', limit: 300, text: prompt('dot.trunk.clock.usage', { tz: Intl.DateTimeFormat().resolvedOptions().timeZone }) });

/** A reminder goes to her conversation only: another target opens a session in her folder that is not her. '' when it may go. */
export const scheduleRefusal = (tool, input) => (!SCHEDULE_TOOLS.includes(tool) || input.target === undefined || input.target === 'this_session' ? '' : prompt('dot.trunk.refused.schedule', { target: input.target }));

/**
 * The chance, by dot.chance (`settings`), kept in `store` ("chance"); `busy()`: how many hands are busy; `over()`: her
 * hands have used the day's lot (hands.js) — no chance comes then.
 */
export function createChance({ settings, store, now, qq, busy, inTurn, over = () => false, deliver, audit }) {
  const s = chanceSettings(settings);
  const st = () => store.get('chance') ?? {};
  const note = (patch) => store.set('chance', { ...st(), ...patch });
  if (st().jit == null) note({ at: now(), jit: Math.random() }); // a first start waits a gap, like a restart
  async function chance(forced = false) {
    const t = now(), c = st(), q = qq();
    const hands = busy();
    if (!q?.owner) return 'QQ 里没设他的号码（/qq owner），不知道他是谁';
    if (s.off) return 'dot.chance.off 是 true：关着';
    if (!forced && (t < nextChance(s, c, t) || hands || inTurn() || !q.connected || over())) return '';
    // An opportunity may refer to the interval that just elapsed. An unknown send breaks
    // the record of what the other person actually received. Never infer non-delivery.
    const idle = !forced && q.selfId && Number.isFinite(c.at)
      ? { at: t, since: Math.max(c.at, (c.uncertain ?? -1) + 1), self: q.selfId, place: `user:${q.owner}` }
      : undefined;
    const queued = await deliver({ at: t, kind: 'system', text: chanceText({ now: t, him: c.him, her: c.her, hands }), replyTo: 'owner' }, idle);
    if (queued === false) return '';
    const current = st(), n = (current.day === dayOf(t) ? current.n ?? 0 : 0) + 1;
    note({ at: t, day: dayOf(t), n, jit: Math.random() });
    audit('trunk-chance', { forced, n, him: c.him ?? null, her: c.her ?? null, hands });
    return `送了（今天第 ${n} 次）`;
  }
  return {
    chance,
    uncertain: () => note({ uncertain: now() }),
    /** He spoke (anywhere), or she spoke to him in his private chat: the quiet starts again. */
    heard(e) {
      const owner = qq()?.owner;
      if (e.kind === 'message' && e.from === 'owner') note({ him: now() });
      if (e.kind === 'said' && owner && e.place === `user:${owner}`) note({ her: now() });
    },
    status: () => {
      const c = st(), next = nextChance(s, c, now()), today = c.day === dayOf(now()) ? c.n ?? 0 : 0;
      return `主动机会：${s.off ? '关着（dot.chance.off）' : `下一次最早 ${Number.isFinite(next) ? stampOf(next) : '没有'}（还要手上没事、她不在一轮里、QQ 连着）`} · 今天 ${today}/${s.perDay} 次 · /dot trunk chance 立刻送一次`;
    },
  };
}

export const NIGHT_DEFAULTS = Object.freeze({ off: false, after: 3, quietMin: 60, foldOver: 50_000 });
/**
 * The tidy-up, once a local day, in two parts with her turn between them (MEMORY-PROTOCOL C15: saved before folded).
 * `start` — at the first quiet after dot.night.after o'clock (he and she silent for quietMin, counted from `since`,
 * when this started, at the earliest; no hand busy; she not in a turn): her folder is versioned, and one message goes
 * into her conversation with what her memory asks for at `quiet`. `ended` — when her turn then ends: if it was that
 * turn alone (no message came in meanwhile: `heard`), she and her hands are idle, and her conversation is past
 * foldOver tokens (`context()`), her memory is told `beforeCompact` — what it gives back goes in as one more message
 * and nothing is folded this time, nor when it fails — and otherwise the host folds her conversation (`fold`); her folder is versioned
 * again; only then is the day kept as done ("night"). Nothing waits on a timer: a turn that never ends is a day not
 * done, tried again at the next quiet.
 */
export function createNight({ settings, store, now, since, has, busy, inTurn, context, moment, deliver, fold, version, audit }) {
  const s = { ...NIGHT_DEFAULTS, ...(settings && typeof settings === 'object' ? settings : {}) };
  const why = (err) => head(String(err?.message ?? err), 200);
  let pending = null; // in: her turn is open. Keep tracking incoming messages until compaction is decided.
  async function start(forced = false) {
    const t = now(), c = store.get('chance') ?? {}, n = store.get('night') ?? {};
    if (s.off) return 'dot.night.off 是 true：关着';
    if (!has()) return '她的对话还没开过';
    if (pending) return '正在收拾';
    if (!forced && (n.day === dayOf(t) || new Date(t).getHours() < s.after || t - Math.max(c.him ?? 0, c.her ?? 0, since) < s.quietMin * MIN || busy() || inTurn())) return '';
    pending = { day: dayOf(t), at: t, forced };
    try {
      await version('day');
      const quiet = await moment('quiet');
      await deliver({ kind: 'system', text: [prompt('dot.trunk.night').trim(), String(quiet?.text ?? '').trim()].filter(Boolean).join('\n\n'), replyTo: 'owner' });
      pending.in = true;
    } catch (err) { pending = null; audit('trunk-night-error', { step: 'start', why: why(err) }); return `没做成（${why(err)}）`; }
    return '收拾的那条送进去了';
  }
  async function ended(p) {
    if (!p || p !== pending || !p.in) return;
    p.in = false;
    let folded = false, skipped = '';
    try {
      if (p.mixed) skipped = 'a message came in during the turn';
      else if (inTurn() || busy()) skipped = 'she or a hand is not idle';
      else if (context() < s.foldOver) skipped = 'her conversation is short';
      else {
        const before = String((await moment('beforeCompact'))?.text ?? '').trim();
        if (p.mixed || inTurn() || busy()) skipped = 'interrupted before compaction';
        else if (before) { skipped = 'her memory had more to say'; await deliver({ kind: 'system', text: before, replyTo: 'owner' }); }
        else folded = Boolean(await fold());
      }
      await version('night');
    } catch (err) { skipped = why(err); audit('trunk-night-error', { step: 'end', why: skipped }); }
    pending = null;
    store.set('night', { day: p.day, at: p.at, folded });
    audit('trunk-night', { forced: Boolean(p.forced), folded, skipped });
  }
  return {
    start, ended,
    /** A turn of hers ended: the tidy-up it closes — none unless the tidy-up's message was already in (a turn that
     *  ended before that is an earlier one). Given to `ended` once the turn has settled. */
    closing: () => (pending?.in ? pending : null),
    /** A thing went into her conversation: a message during the tidy-up turn makes that turn not the tidy-up alone. */
    heard(e) { if (pending && e?.kind === 'message') pending.mixed = true; },
    status: () => { const n = store.get('night') ?? {}; return `收拾：${s.off ? '关着（dot.night.off）' : `每天 ${s.after} 点后第一次安静（他和她都 ${s.quietMin} 分钟没说话、手上没事）`} · 上一次 ${n.at ? `${stampOf(n.at)}${n.folded ? '，收起了对话' : '，没收对话'}` : '还没有'}${pending ? ' · 正在收拾' : ''} · /dot trunk night 立刻做一次`; },
  };
}
