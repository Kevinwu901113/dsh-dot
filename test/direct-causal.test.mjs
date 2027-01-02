import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { setTimeout as wait } from 'node:timers/promises';
import { Context } from '@deepseek-ai/cordis';
import { LlmAdapter, LlmRuntime } from '@deepseek-ai/dsh-llm';
import { ToolsService } from '@deepseek-ai/dsh-tools';
import { applyTrunk, defaults } from '../src/trunk/index.js';

const call = (id, name, args = {}) => ({ type: 'tool-call', id, name, arguments: JSON.stringify(args) });
const send = (...bubbles) => call('reply', 'send', { bubbles });
const read = (id, file_path) => call(id, 'read', { file_path });
const quiet = id => call(id, 'quiet');
const text = request => request.messages.flatMap(m => m.content.map(b => b.text ?? '')).join('\n');
const draft = 'PRIVATE-DRAFT';

async function until(check) {
  const deadline = Date.now() + 3000;
  while (!check()) {
    assert(Date.now() < deadline, 'Direct did not settle');
    await wait(2);
  }
}

// Keep the native Direct history, tool executor and channel. Only the model,
// device transport and remote QQ endpoint are test doubles.
async function setup(t, steps) {
  const root = new Context();
  const home = mkdtempSync(join(tmpdir(), 'dot-causal-'));
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  const requests = [], deliveries = [], events = [], work = [], gates = [];
  const gate = () => {
    const hold = Promise.withResolvers();
    gates.push(hold);
    return hold;
  };
  t.after(async () => {
    for (const hold of gates) hold.resolve();
    await root.fiber.dispose();
    if (previous === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  });
  let receive, arriving, begin, runtime;
  const qq = {
    owner: '2', selfId: '1', connected: true,
    onMessage(fn, early) {
      receive = fn;
      arriving = early;
      return () => { receive = arriving = undefined; };
    },
    async send(to, value, images, allowed) {
      if (!allowed()) return { interrupted: true, sent: 0 };
      deliveries.push({ to, value });
      return { sent: 1 };
    },
  };
  const vm = {};
  root.provide('systemPrompt', { tools() {} });
  root.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'local', model: 'fake' }) });
  root.provide('dshQq', qq);
  root.provide('dshComputer', vm);
  root.provide('subprocess', {
    vm,
    spawnInVm() {
      const stdout = new PassThrough(), stderr = new PassThrough(), done = gate();
      work.push({ stdout, finish(exitCode = 0) {
        stdout.end();
        stderr.end();
        done.resolve({ exitCode });
      } });
      return { stdout, stderr, done: done.promise, terminate() {} };
    },
  });
  root.provide('appReady', { onReady(fn) { begin = fn; return () => {}; } });
  await root.plugin(ToolsService);
  await root.plugin(LlmRuntime);
  class Adapter extends LlmAdapter {
    async resolveModel(provider, id) {
      return { provider, id, name: id, defaultMaxTokens: 512, inputModalities: ['text'] };
    }
    async *stream(request) {
      const step = steps[requests.push(request) - 1];
      const result = typeof step === 'function' ? await step() : step;
      if (Array.isArray(result)) {
        for (const [index, block] of result.entries()) yield { type: 'block-end', index, block };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
      } else {
        yield { type: 'text-delta', index: 0, text: result ?? 'Unscheduled request' };
        yield { type: 'finish', reason: { kind: 'stop' } };
      }
    }
  }
  root.llm.registerAdapter(['local'], new Adapter());
  await root.inject(['tools', 'llm', 'agentDefaultModel'], ctx => {
    ctx.tools.setRoot({ include: () => () => {}, getAll: () => [], get: () => undefined });
    runtime = applyTrunk(ctx, { ...defaults, home, direct: true, herEffort: 'off' }, {
      logger: { info() {}, warn() {} },
      deps: { createMemory: () => ({ tools: () => ({ tools: [] }) }), quietMs: 1, sleep: async () => {},
        audit: type => events.push(type) },
    }).direct;
  });
  writeFileSync(join(home, 'her', 'ticket.txt'), '取票地点是北门。');
  root.provide('fs', {
    async resolve(name, { cwd }) { return join(cwd, name); },
    processPath: path => path,
    async stat(path) {
      const { dev, ino, size, mtimeNs, ctimeNs } = lstatSync(path, { bigint: true });
      return { type: 'file', size: Number(size), version: [dev, ino, size, mtimeNs, ctimeNs].join(':') };
    },
    async readText(path, signal) {
      signal.throwIfAborted();
      return readFileSync(path, 'utf8');
    },
  });
  t.after(root.on('tools/pre-execute', async (exec, next) =>
    exec.callId === 'check' ? { kind: 'deny', reason: '没有脚本读取权限' } : next(), { global: true }));
  await begin();
  const hear = (value, extra = {}) => {
    const message = { kind: 'private', owner: true, userId: qq.owner, text: value, ...extra };
    arriving(message);
    receive(message);
  };
  const history = () => JSON.parse(readFileSync(join(home, 'dsh-dot-direct.json'), 'utf8'));
  return { runtime, requests, events, work, deliveries, qq, hear, history };
}

const start = [read('ticket', 'ticket.txt'), call('show', 'bash', { command: 'bash show-times.sh' })];
const follow = [read('check', 'show-times.sh')];
const chat = '你喜欢坐前排还是后排？';
const answer = '北门取票，18:41开场，20:27散场。一起看我会选后排。';

test('acknowledged speech is not repeated after a crossed receipt', async t => {
  const remark = '我喜欢后排。';
  const steps = [start, [call('chat', 'send', { bubbles: [remark] })], '内部备忘', [send(remark, answer)], [quiet('done')]];
  const h = await setup(t, steps);
  h.hear('查一下电影的开场散场时间和取票地点。');
  await until(() => h.work.length === 1);
  h.hear(chat);
  await until(() => h.requests.length === 3 && !h.runtime.snapshot().thinking &&
    h.runtime.snapshot().inFlight === 1);
  h.work[0].stdout.write('开场时间 18:41\n散场时间 20:27\n');
  h.work[0].finish();
  await until(() => !h.runtime.busy);
  assert.equal(h.runtime.snapshot().error, null);
  assert.deepEqual(h.deliveries.map(m => m.value), [remark, answer]);
  assert.equal(h.events.filter(e => e === 'direct-send-suffix').length, 1);
  assert.equal(h.work.length, 1);
});

for (const change of ['group', 'account']) {
  test('a crossed receipt cannot reopen private delivery after a ' + change + ' change', async t => {
    const h = await setup(t, [start, follow, '内部备忘', draft, draft, draft]);
    h.hear('核对取票单和场次。');
    await until(() => h.work.length === 1);
    h.hear(chat);
    await until(() => h.requests.length === 3 && !h.runtime.snapshot().thinking);
    if (change === 'account') {
      h.qq.owner = '3';
      h.hear('新账号。');
    } else {
      h.hear('群里的新话题。', { kind: 'group', groupId: '7', owner: false, userId: '4' });
    }
    await until(() => h.requests.length >= 4 && !h.runtime.snapshot().thinking);
    h.work[0].stdout.write('开场时间 18:41\n散场时间 20:27\n');
    h.work[0].finish();
    await until(() => !h.runtime.busy);
    assert.equal(h.runtime.snapshot().error, null);
    assert.equal(h.events.includes('direct-expression'), false);
    assert.deepEqual(h.deliveries, []);
    assert.doesNotMatch(text(h.requests[3]), /北门|18:41|20:27/);
  });
}

for (const [name, input, decision, choice, expected] of [
  ['chat', chat, follow, send(answer), [answer]],
  ['fresh silence', '退票了，不用发了。', follow, quiet('end'), []],
  ['withdrawn', '退票了，不用发了。', [quiet('stop')], undefined, []],
  ['no continuation', '我自己查了。', '已经处理', undefined, []],
  ['recipient changed', chat, follow, call('reply', 'send', { to: 'user:3', bubbles: [answer] }), []],
  ['failed process', chat, follow, undefined, []],
  ['sensitive input', '密码已经重置。', follow, undefined, []],
]) {
  test('crossed tool results respect the latest private decision: ' + name, async t => {
    const steps = [start, decision, ...(decision === follow ? ['内部备忘'] : []),
      draft, ...(choice ? [[choice]] : [])];
    const h = await setup(t, steps);
    h.hear('查一下电影的开场散场时间和取票地点。');
    await until(() => h.work.length === 1);
    h.hear(input);
    await until(() => h.requests.length === (decision === follow ? 3 : 2) && !h.runtime.snapshot().thinking &&
      h.runtime.snapshot().inFlight === 1);
    h.work[0].stdout.write('开场时间 18:41\n散场时间 20:27\n');
    h.work[0].finish(name === 'failed process' ? 1 : 0);
    await until(() => !h.runtime.busy);
    assert.equal(h.runtime.snapshot().error, null);
    assert.equal(h.requests.length, steps.length);
    assert.equal(h.work.length, 1);
    assert.equal(h.events.filter(e => e === 'direct-expression').length, choice ? 1 : 0);
    assert.deepEqual(h.deliveries, expected.map(value => ({ to: 'user:2', value })));
    const rows = Object.values(h.history().accounts).flat();
    assert.equal(rows.filter(row => row.returns?.some(r => r.toolCallId === 'show')).length, 1);
    assert.doesNotMatch(JSON.stringify([h.requests, rows, h.deliveries]), /PRIVATE-DRAFT/);
    if (choice) {
      const [first, second] = h.requests.slice(-2);
      assert.deepEqual(second.messages, first.messages);
      assert.deepEqual(second.tools.map(c => c.name).sort(), ['quiet', 'send']);
      assert(text(second).includes(input));
      assert.match(text(second), /北门/);
      assert.match(text(second), /20:27/);
    }
  });
}
