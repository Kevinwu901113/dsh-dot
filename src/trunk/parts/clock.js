// dsh-dot/trunk/parts/clock: time — her reminders (the host's schedule tools, kept to her one conversation) and a chance:
// after a quiet while, now and then, one message into her conversation that says this is a time she could find him —
// the facts only: the time, how long since he and she last spoke, whether a hand is busy. Whether she does, and what
// she says, is hers. Settings: dot.chance; what is kept: dsh-dot-trunk.json "chance".
import { prompt, table } from '../../prompts.js';
import { oneLine } from '../../cut.js';
import { PLACE_NAME, stampOf } from '../text.js';
import { textOf } from '../probe.js';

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
/** What she reads under the system line (dot.trunk.chance). `hands`: the places a hand is busy at. */
export const chanceText = ({ now, him, her, hands = [] }) => {
  const h = table('dot.trunk.chance.hands', { hands: hands.join('、') });
  return prompt('dot.trunk.chance', { him: ago(him, now), her: ago(her, now), hands: hands.length ? h.busy : h.idle }).trim();
};

/**
 * A message the host's schedule put into her conversation (dsh-schedule: a reminder due, several due at once, a task of
 * hers changed elsewhere) as one thing she reads; what cannot be read is given as it is, said to be so.
 */
export function scheduleEvent(m) {
  const raw = textOf(m?.content).trim(), line = (k) => raw.split('\n').find((l) => l.startsWith(`${k}: `))?.slice(k.length + 2);
  const json = (k) => { try { return JSON.parse(line(k) ?? ''); } catch { return undefined; } };
  if (raw.startsWith('[SCHEDULE CHANGE]')) {
    const hows = table('dot.trunk.reminder.how', {}), c = line('change') ?? '', how = Object.hasOwn(hows, c) ? hows[c] : undefined, title = json('schedule_title_json');
    return { kind: 'system', replyTo: 'owner', text: how && typeof title === 'string' ? prompt('dot.trunk.reminder.change', { title: oneLine(title), how }) : prompt('dot.trunk.reminder.change.raw', { raw }) };
  }
  const batch = raw.startsWith('[SCHEDULE REMINDER BATCH]') ? json('reminders_json') : null;
  const what = Array.isArray(batch) ? batch.map((r) => r?.reminder_prompt).filter((x) => typeof x === 'string') : raw.startsWith('[SCHEDULE REMINDER]') ? [json('reminder_prompt_json')].filter((x) => typeof x === 'string') : [];
  return { kind: 'reminder', replyTo: 'owner', text: what.length ? prompt('dot.trunk.reminder', { what: what.length > 1 ? `\n${what.map((w) => `- ${w}`).join('\n')}` : what[0] }) : prompt('dot.trunk.reminder.raw', { raw }) };
}

/** How she sets a reminder, with this machine's time zone. */
export const clockBlocks = (who = 'her') => (who === 'her' ? [{ name: 'clock', owner: 'us', limit: 300, text: prompt('dot.trunk.clock.usage', { tz: Intl.DateTimeFormat().resolvedOptions().timeZone }) }] : []);

/** The clock part. `tickMs`: how often a chance is looked for (tests pass a large one). */
export function clockPart(core, { tickMs = 60_000 } = {}) {
  const { ctx, store, now, audit } = core;
  const s = chanceSettings(core.cfg.chance);
  const st = () => store.get('chance') ?? {};
  const note = (patch) => store.set('chance', { ...st(), ...patch });
  if (st().jit == null) note({ at: now(), jit: Math.random() }); // a first start waits a gap, like a restart
  async function chance(forced = false) {
    const t = now(), c = st(), q = ctx.get('dshQq');
    const busy = [...core.hands()].filter(([id]) => ctx.get('agents')?.get?.(id)?.status === 'running').map(([, p]) => PLACE_NAME[p] ?? p);
    if (!q?.owner) return 'QQ 里没设他的号码（/qq owner），不知道他是谁';
    if (s.off) return 'dot.chance.off 是 true：关着';
    if (!forced && (t < nextChance(s, c, t) || busy.length || core.her()?.status === 'running' || !q.connected)) return '';
    const n = (c.day === dayOf(t) ? c.n ?? 0 : 0) + 1;
    note({ at: t, day: dayOf(t), n, jit: Math.random() });
    await core.deliver({ at: t, kind: 'system', text: chanceText({ now: t, him: c.him, her: c.her, hands: busy }), replyTo: 'owner' });
    audit('trunk-chance', { forced, n, him: c.him ?? null, her: c.her ?? null, hands: busy });
    return `送了（今天第 ${n} 次）`;
  }
  const tick = setInterval(() => chance().catch((err) => core.logger.warn(`trunk: chance: ${err.message}`)), tickMs);
  tick.unref?.();
  ctx.effect(() => () => clearInterval(tick), 'dsh-dot/trunk: chances');
  return {
    name: 'clock', chance,
    blocks: clockBlocks,
    tools: () => ({ host: SCHEDULE_TOOLS }),
    inbound: { schedule: scheduleEvent },
    // A reminder goes to this conversation only: another target opens a session in her folder that is not her.
    check({ who, tool, input }) {
      if (who !== 'her' || !SCHEDULE_TOOLS.includes(tool) || input.target === undefined || input.target === 'this_session') return null;
      return { refuse: prompt('dot.trunk.refused.schedule', { target: input.target }) };
    },
    // He spoke (anywhere), or she spoke to him in his private chat: the quiet starts again.
    observe(e) {
      const owner = ctx.get('dshQq')?.owner;
      if (e.kind === 'message' && e.from === 'owner') note({ him: now() });
      if (e.kind === 'said' && owner && e.place === `user:${owner}`) note({ her: now() });
    },
    command: async (arg) => (arg === 'trunk chance' ? `主动机会：${await chance(true)}` : undefined),
    status: () => {
      const c = st(), next = nextChance(s, c, now()), today = c.day === dayOf(now()) ? c.n ?? 0 : 0;
      return `主动机会：${s.off ? '关着（dot.chance.off）' : `下一次最早 ${Number.isFinite(next) ? stampOf(next) : '没有'}（还要手上没事、她不在一轮里、QQ 连着）`} · 今天 ${today}/${s.perDay} 次 · /dot trunk chance 立刻送一次`;
    },
  };
}
