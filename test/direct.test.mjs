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

function runningJob(request, callId, timeoutMs = 30000) {
  const jobs = JSON.parse(text(request.messages.find(m => m.source?.form === 'jobs'))).jobs;
  assert.equal(jobs.length, 1);
  const { elapsedMs } = jobs[0];
  assert(Number.isSafeInteger(elapsedMs) && elapsedMs >= 0);
  assert.deepEqual(jobs, [{ callId, state: 'running', elapsedMs, timeoutMs }]);
  return elapsedMs;
}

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
      const job = { options, stdout, stderr, stops: 0, exited: false, finish: (result = { exitCode: 0 }) => {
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
    const results = h.requests[1].messages.slice(-2);
    assert.deepEqual(results.map(m => m.toolCallId), ['s', 'r']);
    assert.equal(results.at(-1).isError, true);
    assert.match(text(results.at(-1)), /前一条发送尚未完整确认/);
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

for (const [label, choice, expected] of [
  ['owner speech', send('early', '我在看'), ['我在看']],
  ['silence', quiet('early'), []],
  ['another recipient', call('early', 'send', { to: 'user:3', bubbles: ['越界'] }), []],
  ['an unoffered action', kill('early', 'work'), []],
  ['a picture', call('early', 'send', { images: ['computer:screen'] }), []],
  ['an embedded picture', send('early', '[图 computer:screen]'), []],
]) {
  test('a silent foreground process offers one private expression window for ' + label, async t => {
    const h = await setup(t, [[read('work')], [choice], [send('result', '东门')], [quiet('done')]]);
    h.hear('查一下通知里的地点');
    await until(() => h.requests.length === 2 && !h.runtime.snapshot().thinking &&
      h.runtime.snapshot().inFlight === 1, 'foreground expression did not settle');
    const opening = h.requests[1];
    assert.deepEqual(opening.tools.map(t => t.name).sort(), ['quiet', 'send']);
    const receipt = opening.messages.findIndex(m => m.toolCallId === 'work');
    assert(receipt > 0);
    assert.equal(opening.messages[receipt - 1].role, 'assistant');
    assert.deepEqual(opening.messages[receipt - 1].content, [read('work')]);
    assert.deepEqual(JSON.parse(text(opening.messages[receipt])), { state: 'pending' });
    assert(!opening.messages[receipt].isError);
    runningJob(opening, 'work');
    const [proc] = h.device;
    assert.equal(proc.exited, false);
    assert.equal(proc.stops, 0);
    assert.deepEqual(h.attempts, expected.map(value => ({ to: 'user:2', value })));
    assert.deepEqual(h.peer, h.attempts);
    const history = h.history();
    assert(!JSON.stringify(history).includes('"state":"pending"'));
    assert.deepEqual(history.accounts[history.active].flatMap(r => r.actions ?? []).map(c => c.name),
      expected.length ? ['bash', 'send'] : ['bash']);
    proc.stdout.write('地点：东门');
    proc.finish();
    await h.idle(4);
    assert.equal(h.device.length, 1);
    const results = h.requests[2].messages.filter(m => m.toolCallId === 'work');
    assert.equal(results.length, 1);
    assert.match(text(results[0]), /地点：东门\n\[exit code: 0\]/);
    assert.deepEqual(h.peer.map(m => m.value), [...expected, '东门']);
  });
}

for (const phase of ['written', 'decoding', 'queued', 'unknown']) {
  test('one foreground expression reaches QQ together or expires before dispatch: ' + phase, async t => {
    const lines = ['甜点吧，我选甜点～', '脚本还在跑，结果出来就告诉你。'];
    const body = lines.join('\n'), wire = lines.join('\u2028');
    const early = send('early', ...lines);
    let gate;
    const choice = phase !== 'decoding' ? [early] : async function* () {
      yield { type: 'block-end', index: 0, block: early };
      await gate.promise;
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
    };
    const h = await setup(t, [[read('run')], choice, [send('answer', '合计 31 人')], [quiet('done')]]);
    gate = h.hold();
    let queued = false;
    if (phase === 'queued') {
      const dispatch = h.qq.send;
      h.qq.send = async (...args) => {
        if (args[1] === wire) { queued = true; await gate.promise; }
        return dispatch(...args);
      };
    }
    if (phase === 'unknown') h.qq.onSend = (to, value) => {
      if (value === wire) throw Object.assign(Error('receipt lost'), { sent: true });
      h.peer.push({ to, value });
      return { sent: 1 };
    };
    h.hear('查合计人数，顺便告诉我你喜欢甜点还是水果。');
    await until(() => h.requests.length === 2 && (phase === 'decoding' ||
      (phase === 'queued' ? queued : !h.runtime.snapshot().thinking && h.runtime.snapshot().inFlight === 1)),
    'missing foreground expression');
    const [proc] = h.device;
    assert.equal(proc.exited, false);
    const sent = phase === 'written', attempted = sent || phase === 'unknown';
    assert.deepEqual(h.attempts.map(a => a.value), attempted ? [wire] : []);
    assert.deepEqual(h.peer.map(a => a.value), sent ? [wire] : []);
    proc.stdout.write('31 人');
    proc.finish();
    if (phase === 'queued') await until(() => saved(h, 'run'), 'missing process receipt');
    gate.resolve();
    await h.idle(4);
    assert.deepEqual(h.attempts.map(a => a.value), [...(attempted ? [wire] : []), '合计 31 人']);
    assert.deepEqual(h.peer.map(a => a.value), [...(sent ? [wire] : []), '合计 31 人']);
    const state = h.history(), rows = state.accounts[state.active];
    const action = rows.find(r => r.actions?.[0].id === 'early')?.actions[0];
    assert.deepEqual(action && JSON.parse(action.arguments).bubbles, phase === 'decoding' ? undefined : [body]);
    assert.deepEqual(rows.filter(r => r.arrival?.source?.callId === 'early').map(r => text(r.arrival)),
      sent ? [body] : []);
    if (phase !== 'decoding') assert.deepEqual(saved(h, 'early').units, sent ? ['early'] : []);
    if (phase === 'unknown') assert.deepEqual(saved(h, 'early').delivery[0].bubbles, ['unknown']);
    assert.match(visible(h.requests[2]), /31 人/);
    assert.equal(h.device.length, 1);
  });
}

for (const mode of ['expression', 'direct', 'repeat', 'unknown', 'partial', 'tail', 'joined']) {
  test('a single multi-line foreground receipt protects the original text: ' + mode, async t => {
    const lines = ['我喜欢靠窗。', '光线比较柔和。'];
    const wire = lines.join('\u2028'), number = '取件号 481097';
    const proposed = mode === 'partial' ? [lines[0], number]
      : mode === 'tail' ? [lines[1], number]
      : mode === 'joined' ? [lines.join('\n'), number]
      : mode === 'repeat' ? lines : [...lines, number];
    const h = await setup(t, [[read('run')], [send('intro', ...lines)],
      ...(mode === 'expression' ? ['PRIVATE-DRAFT'] : []), [send('answer', ...proposed)], [quiet('done')]]);
    if (mode === 'unknown') h.qq.onSend = () => { throw Object.assign(Error('lost'), { sent: true }); };
    h.hear('查取件号，另外你喜欢坐哪里？');
    await until(() => saved(h, 'intro') && !h.runtime.snapshot().thinking, 'missing introduction receipt');
    h.device[0].stdout.write(number);
    h.device[0].finish();
    await h.idle(4);
    const confirmed = mode !== 'unknown';
    const suffix = mode !== 'unknown' && mode !== 'repeat';
    const expected = suffix ? [wire, number] : [wire];
    assert.deepEqual(h.attempts.map(a => a.value), expected);
    assert.deepEqual(h.peer.map(a => a.value), confirmed ? expected : []);
    assert.deepEqual(saved(h, 'intro').units, confirmed ? ['intro'] : []);
    assert.deepEqual(saved(h, 'answer').units, suffix ? ['answer'] : []);
    assert.equal(h.events.filter(e => e.type === 'direct-send-suffix').length, Number(suffix));
    assert(!h.requests.some(req => req.tools.some(t => t.name === 'retry_delivery')));
  });
}

test('a foreground call with private arguments offers no extra expression window', async t => {
  const action = call('private', 'bash', { command: 'printf password=private-body' });
  const h = await setup(t, [[action], [send('result', '完成')], [quiet('done')]]);
  h.hear('查一下状态');
  await until(() => h.device.length === 1, 'device not started');
  await wait(280);
  assert.equal(h.requests.length, 1);
  assert.equal(h.attempts.length, 0);
  assert(!h.events.some(e => e.type === 'direct-during'));
  h.device[0].finish();
  await h.idle(3);
  assert.deepEqual(h.peer.map(m => m.value), ['完成']);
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
    assert(!initial.tools.some(tool => tool.name.startsWith('job_')));
    const stop = overlap.tools.find(tool => tool.name === 'job_kill');
    assert.deepEqual(stop.parameters.properties.callId.enum, [id]);
    assert(!stop.parameters.properties.job_id);
    assert(!overlap.tools.some(tool => ['job_list', 'job_output'].includes(tool.name)));
    assert(!requested.tools.some(tool => tool.name === 'job_kill'));
    assert.deepEqual(JSON.parse(text(requested.messages.find(m => m.source?.form === 'jobs'))).jobs,
      [{ callId: id, state: 'stopping' }]);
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
    const timing = JSON.parse(receipts[0].content.at(-1).text);
    assert(Number.isSafeInteger(timing.elapsedMs) && timing.elapsedMs >= 0);
    assert.deepEqual(timing, { elapsedMs: timing.elapsedMs, timeoutMs: 30000, timedOut: false, stopRequested: true });
    assert(!JSON.stringify(h.history()).includes('elapsedMs'));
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
  assert(!h.requests[1].tools.some(tool => tool.name.startsWith('job_')));
  assert(!h.requests[1].messages.some(m => m.source?.form === 'jobs'));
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

for (const speakingFirst of [false, true]) {
  test('actual receipt after reading, with' + (speakingFirst ? '' : 'out') + ' an earlier message', async t => {
    const prior = '白衬衫很合适，我再看一下通知。';
    const old = '去 418 教室。';
    const final = '明早 9:20 到 602 教室，带身份证。';
    const prefix = speakingFirst ? [send('chat', prior)] : [];
    const h = await setup(t, [
      [...prefix, read('notice'), send('draft', old)],
      [send('answer', final)], [quiet('rest')],
    ]);
    h.hear('查复试通知，告诉我几点去哪、带什么。白衬衫适合吗？');
    await until(() => h.device.length === 1, 'reading did not start');
    assert.deepEqual(h.peer.map(m => m.value), speakingFirst ? [prior] : []);
    assert.equal(h.requests.length, 1);
    h.device[0].stdout.write('通知原件：9:20，602 教室，携带身份证。');
    h.device[0].finish();
    await h.idle(3);
    assert.deepEqual(h.attempts.map(m => m.value), speakingFirst ? [prior, final] : [final]);
    assert.deepEqual(h.peer.map(m => m.value), speakingFirst ? [prior, final] : [final]);
    assert.equal(h.device.length, 1);
    const after = h.requests[1];
    assert.match(visible(after), /通知原件：9:20，602 教室，携带身份证。/);
    const ids = after.messages.filter(m => m.role === 'tool').map(m => m.toolCallId);
    assert.deepEqual(ids, speakingFirst ? ['chat', 'notice'] : ['notice']);
    assert.equal(JSON.stringify(after.messages).includes(prior), speakingFirst);
    assert(!JSON.stringify(h.history()).includes('draft'));
    assert(h.requests.every(r => !JSON.stringify(r.messages).includes(old)));
    assert.deepEqual(h.events.filter(e => e.type === 'direct-prefix').map(e => e.data), [{ omitted: 1 }]);
  });
}

test('an observation and acknowledgement do not prevent stopping a foreground process', async t => {
  const h = await setup(t, [
    [read('running')],
    [call('view', 'job_list'), send('chat', '好，我来停掉。'), kill('stop', 'running')],
    [quiet('hold')], [quiet('done')],
  ]);
  h.hear('处理这批文档。');
  await until(() => h.device.length === 1, 'foreground command missing');
  h.hear('不用了，现在停止。');
  await until(() => h.requests.length === 3 && !h.runtime.snapshot().thinking, 'stop did not settle');
  assert.deepEqual(h.peer.map(m => m.value), ['好，我来停掉。']);
  assert.equal(h.device[0].stops, 1);
  assert.equal(h.device[0].exited, false);
  assert.match(visible(h.requests[2]), /已请求停止 running/);
  assert.deepEqual(h.requests[2].messages.filter(m => m.role === 'tool').map(m => m.toolCallId),
    ['view', 'chat', 'stop']);
  h.device[0].finish({ signal: 'SIGTERM' });
  await h.idle(4);
  assert.equal(h.device[0].stops, 1);
  assert(!h.events.some(e => e.type === 'direct-prefix'));
});

test('a batch containing only speech and quiet retains the ordered messages', async t => {
  const h = await setup(t, [[quiet('pause'), send('first', '我在。'), send('second', '你说。')], [quiet('done')]]);
  h.hear('在吗？');
  await h.idle(2);
  assert.deepEqual(h.peer.map(m => m.value), ['我在。', '你说。']);
  assert.equal(h.runtime.snapshot().confirmed, 2);
  assert(!h.events.some(e => e.type === 'direct-prefix'));
});

test('quiet cannot give a message written before an observation its evidence', async t => {
  const h = await setup(t, [
    [read('notice'), send('draft', '在 418。'), quiet('pause'), send('another', '带上简历。')],
    [send('answer', '在 602，带身份证。')], [quiet('done')],
  ]);
  h.hear('帮我查下通知。');
  await until(() => h.device.length === 1, 'reading did not start');
  h.device[0].stdout.write('在 602，带身份证。');
  h.device[0].finish();
  await h.idle(3);
  assert.deepEqual(h.peer.map(m => m.value), ['在 602，带身份证。']);
  assert.equal(h.attempts.length, 1);
  assert.match(visible(h.requests[1]), /在 602，带身份证/);
  assert.deepEqual(h.events.filter(e => e.type === 'direct-prefix').map(e => e.data), [{ omitted: 2 }]);
  assert(!JSON.stringify(h.history()).includes('draft'));
  assert(!JSON.stringify(h.history()).includes('another'));
});

test('a live process offers its latest stdout and independent speech, then the command becomes available again', async t => {
  const h = await setup(t, [[read('a')], [quiet('q')], [send('s', '总和是 107。')], [quiet('pause')], [quiet('done')]]);
  h.hear('算一下这三项。');
  await until(() => h.device.length === 1, 'process not running');
  const proc = h.device[0];
  proc.stdout.write('3 items');
  await until(() => h.requests.length === 2 && !h.runtime.snapshot().thinking, 'no progress');
  proc.stdout.write('\ntotal 107');
  await wait(50);
  assert.equal(h.requests.length, 2);
  proc.stderr.write('diagnostic');
  h.hear('现在读到多少了？');
  await until(() => h.requests.length === 4 && !h.runtime.snapshot().thinking, 'missed speech');
  const interim = h.requests[2];
  const names = interim.tools.map(tool => tool.name);
  assert(!names.includes('bash'));
  assert(['job_kill', 'send'].every(name => names.includes(name)));
  assert(!names.includes('job_list'));
  assert(!names.includes('job_output'));
  assert(runningJob(interim, 'a') >= runningJob(h.requests[1], 'a'));
  const current = interim.messages.find(m => m.toolCallId === 'a');
  assert.deepEqual(JSON.parse(text(current)), { state: 'pending', partial: '3 items\ntotal 107' });
  assert.deepEqual(h.peer.map(m => m.value), ['总和是 107。']);
  assert.equal(h.runtime.snapshot().progress, 1);
  proc.finish({ exitCode: 1 });
  await h.idle(5);
  assert.equal(h.device.length, 1);
  assert(h.requests.at(-1).tools.some(tool => tool.name === 'bash'));
  assert(!h.requests.at(-1).tools.some(tool => tool.name.startsWith('job_')));
  assert(!h.requests.at(-1).messages.some(m => m.source?.form === 'jobs'));
  assert.match(visible(h.requests.at(-1)), /exit code: 1/);
  assert.equal(h.requests.at(-1).messages.find(m => m.toolCallId === 'a').isError, true);
});

test('a completed sibling is visible while a second operation is still running', async t => {
  const h = await setup(t, [[read('first'), read('second')], [quiet('chat')], [quiet('end')]]);
  h.hear('读两份原件。');
  await until(() => h.device.length === 1, 'missing first read');
  h.device[0].stdout.write('first record 817');
  h.device[0].finish();
  await until(() => h.device.length === 2, 'missing second read');
  assert.equal(h.requests.length, 1);
  h.hear('第一份是什么？');
  await until(() => h.requests.length === 2, 'no independent decision');
  const messages = h.requests[1].messages;
  const receipt = id => JSON.parse(text(messages.find(m => m.toolCallId === id)));
  assert.equal(receipt('first').state, 'returned');
  assert.match(receipt('first').text, /first record 817/);
  assert.equal(receipt('second').state, 'pending');
  assert(!h.requests[1].tools.some(tool => tool.name === 'bash'));
  h.device[1].finish();
  await h.idle(3);
  const results = h.requests[2].messages.filter(m => m.role === 'tool' && ['first', 'second'].includes(m.toolCallId));
  assert.equal(results.length, 2);
  assert.match(text(results[0]), /first record 817/);
  assert(!text(results[0]).includes('"state":"returned"'));
});

test('a completed decision consumes an identical late preview but leaves changed evidence visible', async t => {
  for (const changed of [false, true]) {
    await t.test(changed ? 'new output' : 'same output', async t => {
      const timers = [];
      const native = globalThis.setTimeout;
      // Hold only the two native coalescing callbacks. Keep DSH and QQ on the real clock.
      globalThis.setTimeout = (fn, ms, ...args) => {
        if (ms !== 32 || !String(fn).includes('direct-progress')) return native(fn, ms, ...args);
        const handle = native(() => {}, 60_000);
        timers.push(() => {
          clearTimeout(handle);
          fn(...args);
        });
        return handle;
      };
      t.after(() => { globalThis.setTimeout = native; });
      const h = await setup(t, [[read('a'), read('b')], [quiet('one')], [quiet('two')], [quiet('three')]]);
      h.hear('查看两份文件');
      await until(() => h.device.length === 1, 'first device missing');
      h.device[0].stdout.write('甲');
      h.device[0].finish();
      await until(() => h.device.length === 2, 'second device missing');
      h.device[1].stdout.write('乙');
      await until(() => timers.length === 2, 'preview timers missing');
      timers[0]();
      await until(() => h.requests.length === 2 && !h.runtime.snapshot().thinking &&
        h.runtime.snapshot().inFlight === 1, 'preview decision did not finish');
      const preview = h.requests[1].messages.find(m => m.toolCallId === 'b');
      assert.equal(JSON.parse(text(preview)).partial, '乙');
      if (changed) h.device[1].stdout.write('丙');
      timers[1]();
      assert.equal(h.runtime.snapshot().progress, changed ? 2 : 1);
      if (changed) {
        await until(() => h.requests.length === 3 && !h.runtime.snapshot().thinking &&
          h.runtime.snapshot().inFlight === 1, 'new preview missing');
        const update = h.requests[2].messages.find(m => m.toolCallId === 'b');
        assert.equal(JSON.parse(text(update)).partial, '乙丙');
      }
      h.device[1].finish({ exitCode: 1 });
      await h.idle(changed ? 4 : 3);
      assert.match(text(h.requests.at(-1).messages.find(m => m.toolCallId === 'b')), /exit code: 1/);
    });
  }
});

test('background output and stop controls follow the live handle, not its launch call', async t => {
  const h = await setup(t, [
    [call('launch', 'bash', { command: 'fixture', run_in_background: true })],
    [quiet('hold')],
    [quiet('complete')],
    [quiet('idle')],
  ]);
  h.hear('运行这个命令。');
  await until(() => h.requests.length === 2 && !h.runtime.snapshot().thinking, 'missing background handle');
  const active = h.requests[1];
  const observation = request => JSON.parse(text(request.messages.find(m => m.source?.form === 'jobs'))).jobs;
  const [job] = observation(active);
  assert.equal(job.state, 'running');
  assert.notEqual(job.job_id, 'launch');
  assert(Number.isSafeInteger(job.elapsedMs) && job.elapsedMs >= 0);
  assert(!Object.hasOwn(job, 'timeoutMs'));
  const control = (request, name) => request.tools.find(tool => tool.name === name);
  assert(!control(active, 'job_list'));
  for (const name of ['job_kill', 'job_output']) {
    const props = control(active, name).parameters.properties;
    assert.deepEqual(props.job_id.enum, [job.job_id]);
    assert(!props.callId);
  }
  h.device[0].stdout.write('最后一段');
  h.device[0].finish();
  await h.idle(3);
  const completed = h.requests[2];
  assert(!completed.messages.some(m => m.source?.form === 'jobs'));
  assert(!control(completed, 'job_kill'));
  assert(!control(completed, 'job_list'));
  assert(!control(completed, 'job_output'));
  assert.match(visible(completed), /最后一段/);
  assert(!JSON.stringify(h.history()).includes('"form":"jobs"'));
  h.hear('确认一下。');
  await h.idle(4);
  assert(!h.requests[3].messages.some(m => m.source?.form === 'jobs'));
  assert(!control(h.requests[3], 'job_output'));
});

test('a failed operation stays failed during and after the rest of its batch', async t => {
  const h = await setup(t, [[read('bad'), read('other')], [quiet('chat')], [quiet('end')]]);
  h.hear('看看这两份。');
  await until(() => h.device.length === 1, 'missing first operation');
  h.device[0].finish({ exitCode: 1 });
  await until(() => h.device.length === 2, 'missing second operation');
  h.hear('第一份能看吗？');
  await until(() => h.requests.length === 2, 'missing overlap');
  const first = request => request.messages.find(m => m.toolCallId === 'bad');
  assert.equal(first(h.requests[1]).isError, true);
  assert.match(text(first(h.requests[1])), /exit code: 1/);
  h.device[1].finish();
  await h.idle(3);
  assert.equal(first(h.requests[2]).isError, true);
  assert.equal(h.requests[2].messages.find(m => m.toolCallId === 'other').isError, false);
});

for (const entry of ['progress', 'interruption', 'withdrawal']) {
  test('a late quiet receipt preserves the validity of the current decision after ' + entry, async t => {
    let answer;
    const h = await setup(t, [
      [read('notice')], [quiet('pause')],
      async function* () {
        yield { type: 'block-end', index: 0, block: send('answer', '在 602 报到。') };
        await answer.promise;
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
      },
      [quiet('done')],
    ]);
    const delayed = h.hold();
    answer = h.hold();
    let pending = false;
    t.after(h.root.on('tools/execute', async (exec, next) => {
      if (exec.callId === 'pause') {
        pending = true;
        await delayed.promise;
      }
      return next();
    }));
    h.hear('帮我查看通知，告诉我在哪个教室报到。');
    await until(() => h.device.length === 1, 'device never started');
    const device = h.device[0];
    if (entry === 'progress') device.stdout.write('正在查看通知。');
    else h.hear('我先去换衣服，你看完告诉我。');
    await until(() => pending && h.runtime.snapshot().inFlight === 2, 'quiet did not enter DSH');
    assert.equal(h.requests.length, 2);
    device.stdout.write('地点为 602。');
    device.finish();
    await until(() => h.requests.length === 3 && h.runtime.snapshot().inFlight === 1, 'device result missing');
    const request = h.requests[2];
    assert.match(visible(request), /地点为 602/);
    assert.equal(request.signal.aborted, false);
    const version = h.runtime.snapshot().version;
    delayed.resolve();
    await until(() => h.runtime.snapshot().inFlight === 0, 'quiet receipt still pending');
    const after = h.runtime.snapshot();
    assert.equal(after.version, version + 1);
    const state = h.history();
    const rows = state.accounts[state.active];
    assert.equal(rows.filter(row => row.returns?.[0].toolCallId === 'pause').length, 1);
    assert.equal(rows.filter(row => row.returns?.[0].toolCallId === 'notice').length, 1);
    const withdrawn = entry === 'withdrawal';
    if (withdrawn) h.hear('我看到了，不用再告诉我了。');
    answer.resolve();
    await until(() => !h.runtime.busy, 'the judgment never settled');
    const received = h.peer.map(item => item.value);
    t.diagnostic(JSON.stringify({ entry, versions: [version, after.version], aborted: request.signal.aborted,
      requests: h.requests.length, delivered: received, stale: h.runtime.snapshot().stale,
      error: h.runtime.snapshot().error, device: h.device.length }));
    assert.equal(request.signal.aborted, withdrawn);
    assert.equal(h.requests.length, 4);
    assert.equal(h.runtime.snapshot().stale, Number(withdrawn));
    assert.deepEqual(received, withdrawn ? [] : ['在 602 报到。']);
    if (withdrawn) assert.match(visible(h.requests[3]), /不用再告诉我了/);
    assert.equal(h.device.length, 1);
    assert.equal(h.runtime.snapshot().error, null);
  });
}

test('one clipped send keeps the actual result for each bubble without taking space from the device', async t => {
  const { createDirectHistory, projectHistory } = await import('../src/trunk/direct-history.js');
  const first = '明天' + '甲'.repeat(420);
  for (const uncertain of [false, true]) {
    const h = await setup(t, [[send('s', first, '南门', '带相机')], [quiet('q')]]);
    h.qq.onSend = (to, value) => {
      if (value === first) { h.peer.push({ to, value }); return { sent: 1 }; }
      throw Object.assign(new Error('连接中断'), { sent: uncertain });
    };
    h.hear('帮我看一下明天的安排。');
    await h.idle(uncertain ? 1 : 2);
    assert.deepEqual(h.attempts.map(x => x.value), [first, '南门']);
    const stored = h.history();
    const records = stored.accounts[stored.active];
    const row = records.find(r => r.returns?.[0]?.toolCallId === 's');
    const receipt = { to: 'user:2', bubbles: ['confirmed', uncertain ? 'unknown' : 'failed', 'unsent'] };
    assert.deepEqual(row.delivery, [receipt]);
    const native = row.returns[0].content[0].text;
    assert(native.includes(first));
    if (!uncertain) assert.equal(text(h.requests[1].messages.find(m => m.toolCallId === 's')), native);
    const file = join(h.home, 'dsh-dot-direct.json');
    const history = createDirectHistory(file);
    const original = history.read();
    assert.equal(text(projectHistory(original).find(m => m.toolCallId === 's')), native);
    const limit = Buffer.byteLength(JSON.stringify(original)) - 350;
    const small = history.read(limit);
    assert(Buffer.byteLength(JSON.stringify(small)) <= limit);
    assert.deepEqual(JSON.parse(text(projectHistory(small).find(m => m.toolCallId === 's'))), receipt);
    assert.deepEqual(history.read(), original);
  }
});

// Use the real Direct file tool. Only the file system controls when a read returns.
import { writeFileSync, renameSync } from 'node:fs';

const fileRead = (id, file_path = 'north.txt') => call(id, 'read', { file_path });
const filePair = () => [fileRead('north'), fileRead('west', 'west.txt')];
const delivered = h => h.peer.map(m => m.value);
const receipt = (request, id) => request.messages.find(m => m.role === 'tool' && m.toolCallId === id);
const saved = (h, id) => {
  const state = h.history();
  return state.accounts[state.active].find(row => row.returns?.some(m => m.toolCallId === id));
};

test('a live VM receipt distinguishes available host file tools without persisting a path', async t => {
  const h = await setup(t, [[read('listing')], [quiet('done')], [quiet('again')]], { delayed: true });
  h.root.provide('fs', {});
  await h.start();
  h.hear('看下目录');
  await until(() => h.device.length === 1, 'no shell');
  h.device[0].stdout.write('notice.txt');
  h.device[0].finish();
  await h.idle(2);
  const result = h.requests[1].messages.find(m => m.toolCallId === 'listing');
  assert.deepEqual(JSON.parse(result.content.at(-1).text), {
    filesystem: 'vm', fileTools: { vm: ['bash'], host: ['read','write','edit'] },
  });
  assert(!JSON.stringify(h.history()).includes('fileTools'));
  h.hear('回来聊两句');
  await h.idle(3);
  assert(!visible(h.requests[2]).includes('fileTools'));
});

async function fileScene(t, steps, { fast = false, fail = false, quietMs = 1 } = {}) {
  const h = await setup(t, steps, { delayed: true, quietMs });
  const dir = join(h.home, 'her');
  const north = join(dir, 'north.txt'), west = join(dir, 'west.txt');
  writeFileSync(north, '北门 817');
  writeFileSync(west, '西门 161');
  const reads = [], gates = [h.hold(), h.hold()];
  h.root.provide('fs', {
    async resolve(name, { cwd }) {
      assert.equal(cwd, dir);
      return join(cwd, name);
    },
    processPath: path => path,
    async stat(path) {
      assert([north, west].includes(path));
      const { dev, ino, size, mtimeNs, ctimeNs } = lstatSync(path, { bigint: true });
      return { type: 'file', size: Number(size), version: [dev, ino, size, mtimeNs, ctimeNs].join(':') };
    },
    async readText(path, signal) {
      const number = reads.push(path) - 1;
      const content = readFileSync(path, 'utf8');
      if (!fast) await gates[number].promise;
      signal.throwIfAborted();
      if (fail) throw Error('读取中断');
      return content;
    },
  });
  await h.start();
  h.hear('帮我看看取件通知。');
  await until(() => reads.length === 1, 'file was not opened');
  return { h, reads, gates, north };
}

async function whileReading(h, count) {
  await until(() => h.requests.length >= count && h.runtime.snapshot().inFlight === 1 &&
    !h.runtime.snapshot().thinking, 'decision did not settle while reading');
  assert.equal(h.requests.length, count);
}

test('a confirmed reply while reading waits for new evidence and the complete file is delivered once', async t => {
  const { h, gates, reads } = await fileScene(t, [
    [fileRead('north')], [send('waiting', '我在看。')], [send('answer', '北门 817。')], [quiet('end')],
  ]);
  await whileReading(h, 2);
  const open = h.requests[1];
  assert(!open.tools.some(tool => tool.name === 'read'));
  assert(open.tools.some(tool => tool.name === 'send'));
  assert(!receipt(open, 'north'));
  assert.doesNotMatch(visible(open), /817/);
  assert.deepEqual(delivered(h), ['我在看。']);
  assert.deepEqual(saved(h, 'waiting').units, ['waiting']);
  gates[0].resolve();
  await h.idle(4);
  assert.equal(reads.length, 1);
  assert.match(text(receipt(h.requests[2], 'north')), /北门 817/);
  assert.match(visible(h.requests[2]), /我在看/);
  assert.deepEqual(delivered(h), ['我在看。', '北门 817。']);
});

test('a fast file brings a single complete observation', async t => {
  const { h } = await fileScene(t, [[fileRead('north')], [send('answer', '北门 817。')], [quiet('end')]], { fast: true });
  await h.idle(3);
  assert.equal(h.runtime.snapshot().progress, 0);
  assert.match(text(receipt(h.requests[1], 'north')), /北门 817/);
  assert.deepEqual(delivered(h), ['北门 817。']);
});

for (const together of [false, true]) {
  test('two slow reads support ' + (together ? 'one combined answer' : 'a separate first answer'), async t => {
    const first = together ? quiet('first') : send('first', '北门 817。');
    const last = together ? '北门 817，西门 161。' : '西门 161。';
    const { h, gates, reads } = await fileScene(t, [
      filePair(), [quiet('open')], [first], [send('answer', last)], [quiet('end')],
    ]);
    await whileReading(h, 2);
    gates[0].resolve();
    await until(() => reads.length === 2, 'second file was not opened');
    await whileReading(h, 3);
    const partial = h.requests[2];
    assert.match(text(receipt(partial, 'north')), /北门 817/);
    assert(!receipt(partial, 'west'));
    assert.doesNotMatch(visible(partial), /161/);
    assert.deepEqual(delivered(h), together ? [] : ['北门 817。']);
    gates[1].resolve();
    await h.idle(5);
    assert.match(text(receipt(h.requests[3], 'west')), /西门 161/);
    assert.deepEqual(saved(h, 'north').returns.map(m => m.toolCallId), ['north', 'west']);
    assert.deepEqual(delivered(h), together ? [last] : ['北门 817。', last]);
  });
}

test('a second read through a path alias observes the new contents in order', async t => {
  const { h, gates, reads, north } = await fileScene(t, [
    [fileRead('old'), fileRead('new', './north.txt')], [quiet('open')], [quiet('next')], [quiet('end')],
  ]);
  await whileReading(h, 2);
  assert.deepEqual(reads, [north]);
  // Change the file between the two reads, after the first observation was committed.
  h.root.on('fs/observed', (_target, _observation, exec) => {
    if (exec.callId === 'old') writeFileSync(north, '北门 841');
  }, { global: true });
  gates[0].resolve();
  await until(() => reads.length === 2, 'second read missing');
  await whileReading(h, 3);
  gates[1].resolve();
  await h.idle(4);
  assert.deepEqual(reads, [north, north]);
  const [old, fresh] = saved(h, 'old').returns;
  assert.match(text(old), /817/);
  assert.match(text(fresh), /841/);
});

test('a same-size replacement during a read invalidates only the old observation', async t => {
  const { h, gates, reads, north } = await fileScene(t, [
    [fileRead('old'), fileRead('new', './north.txt')], [quiet('open')], [quiet('next')], [quiet('end')],
  ]);
  await whileReading(h, 2);
  const observations = [];
  h.root.on('fs/observed', (_target, _observation, exec) => observations.push(exec.callId), { global: true });
  const replacement = join(h.home, 'replacement');
  writeFileSync(replacement, '北门 841');
  assert.equal(lstatSync(replacement).size, lstatSync(north).size);
  renameSync(replacement, north);
  gates[0].resolve();
  await until(() => reads.length === 2, 'second read missing');
  await whileReading(h, 3);
  const intermediate = receipt(h.requests[2], 'old');
  assert.equal(intermediate.isError, true);
  assert.doesNotMatch(visible(h.requests[2]), /北门 (?:817|841)/);
  assert.deepEqual(observations, []);
  gates[1].resolve();
  await h.idle(4);
  assert.deepEqual(reads, [north, north]);
  const [old, fresh] = saved(h, 'old').returns;
  assert.equal(old.isError, true);
  assert.match(text(old), /读取期间文件发生变化/);
  assert.doesNotMatch(text(old), /北门 (?:817|841)/);
  assert.equal(fresh.isError, false);
  assert.match(text(fresh), /北门 841/);
  assert.deepEqual(observations, ['new']);
  assert.doesNotMatch(JSON.stringify(h.history()), /北门 817/);
});

test('withdrawal during a read invalidates the old reply and prevents the second read', async t => {
  let pause;
  const { h, gates, reads } = await fileScene(t, [
    filePair(), async function* () {
      yield { type: 'block-end', index: 0, block: send('stale', '我在看。') };
      await pause.promise;
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
    }, [quiet('cancel')], [quiet('end')],
  ]);
  pause = h.hold();
  await until(() => h.requests.length === 2, 'no open-file decision');
  h.hear('不用查了，我已经取到了。');
  await until(() => h.requests[1].signal.aborted, 'obsolete reply survived');
  pause.resolve();
  await whileReading(h, 3);
  assert.match(visible(h.requests[2]), /已经取到了/);
  gates[0].resolve();
  await h.idle(4);
  assert.equal(reads.length, 1);
  assert.equal(receipt(h.requests[3], 'west').isError, true);
  assert.deepEqual(h.attempts, []);
});

test('a delayed acknowledgement shares the next view of a newly returned file', async t => {
  let thinking;
  const { h, gates, reads } = await fileScene(t, [
    filePair(), async function* () {
      await thinking.promise;
      yield { type: 'block-end', index: 0, block: send('waiting', '我在看。') };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
    }, [send('first', '北门 817。')], [send('last', '西门 161。')], [quiet('end')],
  ]);
  thinking = h.hold();
  const ack = h.hold();
  h.qq.onSend = async (to, value) => {
    if (value === '我在看。') await ack.promise;
    h.peer.push({ to, value });
    return { sent: 1 };
  };
  await until(() => h.requests.length === 2, 'no initial judgment');
  gates[0].resolve();
  await until(() => reads.length === 2 && h.runtime.snapshot().progress === 2, 'second observation missing');
  thinking.resolve();
  await until(() => h.attempts.length === 1 && !h.runtime.snapshot().thinking, 'waiting message did not start');
  assert.equal(h.requests.length, 2);
  assert.deepEqual(delivered(h), []);
  ack.resolve();
  await whileReading(h, 3);
  assert.match(visible(h.requests[2]), /我在看/);
  assert.match(text(receipt(h.requests[2], 'north')), /817/);
  assert.deepEqual(delivered(h), ['我在看。', '北门 817。']);
  gates[1].resolve();
  await h.idle(5);
  assert.deepEqual(delivered(h), ['我在看。', '北门 817。', '西门 161。']);
});

for (const uncertain of [false, true]) {
  test('an incomplete ' + (uncertain ? 'unknown' : 'failed') + ' receipt cannot silence a later read error', async t => {
    const { h, gates } = await fileScene(t, [
      [fileRead('north')], [send('waiting', '收到。', '我在看。')], ...(uncertain ? [] : [[quiet('pause')]]),
      [send('failure', '文件没读到。')], [quiet('end')],
    ], { fail: true });
    h.qq.onSend = (to, value) => {
      if (value === '我在看。') throw Object.assign(Error('连接中断'), { sent: uncertain });
      h.peer.push({ to, value });
      return { sent: 1 };
    };
    const beforeError = uncertain ? 2 : 3;
    await whileReading(h, beforeError);
    const row = saved(h, 'waiting');
    assert.deepEqual(row.units, []);
    assert.deepEqual(row.delivery[0].bubbles, ['confirmed', uncertain ? 'unknown' : 'failed']);
    assert.deepEqual(delivered(h), ['收到。']);
    gates[0].resolve();
    await h.idle(beforeError + 2);
    assert.equal(receipt(h.requests[beforeError], 'north').isError, true);
    assert.deepEqual(delivered(h), ['收到。', '文件没读到。']);
  });
}


for (const first of [fileRead('north'), read('north')]) {
  test(first.name + ' preserves the opening message but cuts off an unseen answer and its suffix', async t => {
    const batch = [send('hello', '我先看一下。'), first, quiet('pause'),
      send('guess', '北门 418。'), fileRead('west', 'west.txt')];
    const steps = [batch, [send('answer', '北门 817。')], [quiet('end')]];
    const { h, reads, gates } = first.name === 'read'
      ? await fileScene(t, steps) : { h: await setup(t, steps) };
    if (reads) {
      gates[0].resolve();
      await until(() => reads.length > 1 || !!saved(h, 'north'), 'no file result');
      assert.equal(reads.length, 1);
    } else {
      h.hear('看通知。');
      await until(() => h.device.length === 1, 'command not started');
      h.device[0].stdout.write('北门 817');
      h.device[0].finish();
    }
    await h.idle(3);
    assert.deepEqual(delivered(h), ['我先看一下。', '北门 817。']);
    const row = saved(h, 'north');
    assert.deepEqual(row.returns.map(r => r.toolCallId), ['hello', 'north', 'pause']);
    assert.deepEqual(row.units, ['hello']);
    assert.match(text(receipt(h.requests[1], 'north')), /北门 817/);
    assert.doesNotMatch(JSON.stringify(h.history()), /北门 418|guess|west\.txt/);
    assert.deepEqual(h.events.filter(e => e.type === 'direct-prefix').map(e => e.data), [{ omitted: 2 }]);
  });
}

for (const mode of ['withdraw', 'pending', 'open']) {
  test('read visibility at the file boundary: ' + mode, async t => {
    const withdraw = mode === 'withdraw';
    const steps = withdraw
      ? [[fileRead('north')], [quiet('stop')], [quiet('end')]]
      : [filePair(), [quiet('first')], [quiet('open')], [quiet('end')]];
    const h = await setup(t, steps, { delayed: true });
    const stat = h.hold(), readGate = h.hold(), touched = [];
    let checking = false;
    h.root.provide('fs', {
      async resolve(name, { cwd }) { return join(cwd, name); },
      processPath: path => path,
      async stat(path) {
        checking = true;
        if (withdraw || (mode === 'pending' && path.endsWith('west.txt'))) await stat.promise;
        return { type: 'file', size: 10, version: '1' };
      },
      async readText(path) {
        touched.push(path);
        if (path.endsWith('west.txt')) await readGate.promise;
        return path.endsWith('west.txt') ? '西门 161' : '北门 817';
      },
    });
    await h.start();
    h.hear('看取件通知。');
    await until(() => checking, 'stat did not start');
    if (withdraw) {
      h.hear('不用读了。');
      await whileReading(h, 2);
      assert.doesNotMatch(visible(h.requests[1]), /north\.txt|817/);
      stat.resolve();
      await h.idle(3);
      assert.deepEqual(touched, []);
      assert.equal(h.runtime.snapshot().progress, 0);
      assert.equal(receipt(h.requests[2], 'north').isError, true);
    } else {
      await whileReading(h, 2);
      const open = h.requests[1];
      assert.equal(touched.length, mode === 'open' ? 2 : 1);
      assert.doesNotMatch(visible(open), /west\.txt/);
      assert.match(text(receipt(open, 'north')), /817/);
      assert(!receipt(open, 'west'));
      assert.doesNotMatch(visible(open), /161/);
      stat.resolve();
      readGate.resolve();
      await h.idle(3);
      assert.match(text(receipt(h.requests[2], 'west')), /161/);
    }
  });
}

test('an old recollection cannot become another sentence from the speaker', async t => {
  const h = await setup(t, [[quiet('end')]]);
  h.box.recall = () => ({ text:'上周说过「改地址」。' });
  h.hear('这回只要日期');
  await h.idle(1);
  const [memory, address, input] = h.requests[0].messages.slice(-3);
  assert.equal(address.source.form, 'address');
  assert.equal(memory.role, 'assistant');
  assert.deepEqual(JSON.parse(text(memory)), { recalled:'上周说过「改地址」。' });
  assert.equal(input.role, 'user');
  assert.match(text(input), /这回只要日期/);
  assert.doesNotMatch(text(input), /改地址/);
  const raw = h.history();
  const first = raw.accounts[raw.active][0];
  assert.equal(first.recalled, '上周说过「改地址」。');
  assert.equal(first.arrival.id, input.id);
  assert.doesNotMatch(text(first.arrival), /改地址/);
  assert.equal(h.peer.length, 0);
});

import { lstatSync, readdirSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
const names = ['会议记录', '明早班次', '票据(一)', '记录-9.txt', '时间.二', 'A.B', '脚本', '旧文档',
  '共同资料', '资料', '私密记录', '记忆.md', '.hidden', '外部消息', '另一个名字'];
const projected = q => q.messages.filter(m => m.source?.form === 'files').flatMap(m => JSON.parse(text(m)).files);
const addresses = q => projected(q).map(x => x.file_path);
const capture = q => q.messages.filter(m => m.source?.form === 'files');

async function desk(t, steps) {
  const h = await setup(t, steps, { delayed: true });
  const dir = join(h.home, 'her'), opened = [], listed = [];
  for (const [i, name] of names.entries()) writeFileSync(join(dir, name), '第' + i + '份');
  mkdirSync(join(dir, '子目录'), { recursive: true });
  writeFileSync(join(dir, '子目录', '会议记录'), '子目录同名');
  const info = path => {
    const stat = lstatSync(path);
    return { type: stat.isFile() ? 'file' : stat.isSymbolicLink() ? 'symlink' : 'directory',
      size: stat.size, version: String(stat.mtimeMs) };
  };
  h.root.provide('fs', {
    async resolve(name, { cwd }) { assert.equal(cwd, dir); return resolve(cwd, name); },
    processPath: path => path,
    async listDir(path) {
      assert.equal(path, dir);
      listed.push(path);
      return readdirSync(path).map(name => ({ name, ...info(join(path, name)) }));
    },
    async lstat(name, { cwd }) { assert.equal(cwd, dir); return info(join(cwd, name)); },
    async stat(path) { return info(path); },
    async readText(path) { opened.push(path); return readFileSync(path, 'utf8'); },
    async writeText(path, body) { writeFileSync(path, body); return info(path); },
  });
  await h.start();
  return { h, opened, dir, listed };
}

test('only the named root objects of the current private input appear', async t => {
  const { h, opened } = await desk(t, [[quiet('first')], [quiet('second')], [quiet('other')]]);
  h.hear('查一下 会议记录、明早班次。');
  await h.idle(1);
  const first = h.requests[0];
  assert.deepEqual(addresses(first), ['会议记录','明早班次']);
  assert(!capture(first).some(m => /旧文档|私密记录|子目录|\.hidden/.test(text(m))));
  assert(first.tools.some(t => t.name === 'bash'));
  assert(first.tools.some(t => t.name === 'read'));
  const path = first.tools.find(t => t.name === 'read').parameters.properties.file_path;
  assert.equal(path.examples, undefined);
  assert.equal(path.enum, undefined);
  assert.equal(opened.length, 0);
  assert(!JSON.stringify(h.history()).includes('"form":"files"'));
  h.hear('那份先放一放。');
  await h.idle(2);
  assert.deepEqual(addresses(h.requests[1]), []);
  h.qq.owner = '3';
  h.hear('第二个说一下。');
  await h.idle(3);
  assert.deepEqual(addresses(h.requests[2]), []);
  assert.doesNotMatch(visible(h.requests[2]), /会议记录|明早班次/);
});

test('hidden memory, directories, paths and partial names are not projected', async t => {
  const { h, opened } = await desk(t, [[quiet('skip')]]);
  h.hear('看 记忆.md、.hidden、子目录、子目录/会议记录、https://ex.invalid/脚本、A.B-other、共同资料，还有 另一个名字的部分。');
  await h.idle(1);
  const output = addresses(h.requests[0]);
  assert.deepEqual(output, ['共同资料']);
  assert.equal(opened.length, 0);
});

test('a later check sees changed size only; the tool can still read a different address', async t => {
  const { h, dir, opened, listed } = await desk(t, [
    [call('write', 'write', { file_path:'会议记录', content:'新版本，六点见面' })],
    [fileRead('new', '脚本')], [quiet('end')],
  ]);
  h.hear('去更新 会议记录。');
  await h.idle(3);
  assert.deepEqual(projected(h.requests[0]), [{ file_path:'会议记录', bytes:Buffer.byteLength('第0份') }]);
  const now = [{ file_path:'会议记录', bytes:Buffer.byteLength('新版本，六点见面') }];
  assert.deepEqual(projected(h.requests[1]), now);
  assert.deepEqual(projected(h.requests[2]), now);
  assert.deepEqual(opened, [join(dir, '脚本')]);
  assert.equal(listed.length, 1);
});

test('native host messages admit only the current text and preserve the file tool surface', async t => {
  const { h, dir } = await desk(t, [[quiet('end')]]);
  const id = h.runtime.id;
  const agent = { session: { id, header: { id, cwd: dir, agentPreset: 'dot-chat' } } };
  const users = new Map([[id, agent]]);
  h.root.provide('agents', users);
  const user = createUserMessage({ source:{kind:'user'}, content:[{type:'text', text:'请看 明早班次。'}] });
  h.root.emit('agent/inbox/inserted', { agent, message:user });
  const outcome = await h.root.waterfall('agent/pre-step',
    { agent, messages:[user], signal:new AbortController().signal }, () => ({kind:'enter'}));
  assert.deepEqual(outcome, {kind:'reject'});
  await h.idle(1);
  assert.deepEqual(addresses(h.requests[0]), ['明早班次']);
  const [observation, input] = h.requests[0].messages.slice(-2);
  assert.equal(input.source.place, 'dsh');
  assert.equal(input.source.replyTo, 'owner');
  assert.equal(observation.source.form, 'files');
  assert.deepEqual(JSON.parse(text(observation)).replyTo, {tool:'send', to:'owner'});
});

test('unquoted names in a single sentence in their original order', async t => {
  const { h } = await desk(t, [[quiet('done')]]);
  h.hear('先看记录-9.txt和时间.二，再看会议记录。');
  await h.idle(1);
  assert.deepEqual(addresses(h.requests[0]), ['记录-9.txt', '时间.二']);
});

test('an owner typing in DSH can see stderr without starting a second process', async t => {
  const { h, dir } = await desk(t, [
    [read('front')], [send('status', '已处理 37 项。')], [quiet('hold')], [quiet('done')],
  ]);
  const id = h.runtime.id;
  const agent = { session: { id, header: { id, cwd: dir, agentPreset: 'dot-chat' } } };
  h.root.provide('agents', new Map([[id, agent]]));
  const type = async value => {
    const message = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: value }] });
    h.root.emit('agent/inbox/inserted', { agent, message });
    const decision = await h.root.waterfall('agent/pre-step',
      { agent, messages: [message], signal: new AbortController().signal }, () => assert.fail('unexpected host step'));
    assert.deepEqual(decision, { kind: 'reject' });
  };
  await type('跑一遍检查。');
  await until(() => h.device.length === 1, 'foreground command missing');
  assert.equal(h.runtime.scope().speakers.size, 0);
  const process = h.device[0];
  process.stderr.write('已处理 12 项。\n');
  process.stderr.write('已处理 37 项。');
  await wait(50);
  assert.equal(h.requests.length, 1);
  await type('现在查到哪里了？');
  await until(() => h.requests.length === 3 && !h.runtime.snapshot().thinking, 'no response during the command');
  const interim = h.requests[1];
  const pending = interim.messages.find(m => m.toolCallId === 'front');
  assert.deepEqual(JSON.parse(text(pending)), { state: 'pending', partial: '已处理 12 项。\n已处理 37 项。' });
  assert(!interim.tools.some(tool => tool.name === 'bash'));
  assert.deepEqual(h.peer, [{ to: 'user:2', value: '已处理 37 项。' }]);
  assert.equal(h.runtime.snapshot().progress, 0);
  assert.equal(h.device.length, 1);
  assert.equal(process.stops, 0);
  assert.equal(process.exited, false);
  process.stderr.write('\n已完成。');
  process.finish();
  await h.idle(4);
  const receipts = Object.values(h.history().accounts).flat().flatMap(row => row.returns ?? []);
  const original = receipts.filter(m => m.toolCallId === 'front');
  assert.equal(original.length, 1);
  assert.equal(text(original[0]), '已处理 12 项。\n已处理 37 项。\n已完成。\n[exit code: 0]');
  assert.equal(h.device.length, 1);
});

test('background output advances independently of the foreground stderr snapshot', async t => {
  let jobId;
  const next = id => async function* (request) {
    const tool = request.tools.find(t => t.name === 'job_output');
    const [handle] = tool.parameters.properties.job_id.enum;
    jobId ??= handle;
    assert.deepEqual(tool.parameters.properties.job_id.enum, [jobId]);
    yield { type: 'block-end', index: 0, block: call(id, 'job_output', { job_id: jobId }) };
    yield { type: 'finish', reason: { kind: 'tool-calls' } };
  };
  const h = await setup(t, [
    [call('back', 'bash', { command: 'fixture', run_in_background: true })], [read('front')],
    next('page-one'), [quiet('wait-one')], next('page-two'), [quiet('wait-two')],
    [quiet('done-front')], [quiet('done-back')],
  ]);
  h.hear('同时检查两份记录。');
  await until(() => h.device.length === 2, 'both processes must be live');
  const [background, foreground] = h.device;
  background.stdout.write('第一段');
  foreground.stderr.write('另一个进程的进度');
  h.hear('读一下后台新增内容。');
  await until(() => h.requests.length === 4 && !h.runtime.snapshot().thinking, 'first output did not arrive');
  background.stderr.write('第二段');
  h.hear('再读一次新增内容。');
  await until(() => h.requests.length === 6 && !h.runtime.snapshot().thinking, 'second output did not arrive');
  assert.notEqual(jobId, 'front');
  assert.notEqual(jobId, 'back');
  for (const request of [h.requests[2], h.requests[4]]) {
    const pending = request.messages.find(m => m.toolCallId === 'front');
    assert.deepEqual(JSON.parse(text(pending)), { state: 'pending', partial: '另一个进程的进度' });
    assert(!request.tools.some(tool => tool.name === 'bash'));
  }
  const receipts = Object.values(h.history().accounts).flat().flatMap(row => row.returns ?? []);
  assert.deepEqual(receipts.filter(m => m.toolCallId.startsWith('page-')).map(text), ['第一段', '第二段']);
  assert.equal(h.device.length, 2);
  assert.equal(h.runtime.snapshot().inFlight, 1);
  assert.equal(background.exited, false);
  assert.equal(foreground.exited, false);
  foreground.finish();
  await until(() => h.requests.length === 7 && !h.runtime.snapshot().thinking, 'foreground did not settle');
  background.finish();
  await h.idle(8);
  assert.equal(h.device.length, 2);
});

const deliveryRetry = id => call(id, 'retry_delivery');
const remoteRefusal = () => Object.assign(Error('远端诊断文本'), {
  code: 'QQ_REMOTE_REJECTED', retcode: 100,
});

test('only the undelivered suffix can be sent to the original recipient after a refusal', async t => {
  const h = await setup(t, [
    [send('original', '第一条', '第二条', '第三条')], [deliveryRetry('retry')], [quiet('end')],
  ]);
  h.qq.onSend = (to, value) => {
    if (h.attempts.length === 2) throw remoteRefusal();
    h.peer.push({ to, value });
    return { sent: 1 };
  };
  h.hear('分三条告诉我。');
  await h.idle(3);
  assert.deepEqual(h.requests[1].tools.map(tool => tool.name).sort(), ['quiet', 'retry_delivery']);
  assert.doesNotMatch(visible(h.requests[1]), /远端诊断文本/);
  assert.deepEqual(delivered(h), ['第一条', '第二条', '第三条']);
  assert.deepEqual(h.attempts.map(m => m.value), ['第一条', '第二条', '第二条', '第三条']);
  assert(h.attempts.every(m => m.to === 'user:2'));
  assert.deepEqual(saved(h, 'original').delivery[0].bubbles, ['confirmed', 'failed', 'unsent']);
  assert.deepEqual(saved(h, 'retry').units, ['retry']);
});

test('a repeated refusal leaves the same text undelivered without another judgment', async t => {
  const h = await setup(t, [[send('original', '甲')], [deliveryRetry('retry')]]);
  h.qq.onSend = () => { throw remoteRefusal(); };
  h.hear('把甲发给我。');
  await h.idle(2);
  assert.deepEqual(h.attempts.map(m => m.value), ['甲', '甲']);
  assert.deepEqual(delivered(h), []);
  assert.deepEqual(saved(h, 'retry').units, []);
});

for (const choice of [
  [call('extra', 'retry_delivery', { to: 'group:3' })],
  [deliveryRetry('a'), deliveryRetry('b')],
  [deliveryRetry('c'), quiet('d')],
]) {
  test('a refusal cannot authorize extra arguments or multiple actions: ' + choice[0].id, async t => {
    const h = await setup(t, [[send('original', '甲')], choice]);
    h.qq.onSend = () => { throw remoteRefusal(); };
    h.hear('告诉我结果。');
    await h.idle(2);
    assert.equal(h.attempts.length, 1);
    assert.deepEqual(delivered(h), []);
  });
}

test('a fresh request revokes an outstanding retry and can still read and reply', async t => {
  let decision;
  const h = await setup(t, [[send('old', '旧结果')], async function* () {
    await decision.promise;
    yield { type: 'block-end', index: 0, block: deliveryRetry('stale') };
    yield { type: 'finish', reason: { kind: 'tool-calls' } };
  }, [read('new')], [send('answer', '新结果')], [quiet('end')]]);
  decision = h.hold();
  h.qq.onSend = (to, value) => {
    if (value === '旧结果') throw remoteRefusal();
    h.peer.push({ to, value });
    return { sent: 1 };
  };
  h.hear('把旧结果发给我。');
  await until(() => h.requests.length === 2, 'retry not offered');
  h.hear('先别发了，帮我查新的。');
  await until(() => h.requests[1].signal.aborted, 'old choice remained active');
  decision.resolve();
  await until(() => h.device.length === 1, 'new read did not start');
  h.device[0].finish();
  await h.idle(5);
  assert.deepEqual(h.attempts.map(m => m.value), ['旧结果', '新结果']);
  assert.deepEqual(delivered(h), ['新结果']);
  assert(!h.requests[2].tools.some(tool => tool.name === 'retry_delivery'));
});

for (const during of [false, true]) {
  test('an independent observation survives a refusal ' + (during ? 'during the choice' : 'after a second rejection'), async t => {
    let decision;
    const retry = during ? async function* () {
      await decision.promise;
      yield { type: 'block-end', index: 0, block: deliveryRetry('stale') };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
    } : [deliveryRetry('retry')];
    const { h, gates } = await fileScene(t, [
      [fileRead('north')], [send('opening', '我在查。')], retry,
      [send('answer', '北门 817。')], [quiet('end')],
    ]);
    decision = h.hold();
    h.qq.onSend = (to, value) => {
      if (value === '我在查。') throw remoteRefusal();
      h.peer.push({ to, value });
      return { sent: 1 };
    };
    if (during) await until(() => h.requests.length === 3, 'retry choice did not start');
    else await whileReading(h, 3);
    gates[0].resolve();
    if (during) {
      await until(() => h.requests[2].signal.aborted, 'old reply survived the file observation');
      decision.resolve();
    }
    await h.idle(5);
    assert.match(text(receipt(h.requests[3], 'north')), /817/);
    assert(h.requests[3].tools.some(tool => tool.name === 'send'));
    assert(!h.requests[3].tools.some(tool => tool.name === 'retry_delivery'));
    assert.deepEqual(delivered(h), ['北门 817。']);
    assert.equal(h.attempts.length, during ? 2 : 3);
  });
}

// Declining or losing a receipt must not run the next call in the same batch.
// Its original arguments are available only for a fresh, explicit choice.
{
  async function interruptedBatch(t, steps, refused = false) {
    const h = await setup(t, [[send('notice', '我去查。'), read('r')], ...steps]);
    h.qq.onSend = () => {
      if (refused) throw remoteRefusal();
      throw Object.assign(Error('回执丢失'), { sent: true });
    };
    h.hear('先回我一句，再查通知。');
    await until(() => h.requests.length >= (refused ? 3 : 2) || !h.runtime.busy, 'choice after failed send');
    assert.equal(h.requests.length, refused ? 3 : 2, 'the blocked read needs a fresh choice');
    assert.equal(h.device.length, 0);
    assert.deepEqual(h.attempts.map(m => m.value), refused ? ['我去查。', '我去查。'] : ['我去查。']);
    assert.deepEqual(saved(h, 'notice').units, []);
    const blocked = receipt(h.requests[1], 'r');
    assert.equal(blocked.isError, true);
    assert.match(text(blocked), /前一条发送尚未完整确认/);
    assert.deepEqual(h.requests[1].tools.map(tool => tool.name).sort(),
      refused ? ['bash', 'quiet', 'retry_delivery'] : ['bash', 'quiet']);
    return h;
  }

  for (const refused of [false, true]) {
    test('a blocked sibling needs a fresh choice after ' + (refused ? 'two refusals' : 'an unknown receipt'), async t => {
      const choice = Promise.withResolvers();
      const select = async function* () {
        await choice.promise;
        yield { type: 'block-end', index: 0, block: read('chosen') };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
      };
      const steps = [...(refused ? [[deliveryRetry('retry')]] : []), select, [quiet('end')]];
      const h = await interruptedBatch(t, steps, refused);
      t.after(() => choice.resolve());
      if (refused) {
        await until(() => h.requests.length >= 3 || !h.runtime.busy, 'choice after repeated refusal');
        assert.equal(h.requests.length, 3);
        assert.deepEqual(h.requests[2].tools.map(tool => tool.name).sort(), ['bash', 'quiet']);
        assert.deepEqual(saved(h, 'retry').units, []);
      }
      assert.equal(h.device.length, 0);
      assert.equal(h.attempts.length, refused ? 2 : 1);
      choice.resolve();
      await until(() => h.device.length || !h.runtime.busy, 'explicit selection of the original read');
      assert.equal(h.device.length, 1);
      assert.equal(h.device[0].options.argv.at(-1), 'cat notice.txt');
      h.device[0].finish();
      await h.idle(steps.length + 1);
      assert.equal(h.device.length, 1);
      assert.equal(h.attempts.length, refused ? 2 : 1);
      assert.equal(receipt(h.requests.at(-1), 'chosen').isError, false);
      assert.deepEqual(delivered(h), []);
    });
  }

  for (const [label, action] of [
    ['a different command', call('changed', 'bash', { command: 'cat other.txt' })],
    ['an extra argument', call('expanded', 'bash', { command: 'cat notice.txt', run_in_background: true })],
    ['an unrelated action', fileRead('other', 'other.txt')],
    ['a repeated send', send('repeat', '我去查。')],
    ['a retry of an uncertain send', deliveryRetry('uncertain')],
    ['quiet', quiet('stop')],
  ]) {
    test('an unknown receipt cannot release a blocked sibling through ' + label, async t => {
      const h = await interruptedBatch(t, [[action]]);
      await until(() => !h.runtime.busy || h.device.length, 'selection did not settle');
      assert.equal(h.device.length, 0);
      assert.equal(h.requests.length, 2);
      assert.equal(h.attempts.length, 1);
      assert.deepEqual(delivered(h), []);
      assert(!saved(h, action.id) || action.name === 'quiet');
    });
  }

  test('an incoming withdrawal cancels the choice of the blocked sibling', async t => {
    const choice = Promise.withResolvers();
    const h = await interruptedBatch(t, [async function* () {
      await choice.promise;
      yield { type: 'block-end', index: 0, block: read('stale') };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
    }, [quiet('end')]]);
    t.after(() => choice.resolve());
    h.hear('不用查了，别再发。');
    assert.equal(h.requests[1].signal.aborted, true);
    choice.resolve();
    await h.idle(3);
    assert.match(visible(h.requests[2]), /不用查了/);
    assert(!h.requests[2].tools.some(tool => tool.name === 'retry_delivery'));
    assert.equal(h.device.length, 0);
    assert.equal(h.attempts.length, 1);
    assert(!saved(h, 'stale'));
  });
}

for (const outcome of ['refused', 'unknown', 'partial', 'confirmed']) {
  test('delivery snapshot follows the actual channel receipt: ' + outcome, async t => {
    const h = await setup(t, [[send('result', '甲', '乙')], [quiet('done')]]);
    h.qq.onSend = (to, value) => {
      if (outcome === 'unknown') throw Object.assign(Error('timeout'), { sent: true });
      if (outcome === 'refused' || (outcome === 'partial' && value === '乙')) throw remoteRefusal();
      h.peer.push({ to, value });
      return { sent: 1 };
    };
    h.hear('发这两句给我。');
    await h.idle(outcome === 'unknown' ? 1 : 2);
    assert.equal(h.runtime.snapshot().delivery, outcome);
    assert.deepEqual(delivered(h), outcome === 'confirmed' ? ['甲', '乙'] : outcome === 'partial' ? ['甲'] : []);
  });
}

async function* cutOff() {
  yield { type: 'block-end', index: 0, block: send('cut', 'never dispatch this draft') };
  yield { type: 'finish', reason: { kind: 'max-tokens' } };
}

test('a truncated decision brings back the real receipt once, with no draft or repeated operation', async t => {
  const h = await setup(t, [[read('r')], cutOff, [send('final', '读到了')], '']);
  h.hear('读给我听');
  await until(() => h.device.length === 1, 'no device');
  h.device[0].stdout.write('现场结果');
  h.device[0].finish();
  await h.idle(4);
  assert.equal(h.device.length, 1);
  assert.deepEqual(h.peer, [{ to: 'user:2', value: '读到了' }]);
  const again = h.requests[2];
  assert.match(visible(again), /现场结果/);
  assert.deepEqual(JSON.parse(text(again.messages.at(-1))), { generation: { finish: 'max-tokens', dispatched: 0 } });
  assert.doesNotMatch(visible(again), /never dispatch/);
  assert.doesNotMatch(JSON.stringify(h.history()), /never dispatch|max-tokens/);
  assert.doesNotMatch(visible(h.requests[3]), /max-tokens/);
});

test('a second truncation stops and a later arrival starts cleanly', async t => {
  const h = await setup(t, [cutOff, cutOff, '']);
  h.hear('做一张图');
  await until(() => h.requests.length >= 2 && !h.runtime.busy, 'did not stop');
  assert.equal(h.requests.length, 2);
  assert.equal(h.runtime.snapshot().error, 'generation/MAX_TOKENS');
  h.hear('我先想想');
  await h.idle(3);
  assert.doesNotMatch(visible(h.requests[2]), /max-tokens/);
  assert.deepEqual(h.attempts, []);
});

test('no truncation retry after a send', async t => {
  const h = await setup(t, [[send('once', '收好')], cutOff]);
  h.hear('说一句');
  await until(() => h.requests.length >= 2 && !h.runtime.busy, 'did not finish');
  assert.equal(h.requests.length, 2);
  assert.deepEqual(h.attempts, [{ to: 'user:2', value: '收好' }]);
});

test('withdrawal cancels an in-progress correction of a truncated response', async t => {
  const h = await setup(t, [cutOff, async function*() {
    await gate.promise;
    yield { type: 'block-end', index: 0, block: read('obsolete') };
    yield { type: 'finish', reason: { kind: 'tool-calls' } };
  }, '']);
  const gate = h.hold();
  h.hear('找一找');
  await until(() => h.requests.length === 2, 'no new observation');
  h.hear('不用了');
  await until(() => h.requests[1].signal.aborted, 'late decision stayed current');
  gate.resolve();
  await h.idle(3);
  assert.deepEqual(h.device, []);
  assert.deepEqual(h.attempts, []);
  assert.doesNotMatch(visible(h.requests[2]), /max-tokens/);
});

for (const origin of ['dsh', 'user:2']) {
  test('an interrupted private lookup keeps its source evidence through delivery on ' + origin, async t => {
    const h = await setup(t, [[read('pending')], [send('chat', '我也喜欢窗边的光')], [quiet('pause')],
      [send('answer', '书名和作者都找到了')], [quiet('done')], 'idle']);
    const ask = words => origin === 'dsh'
      ? h.runtime.deliver({ kind: 'message', from: 'owner', place: 'dsh', replyTo: 'owner', text: '[他]：' + words },
        { words: [words] })
      : h.hear(words);
    const remembered = '那篇昨天推荐的散文是《桥》';
    h.box.experience = ({ words }) => words.includes('帮我找昨天的散文') ?
      { past: [{ at: 123, who: 'her', said: remembered }] } : undefined;
    await ask('帮我找昨天的散文');
    await until(() => h.device.length === 1, 'the first action did not begin');
    await ask('你喜欢坐窗边吗？');
    await until(() => h.requests.length === 3 && h.peer.length === 1 &&
      h.runtime.snapshot().inFlight === 1 && !h.runtime.snapshot().thinking, 'failed to finish the live chat');
    const during = h.requests[1].messages;
    const anchor = during.findIndex(m => m.role === 'user' && text(m).includes('帮我找昨天'));
    const before = during[anchor - 1];
    assert.equal(before?.role, 'assistant');
    assert.match(text(before), /昨天推荐的散文/);
    assert.match(visible(h.requests[1]), /你喜欢坐窗边吗/);
    assert.equal(h.device.length, 1);
    h.device[0].stdout.write('原文与作者');
    h.device[0].finish();
    await h.idle(5);
    assert.match(visible(h.requests[3]), /昨天推荐的散文/);
    assert.match(visible(h.requests[3]), /原文与作者/);
    assert.equal(h.device.length, 1);
    assert.deepEqual(h.peer.map(p => p.value), ['我也喜欢窗边的光', '书名和作者都找到了']);
    assert(!JSON.stringify(h.history()).includes(remembered));
    await ask('明天想吃什么？');
    await h.idle(6);
    assert(!visible(h.requests[5]).includes(remembered));
  });
}

test('withdrawal during a lookup cannot replay a pending answer, even with earlier evidence', async t => {
  const h = await setup(t, [[read('a')], [quiet('pause')], [quiet('close')], 'idle']);
  h.box.experience = ({ words }) => words.includes('查上次那条通知') ?
    { past: [{ at: 123, who: 'her', said: '上次是东门' }] } : undefined;
  h.hear('查上次那条通知');
  await until(() => h.device.length === 1, 'device not running');
  h.hear('不用发了，我已经知道了');
  await until(() => h.requests.length === 2 && !h.runtime.snapshot().thinking, 'withdrawal not received');
  h.device[0].stdout.write('现在是西门');
  h.device[0].finish();
  await h.idle(3);
  assert.match(visible(h.requests[2]), /现在是西门/);
  assert.match(visible(h.requests[2]), /不用发了/);
  assert.equal(h.device.length, 1);
  assert.deepEqual(h.attempts, []);
  h.hear('午饭想吃什么？');
  await h.idle(4);
  assert.doesNotMatch(visible(h.requests[3]), /上次是东门/);
});

test('a bound recollection follows neither a different owner nor a new personal session', async t => {
  const h = await setup(t, [[read('a')], 'idle', 'idle']);
  h.box.experience = ({ words }) => words.includes('看上次的记录') ?
    { past: [{ at: 123, who: 'her', said: '仅本人原话' }] } : undefined;
  h.hear('看上次的记录');
  await until(() => h.device.length === 1, 'device not running');
  h.qq.owner = '3';
  h.hear('你在做什么？');
  await until(() => h.requests.length === 2 && !h.runtime.snapshot().thinking, 'new owner missing');
  h.device[0].finish();
  await h.idle(2);
  assert.doesNotMatch(visible(h.requests[1]), /仅本人原话|看上次的记录/);
  assert.deepEqual(h.attempts, []);
});

test('a live private recall stays bounded and unique through several interruptions', async t => {
  const h = await setup(t, [[read('a')], 'idle', 'idle', 'idle']);
  const reply = { past: [{ at: 123, who: 'her', said: '旧通知' }] };
  h.box.experience = () => reply;
  h.hear('查一下');
  await until(() => h.device.length === 1, 'device not running');
  h.hear('还有一个问题');
  await until(() => h.requests.length === 2 && !h.runtime.snapshot().thinking, 'interruption missing');
  h.hear('你怎么想？');
  await until(() => h.requests.length === 3 && !h.runtime.snapshot().thinking, 'second interruption missing');
  h.device[0].finish();
  await h.idle(4);
  for (const request of h.requests) {
    const past = request.messages.filter(m => m.role === 'assistant' && text(m).includes('旧通知'));
    assert.equal(past.length, 1);
  }
  assert.equal(h.device.length, 1);
  assert(!JSON.stringify(h.history()).includes('旧通知'));
});


test('a private acknowledgement can be followed by an independent stop before the process returns', async t => {
  const h = await setup(t, [
    [read('front')], [send('ack', '好，我来停掉。')], [kill('stop', 'front')], [quiet('hold')], 'idle',
  ]);
  h.hear('帮我跑一下。');
  await until(() => h.device.length === 1, 'missing process');
  await wait(80);
  assert.equal(h.requests.length, 1);
  h.hear('不用了，现在停止。');
  await until(() => h.requests.length === 4 && h.runtime.snapshot().inFlight === 1, 'missing stop decision');
  assert.equal(h.device[0].stops, 1);
  assert.equal(h.device[0].exited, false);
  assert.equal(h.device.length, 1);
  assert.deepEqual(h.peer.map(m => m.value), ['好，我来停掉。']);
  h.device[0].finish({ signal: 'SIGTERM' });
  await h.idle(5);
  assert.equal(h.device[0].stops, 1);
  assert.equal(h.runtime.snapshot().progress, 0);
});

test('a completed private read survives a new question without renewing write evidence', async t => {
  const { h, gates, reads } = await fileScene(t, [
    [fileRead('first')], [quiet('waiting')], [quiet('listening')], [send('reply', '北门 817。')], 'idle',
  ]);
  let observed = 0;
  h.root.on('fs/observed', () => { observed++; });
  await whileReading(h, 2);
  h.hear('顺便聊聊午饭呀');
  await whileReading(h, 3);
  gates[0].resolve();
  await h.idle(5);
  assert.equal(reads.length, 1);
  assert.match(text(receipt(h.requests[3], 'first')), /北门 817/);
  assert.doesNotMatch(text(saved(h, 'first').returns[0]), /817/);
  assert.equal(observed, 0);
  assert.deepEqual(delivered(h), ['北门 817。']);
});

test('an interrupted file still requires the same version', async t => {
  const { h, gates, reads, north } = await fileScene(t, [
    [fileRead('first')], [quiet('waiting')], [quiet('listening')], 'idle',
  ]);
  await whileReading(h, 2);
  h.hear('顺便聊聊午饭呀');
  await whileReading(h, 3);
  writeFileSync(north, '北门 819');
  gates[0].resolve();
  await h.idle(4);
  assert.equal(reads.length, 1);
  const result = receipt(h.requests[3], 'first');
  assert.equal(result.isError, true);
  assert.doesNotMatch(text(result), /817|819/);
});

test('a second large page after a desktop interruption still shows the first request and the change', async t => {
  const fetch = id => call(id, 'web_fetch', { url: 'https://example.invalid/' + id });
  let pause;
  const h = await setup(t, [[fetch('first')], async function* () {
    await pause.promise;
    yield { type: 'finish', reason: { kind: 'stop' } };
  }, [fetch('second')], [fetch('third')], [quiet('end')], [fetch('next')], [quiet('stop')]]);
  pause = h.hold();
  const visits = [];
  h.root.provide('web', {
    fetchReady: () => true,
    fetch: async ({ url }) => {
      visits.push(url);
      return { url, statusCode: 200, body: { kind: 'text', content: '正文'.repeat(24000) + '完整的末尾' } };
    },
  });
  const ask = words => h.runtime.deliver({kind:'message', from:'owner', place:'dsh', replyTo:'owner',
    text:'[他]：' + words}, { words: [words] });
  await ask('查去美术馆的交通');
  await until(() => h.requests.length === 2, 'first page missing');
  await ask('改成只查地铁。你喜欢坐车吗？');
  await until(() => h.requests.length >= 3, 'interruption lost');
  pause.resolve();
  await h.idle(5);
  const request = h.requests[4];
  assert.match(visible(request), /查去美术馆的交通/);
  assert.match(visible(request), /改成只查地铁/);
  assert.deepEqual(request.messages.filter(m => m.role === 'tool').map(m => m.toolCallId), ['first','second','third']);
  assert.match(text(request.messages.at(-1)), /完整的末尾/);
  assert.equal(visits.length, 3);
  await ask('另找一件事');
  await h.idle(7);
  assert.doesNotMatch(visible(h.requests[6]), /查去美术馆的交通|改成只查地铁/);
  assert.equal(visits.length, 4);
});

test('the owner speaking while a read returns preserves the observation only for this recipient', async t => {
  const { h, reads, gates } = await fileScene(t, [
    [fileRead('first')], [quiet('wait')], [call('foreign', 'send', { to: 'group:7', bubbles: ['北门 817'] })], 'idle', 'idle',
  ], { quietMs: 130 });
  await whileReading(h, 2);
  h.hear('先聊两句');
  gates[0].resolve();
  await until(() => saved(h, 'first'), 'read not recorded');
  assert.equal(h.requests.length, 2);
  await h.idle(4);
  assert.equal(reads.length, 1);
  assert.match(text(receipt(h.requests[2], 'first')), /北门 817/);
  assert.deepEqual(h.attempts, []);
  assert.doesNotMatch(JSON.stringify(saved(h, 'first')), /817/);
  h.hear('新一轮');
  await h.idle(5);
  assert.doesNotMatch(text(receipt(h.requests[4], 'first')), /817/);
});

test('a brief VM tail is coalesced using the actual opening delay without delaying its terminal event', async t => {
  const h = await setup(t, [async function* () {
    await wait(220);
    yield { type: 'block-end', index: 0, block: read('brief') };
    yield { type: 'finish', reason: { kind: 'tool-calls' } };
  }, 'idle', '']);
  h.hear('看一眼结果。');
  await until(() => h.device.length === 1, 'missing VM');
  h.device[0].stdout.write('items 12');
  await wait(75);
  assert.equal(h.requests.length, 1);
  h.device[0].finish();
  await h.idle(3);
  assert.equal(h.runtime.snapshot().progress, 0);
  assert.match(visible(h.requests[1]), /items 12/);
  const times = h.events.filter(e => /^direct-model-(start|end)$/.test(e.type));
  assert.deepEqual(times.map(e => e.data.generation), [1, 1, 2, 2, 3, 3]);
  assert.deepEqual(h.requests[2].messages, h.requests[1].messages);
  assert.deepEqual(h.requests[2].tools.map(t => t.name).sort(), ['quiet', 'send']);
  assert.equal(h.events.filter(e => e.type === 'direct-expression').length, 1);
  assert.deepEqual(h.attempts, []);
  assert.deepEqual(h.events.filter(e => e.type === 'direct-tool-start').map(e => e.data.callId), ['brief']);
});


for (const outcome of ['confirmed','rejected','unknown','partial','partial-refusal']) {
  test('a device result and '+outcome+' receipt belong to the same private exchange',async t=>{
    const gate=Promise.withResolvers();
    const h=await setup(t,[
      [read('run')], [send('greeting','橘猫','喜欢它的耳朵')], [send('result','北门 817')], 'idle'
    ]);
    let sends=0;
    h.qq.onSend=async(to,value)=>{
      if(value==='北门 817'){ h.peer.push({to,value});return {sent:1}; }
      sends++;
      if(outcome.startsWith('partial') && sends===1){h.peer.push({to,value});return {sent:1};}
      await gate.promise;
      if(outcome==='unknown'||outcome==='partial')throw Object.assign(Error('missing acknowledgement'),{sent:true});
      if(outcome==='rejected'||outcome==='partial-refusal')throw Object.assign(Error('remote refused'),{code:'QQ_REMOTE_REJECTED',retcode:12});
      h.peer.push({to,value});return {sent:1};
    };
    h.hear('核实第一场讲座的签到位置');
    await until(()=>h.device.length,'device missing');
    h.hear('你喜欢什么猫？');
    await until(()=>sends===(outcome.startsWith('partial')?2:1),'no send');
    h.device[0].stdout.write('北门 817');
    h.device[0].finish();
    await until(()=>saved(h,'run'),'no device receipt');
    await wait(30);
    const beforeAck=h.requests.length;
    gate.resolve();
    await until(() => !h.runtime.busy, 'did not settle');
    assert.equal(beforeAck,2);
    assert.equal(h.requests.length,4);
    assert.equal(h.device.length,1);
    assert.equal(h.attempts.filter(a=>a.value==='橘猫').length,1);
    assert.equal(h.attempts.filter(a=>a.value==='北门 817').length,1);
    assert.equal(h.peer.filter(a=>a.value==='北门 817').length,1);
    assert.equal(h.requests[2].tools.some(tool=>tool.name==='send'),true);
    assert.equal(h.requests[2].tools.some(tool=>tool.name==='retry_delivery'),false);
    assert.ok(receipt(h.requests[2],'greeting'));
    assert.match(text(receipt(h.requests[2],'run')),/北门 817/);
  });
}

for(const outcome of ['confirmed','unknown','partial','rejected']) {
  test('the original '+outcome+' text cannot be sent a second time during the same exchange',async t=>{
    const gate=Promise.withResolvers();
    const h=await setup(t,[
      [read('run')], [send('greeting','橘猫','喜欢它的耳朵')], [send('repeat','橘猫')], 'idle'
    ]);
    let sends=0;
    h.qq.onSend=async(to,value)=>{
      sends++;
      if(outcome==='partial' && sends===1){h.peer.push({to,value});return {sent:1};}
      await gate.promise;
      if(outcome==='rejected')throw Object.assign(Error('remote refused'),{code:'QQ_REMOTE_REJECTED',retcode:12});
      if(outcome!=='confirmed')throw Object.assign(Error('missing acknowledgement'),{sent:true});
      h.peer.push({to,value});return {sent:1};
    };
    h.hear('核对活动的签到位置');
    await until(()=>h.device.length,'device missing');
    h.hear('你喜欢什么猫？');
    await until(()=>sends===(outcome==='partial'?2:1),'send missing');
    h.device[0].finish();
    await until(()=>saved(h,'run'),'no device receipt');
    gate.resolve();
    await until(() => !h.runtime.busy, 'did not settle');
    assert.equal(h.attempts.filter(a=>a.value==='橘猫').length,1);
    assert.equal(saved(h,'repeat').units.length,0);
    assert.equal(h.requests[2].tools.some(t=>t.name==='retry_delivery'),false);
  });
}

for (const kind of ['private','group']) {
  test('a fresh '+kind+' input overtakes the pending receipt without reusing the old choice',async t=>{
    const gate=Promise.withResolvers();
    const h=await setup(t,[
      [read('run')], [send('greeting','橘猫')], [quiet('cancel')], [quiet('done')], 'idle'
    ]);
    h.qq.onSend=async(to,value)=>{await gate.promise;h.peer.push({to,value});return {sent:1};};
    h.hear('核实第一场讲座的签到位置');
    await until(()=>h.device.length,'device missing');
    h.hear('你喜欢什么猫？');
    await until(()=>h.attempts.length===1,'not sending');
    h.device[0].stdout.write('北门 817');
    h.device[0].finish();
    await until(()=>saved(h,'run'),'no device receipt');
    if (kind === 'private') h.hear('不用了，我已经知道');
    else await h.runtime.deliver({
      kind: 'message', from: 'owner', place: 'group:7', replyTo: 'group:7', text: '不用了，我已经知道',
    });
    await until(()=>h.requests.some(r=>visible(r).includes('不用了，我已经知道')),'not admitted');
    const fresh=h.requests.at(-1);
    assert.equal(fresh.tools.some(tool=>tool.name==='send'),false);
    if(kind==='group')assert.doesNotMatch(visible(fresh),/北门 817/);
    gate.resolve();
    await until(() => !h.runtime.busy, 'did not settle');
    assert.equal(h.attempts.length,1);
    assert.equal(h.device.length,1);
    assert.equal(h.requests.length,4);
    assert.equal(h.requests[3].tools.some(tool=>tool.name==='retry_delivery'),false);
    if(kind==='group')assert.doesNotMatch(visible(h.requests[3]),/北门 817/);
  });
}

test('an unknown send still cannot release its own blocked sibling',async t=>{
  const gate=Promise.withResolvers();
  const h=await setup(t,[[read('run')],[send('opening','去看一下'),fileRead('second')],[quiet('wait')],[quiet('done')],'idle']);
  h.qq.onSend=async(to,value)=>{await gate.promise;throw Object.assign(Error('lost'),{sent:true});};
  h.hear('查询第一个位置');
  await until(()=>h.device.length,'device missing');
  h.hear('还要核对第二个地点');
  await until(()=>h.attempts.length===1,'no send');
  h.device[0].stdout.write('北门 817');
  h.device[0].finish();
  await until(()=>saved(h,'run'),'no device receipt');
  gate.resolve();
  await until(() => !h.runtime.busy, 'did not settle');
  assert.equal(h.device.length,1);
  assert.equal(h.attempts.length,1);
  assert.equal(saved(h,'second').returns.at(-1).isError,true);
});

const addressView = request => request.messages.filter(m => m.source?.form === 'address');

function checkAddress(request) {
  const [address] = addressView(request);
  assert.equal(addressView(request).length, 1);
  assert.equal(address.role, 'user');
  assert.deepEqual(JSON.parse(text(address)), { replyTo: { tool: 'send', to: 'owner' } });
  const input = request.messages[request.messages.indexOf(address) + 1];
  assert.equal(input.role, 'user');
  assert.equal(input.source.form, 'trunk-message');
  assert.equal(request.tools.some(tool => tool.name === 'send'), true);
  assert.doesNotMatch(visible(request), /"delivery":/);
  return input;
}

test('one private address stays beside the original input until a send is attempted', async t => {
  const h = await setup(t, [[read('report')], async function* (request) {
    checkAddress(request);
    assert.equal(request.messages.at(-1).toolCallId, 'report');
    assert.equal(request.tools.some(tool => tool.name === 'send'), true);
    yield { type: 'text-delta', index: 0, text: 'PRIVATE-DRAFT' };
    yield { type: 'block-end', index: 1, block: send('spoken', '数据已核实。') };
    yield { type: 'finish', reason: { kind: 'tool-calls' } };
  }, [quiet('end')]]);
  h.hear('查看文件尺寸');
  await until(() => h.device.length === 1, 'missing process');
  h.device[0].stdout.write('12 bytes');
  h.device[0].finish();
  await h.idle(3);
  assert.deepEqual(checkAddress(h.requests[0]), checkAddress(h.requests[1]));
  assert.equal(addressView(h.requests[2]).length, 0);
  assert.deepEqual(h.peer, [{to: 'user:2', value: '数据已核实。'}]);
  assert.doesNotMatch(JSON.stringify([h.history(), h.events, h.peer]), /PRIVATE-DRAFT|"delivery":/);
});

for (const output of ['text', 'reasoning', 'empty', 'quiet']) {
  test('private completion ' + output + ' cannot be turned into an outgoing message', async t => {
    const finish = async function* () {
      if (output === 'text') yield { type: 'text-delta', index: 0, text: 'PRIVATE-DRAFT' };
      if (output === 'reasoning') yield { type: 'reasoning-delta', index: 0, text: 'PRIVATE-DRAFT' };
      yield { type: 'finish', reason: { kind: 'stop' } };
    };
    const h = await setup(t, [[read('report')], output === 'quiet' ? [quiet('end')] : finish, '内部想法']);
    h.hear('查看文件尺寸');
    await until(() => h.device.length === 1, 'missing process');
    h.device[0].finish();
    await h.idle(output === 'text' ? 3 : 2);
    assert.equal(h.device.length, 1);
    assert.deepEqual(h.attempts, []);
    assert.doesNotMatch(JSON.stringify([h.history(), h.events, h.peer, h.requests]), /PRIVATE-DRAFT/);
    const expressions = h.events.filter(e => e.type === 'direct-expression');
    assert.equal(expressions.length, output === 'text' ? 1 : 0);
    const ends = h.events.filter(e => e.type === 'direct-no-action');
    assert.equal(ends.length, output === 'quiet' ? 0 : 1);
    if (ends.length) {
      assert.equal(ends[0].data.text, output === 'text');
      assert.equal(ends[0].data.sendAvailable, true);
    }
  });
}

test('a private withdrawal replaces the address binding while the last decision is still running', async t => {
  let gate;
  const h = await setup(t, [[read('work')], async function* () {
    yield { type: 'block-end', index: 0, block: send('old', '落后的消息') };
    await gate.promise;
    yield { type: 'finish', reason: { kind: 'tool-calls' } };
  }, [quiet('end')]]);
  gate = h.hold();
  h.hear('查看文件尺寸');
  await until(() => h.device.length === 1, 'missing process');
  h.device[0].finish();
  await until(() => h.requests.length === 2, 'missing result');
  checkAddress(h.requests[1]);
  h.hear('我自己处理，别发了。');
  await until(() => h.requests.length === 3, 'missing correction');
  gate.resolve();
  await h.idle(3);
  assert.notEqual(checkAddress(h.requests[2]).id, checkAddress(h.requests[1]).id);
  assert.deepEqual(h.attempts, []);
  assert.doesNotMatch(JSON.stringify(h.history()), /落后的消息/);
});

test('a desktop input can see the address without changing the user envelope', async t => {
  const h = await setup(t, [[read('work')], [quiet('end')]]);
  const words = '读下文件大小';
  await h.runtime.deliver({ kind: 'message', place: 'dsh', replyTo: 'owner', from: 'owner',
    text: '[他]：' + words }, { words: [words] });
  await until(() => h.device.length === 1, 'missing process');
  h.device[0].finish();
  await h.idle(2);
  assert.deepEqual(checkAddress(h.requests[1]), checkAddress(h.requests[0]));
  assert.deepEqual(h.attempts, []);
});

test('no owner address for a group, an unverified desktop event, or a disconnected route', async t => {
  const h = await setup(t, ['draft', 'draft', 'draft']);
  await h.runtime.deliver({kind:'message', from:'owner', place:'group:7', replyTo:'group:7', text:'群聊'});
  await h.idle(1);
  await h.runtime.deliver({kind:'message', from:'owner', place:'dsh', replyTo:'owner', text:'未绑定'});
  await h.idle(2);
  h.qq.connected = false;
  h.hear('暂时离线');
  await h.idle(3);
  for (const request of h.requests) assert.deepEqual(addressView(request), []);
  assert.deepEqual(h.attempts, []);
});

test('a refused send does not restore a fresh route on the same input', async t => {
  const h = await setup(t, [[send('one', '只试一次')], [quiet('end')]]);
  h.qq.onSend = async () => ({ sent: 0, error: 'refused' });
  h.hear('发给我');
  await h.idle(2);
  checkAddress(h.requests[0]);
  assert.deepEqual(addressView(h.requests[1]), []);
  assert.equal(h.attempts.length, 1);
});

for (const scenario of [
  { name: 'only suffix replay', prefix:['首条'], fresh:['东门'], onlySuffix:true },
  { name: 'one', prefix: ['首条'], fresh: ['东门'] },
  { name: 'two', prefix: ['首条','第二条'], fresh: ['东门'] },
  { name: 'two fresh', prefix: ['首条'], fresh: ['东门','带证件'] },
  { name: 'owner', prefix: ['首条'], fresh: ['东门'], to:'owner' },
  { name: 'reversed', prefix:['首条'], mixed:['东门','首条'] },
  { name: 'partial prefix', prefix:['首条','第二条'], mixed:['首条','东门'] },
  { name: 'repeat', prefix:['首条'], mixed:['首条','首条','东门'] },
  { name: 'image', prefix:['首条'], mixed:['首条','[图片]','东门'] },
  { name: 'normalised', prefix:['首条'], mixed:['首条',' 东门'] },
  { name: 'unknown', prefix:['首条'], mixed:['首条','东门'], unknown:true },
  { name: 'failed', prefix:['首条'], mixed:['首条','东门'], rejected:true },
  { name: 'partial acknowledgement', prefix:['首条','第二条'], mixed:['首条','第二条','东门'], partial:true },
  { name: 'sibling', prefix:['首条'], mixed:['首条','东门'], sibling:true },
  { name: 'withdrawal', prefix:['首条'], fresh:['东门','带证件'], withdraw:true },
]) {
  test('confirmed prefix + output / ' + scenario.name, async t => {
    const { prefix, fresh, to, withdraw } = scenario;
    const mixed = scenario.mixed ?? [...prefix, ...fresh];
    const next = [call('mixed','send',{ ...(to && {to}), bubbles:mixed })];
    if (scenario.sibling) next.push(read('unseen'));
    const h = await setup(t, [[read('run')], [send('first',...prefix)], next,
      ...(withdraw ? [[quiet('cancel')]] : [[send('repeat',...(scenario.onlySuffix ? fresh : mixed))]]), 'idle']);
    const release = h.hold();
    h.qq.onSend = async (to,value) => {
      if (value === '首条') {
        await release.promise;
        if (scenario.unknown) throw Object.assign(Error('timeout'),{ sent:true });
        if (scenario.rejected) throw Object.assign(Error('rejection'),{ code:'QQ_REMOTE_REJECTED',retcode:12 });
      }
      if (value === '第二条' && scenario.partial) throw Object.assign(Error('timeout'),{ sent:true });
      if (value === '东门' && withdraw) h.hear('不用再发了');
      h.peer.push({to,value});
      return { sent:1 };
    };
    h.hear('查一下集合地点');
    await until(() => h.device.length === 1, 'missing process');
    h.hear('你喜欢什么猫？');
    await until(() => h.attempts.length === 1, 'missing first send');
    h.device[0].stdout.write('东门');
    h.device[0].finish();
    await until(() => h.events.some(e => e.type === 'direct-observed-during-send'), 'missing overlap');
    release.resolve();
    await until(() => !h.runtime.busy, 'not settled');
    assert.deepEqual(h.attempts.map(a => a.value), [...prefix, ...(withdraw ? ['东门'] : fresh ?? [])]);
    assert.equal(h.device.length,1);
    assert.equal(h.events.filter(e => e.type === 'direct-send-suffix').length, fresh ? 1 : 0);
    if (!fresh) return;
    const state = h.history(), rows = state.accounts[state.active];
    const action = rows.find(r => r.actions?.[0].id === 'mixed').actions[0];
    assert.deepEqual(JSON.parse(action.arguments).bubbles, fresh);
    assert.deepEqual(saved(h,'mixed').units, withdraw ? [] : ['mixed']);
    assert.deepEqual(rows.filter(r => r.arrival?.source?.callId === 'mixed').map(r => text(r.arrival)),
      withdraw ? ['东门'] : fresh);
  });
}

for (const [label, output, expected] of [
  ['send', [send('out', '东门见')], ['东门见']],
  ['quiet', [quiet('stop')], []],
  ['ordinary text', '没有显式动作', []],
  ['replayed action', [read('second')], []],
  ['other recipient', [call('foreign', 'send', {to:'user:7', bubbles:['越界']})], []],
  ['ambiguous choices', [send('one', '第一条'), send('two', '第二条')], []],
  ['truncation', cutOff, []],
]) {
  test('a stopped private draft can express itself once: ' + label, async t => {
    const h = await setup(t, [[read('work')], 'PRIVATE-DRAFT', output]);
    h.hear('查下地址');
    await until(() => h.device.length === 1, 'work missing');
    h.device[0].stdout.write('东门');
    h.device[0].finish();
    await h.idle(3);
    const [first, draft, choice] = h.requests;
    assert.equal(first.tools.some(t => t.name === 'bash'), true);
    assert.deepEqual(choice.messages, draft.messages);
    assert.deepEqual(choice.tools, draft.tools.filter(t => ['send','quiet'].includes(t.name)));
    assert.equal(choice.messages.at(-1).toolCallId, 'work');
    assert.equal(h.device.length, 1);
    assert.deepEqual(h.attempts, expected.map(value => ({to:'user:2',value})));
    assert.deepEqual(h.peer, h.attempts);
    assert.equal(h.events.filter(e => e.type === 'direct-expression').length, 1);
    assert.doesNotMatch(JSON.stringify([h.history(), h.events, h.requests, h.peer]), /PRIVATE-DRAFT/);
  });
}

test('a private draft on first contact without a return stays private', async t => {
  const h = await setup(t, ['PRIVATE-DRAFT']);
  h.hear('今天好吗');
  await h.idle(1);
  assert.deepEqual(h.attempts, []);
  assert.equal(h.events.some(e => e.type === 'direct-expression'), false);
});

test('a late result cannot start a channel choice for a new input', async t => {
  const h = await setup(t, [[read('work')], '新的想法', '晚到的结果']);
  h.hear('查下地址');
  await until(() => h.device.length === 1, 'work missing');
  h.hear('我自己看了');
  await until(() => h.requests.length === 2 && !h.runtime.snapshot().thinking, 'new input missing');
  h.device[0].finish();
  await h.idle(3);
  assert.deepEqual(h.attempts, []);
  assert.equal(h.events.some(e => e.type === 'direct-expression'), false);
});

test('an incoming withdrawal cancels the channel choice even after a send block', async t => {
  let gate;
  const h = await setup(t, [[read('work')], 'PRIVATE-DRAFT', async function* () {
    yield {type:'block-end', index:0, block:send('old', '这条已经撤回')};
    await gate.promise;
    yield {type:'finish', reason:{kind:'tool-calls'}};
  }, [quiet('stop')]]);
  gate = h.hold();
  h.hear('查下地址');
  await until(() => h.device.length === 1, 'work missing');
  h.device[0].finish();
  await until(() => h.requests.length === 3, 'choice missing');
  h.hear('我自己查，别发了');
  await until(() => h.requests[2].signal.aborted, 'choice is still live');
  gate.resolve();
  await h.idle(4);
  assert.deepEqual(h.attempts, []);
  assert.doesNotMatch(JSON.stringify(h.history()), /PRIVATE-DRAFT|这条已经撤回/);
});

test('the ordinary first judgment can continue exploring after a settled tool', async t => {
  const h = await setup(t, [[read('first')], [read('second')], [quiet('stop')]]);
  h.hear('看两份资料');
  for (let i = 0; i < 2; i++) {
    await until(() => h.device.length > i, 'work missing');
    h.device[i].finish();
  }
  await h.idle(3);
  assert.equal(h.events.some(e => e.type === 'direct-expression'), false);
  assert.deepEqual(h.attempts, []);
});

test('a newly bound owner cannot receive any part of a prior channel choice', async t => {
  let gate;
  const h = await setup(t, [[read('work')], 'PRIVATE-DRAFT', async function* () {
    await gate.promise;
    yield {type:'block-end', index:0, block:send('old', '仅旧账号可见')};
    yield {type:'finish', reason:{kind:'tool-calls'}};
  }, [quiet('end')]]);
  gate = h.hold();
  h.hear('查下地址');
  await until(() => h.device.length === 1, 'work missing');
  h.device[0].finish();
  await until(() => h.requests.length === 3, 'choice missing');
  h.qq.owner = '3';
  h.hear('新账号');
  await until(() => h.requests[2].signal.aborted, 'choice is still live');
  gate.resolve();
  await h.idle(4);
  assert.deepEqual(h.attempts, []);
  assert.doesNotMatch(visible(h.requests[3]), /仅旧账号可见|查下地址|PRIVATE-DRAFT/);
});

for (const [name, first, next, expected] of [
  ['earlier answer', [[send('prior', '北门')], [read('result')]], [[send('new', '南门')]], ['北门','南门']],
  ['progress in the same batch', [[send('prior', '先看看'), read('result')]], [[send('new', '南门')]], ['先看看','南门']],
  ['unchanged', [[send('prior', '北门')], [read('result')]], [[quiet('unchanged')]], ['北门']],
  ['confirmed prefix', [[send('prior', '北门')], [read('result')]], [[send('new', '北门', '南门')]], ['北门','南门']],
  ['repeated answer', [[send('prior', '北门')], [read('result')]],
    [[send('repeat', '北门')], [send('again', '北门')], [quiet('stop')]], ['北门']],
  ['non-prefix', [[send('prior', '北门')], [read('result')]], [[send('new', '南门', '北门')], [quiet('stop')]], ['北门']],
]) {
  test('only settled new evidence can reopen expression: ' + name, async t => {
    const h = await setup(t, [...first, 'PRIVATE-DRAFT', ...next]);
    h.hear('先告诉我上次的地址，再核对有没有变化。');
    await until(() => h.device.length === 1, 'work missing');
    h.device[0].stdout.write(name === 'unchanged' ? '北门' : '南门');
    h.device[0].finish();
    // A rejected duplicate cannot reopen the device or repeat the decision.
    // Leave additional proposals in the fixture to catch an accidental retry.
    await h.idle(first.length + 2);
    assert.equal(h.requests.length, first.length + 2);
    assert.deepEqual(h.requests.at(-1).tools.map(t => t.name).sort(), ['quiet', 'send']);
    assert(h.runtime.snapshot().tools.includes('bash'));
    assert.equal(h.device.length, 1);
    assert.deepEqual(h.attempts, expected.map(value => ({to:'user:2',value})));
    assert.deepEqual(h.peer, h.attempts);
    assert.equal(h.events.filter(e => e.type === 'direct-expression').length, 1);
    assert.deepEqual(h.requests[first.length + 1].messages, h.requests[first.length].messages);
    assert.doesNotMatch(JSON.stringify([h.history(), h.events, h.requests, h.peer]), /PRIVATE-DRAFT/);
    if (name === 'confirmed prefix') {
      const row = Object.values(h.history().accounts).flat().find(r => r.actions?.[0].id === 'new');
      assert.deepEqual(JSON.parse(row.actions[0].arguments).bubbles, ['南门']);
      assert.equal(h.events.filter(e => e.type === 'direct-send-suffix').length, 1);
    }
  });
}

for (const [mode, outputs, expected] of [
  ['expression text', ['PRIVATE-DRAFT', '手机：使用完毕'], []],
  ['expression handoff', ['PRIVATE-DRAFT', '手机：用户接手'], []],
  ['explicit handoff', ['手机：用户接手'], [true]],
  ['explicit home', ['手机：使用完毕'], [false]],
]) {
  test('only the ordinary phone decision may close the device: ' + mode, async t => {
    const { registerLands } = await import('../src/lands.js');
    const h = await setup(t, [[call('screen', 'phone_look')], ...outputs]);
    const handoffs = [];
    let looks = 0;
    h.root.provide('dshPhone', { handDone: async opts => { handoffs.push(opts.keep); } });
    t.after(registerLands('phone_look', async () => null));
    h.root.tools.register({
      name: 'phone_look', description: '查看手机',
      parameters: {type:'object', properties:{}, additionalProperties:false},
      output: {schema:{type:'object', additionalProperties:true},
        render: (_args, result) => [{type:'text', text:result.text}]},
      async execute() { looks++; return {text:'南门 817'}; },
    });
    h.hear('看一下手机上的签到地点');
    await h.idle(1 + outputs.length);
    assert.equal(looks, 1);
    assert.equal(h.requests[1].messages.at(-1).toolCallId, 'screen');
    assert.match(visible(h.requests[1]), /南门 817/);
    assert.deepEqual(handoffs, expected);
    assert.deepEqual(h.attempts, []);
    assert.equal(h.events.filter(e => e.type === 'direct-expression').length, outputs.length - 1);
    assert.equal(h.events.filter(e => e.type === 'direct-phone').length, expected.length);
    if (outputs.length === 2) {
      assert.deepEqual(h.requests[2].messages, h.requests[1].messages);
      assert.deepEqual(h.requests[2].tools.map(t => t.name).sort(), ['quiet','send']);
      assert.doesNotMatch(JSON.stringify([h.history(), h.events, h.requests]), /PRIVATE-DRAFT/);
    }
  });
}

for (const change of ['new output during decoding', 'new output while queued', 'terminal while queued']) {
  test('a live prefix expires before submission: ' + change, async t => {
    const decoding = change === 'new output during decoding';
    const ended = change === 'terminal while queued';
    let gate;
    const proposal = decoding ? async function* () {
      yield { type: 'block-end', index: 0, block: send('old', '先前报告是东门。') };
      await gate.promise;
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
    } : [send('old', '先前报告是东门。')];
    const h = await setup(t, [
      [read('work')], proposal, ...(ended ? [] : [[send('new', '改为西门。')]]),
      [send('result', '最终为西门 817。')], [quiet('done')],
    ]);
    gate = h.hold();
    let queued = false;
    if (!decoding) {
      const dispatch = h.qq.send;
      h.qq.send = async (...args) => {
        if (args[1] === '先前报告是东门。') {
          queued = true;
          await gate.promise;
        }
        return dispatch(...args);
      };
    }
    h.hear('核对地点和编号，先告诉我地点。');
    await until(() => h.device.length === 1, 'missing process');
    const job = h.device[0];
    job.stdout.write('东门');
    await until(() => h.requests.length === 2 && (decoding || queued), 'missing decision');
    assert.deepEqual(h.requests[1].tools.map(t => t.name).sort(), ['job_kill', 'quiet', 'send']);
    job.stdout.write('，改为西门');
    if (ended) {
      job.stdout.write(' 817');
      job.finish();
      await until(() => saved(h, 'work'), 'terminal return missing');
    }
    gate.resolve();
    if (!ended) {
      await until(() => h.peer.length === 1, 'updated prefix missing');
      assert.deepEqual(h.peer.map(m => m.value), ['改为西门。']);
      assert.deepEqual(JSON.parse(text(h.requests[2].messages.find(m => m.toolCallId === 'work'))),
        { state: 'pending', partial: '东门，改为西门' });
      job.stdout.write(' 817');
      job.finish();
    }
    await h.idle(ended ? 4 : 5);
    assert.deepEqual(h.peer.map(m => m.value), [...(ended ? [] : ['改为西门。']), '最终为西门 817。']);
    assert.deepEqual(h.attempts, h.peer);
    assert.equal(job.stops, 0);
    assert.equal(h.device.length, 1);
    assert.equal(h.requests.at(-2).messages.filter(m => m.toolCallId === 'work').length, 1);
  });
}

test('the stop control must name the process actually observed', async t => {
  const h = await setup(t, [[read('work')], [kill('other', 'other-process')], [send('result', '东门。')], [quiet('done')]]);
  h.hear('把地点告诉我。');
  await until(() => h.device.length === 1, 'missing command');
  const [job] = h.device;
  job.stdout.write('东门');
  await until(() => h.requests.length === 2 && !h.runtime.snapshot().thinking, 'missing preview');
  assert.equal(job.stops, 0);
  assert(!JSON.stringify(h.history()).includes('other-process'));
  job.finish();
  await h.idle(4);
  assert.deepEqual(h.peer.map(m => m.value), ['东门。']);
});

test('a partial result may inform speech, but a new instruction can still stop its process', async t => {
  const h = await setup(t, [
    [read('work')], [send('early', '东门。')], [kill('stop', 'work')], [quiet('hold')], [send('confirm', '知道了。')], [quiet('done')],
  ]);
  h.hear('把门和编号发给我，先说门。');
  await until(() => h.device.length === 1, 'missing command');
  const [job] = h.device;
  job.stdout.write('东门');
  await until(() => h.peer.length === 1 && h.runtime.snapshot().inFlight === 1, 'missing early delivery');
  assert.equal(h.requests.length, 2);
  assert.equal(job.stops, 0);
  h.hear('我已经取到了，别查了。');
  await until(() => h.requests.length === 4 && !h.runtime.snapshot().thinking, 'stop not requested');
  assert.equal(job.stops, 1);
  assert.match(visible(h.requests[2]), /我已经取到了/);
  assert(h.requests[2].tools.some(t => t.name === 'job_kill'));
  job.finish({ exitCode: null, signal: 'SIGTERM' });
  await h.idle(6);
  assert.deepEqual(h.peer.map(m => m.value), ['东门。', '知道了。']);
  assert.equal(job.stops, 1);
});

test('silence during a changing foreground preview settles once until the actual result', async t => {
  let gate;
  const h = await setup(t, [[read('work')], async function* () {
    await gate.promise;
    yield { type: 'block-end', index: 0, block: quiet('waiting') };
    yield { type: 'finish', reason: { kind: 'tool-calls' } };
  }, [send('result', '最终编号 817。')], [quiet('done')]]);
  gate = h.hold();
  h.hear('等最后的编号查清楚再给我。');
  await until(() => h.device.length === 1, 'missing process');
  const job = h.device[0];
  job.stdout.write('已读第一行\n');
  await until(() => h.requests.length === 2, 'missing initial observation');
  job.stdout.write('又读一行\n');
  gate.resolve();
  await until(() => !h.runtime.snapshot().thinking, 'the initial decision did not finish');
  job.stdout.write('仍在核对\n');
  await wait(250);
  assert.equal(h.requests.length, 2);
  assert.deepEqual(h.attempts, []);
  assert.equal(job.stops, 0);
  job.stdout.write('最终编号 817');
  job.finish();
  await h.idle(4);
  assert.equal(h.device.length, 1);
  assert.match(visible(h.requests[2]), /已读第一行\n又读一行\n仍在核对\n最终编号 817/);
  assert.deepEqual(h.peer.map(m => m.value), ['最终编号 817。']);
});

test('a foreground deadline is measured from the live handle and kept out of stored history', async t => {
  const h = await setup(t, [[call('active', 'bash', { command: 'fixture', timeoutMs: 90 })],
    [quiet('preview')], [quiet('finished')], [quiet('after')]], { quietMs: 1 });
  h.hear('查门牌号。');
  await until(() => h.device.length === 1, 'missing process');
  const [job] = h.device;
  job.stdout.write('等结果');
  await until(() => job.options.signal.aborted, 'no real timeout');
  assert.equal(job.options.signal.reason.name, 'TimeoutError');
  assert.equal(job.stops, 0);
  job.finish({ exitCode: null, signal: 'SIGTERM' });
  await h.idle(3);
  const during = runningJob(h.requests[1], 'active', 90);
  const receipt = h.requests[2].messages.find(m => m.toolCallId === 'active');
  assert(receipt.isError);
  assert.match(text(receipt), /执行超时/);
  assert.match(text(receipt), /虚拟机内的停止结果未核实/);
  const timing = JSON.parse(receipt.content.at(-1).text);
  assert(Number.isSafeInteger(timing.elapsedMs) && timing.elapsedMs >= during);
  assert.deepEqual(timing, { elapsedMs: timing.elapsedMs, timeoutMs: 90, timedOut: true, stopRequested: false });
  assert(!JSON.stringify(h.history()).includes('elapsedMs'));
  h.hear('我回来了。');
  await h.idle(4);
  assert(!visible(h.requests[3]).includes('elapsedMs'));
});

test('the foreground view uses the actual cap while preserving the original timeout argument', async t => {
  const h = await setup(t, [[call('active', 'bash', { command: 'fixture', timeoutMs: 300000 })],
    [quiet('preview')], [quiet('finished')]]);
  h.hear('请运行检查。');
  await until(() => h.requests.length === 2 && !h.runtime.snapshot().thinking, 'missing job view');
  runningJob(h.requests[1], 'active', 120000);
  const args = h.requests[1].messages.flatMap(m => m.content).find(c => c.id === 'active').arguments;
  assert.equal(JSON.parse(args).timeoutMs, 300000);
  h.device[0].finish();
  await h.idle(3);
  assert(!visible(h.requests[2]).includes('elapsedMs'));
  assert(!JSON.stringify(h.history()).includes('elapsedMs'));
});

for (const order of ['action first', 'speech first']) {
  test('a foreground observation honors the confirmed action prefix: ' + order, async t => {
    const action = call('stop', 'job_kill', { callId: 'running', reason: '已获得所需的部分结果' });
    const intro = send('draft', '已查到东门。', '已停止。');
    const response = order === 'action first' ? [action, intro] : [intro, action];
    const h = await setup(t, [[read('running')], response, [send('answer', '状态已核实。')], [quiet('done')]]);
    h.hear('帮我查询地点。');
    await until(() => h.device.length === 1, 'no foreground process');
    const [job] = h.device;
    job.stdout.write('地点为东门。');
    await until(() => h.requests.length === 2 && !h.runtime.snapshot().thinking &&
      h.runtime.snapshot().inFlight === 1, 'proposal still pending');
    const messages = h.requests[1].messages;
    assert.deepEqual(JSON.parse(text(messages.find(m => m.toolCallId === 'running'))),
      { state: 'pending', partial: '地点为东门。' });
    assert.equal(job.stops, 1);
    assert.equal(job.exited, false);
    assert.equal(h.device.length, 1);
    assert.deepEqual(h.attempts, []);
    assert.deepEqual(h.peer, []);
    assert(!JSON.stringify(h.history()).includes('已停止。'));
    assert.deepEqual(h.events.filter(e => e.type === 'direct-prefix').map(e => e.data), [{ omitted: 1 }]);
    assert.equal(h.events.filter(e => e.type === 'direct-tool-start' && e.data.callId === 'stop').length, 1);
    job.finish({ exitCode: null, signal: 'SIGTERM' });
    await h.idle(4);
    const outcome = h.requests[2].messages.find(m => m.toolCallId === 'running');
    assert.equal(outcome.isError, true);
    assert.match(text(outcome), /虚拟机内的停止结果未核实/);
    assert.equal(h.peer.at(-1).value, '状态已核实。');
    assert.equal(job.stops, 1);
    assert(!JSON.stringify(h.history()).includes('draft'));
  });
}

for (const [name, choices] of [
  ['other recipient', [kill('stop', 'running'), call('other', 'send', { to: 'user:3', bubbles: ['越界'] })]],
  ['unknown handle', [send('intro', '我先看一下。'), kill('stop', 'other')]],
  ['multiple targets', [call('stop', 'job_kill', { callId: 'running', job_id: 'other' }), send('draft', '停止。')]],
  ['non-text', [kill('stop', 'running'), send('intro', '[图 computer:screen]')]],
  ['unoffered operation', [kill('stop', 'running'), read('extra')]],
  ['duplicate command', [kill('stop', 'running'), kill('other', 'running')]],
  ['conflicting speech', [quiet('wait'), send('intro', '先发一条。')]],
]) {
  test('foreground observation rejects an ambiguous or unbound batch: ' + name, async t => {
    const h = await setup(t, [[read('running')], choices, [send('answer', '东门。')], [quiet('done')]]);
    h.hear('查地点。');
    await until(() => h.device.length === 1, 'missing process');
    const [job] = h.device;
    job.stdout.write('东门。');
    await until(() => h.requests.length === 2 && !h.runtime.snapshot().thinking, 'missing observation');
    assert.equal(job.stops, 0);
    assert.deepEqual(h.attempts, []);
    assert.deepEqual(h.events.filter(e => e.type === 'direct-tool-start').map(e => e.data.callId), ['running']);
    job.finish();
    await h.idle(4);
    assert.deepEqual(h.peer.map(m => m.value), ['东门。']);
    assert.equal(h.device.length, 1);
  });
}

for (const change of ['new input', 'owner changed', 'exit']) {
  test('a stale foreground proposal cannot commit an action prefix: ' + change, async t => {
    let gate;
    const h = await setup(t, [[read('running')], async function* () {
      yield { type: 'block-end', index: 0, block: kill('stop', 'running') };
      yield { type: 'block-end', index: 1, block: send('draft', '已停止。') };
      await gate.promise;
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
    }, [quiet('new')], [quiet('done')]]);
    gate = h.hold();
    h.hear('查地点。');
    await until(() => h.device.length === 1, 'missing process');
    const [job] = h.device;
    job.stdout.write('地点为东门。');
    await until(() => h.requests.length === 2, 'missing observation');
    if (change === 'exit') job.finish();
    else {
      if (change === 'owner changed') h.qq.owner = '3';
      h.hear('改为静默。');
    }
    await until(() => h.requests[1].signal.aborted, 'stale proposal was not revoked');
    gate.resolve();
    if (change !== 'exit') {
      await until(() => h.requests.length === 3 && !h.runtime.snapshot().thinking, 'new input was not observed');
      job.finish();
    }
    await until(() => !h.runtime.busy, 'did not settle');
    assert.deepEqual(h.attempts, []);
    assert.equal(h.device.length, 1);
    assert.equal(job.stops, change === 'owner changed' ? 1 : 0);
    assert(!h.events.some(e => e.type === 'direct-tool-start' && e.data.callId === 'stop'));
    assert(!JSON.stringify(h.history()).includes('draft'));
  });
}

for (const withFile of [false, true]) {
  test('the first output after an owner interjection remains visible: ' + (withFile ? 'read and bash' : 'bash'), async t => {
    const steps = [
      withFile ? [fileRead('north'), read('work')] : [read('work')],
      [quiet('heard')], [send('first', '批次 814。')], [send('last', '交货码 921。')], [quiet('done')],
    ];
    const h = withFile ? (await fileScene(t, steps, { fast: true })).h : await setup(t, steps);
    if (!withFile) h.hear('查一下取件批次和交货码。');
    await until(() => h.device.length === 1, 'missing command');
    const [job] = h.device;
    h.hear('我刚到家，先把查到的告诉我。');
    await whileReading(h, 2);
    if (withFile) assert(h.requests[1].tools.some(tool => tool.name === 'read'));
    job.stdout.write('批次 814\n');
    await until(() => h.peer.length === 1, 'the first result did not reach the owner');
    const current = h.requests[2];
    assert.match(visible(current), /我刚到家/);
    assert.match(text(receipt(current, 'work')), /批次 814/);
    if (withFile) assert.match(text(receipt(current, 'north')), /北门 817/);
    assert.deepEqual(current.tools.map(tool => tool.name).sort(), ['job_kill', 'quiet', 'send']);
    assert.equal(job.stops, 0);
    job.stdout.write('交货码 921');
    job.finish();
    await h.idle(5);
    assert.match(text(receipt(h.requests[3], 'work')), /批次 814\n交货码 921/);
    assert.deepEqual(delivered(h), ['批次 814。', '交货码 921。']);
    assert.equal(h.device.length, 1);
  });
}

// A health result has no streaming preview. Use the real browser tool over
// one in-memory renderer sample and hold the next operation at its endpoint.
async function healthBatch(t, next, decisions, { sensitive = false } = {}) {
  const { createBrowserTools, toolDefs } = await import('../src/computer/browser.js');
  const { registerLands } = await import('../src/lands.js');
  const h = await setup(t, [[call('health', 'browser_health'), next], ...decisions]);
  const calls = [];
  const backend = {
    async health(check) {
      check();
      calls.push('health');
      return { total: 2, responding: 1, crashed: 1, unknown: 0,
        epoch: 'fixture', targets: new Map([['internal-a', 'responding'], ['internal-b', 'crashed']]) };
    },
  };
  const tools = createBrowserTools({ backend });
  const def = toolDefs().find(tool => tool.name === 'browser_health');
  t.after(registerLands(def.name, (args, session) => tools.lands(def.name, args, session)));
  h.root.tools.register({
    ...def, dotSensitive: sensitive,
    output: { schema: { type: 'object', additionalProperties: true },
      render: (_args, result) => [{ type: 'text', text: result.text }] },
    execute: (args, exec) => tools.run(def.name, args, exec.agent.session, exec),
  });
  const pending = h.hold();
  if (next.name === 'phone_look') {
    const { toolDefs: phoneDefs } = await import('../src/phone/tools.js');
    t.after(registerLands(next.name, () => null));
    h.root.tools.register({
      ...phoneDefs().find(tool => tool.name === next.name),
      output: { schema: { type: 'object', additionalProperties: true },
        render: (_args, result) => [{ type: 'text', text: result.text }] },
      async execute() {
        calls.push('phone');
        await pending.promise;
        return { text: '北门 817' };
      },
    });
  }
  h.hear('看看浏览器有几个标签崩溃了，再核实签到地点。查到一项就先告诉我。');
  await until(() => calls.length + h.device.length === 2, 'second operation did not start');
  const finish = () => {
    if (next.name === 'bash') {
      h.device[0].stdout.write('北门 817');
      h.device[0].finish();
    } else pending.resolve();
  };
  return { h, calls, finish };
}

for (const next of [read('notice'), call('notice', 'phone_look')]) {
  test('a settled browser observation wakes its owner while ' + next.name + ' is still running', async t => {
    const first = '已有一个标签崩溃。';
    const last = '签到地点是北门 817。';
    const { h, calls, finish } = await healthBatch(t, next, [
      [send('first', first)], [send('last', last)], [quiet('end')],
    ]);
    await until(() => h.peer.length === 1 && h.runtime.snapshot().inFlight === 1,
      'a settled first result did not wake a decision before the second result');
    const interim = h.requests[1];
    assert.equal(h.requests.length, 2);
    assert.equal(h.runtime.snapshot().progress, 1);
    assert.equal(h.device[0]?.exited, next.name === 'bash' ? false : undefined);
    assert.deepEqual(delivered(h), [first]);
    assert.equal(saved(h, 'health'), undefined);
    const returned = JSON.parse(text(receipt(interim, 'health')));
    assert.equal(returned.state, 'returned');
    assert.deepEqual(JSON.parse(returned.text).tabs, { total: 2, responding: 1, crashed: 1, unknown: 0 });
    assert.deepEqual(JSON.parse(text(receipt(interim, 'notice'))), { state: 'pending' });
    assert.equal(receipt(interim, 'health').isError, false);
    assert(!interim.tools.some(tool => tool.name === next.name));
    assert.doesNotMatch(visible(interim), /internal-[ab]|北门 817/);
    finish();
    await h.idle(4);
    const final = h.requests[2];
    const terminal = receipt(final, 'health');
    assert.equal(terminal.content.at(-1).text, returned.text);
    const boundary = JSON.parse(terminal.content[0].text);
    assert(boundary.start < boundary.returned);
    assert.match(text(receipt(final, 'notice')), /北门 817/);
    assert.deepEqual(saved(h, 'health').returns.map(r => r.toolCallId), ['health', 'notice']);
    assert.deepEqual(h.attempts, [{ to: 'user:2', value: first }, { to: 'user:2', value: last }]);
    assert.deepEqual(delivered(h), [first, last]);
    assert.equal(calls.length + h.device.length, 2);
  });
}

test('two quick results share a single decision without an intermediate wake', async t => {
  const { h, finish } = await healthBatch(t, read('notice'), [[quiet('end')]]);
  finish();
  await h.idle(2);
  assert.equal(h.runtime.snapshot().progress, 0);
  assert.match(text(receipt(h.requests[1], 'notice')), /北门 817/);
  assert.equal(JSON.parse(text(receipt(h.requests[1], 'health'))).tabs.crashed, 1);
});

test('a confirmed partial reply is not sent again when the final reply includes it', async t => {
  const first = '已有一个标签崩溃。';
  const last = '签到地点是北门 817。';
  const { h, finish } = await healthBatch(t, read('notice'), [
    [send('first', first)], [send('last', first, last)], [quiet('end')],
  ]);
  await until(() => h.peer.length === 1 && h.runtime.snapshot().inFlight === 1, 'first reply not confirmed');
  finish();
  await h.idle(4);
  assert.deepEqual(h.attempts, [{ to: 'user:2', value: first }, { to: 'user:2', value: last }]);
  assert.deepEqual(delivered(h), [first, last]);
  assert.equal(h.device.length, 1);
});

test('a sensitive first tool does not open an early reply window', async t => {
  const { h, finish } = await healthBatch(t, read('notice'), [[quiet('end')]], { sensitive: true });
  await wait(250);
  assert.equal(h.requests.length, 1);
  assert.equal(h.runtime.snapshot().progress, 0);
  finish();
  await h.idle(2);
  assert.deepEqual(h.attempts, []);
});

for (const change of ['withdrawal', 'group', 'other-owner']) {
  test('a pending reply to a settled first result is revoked on ' + change, async t => {
    const gate = Promise.withResolvers();
    t.after(gate.resolve);
    const { h, finish } = await healthBatch(t, read('notice'), [
      async function* () {
        yield { type: 'block-end', index: 0, block: send('stale', '有一个标签崩溃。') };
        await gate.promise;
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
      }, [quiet('hold')], [quiet('end')],
    ]);
    await until(() => h.requests.length === 2, 'no interim decision');
    const early = JSON.parse(text(receipt(h.requests[1], 'health')));
    const alias = JSON.parse(early.text).tabRefs.crashed[0];
    if (change === 'group') {
      await h.runtime.deliver({ kind: 'message', from: 'owner', place: 'group:7',
        replyTo: 'group:7', text: '换个话题。' });
    } else {
      if (change === 'other-owner') h.qq.owner = '3';
      h.hear(change === 'withdrawal' ? '不用告诉我了。' : '你好。');
    }
    await until(() => h.requests.length === 3 && h.requests[1].signal.aborted, 'old choice survived');
    gate.resolve();
    finish();
    await until(() => !h.runtime.busy, 'batch did not settle');
    assert.deepEqual(h.attempts, []);
    assert(!JSON.stringify(h.history()).includes('有一个标签崩溃。'));
    if (change !== 'withdrawal') for (const request of h.requests.slice(2)) {
      assert(!visible(request).includes(alias));
      assert.doesNotMatch(visible(request), /北门 817/);
    }
  });
}

const mixedShell = (command = 'cat mixed-413.txt') =>
  call('mixed-process', 'bash', { command, timeoutMs: 27000 });

function checkMixedRequest(request, shell) {
  const native = request.messages.flatMap(m => m.content)
    .filter(block => block.type === 'tool-call' && block.id === shell.id);
  assert.deepEqual(native, [shell]);
  const health = JSON.parse(text(receipt(request, 'health')));
  assert.equal(health.state, 'returned');
  assert.equal(JSON.parse(health.text).tabs.crashed, 1);
  assert.deepEqual(JSON.parse(text(receipt(request, shell.id))), { state: 'pending' });
  runningJob(request, shell.id, 27000);
  const stop = request.tools.find(tool => tool.name === 'job_kill');
  assert.deepEqual(stop.parameters.properties.callId.enum, [shell.id]);
  assert(!stop.parameters.properties.job_id);
  assert(!request.tools.some(tool => tool.name === 'bash'));
}

for (const choice of ['stop', 'wait', 'read independently']) {
  test('mixed foreground: same owner can ' + choice + ' before the first output', async t => {
    const shell = mixedShell();
    const readWeb = call('independent', 'web_fetch', { url: 'https://example.invalid/status' });
    const decision = choice === 'stop' ? kill('stop', shell.id) : choice === 'wait' ? quiet('wait') : readWeb;
    const { h, calls, finish } = await healthBatch(t, shell, [
      [decision], ...(choice === 'wait' ? [] : [[quiet('hold')]]), [quiet('end')],
    ]);
    const visits = [];
    h.root.provide('web', {
      fetchReady: () => true,
      fetch: async ({ url }) => {
        visits.push(url);
        return { url, statusCode: 200, body: { kind: 'text', content: '窗口正常' } };
      },
    });
    const count = choice === 'wait' ? 2 : 3;
    await whileReading(h, count);
    const [job] = h.device;
    assert.equal(job.exited, false);
    assert.equal(job.options.argv.at(-1), JSON.parse(shell.arguments).command);
    checkMixedRequest(h.requests[1], shell);
    assert.deepEqual(calls, ['health']);
    assert.equal(h.device.length, 1);
    assert.equal(job.stops, Number(choice === 'stop'));
    assert.deepEqual(visits, choice === 'read independently' ? [JSON.parse(readWeb.arguments).url] : []);
    if (choice === 'stop') {
      assert.match(text(receipt(h.requests[2], 'stop')), /已请求停止 mixed-process/);
      job.finish({ exitCode: null, signal: 'SIGTERM' });
    } else {
      if (choice === 'read independently') {
        assert.match(text(receipt(h.requests[2], 'independent')), /窗口正常/);
        checkMixedRequest(h.requests[2], shell);
      }
      finish();
    }
    await h.idle(count + 1);
    const final = receipt(h.requests.at(-1), shell.id);
    assert.match(text(final), choice === 'stop' ? /SIGTERM/ : /北门 817/);
    assert.equal(saved(h, 'health').returns.filter(r => r.toolCallId === shell.id).length, 1);
    assert.equal(h.device.length, 1);
  });
}

for (const [label, command] of [
  ['sensitive', 'printf password=mixed-secret-413'],
  ['unsafe', 'printf "sudo mixed-risk-413"'],
]) {
  test('mixed foreground: no ' + label + ' script in a pending observation', async t => {
    const shell = mixedShell(command);
    const { h, finish } = await healthBatch(t, shell, [[quiet('hold')], [quiet('done')]]);
    await whileReading(h, 2);
    assert.equal(h.device[0].exited, false);
    assert.doesNotMatch(JSON.stringify(h.requests[1].messages), /mixed-(?:secret|risk)-413/);
    assert.equal(h.device[0].stops, 0);
    finish();
    await h.idle(3);
  });
}

for (const change of ['group', 'withdrawal']) {
  test('mixed foreground: the old script and stop choice expire on ' + change, async t => {
    const shell = mixedShell();
    const choice = Promise.withResolvers();
    t.after(choice.resolve);
    const { h, finish } = await healthBatch(t, shell, [
      async function* () {
        yield { type: 'block-end', index: 0, block: kill('stale-stop', shell.id) };
        await choice.promise;
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
      }, [quiet('hold')], [quiet('end')],
    ]);
    await until(() => h.requests.length === 2, 'no mixed observation');
    checkMixedRequest(h.requests[1], shell);
    if (change === 'group') {
      await h.runtime.deliver({ kind: 'message', from: 'owner', place: 'group:7',
        replyTo: 'group:7', text: '换个话题。' });
    } else h.hear('别查了，先聊会儿。');
    await until(() => h.requests.length === 3 && h.requests[1].signal.aborted, 'old decision survived');
    choice.resolve();
    await whileReading(h, 3);
    const fresh = h.requests[2];
    assert.doesNotMatch(JSON.stringify(fresh.messages), /mixed-413\.txt/);
    if (change === 'group') {
      assert.doesNotMatch(JSON.stringify(fresh.messages), /mixed-process/);
      assert(!fresh.tools.some(tool => tool.name === 'job_kill'));
    }
    assert.equal(h.device[0].stops, 0);
    finish();
    await until(() => !h.runtime.busy, 'batch did not settle');
    assert.equal(h.device[0].stops, 0);
    assert(!saved(h, 'stale-stop'));
  });
}


for (const place of ['group:7', 'user:4']) {
  test('process controls stay with their reader across ' + place, async t => {
    const h = await setup(t, [
      [read('private-job')], [quiet('wait')], [quiet('public')],
      [kill('stop', 'private-job')], [quiet('hold')], [quiet('done')],
    ]);
    h.hear('运行检查。');
    await until(() => h.requests.length === 2 && !h.runtime.snapshot().thinking, 'missing foreground');
    const proc = h.device[0];
    await h.runtime.deliver({ kind: 'message', place, from: '4', replyTo: place, text: '聊聊天。' });
    await until(() => h.requests.length === 3 && !h.runtime.snapshot().thinking, 'missing shared view');
    const shared = h.requests[2];
    assert(!shared.tools.some(tool => tool.name.startsWith('job_')));
    assert(!JSON.stringify(shared.messages).includes('private-job'));
    assert.equal(proc.stops, 0);
    h.hear('刚才那项停一下。');
    await until(() => h.requests.length === 5 && !h.runtime.snapshot().thinking, 'missing owner stop');
    const controls = h.requests[3].tools.find(tool => tool.name === 'job_kill');
    assert.deepEqual(controls.parameters.properties.callId.enum, ['private-job']);
    assert.equal(proc.stops, 1);
    assert.equal(proc.exited, false);
    proc.finish({ signal: 'SIGTERM', exitCode: null });
    await h.idle(6);
    assert.equal(h.device.length, 1);
    assert.equal(proc.stops, 1);
  });
}

test('process controls retain an independent background job across an unrelated chat', async t => {
  const launch = call('launch', 'bash', { command: 'fixture', run_in_background: true });
  let handle;
  const h = await setup(t, [[launch], [quiet('wait')], [quiet('group')], async function* (request) {
    const control = request.tools.find(tool => tool.name === 'job_output');
    assert.deepEqual(control.parameters.properties.job_id.enum, [handle]);
    yield { type: 'block-end', index: 0, block: call('read-back', 'job_output', { job_id: handle }) };
    yield { type: 'finish', reason: { kind: 'tool-calls' } };
  }, [quiet('hold')], [quiet('done')]]);
  h.hear('后台做个检查。');
  await until(() => h.requests.length === 2 && !h.runtime.snapshot().thinking, 'missing background');
  handle = h.requests[1].tools.find(tool => tool.name === 'job_output').parameters.properties.job_id.enum[0];
  h.device[0].stdout.write('私聊回执');
  await h.runtime.deliver({ kind: 'message', place: 'group:7', from: '4', replyTo: 'group:7', text: '换话题。' });
  await until(() => h.requests.length === 3 && !h.runtime.snapshot().thinking, 'missing group');
  const shared = h.requests[2];
  assert(!shared.tools.some(tool => tool.name.startsWith('job_')));
  assert(!JSON.stringify(shared.messages).includes(handle));
  assert.equal(h.device[0].stops, 0);
  h.hear('后台有新输出了吗？');
  await until(() => h.requests.length === 5 && !h.runtime.snapshot().thinking, 'missing output');
  assert.equal(text(receipt(h.requests[4], 'read-back')), '私聊回执');
  assert.equal(h.device[0].exited, false);
  h.device[0].finish();
  await h.idle(6);
  assert.equal(h.device.length, 1);
  assert.equal(h.device[0].stops, 0);
});

test('process controls keep an autonomous background job available to the same owner', async t => {
  const launch = call('launch', 'bash', { command: 'fixture', run_in_background: true });
  const h = await setup(t, [[launch], [quiet('hold')], [quiet('owner')], [quiet('done')]]);
  await h.runtime.deliver({ kind: 'notice', label: '手机通知', text: '本地活动更新。' });
  await until(() => h.requests.length === 2 && !h.runtime.snapshot().thinking, 'missing autonomous job');
  const handle = h.requests[1].tools.find(tool => tool.name === 'job_output').parameters.properties.job_id.enum[0];
  h.hear('刚才后台在做什么？');
  await until(() => h.requests.length === 3 && !h.runtime.snapshot().thinking, 'missing owner view');
  const controls = h.requests[2].tools.find(tool => tool.name === 'job_kill');
  assert.deepEqual(controls.parameters.properties.job_id.enum, [handle]);
  assert.equal(h.device[0].stops, 0);
  h.device[0].finish();
  await h.idle(4);
  assert.equal(h.device.length, 1);
});

test('process controls check the current audience before releasing a pending background read', async t => {
  const launch = call('launch', 'bash', { command: 'fixture', run_in_background: true });
  const output = async function* (request) {
    const [job_id] = request.tools.find(t => t.name === 'job_output').parameters.properties.job_id.enum;
    yield { type: 'block-end', index: 0, block: call('waiting', 'job_output', { job_id, wait: true }) };
    yield { type: 'finish', reason: { kind: 'tool-calls' } };
  };
  const h = await setup(t, [[launch], output, [quiet('group')], [quiet('done')]]);
  h.hear('后台运行，等输出。');
  await until(() => h.events.some(e => e.type === 'direct-tool-start' && e.data.callId === 'waiting'),
    'missing waiting reader');
  await h.runtime.deliver({ kind: 'message', place: 'group:7', from: '4', replyTo: 'group:7', text: '你好。' });
  await until(() => h.requests.length === 3 && !h.runtime.snapshot().thinking, 'missing group view');
  h.device[0].stdout.write('原始输出');
  h.device[0].finish();
  await until(() => !h.runtime.busy, 'process did not settle');
  assert(!h.requests[2].tools.some(tool => tool.name.startsWith('job_')));
  assert.doesNotMatch(visible(h.requests[2]), /原始输出/);
  assert.equal(saved(h, 'waiting').returns[0].isError, true);
  assert.doesNotMatch(text(saved(h, 'waiting').returns[0]), /原始输出/);
  assert.equal(h.device[0].stops, 0);
});

test('process controls reject stale choices from another audience without consuming output', async t => {
  let handle;
  const launch = call('launch', 'bash', { command: 'fixture', run_in_background: true });
  const controls = async function* () {
    for (const [index, action] of [
      call('wrong-read', 'job_output', { job_id: handle }),
      call('wrong-stop', 'job_kill', { job_id: handle }),
    ].entries()) yield { type: 'block-end', index, block: action };
    yield { type: 'finish', reason: { kind: 'tool-calls' } };
  };
  const owner = async function* () {
    yield { type: 'block-end', index: 0, block: call('owner-read', 'job_output', { job_id: handle }) };
    yield { type: 'finish', reason: { kind: 'tool-calls' } };
  };
  const h = await setup(t, [[launch], [quiet('hold')], controls, [quiet('group')], owner, [quiet('wait')], [quiet('end')]]);
  h.hear('后台运行。');
  await until(() => h.requests.length === 2 && !h.runtime.snapshot().thinking, 'missing job');
  handle = h.requests[1].tools.find(tool => tool.name === 'job_output').parameters.properties.job_id.enum[0];
  h.device[0].stdout.write('独立回执');
  await h.runtime.deliver({ kind: 'message', place: 'group:7', from: '4', replyTo: 'group:7', text: '新话题。' });
  await until(() => h.requests.length === 4 && !h.runtime.snapshot().thinking, 'missing refusal');
  assert(!h.requests[2].tools.some(tool => tool.name.startsWith('job_')));
  assert.equal(receipt(h.requests[3], 'wrong-read').isError, true);
  assert.equal(receipt(h.requests[3], 'wrong-stop').isError, true);
  assert.doesNotMatch(visible(h.requests[3]), /独立回执/);
  assert.equal(h.device[0].stops, 0);
  h.hear('后台结果给我。');
  await until(() => h.requests.length === 6 && !h.runtime.snapshot().thinking, 'missing original output');
  assert.equal(text(receipt(h.requests[5], 'owner-read')), '独立回执');
  h.device[0].finish();
  await h.idle(7);
  assert.equal(h.device[0].stops, 0);
});

test('mixed foreground: an approval pending across a correction cannot expose or launch the script', async t => {
  const shell = mixedShell();
  const h = await setup(t, [[shell], [quiet('hold')], [quiet('done')]]);
  let entered = false;
  const approval = h.hold();
  h.root.provide('approval', { request: async () => {
    entered = true;
    return approval.promise;
  } });
  t.after(h.root.on('tools/pre-execute', (exec, next) =>
    exec.name === 'bash' ? { kind: 'ask', reason: 'fixture' } : next()));
  h.hear('查一下通知。');
  await until(() => entered, 'approval not reached');
  h.hear('改口，先别查。');
  await until(() => h.requests.length === 2, 'no correction while awaiting approval');
  const before = JSON.stringify(h.requests[1].messages);
  assert(!h.requests[1].tools.some(tool => tool.name === 'job_kill'));
  assert.equal(h.device.length, 0);
  approval.resolve('allowed-once');
  await until(() => !h.runtime.busy, 'approval did not settle');
  assert.equal(h.device.length, 0);
  assert(!before.includes('mixed-413.txt'), 'the pending approval exposed the command');
  assert(h.requests.slice(2).every(request => !JSON.stringify(request.messages).includes('mixed-413.txt')),
    'the rejected invocation exposed the command');
});


test('a correction waiting for QQ admission already revokes an unstarted shell', async t => {
  const shell = call('unread-shell', 'bash', { command: 'cat unread-413.txt' });
  const h = await setup(t, [[shell], [quiet('hold')]], { quietMs: 300 });
  const approval = h.hold();
  let entered = false;
  h.root.provide('approval', { request: async () => {
    entered = true;
    return approval.promise;
  } });
  t.after(h.root.on('tools/pre-execute', (exec, next) =>
    exec.name === 'bash' ? { kind: 'ask', reason: 'fixture' } : next()));
  h.hear('帮我查通知。');
  await until(() => entered, 'approval not reached');
  h.hear('先不要查。');
  approval.resolve('allowed-once');
  await until(() => saved(h, shell.id), 'missing denied result');
  assert.equal(h.requests.length, 1);
  assert.equal(h.device.length, 0);
  const row = saved(h, shell.id);
  assert.equal(row.returns[0].isError, true);
  assert.deepEqual(row.unissued, [shell.id]);
  await h.idle(2);
  assert.match(visible(h.requests[1]), /先不要查/);
  assert.doesNotMatch(JSON.stringify(h.requests[1].messages), /unread-413/);
  assert.equal(h.device.length, 0);
});

test('an unrelated private question keeps the background reader of the same owner', async t => {
  const launch = call('launch', 'bash', { command: 'fixture', run_in_background: true });
  const waitForOutput = async function* (request) {
    const [job_id] = request.tools.find(tool => tool.name === 'job_output').parameters.properties.job_id.enum;
    yield { type: 'block-end', index: 0, block: call('waiter', 'job_output', { job_id, wait: true }) };
    yield { type: 'finish', reason: { kind: 'tool-calls' } };
  };
  const h = await setup(t, [[launch], waitForOutput, [quiet('chat')], [quiet('done')]]);
  h.hear('等后台检查结束。');
  await until(() => h.events.some(e => e.type === 'direct-tool-start' && e.data.callId === 'waiter'),
    'background output not requested');
  h.hear('顺便问你今天开心吗？');
  await until(() => h.requests.length === 3 && !h.runtime.snapshot().thinking, 'missing private question');
  h.device[0].stdout.write('完成结果 864');
  h.device[0].finish();
  await h.idle(4);
  const result = receipt(h.requests[3], 'waiter');
  assert.equal(result.isError, false);
  assert.match(text(result), /完成结果 864/);
  assert.equal(h.observed.filter(e => e.kind === 'result').length, 0);
  assert.equal(h.device[0].stops, 0);
  assert.equal(h.device.length, 1);
  assert.equal(Object.values(h.history().accounts).flat().flatMap(r => r.returns ?? [])
    .filter(r => r.toolCallId === 'waiter').length, 1);
});

// Use the real native tools and permission landing checks with in-memory devices.
async function surfaceFixture(t, steps) {
  const { createPhoneTools, toolDefs: phoneDefs } = await import('../src/phone/tools.js');
  const { createBrowserTools, toolDefs: browserDefs } = await import('../src/computer/browser.js');
  const { registerLands } = await import('../src/lands.js');
  const h = await setup(t, steps);
  const executed = [], taps = [], clicks = [];
  const app = { pkg: 'fixture.notes', name: '便签' };
  const buttons = (changed, north) => changed ? [north ? '已打开北门' : '已打开南门'] : ['南门', '北门'];
  const screen = () => ({
    app, size: { width: 640, height: 900 },
    items: buttons(taps.length, taps.at(-1)?.[1] === 440).map((words, i) => ({
      words, x: 180, y: 220 + i * 220, type: 'android.widget.Button',
    })),
  });
  const phone = createPhoneTools({
    backend: {
      read: screen, settle: async () => screen(), apps: async () => [app],
      launch: async (_pkg, check) => check(),
      tap: async (x, y, check) => { check(); taps.push([x, y]); },
    },
    sleep: async () => {},
  });
  const browser = createBrowserTools({
    backend: {
      read: () => ({ url: 'https://example.invalid/desk', pageId: 'fixture',
        tree: buttons(clicks.length, clicks.at(-1) === 'e2')
          .map((name, i) => ({ role: 'button', name, ref: 'e' + (i + 1) })) }),
      open: async (_url, check) => check(),
      click: async (ref, check) => { check(); clicks.push(ref); },
      async health(check) {
        check();
        return { total: 1, responding: 1, crashed: 0, unknown: 0,
          epoch: 'fixture', targets: new Map([['internal-a', 'responding']]) };
      },
    },
    sleep: async () => {},
  });
  for (const [tools, definitions] of [[phone, phoneDefs()], [browser, browserDefs()]]) {
    for (const def of definitions) {
      t.after(registerLands(def.name, (input, session) => tools.lands(def.name, input, session)));
      t.after(h.root.tools.register({
        ...def,
        output: { schema: { type: 'object', additionalProperties: true },
          render: (_args, value) => [{ type: 'text', text: value.text }] },
        execute(input, exec) {
          executed.push(exec.callId);
          return tools.run(def.name, input, exec.agent.session, exec);
        },
      }));
    }
  }
  return { h, executed, taps, clicks };
}

for (const [name, input, independent] of [
  ['phone_look', {}, 'browser_look'],
  ['phone_wait', { appear: '北门' }, 'browser_health'],
  ['phone_open', { app: '便签' }, 'phone_look'],
  ['browser_look', {}, 'phone_look'],
  ['browser_open', { url: 'https://example.invalid/desk' }, 'browser_health'],
  ['browser_act', { do: 'wait', text: '北门' }, 'phone_look'],
  ['browser_health', {}, 'phone_look'],
]) {
  test('a fresh observation replaces the old choice after ' + name + ' with ' + independent, async t => {
    const mobile = name.startsWith('phone_');
    const action = (id, fresh) => mobile
      ? call(id, 'phone_tap', { target: [180, fresh ? 440 : 220] })
      : call(id, 'browser_act', { do: 'click', target: fresh ? 'e2' : 'e1' });
    const initial = mobile !== independent.startsWith('phone_') ? ['observe', 'side'] : ['observe'];
    const page = name === 'browser_health' ? [call('actual-page', 'browser_look')] : [];
    const answer = '已打开北门。';
    const { h, executed, taps, clicks } = await surfaceFixture(t, [
      [call('observe', name, input), action('stale', false), call('side', independent)],
      ...(page.length ? [page] : []),
      async function* (request) {
        const screen = receipt(request, page[0]?.id ?? 'observe');
        const fresh = screen && (mobile ? /北门」\(180,440\)/ : /\[e2\].*北门/).test(text(screen));
        yield { type: 'block-end', index: 0, block: fresh ? action('fresh', true) : quiet('missing') };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
      },
      async function* (request) {
        const result = receipt(request, 'fresh');
        const confirmed = result && !result.isError && text(result).includes('已打开北门');
        yield { type: 'block-end', index: 0, block: confirmed ? send('report', answer) : quiet('failed') };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
      },
      [quiet('done')],
    ]);
    h.hear('先看清楚再打开北门，另一项也查一下，办妥告诉我。');
    await until(() => h.requests.length >= 2, 'no decision after the first observations');
    assert.deepEqual(executed.slice(0, initial.length), initial);
    for (const id of initial) {
      const result = receipt(h.requests[1], id);
      assert(result && !result.isError && text(result).length);
    }
    await h.idle(4 + page.length);
    assert.deepEqual(executed, [...initial, ...page.map(c => c.id), 'fresh']);
    assert.deepEqual(taps, mobile ? [[180, 440]] : []);
    assert.deepEqual(clicks, mobile ? [] : ['e2']);
    assert.deepEqual(delivered(h), [answer]);
    assert.deepEqual(saved(h, 'observe').returns.map(r => r.toolCallId), initial);
    assert(!JSON.stringify(h.history()).includes('"stale"'));
  });
}

for (const barrier of [read('shell'), call('click', 'browser_act', { do: 'click', target: 'e1' }),
  send('reply', '已点击'), call('same', 'phone_look')]) {
  test('a deferred phone tap cannot pull an observation through ' + barrier.name, async t => {
    const { h, executed, taps, clicks } = await surfaceFixture(t, [[
      call('observe', 'phone_look'), call('stale', 'phone_tap', { target: [180, 220] }),
      barrier, call('side', 'browser_look'),
    ], [quiet('hold')]]);
    h.hear('先看手机，再打开对应页面。');
    await until(() => h.requests.length === 2 || h.device.length, 'missing observation');
    assert.equal(h.device.length, 0);
    await h.idle(2);
    assert.deepEqual(executed, ['observe']);
    assert.deepEqual([...taps, ...clicks, ...delivered(h)], []);
    assert.deepEqual(saved(h, 'observe').returns.map(r => r.toolCallId), ['observe']);
  });
}

test('passive browser wait after deferred phone action', async t => {
  const { h, executed, taps } = await surfaceFixture(t, [[call('screen', 'phone_look'),
    call('tap', 'phone_tap', {target:[180,220]}), call('wait', 'browser_act', {do:'wait', text:'北门'})],
    [quiet('end')]]);
  h.hear('看看手机，也看一下网页有没有出现北门。');
  await h.idle(2);
  assert.deepEqual(taps, []);
  assert.deepEqual(executed, ['screen','wait']);
  assert.match(text(receipt(h.requests[1], 'wait')), /北门/);
});

async function observingTogether(t, calls, policy) {
  const { createBrowserTools, toolDefs: browserDefs } = await import('../src/computer/browser.js');
  const { createPhoneTools, toolDefs: phoneDefs } = await import('../src/phone/tools.js');
  const { registerLands } = await import('../src/lands.js');
  const h = await setup(t, [calls, [quiet('hold')], [quiet('done')]], { delayed: true });
  const starts = [], gates = calls.map(() => h.hold());
  async function pause(name) {
    starts.push(name);
    await gates[starts.length - 1].promise;
  }
  const file = join(h.home, 'her', 'north.txt');
  writeFileSync(file, '北门 817');
  h.root.provide('fs', {
    resolve: async (name, { cwd }) => join(cwd, name),
    processPath: path => path,
    async stat(path) {
      const { size, mtimeMs } = lstatSync(path);
      return { type: 'file', size, version: mtimeMs };
    },
    async readText(path) {
      await pause('read');
      return readFileSync(path, 'utf8');
    },
  });
  const browser = createBrowserTools({ backend: {
    async health(check) {
      check();
      await pause('browser_health');
      return { total: 1, responding: 0, crashed: 1, unknown: 0 };
    },
  } });
  const phone = createPhoneTools({ backend: {
    async read() {
      await pause('phone_look');
      return { app: { pkg: 'local.fixture', name: '本地' }, size: { width: 640, height: 900 }, window: 1,
        items: [{ n: 1, x: 80, y: 90, w: 100, h: 50, words: '东门 425', window: 1 }] };
    },
  } });
  for (const [tools, def] of [
    [browser, browserDefs().find(d => d.name === 'browser_health')],
    [phone, phoneDefs().find(d => d.name === 'phone_look')],
  ]) {
    t.after(registerLands(def.name, (args, session) => tools.lands(def.name, args, session)));
    h.root.tools.register({
      ...def,
      output: { schema: { type: 'object', additionalProperties: true },
        render: (_args, result) => [{ type: 'text', text: result.text }] },
      execute: (args, exec) => tools.run(def.name, args, exec.agent.session, exec),
    });
  }
  const approval = h.hold();
  let asked = false;
  if (policy) {
    t.after(h.root.on('tools/pre-execute', (exec, next) => exec.name === 'phone_look'
      ? { kind: policy, reason: 'fixture' } : next()));
    h.root.provide('approval', { request: () => { asked = true; return approval.promise; } });
  }
  await h.start();
  h.hear('检查浏览器、手机和文件。');
  return { h, starts, gates, approval, asked: () => asked };
}

const together = [call('h', 'browser_health'), call('p', 'phone_look', { image: false }), fileRead('f')];

test('cross-device observations start together and retain native ordered receipts', async t => {
  const { h, starts, gates } = await observingTogether(t, together);
  await until(() => starts.length === 3, 'observations did not overlap');
  assert.deepEqual(starts, together.map(c => c.name));
  gates[0].resolve();
  await until(() => h.requests.length === 2, 'settled first result did not wake the owner');
  assert.equal(JSON.parse(text(receipt(h.requests[1], 'h'))).state, 'returned');
  for (const id of ['p', 'f']) assert.equal(JSON.parse(text(receipt(h.requests[1], id))).state, 'pending');
  gates[2].resolve();
  gates[1].resolve();
  await until(() => !h.runtime.busy, 'batch did not settle');
  const final = h.requests.at(-1);
  assert.deepEqual(final.messages.filter(m => together.some(c => c.id === m.toolCallId))
    .map(m => m.toolCallId), ['h', 'p', 'f']);
  assert.match(text(receipt(final, 'p')), /东门 425/);
  assert.match(text(receipt(final, 'f')), /北门 817/);
  assert.equal(h.runtime.snapshot().error, null);
});

for (const [name, calls] of [
  ['same phone', [together[1], together[0], call('p2', 'phone_look', { image: false })]],
  ['same browser', [together[0], together[1], call('h2', 'browser_health')]],
  ['shell', [together[0], read('s'), together[1]]],
]) {
  test('exclusive observation barrier for ' + name, async t => {
    const { h, starts, gates } = await observingTogether(t, calls);
    await until(() => starts.length > 0, 'first call did not start');
    await wait(80);
    assert.deepEqual(starts, [calls[0].name]);
    assert.equal(h.device.length, 0);
    gates.forEach(gate => gate.resolve());
    if (name === 'shell') {
      await until(() => h.device.length === 1, 'missing shell');
      assert.equal(starts.length, 1);
      h.device[0].finish();
    }
    await h.idle(2);
  });
}

test('a denied observation does not stop other permitted reads', async t => {
  const { h, starts, gates } = await observingTogether(t, together, 'deny');
  await until(() => starts.length === 2, 'permitted siblings did not start');
  assert.deepEqual(starts, ['browser_health', 'read']);
  gates.forEach(gate => gate.resolve());
  await h.idle(2);
  assert.equal(receipt(h.requests[1], 'p').isError, true);
});

test('an approval after correction cannot release a pending observation or its sibling', async t => {
  const { h, starts, gates, asked, approval } = await observingTogether(t, together, 'ask');
  await until(asked, 'approval not reached');
  assert.deepEqual(starts, ['browser_health']);
  h.hear('不用查了。');
  await until(() => h.requests.length === 2, 'correction not received');
  approval.resolve('allowed-once');
  gates.forEach(gate => gate.resolve());
  await until(() => !h.runtime.busy, 'batch did not settle');
  assert.deepEqual(starts, ['browser_health']);
  assert.equal(h.runtime.snapshot().error, null);
});
