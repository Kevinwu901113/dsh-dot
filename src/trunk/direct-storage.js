import { AsyncLocalStorage } from 'node:async_hooks';

// DSH checkpoints tools against the object registered with SessionStore.
// Only a storage handle is needed. No Agent, driver or model is started here.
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
    mounted = undefined;
    key.session = view;
    try {
      // End only the native turn opened by this writer. A desktop turn
      // may have superseded it, including another start with the same number.
      if (owns(entry)) {
        entry.session.append('turn/end', { turn: entry.turn.number, reason: { kind: entry.failed ? 'interrupted' : 'completed' } });
      }
      if (entry.turn || entry.detach) await checkpoint(entry);
    } finally {
      try { entry.detach?.(); } finally { await entry.data?.close(); }
    }
  }

  function owns(entry) {
    const { session, turn } = entry;
    if (!turn || ctx.get('sessions')?.get(id) !== session || ctx.get('agents')?.get(id)?.status === 'running') return false;
    const at = boundary(ctx, session);
    return at.openTurnStartSeq === turn.start && at.lastTurn === turn.number;
  }

  function current() {
    if (!ctx.get('sessions')) return !mounted;
    const lease = executing.getStore();
    return !!lease?.turn.durable && lease.entry === mounted && lease.turn === mounted.turn && owns(mounted);
  }

  function acquire(tool, signal, retain) {
    return exclusive(async () => {
      await ready;
      active();
      signal?.throwIfAborted();
      const sessions = ctx.get('sessions');
      if (ctx.get('agents')?.get(id)?.status === 'running') throw Error('Old Dot agent is running');
      const entry = mounted ??= await attach(sessions, signal);
      entry.refs++;
      try {
        const { session } = entry;
        active();
        checked(session.header);
        if (sessions.get(id) !== session) throw Error('Dot storage detached');
        if (tool && !owns(entry)) {
          // Approval events are valid only inside an open turn. Never take
          // ownership of a turn opened by the desktop or another caller.
          const at = boundary(ctx, session);
          if (at.openTurnStartSeq != null) throw Error('Dot storage is in use');
          ctx.get('permissionPresets')?.pinInitialPermission?.(session);
          // The next event sequence is the identity of the start even if
          // append has no return value. Do not borrow a later projection.
          const turn = { number: at.lastTurn + 1, start: session.seq, durable: false };
          if (!Number.isSafeInteger(turn.start) || turn.start < 0) throw Error('Missing Dot turn sequence');
          session.append('turn/start', { turn: turn.number });
          entry.turn = turn;
          entry.failed = false;
          await checkpoint(entry);
          turn.durable = true;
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
    if (!ctx.get('sessions') && !ctx.get('sessionData') && !ctx.get('sessionPersistence')) return fn();
    const lease = await acquire(true, signal, retain);
    try {
      signal?.throwIfAborted();
      return await executing.run(lease, fn);
    } finally { await lease.release(); }
  }
  return { current, execute, rest, reminder: () => acquire(false) };
}
