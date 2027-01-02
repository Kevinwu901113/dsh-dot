import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as tick } from 'node:timers/promises';
import { Context } from '@deepseek-ai/cordis';
import { LlmAdapter, LlmRuntime } from '@deepseek-ai/dsh-llm';
import { ToolsService } from '@deepseek-ai/dsh-tools';
import { registerLands } from '../src/lands.js';
import { applyTrunk, defaults } from '../src/trunk/index.js';

const hidden = Symbol('probe');
const sample = 'LOCAL-ONLY-SAMPLE';
const call = (id, name = 'browser_look') => ({ type: 'tool-call', id, name, arguments: '{}' });
const group = { kind: 'group', groupId: '7', userId: '4', owner: false };

async function setup(t, steps, reuse) {
  const home = reuse ?? mkdtempSync(join(tmpdir(), 'dot-samples-'));
  const prev = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  const root = new Context();
  const requests = [], seen = [], audit = [];
  let receive, early, runtime;
  const qq = {
    selfId: '1', owner: '2', connected: true,
    onMessage(fn, arriving) { receive = fn; early = arriving; return () => {}; },
  };
  t.after(async () => {
    await root.fiber.dispose();
    if (prev === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = prev;
    if (!reuse) rmSync(home, { recursive: true, force: true });
  });
  root.provide('dshQq', qq);
  root.provide('systemPrompt', { tools() {} });
  root.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'local', model: 'fake' }) });
  await root.plugin(ToolsService);
  await root.plugin(LlmRuntime);
  class Adapter extends LlmAdapter {
    async resolveModel(provider, id) {
      return { provider, id, name: id, defaultMaxTokens: 512, inputModalities: ['text'] };
    }
    async *stream(request) {
      const block = steps[requests.push(request) - 1];
      if (block) yield { type: 'block-end', index: 0, block };
      yield { type: 'finish', reason: { kind: block ? 'tool-calls' : 'stop' } };
    }
  }
  root.llm.registerAdapter(['local'], new Adapter());
  await root.inject(['tools', 'llm', 'agentDefaultModel'], ctx => {
    ctx.tools.setRoot({ include: () => () => {}, getAll: () => [], get: () => undefined });
    for (const name of ['browser_look', 'phone_look']) {
      t.after(registerLands(name, () => null));
      ctx.tools.register({
        name, description: 'Local device fixture', parameters: { type: 'object', properties: {} },
        output: { schema: { type: 'object' }, render: (_a, value) => [{ type: 'text', text: value.text }] },
        async execute(_args, exec) {
          const map = exec.dotSamples;
          seen.push({ map, previous: map?.get(hidden) });
          map?.set(hidden, sample);
          return { text: 'observed' };
        },
      });
    }
    runtime = applyTrunk(ctx, { ...defaults, home, direct: true, herEffort: 'off' }, {
      logger: { info() {}, warn() {} },
      deps: { createMemory: () => ({ tools: () => ({ tools: [] }) }), quietMs: 1,
        sleep: async () => {}, audit: (type, data) => audit.push({ type, data }) },
    }).direct;
  });
  await runtime.ready;
  const idle = async count => {
    const deadline = Date.now() + 2500;
    while (runtime.busy || requests.length < count) {
      assert(Date.now() < deadline, 'Direct did not settle');
      await tick();
    }
    assert.equal(runtime.snapshot().error, null);
    assert.equal(requests.length, count);
    assert.equal(runtime.scope(), undefined);
  };
  const hear = async (extra = {}) => {
    const message = { kind: 'private', owner: true, userId: qq.owner, text: '查一下', ...extra };
    const count = requests.length;
    early(message);
    receive(message);
    await idle(count + 2);
  };
  return { home, qq, seen, requests, audit, runtime, hear, idle, early };
}

test('one private comparison survives a settled turn and stays out of model input, history and audit', async t => {
  const h = await setup(t, [call('a'), null, call('b', 'phone_look'), null, call('c')]);
  await h.hear();
  await h.hear();
  await h.hear();
  const [a, b, c] = h.seen;
  assert(a.map instanceof Map);
  assert.equal(a.previous, undefined);
  assert.equal(b.map, a.map);
  assert.equal(c.map, a.map);
  assert.equal(b.previous, sample);
  assert.equal(c.previous, sample);
  assert.deepEqual(h.requests[0].tools, h.requests[2].tools);
  assert.deepEqual(h.requests[2].tools, h.requests[4].tools);
  assert.doesNotMatch(JSON.stringify([h.requests, h.audit]), /LOCAL-ONLY-SAMPLE/);
  assert.doesNotMatch(readFileSync(join(h.home, 'dsh-dot-direct.json'), 'utf8'), /LOCAL-ONLY-SAMPLE/);
  await h.runtime.stop();
  assert.equal(a.map.size, 0);
  const fresh = await setup(t, [call('d')], h.home);
  await fresh.hear();
  assert.notEqual(fresh.seen[0].map, a.map);
  assert.equal(fresh.seen[0].previous, undefined);
});

for (const [name, fields] of [
  ['group', group], ['owner in group', { ...group, userId: '2', owner: true }],
  ['stranger', { owner: false, userId: '4' }], ['uncertain recipient', { images: [{}] }],
]) {
  test('a ' + name + ' cannot compare or leave an earlier sample available to the owner', async t => {
    const h = await setup(t, [call('a'), null, call('b'), null, call('c')]);
    await h.hear();
    await h.hear(fields);
    await h.hear();
    const [a, b, c] = h.seen;
    assert.equal(b.map, undefined);
    assert.equal(a.map.size, 0);
    assert.notEqual(c.map, a.map);
    assert.equal(c.previous, undefined);
    assert(c.map instanceof Map);
  });
}

for (const key of ['owner', 'selfId']) {
  test('switching ' + key + ' and returning does not revive either comparison', async t => {
    const h = await setup(t, [call('a'), null, call('b'), null, call('c')]);
    await h.hear();
    const initial = h.qq[key];
    h.qq[key] = '9';
    await h.hear();
    h.qq[key] = initial;
    await h.hear();
    assert.equal(new Set(h.seen.map(s => s.map)).size, 3);
    assert(h.seen.every(s => s.previous === undefined));
    assert(h.seen.slice(0, 2).every(s => s.map.size === 0));
  });
}

test('an early group arrival revokes the old map before the batch is admitted', async t => {
  const h = await setup(t, [call('a')]);
  await h.hear();
  h.early({ ...group, text: '尚未入站' });
  assert.equal(h.seen[0].map.size, 0);
});

// Model the event emitted by flushNotices after the earlier turn settles.
// A device call on the notice itself must never receive the owner's map.
for (const [name, address, changed, preserve] of [
  ['automatic', {}, undefined, true],
  ['explicitly unaddressed', { replyTo: '' }, undefined, true],
  ['addressed to the owner', { replyTo: 'owner' }, undefined, false],
  ['addressed to a group', { replyTo: 'group:7' }, undefined, false],
  ['after changing the owner', {}, 'owner', false],
  ['after changing the bot', {}, 'selfId', false],
]) {
  test('a phone notice ' + name + ' cannot borrow a private comparison', async t => {
    const h = await setup(t, [call('prior'), null, call('notice', 'phone_look'), null, call('again')]);
    await h.hear();
    const prior = h.seen[0].map;
    assert.equal(prior.get(hidden), sample);
    const original = h.qq[changed];
    if (changed) h.qq[changed] = '9';
    await h.runtime.deliver({ kind: 'notice', label: '手机通知', text: '日历更新', ...address });
    await h.idle(4);
    const notice = h.requests[2].messages.find(m => m.role === 'user' &&
      m.content.some(b => b.text?.includes('日历更新')));
    assert.equal(notice.source.replyTo, address.replyTo ?? '');
    assert.equal(notice.source.place, '');
    assert.equal(h.seen[1].map, undefined);
    assert.equal(h.seen[1].previous, undefined);
    assert.equal(prior.get(hidden), preserve ? sample : undefined);
    if (changed) h.qq[changed] = original;
    await h.hear();
    assert.equal(h.seen.length, 3);
    const resumed = h.seen[2];
    assert(resumed.map instanceof Map);
    assert.equal(resumed.map === prior, preserve);
    assert.equal(resumed.previous, preserve ? sample : undefined);
    assert.doesNotMatch(JSON.stringify([h.requests, h.audit]), /LOCAL-ONLY-SAMPLE/);
    assert.doesNotMatch(readFileSync(join(h.home, 'dsh-dot-direct.json'), 'utf8'), /LOCAL-ONLY-SAMPLE/);
  });
}
