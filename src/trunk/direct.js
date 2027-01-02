// Direct Dot. Only the evidence survives a decision. The handles below are for
// a live stream, an input being decoded or an actual tool invocation. There is
// no agenda, saved continuation, extra heartbeat, Agent or delegated model.
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { createSystemMessage, createToolResultMessage, createUserMessage } from '@deepseek-ai/dsh-llm';
import { build } from '../build.js';
import { head } from '../cut.js';
import { writeJson } from '../fsstore.js';
import { dshHome } from '../settings.js';
import { isBrowserRead, isComputerTool, isPhoneTool } from '../tool-prefixes.js';
import { literalBubbles, placeKey } from './channel.js';
import { acknowledge, admissiblePrefix, afterObservation, deviceResult, recover, recoveryTools, refused, remaining } from './direct-delivery.js';
import { addExperience, bindMaterial, observation, recallLimit } from './direct-view.js';
import { FILE_TOOLS, namedFiles } from './files.js';
import { phoneChoice, tokensOf } from './hands.js';
import { textOf } from './probe.js';
import { envelope, MESSAGE_SOURCE, withImages } from './text.js';

const inactive = '判断所依据的现场已经改变，动作没有发出';
// Coalesce adjacent pipe writes and process exit, not the user's interruption.
// A setImmediate alone usually runs ahead of the close event even for printf.
const PIPE_SETTLE_MS = 32;
// Filter short operations locally. A slow prior generation is no reason
// to delay the next independent one for a second round trip.
const FOREGROUND_SETTLE_MS = 200;
const atLimit = (n, max) => max > 0 && n >= max;
const textBlock = text => ({ type: 'text', text });
const awaitResult = {
  name: 'await_result', description: '等待当前操作返回结果。',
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
  const ownChat = base => base.privateAccess && !base.shared && sameChat(base.self, base.owner) &&
    base.places.size === 1 && base.places.has(base.owner);
  // One owner, one visible exchange. A new instruction can invalidate a
  // proposal without detaching the owner from the process already running.
  const observationOwner = () => turn?.owner && ownChat(turn) &&
    (!turn.speakers.size || (turn.speakers.size === 1 && turn.speakers.has(turn.owner))) ? turn : undefined;
  const selection = () => ctx.get('agentDefaultModel')?.currentSelection?.();
  const statusFile = join(dshHome(), 'dsh-dot-direct-status.json');
  let published;
  const stats = { delivery: null, decisions: 0, stale: 0, tokens: 0, unreported: 0, actions: 0, returned: 0, failures: 0, confirmed: 0, progress: 0, overlap: 0 };
  let kit, host, history, projectHistory, deliveryEvidence, decide, turn, current, toolsNow = [], route;
  let closed = false, loaded = false, error = null, stopped, accepting = 0;
  let beforeAction;
  // One private device comparison can outlive a settled turn, but never
  // its audience or this runtime. Keep it outside durable history.
  let samples;
  function clearSamples() {
    samples?.map.clear();
    samples = undefined;
  }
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
    if (mark && samples && (mark.identity !== samples.identity ||
        mark.owner !== samples.owner || mark.place !== samples.owner)) clearSamples();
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
      clearSamples();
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
        const maxChars = recallLimit(cfg);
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
      // A private interjection revokes old proposals, not the possibility
      // that an issued command took effect. Never carry it to another audience.
      const shell = privateAccess && turn.privateAccess && turn.observations?.get('bash') || new Map();
      if (ticket?.unconfirmed) shell.set(ticket.unconfirmed, true);
      turn.observations = new Map([['bash', shell]]);
      turn.shellReceipts = undefined;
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
      // The phone can report an event without opening a conversation.
      // Keep the owner's last sample private and dormant. Access still
      // requires a verified owner at execution and again at completion.
      const ambient = e.kind === 'notice' && !e.from && !e.place && e.replyTo === '';
      if (samples && (samples.identity !== captured || samples.owner !== owner || !q?.connected)) clearSamples();
      if (turn.experience && observationOwner() === turn && q?.connected) {
        samples ??= { identity: captured, owner, map: new Map() };
      } else if (!ambient) clearSamples();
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
  // A new message cancels proposals. The same verified owner may still
  // observe an operation that has already been started.
  const observable = (batch, id) => !batch.scope.invalid() || (batch.foregroundId === id && batch.foreground?.());
  function inputChanged(batch, callId, delay) {
    const input = batch.input;
    clearTimeout(input.timer);
    input.timer = setTimeout(() => {
      input.timer = undefined;
      if (!observable(batch, callId) || !flight.has(batch) || input.seen) return;
      input.ready = true;
      stats.progress++;
      audit('direct-progress', { callId, name: batch.calls.find(c => c.id === callId)?.name });
      flush();
    }, delay);
  }
  function observe({ callId, name, text }, preview, verify) {
    const batch = [...flight].find(b => b.calls.some(c => c.id === callId && c.name === name));
    if (!batch || !observable(batch, callId) || closed) return false;
    const prior = partial.get(callId);
    if (prior && !prior.device) return false;
    if (text === undefined && !batch.input && batch.calls.every(c => c.name === 'read')) {
      batch.input = {};
      inputChanged(batch, callId, batch.openDelay);
      return true;
    }
    if (!text) return false;
    // A device observation is useful only while the authorized private
    // operation is still in progress. Its final return supersedes it.
    const device = isPhoneTool(name) || isComputerTool(name);
    if (device && (!batch.scope.privateAccess || batch.scope.shared ||
        batch.stages.get(callId)?.phase !== 'executing')) return false;
    // A missing device preview must never bring a discarded screen back.
    const clipped = '\n[结果过长，后文省略]';
    const bounded = value => {
      if (value.length <= 4096 || (value.length <= 4096 + clipped.length && value.endsWith(clipped))) return value;
      return head(value, 4096) + clipped;
    };
    const initial = bounded(String(text));
    const read = prior ?? { device };
    read.verify = device && typeof verify === 'function' ? verify : undefined;
    // Keep the reference across an interruption, never a superseded sample.
    read.previous = prior?.previous ? { invalidated: true } : undefined;
    read.latest = () => {
      if (!preview) return initial;
      try {
        const value = preview();
        if (typeof value === 'string' && value) return bounded(value);
      } catch { /* Optional observation unavailable. */ }
      return device ? '{"invalidated":true}' : initial;
    };
    // One live slot per device call. Replace the sample, not its timer: a
    // stream of new frames must not indefinitely postpone the next look.
    if (!prior) partial.set(callId, read);
    if (read.timer || read.awaiting) return true;
    // A confirmed progress message consumes this observation in the same
    // way that a reply to a live read does. Wait for the actual next fact.
    if ((device || batch.foreground) && !batch.input) batch.input = {};
    read.timer = setTimeout(() => {
      read.timer = undefined;
      if (read.awaiting || !flight.has(batch) || partial.get(callId) !== read || !observable(batch, callId)) return;
      if (device && batch.stages.get(callId)?.phase !== 'executing') return;
      // A concurrent request may already contain this exact preview.
      const latest = read.latest();
      const seen = current?.seen?.get(callId) ?? read.seen;
      if (seen?.stage === batch.stages.get(callId) && seen?.text === latest) return;
      stats.progress++;
      audit('direct-progress', { callId, name });
      // A reply in progress can see this preview after its own receipt.
      const speaking = [...flight].find(b => b.during?.batch === batch && !b.scope.invalid());
      if (speaking) speaking.freshResult = true;
      else if (device || batch.foregroundId === callId) {
        // A concurrent answer can use its existing evidence. Recheck this
        // single real observation when the channel is free.
        batch.input.ready = true;
        flush();
      } else changed();
    }, device || batch.foreground ? Math.min(batch.openDelay ?? PIPE_SETTLE_MS, FOREGROUND_SETTLE_MS)
      : batch.openDelay ?? PIPE_SETTLE_MS);
    return true;
  }
  // The committed command owns its process until it returns or is stopped.
  // A preview may change what she says without reopening unrelated actions.
  function onForeground(running, silent) {
    const batch = local.getStore();
    if (!batch || !ownChat(batch.scope) || batch.calls.some(c => c.name !== 'read' && c.name !== 'bash')) return;
    const shells = batch.calls.filter(c => c.name === 'bash');
    if (shells.length !== 1) return;
    batch.foregroundId = shells[0].id;
    const source = observationOwner();
    const live = () => !!source && source === observationOwner() && batch.scope.identity === identity() &&
      flight.has(batch) && running();
    batch.foreground = live;
    const open = () => batch.calls.length === 1 && !batch.scope.invalid() && live() && silent();
    batch.timers.push(setTimeout(() => {
      if (open() && flight.size === 1 && !current && !dirty) flush({ batch, open });
    }, FOREGROUND_SETTLE_MS));
    // Only the expiry of an actual proposal can start another input window.
    // Additional writes can extend that window but cannot open one.
    return () => {
      if (batch.input?.timer && live()) inputChanged(batch, batch.foregroundId, FOREGROUND_SETTLE_MS);
    };
  }
  function onJob({ id, name, text, isError, unconfirmed }) {
    if (closed) return;
    deliver({ kind: 'result', label: name, text: JSON.stringify({ id, isError, text }), replyTo: '' }, { unconfirmed })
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

  // Once accepted, every possible side effect has a durable call ID. The host
  // checks the same binding again inside tools/execute, after permission waits.
  async function act(calls, base, exchanges, openDelay, observedInput, recovery, expressing, during, { visible: validPreview, verify, waitingOn, computer }) {
    const admitted = epoch;
    const invalid = () => closed || admitted !== epoch || base.identity !== identity();
    if (expressing && expressing.parts.size) {
      base.acknowledged = { to: expressing.to, parts: expressing.parts };
    }
    const batch = {
      controller: new AbortController(), calls, exchanges, openDelay, confirmed: new Set(), timers: [], stages: new Map(),
      retry: !!recovery, during,
      scope: { ...base, speakers: new Set(base.speakers), places: new Set(base.places), invalid,
        sendCurrent: validPreview },
    };
    const positions = new Map(calls.map((c, i) => [c.id, i]));
    const sends = calls.filter(c => c.name === 'send');
    const currentInput = () => !invalid() && !channel.hasUnread() && !accepting;
    let withheld;
    const currentHost = () => currentInput() && host.current() && (!validPreview || validPreview());
    // QQ may wait in a transport lane or between bubbles after admission.
    if (verify && sends.length) batch.scope.verifySend = () => currentHost() && verify(batch.controller.signal);
    const before = ({ callId }) => {
      if (!currentHost()) return inactive;
      const at = positions.get(callId);
      if (at === undefined) return inactive;
      const tool = calls[at];
      if (tool.name === 'bash' || isComputerTool(tool.name)) {
        const refusal = unavailable(tool, computer) || unavailable(tool, kit.computerState());
        if (refusal) return refusal;
      }
      if (sends.some(c => positions.get(c.id) < at && !batch.confirmed.has(c.id))) {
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
          samples: observationOwner() === base && qq()?.connected ? samples?.map : undefined,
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
                calls[positions.get(id)]?.name === 'send') {
              const v = result.value;
              if (batch.confirmed.has(id)) stats.delivery = 'confirmed';
              else if (v.unknown?.length) stats.delivery = 'unknown';
              else if (v.sent) stats.delivery = 'partial';
              else if (v.status === 'refused') stats.delivery = 'refused';
            }
            const vault = sensitive.has(id) || (calls[positions.get(id)]?.name === 'read' && !currentInput());
            batch.stages.set(id, { phase, result: vault ? undefined : result, pending });
            // A device reading can already be useful while a sibling is
            // running. The batch still owns both calls and the final receipt.
            if (!batch.input && calls.length > 1 && !sensitive.size && currentInput() &&
                observationOwner() === base && qq()?.connected && calls.every(deviceResult) &&
                calls.some(c => batch.stages.get(c.id)?.phase === 'executing')) {
              const ready = calls.find(c => (isBrowserRead(c.name) || c.name === 'phone_look' || c.name === 'phone_wait') &&
                batch.stages.get(c.id)?.result?.content?.some(b => b.type === 'text' && b.text));
              if (ready) {
                batch.input = {};
                inputChanged(batch, ready.id, FOREGROUND_SETTLE_MS);
                return;
              }
            }
            if (phase === 'settled' && batch.input && id !== calls.at(-1).id) {
              batch.input.seen = false;
              inputChanged(batch, id, PIPE_SETTLE_MS);
            }
          },
          current: currentHost,
        }));
        const succeeded = new Set();
        const returns = results.map(({ callId, result }, i) => {
          const call = calls[i];
          if (call?.id !== callId) throw Error('Unexpected tool result');
          recordReminder(call.name, result, batch.scope);
          const isError = !!(result.isError || result.value?.error);
          if (call.name === 'bash' && (result.value?.timing || (currentInput() && Number.isInteger(result.value?.exitCode))) &&
              base === turn && base.identity === identity() &&
              ownChat(batch.scope) && ownChat(base) && !sensitive.has(callId)) {
            (base.shellReceipts ??= new Map()).set(callId, result.value.timing);
          }
          if (!isError) succeeded.add(callId);
          if (!isError && isPhoneTool(call.name)) {
            base.phone = true;
            if (!['phone_look', 'phone_wait'].includes(call.name)) {
              base.homePressed = call.name === 'phone_key' && JSON.parse(call.arguments).key === 'home';
            }
          }
          return createToolResultMessage({ callId, content: result.content, isError });
        });
        const units = [...batch.confirmed].filter(id => succeeded.has(id));
        const previous = history.version;
        const delivery = results.map(({ result }, i) => deliveryEvidence(calls[i], result));
        const durable = returns.map((receipt, i) => {
          const { id, name } = calls[i];
          const grant = sensitive.has(id) && !receipt.isError && !invalid() && access.get(id);
          if (grant) base.vault.set(id, {
            args: visible.get(id),
            result: { ...receipt, content: [textBlock(JSON.stringify(grant)), ...receipt.content] },
          });
          // Keep late reads only for this uninterrupted recipient. Persist
          // completion without the bytes or any fresh file grant.
          if (name !== 'read' || receipt.isError || currentInput()) return receipt;
          if (batch.scope.reader && batch.scope.reader === turn?.reader && base.identity === identity()) {
            batch.scope.reader.set(receipt.toolCallId, receipt);
          }
          return { ...receipt, content: [textBlock(JSON.stringify({ retained: false, succeeded: true }))] };
        });
        // An unread correction can revoke admission before its batch lands.
        const unissued = currentInput() ? [] : calls.filter(c => c.name === 'bash' && !kit.issued(c.id)).map(c => c.id);
        const revision = save({ returns: durable, units, ...(delivery.some(Boolean) && { delivery }),
          ...(unissued.length && { unissued }),
          ...(access.size && { access: calls.map(c => access.get(c.id) ?? null) }) });
        // Record only completed device returns witnessed before this reply.
        // No command, path, credentials, target, approval or model draft.
        const devices = batch.scope.experience?.devices;
        if (devices && !invalid()) for (const [i, call] of calls.entries()) {
          if (!['phone', 'computer', 'terminal'].includes(resource(call))) continue;
          const observation = devices.get(call.name) ?? { tool: call.name, returned: 0, errors: 0 };
          observation.returned++;
          if (returns[i].isError) observation.errors++;
          devices.set(call.name, observation);
        }
        const hidden = turn?.shared && turn.returnTo?.calls.has(calls[0].id);
        // A hidden reply or standalone quiet changes no fact in this view.
        // Bridge exactly this append, never a gap or a changed input.
        const quiet = i => calls[i].name === 'quiet' && !returns[i].isError && results[i].result.value?.status === 'quiet';
        if (current?.validThrough === previous && revision === previous + 1 &&
            (hidden || (done && calls.length === 1 && quiet(0) && !invalid()))) current.validThrough = revision;
        stats.returned += results.length;
        stats.failures += results.length - succeeded.size;
        audit('direct-returned', { count: returns.length, confirmed: units.length, version: history.version });
        // The utterance has already been saved. It can share the next
        // observation only while the input it saw is still running. An
        // error or partial acknowledgement must be seen immediately.
        const delivered = units.length && calls.every((c, i) =>
          (batch.confirmed.has(c.id) && succeeded.has(c.id)) || quiet(i));
        if (delivered && waitingOn && currentHost()) waitingOn.awaiting = true;
        if (!invalid()) {
          const fresh = batch.freshResult && !channel.hasUnread() && !accepting;
          if (calls.length === 1 && calls[0].name === 'send') {
            acknowledge(base, calls[0], results[0].result.value, fresh, units.length === 1 && !returns[0].isError, revision, during);
          }
          if (fresh) return false;
          if (during?.refresh && !delivered && !results[0].result.value?.unknown?.length && during.refresh()) return true;
          for (const [i, { result: { value } }] of results.entries()) {
            if (calls[i].name !== 'send' || !(value?.rejected || value?.unknown?.length)) continue;
            const retry = refused(value, delivery[i], recovery, withheld, name => kit.sensitive(name), revision);
            if (!retry) return true;
            base.delivery = retry;
            return false;
          }
        }
        // An accepted prefix leaves its original process responsible for the next observation.
        const waiting = during?.waitForResult && succeeded.size === calls.length;
        return done || !!expressing || ((delivered || waiting) && !invalid() && flight.has(observedInput));
      }, batch.controller.signal, { retain: true });
      // An actual result, even a send, can reveal a next step. A quiet
      // conclusion never swallows another operation's result or a new input.
      if (!closed && base.identity === identity() && !(turn?.shared && turn.returnTo?.calls.has(calls[0].id)) &&
          (!concluded || (invalid() && current))) {
        // A tool return during a write cannot yet support another send.
        // Wait for the actual receipt only in the same verified chat. The
        // already recorded result, never an executable proposal, survives.
        const sender = base === turn && ownChat(base) && calls.every(deviceResult) &&
          !current && !dirty && !channel.hasUnread() && !accepting &&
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
      for (const call of calls) {
        clearTimeout(partial.get(call.id)?.timer);
        partial.delete(call.id);
      }
      flight.delete(batch);
      flush();
    }
  }

  // A live device operation does not block speaking. Two proposed operations
  // on a busy device must not race, nor execute later as a stored plan.
  function resource({ name }) {
    if (name === 'quiet' || name === 'job_list' || name === 'job_kill') return;
    if (name === 'send') return 'channel';
    if (isPhoneTool(name)) return 'phone';
    // A guest process owns its pipe, not the foreground tab. The VM and
    // command permission checks still apply at the actual tool boundary.
    if (name === 'bash') return 'terminal';
    if (isComputerTool(name)) return 'computer';
    return 'other';
  }
  function unavailable(tool, computer) {
    if (computer?.terminal === false && tool.name === 'bash') return '虚拟机终端未就绪，命令未发出';
    if (computer?.browser === false && isComputerTool(tool.name)) return '浏览器服务未就绪，操作未发出';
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
  function firstBusy(calls, held) {
    const now = occupied();
    return calls.findIndex(call => held.has(resource(call)) || now.has(resource(call)));
  }
  function stagesFor(base) {
    const stages = new Map();
    for (const batch of flight) {
      if (batch.scope.identity !== base.identity) continue;
      const phase = batch.scope.invalid() ? 'revoked' : 'admitted';
      for (const { id, name } of batch.calls) {
        const stage = batch.stages.get(id) ?? { phase };
        const unissued = phase === 'revoked' && name === 'bash' && !kit.issued(id);
        stages.set(id, unissued ? { ...stage, unissued } : stage);
      }
    }
    return stages;
  }
  function rememberProgress(controller) {
    for (const [id, seen] of controller.seen ?? []) {
      const read = partial.get(id);
      if (read) read.seen = seen;
    }
  }
  async function think(controller, base, during, wakeup) {
    const { signal } = controller;
    try {
      const files = await namedFiles(ctx.get('fs'), herDir, base.material, memory, signal);
      const registered = await kit.schemas((name, operation) =>
        base.privateAccess && !base.denied.has(JSON.stringify([name, operation, undefined])));
      if (signal.aborted || channel.hasUnread() || closed || identity() !== base.identity) return;
      // The model gets the same live availability as the admission gate.
      // This is a request projection, not a change to the tool registry.
      const held = occupied();
      const computer = kit.computerState();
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
        !privateMemory(base, tool.name) && !unavailable(tool, computer) && !held.has(resource(tool)) && (tool.name !== 'history' || exchanges)));
      const recovery = base.delivery?.revision === history.version ? base.delivery : undefined;
      base.delivery = undefined;
      let schemas = recoveryTools(ordinary, recovery);
      if (exchanges) {
        exchanges.version = history.version;
        base.interrupted = exchanges.interrupted && schemas.some(t => t.name === 'history') &&
          !memoryCheck({ who: 'her', tool: 'history', input: {} }) ? exchanges.interrupted : undefined;
      }
      if (!records.some(r => r.arrival?.role === 'user')) throw Object.assign(Error('Context too large'), { code: 'INPUT_LIMIT' });
      // Take one snapshot. A later preview stays with its own invocation.
      const snapshot = new Map(kit.passive());
      const stages = stagesFor(base);
      const operations = new Map();
      for (const [id, read] of partial) {
        if (!read.device) snapshot.set(id, read.latest());
        else if (ownChat(base) && stages.get(id)?.phase === 'executing') {
          const batch = [...flight].find(b => b.stages.has(id));
          const source = batch?.scope;
          if (source && !source.invalid()) snapshot.set(id, read.latest());
          // Keep earlier evidence in the same private conversation. Never
          // sample a revoked device or treat an older view as a live one.
          else if (read.previous && base.inputs && base.inputs === source?.inputs) {
            snapshot.set(id, { beforeInput: read.previous });
          }
          // The observation and its lifecycle belong to one verified private exchange.
          if (!source || !snapshot.has(id) || observationOwner() !== base || !base.inputs || source.inputs !== base.inputs ||
              source.identity !== base.identity || !ownChat(source) ||
              (source.speakers.size && (source.speakers.size !== 1 || !source.speakers.has(source.owner)))) continue;
          const call = batch.calls.find(c => c.id === id);
          if (!call || kit.sensitive(call.name)) continue;
          const device = resource(call);
          const busy = registered.filter(t => resource(t) === device && held.has(device)).map(t => t.name);
          // Link the operation to the input it followed, never to a URL,
          // account or argument that was hidden from the live transcript.
          const inputs = records.filter(r => r.arrival?.role === 'user' && base.inputs.has(r.arrival.id));
          const afterInput = inputs.findIndex(r => r.arrival.id === source.material?.id) + 1;
          const origin = afterInput ? { afterInput, surface: isComputerTool(call.name) ? 'browser' : 'phone',
            returns: isComputerTool(call.name) ? 'page' : 'screen' } : undefined;
          operations.set(id, { device, onSettle: 'tool_result', busy, ...(origin && { source: origin }) });
        }
      }
      const observedInput = !held.has('channel') && [...flight].find(b => b.input &&
        (!b.scope.invalid() || (b === wakeup && b.foreground?.())));
      if (observedInput) {
        observedInput.input.seen = true;
        observedInput.input.ready = false;
      }
      // A new message revokes old authority. The device's eventual receipt
      // will wake the same chat. A live process still offers a stop decision.
      const interruptedDevice = !observedInput && !held.has('channel') && ownChat(base) &&
        [...flight].find(b => b.scope.invalid() && b.scope.privateAccess && b.scope.identity === base.identity &&
          b.calls.some(c => stages.get(c.id)?.phase === 'executing' &&
            (isComputerTool(c.name) || isPhoneTool(c.name))));
      const messages = [createSystemMessage(systemNow(!!base.shared))];
      if (computer && !base.shared) messages.push(observation('computer', { computer }));
      if (jobs.length && !base.shared) messages.push(observation('jobs', { jobs }));
      const canReply = base.material && ownChat(base) && placeKey(base.to, qq()?.owner) === base.owner &&
        qq()?.connected && schemas.some(s => s.name === 'send');
      // A sibling can return before the terminal has produced a single byte.
      // Reconnect the running handle to its own call in the same private input.
      const source = during ? (during.open() && during.batch) : observedInput;
      const foreground = canReply && source && observationOwner() === base &&
        !source.scope.invalid() && source.scope.material === base.material && !kit.sensitive('bash')
        ? source.calls.find(c => c.name === 'bash' && jobs.some(j => j.callId === c.id && j.state === 'running'))
        : undefined;
      messages.push(...projectHistory(records, selection(), snapshot, stages, base, foreground, operations));
      if (base.shellReceipts && ownChat(base)) {
        // Identical paths need not name the same file on the two machines.
        // Bind the filesystem to the actual receipt, only in this projection.
        const host = schemas.map(s => s.name).filter(name => FILE_TOOLS.includes(name));
        const meta = host.length && textBlock(JSON.stringify({ filesystem: 'vm', fileTools: { vm: ['bash'], host } }));
        for (const message of messages) {
          if (message.role !== 'tool' || !base.shellReceipts.has(message.toolCallId)) continue;
          const timing = base.shellReceipts.get(message.toolCallId);
          if (meta) message.content = [...message.content, meta];
          if (timing) message.content = [...message.content, textBlock(JSON.stringify(timing))];
        }
      }
      const view = base.experience;
      if (view && sameChat(base.self, base.owner) && !base.shared) {
        addExperience(messages, base, records, { maxChars: recallLimit(cfg), box, audit, version: history.version });
      }
      // A failed generation exposes no speculative text or arguments.
      if (base.truncated === history.version) {
        messages.push(observation('generation', { generation: { finish: 'max-tokens', dispatched: 0 } }));
      }
      const readable = files.length && schemas.some(s => s.name === 'read');
      const exchange = base.material && bindMaterial(messages, base, records, readable ? files : undefined, canReply);
      if (snapshot.size) {
        controller.seen = new Map();
        for (const { role, toolCallId } of messages) {
          const text = snapshot.get(toolCallId);
          if (role === 'tool' && typeof text === 'string') {
            controller.seen.set(toolCallId, { text, stage: stages.get(toolCallId) });
            const read = partial.get(toolCallId);
            // Evidence requiring a live check cannot outlive its read grant.
            // Its operation and the eventual receipt keep their identities.
            if (read?.device) read.previous = read.verify ? { invalidated: true } : text;
          }
        }
      }
      // A continuation is scoped to the visible native invocation. It can
      // only decline more previews, never retain or issue another command.
      const [observing] = operations.keys();
      const canAwait = operations.size === 1 && !recovery && !during &&
        messages.some(m => m.role === 'tool' && m.toolCallId === observing);
      if (canAwait) schemas = [...schemas, awaitResult];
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
      if (during && (!foreground || !during.open() ||
          !messages.some(m => m.role === 'tool' && m.toolCallId === foreground.id))) return;
      const id = observedInput?.foregroundId;
      const preview = canReply && observedInput?.foreground?.() && flight.size === 1 &&
        jobs.length === 1 && jobs[0].callId === id && jobs[0].state === 'running' &&
        controller.seen?.has(id) && !kit.sensitive('bash');
      if (preview) {
        const changedOutput = () => partial.get(id)?.latest() !== snapshot.get(id);
        during = {
          batch: observedInput,
          open: () => observedInput.foreground() && !changedOutput(),
          refresh() {
            if (!observedInput.foreground() || !changedOutput()) return false;
            observedInput.input.seen = false;
            inputChanged(observedInput, id, FOREGROUND_SETTLE_MS);
            return true;
          },
        };
      }
      let answer = during ? undefined : await ask(schemas);
      if (!during && !answer) return;
      const sending = !during && answer.calls.length === 1 && answer.calls[0].name === 'send';
      const draft = !during && answer.finish === 'stop' && !answer.calls.length &&
        answer.blocks.some(b => b.type === 'text' && b.text.trim()) && !(base.phone && phoneChoice(textOf(answer.blocks)));
      const receipt = exchange && (draft || sending) &&
        !dirty && !flight.size && !jobs.length && !snapshot.size && !base.truncated && !view.expressed &&
        qq()?.connected && !spend.over() && !atLimit(base.spent, cfg.handTaskTokens) &&
        afterObservation(base, exchange, messages, history.version, qq()?.owner, records, beforeAction);
      const channelTools = (during || receipt) && schemas.filter(t =>
        t.name === 'send' || t.name === 'quiet' || (preview && t.name === 'job_kill'));
      const expressing = draft && channelTools?.length === 2 && receipt;
      if (during && channelTools.length !== (preview ? 3 : 2)) return;
      if (during || expressing) {
        // Discard the private draft. Offer the same facts once, with no
        // capability to repeat work. Silence remains a valid outcome.
        if (!during) view.expressed = true;
        audit(during ? 'direct-during' : 'direct-expression', { generation: controller.generation, version });
        answer = await ask(channelTools);
        if (!answer || answer.finish === 'max-tokens') return;
        const [choice] = answer.calls;
        if (during && !during.open()) {
          if (choice && choice.name !== 'quiet') during.refresh?.();
          return;
        }
        if (during && !preview && choice?.name !== 'send') return;
        const multiple = answer.calls.length > 1;
        if (multiple) {
          const names = new Set(answer.calls.map(c => c.name));
          if (!preview || names.size !== answer.calls.length ||
              answer.calls.every(c => c.name === 'send' || c.name === 'quiet')) return;
        }
        for (const [index, call] of answer.calls.entries()) {
          if (!channelTools.some(t => t.name === call.name)) {
            if (!preview || multiple || resource(call) !== undefined) {
              if (preview) audit('direct-busy', { count: answer.calls.length });
              return;
            }
          }
          const args = JSON.parse(call.arguments);
          if (preview && call.name === 'job_kill' && (args.callId !== id || args.job_id !== undefined)) return;
          if (call.name !== 'send') continue;
          const { to } = args;
          if (to !== undefined && (typeof to !== 'string' || placeKey(to, qq()?.owner) !== base.owner)) return;
          if (during) {
            const bubbles = literalBubbles(args);
            if (!bubbles) return;
            // One live observation, one wire write. Record the exact text sent.
            if (bubbles.length > 1) {
              answer.calls[index] = { ...call, arguments: JSON.stringify({ ...args, bubbles: [bubbles.join('\n')] }) };
            }
          }
        }
        if (multiple) during.waitForResult = true;
      }
      const generation = controller.generation;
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
        const recovered = recover(answer.calls, schemas, recovery);
        if (!recovered) return;
        answer.calls = recovered;
      }
      const wait = answer.calls.findIndex(c => c.name === awaitResult.name);
      if (wait >= 0) {
        if (!canAwait || during || expressing || Object.keys(JSON.parse(answer.calls[wait].arguments)).length) return;
        const sample = partial.get(observing);
        if (!sample || (controller.seen?.has(observing) && sample.latest() !== snapshot.get(observing))) return;
        if (!wait) {
          sample.awaiting = true;
          audit('direct-await-result', { generation, callId: observing });
          return;
        }
        answer.calls = answer.calls.slice(0, wait);
      }
      // The owner can already have received a progress message before
      // the rest of this batch returned. Match only an exact, proven write.
      const words = receipt?.prefix?.words;
      const merged = sending && words && (words.length > 1 || receipt.prefix.during) &&
        receipt.parts.has(words.join('\n')) && receipt;
      if (merged) base.acknowledged = { to: merged.to, parts: merged.parts };
      const suffix = !recovery && !flight.size && base === turn && ownChat(base) && schemas.some(t => t.name === 'send') &&
        remaining(answer.calls, base, records, expressing || merged, history.version, qq()?.owner);
      if (base.acknowledged) base.acknowledged.prefix = undefined;
      if (suffix) {
        answer.calls = [suffix];
        audit('direct-send-suffix', { generation });
      }
      let { calls, last, lookup } = admissiblePrefix(answer.calls, preview);
      if (calls.length < answer.calls.length) audit('direct-prefix', { omitted: answer.calls.length - calls.length });
      if (calls.length) {
        const busy = firstBusy(calls, held);
        if (busy >= 0) audit('direct-busy', { count: calls.length - busy });
        if (busy !== 0) {
          // Preserve earlier calls and recheck their ordering without the blocked suffix.
          if (busy > 0) ({ calls, last, lookup } = admissiblePrefix(calls.slice(0, busy)));
          // A newer device observation does not kill an in-flight model
          // request. Check the evidence it actually saw at the effect boundary.
          const devices = [...controller.seen ?? []].filter(([id]) => partial.get(id)?.device);
          const visible = devices.length ? () => (!during || during.open()) &&
            devices.every(([id, seen]) => partial.get(id)?.latest() === seen.text) : during?.open;
          const checks = devices.map(([id]) => {
            const read = partial.get(id);
            return { read, latest: read?.latest, check: read?.verify };
          }).filter(c => c.check);
          const verify = checks.length ? async signal => {
            const results = await Promise.all(checks.map(async ({ check }) => {
              try { return await check(signal) === true; } catch { return false; }
            }));
            return results.every(Boolean) && visible();
          } : undefined;
          if (verify && calls.some(c => c.name !== 'quiet') && visible()) {
            const confirmed = await verify(signal);
            if (closed || signal.aborted || current !== controller || channel.hasUnread() ||
                base.identity !== identity() || accepting || history.version !== controller.validThrough) return;
            if (!confirmed) {
              // Only a new sample merits another decision. Returning the tool
              // also invalidates a preview, but brings its own receipt.
              if (!visible() && checks.some(c => c.read.latest !== c.latest)) dirty = true;
              audit('direct-observation-changed', { generation });
              return;
            }
          }
          if (visible && !visible()) {
            audit('direct-observation-changed', { generation });
            return;
          }
          current = undefined;
          rememberProgress(controller);
          // Only a conversation the model actually saw before acting can
          // stay in view across that operation. Never store the words here.
          if (last >= 0 && lookup !== 0) {
            beforeAction = {
              call: calls[last].id,
              inputs: new Set(messages.filter(m => m.role === 'user').map(m => m.id)),
              pending: new Set([
                ...messages.filter(m => m.role === 'tool').map(m => m.toolCallId),
                ...(!base.shared ? jobs.filter(j => j.state === 'running').map(j => j.callId) : []),
              ].filter(id => stages.has(id))),
            };
          }
          const run = track(act(calls, base, lookup === 0 ? exchanges : undefined, openDelay,
            observedInput || interruptedDevice || during?.batch, recovery, expressing, during,
            { visible, verify, computer, waitingOn: wait > 0 ? partial.get(observing) : undefined }));
          run.catch(err => fault('admission', err));
        }
        return;
      }
      current = undefined;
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
  function flush(during) {
    if (queued || closed || !loaded) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      if (closed) return;
      if (accepting || channel.hasUnread()) { publish(); return; }
      // A new file result need not interrupt an independent thought or
      // start a request that cannot yet speak. Recheck after either ends.
      const ready = !dirty && !current && [...flight].find(b => b.input?.ready && observable(b, b.foregroundId));
      if (ready && !occupied().has('channel')) {
        // Consume this wake even if preparing schemas or history fails.
        // A failed request must not immediately retry the same observation.
        ready.input.ready = false;
        dirty = true;
      }
      const opening = !dirty && during?.open() && during;
      if ((dirty || opening) && !current && streams.size < 2) {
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
            void think(current, turn, opening, ready); // a cancelled reader cannot commit and need not hold up disposal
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
      provider: () => selection()?.provider, identity, onJob, onForeground,
      observation: observationOwner, audience: () => turn?.shared ? turn.shared.place : turn?.owner });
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
    clearSamples();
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
    dropped: () => flush(), // arriving already revoked the earlier decision, never discard newer facts
  };
}
