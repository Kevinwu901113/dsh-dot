import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { setTimeout as wait } from 'node:timers/promises';
import { Context } from '@deepseek-ai/cordis';
import { LlmAdapter, LlmRuntime } from '@deepseek-ai/dsh-llm';
import { ToolsService } from '@deepseek-ai/dsh-tools';
import { applyTrunk, defaults } from '../src/trunk/index.js';

const call = (id, name, args = {}) => ({ type: 'tool-call', id, name, arguments: JSON.stringify(args) });
const send = (id, ...bubbles) => call(id, 'send', { bubbles });
const quiet = id => call(id, 'quiet');
const read = id => call(id, 'bash', { command: 'cat notice.txt' });
const kill = (id, target) => call(id, 'job_kill', { callId: target });
const text = message => message.content.map(b => b.text ?? '').join('');
const visible = request => request.messages.map(text).join('\n');

async function until(check, label) {
  const deadline = Date.now() + 2500;
  while (!check()) {
    assert(Date.now() < deadline, label);
    await wait(2);
  }
}

// Exercise the actual trunk, channel, LLM adapter registration, scoped tool executor and
// on-disk history. Only the provider, QQ endpoint and VM transport are local test doubles.
async function setup(t, steps, { delayed = false, quietMs = 1, reuse } = {}) {
  const home = reuse ?? mkdtempSync(join(tmpdir(), 'dot-direct-'));
  const prev = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  const root = new Context();
  const requests = [], peer = [], attempts = [], observed = [], events = [], device = [];
  const releases = [];
  const hold = () => {
    const gate = Promise.withResolvers();
    releases.push(gate.resolve);
    return gate;
  };
  t.after(async () => {
    for (const release of releases) release();
    await root.fiber.dispose();
    if (prev === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = prev;
    if (!reuse) rmSync(home, { recursive: true, force: true });
  });
  let receive, early, begin, trunk;
  const qq = {
    owner: '2', selfId: '1', connected: true,
    onMessage(fn, arriving) {
      receive = fn;
      early = arriving;
      return () => { receive = early = undefined; };
    },
    async send(to, value, images, allowed) {
      if (!allowed()) return { interrupted: true, sent: 0 };
      attempts.push({ to, value });
      if (qq.onSend) return qq.onSend(to, value);
      peer.push({ to, value });
      return { sent: 1 };
    },
  };
  const vm = {};
  const subprocess = {
    vm,
    spawnInVm(options) {
      const stdout = new PassThrough(), stderr = new PassThrough(), done = hold();
      const job = { options, stdout, stops: 0, exited: false, finish: (result = { exitCode: 0 }) => {
        stdout.end();
        stderr.end();
        job.exited = true;
        done.resolve(result);
      } };
      device.push(job);
      return { stdout, stderr, done: done.promise, terminate: () => { job.stops++; } };
    },
  };
  const box = { observe: e => observed.push(e), tools: () => ({ tools: [] }) };
  root.provide('systemPrompt', { tools() {} });
  root.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'local', model: 'fake' }) });
  root.provide('dshQq', qq);
  root.provide('dshComputer', vm);
  root.provide('subprocess', subprocess);
  if (delayed) root.provide('appReady', { onReady(fn) { begin = fn; return () => { begin = undefined; }; } });
  await root.plugin(ToolsService);
  await root.plugin(LlmRuntime);
  class Adapter extends LlmAdapter {
    async resolveModel(provider, id) {
      return { provider, id, name: id, defaultMaxTokens: 512, inputModalities: ['text'] };
    }
    async *stream(request) {
      const step = steps[requests.push(request) - 1];
      if (typeof step === 'function') yield* step(request);
      else if (Array.isArray(step)) {
        for (const [index, block] of step.entries()) yield { type: 'block-end', index, block };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
      } else {
        yield { type: 'text-delta', index: 0, text: step ?? '意外的额外判断' };
        yield { type: 'finish', reason: { kind: 'stop' } };
      }
    }
  }
  root.llm.registerAdapter(['local'], new Adapter());
  await root.inject(['tools', 'llm', 'agentDefaultModel'], ctx => {
    ctx.tools.setRoot({ include: () => () => {}, getAll: () => [], get: () => undefined });
    trunk = applyTrunk(ctx, { ...defaults, home, direct: true, herEffort: 'off' }, {
      logger: { info() {}, warn() {} },
      deps: { createMemory: () => box, quietMs, sleep: async () => {}, audit: (type, data) => events.push({ type, data }) },
    });
  });
  const runtime = trunk.direct;
  const hear = value => {
    const message = { kind: 'private', owner: true, userId: qq.owner, text: value };
    early(message);
    receive(message);
  };
  const idle = async count => {
    await until(() => requests.length >= count && !runtime.busy, 'trunk failed to settle');
    assert.equal(requests.length, count);
    assert.equal(runtime.snapshot().error, null);
  };
  if (!delayed) await runtime.ready;
  return {
    home, root, runtime, qq, peer, attempts, requests, observed, events, device, box, hold, hear, idle,
    start: () => begin(), listening: () => !!receive,
    history: () => JSON.parse(readFileSync(join(home, 'dsh-dot-direct.json'), 'utf8')),
  };
}

test('applyTrunk queues input until ready and lets the next decision follow an acknowledged send', async t => {
  const h = await setup(t, [[send('s', '收到')], [read('r')], [send('e', '在东门')], '内部想法'], { delayed: true });
  h.hear('先回复，再查地点');
  await wait(15);
  assert.equal(h.requests.length, 0);
  assert.equal(h.runtime.snapshot().ready, false);
  await h.start();
  await until(() => h.device.length === 1, 'device not started');
  assert.deepEqual(h.peer, [{ to: 'user:2', value: '收到' }]);
  const schema = h.requests[0].tools.find(tool => tool.name === 'send');
  assert(!JSON.stringify(schema).includes('end_turn'));
  assert(!h.requests[0].tools.some(tool => ['hand', 'interrupt_agent'].includes(tool.name)));
  assert.equal(h.requests[1].messages.at(-1).toolCallId, 's');
  h.device[0].stdout.write('集合地点：东门');
  h.device[0].finish();
  await h.idle(4);
  assert.match(visible(h.requests[2]), /集合地点：东门/);
  assert.deepEqual(h.peer.map(m => m.value), ['收到', '在东门']);
  assert(!JSON.stringify(h.history()).includes('内部想法'));
  assert.equal(h.observed.filter(e => e.kind === 'said').length, 2);
});

test('a correction supersedes an unfinished stream, even if its old tool block arrives first', async t => {
  let gate;
  const h = await setup(t, [async function* () {
    yield { type: 'block-end', index: 0, block: send('old', '过期答复') };
    await gate.promise;
    yield { type: 'finish', reason: { kind: 'tool-calls' } };
  }, [send('new', '改口后的答复')], [quiet('q')]]);
  gate = h.hold();
  h.hear('查一下');
  await until(() => h.requests.length === 1, 'first request absent');
  h.hear('还没查就别查了');
  assert.equal(h.requests[0].signal.aborted, true);
  await until(() => h.requests.length >= 2, 'correction waited for cancelled stream');
  gate.resolve();
  await h.idle(3);
  assert.match(visible(h.requests[1]), /还没查就别查了/);
  assert(!JSON.stringify(h.history()).includes('过期答复'));
  assert.deepEqual(h.peer.map(m => m.value), ['改口后的答复']);
  assert.equal(h.runtime.snapshot().stale, 1);
});

for (const outcome of ['schema', 'refused', 'unknown']) {
  test(outcome + ' send failure cannot release the next action in its batch', async t => {
    const proposed = outcome === 'schema' ? call('s', 'send', { bubbles: ['收到'], end_turn: true }) : send('s', '收到');
    const h = await setup(t, [[proposed, read('r')], [quiet('q')]]);
    h.qq.onSend = () => {
      if (outcome === 'unknown') throw Object.assign(new Error('lost acknowledgement'), { sent: true });
      return { sent: 0, note: '收件端拒收' };
    };
    h.hear('先确认，再读');
    await h.idle(2);
    assert.equal(h.attempts.length, outcome === 'schema' ? 0 : 1);
    assert.equal(h.peer.length, 0);
    assert.equal(h.device.length, 0);
    assert.equal(h.runtime.snapshot().confirmed, 0);
    assert.deepEqual(h.requests[1].messages.slice(-2).map(m => m.toolCallId), ['s', 'r']);
    assert.equal(h.requests[1].messages.at(-1).isError, true);
    assert.match(text(h.requests[1].messages.at(-1)), /前一条发送尚未完整确认/);
  });
}

test('an interruption after the first bubble suppresses unsent bubbles and the dependent device call', async t => {
  const h = await setup(t, [[send('s', '第一句', '第二句'), read('r')], [quiet('q')]]);
  h.qq.onSend = (to, value) => {
    h.peer.push({ to, value });
    h.hear('后面的都不用了');
    return { sent: 1 };
  };
  h.hear('两句之后再查');
  await h.idle(2);
  assert.deepEqual(h.peer.map(m => m.value), ['第一句']);
  assert.equal(h.device.length, 0);
  assert.equal(h.runtime.snapshot().confirmed, 1);
  assert.match(visible(h.requests[1]), /后面的都不用了/);
  assert.match(visible(h.requests[1]), /第一句/);
  assert.equal(h.observed.filter(e => e.kind === 'said')[0].text, '第一句');
});

test('a partial VM observation permits speech, but not a second device call or a stored replay', async t => {
  const h = await setup(t, [[read('r')], [read('busy')], [send('s', '正在看')], [quiet('q')], [quiet('end')]]);
  h.hear('查通知');
  await until(() => h.device.length === 1, 'read not started');
  h.device[0].stdout.write('首段');
  await until(() => h.events.some(e => e.type === 'direct-busy'), 'busy device did not refuse');
  const first = h.requests[1].messages.at(-1);
  assert.equal(first.role, 'tool');
  assert.equal(first.toolCallId, 'r');
  assert.deepEqual(JSON.parse(text(first)), { state: 'pending', partial: '首段' });
  assert(!JSON.stringify(h.history()).includes('首段'));
  h.hear('先告诉我进展');
  await until(() => h.requests.length === 4 && h.runtime.snapshot().inFlight === 1 &&
    h.runtime.snapshot().thinking === 0, 'speech did not overlap the device');
  assert.deepEqual(h.peer.map(m => m.value), ['正在看']);
  assert.equal(h.device.length, 1);
  h.device[0].stdout.write('，读完了');
  h.device[0].finish();
  await h.idle(5);
  const final = h.requests[4].messages.filter(m => m.toolCallId === 'r');
  assert.equal(final.length, 1);
  assert.match(text(final[0]), /首段，读完了/);
  assert(!JSON.stringify(h.history()).includes('busy'));
});

for (const trigger of ['correction', 'first output']) {
  test('foreground job_kill after ' + trigger + ' waits for the original process result', async t => {
    const id = 'call_foreground';
    const h = await setup(t, [
      [read(id)], [call('before', 'job_list')], [kill('kill', id)], [call('after', 'job_list')],
      [kill('repeat', id)], [quiet('hold')], [kill('retired', id)], [quiet('done')],
    ]);
    h.hear('查看通知');
    await until(() => h.device.length === 1, 'foreground process missing');
    const proc = h.device[0];
    if (trigger === 'correction') h.hear('现在停下');
    else proc.stdout.write('通知首段');
    await until(() => h.requests.length === 6 && h.runtime.snapshot().inFlight === 1 &&
      h.runtime.snapshot().thinking === 0, 'stop was not acknowledged while the process was still running');
    const [initial, overlap, running, requested, stopping] = h.requests;
    assert(initial.tools.some(tool => tool.name === 'job_kill' && JSON.stringify(tool).includes('callId')));
    if (trigger === 'first output') {
      const preview = overlap.messages.find(m => m.toolCallId === id);
      assert.deepEqual(JSON.parse(text(preview)), { state: 'pending', partial: '通知首段' });
    } else assert.match(visible(overlap), /现在停下/);
    assert.match(text(running.messages.at(-1)), /前台 callId=call_foreground 运行中/);
    assert.equal(requested.messages.at(-1).toolCallId, 'kill');
    assert.equal(text(requested.messages.at(-1)), '已请求停止 ' + id);
    assert.match(text(stopping.messages.at(-1)), /前台 callId=call_foreground 已请求停止/);
    assert.equal(proc.stops, 1);
    assert.equal(proc.exited, false);
    assert.equal(h.device.length, 1);
    const stored = () => Object.values(h.history().accounts).flat();
    assert.equal(stored().filter(r => r.returns?.some(m => m.toolCallId === id)).length, 0);
    assert.equal(stored().find(r => r.actions?.[0].id === 'kill').actions[0].arguments, JSON.stringify({ callId: id }));
    proc.finish({ exitCode: null, signal: 'SIGTERM' });
    await h.idle(8);
    const receipts = h.requests[6].messages.filter(m => m.toolCallId === id);
    assert.equal(receipts.length, 1);
    assert.match(text(receipts[0]), /\[SIGTERM\]/);
    assert.match(text(receipts[0]), /虚拟机内的停止结果未核实/);
    if (trigger === 'first output') assert.match(text(receipts[0]), /通知首段/);
    assert.equal(h.requests[7].messages.at(-1).toolCallId, 'retired');
    assert.equal(h.requests[7].messages.at(-1).isError, true);
    assert.equal(proc.stops, 1);
    assert.equal(h.device.length, 1);
  });
}

test('rebinding retires the old process and blocks both a foreign kill and replay on the same VM', async t => {
  const id = 'call_old';
  const h = await setup(t, [
    [read(id)], [kill('foreign', id)], [call('list', 'job_list')], [quiet('wait')],
    [read(id)], [quiet('no-replay')],
  ]);
  h.hear('旧账号的问题');
  await until(() => h.device.length === 1, 'old foreground process missing');
  const proc = h.device[0];
  h.qq.owner = '3';
  h.hear('新账号请求');
  await until(() => h.requests.length === 4 && h.runtime.snapshot().inFlight === 1 &&
    !h.runtime.snapshot().thinking, 'new account did not finish its checks');
  assert.equal(proc.stops, 1);
  assert.equal(proc.exited, false);
  assert.equal(h.requests[2].messages.at(-1).isError, true);
  assert.equal(text(h.requests[3].messages.at(-1)), '没有进程');
  assert.doesNotMatch(visible(h.requests[1]), /旧账号的问题/);
  proc.finish({ exitCode: null, signal: 'SIGTERM' });
  await h.idle(4);
  h.hear('重新执行');
  await h.idle(6);
  assert.equal(h.requests[5].messages.at(-1).isError, true);
  assert.match(text(h.requests[5].messages.at(-1)), /调用号不可复用/);
  assert.doesNotMatch(visible(h.requests[5]), /SIGTERM|旧账号的问题/);
  assert.equal(h.device.length, 1);
  assert.equal(proc.stops, 1);
});

test('unloading cancels an unfinished generation and detaches the channel before it can speak', async t => {
  let gate;
  const h = await setup(t, [async function* () {
    await gate.promise;
    yield { type: 'block-end', index: 0, block: send('s', '卸载后的话') };
    yield { type: 'finish', reason: { kind: 'tool-calls' } };
  }]);
  gate = h.hold();
  h.hear('开始');
  await until(() => h.requests.length === 1, 'generation not started');
  const stop = h.root.fiber.dispose();
  await until(() => h.requests[0].signal.aborted, 'generation not cancelled');
  gate.resolve();
  await stop;
  assert.equal(h.listening(), false);
  assert.equal(h.runtime.snapshot().ready, false);
  await until(() => !h.runtime.snapshot().thinking, 'generation survived disposal');
  assert.deepEqual(h.attempts, []);
});

test('hot reload must wait for an outstanding send and recover its receipt without replay', async t => {
  const h = await setup(t, [[send('s', '已发')], '卸载后禁止启动新判断']);
  const gate = h.hold();
  h.qq.onSend = async (to, value) => {
    await gate.promise;
    h.peer.push({ to, value });
    return { sent: 1 };
  };
  h.hear('请回我一句');
  await until(() => h.attempts.length === 1, 'send never reached the peer');
  let stopped = false;
  const stop = h.root.fiber.dispose().then(() => { stopped = true; });
  await wait(15);
  const premature = stopped;
  gate.resolve();
  await stop;
  await until(() => h.runtime.snapshot().inFlight === 0, 'unsettled send at teardown');
  assert.equal(premature, false, 'teardown released the writer before its receipt');
  assert.equal(h.requests.length, 1);
  assert.deepEqual(h.peer, [{ to: 'user:2', value: '已发' }]);
  const next = await setup(t, [[quiet('q')]], { reuse: h.home });
  assert.equal(next.requests.length, 0);
  next.hear('刚才那句发出去了吗');
  await next.idle(1);
  assert.equal(next.attempts.length, 0);
  const receipts = next.requests[0].messages.filter(m => m.toolCallId === 's');
  assert.equal(receipts.length, 1);
  // The tool executor may report cancellation after the peer has already confirmed delivery.
  assert.match(visible(next.requests[0]), /confirmed/);
  assert.equal(next.requests[0].messages.flatMap(m => m.content).filter(b => b.type === 'tool-call' && b.id === 's').length, 1);
});

test('unloading before readiness releases a waiting input, without running its model', async t => {
  const h = await setup(t, [[send('s', '没有生效')]], { delayed: true });
  h.hear('未就绪');
  await until(() => h.runtime.busy && h.runtime.snapshot().version === 0, 'input never queued');
  await wait(10);
  await h.root.fiber.dispose();
  await wait(5);
  assert.equal(h.runtime.busy, false);
  assert.equal(h.requests.length, 0);
  assert.equal(h.attempts.length, 0);
});

test('an old send acknowledgement cannot leak into the newly bound account', async t => {
  let fresh;
  const h = await setup(t, [[send('old', '旧账号的答复')], async function* () {
    await fresh.promise;
    yield { type: 'block-end', index: 0, block: quiet('q') };
    yield { type: 'finish', reason: { kind: 'tool-calls' } };
  }]);
  const gate = h.hold();
  fresh = h.hold();
  h.qq.onSend = async (to, value) => {
    await gate.promise;
    h.peer.push({ to, value });
    return { sent: 1 };
  };
  h.hear('旧账号的问题');
  await until(() => h.attempts.length === 1, 'old send not started');
  h.qq.owner = '3';
  h.hear('新账号的问题');
  await until(() => h.requests.length === 2, 'new binding not admitted');
  assert.match(visible(h.requests[1]), /新账号的问题/);
  assert.doesNotMatch(visible(h.requests[1]), /旧账号/);
  gate.resolve();
  await until(() => !h.runtime.snapshot().inFlight, 'old socket never closed');
  assert.equal(h.requests[1].signal.aborted, false);
  fresh.resolve();
  await h.idle(2);
  assert.deepEqual(h.peer, [{ to: 'user:2', value: '旧账号的答复' }]);
});

test('a QQ message still being batched at rebinding must never become the new owner’s request', async t => {
  const h = await setup(t, [[quiet('q')]], { quietMs: 15 });
  h.hear('旧账号私话');
  h.qq.selfId = '9';
  h.qq.owner = '3';
  await until(() => !h.runtime.busy, 'stale batch blocked the channel');
  assert.equal(h.requests.length, 0);
  assert(!JSON.stringify(h.history()).includes('旧账号私话'));
  h.hear('新账号提问');
  await h.idle(1);
  assert.match(visible(h.requests[0]), /新账号提问/);
  assert.doesNotMatch(visible(h.requests[0]), /旧账号私话/);
});

test('native storage failure before a send closes the record without retry or delivery', async t => {
  const h = await setup(t, [[send('blocked', '测试')], [send('retry', '不应自动重试')]]);
  h.root.provide('sessions', new Map());
  h.hear('收到了吗？');
  await until(() => h.requests.length && !h.runtime.busy, 'scope never settled');
  const status = h.runtime.snapshot();
  assert.match(status.error, /^storage\//);
  assert.equal(status.decisions, 1);
  assert.equal(status.actions, 0);
  assert.equal(status.returned, 1);
  assert.equal(status.failures, 1);
  assert.deepEqual(h.attempts, []);
  const state = h.history();
  const row = state.accounts[state.active].at(-1);
  assert.equal(row.returns[0].toolCallId, 'blocked');
  assert.equal(row.returns[0].isError, true);
  assert.deepEqual(row.units, []);
});
