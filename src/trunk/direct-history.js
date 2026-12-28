// The single writer is the direct trunk. Its file lives beside dsh-dot-trunk.json, outside her
// editable folder and long-term memory. Reading history never enters a turn or replays a call.
import { createAssistantMessage, createToolResultMessage } from '@deepseek-ai/dsh-llm';
import { readFileSync } from 'node:fs';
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
const sameIds = (a, b) => a.length === b.length && a.every((id, i) => id === b[i]);
const binding = (self, owner) => {
  const key = String(owner ?? '').replace(/^user:/, '');
  return self && /^\d+$/.test(String(self)) && /^\d+$/.test(key) ? JSON.stringify([String(self), key]) : '';
};

/** The old conversation alone cannot identify our account. Match the memory box's verified
 * private-chat ID to the same user message on the selected surface. Never match by text or infer
 * an identity from the current settings. Only a verified suffix may accompany the new account. */
export function legacyBinding(memory, legacy) {
  if (!legacy) return undefined;
  let transcript = '';
  if (memory?.name === 'memory' && memory.dir) {
    try { transcript = readFileSync(join(memory.dir, 'transcript.jsonl'), 'utf8'); }
    catch (err) { if (err.code !== 'ENOENT') throw err; }
  }
  const byId = new Map();
  let last;
  for (const line of transcript.split('\n')) {
    if (!line) continue;
    let row;
    try { row = JSON.parse(line); } catch { return undefined; }
    const { who, chat } = row;
    if (who !== 'owner') continue;
    last = chat;
    if (chat?.id) byId.set(chat.id, chat);
  }
  const { messages } = legacy;
  const owner = last?.id && /^user:\d+$/.test(last.place) && binding(last.self, last.place);
  let from = messages.length, matched = false, idle;
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message.role !== 'user') continue;
    const source = message.source;
    if (source?.kind === 'runtime-context') continue;
    if (source?.kind !== 'dsh-dot' || source.form !== 'trunk-message') break;
    if (source.idle) {
      const { self, place } = source.idle;
      const key = binding(self, place);
      if (!key || !/^user:\d+$/.test(place) || (owner && key !== owner) ||
          (idle && key !== binding(idle.self, idle.owner)) ||
          (source.self && String(source.self) !== String(self)) ||
          (source.place && source.place !== place)) break;
      idle = { self, owner: place, from: i };
      continue;
    }
    // Phone notices and other host observations have no speaker. They may follow a
    // verified exchange but cannot authenticate it, and a named recipient is a boundary.
    if (!source.place && ['', 'owner', undefined].includes(source.replyTo) &&
        (!source.self || String(source.self) === String(last?.self ?? idle?.self))) continue;
    const chat = byId.get(message.id);
    if (!owner || source.place !== last.place || chat?.place !== last.place || chat.self !== last.self ||
        (source.self && String(source.self) !== String(last.self))) break;
    matched ||= message.id === last.id;
    from = i;
  }
  // A checkpoint may cover multiple bindings. A surviving idle ticket authenticates only
  // itself and what follows, never the summary or earlier messages shadowed by compaction.
  return matched ? { self: last.self, owner: last.place, from } : idle;
}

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

// Old assistant prose stays private. The original model message and its tool results are retained,
// including their IDs. The old session never supplied per-bubble confirmations, so units stays empty.
function imported(messages) {
  const rows = [];
  let group;
  for (const message of messages) {
    if (message.role === 'tool') {
      if (!group) throw new Error('Unpaired result in old Dot history');
      group.returns.push(message);
      continue;
    }
    group = undefined;
    if (message.role === 'user') rows.push({ arrival: message });
    if (message.role !== 'assistant') continue;
    const actions = message.content.filter(b => b.type === 'tool-call');
    if (!actions.length) rows.push({ arrival: message });
    else {
      group = { returns: [], units: [] };
      rows.push({ actions, original: message }, group);
    }
  }
  return rows;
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
function tail(rows, limit, recovered, retain = false) {
  const { cuts, current } = index(rows, recovered);
  let start = rows.length, size = 2;
  for (let i = cuts.length - 1; i >= 0; i--) {
    const cut = cuts[i];
    const extra = rows.slice(cut, start).reduce((n, row) => n + bytes(row) + 1, 0);
    if (size + extra - 1 > limit && (!retain || cut < current)) break;
    size += extra;
    start = cut;
  }
  return rows.slice(start);
}

// A large device result should not push the live request out of context. Keep the native call
// and result identities and label omissions explicitly. The full result stays on disk.
function windowOf(rows, limit, recovered) {
  if (limit < 2) return [];
  const latest = rows.findLast(isUser);
  const overflow = () => Object.assign(new RangeError('当前输入与必要的工具记录超出历史窗口'), { code: 'HISTORY_TOO_LARGE' });
  const inputBytes = latest ? bytes([latest]) : 0;
  if (inputBytes > limit && limit >= WINDOW) {
    if (inputBytes > MAX_INPUT) throw overflow();
    limit = MAX_INPUT;
    rows = rows.slice(index(rows, recovered).current);
  }
  const recent = tail(rows, limit, recovered);
  if (recent.some(isUser) || !rows.some(isUser)) return recent;
  const current = rows.slice(index(rows, recovered).current);
  const results = current.flatMap(r => r.returns ?? []);
  if (!results.length && limit < WINDOW) return recent;
  const excerpt = length => current.map(r => !r.returns ? r : {
    ...r,
    returns: r.returns.map(m => ({
      ...m,
      content: m.content.map(b => b.type !== 'text' || b.text.length <= length ? b : {
        ...b, text: b.text.slice(0, length) + '\n[结果过长，后文省略]',
      }),
    })),
  });
  let low = 0, high = limit;
  if (bytes(excerpt(low)) > limit) {
    if (limit >= WINDOW) throw overflow();
    return recent;
  }
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (bytes(excerpt(mid)) <= limit) low = mid;
    else high = mid - 1;
  }
  return excerpt(low);
}

/**
 * Atomic, single-writer snapshots. Supply {id,messages,...legacyBinding(memory,legacy)} only
 * when creating a new file. version tracks the visible history, including account switches.
 * Each account retains about 1 MiB; the latest exchange and active calls may exceed it.
 * A damaged snapshot is kept aside by fsstore and the open fails, rather than assuming no effects.
 * A failed write throws before the new version is published; callers must not dispatch on failure.
 */
export function createDirectHistory(file, { legacy, logger, maxBytes = WINDOW } = {}) {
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
  if (got.state === 'missing') {
    const active = binding(legacy?.self, legacy?.owner);
    const rows = active ? imported(legacy.messages.slice(legacy.from ?? 0)) : [];
    // Unverified history stays in the untouched original DSH session. Never put it into the
    // anonymous partition, where a new owner could subsequently become its reader.
    save({ format: 1, legacy: legacy?.id ?? null, version: rows.length, active,
      accounts: { [active]: tail(rows, RETAIN, recovered, true) } });
  } else {
    for (const records of Object.values(state.accounts)) {
      for (const id of index(records).open.keys()) recovered.add(id);
    }
  }
  return {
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
      if (record.actions && Object.keys(state.accounts).length > 1) {
        for (const [other, rows] of Object.entries(state.accounts)) {
          if (other === key) continue;
          const { open } = index(rows);
          if (record.actions.some(c => open.has(c.id))) throw new Error('Ambiguous pending call ID across accounts');
        }
      }
      const id = record.returns?.[0]?.toolCallId ?? (isBubble(record) ? record.arrival.source.callId : undefined);
      if (id) {
        // A device or socket can return after a rebind. Its result belongs to the original call.
        const owners = Object.keys(state.accounts).filter(k => index(state.accounts[k]).open.has(id));
        if (owners.length !== 1) throw new Error('Unknown or ambiguous Dot call owner');
        key = owners[0];
      }
      const records = [...state.accounts[key], structuredClone(record)];
      const accounts = { ...state.accounts, [key]: tail(records, RETAIN, recovered, true) };
      // Only changes visible to this identity can invalidate its current generation.
      save({ ...state, version: state.version + Number(key === state.active), accounts });
      return state.version;
    },
    read(limit = maxBytes) {
      if (!Number.isSafeInteger(limit) || limit < 0) throw new RangeError('Invalid Dot history budget');
      return structuredClone(windowOf(state.accounts[state.active], limit, recovered));
    },
  };
}

/** Native DSH messages only. Tool calls and their native results are adjacent, even if the user
 * spoke while a call was running. A pending call is an observation, never a replayable proposal. */
export function projectHistory(records, selection, partial = new Map()) {
  const { groups, bubbles } = index(records);
  const source = { provider: selection?.provider || 'dsh-dot', model: selection?.model || 'direct-history' };
  const assistant = content => createAssistantMessage({ source, content });
  const text = value => ({ type: 'text', text: JSON.stringify(value) });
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
    } else if (row.arrival) out.push(row.arrival);
    else if (row.actions) {
      const { end } = groups.get(row.actions[0].id);
      if (end === undefined && row.actions.some(a => partial.has(a.id))) {
        // A preview belongs to the tool, never to the assistant or user. Pair the entire model
        // batch for this request only. A later view with real results skips this branch entirely.
        out.push(assistant(row.actions));
        for (const { id } of row.actions) {
          const observation = { state: 'pending', ...(partial.has(id) && { partial: partial.get(id) }) };
          out.push(createToolResultMessage({ callId: id, content: [text(observation)] }));
        }
      } else if (end === undefined || records.slice(i + 1, end).some(r => isUser(r) || r.actions)) {
        out.push(assistant([text({ start: i + 1, pending: row.actions.map(a => [a.id, a.name]) })]));
      }
    } else {
      const { row: start, start: at } = groups.get(row.returns[0].toolCallId);
      out.push(start.original ?? assistant(start.actions));
      const crossed = records.slice(at + 1, i).some(r => isUser(r) || r.actions);
      for (const result of row.returns) {
        const id = result.toolCallId;
        const seen = bubbles.get(id) ?? [];
        let content = result.content;
        if (row.units.includes(id) && seen.length && seen.every(b => b.message.content.length === 1 &&
          b.message.content[0]?.type === 'text')) {
          const call = start.actions.find(a => a.id === id);
          const actual = seen.map(b => b.message.content[0]?.text);
          const expected = JSON.parse(call.arguments).bubbles;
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
