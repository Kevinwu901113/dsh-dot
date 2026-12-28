import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import { ToolsService } from '@deepseek-ai/dsh-tools';
import { createDirectTools } from '../src/trunk/direct-tools.js';
import { createDirectHost } from '../src/trunk/direct-host.js';
import { configure } from '../src/prompts.js';

configure({ home: import.meta.dirname });
const message = (id, kind = 'user', text = '你好') =>
  ({ id, role: 'user', source: { kind }, content: [{ type: 'text', text }] });
const due = () => message('due', 'schedule', '[SCHEDULE REMINDER]\nschedule_id_json: "r1"\nreminder_prompt_json: "提醒"');

async function setup(t, { legacy = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'direct-host-'));
  const id = 'session-dot';
  const root = new Context();
  root.provide('systemPrompt', { tools() {} });
  await root.plugin(ToolsService);
  const state = { ...(legacy ? { session: id } : { directId: id }), set: { r1: 'user:10001' },
    reminderOwners: { r1: 'user:10001' } };
  const qq = { owner: '10001' }, calls = [], received = [], file = new Map();
  const header = { id, cwd: dir, agentPreset: 'dot-chat' };
  const stored = new Map(legacy ? [[id, { header }]] : []);
  const live = new Map(), agents = new Map();
  const data = header => ({ header, async flush() { calls.push('flush'); }, async close() { calls.push('close'); } });
  const tasks = new Map(['own', 'foreign'].map(name => [name, { id: name, updatedAt: 'v1',
    target: { kind: 'session', sessionId: name === 'own' ? id : 'other' } }]));
  const service = {
    agents,
    sessionPersistence: { stat: async key => stored.get(key) },
    sessionData: {
      async open(key) { calls.push('open'); return data(stored.get(key).header); },
      async create(key, meta) {
        assert.equal(stored.has(key), false);
        calls.push('create');
        stored.set(key, { header: { id: key, ...meta } });
        return data(stored.get(key).header);
      },
    },
    sessions: {
      get: key => live.get(key),
      prepare: d => ({ header: d.header, id: d.header.id }),
      enter(session) { live.set(session.id, session); return () => live.delete(session.id); },
      announce() {},
      async flush(session) {
        assert.equal(live.get(session.id), session);
        return true;
      },
    },
    schedule: {
      async create(args, actor) {
        assert.equal(actor, id);
        assert.equal(stored.has(id), true);
        return { id: 'new', ...args };
      },
      async list() { return { items: [...tasks.values()], total: tasks.size }; },
      async view({ id }) { return tasks.get(id); },
      async edit(args, actor) {
        assert.equal(actor, id);
        calls.push(args);
        return { id: args.id };
      },
    },
    fs: {
      resolve: async (name, options) => resolve(options.cwd, name),
      processPath: name => name,
      async stat(name) { return file.has(name) ? { type: 'file', size: file.get(name).length, version: '1' } : undefined; },
      async readText(name) { return file.get(name); },
      async writeText(name, text) { file.set(name, text); return { version: '2' }; },
      async editText(name, { oldString, newString }) {
        file.set(name, file.get(name).replace(oldString, newString));
        return { version: '3' };
      },
    },
  };
  for (const [name, value] of Object.entries(service)) root.provide(name, value);
  let direct, host, ctx;
  await root.inject(['tools'], c => {
    ctx = c;
    c.tools.setRoot({ include: () => () => {}, get: () => undefined, getAll: () => [] });
    direct = createDirectTools(c, { herDir: dir, id });
    host = createDirectHost(c, { scope: direct.scope, herDir: dir, store: { get: k => state[k] },
      deliver: async (event, ticket) => { received.push({ event, ticket }); }, qq: () => qq });
  });
  t.after(async () => {
    await host.dispose();
    await direct.dispose();
    await root.fiber.dispose();
    rmSync(dir, { recursive: true, force: true });
  });
  await host.ready;
  const run = async (name, args) => {
    const { results } = await direct.execute({ calls: [{ id: name, name, type: 'tool-call', arguments: JSON.stringify(args) }],
      signal: new AbortController().signal });
    return results[0].result;
  };
  return { ctx, host, id, header, calls, live, agents, received, state, qq, run, dir, direct, service };
}

test('scoped file actions keep the real root, reject outside paths, and never create an anchor', async t => {
  const { ctx, run, dir, calls } = await setup(t, { legacy: false });
  assert.equal(ctx.tools.get('read'), undefined);
  assert.equal((await run('write', { file_path: 'note', content: '甲\n乙' })).isError, false);
  assert.equal((await run('edit', { file_path: 'note', old_string: '乙', new_string: '丙' })).isError, false);
  const read = await run('read', { file_path: 'note', offset: 2 });
  assert.match(read.content[0].text, /2\t丙/);
  symlinkSync(tmpdir(), join(dir, 'outside'));
  assert.equal((await run('read', { file_path: 'outside/secret' })).isError, true);
  assert.equal((await run('write', { file_path: '../other', content: 'a' })).isError, true);
  assert.deepEqual(calls, []);
});

test('the first calendar write alone creates the passive anchor; other sessions are hidden and immutable', async t => {
  const { calls, run, state } = await setup(t, { legacy: false });
  const list = await run('schedule_list', {});
  assert.deepEqual(list.value.items.map(x => x.id), ['own']);
  assert.equal((await run('schedule_view', { id: 'foreign' })).isError, true);
  assert.equal((await run('schedule_edit', { id: 'foreign', action: 'delete' })).isError, true);
  assert.deepEqual(calls, []);
  const req = { title: '提醒', prompt: '看看', rrule: 'FREQ=DAILY', target: 'this_session' };
  assert.equal((await run('schedule_create', { ...req, target: 'new' })).isError, true);
  assert.equal((await run('schedule_create', req)).isError, false);
  assert.equal((await run('schedule_create', req)).isError, false);
  assert.equal(state.session, undefined);
  assert.deepEqual(calls, ['create', 'flush', 'close']);
  await run('schedule_edit', { id: 'own', action: 'update', active: false });
  assert.deepEqual(calls.at(-1), { id: 'own', action: 'update', expectedUpdatedAt: 'v1', patch: { active: false } });
});

test('calendar resolves only this address, flushes its cold writer and releases it; rebinding never redirects', async t => {
  const { ctx, id, live, service, received, qq, calls } = await setup(t);
  const route = target => ctx.waterfall('schedule/resolve-agent', target, () => 'other');
  assert.equal(await route('other'), 'other');
  const probe = await route(id);
  assert.deepEqual(probe.inbox.nextTurn, []);
  await probe.whenIdle();
  assert.equal(live.size, 0);
  const delivery = await route(id);
  delivery.followup(due());
  assert.equal(await service.sessions.flush(delivery.session), true);
  await delivery.whenIdle();
  assert.equal(received[0].event.replyTo, 'user:10001');
  assert.equal(received[0].event.speaker, 'user:10001');
  assert.equal(live.size, 0);
  qq.owner = '10002';
  const next = await route(id);
  next.followup(due());
  await next.whenIdle();
  assert.equal(received[1].event.replyTo, '');
  assert.equal(received[1].event.speaker, 'user:10001');
  assert.doesNotMatch(received[1].event.text, /来处|：提醒/);
  assert.equal(calls.filter(x => x === 'close').length, 3);
});

test('fresh host input only, no replay, no second model, no spillover to other sessions', async t => {
  const { ctx, id, header, received, agents, qq } = await setup(t);
  const agent = { session: { id, header } };
  const intercept = (messages, caller = agent) => ctx.waterfall('agent/pre-step',
    { agent: caller, messages, signal: new AbortController().signal }, () => ({ kind: 'enter' }));
  const old = message('old'), user = message('new');
  agents.set(id, agent);
  ctx.emit('agent/inbox/inserted', { agent, message: user });
  assert.deepEqual(await intercept([old, user, due()]), { kind: 'reject' });
  assert.deepEqual(await intercept([user]), { kind: 'reject' });
  assert.equal(received.length, 1);
  assert.equal(received[0].event.place, 'dsh');
  assert.equal(received[0].event.replyTo, 'owner');
  const discarded = message('dropped');
  ctx.emit('agent/inbox/inserted', { agent, message: discarded });
  ctx.emit('agent/inbox/discarded', { agent, message: discarded });
  await intercept([discarded]);
  assert.equal(received.length, 1);
  const rebound = message('rebound');
  ctx.emit('agent/inbox/inserted', { agent, message: rebound });
  qq.owner = '10002';
  await intercept([rebound]);
  assert.equal(received.length, 1);
  assert.deepEqual(await intercept([user], { session: { id: 'other' } }), { kind: 'enter' });
  assert.throws(() => ctx.waterfall('llm/stream', { sessionId: id }, () => 'run'), /旧会话/);
  assert.equal(ctx.waterfall('llm/stream', { sessionId: 'other' }, () => 'run'), 'run');
});
