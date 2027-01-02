import { isDeepStrictEqual } from 'node:util';
import { rejectReason } from '../memory-main/store.js';
import { isComputerTool, isPhoneTool, isScreenRead, screenOf, QQ_TOOL_PREFIX } from '../tool-prefixes.js';
import { literalBubbles, placeKey } from './channel.js';
import { sameOwner } from './direct-history.js';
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

const outside = c => deviceResult(c) || WEB_TOOLS.includes(c.name) || c.name === 'job_output';

// Follow the actual invocation through an interruption in the same private
// exchange. A receipt proves what happened, without reviving an old grant.
function crossing(base, records, returns) {
  if (!returns?.length || returns.some(r => r.isError !== false) ||
      !base.inputs?.has(base.material.id) || base.opened.size || base.interrupted ||
      base.shared || !base.privateAccess) return;
  const start = records.findIndex(row => row.actions?.some(c => c.id === returns[0].toolCallId));
  if (start < 0 || !records[start].actions.every(outside)) return;
  const origin = records.slice(0, start).findLast(row => row.arrival?.role === 'user')?.arrival;
  const span = records.slice(start);
  const inputs = [origin, ...span.filter(row => row.arrival?.role === 'user').map(row => row.arrival)];
  if (inputs.length < 2 || inputs.at(-1).id !== base.material.id ||
      !inputs.every(input => input && base.inputs.has(input.id) && sameOwner(input.source, base.self, base.owner) &&
        input.content.every(b => b.type === 'text' && rejectReason(b.text) !== 'secret')) ||
      span.some(row => row.sensitive?.length)) return;
  return { span, inputs, batch: records[start].actions };
}

// Only a subsequent decision that actually saw the pending calls can open a
// new send-or-quiet choice. A late result alone cannot do so.
function crossedBatch(base, records, messages, choice, calls, returns) {
  if (!choice?.pending?.size || !calls.some(c => c.id === choice.call) || !calls.every(outside) ||
      returns.some(r => !choice.pending.has(r.toolCallId))) return;
  const live = crossing(base, records, returns);
  if (!live || live.span.some(row => row.actions?.some(c => !outside(c)) ||
      (row.arrival && row.arrival.role !== 'user'))) return;
  const visible = new Set(messages.filter(m => m.role === 'user').map(m => m.id));
  if (live.inputs.every(input => choice.inputs.has(input.id) && visible.has(input.id))) return live.batch;
}

// Only a completed outside observation can leave its communication open.
// Derive this from the same visible exchange, never from a remembered plan,
// another speaker, private text or the success of internal bookkeeping.
export function afterObservation(base, since, messages, version, owner, records, choice) {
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
  let batch = calls.filter(c => observed.has(c.id));
  if (!batch.length) batch = crossedBatch(base, records, messages, choice, calls, since[at].returns);
  if (!batch || batch.length !== observed.size || !batch.every(c => observed.has(c.id)) || !batch.some(outside) ||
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
    // The confirmed message landed between the start and the receipt
    // of this same device batch, even if it consisted of a single bubble.
    const during = since.slice(0, spoke).some(r => r.actions?.some(c => observed.has(c.id)));
    receipt.prefix = { id: sent[0].id, revision: version, words, during };
  }
  return receipt;
}

// A confirmed reply can precede the completion of an older operation.
// Its receipt only narrows a new send selected in this same private input.
function crossedPrefix(base, records, version) {
  const returns = records.at(-1)?.returns;
  const live = crossing(base, records, returns);
  if (!live || (base.reader && [...base.reader.keys()].some(key => !returns.some(r => r.toolCallId === key)))) return;
  const latest = live.span.findLastIndex(row => row.arrival?.role === 'user');
  const since = live.span.slice(latest + 1, -1);
  const [sent, ...rest] = since.flatMap(row => row.actions ?? []);
  if (!sent || sent.name !== 'send' || rest.length || since.at(-1)?.units?.length !== 1 ||
      since.at(-1).units[0] !== sent.id) return;
  const actual = since.filter(row => row.arrival).map(row => row.arrival);
  if (!actual.every(({ source }) => source?.form === 'sent' && source.self === base.self &&
      source.to === base.owner && source.callId === sent.id && !source.picture)) return;
  const words = confirmedWords(sent, actual.map(m => textOf(m.content)));
  if (words) return { to: base.owner, parts: new Set([...words, ...actual.map(m => textOf(m.content))]),
    prefix: { id: sent.id, revision: version, words } };
}

// Narrow only an actual, immediately repeated delivery. The ordinary
// executor must see the exact arguments it will validate, write and record.
export function remaining(calls, base, records, expression, version, owner) {
  if (calls.length !== 1 || calls[0].name !== 'send' || !base.material || base.vault.size) return;
  const crossed = !expression && !base.acknowledged && crossedPrefix(base, records, version);
  if (!crossed && base.reader?.size) return;
  const receipt = expression || base.acknowledged || crossed;
  const prefix = receipt?.prefix;
  if (!prefix || prefix.revision !== version || receipt.to !== base.owner ||
      (!expression && !crossed && (records.at(-1)?.units?.length !== 1 || records.at(-1).units[0] !== prefix.id))) return;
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

// The model saw one frame per screen. A new frame can rebind both the
// numbered targets and the focused field. A write against that frame needs
// its own decision. Only observations of the other screen can pass it.
function sameView(calls) {
  const seen = new Set();
  for (const [i, next] of calls.entries()) {
    const screen = screenOf(next.name);
    if (!screen) continue;
    if (seen.has(screen) && !isScreenRead(next)) {
      const ready = calls.slice(0, i);
      for (const call of calls.slice(i + 1)) {
        if (!isScreenRead(call) || screenOf(call.name) === screen) break;
        ready.push(call);
      }
      return ready;
    }
    seen.add(screen);
  }
  return calls;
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
  const calls = sameView(observing && first >= 0 ? [prefix[first]]
    : stop >= 0 ? prefix.slice(0, stop)
    : end < 0 ? prefix : prefix.filter((c, i) => i <= end || c.name !== 'send'));
  const last = calls.findLastIndex(action);
  return { calls, last, lookup };
}
