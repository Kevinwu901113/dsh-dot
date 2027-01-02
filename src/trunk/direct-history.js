// The single writer is the direct trunk. Its file lives beside dsh-dot-trunk.json, outside her
// editable folder and long-term memory. Reading history never enters a turn or replays a call.
import { createAssistantMessage, createToolResultMessage } from '@deepseek-ai/dsh-llm';
import { head, tail as lastChars } from '../cut.js';
import { rejectReason } from '../memory-main/store.js';
import { defaults as gateDefaults, risk } from '../computer/gate.js';
import { isComputerTool, isPhoneTool } from '../tool-prefixes.js';
import { beforeRecall, bubbleLines, MESSAGE_SOURCE, sentText } from './text.js';
import { isDeepStrictEqual } from 'node:util';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readJson, writeJson } from '../fsstore.js';

const WINDOW = 128 * 1024;
const MAX_INPUT = 256 * 1024;
const RETAIN = 1024 * 1024;
const bytes = value => Buffer.byteLength(JSON.stringify(value));
const isUser = row => row.arrival?.role === 'user';
const isBubble = row => row.arrival?.role === 'assistant' && row.arrival.source?.form === 'sent';
const callIds = list => list.map(c => c.id);
const resultIds = list => list.map(r => r.toolCallId);
const historySource = { provider: 'dsh-dot', model: 'direct-history' };
const historyMessage = content => createAssistantMessage({ source: historySource, content });
const sameIds = (a, b) => a.length === b.length && a.every((id, i) => id === b[i]);
const binding = (self, owner) => {
  const key = String(owner ?? '').replace(/^user:/, '');
  return self && /^\d+$/.test(String(self)) && /^\d+$/.test(key) ? JSON.stringify([String(self), key]) : '';
};

/** Read the current surface of the selected old conversation, without resolving or starting an agent. */
export async function readLegacy(ctx, id) {
  if (!id) return undefined;
  const query = ctx.get?.('sessionQuery') ?? ctx.sessionQuery;
  if (!query?.readSurface) throw new Error('Cannot import Dot history without sessionQuery.readSurface');
  let surface;
  try { surface = await query.readSurface(id); }
  catch (err) {
    if (err.code === 'SESSION_QUERY_SESSION_NOT_FOUND') return undefined;
    throw err;
  }
  if (surface.session?.id !== id) throw new Error('Wrong Dot session returned by sessionQuery');
  const messages = [];
  for (const { type, data } of surface.events) {
    if (type === 'user/message') messages.push(data);
    if (type === 'assistant/message' || type === 'tool/result') messages.push(data.message);
  }
  return { id, messages };
}

function trunkInput(source) {
  return source?.kind === MESSAGE_SOURCE.kind && source.form === MESSAGE_SOURCE.form && !source.idle;
}

// Only the speaker's words may be compared or inherited, excluding recall.
function privateWords(message) {
  const { source, content } = message;
  if (!trunkInput(source) || !/^user:\d+$/.test(source.place) || source.replyTo !== source.place ||
      content?.length !== 1 || content[0]?.type !== 'text' ||
      typeof content[0].text !== 'string') return;
  const lines = content[0].text.split('\n').slice(1);
  const words = [];
  for (const l of lines) {
    if (!l.startsWith('[他]：')) break;
    words.push(l.slice(4));
  }
  return words.join('\n').trim();
}

function addressedTo(to, place) {
  return !to || to === 'owner' || to === place || to === place.slice(5);
}

// Both historical imports and live speech require the same recipient and
// literal send arguments. Each transport verifies its own receipt below.
function sentBubbles(call, place) {
  let args;
  try { args = JSON.parse(call.arguments); } catch { return; }
  if (!args || Object.keys(args).some(k => !['to', 'bubbles', 'end_turn'].includes(k))) return;
  const { to, bubbles } = args;
  if (addressedTo(to, place) && Array.isArray(bubbles) && bubbles.length && bubbles.length <= 3 &&
      bubbles.every(s => typeof s === 'string' && s.trim())) return bubbles;
}

function verifiedReply(call, result, place, line) {
  if (!result || result.isError !== false || result.source?.kind !== 'tool' ||
      result.source.callId !== call.id || result.toolCallId !== call.id ||
      result.content?.length !== 1 || result.content[0]?.type !== 'text' ||
      typeof result.content[0].text !== 'string') return false;
  const bubbles = sentBubbles(call, place);
  if (!bubbles || bubbles.some(s => s !== s.trim() || /[\r\n]/.test(s)) || bubbles.join(' / ') !== line) return false;
  const delivered = bubbles.map(s => '「' + s + '」').join('\n');
  const [header, ...lines] = result.content[0].text.split('\n');
  return header.includes(' ' + bubbles.length + ' ') &&
    header.includes('（' + place + '）') && lines.join('\n') === delivered;
}

// Only a complete conversation bounded by two adjacent private transcript
// entries and by the next user event on the selected surface is evidence.
// No message, tool call, model thought, summary or authorization is replayed.
export function checkedExchanges(memory, legacy) {
  if (!legacy?.id || memory?.name !== 'memory' || !memory.dir) return;
  let lines, after = -Infinity;
  try {
    const reset = join(memory.dir, 'no-backfill');
    if (existsSync(reset)) {
      const timestamp = readFileSync(reset, 'utf8').split(/\s/, 1)[0];
      after = Date.parse(timestamp);
      if (!Number.isFinite(after) || new Date(after).toISOString() !== timestamp) return;
    }
    lines = readFileSync(join(memory.dir, 'transcript.jsonl'), 'utf8').split('\n').filter(Boolean).map(s => JSON.parse(s));
  } catch { return; }
  const tickets = new Set();
  for (const line of lines) {
    if (!line.chat?.id) continue;
    if (tickets.has(line.chat.id)) return;
    tickets.add(line.chat.id);
  }
  const latest = lines.findLast(line => line.who === 'owner')?.chat;
  const key = binding(latest?.self, latest?.place);
  if (!key || !latest.id || !/^user:\d+$/.test(latest.place)) return;
  const rows = [];
  const { messages } = legacy;
  let before = messages.length, beforeAt = Infinity;
  for (let at = lines.length - 1; at >= 0; at--) {
    const from = lines[at], reply = lines[at + 1];
    if (from.who !== 'owner') continue;
    if (!from.chat?.id || !reply?.chat?.id || reply.who !== 'her') break;
    const { place, self } = from.chat;
    if (!Number.isFinite(from.at) || !Number.isFinite(reply.at) || from.at <= after ||
        reply.at < from.at || reply.at > beforeAt) break;
    const i = messages.findLastIndex(m => m.role === 'user' && m.id === from.chat.id);
    if (i < 0 || i >= before) break;
    const message = messages[i];
    if (binding(self, place) !== key || place !== latest.place ||
        message.source?.place !== place || (message.source.self && String(message.source.self) !== String(self)) ||
        !from.text || privateWords(message) !== from.text ||
        reply.chat.self !== self || reply.chat.place !== place ||
        (reply.to && reply.to !== 'owner' && reply.to !== place)) break;
    const next = messages.findIndex((m, j) => j > i && m.role === 'user');
    const exchange = messages.slice(i + 1, next === -1 ? undefined : next);
    const calls = exchange.flatMap(m => m.role === 'assistant' ? m.content.filter(b => b.type === 'tool-call') : []);
    const results = exchange.filter(m => m.role === 'tool');
    const sends = calls.filter(c => c.name === 'send');
    if (sends.length !== 1 || sends[0].id !== reply.chat.id ||
        !sameIds(callIds(calls), resultIds(results)) || new Set(callIds(calls)).size !== calls.length ||
        !verifiedReply(sends[0], results.find(m => m.toolCallId === reply.chat.id), place, reply.text)) break;
    const fact = historyMessage([{ type: 'text', text: JSON.stringify({
      history: 'private-chat', ownerAt: from.at, owner: from.text, sentAt: reply.at, sent: reply.text,
    }) }]);
    rows.unshift({ arrival: { ...fact, id: message.id }, legacyReceipt: reply.chat.id });
    before = i;
    beforeAt = from.at;
  }
  return rows.length ? { key, rows } : undefined;
}

// An older deployment already wrote a legacy pointer, possibly with live
// messages. Only that pointer authorizes a one-time repair of the same file.
export function needsLegacyRepair(file, id) {
  if (!id) return false;
  if (!existsSync(file)) return true;
  const state = JSON.parse(readFileSync(file, 'utf8'));
  return state.format === 1 && state.legacy === id && !state.legacyChecked;
}

// Index by real call IDs, not by a tool name, place, or the most recent turn. Only cut the
// window between groups. An input can arrive in the middle of an open operation.
function index(rows, recovered) {
  const open = new Map(), groups = new Map(), bubbles = new Map();
  for (const [i, row] of rows.entries()) {
    if (row.actions) {
      if (!row.actions.length) throw new Error('Empty tool group');
      const group = { start: i, last: i, row };
      for (const call of row.actions) {
        if (!call.id || !call.name || typeof call.arguments !== 'string' ||
            call.type !== 'tool-call' || groups.has(call.id)) throw new Error('Invalid or repeated call ID');
        groups.set(call.id, group);
        open.set(call.id, group);
      }
    } else if (row.returns) {
      const ids = resultIds(row.returns);
      const group = open.get(ids[0]);
      if (!group || !sameIds(callIds(group.row.actions), ids) ||
          !row.returns.every(r => r.role === 'tool' && r.source?.kind === 'tool' &&
            r.source.callId === r.toolCallId && Array.isArray(r.content))) {
        throw new Error('Unpaired or out-of-order Dot tool result');
      }
      group.end = group.last = i;
      for (const id of ids) open.delete(id);
      if (!row.units.every(id => group.row.actions.some(a => a.id === id && a.name === 'send') &&
        !row.returns.find(r => r.toolCallId === id).isError)) {
        throw new Error('Invalid send confirmation');
      }
    } else if (isBubble(row)) {
      const id = row.arrival.source.callId;
      if (!open.get(id)?.row.actions.some(a => a.id === id && a.name === 'send')) {
        throw new Error('Unpaired Dot send confirmation');
      }
      if (!bubbles.has(id)) bubbles.set(id, []);
      bubbles.get(id).push({ at: i + 1, message: row.arrival });
      open.get(id).last = i;
    } else if (!row.arrival?.id || !Array.isArray(row.arrival.content) ||
               !['user', 'assistant'].includes(row.arrival.role)) {
      throw new Error('Invalid Dot history record');
    }
  }
  // A crash can leave a call permanently unresolved. Keep its evidence, but let later complete
  // exchanges age out independently. A live call, unlike a recovered one, can still return.
  const cuts = [0];
  let current = rows.length, last = -1;
  for (const [i, row] of rows.entries()) {
    if (isUser(row)) current = cuts.at(-1);
    if (row.actions) {
      const id = row.actions[0].id, group = groups.get(id);
      last = Math.max(last, group.end === undefined && !recovered?.has(id) ? rows.length : group.last);
    }
    if (last <= i) cuts.push(i + 1);
  }
  return { groups, bubbles, cuts, current, open };
}

// Keep a contiguous suffix of complete groups. The disk may temporarily exceed RETAIN when the
// current exchange itself is larger: it can be cut at the next input, never inside a live call.
function tail(rows, limit, recovered, retain = false, indexed = index(rows, recovered)) {
  const { cuts, current } = indexed;
  let start = rows.length, size = 1;
  for (let i = cuts.length - 1; i >= 0; i--) {
    const cut = cuts[i];
    const extra = rows.slice(cut, start).reduce((n, row) => n + bytes(row) + 1, 0);
    if (size + extra > limit && (!retain || cut < current)) break;
    size += extra;
    start = cut;
  }
  return rows.slice(start);
}

// Preserve the channel's per-bubble outcome separately from its prose. Only
// an exact ordered match can refer back to the original arguments. Images,
// transformed text and per-item losses retain the ordinary native receipt.
export function deliveryEvidence(call, result) {
  const v = result.value;
  if (call.name !== 'send' || result.isError || !v?.to || v.pictures?.length || v.lost?.length ||
      !(v.failed || v.unknown?.length || v.unsent?.length)) return;
  const { bubbles, images, sticker } = JSON.parse(call.arguments);
  if (!bubbles?.length || images?.length || sticker) return;
  const { said = [], unknown = [], unsent = [] } = v;
  if (!sameIds(bubbles, [...said, ...unknown, ...unsent])) return;
  const states = [...said.map(() => 'confirmed'), ...unknown.map(() => 'unknown'),
    ...unsent.map((_, i) => (v.failed || v.rejected) && i === 0 ? 'failed' : 'unsent')];
  return { to: v.to, bubbles: states };
}

// The extra facts are local to their result row and never take space away
// from an observation. Prefer them only over a *truncated* send result.
function compactReceipt(evidence, call, seen) {
  if (call?.name !== 'send' || !evidence || !Array.isArray(evidence.bubbles) ||
      !/^(user|group):\d+$/.test(evidence.to)) return;
  const { bubbles } = JSON.parse(call.arguments);
  const states = evidence.bubbles;
  if (bubbles?.length !== states.length || !states.every(s => ['confirmed', 'unknown', 'unsent', 'failed'].includes(s))) return;
  if (states.filter(s => s === 'confirmed').length !== seen.length ||
      !seen.every(({ message }, i) => states[i] === 'confirmed' && message.source.to === evidence.to &&
        message.content.length === 1 && message.content[0].text === bubbles[i])) return;
  return { type: 'text', text: JSON.stringify({ to: evidence.to, bubbles: states }) };
}

// Each text block keeps every literal span, repeated code point and repetition
// count. The stored block is immutable, so unfinished and repeated reads can
// share the encoding without a cross-account cache or another record on disk.
const observationCache = new WeakMap();

function compactBlock(block) {
  if (block.type !== 'text') return block;
  if (observationCache.has(block)) return observationCache.get(block);
  const { text } = block;
  const parts = [];
  let start = 0;
  for (let i = 0; i < text.length;) {
    const begin = i, point = text.codePointAt(i);
    const width = point > 0xffff ? 2 : 1;
    do { i += width; } while (text.codePointAt(i) === point);
    const repeat = (i - begin) / width;
    if (repeat === 1) continue;
    const unit = text.slice(begin, begin + width);
    const part = { text: unit, repeat };
    if (repeat * (bytes(unit) - 2) <= bytes(part) + 4) continue;
    if (start < begin) parts.push(text.slice(start, begin));
    parts.push(part);
    start = i;
  }
  let out = block;
  if (parts.length) {
    if (start < text.length) parts.push(text.slice(start));
    const encoded = JSON.stringify({ encoding: 'run-length', parts });
    if (bytes(encoded) < bytes(text)) out = { ...block, text: encoded };
  }
  observationCache.set(block, out);
  return out;
}

// The current channel records each delivered bubble and adds the call to
// units only after complete delivery. Legacy prose is not a receipt here.
function confirmedBubbles(rows, groups, bubbles, id, self, place) {
  const { start, end, row } = groups.get(id);
  if (end === undefined || row.original || row.actions.length !== 1 ||
      row.actions[0].name !== 'send' || !rows[end].units.includes(id)) return;
  const result = rows[end].returns[0];
  if (result.isError !== false || result.content.length !== 1 || result.content[0]?.type !== 'text') return;
  const seen = bubbles.get(id);
  if (!seen || seen.length !== end - start - 1 || !seen.every(({ message }) => {
    const { source, content } = message;
    return source.kind === 'dsh-dot' && source.self === self &&
      source.place === place && source.to === place && !source.picture &&
      content.length === 1 && content[0].type === 'text' && typeof content[0].text === 'string';
  })) return;
  const actual = seen.map(({ message }) => message.content[0].text);
  const sent = sentBubbles(row.actions[0], place);
  if (!sent) return;
  const expected = sent.map(s => bubbleLines(s).join('\n')).filter(Boolean);
  if (!actual.length || expected.length !== sent.length || !sameIds(expected, actual) || rejectReason(actual.join(' / ')) === 'secret') return;
  if (result.content[0].text === sentText({ status: 'sent', to: place, sent: actual.length, said: actual })) return actual;
}

function quiet(group, rows) {
  if (group.row.actions.length !== 1 || group.end !== group.start + 1) return false;
  const result = rows[group.end].returns[0];
  return result.isError === false && result.content.length === 1 &&
    result.content[0]?.type === 'text' && result.content[0].text === 'quiet';
}

function readCost(call, count) {
  const content = [{ type: 'text', text: JSON.stringify({ count }) }];
  const receipt = createToolResultMessage({ callId: call.id, content, isError: false });
  return bytes([{ actions: [call] }, { returns: [receipt], units: [] }]) - 1;
}

// A carried conversation and an explicit lookup use the same peer and
// acknowledgement checks. Neither copies device contents or appended memory.
function privateExchanges(rows, recent, limit, recovered, account, continuing = false, observed) {
  const first = recent.findIndex(isUser);
  const omitted = rows.length - recent.length;
  const boundary = omitted + first;
  const current = recent[first]?.arrival;
  if (!current || !account || omitted <= 0) return;
  if (continuing && (first !== 0 || recent.findLastIndex(isUser) !== 0)) return;
  const { self, place } = current.source ?? {};
  if (account !== binding(self, place)) return;
  const { cuts, groups, bubbles } = index(rows, recovered);
  const aligned = new Set(cuts);
  if (!aligned.has(boundary)) return;
  const samePeer = source => source?.kind === 'dsh-dot' && source.self === self && source.place === place;
  const privateInput = message => {
    if (!samePeer(message.source)) return;
    const owner = privateWords(message);
    if (!owner || rejectReason(owner) === 'secret') return;
    const [ownerAt, ...lines] = beforeRecall(message.content[0].text).split('\n');
    if (/^\[\d\d-\d\d \d\d:\d\d\] 私聊$/.test(ownerAt) &&
        lines.every(line => line.startsWith('[他]：'))) return [ownerAt, ...lines];
  };
  const within = row => {
    if (isUser(row)) return !!privateInput(row.arrival);
    if (row.arrival) {
      const { source } = row.arrival;
      return isBubble(row) && samePeer(source) && source.to === place && !source.picture;
    }
    if (!row.actions) return true;
    return row.actions.every(call => {
      if (call.name !== 'send') return true;
      let args;
      try { args = JSON.parse(call.arguments); } catch { return false; }
      return addressedTo(args?.to, place);
    });
  };
  if (!recent.every(within)) return;
  const turns = [];
  // Before the provider supplies its ID, reserve a native call and return.
  // Check the exact ID and arguments again at admission.
  const call = !continuing && { type: 'tool-call', name: 'history', id: randomUUID(), arguments: '{}' };
  let end = boundary, budget = limit - bytes(recent) - (continuing ? 0 : readCost(call, rows.length));
  let deliveredAny = false;
  while (end > 0 && budget > 0) {
    let start = end - 1;
    while (start >= 0 && !isUser(rows[start])) start--;
    if (start < 0 || !aligned.has(start)) break;
    const message = rows[start].arrival;
    const original = privateInput(message);
    if (!original) break;
    const exchange = rows.slice(start + 1, end);
    if (!exchange.every(within)) break;
    const actions = exchange.flatMap(r => r.actions ?? []);
    const results = exchange.flatMap(r => r.returns ?? []);
    if (!sameIds(callIds(actions), resultIds(results))) break;
    const chain = [{ arrival: { ...message, content: [{ type: 'text', text: original.join('\n') }] } }];
    let closed = false;
    for (const action of actions) {
      const group = groups.get(action.id);
      if (action.name === 'quiet') {
        if (!quiet(group, rows)) { closed = false; break; }
        if (continuing) chain.push(...rows.slice(group.start, group.end + 1));
        if (action === actions[0]) closed = true;
        continue;
      }
      closed = action.name === 'send';
      if (!closed) {
        if (continuing) break;
        continue;
      }
      if (!confirmedBubbles(rows, groups, bubbles, action.id, self, place)) {
        closed = false;
        break;
      }
      if (group.end < omitted) chain.push(...rows.slice(group.start, group.end + 1));
    }
    if (!closed) break;
    // Appended recall was already occupying space when this read began.
    // Stripping it from a past message must not make an older turn eligible.
    budget -= bytes(continuing ? rows.slice(start, end) : chain) - 1;
    if (budget < 0) break;
    turns.push(chain);
    deliveredAny ||= chain.length > 1;
    end = start;
  }
  if (!deliveredAny) return;
  const prefix = turns.reverse().flat();
  if (continuing) return prefix;
  const count = turns.length;
  const input = recent.findLast(isUser).arrival.id;
  const scope = { edge: recent, input, self, place, limit, within };
  // A previous action is relevant only if its completed group was cut
  // out of the very exchange whose reply is still at the window edge.
  const group = groups.get(observed?.call);
  let interrupted;
  const cut = group && group.end < omitted && rows[group.end].returns.some(
    m => m.toolCallId === observed.call && m.isError === false);
  const origin = cut && rows.findLast((row, i) => i < group.start && isUser(row));
  if (origin && origin.arrival.id === turns.at(-1)[0].arrival.id) {
    const firstSeen = turns.findLastIndex(t => !observed.inputs.has(t[0].arrival.id)) + 1;
    const answered = turns.findIndex((t, i) => i >= firstSeen && t.length > 1);
    // Keep what happened after the original answer. Its basis stays
    // available on demand, outside the immediate exchange.
    if (answered >= 0 && turns.slice(answered + 1, -1).length) {
      const arrival = trace(turns.slice(answered + 1), self, place, bubbles);
      interrupted = { ...scope, prefix: [{ arrival }] };
    }
  }
  return { ...scope, prefix, interrupted, count,
    fits: action => bytes(recent) + bytes(prefix) - 1 + readCost(action, count) <= limit,
  };
}

// Keep the most recent displaced reply verbatim, so it can be revised.
// Earlier replies are represented by receipt counts until a history read.
function trace(turns, self, place, bubbles) {
  const latest = turns.flat().findLast(row => row.actions)?.actions.at(-1).id;
  const receipts = turns.map(turn => {
    const [stamp, ...lines] = turn[0].arrival.content[0].text.split('\n');
    const replies = turn.flatMap(row => row.actions ?? []).map(action => ({
      from: 'user:' + self, to: place,
      ...(action.id === latest ? { sent: bubbles.get(action.id).map(b => b.message.content[0].text) }
        : { count: bubbles.get(action.id).length }),
    }));
    return [stamp, lines.join('\n'), ...replies];
  });
  return historyMessage([{ type: 'text', text: JSON.stringify(receipts) }]);
}

// A successful lookup replaces the partial view. Both depend on the
// same input and contiguous native suffix; new device evidence wins.
function openedHistory(records, peer) {
  let view = peer?.interrupted;
  if (peer?.opened?.size) {
    view = undefined;
    for (const row of records) {
      for (const m of row.returns ?? []) {
        const read = peer.opened.get(m.toolCallId);
        if (read && !m.isError && m.content[0]?.text === JSON.stringify({ count: read.count })) view = read;
      }
    }
  }
  if (!view) return records;
  const input = records.findLast(isUser)?.arrival;
  if (!input || input.id !== view.input || view.self !== peer.self || view.place !== peer.owner ||
      input.source?.place !== view.place || !isDeepStrictEqual(records.slice(0, view.edge.length), view.edge) ||
      !records.slice(view.edge.length).every(view.within)) return records;
  const expanded = [...view.prefix, ...records];
  return bytes(expanded) <= view.limit ? expanded : records;
}

// A second utterance inside a tool call does not start a new independent
// exchange. Walk back to the input before the first overlapping operation.
// This is a view of the same conversation, never a grant or a pending task.
function overlapStart(rows, cuts, current, account) {
  if (!account || !rows[current]?.actions) return current;
  const last = rows.findLast(isUser).arrival.source;
  if (!last?.self || !(last.place === 'dsh' && last.replyTo === 'owner' ||
      last.replyTo === last.place && binding(last.self, last.place) === account)) return current;
  const aligned = new Set(cuts);
  for (let i = rows.length - 1; i >= 0; i--) {
    if (!isUser(rows[i])) continue;
    const { source, content } = rows[i].arrival;
    if (!trunkInput(source) || source.self !== last.self || source.place !== last.place || source.replyTo !== last.replyTo ||
        content.some(b => b.type === 'text' && rejectReason(b.text) === 'secret')) return current;
    if (aligned.has(i)) return i;
  }
  return current;
}

// A receipt can arrive just before the next utterance. Its native group
// already has a cut, but the conversation that led to it is still live.
// Only inputs admitted in this exchange can move that cut back.
export function sameOwner(source, self, place) {
  return trunkInput(source) && source.self === self &&
    (source.place === 'dsh' && source.replyTo === 'owner' ||
     source.place === place && source.replyTo === place);
}

function liveStart(rows, cuts, current, account, inputs) {
  if (!account || !inputs?.size) return;
  const [self, owner] = JSON.parse(account);
  let start;
  for (let i = rows.length - 1; i >= 0; i--) {
    if (!isUser(rows[i])) continue;
    const { id, source, content } = rows[i].arrival;
    if (!inputs.has(id) || !sameOwner(source, self, 'user:' + owner) ||
        content.some(b => b.type !== 'text' || rejectReason(b.text) === 'secret')) break;
    if (i < current && cuts.includes(i)) start = i;
  }
  return start;
}

// A large device result should not push the live request out of context. Keep the native call
// and result identities and label omissions explicitly. The full result stays on disk.
function windowOf(rows, limit, recovered, account, interrupted, inputs) {
  if (limit < 2) return [];
  const delivery = new Map();
  if (rows.some(r => r.delivery)) {
    rows = rows.map(r => {
      if (!r.delivery) return r;
      const { delivery: evidence, ...row } = r;
      row.returns.forEach((m, i) => { if (evidence[i]) delivery.set(m.toolCallId, evidence[i]); });
      return row;
    });
  }
  const latest = rows.findLast(isUser);
  const overflow = () => Object.assign(new RangeError('当前输入与必要的工具记录超出历史窗口'), { code: 'HISTORY_TOO_LARGE' });
  const inputBytes = latest ? bytes([latest]) : 0;
  if (inputBytes > limit && limit >= WINDOW) {
    if (inputBytes > MAX_INPUT) throw overflow();
    limit = MAX_INPUT;
    rows = rows.slice(index(rows, recovered).current);
  }
  const indexed = index(rows, recovered);
  const recent = tail(rows, limit, recovered, false, indexed);
  if (!latest || recent.length === rows.length) return recent;
  const { cuts, current: startOfInput } = indexed;
  const start = liveStart(rows, cuts, startOfInput, account, inputs) ??
    overlapStart(rows, cuts, startOfInput, account);
  if (start < startOfInput && start < rows.length - recent.length) {
    // Older calls may contain large arguments or images that cannot be
    // excerpted. They must never make a previously readable input fail.
    const expanded = excerptView(rows, start, limit, recovered, account, delivery, cuts);
    if (expanded) return expanded;
  }
  if (recent.some(isUser)) return recent;
  const view = excerptView(rows, startOfInput, limit, recovered, account, delivery, cuts, interrupted);
  if (view) return view;
  if (limit >= WINDOW) throw overflow();
  return recent;
}

function excerptView(rows, startOfInput, limit, recovered, account, delivery, cuts, interrupted) {
  const current = rows.slice(startOfInput);
  const results = current.flatMap(r => r.returns ?? []);
  if (!results.length && limit < WINDOW) return;
  const excerpt = length => current.map(r => !r.returns ? r : {
    ...r,
    returns: r.returns.map(m => ({
      ...m,
      content: m.content.map(b => b.type !== 'text' || b.text.length <= length ? b : {
        ...b, text: head(b.text, Math.ceil(length / 2)) + '\n[结果过长，后文省略一部分，以下是末尾]\n' + lastChars(b.text, Math.floor(length / 2)),
      }),
    })),
  });
  let low = 0, high = limit;
  if (bytes(excerpt(low)) > limit) return;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (bytes(excerpt(mid)) <= limit) low = mid;
    else high = mid - 1;
  }
  const view = excerpt(low);
  // Keep the native result and call IDs. An excerpt is not a complete result.
  let restored = 0;
  const clippedCount = results.reduce((n, result) =>
    n + result.content.filter(b => b.type === 'text' && b.text.length > low).length, 0);
  const { groups, bubbles } = index(current, recovered);
  const after = current.findLastIndex(isUser);
  for (const [id, group] of groups) {
    if (group.end === undefined) continue;
    const n = group.row.actions.findIndex(a => a.id === id);
    const call = group.row.actions[n];
    const original = current[group.end].returns[n];
    const clipped = view[group.end].returns[n];
    if (original.content.length !== 1 || original.content[0] === clipped.content[0]) continue;
    if (call.name === 'send') {
      const block = compactReceipt(delivery.get(id), call, bubbles.get(id) ?? []);
      if (block && bytes(block) <= bytes(clipped.content[0])) clipped.content = [block];
      continue;
    }
    if (group.start <= after || original.isError !== false) continue;
    const coded = compactBlock(original.content[0]);
    if (coded !== original.content[0] && bytes(coded) < bytes(clipped.content[0])) {
      clipped.content = [coded];
      restored++;
    }
  }
  if (!restored || restored !== clippedCount) return view;
  // A losslessly encoded result can leave room for the native receipts
  // that were visible before it. Reuse only rows still on disk, contiguous
  // through this exact input. The projection checks space for the rest.
  if (interrupted && isUser(current[0]) && interrupted.input === current[0].arrival.id &&
      account === binding(interrupted.self, interrupted.place) && view.every(interrupted.within)) {
    const end = startOfInput + 1;
    const start = end - interrupted.edge.length;
    if (cuts.includes(start) && isDeepStrictEqual(rows.slice(start, end), interrupted.edge)) {
      const anchored = rows.slice(start, end - 1).concat(view);
      if (bytes(anchored) <= limit) return anchored;
    }
  }
  const kept = privateExchanges(rows, view, limit, recovered, account, true);
  return kept ? kept.concat(view) : view;
}

/**
 * Atomic, single-writer snapshots. Only checkedExchanges may supply historical facts.
 * version tracks the visible history, including account switches.
 * Each account retains about 1 MiB; the latest exchange and active calls may exceed it.
 * A damaged snapshot is kept aside by fsstore and the open fails, rather than assuming no effects.
 * A failed write throws before the new version is published; callers must not dispatch on failure.
 */
// Credential fields are not conversation history. Keep the call ID, kind and
// original success bit. A later user input must not inherit a previous grant.
function confidentialRecord(row, open, sensitive) {
  const hidden = new Set(row.sensitive);
  if (row.actions?.some(c => hidden.has(c.id) || sensitive?.(c.name))) {
    const actions = row.actions.map(call => {
      if (!hidden.has(call.id) && !sensitive?.(call.name)) return call;
      open.add(call.id);
      hidden.add(call.id);
      return { ...call, arguments: '{}' };
    });
    const { original, ...rest } = row;
    return { ...rest, actions, sensitive: [...hidden] };
  }
  if (row.returns?.some(r => open.has(r.toolCallId))) {
    return { ...row, returns: row.returns.map((r, i) => {
      if (!open.delete(r.toolCallId)) return r;
      const receipt = row.access?.[i];
      const outcome = { retained: false, succeeded: !r.isError };
      if (receipt) Object.assign(outcome, receipt);
      return createToolResultMessage({ callId: r.toolCallId,
        content: [{ type: 'text', text: JSON.stringify(outcome) }],
        isError: !!r.isError });
    }) };
  }
  return row;
}

// Rebuild the audience's view before sizing it. Old messages and confirmed
// speech are observable at their original address. An old tool argument or
// reply could contain private data even when its final message was public.
function sharedRows(rows, { self, place, input, calls }) {
  const kept = [];
  for (const row of rows) {
    if (row.actions || row.returns) {
      if (calls.has(row.actions?.[0].id ?? row.returns[0].toolCallId)) kept.push(row);
      continue;
    }
    const { arrival } = row, src = arrival.source;
    if (isUser(row) && arrival.id === input) {
      kept.push({ arrival });
      continue;
    }
    if (!self || !place || src?.kind !== 'dsh-dot' || src.self !== self || src.place !== place) continue;
    if (isUser(row) && trunkInput(src) && src.replyTo === place) {
      kept.push({ arrival });
    } else if (isBubble(row) && src.to === place && !src.picture) {
      if (calls.has(src.callId)) kept.push(row);
      else kept.push({ arrival: historyMessage(arrival.content) });
    }
  }
  return kept;
}

export function createDirectHistory(file, { legacy, evidence, logger, sensitive, maxBytes = WINDOW } = {}) {
  const got = readJson(file, null, {
    valid: value => value?.format === 1 && typeof value.active === 'string' && value.accounts &&
      Object.values(value.accounts).every(Array.isArray) && Object.hasOwn(value.accounts, value.active) &&
      Number.isSafeInteger(value.version) && value.version >= 0,
  });
  if (got.state === 'broken' || got.state === 'stuck') {
    logger?.warn?.('Dot direct history unreadable; refusing to start over');
    throw new Error('Unreadable Dot direct history');
  }
  let state = got.value;
  function save(next) {
    writeJson(file, next, { indent: 0, mode: 0o600 });
    state = next;
  }
  const recovered = new Set();
  // Upgrade the *view* of pre-1.4.3 rows without rewriting the original
  // evidence on another arrival. No new sensitive fields reach the store.
  const legacyViews = new WeakMap();
  const visible = () => state.accounts[state.active].map(row => legacyViews.get(row) ?? row);
  let restored = 0;
  if (got.state === 'missing') {
    const active = evidence?.key ?? '';
    // Unverified history stays in the untouched original DSH session. Never put it into the
    // anonymous partition, where a new owner could subsequently become its reader.
    state = { format: 1, legacy: legacy?.id ?? null, version: 0, active, accounts: { [active]: [] } };
  } else {
    for (const records of Object.values(state.accounts)) {
      const pending = new Set();
      // The old plugin wrote these rows before sensitivity was declared.
      const hidden = name => name === 'account' || sensitive?.(name);
      for (const row of records) {
        const view = confidentialRecord(row, pending, hidden);
        if (row !== view) legacyViews.set(row, view);
      }
      for (const id of index(records).open.keys()) recovered.add(id);
    }
  }
  const checking = legacy?.id && state.legacy === legacy.id && !state.legacyChecked;
  if (checking && evidence) {
    const accounts = { ...state.accounts };
    const { key, rows } = evidence;
    const existing = accounts[key] ?? [];
    const known = new Set(Object.values(accounts).flatMap(records => records.flatMap(r =>
      [r.arrival?.id, r.legacyReceipt, ...(r.actions ? callIds(r.actions) : [])])));
    const fresh = rows.filter(r => !known.has(r.arrival.id) && !known.has(r.legacyReceipt));
    const merged = [...fresh, ...existing];
    if (fresh.length && bytes(merged) <= RETAIN) {
      accounts[key] = merged;
      restored = fresh.length;
    }
    state = { ...state, accounts,
      version: state.version + Number(restored > 0 && key === state.active) };
  }
  // A negative match is final too. A later profile change must not silently
  // turn an old conversation into an import on an unrelated restart.
  if (checking) save({ ...state, legacyChecked: true });
  else if (got.state === 'missing') save(state);
  return {
    get restored() { return restored; },
    get version() { return state.version; },
    // Call before accepting input, reading context or committing a proposal. A changed account
    // invalidates prior decisions. Switching back restores the original section, never a copy.
    isolate(self, owner) {
      const active = binding(self, owner);
      if (active === state.active) return false;
      const accounts = { ...state.accounts, [active]: state.accounts[active] ?? [] };
      save({ ...state, active, accounts, version: state.version + 1 });
      return true;
    },
    append(record) {
      let key = state.active;
      const pending = new Set();
      const id = record.returns?.[0]?.toolCallId ?? (isBubble(record) ? record.arrival.source.callId : undefined);
      if (record.actions) {
        for (const [other, rows] of Object.entries(state.accounts)) {
          if (other === key) continue;
          const { open } = index(rows);
          if (record.actions.some(c => open.has(c.id))) throw new Error('Ambiguous pending call ID across accounts');
        }
      } else if (id) {
        // A device or socket can return after a rebind. Its result belongs to the original call.
        const owners = Object.entries(state.accounts).map(([name, rows]) => [name, index(rows).open])
          .filter(([, open]) => open.has(id));
        if (owners.length !== 1) throw new Error('Unknown or ambiguous Dot call owner');
        const [name, open] = owners[0];
        key = name;
        for (const { toolCallId } of record.returns ?? []) {
          if (open.get(toolCallId)?.row.sensitive?.includes(toolCallId)) pending.add(toolCallId);
        }
      }
      const records = [...state.accounts[key], structuredClone(confidentialRecord(record, pending, sensitive))];
      const accounts = { ...state.accounts, [key]: tail(records, RETAIN, recovered, true) };
      // Only changes visible to this identity can invalidate its current generation.
      save({ ...state, version: state.version + Number(key === state.active), accounts });
      return state.version;
    },
    exchanges(records, observed) {
      if (!isUser(records.at(-1) ?? {})) return;
      return privateExchanges(visible(), records, maxBytes, recovered, state.active, false, observed);
    },
    read(limit = maxBytes, interrupted, shared, inputs, reader) {
      if (!Number.isSafeInteger(limit) || limit < 0) throw new RangeError('Invalid Dot history budget');
      let rows = visible();
      // Restore the original receipt at its call site before sizing the
      // window. A different audience never sees transient private bytes.
      if (reader?.size && !shared) rows = rows.map(row => row.returns ?
        { ...row, returns: row.returns.map(r => reader.get(r.toolCallId) ?? r) } : row);
      return structuredClone(windowOf(shared ? sharedRows(rows, shared) : rows,
        limit, recovered, state.active, interrupted, shared ? undefined : inputs));
    },
  };
}

// Track the uninterrupted owner chat. Each live device can contribute
// its own address without displacing the last foreground command.
function privateInterval(records, groups, peer) {
  if (!peer?.self || !peer.owner) return;
  let from, until, command, interrupted;
  for (const [i, row] of records.entries()) {
    if (isUser(row)) {
      const src = row.arrival.source;
      if (!sameOwner(src, peer.self, peer.owner)) {
        from = until = command = interrupted = undefined;
        continue;
      }
      from ??= i;
      until = i;
      if (command && (groups.get(command.id).end ?? Infinity) > i &&
          rejectReason(command.arguments) !== 'secret') interrupted = command;
    } else if (from !== undefined && row.actions?.length === 1 && row.actions[0].name === 'bash') {
      command = row.actions[0];
    }
  }
  return { from, until, terminal: interrupted };
}

// A live handle and its exact call must agree. An open history row or
// a pending permission request is not evidence that the command started.
function foregroundCall(records, peer, stages, foreground) {
  if (!foreground || !peer?.privateAccess || peer.shared || peer.opened?.size || peer.interrupted) return;
  const row = records.findLast(r => r.actions?.some(c => c.id === foreground.id));
  const input = records.findLast(isUser)?.arrival;
  const call = row?.actions?.find(c => c.id === foreground.id);
  if (!input || input.id !== peer.material?.id || !sameOwner(input.source, peer.self, peer.owner) ||
      call?.name !== 'bash' || row.sensitive?.includes(call.id) ||
      stages.get(call.id)?.phase !== 'executing' || !isDeepStrictEqual(call, foreground)) return;
  let args;
  try { args = JSON.parse(call.arguments); } catch { return; }
  if (typeof args?.command !== 'string' || args.run_in_background ||
      Object.values(args).some(value => rejectReason(value) === 'secret') ||
      risk({ name: call.name, args: JSON.stringify(args) }, gateDefaults)) return;
  return call;
}

/** Native DSH messages only. Tool calls and their native results are adjacent, even if the user
 * spoke while a call was running. A pending call is an observation, never a replayable proposal. */
export function projectHistory(records, selection, partial = new Map(), stages = new Map(), peer, foreground, operations) {
  records = openedHistory(records, peer);
  // A host can await approval while the model's proposal is already in history.
  // Only a real process may carry a revoked command into the next decision.
  const unissued = new Set(records.flatMap(row => row.unissued ?? []));
  for (const [id, stage] of stages) if (stage.unissued) unissued.add(id);
  if (unissued.size) records = records.map(row => row.actions?.some(c => unissued.has(c.id))
    ? { ...row, actions: row.actions.map(c => unissued.has(c.id) ? { ...c, arguments: '{}' } : c) }
    : row);
  const { groups, bubbles } = index(records);
  const source = { provider: selection?.provider || historySource.provider, model: selection?.model || historySource.model };
  const assistant = content => createAssistantMessage({ source, content });
  const text = value => ({ type: 'text', text: JSON.stringify(value) });
  const interrupted = privateInterval(records, groups, peer);
  const running = foregroundCall(records, peer, stages, foreground);
  const pendingCall = ({ id, name }) => {
    const phase = stages.get(id)?.phase;
    return phase ? [id, name, phase] : [id, name];
  };
  // In a live private exchange, speech already received is an utterance.
  // Leave the stored call and its actual receipt intact for future reads.
  const ownerChat = interrupted?.until !== undefined && !peer.opened?.size && !peer.interrupted;
  let readingUntil = -1;
  const out = [];
  for (const [i, row] of records.entries()) {
    if (isBubble(row)) {
      const { callId } = row.arrival.source;
      const { end } = groups.get(callId);
      const { self, place, to } = row.arrival.source;
      const where = { self, place, to };
      if (end === undefined || !records[end].units.includes(callId) ||
          records.slice(i + 1, end).some(isUser)) {
        out.push(assistant([text({ confirmed: i + 1, callId, ...where }), ...row.arrival.content]));
      }
    } else if (row.arrival) {
      // Only an actual recall from ingress gets a separate source. Never
      // parse a delimiter in user content, nor count a recall as sent speech.
      if (isUser(row) && row.recalled) out.push(assistant([text({ recalled: row.recalled })]));
      out.push(row.arrival);
    } else if (row.actions) {
      const { end } = groups.get(row.actions[0].id);
      // Only speech that actually overlapped this read has a different
      // presentation. A regular completed turn keeps its native history.
      if (ownerChat && i > interrupted.until && row.actions.every(c => c.name === 'read')) {
        if (end !== undefined) readingUntil = Math.max(readingUntil, end);
        else if (row.actions.some(c => stages.get(c.id)?.phase === 'executing')) readingUntil = Infinity;
      }
      if (end === undefined && row.actions.length === 1 && row.actions[0] === running && !partial.has(running.id)) {
        out.push(assistant([running]), createToolResultMessage({ callId: running.id, content: [text({ state: 'pending' })] }));
      } else if (end === undefined && row.actions.some(a => partial.has(a.id) || stages.get(a.id)?.result)) {
        // A completed read can be shown without inventing a tool result
        // for its unfinished sibling. A pending permission has no address.
        const reads = row.actions.every(a => a.name === 'read');
        const ready = reads ? row.actions.filter(a => stages.get(a.id)?.result) : row.actions;
        const calls = ready.map(call => {
          const stage = stages.get(call.id);
          if (call === running) return call;
          if (call.name === 'bash' && !stage?.result && row.actions.length > 1) {
            return { ...call, arguments: '{}' };
          }
          // Pending evidence may include a status or screen. Even with that
          // evidence, never expose the original URL, payload or typed text.
          if (partial.has(call.id) && (isPhoneTool(call.name) || isComputerTool(call.name))) {
            return { ...call, arguments: '{}' };
          }
          if (!stage || partial.has(call.id) || (stage.result && call.name !== 'send')) return call;
          return { ...call, arguments: '{}' };
        });
        if (calls.length) out.push(assistant(calls));
        for (const { id } of ready) {
          const { phase, result } = stages.get(id) ?? {};
          const operation = operations?.get(id);
          if (result) {
            // Only a bounded text snapshot is exposed here. The real receipt,
            // including any images, will be committed once by the original batch.
            const body = result.content.filter(b => b.type === 'text').map(b => b.text).join('\n');
            const preview = head(body, 4096);
            const content = [text({ state: 'returned', text: preview, ...(preview !== body && { truncated: true }) })];
            out.push(createToolResultMessage({ callId: id, content, isError: !!(result.isError || result.value?.error) }));
          } else {
            const observation = { state: 'pending', ...(phase && phase !== 'executing' && { phase }),
              ...(operation && { operation }),
              ...(partial.has(id) && { partial: partial.get(id) }) };
            out.push(createToolResultMessage({ callId: id, content: [text(observation)] }));
          }
        }
        if (reads && ready.length !== row.actions.length) {
          const pending = row.actions.filter(a => !stages.get(a.id)?.result).map(pendingCall);
          out.push(assistant([text({ start: i + 1, pending })]));
        }
      } else if (end === undefined || records.slice(i + 1, end).some(r => isUser(r) || r.actions)) {
        const pending = row.actions.map(call => {
          const { id, name } = call;
          const phase = stages.get(id)?.phase;
          // Completion belongs at the later return, independently of whether
          // it succeeded. An open row after a restart is not a live process.
          if (call === interrupted?.terminal && call.arguments.length <= 512 && (phase === 'executing' || end !== undefined)) {
            return { id, name, arguments: call.arguments, ...(phase && { phase }) };
          }
          const address = stages.get(id)?.pending;
          if (address && phase === 'executing' && end === undefined && row.actions.length === 1 &&
              call.arguments.length <= 512 && i > interrupted?.from && i < interrupted.until) {
            return { id, name, arguments: JSON.stringify(address), phase };
          }
          return pendingCall(call);
        });
        out.push(assistant([text({ start: i + 1, pending })]));
      }
    } else {
      const { row: start, start: at } = groups.get(row.returns[0].toolCallId);
      if (ownerChat && at > interrupted.until && at < readingUntil && start.actions.length === 1 && start.actions[0].name === 'send') {
        const words = confirmedBubbles(records, groups, bubbles, start.actions[0].id, peer.self, peer.owner);
        if (words) {
          for (const body of words) out.push(assistant([{ type: 'text', text: body }]));
          continue;
        }
      }
      out.push(start.original ?? assistant(start.actions));
      const crossed = records.slice(at + 1, i).some(r => isUser(r) || r.actions);
      for (const [n, result] of row.returns.entries()) {
        const id = result.toolCallId;
        const seen = bubbles.get(id) ?? [];
        let content = result.content;
        if (row.units.includes(id) && seen.length && seen.every(b => b.message.content.length === 1 &&
          b.message.content[0]?.type === 'text')) {
          const actual = seen.map(b => b.message.content[0]?.text);
          const expected = JSON.parse(start.actions[n].arguments).bubbles;
          const value = { confirmed: seen.map(b => b.at) };
          const { self, place, to } = seen[0].message.source;
          Object.assign(value, { self, place, to });
          if (!expected || !sameIds(actual, expected)) value.text = actual;
          content = [text(value)];
        }
        if (crossed) content = [text({ start: at + 1, returned: i + 1 }), ...content];
        out.push(content === result.content ? result : { ...result, content });
      }
    }
  }
  return out;
}
