// dsh-dot/trunk/chance: after a quiet while, now and then, one message into her conversation that says this is a time
// she could find him — the facts only: the time, how long since he and she last spoke, whether a hand is busy. Whether
// she does, and what she says, is hers. Settings: dot.chance; what is kept: dsh-dot-trunk.json "chance".
import { prompt } from '../prompts.js';
import { stampOf } from './text.js';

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

const ago = (ms, now) => {
  if (!ms) return '还没有记录';
  const m = Math.max(0, Math.round((now - ms) / MIN));
  return `${stampOf(ms)}，${m >= 1440 ? `${Math.floor(m / 1440)} 天多以前` : m >= 60 ? `${Math.floor(m / 60)} 小时${m % 60 ? ` ${m % 60} 分钟` : ''}前` : `${m} 分钟前`}`;
};
/** What she reads (dot.trunk.chance). `hands`: the places a hand is busy at. */
export const chanceText = ({ now, him, her, hands = [] }) => prompt('dot.trunk.chance', {
  time: stampOf(now), him: ago(him, now), her: ago(her, now), hands: hands.length ? `手正在办事（${hands.join('、')}）。` : '手上没有在办的事。',
}).trim();
