// dsh-dot/trunk/hands: her hands are the host's own subagents (preset-dot-chat: `hand`, `interrupt_agent`, with the one
// hands preset). A hand is a subagent of her conversation, nothing more: no place, no device, no count of how many at
// once. Here only: how she hands a thing over, the note a hand starts with, and the host's notice that a hand ended —
// which says where the thing was handed over, and goes back there — and what all her hands may use in a day.
// What holds a hand's call back is the valve (gate.js), the same as hers.
import { prompt, table } from '../prompts.js';
import { setAt } from './text.js';
import { dayOf } from './clock.js';

/** The host's subagent tools in her preset: handing a thing over, stopping one. */
export const HAND_TOOL = 'hand', STOP_TOOL = 'interrupt_agent';
/** The preset her hands are made with (cordis.patch.yml). */
export const HAND_PRESET = 'dot-hands';
/** The tools her preset's subagent-control package brings that are not hers: hidden from her. */
export const NOT_HERS = ['send_message', 'wait_agent', 'list_agents', 'list_subagent_models'];

/** Her: how to hand a thing over. */
export const handsUsage = () => ({ name: 'hands', owner: 'us', limit: 300, text: prompt('dot.trunk.hands.usage') });
/** A hand: what it starts with — whose device this is and the three things not to do. */
export const handNote = () => ({ name: 'hand', owner: 'us', limit: 300, text: prompt('dot.trunk.hand.note') });

/**
 * The host's notice that a hand of hers ended (dsh-subagent createSettlementMessage) as one thing she reads; the closing
 * words found by the host's sentences — when none of them is there, the notice as it is, said so. `to`: where a send
 * went when she handed the thing over (index.js keeps it by the hand's session id): the result says so, and a send
 * without `to` after it goes back there. Not known (''): said so, and a send after it must name its `to`.
 */
export function settledEvent(m, to = '', owner = '') {
  const blocks = (Array.isArray(m?.content) ? m.content : []).map((b) => (b?.type === 'text' ? String(b.text ?? '') : ''));
  const stop = String(m?.source?.stopReason ?? 'completed'), ended = table('dot.trunk.result.how', { stop });
  const vars = { how: Object.hasOwn(ended, stop) ? ended[stop] : ended.other, where: setAt(to, owner) }, replyTo = String(to ?? '');
  const at = blocks.indexOf('Its closing message:'), none = blocks.indexOf('It left no closing message.');
  const nothing = prompt('dot.trunk.result.none').trim();
  let said;
  if (at >= 0) said = blocks.slice(at + 1).join('').trim() || nothing;
  else if (blocks.includes('It sent you a message just before finishing, so its closing message is omitted.')) said = prompt('dot.trunk.result.omitted').trim();
  else if (none >= 0) { const rest = blocks.slice(none + 1).join(' ').trim(); said = rest ? `${nothing} ${rest}` : nothing; }
  else return { kind: 'result', replyTo, text: prompt('dot.trunk.result.raw', { ...vars, raw: blocks.filter(Boolean).join('\n').trim() }) };
  return { kind: 'result', replyTo, text: prompt('dot.trunk.result', { ...vars, said }) };
}

/** The tokens of one model call, from the host's usage: its total, or what went in and what came out. */
export const tokensOf = (u) => Math.max(0, Number(u?.totalTokens ?? (Number(u?.inputTokens ?? 0) + Number(u?.outputTokens ?? 0))) || 0);
/**
 * What all her hands use in a local day, in tokens as the host counts them (most of a hand's are cached input, so
 * this is use, not money), against dot.handDayTokens (0: not held). Past it no new hand is handed over — whoever asked —
 * and no chance comes, until the next day; a hand already at work goes on. Kept in dsh-dot-trunk.json "hands",
 * written when a hand ends and at the end of her turns.
 */
export function createSpend({ limit, store, now, audit }) {
  const max = Number(limit) > 0 ? Number(limit) : 0, f = (n) => n.toLocaleString('en-US');
  const kept = () => { const s = store.get('hands'), day = dayOf(now()); return s?.day === day ? s : { day, tokens: 0 }; };
  let fresh = 0, told = '';
  const today = () => kept().tokens + fresh, over = () => max > 0 && today() >= max;
  return {
    spent(usage) { fresh += tokensOf(usage); if (over() && told !== kept().day) { told = kept().day; audit('trunk-hands-over', { tokens: today(), limit: max }); } },
    keep() { if (fresh) { const s = kept(); store.set('hands', { day: s.day, tokens: s.tokens + fresh }); fresh = 0; } },
    over,
    refusal: () => (over() ? prompt('dot.trunk.hands.over', { used: f(today()), limit: f(max) }) : ''),
    status: () => `手的用量：今天 ${f(today())} token${max ? ` / ${f(max)}（dot.handDayTokens；到了就不再交新的事给手、不再送主动机会，第二天重新算）` : '（dot.handDayTokens 是 0：不设上限）'}`,
  };
}
