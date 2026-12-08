// dsh-dot/trunk/hands: her hands are the host's own subagents (preset-dot-chat: `hand`, `interrupt_agent`, with the one
// hands preset). A hand is a subagent of her conversation, nothing more: no place, no device, no count of how many at
// once. Here only: how she hands a thing over, the note a hand starts with, and the host's notice that a hand ended —
// which says where the thing was handed over, and goes back there. And her handbook: one file of hers (手册.md, what
// every hand should know — ways that worked, traps), which every hand starts with, up to HANDBOOK_LIMIT characters:
// what she learned about doing things reaches the next hand without her remembering to pass it on.
// What holds a hand's call back is the valve (gate.js), the same as hers.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { prompt, table } from '../prompts.js';
import { backTo, setAt } from './text.js';

/** The host's subagent tools in her preset: handing a thing over, stopping one. */
export const HAND_TOOL = 'hand', STOP_TOOL = 'interrupt_agent';
/** The tools her preset's subagent-control package brings that are not hers: hidden from her. */
export const NOT_HERS = ['send_message', 'wait_agent', 'list_agents', 'list_subagent_models'];

/** Her: how to hand a thing over. */
export const handsUsage = () => ({ name: 'hands', owner: 'us', limit: 300, text: prompt('dot.trunk.hands.usage') });
/** A hand: what it starts with — whose device this is and the three things not to do. */
export const handNote = () => ({ name: 'hand', owner: 'us', limit: 300, text: prompt('dot.trunk.hand.note') });

export const HANDBOOK_FILE = '手册.md', HANDBOOK_LIMIT = 1200;
/** Her handbook as it is now: { text, used } — `text` what a hand gets (the first HANDBOOK_LIMIT characters), `used` the file's length. */
export function handbook(herDir) {
  let all = '';
  try { all = readFileSync(join(herDir, HANDBOOK_FILE), 'utf8').replace(/\r\n?/g, '\n').trim(); } catch { /* none yet */ }
  const used = [...all].length;
  return { text: used > HANDBOOK_LIMIT ? [...all].slice(0, HANDBOOK_LIMIT).join('') : all, used };
}
/** A hand: her handbook, when there is one. */
export const handBook = (herDir) => { const b = handbook(herDir); return b.text ? [{ name: 'handbook', owner: 'her', limit: null, text: prompt('dot.trunk.hand.book', { book: b.text }) }] : []; };

/**
 * The host's notice that a hand of hers ended (dsh-subagent createSettlementMessage) as one thing she reads; the closing
 * words found by the host's sentences — when none of them is there, the notice as it is, said so. `from`: where she
 * handed the thing over and whether it was her own doing ({ to, own }, index.js keeps it by the hand's session id): the
 * result says so, and a send without `to` after it goes back there — to him when it is not known.
 */
export function settledEvent(m, from, owner) {
  const blocks = (Array.isArray(m?.content) ? m.content : []).map((b) => (b?.type === 'text' ? String(b.text ?? '') : ''));
  const stop = String(m?.source?.stopReason ?? 'completed'), ended = table('dot.trunk.result.how', { stop });
  const vars = { how: Object.hasOwn(ended, stop) ? ended[stop] : ended.other, where: setAt(from, owner) }, replyTo = backTo(from);
  const at = blocks.indexOf('Its closing message:'), none = blocks.indexOf('It left no closing message.');
  const nothing = prompt('dot.trunk.result.none').trim();
  let said;
  if (at >= 0) said = blocks.slice(at + 1).join('').trim() || nothing;
  else if (blocks.includes('It sent you a message just before finishing, so its closing message is omitted.')) said = prompt('dot.trunk.result.omitted').trim();
  else if (none >= 0) { const rest = blocks.slice(none + 1).join(' ').trim(); said = rest ? `${nothing} ${rest}` : nothing; }
  else return { kind: 'result', replyTo, own: Boolean(from?.own), text: prompt('dot.trunk.result.raw', { ...vars, raw: blocks.filter(Boolean).join('\n').trim() }) };
  return { kind: 'result', replyTo, own: Boolean(from?.own), text: prompt('dot.trunk.result', { ...vars, said }) };
}
