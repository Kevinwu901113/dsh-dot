// Direct Dot. Only the evidence survives a decision. The handles below are for
// a live stream, an input being decoded or an actual tool invocation. There is
// no agenda, saved continuation, extra heartbeat, Agent or delegated model.
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { createAssistantMessage, createSystemMessage, createToolResultMessage, createUserMessage } from '@deepseek-ai/dsh-llm';
import { build } from '../build.js';
import { head } from '../cut.js';
import { writeJson } from '../fsstore.js';
import { dshHome } from '../settings.js';
import { isComputerTool, isPhoneTool, QQ_TOOL_PREFIX } from '../tool-prefixes.js';
import { literalBubbles, placeKey } from './channel.js';
import { WEB_TOOLS } from '../web/web.js';
import { namedFiles } from './files.js';
import { phoneChoice, tokensOf } from './hands.js';
import { textOf } from './probe.js';
import { envelope, MESSAGE_SOURCE, withImages } from './text.js';

const inactive = '判断所依据的现场已经改变，动作没有发出';
// Coalesce adjacent pipe writes and process exit, not the user's interruption.
// A setImmediate alone usually runs ahead of the close event even for printf.
const PIPE_SETTLE_MS = 32;
const atLimit = (n, max) => max > 0 && n >= max;
const textBlock = text => ({ type: 'text', text });

// A transport refusal can change which part still needs delivery. It cannot
// supply new arguments, an alternate recipient or a new device operation.
const retryDelivery = {
  name: 'retry_delivery', description: '重发本次明确未发出的原文。',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
};

export function createDirect(ctx, {
  cfg, home, herDir, store, channel, qq, memory, memoryCheck, memoryTools = [], tools, valve, observed, recall, box,
  sameChat, privateChat, reply, rememberReminder, spend, systemNow, audit, logger, now, probe,
  onContext, onRest, onQuiet,
}) {
  const id = store.get('session') || store.get('directId') || 'session-' + randomUUID();
  if (!store.get('session') && !store.get('directId')) store.set('directId', id);
  const local = new AsyncLocalStorage();
  // The same scope determines what she can choose and what the host accepts.
  const privateMemory = (scope, name) => scope.shared && memoryTools.some(tool => tool.name === name);
  const flight = new Set(), streams = new Set(), partial = new Map();
  const live = new Set();
  const track = work => {
    live.add(work);
    const done = () => live.delete(work);
    work.then(done, done);
    return work;
  };
  const identity = () => JSON.stringify([qq()?.selfId, qq()?.owner]);
  const selection = () => ctx.get('agentDefaultModel')?.currentSelection?.();
  const statusFile = join(dshHome(), 'dsh-dot-direct-status.json');
  let published;
  const stats = { delivery: null, decisions: 0, stale: 0, tokens: 0, unreported: 0, actions: 0, returned: 0, failures: 0, confirmed: 0, progress: 0, overlap: 0 };
  let kit, host, history, projectHistory, deliveryEvidence, decide, turn, current, toolsNow = [], route;
  let closed = false, loaded = false, error = null, stopped, accepting = 0;
  let beforeAction;
  let input = Promise.resolve(), settling = 0, epoch = 0, dirty = false, queued = false, offReady;
  const scope = () => local.getStore()?.scope ?? turn;
  const running = () => !!(accepting || dirty || queued || streams.size || flight.size);
  const foreground = () => !!(running() || settling || channel.hasUnread());
  const busy = () => !!(foreground() || kit?.jobs?.());
  const snapshot = () => ({
    mode: 'direct', build, pid: process.pid, at: Date.now(), ready: loaded && !closed, stopped: !!stopped, error,
    busy: busy(), thinking: streams.size, inFlight: flight.size, jobs: kit?.jobs?.() ?? 0,
    ...stats, tools: [...toolsNow], selection: route, version: history?.version ?? 0,
  });
  function publish() {
    const status = snapshot();
    const key = JSON.stringify({ ...status, at: undefined });
    if (key === published) return;
    probe.note('direct', status);
    try { writeJson(statusFile, status, { mode: 0o600, indent: 0 }); published = key; }
    catch { logger.warn('Dot direct status unavailable'); }
  }
  function fault(where, err) {
    error = where + '/' + (/^[A-Z0-9_]{1,50}$/.test(err?.code) ? err.code : 'FAILED');
    logger.warn('Dot direct ' + error);
    audit('direct-error', { where, code: error });
    publish();
  }
  function save(row) {
    try { return history.append(row); }
    catch (err) {
      // If an effect can no longer be recorded, issuing more calls is unsafe.
      closed = true;
      cancel();
      for (const batch of flight) batch.controller.abort();
      fault('history', err);
      throw err;
    }
  }
  function cancel() {
    if (!current) return;
    const stale = current;
    current = undefined;
    stats.stale++;
    stale.abort();
    audit('direct-stale', { generation: stale.generation });
  }
  function changed() {
    if (closed) return;
    dirty = true;
    cancel();
    flush();
  }
  function arriving(mark) {
    if (closed) return;
    if (mark && turn?.reader && (mark.identity !== turn.identity ||
        mark.owner !== turn.owner || mark.place !== turn.owner)) turn.reader = undefined;
    // A group batch may still be waiting for its quiet window when a
    // private operation finishes. Keep only the addresses of real evidence.
    if (mark?.place?.startsWith('group:') && !mark.owner && turn?.privateAccess && turn.material) {
      const calls = new Set();
      for (const batch of flight) {
        if (batch.scope.invalid() || !batch.scope.privateAccess ||
            !batch.calls.some(c => batch.stages.has(c.id) && resource(c) && resource(c) !== 'channel')) continue;
        for (const call of batch.calls) calls.add(call.id);
      }
      if (calls.size) turn.returnTo = { self: turn.self, place: turn.owner, input: turn.material.id, calls };
    }
    for (const batch of flight) batch.approval?.abort();
    // A QQ claim is visible before image download, batching or recall. Block
    // discharge immediately, but never start a new model on a half message.
    cancel();
    dirty = false;
    if (loaded) publish();
  }
  function isolate() {
    const q = qq();
    if (history.isolate?.(q?.selfId, q?.owner)) {
      epoch++;
      cancel();
      turn = undefined;
      stats.delivery = null;
      dirty = false;
      partial.clear();
      beforeAction = undefined;
      kit.stopJobs?.();
      reply('');
    }
  }
  function scene() {
    const q = qq();
    return {
      self: q?.selfId, owner: placeKey('owner', q?.owner), identity: identity(),
      places: new Set(), speakers: new Set(), opened: new Map(), vault: new Map(), denied: new Set(), to: '', spent: 0,
    };
  }
  // Serialize only the admission of incoming observations, never their model or I/O.
  function deliver(event, ticket, idle, before) {
    if (closed) return Promise.reject(Error('Dot direct closed'));
    const captured = identity();
    if (!idle) arriving();
    accepting++;
    const a = input.then(async () => {
      await ready;
      if (closed) throw Error('Dot direct closed');
      if (identity() !== captured || (ticket?.binding && ticket.binding !== captured)) throw Error('Dot input binding changed');
      const e = { at: now(), ...event };
      if (e.kind === 'notice' && e.replyTo === undefined) e.replyTo = '';
      const q = qq(), owner = placeKey('owner', q?.owner);
      const privateAccess = e.kind === 'message' && e.from === 'owner' &&
        (e.place === 'dsh' && e.replyTo === 'owner' ||
          (sameChat(q?.selfId, e.place) && e.replyTo === e.place));
      const destination = placeKey(e.replyTo, q?.owner);
      const shared = e.kind === 'message' ? !privateAccess : destination && destination !== owner;
      let recalled = privateAccess ? await recall(e) : '';
      if (closed || identity() !== captured || (ticket?.binding && ticket.binding !== captured)) {
        throw Error('Dot input binding changed');
      }
      isolate();
      if (idle) {
        const c = store.get('chance') ?? {};
        if (before !== store.get('chance') || accepting > 1 || channel.hasUnread() || !qq()?.connected ||
            !sameChat(idle.self, idle.place) || flight.size || current || dirty ||
            Math.max(c.him ?? 0, c.her ?? 0, c.uncertain ?? 0) > idle.at) return false;
        const visible = new Set(history.read().flatMap(r =>
          r.arrival ? [r.arrival.id] : r.returns?.map(m => m.toolCallId) ?? []));
        const maxChars = Number(cfg.recall?.maxChars) > 0 ? Number(cfg.recall.maxChars) : 1200;
        const found = box('recentPrivate', { ...idle, maxChars, visible });
        if (typeof found === 'string' && found.length <= maxChars) recalled = found;
      }
      const text = envelope(e);
      const content = e.images?.length
        ? [...withImages(text, e.images), ...e.images.filter(b => b?.type === 'image')]
        : [textBlock(text)];
      const arrival = createUserMessage({ content, source: {
        ...MESSAGE_SOURCE, place: e.place ?? '', self: qq()?.selfId,
        ...(e.replyTo === undefined ? {} : { replyTo: e.replyTo }), ...(idle ? { idle } : {}),
      } });
      // The transport owns the utterance. Memory can supply context, never
      // additional words from the speaker (even when it quotes this chat).
      save({ arrival, ...(recalled && { recalled }) });
      epoch++;
      turn ??= scene();
      if (!shared || e.from === 'owner' || !e.place?.startsWith('group:')) turn.returnTo = undefined;
      turn.truncated = undefined;
      turn.acknowledged = undefined;
      turn.opened.clear();
      turn.vault.clear();
      turn.observations = new Map();
      turn.privateAccess = privateAccess;
      // Same recipient, not the same instruction. A stable result of a read
      // already started can survive here, never authority to start one.
      turn.reader = privateAccess && sameChat(turn.self, turn.owner) ? turn.reader ?? new Map() : undefined;
      const place = destination !== owner && (e.kind !== 'message' || e.place === destination) ? destination : '';
      // Only calls admitted for this exact audience can contribute live results.
      // A late return must not inherit the recipient of the next message.
      if (!shared) turn.shared = undefined;
      else {
        if (turn.shared?.place !== place) {
          turn.shared = { place, self: turn.self, calls: new Set() };
        }
        turn.shared.input = arrival.id;
      }
      turn.interrupted = undefined;
      if (turn.privateAccess) turn.denied.clear();
      if (ticket) ticket.id = arrival.id;
      channel.entered(arrival, turn);
      if (e.speaker) turn.speakers.add(e.speaker);
      if (e.replyTo !== undefined) {
        // A notice that was already being considered when a message arrived
        // has no speaker or destination to carry into the next exchange.
        if (e.kind !== 'notice' || e.replyTo) turn.places.add(placeKey(e.replyTo, qq()?.owner) || e.replyTo);
        turn.to = turn.places.size > 1 ? '' : e.replyTo;
        reply(turn.to);
      }
      if (ticket?.self && e.from === 'owner') e.chat = privateChat(ticket.self, e.place, arrival.id);
      turn.material = turn.self && turn.owner && turn.places.size === 1 && turn.places.has(turn.owner) &&
        e.from === 'owner' && ticket?.words ? { id: arrival.id, words: ticket.words } : undefined;
      if (turn.material && privateAccess && e.place === 'dsh' && !e.images?.length) {
        const chat = privateChat(turn.self, turn.owner, arrival.id);
        if (chat) e.chat = { ...chat, via: 'dsh' };
      }
      // Retain only observations that accompanied visible owner inputs in this
      // live exchange. A new input still revokes proposals and file grants.
      turn.experience = turn.material && e.chat && privateAccess ? {
        input: turn.material.id, event: e, devices: new Map(), prior: turn.experience?.prior ?? new Map(),
      } : undefined;
      // IDs only. A new scene, an unverified input or an audience change
      // ends the span. The original words and receipts remain in history.
      if (turn.experience) {
        turn.inputs ??= new Set();
        turn.inputs.add(arrival.id);
      } else turn.inputs = undefined;
      observed(e, recalled);
      audit('direct-admitted', { kind: e.kind, version: history.version, idle: !!idle });
      changed();
      return true;
    });
    input = a.catch(() => {}).finally(() => { accepting--; flush(); });
    return a;
  }

  function bubble({ callId, text, to, picture }) {
    const bound = local.getStore()?.scope;
    if (!bound || !callId) return;
    const source = { kind: 'dsh-dot', form: 'sent', callId, self: bound.self, place: to, to, picture };
    try {
      const previous = history.version;
      const version = save({ arrival: { role: 'assistant', id: randomUUID(), source, content: [textBlock(text)] } });
      stats.confirmed++;
      if (version === previous) return;
      // An in-flight answer drawn before the acknowledgement cannot stand in
      // for what the peer saw. A fresh view follows the completed send.
      if (current) cancel();
    } catch { /* save has already stopped further effects */ }
  }
  function confirmed(callId) {
    if (callId) local.getStore()?.confirmed.add(callId);
  }
  function alone(exec, name) {
    const calls = local.getStore()?.calls;
    return !!(calls?.length === 1 && calls[0].id === exec?.callId && calls[0].name === name);
  }
  // One live read batch, one current view. Opening a second file is not
  // new information. A settled result (including failure) is. The native
  // batch always commits the complete receipt and wakes a final decision.
  function inputChanged(batch, callId, delay) {
    const input = batch.input;
    clearTimeout(input.timer);
    input.timer = setTimeout(() => {
      if (batch.scope.invalid() || !flight.has(batch) || input.seen) return;
      input.ready = true;
      stats.progress++;
      audit('direct-progress', { callId, name: 'read' });
      flush();
    }, delay);
  }
  function observe({ callId, name, text }, preview) {
    const batch = [...flight].find(b => b.calls.some(c => c.id === callId && c.name === name));
    if (!batch || batch.scope.invalid() || partial.has(callId) || closed) return false;
    if (text === undefined && !batch.input && batch.calls.every(c => c.name === 'read')) {
      batch.input = {};
      inputChanged(batch, callId, batch.openDelay);
      return true;
    }
    if (!text) return false;
    // A device observation is useful only while the authorized private
    // operation is still in progress. Its final return supersedes it.
    const device = isPhoneTool(name) || isComputerTool(name);
    if (device && (!batch.scope.privateAccess || batch.scope.shared)) return false;
    // The observation belongs to this request only. Read a fresh, bounded copy
    // when another decision starts. A failed optional preview falls back to the first event.
    const clipped = '\n[结果过长，后文省略]';
    const bounded = value => {
      if (value.length <= 4096 || (value.length <= 4096 + clipped.length && value.endsWith(clipped))) return value;
      return head(value, 4096) + clipped;
    };
    const initial = bounded(String(text));
    const read = () => {
      try {
        const latest = preview?.();
        return typeof latest === 'string' && latest ? bounded(latest) : initial;
      } catch { return initial; }
    };
    partial.set(callId, read);
    // A confirmed progress message consumes this observation in the same
    // way that a reply to a live read does. Wait for the actual next fact.
    if (device && !batch.input) batch.input = {};
    const timer = setTimeout(() => {
      if (!flight.has(batch) || partial.get(callId) !== read || batch.scope.invalid()) return;
      if (device && (current || batch.stages.get(callId)?.phase !== 'executing')) return;
      // A concurrent request may already contain this exact preview.
      const latest = read();
      const seen = current?.seen?.get(callId) ?? read.seen;
      if (seen?.stage === batch.stages.get(callId) && seen?.text === latest) return;
      stats.progress++;
      audit('direct-progress', { callId, name });
      changed();
    }, batch.openDelay ?? PIPE_SETTLE_MS);
    batch.timers.push(timer);
    return true;
  }
  function onJob({ id, name, text, isError }) {
    if (closed) return;
    deliver({ kind: 'result', label: name, text: JSON.stringify({ id, isError, text }), replyTo: '' })
      .catch(err => fault('background', err));
  }
  function recordReminder(tool, result, bound) {
    const value = result?.value;
    if (!['schedule_create', 'schedule_edit', 'schedule_update'].includes(tool) ||
        result?.isError || typeof value?.id !== 'string' || value.code !== undefined) return;
    const set = store.get('set') ?? {};
    const to = bound.to, speaker = bound.speakers.size === 1 ? [...bound.speakers][0] : bound.owner;
    if (tool === 'schedule_create') rememberReminder(value.id, to, speaker);
    else if (Object.hasOwn(set, value.id) && set[value.id] !== (to === 'owner' ? speaker : to)) {
      store.set('set', { ...set, [value.id]: '' });
      audit('trunk-reminder-unplaced', { id: value.id });
    }
  }

  // Narrow only an actual, immediately repeated delivery. The ordinary
  // executor must see the exact arguments it will validate, write and record.
  function remaining(calls, base, records, expression) {
    const receipt = expression || base.acknowledged;
    const prefix = receipt?.prefix;
    if (!prefix || prefix.revision !== history.version || flight.size ||
        calls.length !== 1 || calls[0].name !== 'send' || base !== turn ||
        !base.material || !base.privateAccess || base.shared ||
        base.vault.size || base.reader?.size || !sameChat(base.self, base.owner) ||
        base.places.size !== 1 || !base.places.has(base.owner) || receipt.to !== base.owner ||
        (!expression && (records.at(-1)?.units?.length !== 1 || records.at(-1).units[0] !== prefix.id))) return;
    const args = JSON.parse(calls[0].arguments);
    const text = literalBubbles(args);
    if (!text || placeKey(args.to ?? base.to, qq()?.owner) !== receipt.to ||
        text.length <= prefix.words.length || !prefix.words.every((word, i) => text[i] === word)) return;
    const bubbles = text.slice(prefix.words.length);
    if (bubbles.some(word => receipt.parts.has(word))) return;
    return { ...calls[0], arguments: JSON.stringify({ ...args, bubbles }) };
  }

  // Once accepted, every possible side effect has a durable call ID. The host
  // checks the same binding again inside tools/execute, after permission waits.
  async function act(calls, base, exchanges, openDelay, observedInput, recovery, expressing) {
    const admitted = epoch;
    const invalid = () => closed || admitted !== epoch || base.identity !== identity();
    if (expressing && expressing.parts.size) {
      base.acknowledged = { to: expressing.to, parts: expressing.parts };
    }
    const batch = {
      controller: new AbortController(), calls, exchanges, openDelay, confirmed: new Set(), timers: [], stages: new Map(),
      retry: !!recovery,
      scope: { ...base, speakers: new Set(base.speakers), places: new Set(base.places), invalid },
    };
    let withheld;
    const before = ({ callId }) => {
      if (invalid() || !host.current() || channel.hasUnread() || accepting) return inactive;
      const at = calls.findIndex(c => c.id === callId);
      if (at < 0) return inactive;
      if (calls.slice(0, at).some(c => c.name === 'send' && !batch.confirmed.has(c.id))) {
        // Keep the first blocked choice, never a queue of executable calls.
        withheld ??= calls[at];
        return '前一条发送尚未完整确认，后续动作未发出';
      }
      stats.actions++;
    };
    let entered = false;
    const access = new Map(), visible = new Map();
    const sensitive = new Set(calls.filter(c => kit.sensitive(c.name) ||
      privateMemory(batch.scope, c.name)).map(c => c.id));
    if (sensitive.size) batch.approval = new AbortController();
    save({ actions: calls, ...(sensitive.size && { sensitive: [...sensitive] }) });
    if (base.shared) for (const call of calls) base.shared.calls.add(call.id);
    flight.add(batch);
    publish();
    try {
      // Record evidence before releasing the native writer. Even a failed
      // final checkpoint must not erase a confirmed external effect.
      const concluded = await host.execute(async signal => {
        entered = true;
        const { results, concluded: done } = await local.run(batch, () => kit.execute({
          calls, signal, before, onProgress: observe, observations: base.observations,
          retainRead: () => !!batch.scope.reader && batch.scope.reader === turn?.reader &&
            !closed && host.current() && base.identity === identity() && !accepting,
          permitted: name => !privateMemory(batch.scope, name),
          privateAccess: () => base.privateAccess && !invalid(), approvalSignal: batch.approval?.signal,
          available: (name, operation, target) => !base.denied.has(JSON.stringify([name, operation, target])),
          authorization(exec, operation, approval, target) {
            access.set(exec.callId, { operation, approval });
            const args = exec.definition.dotAccess?.visible?.(exec.arguments);
            if (args) visible.set(exec.callId, JSON.stringify(args));
            if (!invalid() && approval === 'rejected') base.denied.add(JSON.stringify([exec.name, operation, target]));
          },
          onStage(id, phase, result, pending) {
            // A later tool in this batch may outlive another send. Update
            // the last receipt when the channel is released, in wire order.
            if (phase === 'settled' && result?.value && base.identity === identity() &&
                calls.some(c => c.id === id && c.name === 'send')) {
              const v = result.value;
              if (batch.confirmed.has(id)) stats.delivery = 'confirmed';
              else if (v.unknown?.length) stats.delivery = 'unknown';
              else if (v.sent) stats.delivery = 'partial';
              else if (v.status === 'refused') stats.delivery = 'refused';
            }
            const vault = sensitive.has(id) || (calls.some(c => c.id === id && c.name === 'read') &&
              (invalid() || channel.hasUnread() || accepting));
            batch.stages.set(id, { phase, result: vault ? undefined : result, pending });
            if (phase === 'settled' && batch.input && id !== calls.at(-1).id) {
              batch.input.seen = false;
              inputChanged(batch, id, PIPE_SETTLE_MS);
            }
          },
          current: () => !invalid() && host.current() && !channel.hasUnread() && !accepting,
        }));
        const returns = results.map(({ callId, result }, i) => {
          const call = calls[i];
          if (call?.id !== callId) throw Error('Unexpected tool result');
          recordReminder(call.name, result, batch.scope);
          if (isPhoneTool(call.name) && !result.isError && !result.value?.error) {
            base.phone = true;
            if (!['phone_look', 'phone_wait'].includes(call.name)) {
              base.homePressed = call.name === 'phone_key' && JSON.parse(call.arguments).key === 'home';
            }
          }
          return createToolResultMessage({ callId, content: result.content, isError: !!(result.isError || result.value?.error) });
        });
        const units = [...batch.confirmed].filter(id => returns.some(m => m.toolCallId === id && !m.isError));
        const previous = history.version;
        const delivery = results.map(({ result }, i) => deliveryEvidence(calls[i], result));
        for (const [i, call] of calls.entries()) {
          if (sensitive.has(call.id) && !invalid() && !returns[i].isError && !results[i].result.value?.error) {
            const receipt = access.get(call.id);
            if (receipt) base.vault.set(call.id, {
              args: visible.get(call.id),
              result: { ...returns[i], content: [textBlock(JSON.stringify(receipt)), ...returns[i].content] },
            });
          }
        }
        // Keep a late read only for this uninterrupted recipient. Persist
        // its completion, not the bytes. It is not a fresh file grant.
        const durable = returns.map((receipt, i) => {
          if (calls[i].name !== 'read' || receipt.isError || (!invalid() && !channel.hasUnread() && !accepting)) return receipt;
          if (batch.scope.reader && batch.scope.reader === turn?.reader && base.identity === identity()) {
            batch.scope.reader.set(receipt.toolCallId, receipt);
          }
          return { ...receipt, content: [textBlock(JSON.stringify({ retained: false, succeeded: true }))] };
        });
        const revision = save({ returns: durable, units, ...(delivery.some(Boolean) && { delivery }),
          ...(access.size && { access: calls.map(c => access.get(c.id) ?? null) }) });
        // Record only completed device returns witnessed before this reply.
        // No command, path, credentials, target, approval or model draft.
        const devices = batch.scope.experience?.devices;
        if (devices && !invalid()) for (const [i, call] of calls.entries()) {
          if (!['phone', 'computer'].includes(resource(call))) continue;
          const observation = devices.get(call.name) ?? { tool: call.name, returned: 0, errors: 0 };
          observation.returned++;
          if (returns[i].isError) observation.errors++;
          devices.set(call.name, observation);
        }
        const hidden = turn?.shared && turn.returnTo?.calls.has(calls[0].id);
        if (hidden && current?.validThrough === previous && revision === previous + 1) current.validThrough = revision;
        // A standalone quiet closes an earlier decision. Its acknowledgement
        // adds a history row, but no external fact. Carry a live decision
        // across this one append only. Never bridge a gap or a changed input.
        if (done && calls.length === 1 && calls[0].name === 'quiet' &&
            !returns[0]?.isError && results[0]?.result.value?.status === 'quiet' &&
            !invalid() && current?.validThrough === previous && revision === previous + 1) {
          current.validThrough = revision;
        }
        stats.returned += results.length;
        stats.failures += results.filter(({ result }) => result.isError || result.value?.error).length;
        audit('direct-returned', { count: returns.length, confirmed: units.length, version: history.version });
        // The utterance has already been saved. It can share the next
        // observation only while the input it saw is still running. An
        // error or partial acknowledgement must be seen immediately.
        const delivered = units.length && calls.every((c, i) => units.includes(c.id) ||
          (c.name === 'quiet' && !returns[i].isError && results[i].result.value?.status === 'quiet'));
        // A distinct observation landed during this single send. Its reply
        // has to be chosen from the receipt and the new observation together.
        if (calls.length === 1 && calls[0].name === 'send' && base.acknowledged &&
            !invalid() && results[0].result.value?.to === base.acknowledged.to) {
          const v = results[0].result.value;
          const parts = base.acknowledged.parts;
          for (const part of [...(v.said ?? []), ...(v.unknown ?? [])]) parts.add(part);
          if ((v.rejected || v.failed) && v.unsent?.length) parts.add(v.unsent[0]);
        }
        if (batch.freshResult && !invalid() && !channel.hasUnread() && !accepting) {
          const v = results[0].result.value;
          if (v?.to === base.owner) {
            const parts = base.acknowledged?.parts ?? new Set();
            for (const part of [...(v.said ?? []), ...(v.unknown ?? [])]) parts.add(part);
            for (const image of v.pictures ?? []) parts.add('[图 ' + image + ']');
            if ((v.rejected || v.failed) && v.unsent?.length) parts.add(v.unsent[0]);
            const words = literalBubbles(JSON.parse(calls[0].arguments));
            const prefix = !base.acknowledged && units.length === 1 && !returns[0].isError &&
              v.status === 'sent' && !v.rejected && !v.failed && !v.paused && !v.cancelled &&
              !v.pictures?.length && !v.unknown?.length && !v.lost?.length && !v.unsent?.length &&
              words && v.sent === words.length && isDeepStrictEqual(v.said, words)
              ? { id: calls[0].id, revision, words } : undefined;
            base.acknowledged = { to: v.to, parts, prefix };
          }
          return false;
        }
        // A refused transmission grants a choice about its exact suffix only.
        // Unknown delivery cannot safely be replayed. Neither outcome closes
        // independent work or replaces the wake for a newer observation.
        for (const [i, { result }] of results.entries()) {
          if (calls[i].name !== 'send' || !result.value || base.identity !== identity()) continue;
          const v = result.value;
          if (invalid() || (!v.rejected && !v.unknown?.length)) continue;
          const evidence = delivery[i];
          const first = evidence?.bubbles.indexOf('failed') ?? -1;
          const args = first >= 0 && (!recovery || first > 0)
            ? { to: evidence.to, bubbles: v.unsent } : undefined;
          // A missing receipt says nothing about the work that the sender
          // blocked. Let a fresh decision reconsider that exact action.
          const next = recovery?.pending ?? withheld;
          // A second route into QQ has no proof of non-delivery either.
          const pending = next && next.name !== 'send' && next.name !== 'quiet' &&
            !next.name.startsWith(QQ_TOOL_PREFIX) && !kit.sensitive(next.name) ? next : undefined;
          if (!args && !pending) return true;
          base.delivery = { revision, args, pending };
          return false;
        }
        return done || !!expressing || (delivered && !invalid() && flight.has(observedInput));
      }, batch.controller.signal, { retain: true });
      // An actual result, even a send, can reveal a next step. A quiet
      // conclusion never swallows another operation's result or a new input.
      if (!closed && base.identity === identity() && !(turn?.shared && turn.returnTo?.calls.has(calls[0].id)) &&
          (!concluded || (invalid() && current))) {
        // A tool return during a write cannot yet support another send.
        // Wait for the actual receipt only in the same verified chat. The
        // already recorded result, never an executable proposal, survives.
        const own = base === turn && base.privateAccess && !base.shared &&
          sameChat(base.self, base.owner) && base.places.size === 1 && base.places.has(base.owner);
        const observation = calls.every(deviceResult);
        const sender = own && observation && !current && !dirty && !channel.hasUnread() && !accepting &&
          [...flight].find(b => {
            const call = b.calls[0];
            if (b.scope.invalid() || b.calls.length !== 1 || call.name !== 'send' || b.retry ||
                b.stages.get(call.id)?.phase !== 'executing') return false;
            const { to } = JSON.parse(call.arguments);
            return (to === undefined || typeof to === 'string') &&
              placeKey(to?.trim() || b.scope.to, qq()?.owner) === base.owner;
          });
        if (sender) {
          sender.freshResult = true;
          audit('direct-observed-during-send', { version: history.version });
        } else changed();
      }
    } catch (err) {
      if (!entered && !closed) {
        const returns = calls.map(call => createToolResultMessage({
          callId: call.id, content: [textBlock('宿主未能准备操作记录，动作未发出')], isError: true,
        }));
        save({ returns, units: [] });
        stats.returned += returns.length;
        stats.failures += returns.length;
      }
      if (!closed) fault(entered ? 'execute' : 'storage', err);
    } finally {
      clearTimeout(batch.input?.timer);
      for (const timer of batch.timers) clearTimeout(timer);
      for (const call of calls) partial.delete(call.id);
      flight.delete(batch);
      flush();
    }
  }

  // A live device operation does not block speaking. Two proposed operations
  // on a busy device must not race, nor execute later as a stored plan.
  const deviceResult = ({ name }) =>
    name === 'read' || name === 'bash' || isPhoneTool(name) || isComputerTool(name);

  function resource({ name }) {
    if (name === 'quiet' || name === 'job_list' || name === 'job_kill') return;
    if (name === 'send') return 'channel';
    if (isPhoneTool(name)) return 'phone';
    if (isComputerTool(name) || name === 'bash') return 'computer';
    return 'other';
  }
  function occupied() {
    const resources = new Set();
    for (const batch of flight) for (const call of batch.calls) {
      const stage = batch.stages.get(call.id);
      if (stage?.phase === 'settled' || (!stage && batch.scope.invalid())) continue;
      const key = resource(call);
      if (key === 'channel' && batch.scope.identity !== identity()) continue;
      if (key) resources.add(key);
    }
    return resources;
  }
  function available(calls, held) {
    const now = occupied();
    return calls.every(call => !held.has(resource(call)) && !now.has(resource(call)));
  }
  function stagesFor(base) {
    const stages = new Map();
    for (const batch of flight) {
      if (batch.scope.identity !== base.identity) continue;
      const phase = batch.scope.invalid() ? 'revoked' : 'admitted';
      for (const { id } of batch.calls) stages.set(id, batch.stages.get(id) ?? { phase });
    }
    return stages;
  }
  function rememberProgress(controller) {
    for (const [id, seen] of controller.seen ?? []) {
      const read = partial.get(id);
      if (read) read.seen = seen;
    }
  }
  // Only a completed outside observation can leave its communication open.
  // Derive this from the same visible exchange, never from a remembered plan,
  // another speaker, private text or the success of internal bookkeeping.
  function afterObservation(base, since, messages) {
    if (base.vault.size || !since.at(-1)?.returns || since.some(r => r.sensitive?.length)) return;
    // A send can only reflect observations available when it was chosen.
    // An acknowledgement can arrive on either side of a new result.
    const spoke = since.findLastIndex(r => r.actions?.some(c => c.name === 'send'));
    const at = since.findLastIndex(r => r.returns?.some(m => !r.units?.includes(m.toolCallId)));
    if (at < 0 || at <= spoke) return;
    const prefix = base.acknowledged?.prefix;
    if (base.acknowledged && prefix?.revision !== history.version) return;
    const observed = new Set(since[at].returns.map(m => m.toolCallId));
    const calls = since.flatMap(r => r.actions ?? []);
    const batch = calls.filter(c => observed.has(c.id));
    const outside = c => deviceResult(c) || WEB_TOOLS.includes(c.name) || c.name === 'job_output';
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
        placeKey(JSON.parse(c.arguments).to ?? base.to, qq()?.owner) !== base.owner)) return;
    for (const { arrival } of since) {
      if (arrival?.source?.form !== 'sent') continue;
      if (arrival.source.to !== base.owner || !confirmed.has(arrival.source.callId)) return;
      parts.add(textOf(arrival.content));
    }
    if (!parts.size) return;
    const words = sent.length === 1 && literalBubbles(JSON.parse(sent[0].arguments));
    if (words && isDeepStrictEqual(words, [...parts])) {
      receipt.prefix = { id: sent[0].id, revision: history.version, words };
    }
    return receipt;
  }

  async function think(controller, base) {
    const { signal } = controller;
    try {
      const files = await namedFiles(ctx.get('fs'), herDir, base.material, memory, signal);
      const registered = await kit.schemas((name, operation) =>
        base.privateAccess && !base.denied.has(JSON.stringify([name, operation, undefined])));
      if (signal.aborted || channel.hasUnread() || closed || identity() !== base.identity) return;
      // The model gets the same live availability as the admission gate.
      // This is a request projection, not a change to the tool registry.
      const held = occupied();
      const records = history.read(undefined, base.interrupted, base.shared, base.inputs, base.reader);
      if (base.vault.size) for (const row of records) {
        if (row.actions) for (const call of row.actions) {
          const args = base.vault.get(call.id)?.args;
          if (args) call.arguments = args;
        }
        if (row.returns) row.returns = row.returns.map(r => base.vault.get(r.toolCallId)?.result ?? r);
      }
      const exchanges = !base.shared && !base.opened.size && !flight.size && records.at(-1)?.arrival?.role === 'user'
        ? history.exchanges(records, beforeAction) : undefined;
      const { schemas: ordinary, jobs } = kit.controlView(registered.filter(tool =>
        !privateMemory(base, tool.name) && !held.has(resource(tool)) && (tool.name !== 'history' || exchanges)));
      const recovery = base.delivery?.revision === history.version ? base.delivery : undefined;
      base.delivery = undefined;
      const schemas = recovery ? ordinary.filter(t => t.name === 'quiet' || t.name === recovery.pending?.name) : ordinary;
      if (recovery?.args) schemas.push(retryDelivery);
      if (exchanges) {
        exchanges.version = history.version;
        base.interrupted = exchanges.interrupted && schemas.some(t => t.name === 'history') &&
          !memoryCheck({ who: 'her', tool: 'history', input: {} }) ? exchanges.interrupted : undefined;
      }
      if (!records.some(r => r.arrival?.role === 'user')) throw Object.assign(Error('Context too large'), { code: 'INPUT_LIMIT' });
      // Only the first chunk wakes a decision. Freeze the latest prefix for this request.
      const snapshot = new Map(kit.passive());
      for (const [id, read] of partial) snapshot.set(id, read());
      const stages = stagesFor(base);
      const observedInput = !held.has('channel') && [...flight].find(b => b.input && !b.scope.invalid());
      if (observedInput) {
        observedInput.input.seen = true;
        observedInput.input.ready = false;
      }
      // A new message revokes old authority. The device's eventual receipt
      // will wake the same chat. A live process still offers a stop decision.
      const interruptedDevice = !observedInput && !held.has('channel') && base.privateAccess && !base.shared &&
        base.places.size === 1 && base.places.has(base.owner) && sameChat(base.self, base.owner) &&
        [...flight].find(b => b.scope.invalid() && b.scope.privateAccess && b.scope.identity === base.identity &&
          b.calls.some(c => stages.get(c.id)?.phase === 'executing' &&
            (isComputerTool(c.name) || isPhoneTool(c.name))));
      const messages = [createSystemMessage(systemNow(!!base.shared))];
      if (jobs.length && !base.shared) {
        // This request-local observation is independent of chat history.
        messages.push(createUserMessage({
          source: { kind: 'dsh-dot', form: 'jobs' }, content: [textBlock(JSON.stringify({ jobs }))],
        }));
      }
      messages.push(...projectHistory(records, selection(), snapshot, stages, base));
      // A memory is an observation for this input only. It never becomes a
      // user's words, a file handle, a delivery, or a persisted history row.
      const view = base.experience;
      if (view && sameChat(base.self, base.owner) && !base.shared) {
        const maxChars = Number(cfg.recall?.maxChars) > 0 ? Number(cfg.recall.maxChars) : 1200;
        if (!view.checked && messages.some(m => m.id === view.input)) {
          view.checked = true;
          const visible = new Set(records.flatMap(r => r.arrival ?
            [r.arrival.id, r.arrival.source?.callId, r.legacyReceipt] : r.returns?.map(m => m.toolCallId) ?? []));
          const found = box('experience', {
            self: base.self, place: base.owner, words: base.material.words, visible, maxChars, event: view.event,
          });
          const text = Array.isArray(found?.past) && found.past.length && JSON.stringify({ past: found.past });
          if (text && text.length <= maxChars) {
            // Keep the first association when the same finding is retrieved again.
            if (!view.prior.has(text)) view.prior.set(text, view.input);
            audit('direct-experience', { version: history.version, rows: found.past.length, chars: text.length });
          }
        }
        let remaining = maxChars;
        for (const [text, id] of [...view.prior].reverse()) {
          const at = messages.findIndex(m => m.id === id && m.role === 'user');
          if (at < 0) {
            view.prior.delete(text);
            continue;
          }
          if (text.length > remaining) continue;
          remaining -= text.length;
          messages.splice(at, 0, createAssistantMessage({
            source: { provider: 'dsh-dot', model: 'direct-history' }, content: [textBlock(text)],
          }));
        }
      }
      // Report a failed generation like a failed operation. No generated text,
      // arguments or speculative calls survive the cut, even in the transcript.
      if (base.truncated === history.version) {
        messages.push(createUserMessage({
          source: { kind: 'dsh-dot', form: 'generation' },
          content: [textBlock(JSON.stringify({ generation: { finish: 'max-tokens', dispatched: 0 } }))],
        }));
      }
      // Bind both ends of an observation to the current private input.
      // Neither the address nor the material can originate in a recall.
      const readable = files.length && schemas.some(s => s.name === 'read');
      let exchange;
      if (base.material) {
        const at = messages.findIndex(m => m.id === base.material.id && m.role === 'user');
        const origin = records.findLastIndex(r => r.arrival?.id === base.material.id);
        const canReply = base.privateAccess && !base.shared && sameChat(base.self, base.owner) &&
          base.places.size === 1 && base.places.has(base.owner) && placeKey(base.to, qq()?.owner) === base.owner &&
          qq()?.connected && schemas.some(s => s.name === 'send');
        const since = records.slice(origin + 1);
        const fresh = canReply && origin >= 0 && !since.some(r =>
          r.arrival?.source?.form === 'sent' || r.actions?.some(c => c.name === 'send' || c.name.startsWith(QQ_TOOL_PREFIX)));
        if (canReply && origin >= 0 && at >= 0 && view) exchange = since;
        if (at >= 0 && (readable || base.vault.size || fresh)) {
          const replyTo = canReply ? { tool: 'send', to: 'owner' } : undefined;
          messages.splice(at, 0, createUserMessage({
            source: { kind: 'dsh-dot', form: readable ? 'files' : 'address' },
            content: [textBlock(JSON.stringify({ files: readable ? files : undefined, replyTo }))],
          }));
        }
      }
      if (snapshot.size) {
        controller.seen = new Map();
        for (const { role, toolCallId } of messages) {
          if (role === 'tool' && snapshot.has(toolCallId)) {
            controller.seen.set(toolCallId, { text: snapshot.get(toolCallId), stage: stages.get(toolCallId) });
          }
        }
      }
      const version = history.version;
      controller.validThrough = version;
      function account(usage) {
        if (closed) return;
        if (!usage) { stats.unreported++; return; }
        const n = tokensOf(usage);
        base.spent += n;
        stats.tokens += n;
        spend.spent(usage);
        onContext(usage);
      }
      // Coalesce short I/O before spending a request on an empty input.
      // A real result never waits for this estimate.
      const start = performance.now();
      let openDelay;
      const onChunk = () => { openDelay ??= Math.max(PIPE_SETTLE_MS, performance.now() - start); };
      toolsNow = schemas.map(t => t.name);
      async function ask(tools) {
        const generation = controller.generation = ++stats.decisions;
        if (flight.size) stats.overlap++;
        publish();
        audit('direct-thinking', { generation, version, inFlight: flight.size });
        audit('direct-model-start', { generation });
        let answer;
        try {
          answer = await decide({ messages, tools, signal, onChunk });
        } catch (err) {
          account(err?.usage);
          throw err;
        } finally {
          audit('direct-model-end', { generation, aborted: signal.aborted, completed: !!answer });
        }
        account(answer.usage);
        if (closed || signal.aborted || current !== controller || channel.hasUnread() ||
            base.identity !== identity() || accepting || history.version !== controller.validThrough) return;
        route = answer.selection;
        return answer;
      }
      let answer = await ask(schemas);
      if (!answer) return;
      const receipt = exchange && answer.finish === 'stop' && !answer.calls.length &&
        answer.blocks.some(b => b.type === 'text' && b.text.trim()) && !(base.phone && phoneChoice(textOf(answer.blocks))) &&
        !dirty && !flight.size && !jobs.length && !snapshot.size && !base.truncated && !view.expressed &&
        qq()?.connected && !spend.over() && !atLimit(base.spent, cfg.handTaskTokens) &&
        afterObservation(base, exchange, messages);
      const channelTools = receipt && schemas.filter(t => t.name === 'send' || t.name === 'quiet');
      const expressing = channelTools?.length === 2 && receipt;
      if (expressing) {
        // Discard the private draft. Offer the same facts once, with no
        // capability to repeat work. Silence remains a valid outcome.
        view.expressed = true;
        audit('direct-expression', { generation: controller.generation, version });
        answer = await ask(channelTools);
        if (!answer || answer.finish === 'max-tokens' || answer.calls.length > 1) return;
        const [choice] = answer.calls;
        if (choice && !channelTools.some(t => t.name === choice.name)) return;
        if (choice?.name === 'send') {
          const { to } = JSON.parse(choice.arguments);
          if (to !== undefined && (typeof to !== 'string' || placeKey(to, qq()?.owner) !== base.owner)) return;
        }
      }
      const generation = controller.generation;
      current = undefined;
      if (answer.finish === 'max-tokens') {
        // One new observation per private input. Never retry a transmission,
        // extend a grant, or compete with a pending result. Pass through the
        // ordinary budget, identity, cancellation and admission checks again.
        const sinceInput = records.slice(records.findLastIndex(r => r.arrival?.role === 'user') + 1);
        if (base.truncated === undefined && base.privateAccess && sameChat(base.self, base.owner) &&
            base.places.size === 1 && base.places.has(base.owner) && !recovery && !flight.size &&
            !sinceInput.some(r => r.arrival?.source?.form === 'sent' || r.actions?.some(c => c.name === 'send'))) {
          base.truncated = history.version;
          audit('direct-truncated', { generation: controller.generation, version: history.version });
          dirty = true;
          return;
        }
        fault('generation', { code: 'MAX_TOKENS' });
        return;
      }
      if (recovery) {
        const [choice] = answer.calls;
        if (answer.calls.length !== 1 || !schemas.some(t => t.name === choice.name)) return;
        const args = JSON.parse(choice.arguments);
        if (choice.name === recovery.pending?.name) {
          if (!isDeepStrictEqual(args, JSON.parse(recovery.pending.arguments))) return;
        } else if (Object.keys(args).length) return;
        if (choice.name === 'retry_delivery') {
          answer.calls = [{ ...choice, name: 'send', arguments: JSON.stringify(recovery.args) }];
        }
      }
      // A history lookup is bound to this view. A reply written after an
      // operation in the same generation has not seen its result either.
      // Keep the opening words and stop at that reply, before any later
      // effects. Listing the live jobs only repeats the current snapshot.
      const suffix = !recovery && schemas.some(t => t.name === 'send') &&
        remaining(answer.calls, base, records, expressing);
      if (base.acknowledged) base.acknowledged.prefix = undefined;
      if (suffix) {
        answer.calls = [suffix];
        audit('direct-send-suffix', { generation });
      }
      const lookup = answer.calls.findIndex(c => c.name === 'history');
      const prefix = lookup < 0 ? answer.calls : answer.calls.slice(0, lookup || 1);
      const action = c => c.name !== 'quiet' && c.name !== 'send';
      const first = prefix.findIndex(c => action(c) && c.name !== 'job_list');
      const end = prefix.findLastIndex(action);
      const stop = prefix.findIndex((c, i) => c.name === 'send' && first >= 0 && i > first && i < end);
      const calls = stop >= 0 ? prefix.slice(0, stop)
        : end < 0 ? prefix : prefix.filter((c, i) => i <= end || c.name !== 'send');
      const last = calls.findLastIndex(action);
      if (calls.length < answer.calls.length) audit('direct-prefix', { omitted: answer.calls.length - calls.length });
      if (calls.length) {
        if (available(calls, held)) {
          rememberProgress(controller);
          // Only a conversation the model actually saw before acting can
          // stay in view across that operation. Never store the words here.
          if (last >= 0 && lookup !== 0) {
            beforeAction = {
              call: calls[last].id,
              inputs: new Set(messages.filter(m => m.role === 'user').map(m => m.id)),
            };
          }
          const run = track(act(calls, base, lookup === 0 ? exchanges : undefined, openDelay,
            observedInput || interruptedDevice, recovery, expressing));
          run.catch(err => fault('admission', err));
        } else audit('direct-busy', { count: calls.length });
        return;
      }
      rememberProgress(controller);
      // Classify the terminal event without logging the private answer.
      const text = answer.blocks.some(b => b.type === 'text' && b.text.trim());
      audit('direct-no-action', { generation, version, text, sendAvailable: schemas.some(s => s.name === 'send') });
      // Private text is never sent. Keep the existing explicit phone handoff
      // contract, with no automatic Home press if the choice is unknown.
      const choice = !expressing && base.phone && phoneChoice(textOf(answer.blocks));
      if (choice && !flight.size && !dirty) {
        await track(Promise.resolve(ctx.get('dshPhone')?.handDone?.({ keep: choice === 'handoff', homePressed: base.homePressed })));
        audit('direct-phone', { choice });
      }
    } catch (err) {
      if (!signal.aborted && !closed) fault('generation', err);
    } finally {
      if (current === controller) current = undefined;
      streams.delete(controller);
      flush();
    }
  }
  function flush() {
    if (queued || closed || !loaded) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      if (closed) return;
      if (accepting || channel.hasUnread()) { publish(); return; }
      // A new file result need not interrupt an independent thought or
      // start a request that cannot yet speak. Recheck after either ends.
      const ready = !current && [...flight].find(b => b.input?.ready && !b.scope.invalid());
      if (ready && !occupied().has('channel')) {
        // Consume this wake even if preparing schemas or history fails.
        // A failed request must not immediately retry the same observation.
        ready.input.ready = false;
        dirty = true;
      }
      if (dirty && !current && streams.size < 2) {
        // At most one current request and one cancelled stream winding down.
        // No generator runs just to wait for the next event.
        dirty = false;
        if (turn && turn.identity === identity()) {
          if (spend.over() || atLimit(turn.spent, cfg.handTaskTokens)) {
            fault('budget', { code: 'TOKEN_LIMIT' });
          } else {
            current = new AbortController();
            streams.add(current);
            error = null;
            void think(current, turn); // a cancelled reader cannot commit and need not hold up disposal
          }
        }
      }
      if (!running() && turn?.shared && turn.returnTo && sameChat(turn.self, turn.owner)) {
        // Re-enter from the source and its actual receipts. The same scoped
        // projection excludes the group. No previous proposal or grant survives.
        const { returnTo, spent } = turn;
        turn = scene();
        turn.spent = spent;
        turn.shared = returnTo;
        turn.places.add(turn.owner);
        turn.to = turn.owner;
        reply(turn.to);
        dirty = true;
        flush();
      }
      if (!running() && turn) {
        turn = undefined;
        // The desktop may restart once busy clears. First settle the native
        // writer, keeping any input arriving during the flush independent.
        settling++;
        track(host.rest()).catch(err => fault('storage', err)).finally(() => {
          settling--;
          spend.keep();
          publish();
          if (!busy()) onRest();
          if (!foreground()) onQuiet?.();
        });
        publish();
      } else {
        publish();
        if (!foreground()) onQuiet?.();
      }
    });
  }
  async function boot() {
    const [model, io, log, bridge] = await Promise.all([
      import('./direct-model.js'), import('./direct-tools.js'),
      import('./direct-history.js'), import('./direct-host.js'),
    ]);
    if (closed) return;
    if (!ctx.get('tools') || !ctx.get('llm') || !selection()?.model) throw Error('Missing Dot host services');
    kit = io.createDirectTools(ctx, { home, herDir, id, tools, audit, memoryCheck, channel, valve, logger,
      provider: () => selection()?.provider, identity, onJob,
      observation: () => turn?.owner && sameChat(turn.self, turn.owner) &&
        turn.places.size === 1 && turn.places.has(turn.owner) &&
        turn.privateAccess && (!turn.speakers.size || (turn.speakers.size === 1 && turn.speakers.has(turn.owner))) ? turn : undefined });
    host = bridge.createDirectHost(ctx, { scope: kit.scope, herDir, store, deliver, logger, audit, qq });
    await host.ready;
    const file = join(dshHome(), 'dsh-dot-direct.json');
    const session = store.get('session');
    const legacy = log.needsLegacyRepair(file, session) ? await log.readLegacy(ctx, session) : undefined;
    if (closed) return;
    const evidence = log.checkedExchanges(memory, legacy);
    history = log.createDirectHistory(file, { legacy, evidence, logger, sensitive: kit.sensitive });
    isolate();
    kit.register(io.historyTool(callId => {
      const batch = local.getStore();
      const snapshot = batch?.exchanges;
      if (!snapshot || history.version !== snapshot.version + 1 || batch.scope.invalid() ||
          batch.calls.length !== 1 || batch.calls[0].name !== 'history' || batch.calls[0].id !== callId) {
        throw Error('记录已改变或不在当前私聊中');
      }
      if (!snapshot.fits(batch.calls[0])) throw Error('对话超出当前窗口');
      batch.scope.opened.set(callId, snapshot);
      return { count: snapshot.count };
    }));
    projectHistory = log.projectHistory;
    deliveryEvidence = log.deliveryEvidence;
    decide = model.directModel(ctx, { herEffort: cfg.herEffort, maxTokens: cfg.maxTokens });
    toolsNow = kit.startupNames();
    if (!toolsNow.includes('send') || toolsNow.some(n => n === 'hand' || n === 'interrupt_agent')) {
      throw Error('Dot tool registry unavailable');
    }
    route = await model.prepareDirect(ctx, { herEffort: cfg.herEffort, maxTokens: cfg.maxTokens });
    if (closed) return;
    loaded = true;
    box('moment', 'opened', { how: 'resume' });
    publish();
    probe.write();
    audit('direct-ready', { tools: toolsNow.length, version: history.version, imported: history.restored > 0, exchanges: history.restored });
  }
  let release;
  const ready = new Promise((resolve, reject) => {
    release = () => reject(new DOMException('Stopped before startup', 'AbortError'));
    const begin = () => {
      if (!release || closed) return;
      release = undefined;
      return boot().then(resolve, reject);
    };
    const app = ctx.get('appReady');
    if (app?.onReady) offReady = app.onReady(begin);
    else queueMicrotask(begin);
  });
  ready.catch(err => { if (!closed) fault('boot', err); });
  function stop() {
    if (stopped) return stopped;
    closed = true;
    beforeAction = undefined;
    dirty = false;
    offReady?.();
    release?.();
    for (const controller of streams) controller.abort();
    for (const batch of flight) batch.controller.abort();
    stopped = (async () => {
      // Keep the only writer until all already-issued calls recorded what happened.
      await Promise.allSettled([ready, input, kit?.stopJobs?.(), ...live]);
      spend.keep();
      if (loaded || error) publish();
      try { await host?.dispose(); } finally { await kit?.dispose(); }
    })();
    return stopped;
  }
  ctx.effect(() => stop, 'dsh-dot/trunk: direct tools and streams');
  return {
    id, ready, snapshot, deliver, stop, confirmed, bubble, scope, alone, observe, arriving,
    register: def => kit.register(def), get busy() { return busy(); },
    get hasHistory() { return !!history?.version; },
    get foreground() { return foreground(); },
    dropped: flush, // arriving already revoked the earlier decision, never discard newer facts
  };
}
