import { isDeepStrictEqual } from 'node:util';
import { isComputerTool, isPhoneTool, QQ_TOOL_PREFIX } from '../tool-prefixes.js';
import { literalBubbles, placeKey } from './channel.js';
import { WEB_TOOLS } from '../web/web.js';
import { textOf } from './probe.js';

// A transport refusal can change which part still needs delivery. It cannot
// supply new arguments, an alternate recipient or a new device operation.
const retryDelivery = {
  name: 'retry_delivery', description: '重发本次明确未发出的原文。',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
};

export const deviceResult = ({ name }) =>
  name === 'read' || name === 'bash' || isPhoneTool(name) || isComputerTool(name);


export function recoveryTools(all, recovery) {
  if (!recovery) return all;
  const tools = all.filter(t => t.name === 'quiet' || t.name === recovery.pending?.name);
  if (recovery.args) tools.push(retryDelivery);
  return tools;
}

export function recover(calls, schemas, { pending, args }) {
  const [choice] = calls;
  if (calls.length !== 1 || !schemas.some(t => t.name === choice.name)) return;
  const proposed = JSON.parse(choice.arguments);
  if (choice.name === pending?.name) {
    if (!isDeepStrictEqual(proposed, JSON.parse(pending.arguments))) return;
  } else if (Object.keys(proposed).length) return;
  return choice.name === 'retry_delivery'
    ? [{ ...choice, name: 'send', arguments: JSON.stringify(args) }] : calls;
}

// A single confirmed wire message may carry several literal bubbles. Verify
// the whole record first, then recover its exact lines for prefix comparison.
function confirmedWords(call, actual) {
  const args = JSON.parse(call.arguments);
  if (!Array.isArray(actual) || !isDeepStrictEqual(args.bubbles, actual)) return;
  if (actual.length !== 1 || typeof actual[0] !== 'string' || !actual[0].includes('\n')) {
    return literalBubbles(args);
  }
  return literalBubbles({ ...args, bubbles: actual[0].split('\n') });
}

// Only a completed outside observation can leave its communication open.
// Derive this from the same visible exchange, never from a remembered plan,
// another speaker, private text or the success of internal bookkeeping.
export function afterObservation(base, since, messages, version, owner) {
  if (base.vault.size || !since.at(-1)?.returns || since.some(r => r.sensitive?.length)) return;
  // A send can only reflect observations available when it was chosen.
  // An acknowledgement can arrive on either side of a new result.
  const spoke = since.findLastIndex(r => r.actions?.some(c => c.name === 'send'));
  const at = since.findLastIndex(r => r.returns?.some(m => !r.units?.includes(m.toolCallId)));
  if (at < 0 || at <= spoke) return;
  const prefix = base.acknowledged?.prefix;
  if (base.acknowledged && prefix?.revision !== version) return;
  const observed = new Set(since[at].returns.map(m => m.toolCallId));
  const calls = since.flatMap(r => r.actions ?? []);
  const batch = calls.filter(c => observed.has(c.id));
  const outside = c => deviceResult(c) || WEB_TOOLS.includes(c.name) ||
    (c.name === 'job_output' && JSON.parse(c.arguments).callId === undefined);
  if (batch.length !== observed.size || !batch.some(outside) ||
      batch.some(c => c.name !== 'send' && !outside(c))) return;
  const visible = new Set(messages.filter(m => m.role === 'tool').map(m => m.toolCallId));
  if (batch.some(c => outside(c) && !visible.has(c.id))) return;
  const settled = new Set(since.flatMap(r => r.returns?.map(m => m.toolCallId) ?? []));
  if (calls.some(c => !settled.has(c.id) || c.name === 'quiet' || c.name.startsWith(QQ_TOOL_PREFIX))) return;
  const sent = calls.filter(c => c.name === 'send');
  const parts = new Set();
  const receipt = { to: base.owner, parts };
  if (!sent.length) return receipt;

  // The last result can follow a progress message. Only proven deliveries
  // count, and only an exact literal prefix is safe to subtract.
  const confirmed = new Set(since.flatMap(r => r.units ?? []));
  if (sent.some(c => !confirmed.has(c.id) ||
      placeKey(JSON.parse(c.arguments).to ?? base.to, owner) !== base.owner)) return;
  const actual = [];
  for (const { arrival } of since) {
    if (arrival?.source?.form !== 'sent') continue;
    if (arrival.source.to !== base.owner || !confirmed.has(arrival.source.callId)) return;
    const text = textOf(arrival.content);
    actual.push(text);
    parts.add(text);
  }
  if (!parts.size) return;
  const words = sent.length === 1 && confirmedWords(sent[0], actual);
  if (words) {
    for (const word of words) parts.add(word);
    receipt.prefix = { id: sent[0].id, revision: version, words };
  }
  return receipt;
}

// Narrow only an actual, immediately repeated delivery. The ordinary
// executor must see the exact arguments it will validate, write and record.
export function remaining(calls, base, records, expression, version, owner) {
  const receipt = expression || base.acknowledged;
  const prefix = receipt?.prefix;
  if (!prefix || prefix.revision !== version ||
      calls.length !== 1 || calls[0].name !== 'send' ||
      !base.material || base.vault.size || base.reader?.size || receipt.to !== base.owner ||
      (!expression && (records.at(-1)?.units?.length !== 1 || records.at(-1).units[0] !== prefix.id))) return;
  const args = JSON.parse(calls[0].arguments);
  if (placeKey(args.to ?? base.to, owner) !== receipt.to || !Array.isArray(args.bubbles)) return;
  // One acknowledged write can be quoted whole or as a contiguous run of
  // its original lines. Only remove the leading, identical run. Never
  // search inside a sentence or discard a new line to resolve a collision.
  const prior = prefix.words;
  const wire = prior.join('\n');
  const grouped = prior.length > 1 && receipt.parts.has(wire);
  const text = literalBubbles(grouped && args.bubbles[0] === wire
    ? { ...args, bubbles: [...prior, ...args.bubbles.slice(1)] } : args);
  if (!text) return;
  const start = grouped ? prior.indexOf(text[0]) : 0;
  let count = 0;
  while (count < text.length && text[count] === prior[start + count]) count++;
  if (!count || count === text.length || (!grouped && count !== prior.length)) return;
  const bubbles = text.slice(count);
  if (bubbles.some(word => receipt.parts.has(word))) return;
  return { ...calls[0], arguments: JSON.stringify({ ...args, bubbles }) };
}

// Only a completely confirmed literal prefix is removable. Partial or
// unknown acknowledgements still protect every potentially delivered part.
export function acknowledge(base, call, value, fresh, confirmed, revision, during) {
  const prior = base.acknowledged;
  // The single write may have reached QQ even when its receipt is lost.
  // Protect its constituent lines without granting a removable prefix.
  if (during && value?.to === base.owner && value.unknown?.length) {
    const parts = prior?.parts ?? new Set();
    for (const word of confirmedWords(call, value.unknown) ?? []) parts.add(word);
    for (const text of value.unknown) parts.add(text);
    base.acknowledged = { to: base.owner, parts };
    return;
  }
  if (!value || !(fresh && value.to === base.owner || prior && value.to === prior.to)) return;
  const parts = prior?.parts ?? new Set();
  for (const part of [...(value.said ?? []), ...(value.unknown ?? [])]) parts.add(part);
  if ((value.rejected || value.failed) && value.unsent?.length) parts.add(value.unsent[0]);
  if (!fresh || value.to !== base.owner) return;
  for (const image of value.pictures ?? []) parts.add('[图 ' + image + ']');
  const words = confirmedWords(call, value.said);
  const prefix = !prior && confirmed && value.status === 'sent' && !value.rejected &&
    !value.failed && !value.paused && !value.cancelled && !value.pictures?.length &&
    !value.unknown?.length && !value.lost?.length && !value.unsent?.length &&
    words && value.sent === value.said.length
    ? { id: call.id, revision, words } : undefined;
  if (prefix) for (const word of words) parts.add(word);
  base.acknowledged = { to: value.to, parts, prefix };
}

// Unknown delivery never authorises a retry. A refusal can also have
// blocked an independent operation later in the very same response.
export function refused(value, evidence, recovery, withheld, sensitive, revision) {
  const first = evidence?.bubbles.indexOf('failed') ?? -1;
  const args = first >= 0 && (!recovery || first > 0) ? { to: evidence.to, bubbles: value.unsent } : undefined;
  const next = recovery?.pending ?? withheld;
  const pending = next && next.name !== 'send' && next.name !== 'quiet' &&
    !next.name.startsWith(QQ_TOOL_PREFIX) && !sensitive(next.name) ? next : undefined;
  if (args || pending) return { revision, args, pending };
}

// A history lookup is bound to this view. A reply written after an
// operation in the same generation has not seen its result either.
// Keep the opening words and stop at that reply, before any later
// effects. Listing the live jobs only repeats the current snapshot.
export function admissiblePrefix(proposed, observing = false) {
  const lookup = proposed.findIndex(c => c.name === 'history');
  const prefix = lookup < 0 ? proposed : proposed.slice(0, lookup || 1);
  const action = c => c.name !== 'quiet' && c.name !== 'send';
  const first = prefix.findIndex(c => action(c) && c.name !== 'job_list');
  const end = prefix.findLastIndex(action);
  const stop = prefix.findIndex((c, i) => c.name === 'send' && first >= 0 && i > first && i < end);
  // A live observation cannot establish that its own control has succeeded.
  // Commit that control only. Its receipt determines what may be said next.
  const calls = observing && first >= 0 ? [prefix[first]]
    : stop >= 0 ? prefix.slice(0, stop)
    : end < 0 ? prefix : prefix.filter((c, i) => i <= end || c.name !== 'send');
  const last = calls.findLastIndex(action);
  return { calls, last, lookup };
}
