import { AsyncLocalStorage } from 'node:async_hooks';
import { createUserMessage } from '@deepseek-ai/dsh-llm';

// A cold writer owns its native turn. A resident DSH agent alone opens and
// closes its turns. No additional agent or model is started for storage.
function boundary(ctx, session) {
  const at = ctx.get('agents')?.turnBoundaryOf?.(session);
  if (at) return at;
  // Standalone DSH storage may have no AgentRegistry projection.
  const last = session.snapshotEvents().findLast(e => e.type === 'turn/start' || e.type === 'turn/end');
  return { openTurnStartSeq: last?.type === 'turn/start' ? last.seq : null, lastTurn: last?.data.turn ?? 0 };
}

export function directStorage(ctx, key, { active, anchor, checked, ready }) {
  const view = key.session, id = view.id;
  let mounted, retained, transition = Promise.resolve();
  const executing = new AsyncLocalStorage();

  // Serialize ownership changes, never the tools or a wait for approval.
  function exclusive(fn) {
    const work = transition.then(fn);
    transition = work.catch(() => {});
    return work;
  }

  async function attach(sessions, signal) {
    const live = sessions.get(id);
    if (live) return { session: live, refs: 0 };
    await anchor(signal);
    const shared = sessions.get(id);
    if (shared) return { session: shared, refs: 0 };
    const data = await ctx.get('sessionData').open(id, { mode: 'write', signal });
    let detach;
    try {
      checked(data.header);
      const session = sessions.prepare(data, { mode: 'restore' });
      // Only the pre-entry prefix goes through data.flush(). Once published,
      // events have their own writer and must go through sessions.flush().
      await data.flush();
      active();
      signal?.throwIfAborted();
      detach = sessions.enter(session);
      sessions.announce(session);
      return { session, data, detach, refs: 0 };
    } catch (err) {
      try { detach?.(); } finally { await data.close(); }
      throw err;
    }
  }

  async function checkpoint(entry) {
    if (!(await ctx.get('sessions').flush(entry.session))) {
      throw Object.assign(Error('No DSH persistence listener'), { code: 'NO_CHECKPOINT' });
    }
  }

  async function release(entry) {
    if (--entry.refs) return;
    key.session = view;
    try {
      // A resident driver settles its own native turn after the last tool.
      const driver = entry.turn?.driver;
      if (driver) {
        driver.finish.resolve();
        await driver.done;
        if (boundary(ctx, entry.session).openTurnStartSeq != null) throw Error('Dot native turn is still open');
      } else if (owns(entry)) {
        entry.session.append('turn/end', { turn: entry.turn.number, reason: { kind: entry.failed ? 'interrupted' : 'completed' } });
      }
      if (entry.turn || entry.detach) await checkpoint(entry);
    } finally {
      mounted = undefined;
      try { entry.detach?.(); } finally { await entry.data?.close(); }
    }
  }

  function owns(entry) {
    const { session, turn } = entry;
    if (!turn || ctx.get('sessions')?.get(id) !== session) return false;
    const agent = ctx.get('agents')?.get(id);
    if (turn.driver ? (agent !== turn.driver.agent || agent.status !== 'running' || turn.driver.cancelled) : !!agent) return false;
    const at = boundary(ctx, session);
    return at.openTurnStartSeq === turn.start && at.lastTurn === turn.number;
  }

  // The resident DSH driver owns its counter. Borrow its pre-step without
  // starting a call to the model, and keep approvals inside its native turn.
  async function borrow(entry, agent, number, signal) {
    if (agent.session !== entry.session || agent.status !== 'idle') throw Error('Dot resident is unavailable');
    const marker = createUserMessage({ source: {kind:'dsh-dot',form:'storage'},
      content: [{type:'text',text:'Dot 本地操作'}] });
    const driver = { agent, marker, accepted: new Set(), start: Promise.withResolvers(), finish: Promise.withResolvers() };
    const turn = entry.turn = { number, driver, durable: false };
    agent.followup(marker);
    driver.done = agent.whenIdle().finally(() => driver.start.resolve(false));
    const cancel = () => driver.start.resolve(false);
    signal?.addEventListener('abort',cancel,{once:true});
    try {
      if (!(await driver.start.promise)) throw Error('Dot resident did not open a turn');
      signal?.throwIfAborted();
      if (!owns(entry)) throw Error('Dot native boundary changed');
    } finally { signal?.removeEventListener('abort',cancel); }
    return turn;
  }

  async function hold(payload) {
    const turn = mounted?.turn, driver = turn?.driver;
    if (!driver || driver.agent !== payload.agent ||
        !payload.messages.some(message => message.id === driver.marker.id && message.source?.form === 'storage' &&
          message.source?.kind === 'dsh-dot')) return;
    const at = boundary(ctx, mounted.session);
    if (payload.turn !== turn.number || at.openTurnStartSeq == null || at.lastTurn !== turn.number ||
        payload.signal.aborted) return;
    turn.start = at.openTurnStartSeq;
    driver.signal = payload.signal;
    // A pending native approval must settle before turn/end. Revoke the
    // operation immediately, but let the last lease finish the audit pair.
    const cancel = () => { driver.cancelled = true; };
    payload.signal.addEventListener('abort',cancel,{once:true});
    driver.start.resolve(true);
    try { await driver.finish.promise; }
    finally { payload.signal.removeEventListener('abort',cancel); }
  }

  function current() {
    if (!ctx.get('sessions')) return !mounted;
    const lease = executing.getStore();
    return !!lease?.turn.durable && lease.entry === mounted && mounted.refs > 0 && lease.turn === mounted.turn && owns(mounted);
  }

  function acquire(tool, signal, retain) {
    return exclusive(async () => {
      await ready;
      active();
      signal?.throwIfAborted();
      const sessions = ctx.get('sessions');
      const entry = mounted ??= await attach(sessions, signal);
      entry.refs++;
      try {
        const { session } = entry;
        active();
        checked(session.header);
        if (sessions.get(id) !== session) throw Error('Dot storage detached');
        signal?.throwIfAborted();
        const agents = ctx.get('agents');
        const agent = agents?.get(id);
        if (agent?.status === 'running' && agent !== entry.turn?.driver?.agent) throw Error('Old Dot agent is running');
        if (tool && !owns(entry)) {
          // Approval events are valid only inside an open turn. Never take
          // ownership of a turn opened by the desktop or another caller.
          const at = boundary(ctx, session);
          if (at.openTurnStartSeq != null) throw Error('Dot storage is in use');
          // Another owner's Session may already be published while its
          // Agent is still being initialized. Only our own writer is cold.
          if (!agent && !entry.detach && agents?.turnBoundaryOf) throw Error('Dot storage owner is not ready');
          ctx.get('permissionPresets')?.pinInitialPermission?.(session);
          if (ctx.get('agents')?.get(id) !== agent || sessions.get(id) !== session) throw Error('Dot storage owner changed');
          // The next event sequence is the identity of the start even if
          // append has no return value. Do not borrow a later projection.
          if (agent) {
            await borrow(entry,agent,at.lastTurn + 1,signal);
          } else {
            const turn = { number: at.lastTurn + 1, start: session.seq, durable: false };
            if (!Number.isSafeInteger(turn.start) || turn.start < 0) throw Error('Missing Dot turn sequence');
            session.append('turn/start', { turn: turn.number });
            entry.turn = turn;
          }
          entry.failed = false;
          await checkpoint(entry);
          entry.turn.durable = true;
          key.session = session;
        }
        if (tool && (!entry.turn?.durable || !owns(entry))) throw Error('Dot storage changed before execution');
        // Native fs observations are keyed by the exact session. Keep them
        // across successive reads and edits of one continuous activity.
        if (retain && !retained) {
          entry.refs++;
          retained = entry;
        }
        return { session, entry, turn: entry.turn, release: () => exclusive(() => release(entry)) };
      } catch (err) {
        entry.failed = true;
        await release(entry);
        throw err;
      }
    });
  }

  function rest() {
    return exclusive(() => {
      const entry = retained;
      retained = undefined;
      if (entry) return release(entry);
    });
  }

  async function execute(fn, signal, { retain = false } = {}) {
    // The standalone tools SDK can also run with no storage plugins installed.
    if (!ctx.get('sessions') && !ctx.get('sessionData') && !ctx.get('sessionPersistence')) return fn(signal);
    const lease = await acquire(true, signal, retain);
    try {
      signal?.throwIfAborted();
      const native = lease.turn?.driver?.signal;
      const combined = native && signal ? AbortSignal.any([signal, native]) : native ?? signal;
      combined?.throwIfAborted();
      return await executing.run(lease, fn, combined);
    } finally { await lease.release(); }
  }
  return { current, execute, rest, hold, driver: () => mounted?.turn?.driver, reminder: () => acquire(false) };
}
