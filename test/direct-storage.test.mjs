import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import { Context } from '@deepseek-ai/cordis';
import { createDirectHost } from '../src/trunk/direct-host.js';

const id = 'session-dot';
const header = { id, cwd: import.meta.dirname, agentPreset: 'dot-chat' };
const signal = () => new AbortController().signal;
const due = { id: 'due', role: 'user', source: { kind: 'schedule' }, content: [{
  type: 'text', text: '[SCHEDULE REMINDER]\nschedule_id_json: "r1"\nreminder_prompt_json: "提醒"',
}] };

// Deliberately reject a same-ID stand-in, a writer shared without a lease, and a
// prefix flush after publication. No host agent or model is installed.
async function setup(t, { external = false, open = false, fail, deliver = async () => {} } = {}) {
  const ctx = new Context(), view = { id, header }, key = { id, session: view };
  const events = [], trace = [], agents = new Map(), gates = [];
  const pause = () => {
    const gate = Promise.withResolvers();
    gates.push(gate);
    return gate;
  };
  const step = name => {
    trace.push(name);
    if (name === fail) throw Error('storage failure: ' + name);
  };
  const makeSession = () => ({
    id, header, get seq() { return events.length; },
    snapshotEvents: () => [...events],
    append(type, data) {
      assert.equal(live, session);
      assert(announced);
      const event = { seq: events.length, type, data };
      events.push(event);
      return event;
    },
  });
  let session = makeSession();
  let live = external ? session : undefined, announced = external, writing = false;
  if (external) {
    session.append('turn/start', { turn: 3 });
    if (!open) session.append('turn/end', { turn: 3, reason: { kind: 'completed' } });
  }
  const sessions = {
    get: target => target === id ? live : undefined,
    prepare(data, options) {
      assert.equal(data.header, header);
      assert.equal(options.mode, 'restore');
      step('prepare');
      return session = makeSession();
    },
    enter(s) {
      assert.equal(live, undefined);
      assert.equal(s, session);
      step('enter');
      live = s;
      return () => { assert.equal(live, s); live = undefined; announced = false; step('detach'); };
    },
    announce(s) { assert.equal(live, s); step('announce'); announced = true; },
    async flush(s) {
      assert.equal(live, s);
      assert(announced);
      step('flush');
      if (events.at(-1)?.type === 'turn/end' && fail === 'final') throw Error('storage failure: final');
      return true;
    },
  };
  const sessionData = {
    async open(target, options) {
      assert.equal(target, id);
      assert.equal(options.mode, 'write');
      assert(!writing);
      step('open');
      writing = true;
      return {
        header,
        async flush() { assert(!announced); step('prefix'); },
        async close() { assert.equal(live, undefined); assert(writing); writing = false; step('close'); },
      };
    },
  };
  ctx.provide('sessions', sessions);
  ctx.provide('sessionData', sessionData);
  ctx.provide('sessionPersistence', { stat: async target => target === id ? { header } : undefined });
  ctx.provide('agents', agents);
  const state = { session: id, set: { r1: 'user:2' }, reminderOwners: { r1: 'user:2' } };
  const host = createDirectHost(ctx, { scope: { key }, herDir: header.cwd, store: { get: k => state[k] },
    deliver, qq: () => ({ selfId: '1', owner: '2' }) });
  t.after(async () => {
    for (const gate of gates) gate.resolve();
    await host.dispose();
    await ctx.fiber.dispose();
  });
  await host.ready;
  const run = (fn, options) => host.execute(() => {
    assert.equal(key.session, session);
    assert.equal(sessions.get(id), session);
    assert(announced);
    assert.equal(session.snapshotEvents().at(-1)?.type, 'turn/start');
    assert.equal(trace.at(-1), 'flush');
    return fn(session);
  }, signal(), options);
  const released = () => {
    assert.equal(key.session, view);
    assert.equal(live, external ? session : undefined);
    assert(!writing);
    assert.equal(agents.size, 0);
  };
  return { ctx, host, run, pause, released, sessions, get session() { return session; }, key, trace, events };
}

test('overlapping native calls share one writer and the last caller releases it', async t => {
  const h = await setup(t);
  const first = h.pause(), second = h.pause();
  const a = h.run(() => first.promise), b = h.run(() => second.promise);
  await tick();
  assert.equal(h.trace.filter(s => s === 'open').length, 1);
  first.resolve(1);
  assert.equal(await a, 1);
  assert.equal(h.key.session, h.session);
  assert.equal(h.sessions.get(id), h.session);
  assert(!h.trace.includes('close'));
  second.resolve(2);
  assert.equal(await b, 2);
  h.released();
  assert.deepEqual(h.trace.filter(s => s !== 'flush'), ['open', 'prepare', 'prefix', 'enter', 'announce', 'detach', 'close']);
  assert(h.trace.lastIndexOf('flush') > h.trace.indexOf('announce'));
  assert(h.trace.lastIndexOf('flush') < h.trace.indexOf('detach'));
  assert.deepEqual(h.events.map(e => [e.type, e.data.turn]), [['turn/start', 1], ['turn/end', 1]]);
});

test('borrowed live session survives a throwing operation and an open turn is refused', async t => {
  const h = await setup(t, { external: true });
  await assert.rejects(h.run(() => { throw Error('operation rejected'); }), /operation rejected/);
  h.released();
  assert.deepEqual(h.events.slice(2).map(e => [e.type, e.data.turn]), [['turn/start', 4], ['turn/end', 4]]);
  assert(!h.trace.some(s => ['open', 'detach', 'close'].includes(s)));
  const busy = await setup(t, { external: true, open: true });
  let started = false;
  await assert.rejects(busy.run(() => { started = true; }));
  assert(!started);
  assert.equal(busy.events.length, 1);
  busy.released();
});

for (const fail of ['prefix', 'flush', 'final']) {
  test('storage ' + fail + ' failure rejects the operation and releases the writer', async t => {
    const h = await setup(t, { fail });
    let started = false;
    await assert.rejects(h.run(() => { started = true; return 'success'; }), /storage failure/);
    assert.equal(started, fail === 'final');
    h.released();
    assert.equal(h.trace.filter(s => s === 'close').length, 1);
  });
}

test('an overlapping reminder keeps the exact session live through scheduler flush', async t => {
  const h = await setup(t, { deliver: () => admitted.promise });
  const admitted = h.pause(), hold = h.pause();
  const call = h.run(() => hold.promise);
  await tick();
  const reminder = await h.ctx.waterfall('schedule/resolve-agent', id, () => assert.fail('old agent'));
  assert.equal(reminder.session, h.session);
  reminder.followup(due);
  hold.resolve();
  await call;
  await tick();
  assert.equal(h.sessions.get(id), reminder.session);
  await h.sessions.flush(reminder.session);
  admitted.resolve();
  await reminder.whenIdle();
  h.released();
  assert.equal(h.trace.filter(s => s === 'open').length, 1);
});

test('a reminder probe without delivery cannot release the writer under a running tool', async t => {
  const h = await setup(t);
  const probe = await h.ctx.waterfall('schedule/resolve-agent', id, () => assert.fail('old agent'));
  const hold = h.pause();
  const operation = h.run(() => hold.promise);
  await probe.whenIdle();
  assert.equal(h.sessions.get(id), probe.session);
  assert.equal(h.key.session, probe.session);
  hold.resolve();
  await operation;
  h.released();
  assert.equal(h.trace.filter(s => s === 'open').length, 1);
});

test('retained calls share the same live session until rest; ordinary calls release immediately', async t => {
  const h = await setup(t);
  const first = await h.run(s => s, { retain: true });
  assert.equal(h.sessions.get(id), first);
  assert.equal(await h.run(s => s, { retain: true }), first);
  assert.equal(h.trace.filter(s => s === 'open').length, 1);
  assert(!h.trace.includes('close'));
  await h.host.rest();
  h.released();
  assert.notEqual(await h.run(s => s), first);
  h.released();
  assert.equal(h.trace.filter(s => s === 'open').length, 2);
  assert.equal(h.trace.filter(s => s === 'close').length, 2);
});

test('a blocked desktop turn can be followed by a new lease while the old operation is still waiting', async t => {
  const h = await setup(t);
  const parked = h.pause(), resume = h.pause();
  const prepare = h.sessions.prepare.bind(h.sessions);
  h.sessions.prepare = (...args) => {
    const session = prepare(...args);
    const append = session.append.bind(session);
    session.append = (...event) => { append(...event); };
    return session;
  };
  let stale = false;
  const old = h.run(async session => {
    assert.equal(h.host.current(), true);
    parked.resolve(session);
    await resume.promise;
    stale = !h.host.current();
  }, { retain: true });
  const session = await parked.promise;
  const turn = h.events.at(-1).data.turn;
  session.append('turn/start', { turn });
  session.append('turn/end', { turn, reason: { kind: 'blocked' } });
  await h.run(async next => {
    assert.equal(next, session);
    assert.equal(h.events.at(-1).data.turn, turn + 1);
    assert.equal(h.host.current(), true);
    resume.resolve();
    await old;
    assert.equal(stale, true);
    assert.equal(h.host.current(), true);
  }, { retain: true });
  await h.host.rest();
  h.released();
  assert.deepEqual(h.events.map(e => [e.type, e.data.turn]), [
    ['turn/start', turn], ['turn/start', turn], ['turn/end', turn],
    ['turn/start', turn + 1], ['turn/end', turn + 1],
  ]);
});

for (const offset of [0, 1]) {
  test('another open turn cannot be borrowed or closed, even with the same number (' + offset + ')', async t => {
    const h = await setup(t);
    const session = await h.run(s => s, { retain: true });
    const turn = h.events.at(-1).data.turn + offset;
    session.append('turn/start', { turn });
    const before = [...h.events];
    let entered = false;
    await assert.rejects(h.run(() => { entered = true; }, { retain: true }));
    assert.equal(entered, false);
    await h.host.rest();
    assert.deepEqual(h.events, before);
    h.released();
  });
}

test('a failed checkpoint after the desktop turn never admits a later call into the uncommitted turn', async t => {
  const h = await setup(t);
  const session = await h.run(s => s, { retain: true });
  const turn = h.events.at(-1).data.turn;
  session.append('turn/start', { turn });
  session.append('turn/end', { turn, reason: { kind: 'blocked' } });
  const flush = h.sessions.flush.bind(h.sessions);
  let first = true;
  h.sessions.flush = async s => {
    if (first) { first = false; throw Error('checkpoint failed'); }
    return flush(s);
  };
  let entered = 0;
  const use = () => h.run(() => { entered++; }, { retain: true });
  await assert.rejects(use(), /checkpoint failed/);
  await assert.rejects(use());
  assert.equal(entered, 0);
  assert.equal(h.events.at(-1).data.turn, turn + 1);
  assert.equal(h.events.at(-1).type, 'turn/start');
  await h.host.rest();
  assert.equal(h.events.at(-1).data.reason.kind, 'interrupted');
  h.released();
});

test('the resident driver owns the turn and cancellation reaches pending work before turn/end', async t => {
  const delivered = [];
  const h = await setup(t, { external: true, deliver: async (event, ticket) => delivered.push(ticket.id) });
  const controller = new AbortController();
  const ready = h.pause(), removed = [];
  let running, marker;
  const agent = {
    session: h.session, status: 'idle',
    inbox: { remove: id => removed.push(id) },
    followup(input) {
      marker = input;
      this.status = 'running';
      this.session.append('turn/start', { turn: 4 });
      running = h.ctx.waterfall('agent/pre-step',
        { agent, turn: 4, messages: [input], signal: controller.signal },
        () => assert.fail('host model must not receive the storage marker')).then(decision => {
        assert.deepEqual(decision, { kind: 'reject' });
        this.session.append('turn/end', { turn: 4, reason: { kind: 'blocked' } });
        this.status = 'idle';
      });
    },
    whenIdle: () => running,
  };
  const agents = h.ctx.get('agents');
  agents.set(id, agent);
  const operation = h.host.execute(async combined => {
    assert(h.host.current());
    ready.resolve();
    await new Promise(resolve => combined.addEventListener('abort', resolve, { once: true }));
    assert.equal(h.host.current(), false);
    assert.equal(h.events.at(-1).type, 'turn/start');
  }, signal(), { retain: true });
  await ready.promise;
  assert.equal(marker.source.kind, 'dsh-dot');
  const message = { id: 'unique', source: { kind: 'user' }, content: [{ type: 'text', text: '先等等' }] };
  h.ctx.emit('agent/inbox/inserted', { agent, message });
  await tick();
  h.ctx.emit('agent/inbox/inserted', { agent, message });
  await tick();
  assert.deepEqual(delivered, ['unique']);
  assert(removed.includes('unique'));
  const disposed = h.host.dispose();
  controller.abort();
  await operation;
  await disposed;
  assert.deepEqual(h.events.slice(2).map(e => [e.type, e.data.turn]), [['turn/start', 4], ['turn/end', 4]]);
  agents.delete(id);
  h.released();
});

test('a desktop agent appearing during attachment is rechecked before any turn is written', async t => {
  const h = await setup(t, { external: true });
  const agents = h.ctx.get('agents');
  const get = h.sessions.get;
  h.sessions.get = target => {
    const session = get(target);
    if (session && !agents.has(id)) agents.set(id, { session, status: 'running' });
    return session;
  };
  await assert.rejects(h.run(() => assert.fail('an external turn may not be used')), /Old Dot agent is running/);
  assert.equal(h.events.length, 2);
  h.sessions.get = get;
  agents.delete(id);
  h.released();
});
