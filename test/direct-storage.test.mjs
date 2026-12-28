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
