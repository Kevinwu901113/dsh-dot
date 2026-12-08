// dsh-dot/trunk/clock: time — her reminders (the host's schedule tools, kept to her one conversation) and a chance:
// after a quiet while, now and then, one message into her conversation that says this is a time she could find him —
// the facts only: the time, how long since he and she last spoke, whether a hand is busy. Whether she does, and what
// she says, is hers. Settings: dot.chance; what is kept: dsh-dot-trunk.json "chance". And the night: once a day, in a
// quiet hour, her things are put in order before her conversation is folded (dot.night; "night").
import { prompt, table } from '../prompts.js';
import { head, oneLine } from '../cut.js';
import { backTo, setAt, stampOf } from './text.js';
import { textOf } from './probe.js';

/** The host's schedule tools in her preset: a reminder she sets comes back into her conversation as a message. */
export const SCHEDULE_TOOLS = ['schedule_create', 'schedule_list', 'schedule_view', 'schedule_edit'];
/** The words of a reminder as she sets them (schedule_create, schedule_edit), by which it is known again when it is due. */
export const reminderKey = (text) => head(oneLine(String(text ?? '')), 200);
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
 * hers changed elsewhere) as one thing she reads; what cannot be read is given as it is, said to be so. `fromOf(words)`:
 * where she set that reminder and whether anyone asked for it ({ to, own }, index.js keeps it): the reminder says so,
 * and a send without `to` after it goes back there — to him when it is not known.
 */
export function scheduleEvent(m, fromOf = () => undefined, owner = '') {
  const raw = textOf(m?.content).trim(), line = (k) => raw.split('\n').find((l) => l.startsWith(`${k}: `))?.slice(k.length + 2);
  const json = (k) => { try { return JSON.parse(line(k) ?? ''); } catch { return undefined; } };
  if (raw.startsWith('[SCHEDULE CHANGE]')) {
    const hows = table('dot.trunk.reminder.how', {}), c = line('change') ?? '', how = Object.hasOwn(hows, c) ? hows[c] : undefined, title = json('schedule_title_json');
    return { kind: 'system', replyTo: 'owner', text: how && typeof title === 'string' ? prompt('dot.trunk.reminder.change', { title: oneLine(title), how }) : prompt('dot.trunk.reminder.change.raw', { raw }) };
  }
  const batch = raw.startsWith('[SCHEDULE REMINDER BATCH]') ? json('reminders_json') : null;
  const what = Array.isArray(batch) ? batch.map((r) => r?.reminder_prompt).filter((x) => typeof x === 'string') : raw.startsWith('[SCHEDULE REMINDER]') ? [json('reminder_prompt_json')].filter((x) => typeof x === 'string') : [];
  const from = what.map((w) => fromOf(reminderKey(w))).find(Boolean);
  return { kind: 'reminder', replyTo: backTo(from), own: Boolean(from?.own), text: what.length ? prompt('dot.trunk.reminder', { where: setAt(from, owner), what: what.length > 1 ? `\n${what.map((w) => `- ${w}`).join('\n')}` : what[0] }) : prompt('dot.trunk.reminder.raw', { raw }) };
}

/** How she sets a reminder, with this machine's time zone. */
export const clockUsage = () => ({ name: 'clock', owner: 'us', limit: 300, text: prompt('dot.trunk.clock.usage', { tz: Intl.DateTimeFormat().resolvedOptions().timeZone }) });

/** A reminder goes to her conversation only: another target opens a session in her folder that is not her. '' when it may go. */
export const scheduleRefusal = (tool, input) => (!SCHEDULE_TOOLS.includes(tool) || input.target === undefined || input.target === 'this_session' ? '' : prompt('dot.trunk.refused.schedule', { target: input.target }));

/**
 * The chance, by dot.chance (`settings`), kept in `store` ("chance"); `busy()`: how many hands are busy; `over()`: what
 * she may spend on her own doing today is spent (own.js) — no chance comes then.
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
    const n = (c.day === dayOf(t) ? c.n ?? 0 : 0) + 1;
    note({ at: t, day: dayOf(t), n, jit: Math.random() });
    await deliver({ at: t, kind: 'system', text: chanceText({ now: t, him: c.him, her: c.her, hands }), replyTo: 'owner', own: true });
    audit('trunk-chance', { forced, n, him: c.him ?? null, her: c.her ?? null, hands });
    return `送了（今天第 ${n} 次）`;
  }
  return {
    chance,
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

export const NIGHT_DEFAULTS = Object.freeze({ off: false, after: 3, quietMin: 60 });
/**
 * The night (MEMORY-PROTOCOL C15: saved before folded): once a local day, at the first quiet after dot.night.after
 * o'clock — he and she silent for quietMin, no hand busy, she not in a turn. In order: the day's record is written into
 * her folder (`record` → { name } or nothing); she gets one turn of her own with that, her handbook's use (`book` →
 * { file, used, limit }) and what her memory asks for at
 * `quiet`; her memory is told `beforeCompact`, and what it gives back is one more turn; her conversation is folded
 * (`fold`); her folder is versioned (`version`). A step that fails is audited and the rest goes on. `turn(text)` puts
 * the text into her conversation and resolves when that turn has ended; `has()`: her conversation exists (the night
 * does not open it). Kept in `store` ("night").
 */
export function createNight({ settings, store, now, has, busy, inTurn, record, book, moment, turn, fold, version, audit }) {
  const s = { ...NIGHT_DEFAULTS, ...(settings && typeof settings === 'object' ? settings : {}) };
  let running = false;
  async function night(forced = false) {
    const t = now(), c = store.get('chance') ?? {}, n = store.get('night') ?? {};
    if (s.off) return 'dot.night.off 是 true：关着';
    if (!has()) return '她的对话还没开过';
    if (running) return '正在收拾';
    if (!forced && (n.day === dayOf(t) || new Date(t).getHours() < s.after || t - Math.max(c.him ?? 0, c.her ?? 0) < s.quietMin * MIN || busy() || inTurn())) return '';
    running = true;
    store.set('night', { day: dayOf(t), at: t });
    const did = {};
    const step = async (name, fn) => { try { did[name] = await fn(); } catch (err) { did[name] = undefined; audit('trunk-night-error', { step: name, why: head(String(err?.message ?? err), 200) }); } return did[name]; };
    try {
      const rec = await step('record', () => record(t));
      const quiet = await step('quiet', () => moment('quiet'));
      const said = table('dot.trunk.night.record', { name: rec?.name ?? '' });
      await step('turn', () => turn([prompt('dot.trunk.night', { record: rec?.name ? said.some : said.none, ...book() }).trim(), String(quiet?.text ?? '').trim()].filter(Boolean).join('\n\n')));
      const before = await step('beforeCompact', () => moment('beforeCompact'));
      if (String(before?.text ?? '').trim()) await step('saved', () => turn(String(before.text).trim()));
      await step('fold', fold);
      await step('version', () => version('night'));
      audit('trunk-night', { forced, record: rec?.name ?? null, folded: did.fold ?? null });
    } finally { running = false; }
    return `收拾过了（记录：${did.record?.name ?? '没有'}；收起对话：${did.fold === true ? '收了' : did.fold === false ? '没有可收的' : '没做成'}）`;
  }
  return {
    night,
    status: () => { const n = store.get('night') ?? {}; return `夜里收拾：${s.off ? '关着（dot.night.off）' : `每天 ${s.after} 点后第一次安静（他和她都 ${s.quietMin} 分钟没说话、手上没事）`} · 上一次 ${n.at ? stampOf(n.at) : '还没有'} · /dot trunk night 立刻做一次`; },
  };
}
