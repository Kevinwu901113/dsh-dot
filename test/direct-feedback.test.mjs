import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { setImmediate as turn } from 'node:timers/promises';
import { Context } from '@deepseek-ai/cordis';
import { LlmAdapter, LlmRuntime } from '@deepseek-ai/dsh-llm';
import { ToolsService } from '@deepseek-ai/dsh-tools';
import { toolDefs as phoneDefs } from '../src/phone/tools.js';
import { toolDefs as browserDefs } from '../src/computer/browser.js';
import { registerLands } from '../src/lands.js';
import { applyTrunk, defaults } from '../src/trunk/index.js';

const call = (id, name, args = {}) => ({ type: 'tool-call', name, id, arguments: JSON.stringify(args) });
const send = (id, value) => call(id, 'send', { bubbles: [value] });
const quiet = id => call(id, 'quiet');
const run = call('run', 'bash', { command: 'cat notice.txt' });
const phone = call('open', 'phone_open', { app: '备忘录' });
const web = call('open', 'browser_open', { url: 'https://example.invalid/notice' });
const text = m => m.content.map(b => b.text ?? '').join('');
const receipt = (request, id) => request.messages.find(m => m.toolCallId === id);
const result = (request, id) => text(receipt(request, id)).replace(/^\{"start":\d+,"returned":\d+\}/, '');
const pending = (request, id) => JSON.parse(text(receipt(request, id))).partial;
const operation = (request, id) => JSON.parse(text(receipt(request, id))).operation;
const values = h => h.peer.map(m => m.value);

// The real Direct, channel, model adapter, tool gate, writer and history all
// run locally. Only the model, transport and device endpoints are scripted.
async function setup(t, steps) {
  const home = mkdtempSync(join(tmpdir(), 'dot-feedback-'));
  const prev = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  const root = new Context();
  const requests = [], peer = [], events = [], jobs = [], devices = [], releases = [];
  function gate() {
    const deferred = Promise.withResolvers();
    releases.push(deferred.resolve);
    return deferred;
  }
  t.after(async () => {
    for (const release of releases) release();
    await root.fiber.dispose();
    if (prev === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = prev;
    rmSync(home, { recursive: true, force: true });
  });
  let receive, early, trunk;
  const qq = {
    owner: '2', selfId: '1', connected: true,
    onMessage(fn, arriving) {
      receive = fn;
      early = arriving;
      return () => { receive = early = undefined; };
    },
    async send(to, value, images, allowed) {
      if (qq.beforeSend) await qq.beforeSend(value);
      if (!allowed()) return { interrupted: true, sent: 0 };
      peer.push({ to, value });
      return { sent: 1 };
    },
  };
  const vm = {};
  root.provide('dshComputer', vm);
  root.provide('subprocess', {
    vm,
    spawnInVm() {
      const stdout = new PassThrough(), stderr = new PassThrough(), done = gate();
      const job = { stdout, stops: 0, ended: false, lose: done.reject, finish(result = { exitCode: 0 }) {
        stdout.end();
        stderr.end();
        job.ended = true;
        done.resolve(result);
      } };
      jobs.push(job);
      return { stdout, stderr, done: done.promise, terminate() { job.stops++; } };
    },
  });
  root.provide('systemPrompt', { tools() {} });
  root.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'local', model: 'fake' }) });
  root.provide('dshQq', qq);
  await root.plugin(ToolsService);
  await root.plugin(LlmRuntime);
  class Adapter extends LlmAdapter {
    async resolveModel(provider, id) {
      return { provider, id, name: id, defaultMaxTokens: 512, inputModalities: ['text'] };
    }
    async *stream(request) {
      const step = steps[requests.push(request) - 1];
      const block = typeof step === 'function' ? step(request) : step;
      const batch = Array.isArray(block) ? block : [block ?? quiet('unexpected-' + requests.length)];
      for (const [index, item] of batch.entries()) yield { type: 'block-end', index, block: item };
      if (block === pause.block) {
        pause.entered = true;
        await pause.gate.promise;
      }
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
    }
  }
  const pause = { gate: gate() };
  root.llm.registerAdapter(['local'], new Adapter());
  await root.inject(['tools', 'llm', 'agentDefaultModel'], ctx => {
    ctx.tools.setRoot({ include: () => () => {}, getAll: () => [], get: () => undefined });
    for (const def of [phoneDefs(), browserDefs()].flat().filter(d => [phone.name, web.name].includes(d.name))) {
      t.after(registerLands(def.name, () => null));
      ctx.tools.register({
        ...def,
        output: { schema: { type: 'object', additionalProperties: true },
          render: (_args, value) => [{ type: 'text', text: value.text }] },
        async execute(_args, exec) {
          const done = gate();
          devices.push({ report: exec.dotObserve, finish: value => done.resolve({ text: value }) });
          return done.promise;
        },
      });
    }
    trunk = applyTrunk(ctx, { ...defaults, home, direct: true, herEffort: 'off' }, {
      logger: { info() {}, warn() {} },
      deps: { createMemory: () => ({ tools: () => ({ tools: [] }) }), quietMs: 1,
        sleep: async () => {}, audit: (type, data) => events.push({ type, data }) },
    });
  });
  const runtime = trunk.direct;
  await runtime.ready;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const hear = (value, fields) => {
    const message = { kind: 'private', owner: true, userId: qq.owner, text: value, ...fields };
    early(message);
    receive(message);
    t.mock.timers.tick(1);
  };
  // No real sleeps. Each turn drains I/O, then advances the coalescing timers.
  const until = async (check, label) => {
    for (let i = 0; i < 32; i++) {
      await turn();
      assert.equal(runtime.snapshot().error, null);
      if (check()) return;
      t.mock.timers.tick(1000);
    }
    assert.fail(label + ' / ' + JSON.stringify({ requests: requests.length, peer, events: events.map(e => e.type) }));
  };
  const idle = async count => {
    await until(() => !runtime.busy, 'Direct did not settle');
    assert.equal(requests.length, count, JSON.stringify({ peer, events: events.map(e => e.type) }));
    assert(peer.every(m => m.to === 'user:2'));
  };
  return { runtime, hear, until, idle, requests, jobs, devices, peer, pause, qq, gate, vm,
    history: () => JSON.parse(readFileSync(join(home, 'dsh-dot-direct.json'), 'utf8')) };
}

test('the VM can regain the shell independently of its browser without a new session', async t => {
  const h = await setup(t, [quiet('a'), quiet('b'), quiet('c')]);
  for (const [index, state] of ['off', 'shell-only', 'ready'].entries()) {
    h.vm.status = () => ({ state, error: 'private-error' });
    h.hear('看看电脑目前能做什么。');
    await h.idle(index + 1);
    const req = h.requests[index];
    assert.equal(req.tools.some(s => s.name === 'bash'), index > 0);
    assert.equal(req.tools.some(s => s.name === web.name), index === 2);
    assert.doesNotMatch(JSON.stringify(req.messages), /private-error/);
    if (index < 2) assert.match(JSON.stringify(req.messages), new RegExp(state));
  }
});

test('a failed last browser probe allows reconnection, a shutdown before dispatch cancels only the tool', async t => {
  const h = await setup(t, [web, send('update', '电脑刚才断了。'), quiet('done')]);
  let state = 'ready';
  h.vm.status = () => ({ state, browserReady: false });
  h.pause.block = web;
  h.hear('查一下网页。');
  await h.until(() => h.pause.entered, 'no decision');
  assert(h.requests[0].tools.some(t => t.name === web.name));
  assert.match(JSON.stringify(h.requests[0].messages), /disconnected/);
  state = 'off';
  h.pause.gate.resolve();
  await h.idle(3);
  assert.equal(h.devices.length, 0);
  assert.match(result(h.requests[1], 'open'), /操作未发出/);
  assert.deepEqual(values(h), ['电脑刚才断了。']);
});

test('a lost exit receipt is not replayed as a new process and fresh reads are not cached', async t => {
  const h = await setup(t, [run, { ...run, id: 'again' }, quiet('pause'),
    { ...run, id: 'fresh' }, { ...run, id: 'check' }, quiet('done')]);
  h.hear('看一下文件。');
  await h.until(() => h.jobs.length === 1, 'no process');
  h.jobs[0].lose(Error('private-error'));
  await h.idle(3);
  assert.equal(h.jobs.length, 1);
  assert.match(result(h.requests[1], 'run'), /执行结果未核实/);
  assert.doesNotMatch(JSON.stringify(h.requests[1].messages), /private-error/);
  assert.match(result(h.requests[2], 'again'), /未重复启动/);
  h.hear('再查两次，看看还会不会变。');
  for (const n of [2, 3]) {
    await h.until(() => h.jobs.length === n, 'fresh read blocked');
    h.jobs[n - 1].finish();
  }
  await h.idle(6);
});

test('a background receipt can reopen the exchange without reissuing the uncertain command', async t => {
  const bg = call('bg', 'bash', { command: 'cat notice.txt', run_in_background: true });
  const h = await setup(t, [bg, quiet('wait'), run, quiet('done')]);
  h.hear('在后台查一下。');
  await h.until(() => h.jobs.length === 1 && h.requests.length >= 2 && !h.runtime.snapshot().thinking, 'no background job');
  h.jobs[0].lose(Error('private-error'));
  await h.until(() => h.requests.length >= 4, 'no background receipt');
  await h.idle(4);
  assert.equal(h.jobs.length, 1);
  assert.match(result(h.requests[3], 'run'), /未重复启动/);
  assert.doesNotMatch(JSON.stringify(h.history()), /unconfirmed|private-error/);
});

test('an interruption keeps the running operation without reviving a live-only preview', async t => {
  const stale = send('stale', '旧入口');
  const h = await setup(t, [web, stale, quiet('heard'), send('fresh', '已确认新入口'), quiet('done')]);
  h.pause.block = stale;
  h.hear('查一下入口。');
  await h.until(() => h.devices.length === 1, 'no device');
  const [device] = h.devices;
  let checks = 0;
  device.report('旧入口', () => '旧入口', async () => { checks++; return true; });
  await h.until(() => h.pause.entered, 'no preview');
  assert.equal(pending(h.requests[1], 'open'), '旧入口');
  h.hear('先说现在从哪里进。');
  await h.until(() => h.requests.length === 3, 'no interruption');
  assert.deepEqual(pending(h.requests[2], 'open'), { beforeInput: { invalidated: true } });
  assert.equal(operation(h.requests[2], 'open').device, 'computer');
  assert.deepEqual(operation(h.requests[2], 'open').source, { afterInput: 1, surface: 'browser', returns: 'page' });
  assert.doesNotMatch(JSON.stringify(h.requests[2].messages), /旧入口/);
  h.pause.gate.resolve();
  await h.until(() => !h.runtime.snapshot().thinking, 'not quiet');
  device.finish('新入口');
  await h.idle(5);
  assert.equal(checks, 0);
  assert.equal(h.devices.length, 1);
  assert.deepEqual(values(h), ['已确认新入口']);
});

for (const change of ['same chat', 'group', 'changed owner']) {
  test('a pending device keeps an earlier observation only for the same private input span: ' + change, async t => {
    const stale = send('stale', '先去东侧');
    const h = await setup(t, [web, stale, quiet('heard'), quiet('finish'), quiet('again')]);
    h.pause.block = stale;
    h.hear('查今晚开放时间。');
    await h.until(() => h.devices.length === 1, 'no device');
    const [device] = h.devices;
    let reads = 0;
    device.report('临时展讯', () => { reads++; return '临时展讯'; });
    await h.until(() => h.pause.entered, 'no preview');
    const before = reads;
    if (change === 'changed owner') h.qq.owner = '3';
    h.hear('你喜欢看展吗？', change === 'group'
      ? { kind: 'group', groupId: '7', owner: false, userId: '4' } : undefined);
    await h.until(() => h.requests.length >= 3, 'no interruption');
    assert.equal(reads, before);
    if (change === 'same chat') {
      assert.deepEqual(pending(h.requests[2], 'open'), { beforeInput: '临时展讯' });
      assert.deepEqual(operation(h.requests[2], 'open'), operation(h.requests[1], 'open'));
    } else assert.doesNotMatch(JSON.stringify(h.requests[2].messages), /临时展讯|onSettle/);
    h.pause.gate.resolve();
    device.finish('今晚七点');
    await h.until(() => !h.runtime.busy, 'did not settle');
    assert.deepEqual(values(h), []);
    assert.doesNotMatch(JSON.stringify(h.history()), /临时展讯/);
  });
}

for (const open of [phone, web]) {
  test(open.name + ' coalesces changed previews during a decision and still delivers the final receipt', async t => {
    const first = '临时入口东门', last = '最新入口北门', final = '核实终值西门';
    const stale = send('stale', first);
    const h = await setup(t, [open, stale, req => send('updated', pending(req, 'open')),
      req => send('final', result(req, 'open')), quiet('done')]);
    h.pause.block = stale;
    h.hear('打开公告，先告诉我临时入口，查完再发确认结果。');
    await h.until(() => h.devices.length === 1, 'no device');
    const [device] = h.devices;
    device.report(first);
    await h.until(() => h.pause.entered, 'no first decision');
    assert.equal(pending(h.requests[1], 'open'), first);
    device.report('临时入口南门');
    device.report(last);
    device.report(last);
    t.mock.timers.tick(1000);
    await turn();
    assert.equal(h.runtime.snapshot().stale, 0);
    assert.equal(h.requests.length, 2);
    assert.deepEqual(values(h), []);
    h.pause.gate.resolve();
    await h.until(() => !h.runtime.snapshot().thinking && h.runtime.snapshot().inFlight === 1,
      'incomplete decision');
    assert.deepEqual(values(h), [last]);
    assert.equal(h.requests.length, 3);
    assert.equal(pending(h.requests[2], 'open'), last);
    device.report(last);
    t.mock.timers.tick(1000);
    await turn();
    assert.equal(h.requests.length, 3);
    device.finish(final);
    await h.idle(5);
    assert.deepEqual(values(h), [last, final]);
    assert.equal(result(h.requests[3], 'open'), final);
    assert.equal(h.devices.length, 1);
    assert.equal(h.runtime.snapshot().stale, 0);
    const state = h.history();
    assert.equal(state.accounts[state.active].filter(r => r.returns?.some(m => m.toolCallId === 'open')).length, 1);
  });
}

test('a stale VM proposal expires without interrupting its decoder when later stdout arrives', async t => {
  const waiting = send('stale', '正在查');
  const h = await setup(t, [run, waiting, req => send('interim', pending(req, 'run')),
    req => send('final', result(req, 'run').split('\n')[1]), quiet('done')]);
  h.pause.block = waiting;
  h.hear('看通知。看到入口先发，确认时间后再发。');
  await h.until(() => h.jobs.length === 1, 'no command');
  const [job] = h.jobs;
  job.stdout.write('正在查');
  await h.until(() => h.pause.entered, 'no first decision');
  assert.equal(pending(h.requests[1], 'run'), '正在查');
  job.stdout.write('，东门');
  job.stdout.write('改北门');
  t.mock.timers.tick(1000);
  await turn();
  assert.equal(h.runtime.snapshot().stale, 0);
  assert.equal(h.requests.length, 2);
  h.pause.gate.resolve();
  await h.until(() => h.requests.length >= 3 && !h.runtime.snapshot().thinking && h.runtime.snapshot().inFlight === 1,
    'incomplete decision');
  assert.deepEqual(values(h), ['正在查，东门改北门']);
  assert.equal(h.requests.length, 3);
  job.stdout.write('\n十点');
  job.finish();
  await h.idle(5);
  assert.deepEqual(values(h), ['正在查，东门改北门', '十点']);
  assert.match(result(h.requests[3], 'run'), /十点\n\[exit code: 0\]/);
  assert.equal(h.jobs.length, 1);
  assert.equal(h.runtime.snapshot().stale, 0);
});

for (const [action, device, independent] of [[phone, 'phone', web], [web, 'computer', phone]]) {
  test(device + ' exposes only the in-flight resource and keeps independent choices', async t => {
    const h = await setup(t, [action, quiet('later'), quiet('done')]);
    h.hear('帮我查一下通知。');
    await h.until(() => h.devices.length === 1, 'no device');
    h.devices[0].report('暂时可见的材料');
    await h.until(() => h.requests.length === 2, 'no interim view');
    const req = h.requests[1];
    const offered = req.tools.map(tool => tool.name);
    const before = h.requests[0].tools.map(tool => tool.name);
    const busy = before.filter(tool => !offered.includes(tool) &&
      (device === 'phone' ? tool.startsWith('phone_') : tool.startsWith('browser_') || tool === 'bash'));
    const source = device === 'phone' ? { afterInput: 1, surface: 'phone', returns: 'screen' }
      : { afterInput: 1, surface: 'browser', returns: 'page' };
    assert.deepEqual(operation(req, 'open'), { device, onSettle: 'tool_result', busy, source });
    assert(busy.includes(action.name));
    assert(offered.includes('bash'));
    assert(offered.includes(independent.name));
    assert(offered.includes('send') && offered.includes('quiet'));
    assert.doesNotMatch(JSON.stringify(h.history()), /onSettle|暂时可见的材料/);
    h.devices[0].finish('已核实');
    await h.idle(3);
    assert.doesNotMatch(JSON.stringify(h.requests[2].messages), /onSettle/);
    assert.deepEqual(values(h), []);
  });
}

const occupiedRun = { ...run, id: 'blocked' };
const greeting = send('reply', '在呀。');
const stop = call('stop', 'job_kill', { callId: run.id });
for (const [name, proposed, expected] of [
  ['confirmed speech', [greeting, occupiedRun, stop], ['在呀。']],
  ['blocked first', [occupiedRun, greeting, stop], []],
  ['unseen job list result', [call('list', 'job_list'), greeting, occupiedRun], []],
]) {
  test('a busy command admits only its valid prefix: ' + name, async t => {
    const h = await setup(t, [run, proposed, quiet('next'), quiet('done')]);
    h.hear('查一下通知。');
    await h.until(() => h.jobs.length === 1, 'no command');
    const [job] = h.jobs;
    h.hear('你在吗？');
    await h.until(() => h.requests.length >= 2 && !h.runtime.snapshot().thinking &&
      h.runtime.snapshot().inFlight === 1, 'no independent decision');
    assert(!h.requests[1].tools.some(tool => tool.name === 'bash'));
    assert.deepEqual(values(h), expected);
    assert.equal(job.stops, 0);
    assert.equal(job.ended, false);
    job.finish();
    await h.idle(name === 'blocked first' ? 3 : 4);
    assert.equal(h.jobs.length, 1);
    assert.equal(job.stops, 0);
    assert.deepEqual(values(h), expected);
    assert.match(result(h.requests.at(-1), 'run'), /exit code: 0/);
    assert.doesNotMatch(JSON.stringify(h.history()), /"blocked"|"stop"/);
  });
}

test('an earlier send still requires a fresh observation when a later device is busy', async t => {
  const h = await setup(t, [web, [send('stale', '东门'), { ...web, id: 'blocked' }], quiet('done')]);
  h.hear('查一下入口。');
  await h.until(() => h.devices.length === 1, 'no browser');
  let checks = 0;
  h.devices[0].report('东门', () => '东门', async () => { checks++; return false; });
  await h.until(() => checks === 1 && !h.runtime.snapshot().thinking, 'no revalidation');
  h.devices[0].finish('西门');
  await h.idle(3);
  assert.equal(h.devices.length, 1);
  assert.deepEqual(values(h), []);
  assert.match(result(h.requests[2], 'open'), /西门/);
});

test('a busy suffix does not let an old owner’s speech cross a rebinding', async t => {
  const stale = [send('stale', '私聊旧内容'), { ...web, id: 'blocked' }];
  const h = await setup(t, [web, stale, quiet('new-owner')]);
  h.pause.block = stale;
  h.hear('查一下私聊通知。');
  await h.until(() => h.devices.length === 1, 'no browser');
  h.devices[0].report('私聊旧内容');
  await h.until(() => h.pause.entered, 'no old proposal');
  h.qq.owner = '3';
  h.hear('换了账号。');
  await h.until(() => h.requests.length === 3, 'no new owner');
  h.pause.gate.resolve();
  h.devices[0].finish('旧结果');
  await h.idle(3);
  assert.doesNotMatch(JSON.stringify(h.requests[2].messages), /私聊旧内容|旧结果/);
  assert.deepEqual(values(h), []);
  assert.equal(h.devices.length, 1);
});

test('a user can add an independent phone lookup while the original VM command keeps running', async t => {
  const stale = send('stale', '旧答复');
  const h = await setup(t, [run, stale, phone,
    req => send('phone-result', result(req, 'open')), quiet('wait'),
    req => send('original-result', result(req, 'run').split('\n')[1]), quiet('done')]);
  h.pause.block = stale;
  h.hear('查电脑里的通知，告诉我集合地点。');
  await h.until(() => h.jobs.length === 1, 'no command');
  const [job] = h.jobs;
  job.stdout.write('读取中');
  await h.until(() => h.pause.entered, 'no first decision');
  h.hear('另外，打开手机备忘录，告诉我今天要买什么。');
  await h.until(() => h.devices.length === 1, 'phone did not start independently');
  assert.equal(job.ended, false);
  assert.equal(job.stops, 0);
  assert.equal(h.runtime.snapshot().stale, 1);
  const req = h.requests[2];
  assert.match(text(req.messages.find(m => m.role === 'user' && text(m).includes('备忘录'))), /今天要买什么/);
  assert.equal(pending(req, 'run'), '读取中');
  assert(!req.tools.some(tool => tool.name === 'bash'));
  assert(req.tools.some(tool => tool.name === web.name));
  assert(req.tools.some(tool => tool.name === 'phone_open'));
  h.pause.gate.resolve();
  h.devices[0].finish('牛奶和鸡蛋');
  await h.until(() => !h.runtime.snapshot().thinking && h.runtime.snapshot().inFlight === 1,
    'phone result did not settle');
  assert.deepEqual(values(h), ['牛奶和鸡蛋']);
  assert.equal(job.ended, false);
  job.stdout.write('\n集合在天桥下');
  job.finish();
  await h.idle(7);
  assert.deepEqual(values(h), ['牛奶和鸡蛋', '集合在天桥下']);
  assert.equal(h.jobs.length, 1);
  assert.equal(h.devices.length, 1);
  assert.equal(job.stops, 0);
  assert.equal(h.runtime.snapshot().stale, 1);
  assert.equal(result(h.requests[5], 'open'), '牛奶和鸡蛋');
  assert.match(result(h.requests[5], 'run'), /集合在天桥下/);
});

test('one visible invocation can wait through previews without blocking speech or losing its final receipt', async t => {
  const h = await setup(t, [web, [send('chat', '我喜欢傍晚。'), call('wait', 'await_result')],
    send('answer', '正式入口西门'), quiet('done')]);
  h.hear('帮我看看入口。你喜欢什么时候去？');
  await h.until(() => h.devices.length === 1, 'no browser');
  const [page] = h.devices;
  page.report('入口暂定东门');
  await h.until(() => h.peer.length === 1 && h.runtime.snapshot().inFlight === 1 &&
    !h.runtime.snapshot().thinking, 'speech did not settle');
  page.report('入口暂定北门');
  t.mock.timers.tick(1000);
  await turn();
  assert.equal(h.requests.length, 2);
  assert.deepEqual(values(h), ['我喜欢傍晚。']);
  page.finish('正式入口西门');
  await h.idle(4);
  assert.deepEqual(values(h), ['我喜欢傍晚。', '正式入口西门']);
  assert.deepEqual(h.requests.map(r => r.tools.some(s => s.name === 'await_result')), [false, true, false, false]);
  assert.equal(result(h.requests[2], 'open'), '正式入口西门');
  assert.doesNotMatch(JSON.stringify(h.history()), /await_result/);
});

test('a wait has no executable tail and a new input sees only the superseded screen reference', async t => {
  const h = await setup(t, [phone, [call('wait', 'await_result'), send('unsafe', '东门')],
    send('chat', '我喜欢傍晚。'), send('answer', '西门'), quiet('done')]);
  h.hear('帮我看看入口。');
  await h.until(() => h.devices.length === 1, 'no phone');
  const [app] = h.devices;
  app.report('入口暂定东门');
  await h.until(() => h.requests.length === 2 && !h.runtime.snapshot().thinking, 'no wait');
  app.report('入口暂定北门');
  t.mock.timers.tick(1000);
  await turn();
  h.hear('你喜欢什么时候去？');
  await h.until(() => h.peer.length === 1 && !h.runtime.snapshot().thinking &&
    h.runtime.snapshot().inFlight === 1, 'chat did not progress');
  assert.deepEqual(values(h), ['我喜欢傍晚。']);
  assert.deepEqual(pending(h.requests[2], 'open'), { beforeInput: { invalidated: true } });
  assert.equal(operation(h.requests[2], 'open').source.afterInput, 1);
  assert.doesNotMatch(JSON.stringify(h.requests[2].messages), /东门|北门/);
  app.finish('西门');
  await h.idle(5);
  assert.deepEqual(values(h), ['我喜欢傍晚。', '西门']);
});

test('the two owners of device observations are their own visible inputs, not the newest speaker turn', async t => {
  const first = call('first', 'browser_open', { url: 'https://private.invalid/hidden?query=private-query#private-fragment' });
  const second = call('second', 'phone_open', { link: 'https://private.invalid/hidden?query=private-query#private-fragment' });
  const h = await setup(t, [first, quiet('first-quiet'), second, quiet('second-quiet'), quiet('third'), quiet('done')]);
  h.hear('看看手头那份通知。');
  await h.until(() => h.devices.length === 1, 'no first action');
  h.devices[0].report('临时通知');
  await h.until(() => h.requests.length === 2 && !h.runtime.snapshot().thinking, 'no first view');
  h.hear('顺便用手机查另一个入口。');
  await h.until(() => h.devices.length === 2, 'no second action');
  h.devices[1].report('手机返回');
  await h.until(() => h.requests.length === 4 && !h.runtime.snapshot().thinking, 'no second view');
  const req = h.requests[3];
  assert.deepEqual(operation(req, 'first').source, { afterInput: 1, surface: 'browser', returns: 'page' });
  assert.deepEqual(operation(req, 'second').source, { afterInput: 2, surface: 'phone', returns: 'screen' });
  assert.doesNotMatch(JSON.stringify(req.messages), /private.invalid|private-query|private-fragment/);
  assert.doesNotMatch(JSON.stringify(h.history()), /onSettle|"surface"/);
  h.devices[1].finish('手机已完成');
  await h.until(() => h.requests.length === 5 && !h.runtime.snapshot().thinking, 'no phone terminal');
  assert.deepEqual(operation(h.requests[4], 'first').source, { afterInput: 1, surface: 'browser', returns: 'page' });
  assert.doesNotMatch(text(receipt(h.requests[4], 'second')), /"surface"/);
  h.devices[0].finish('网页已完成');
  await h.idle(6);
  assert.doesNotMatch(JSON.stringify(h.requests[5].messages), /"surface"/);
});

test('a conversation interruption replaces an old proposal without dropping the work', async t => {
  const old = send('stale', '旧答复');
  const h = await setup(t, [run, old, send('chat', '我喜欢靠窗坐。'), quiet('wait'),
    req => send('result', result(req, 'run').split('\n')[1]), quiet('done')]);
  h.pause.block = old;
  h.hear('查一下通知，告诉我几点发车。');
  await h.until(() => h.jobs.length === 1, 'no command');
  const [job] = h.jobs;
  job.stdout.write('正在读');
  await h.until(() => h.pause.entered, 'no first decision');
  h.hear('你自己喜欢坐哪里？');
  await h.until(() => h.peer.length === 1, 'no reply to the new question');
  h.pause.gate.resolve();
  await h.until(() => !h.runtime.snapshot().thinking && h.runtime.snapshot().inFlight === 1,
    'reply did not settle');
  assert.deepEqual(values(h), ['我喜欢靠窗坐。']);
  assert.equal(job.ended, false);
  assert.equal(job.stops, 0);
  job.stdout.write('\n九点发车');
  job.finish();
  await h.idle(6);
  assert.deepEqual(values(h), ['我喜欢靠窗坐。', '九点发车']);
  assert.equal(h.jobs.length, 1);
  assert.equal(h.runtime.snapshot().stale, 1);
});

test('withdrawal rejects a pending reply, stops the original process and never sends a late result', async t => {
  const stale = send('stale', '要去东门');
  const h = await setup(t, [run, stale, call('stop', 'job_kill', { callId: 'run' }),
    send('ack', '好，已经请求停止。'), quiet('wait'), quiet('done')]);
  h.pause.block = stale;
  h.hear('帮我查通知上的入口。');
  await h.until(() => h.jobs.length === 1, 'no command');
  const [job] = h.jobs;
  job.stdout.write('去东门');
  await h.until(() => h.pause.entered, 'no first decision');
  h.hear('不用再查，停下来，也不用告诉我入口。');
  await h.until(() => job.stops === 1, 'original command did not receive a stop request');
  h.pause.gate.resolve();
  await h.until(() => !h.runtime.snapshot().thinking && h.runtime.snapshot().inFlight === 1,
    'withdrawal did not settle');
  assert.deepEqual(values(h), ['好，已经请求停止。']);
  assert.equal(job.ended, false);
  job.stdout.write('，改去西门');
  job.finish({ exitCode: null, signal: 'SIGTERM' });
  await h.idle(6);
  assert.deepEqual(values(h), ['好，已经请求停止。']);
  assert.equal(job.stops, 1);
  assert.equal(h.jobs.length, 1);
  assert.equal(h.runtime.snapshot().stale, 1);
  assert.match(result(h.requests[5], 'run'), /SIGTERM/);
  assert(!JSON.stringify(h.history()).includes('stale'));
});

for (const finalFirst of [true, false]) {
  test('an in-flight preview cannot outlive the terminal receipt at the same turn: ' +
    (finalFirst ? 'device first' : 'model first'), async t => {
    const stale = send('old', '东门');
    const h = await setup(t, [phone, stale, req => send('checked', result(req, 'open')), quiet('done')]);
    h.pause.block = stale;
    h.hear('查备忘录里的入口，给我最新结果。');
    await h.until(() => h.devices.length === 1, 'no device');
    const [device] = h.devices;
    device.report('东门');
    await h.until(() => h.pause.entered, 'no first decision');
    assert.equal(pending(h.requests[1], 'open'), '东门');
    device.report('北门');
    if (finalFirst) device.finish('西门');
    h.pause.gate.resolve();
    if (!finalFirst) device.finish('西门');
    await h.idle(4);
    assert.deepEqual(values(h), ['西门']);
    assert.equal(result(h.requests[2], 'open'), '西门');
    assert.equal(h.runtime.snapshot().stale <= 1, true);
    assert.equal(h.devices.length, 1);
    assert(!JSON.stringify(h.history()).includes('北门'));
  });
}

test('a changed device preview after quiet remains visible, while duplicate evidence stays silent', async t => {
  const h = await setup(t, [phone, quiet('initial'),
    req => send('updated', pending(req, 'open')), req => send('final', result(req, 'open')), quiet('done')]);
  h.hear('查备忘录里的日程，先告诉我已知时间，确认后再发。');
  await h.until(() => h.devices.length === 1, 'no device');
  const [device] = h.devices;
  device.report('暂定九点');
  await h.until(() => h.requests.length === 2 && !h.runtime.snapshot().thinking && h.runtime.snapshot().inFlight === 1,
    'first observation missing');
  assert.equal(pending(h.requests[1], 'open'), '暂定九点');
  device.report('暂定九点');
  t.mock.timers.tick(1000);
  await turn();
  assert.equal(h.requests.length, 2);
  device.report('改成十点');
  await h.until(() => h.peer.length === 1, 'changed observation missing');
  assert.deepEqual(values(h), ['改成十点']);
  device.finish('最终十一点');
  await h.idle(5);
  assert.deepEqual(values(h), ['改成十点', '最终十一点']);
  assert.equal(h.runtime.snapshot().stale, 0);
});

test('a newer device sample guards the last transport boundary before a pending send', async t => {
  const h = await setup(t, [phone, send('old', '东门'), req => send('update', pending(req, 'open')),
    req => send('final', result(req, 'open')), quiet('done')]);
  const transfer = h.gate();
  const attempts = [];
  h.qq.beforeSend = value => {
    attempts.push(value);
    return transfer.promise;
  };
  h.hear('把备忘录里的临时入口和最后确认的入口告诉我。');
  await h.until(() => h.devices.length === 1, 'no device');
  const [device] = h.devices;
  device.report('东门');
  await h.until(() => attempts.length === 1, 'no first transport attempt');
  for (const value of ['南门', '北门', '北门']) {
    device.report(value);
    t.mock.timers.tick(1000);
    await turn();
  }
  assert.deepEqual(values(h), []);
  assert.equal(h.requests.length, 2);
  transfer.resolve();
  await h.until(() => h.peer.length === 1, 'new preview did not reach the peer');
  assert.deepEqual(values(h), ['北门']);
  assert.equal(h.requests.length, 3);
  device.finish('西门');
  await h.idle(5);
  assert.deepEqual(attempts, ['东门', '北门', '西门']);
  assert.deepEqual(values(h), ['北门', '西门']);
  assert.equal(h.runtime.snapshot().stale, 0);
});

test('an initial device sample during tool generation remains available on the next decision', async t => {
  const stale = send('old', '收到');
  const h = await setup(t, [run, phone, stale,
    req => send('update', pending(req, 'open')), req => send('phone-final', result(req, 'open')),
    quiet('hold'), req => send('final', result(req, 'run').split('\n')[1]), quiet('done')]);
  h.pause.block = stale;
  h.hear('查一下电脑上的集合通知，也看看手机备忘录里的购物清单。');
  await h.until(() => h.jobs.length === 1, 'no command');
  const [job] = h.jobs;
  h.hear('手机上先说一下进展。');
  await h.until(() => h.devices.length === 1, 'no phone');
  const [device] = h.devices;
  job.stdout.write('读取中');
  await h.until(() => h.pause.entered, 'no active model');
  device.report('牛奶');
  t.mock.timers.tick(1000);
  await turn();
  assert.equal(h.runtime.snapshot().stale, 0);
  h.pause.gate.resolve();
  await h.until(() => h.requests.length >= 4 && !h.runtime.snapshot().thinking &&
    h.runtime.snapshot().inFlight === 2, 'incomplete decision');
  assert.deepEqual(values(h), ['收到', '牛奶']);
  device.finish('牛奶和鸡蛋');
  await h.until(() => !h.runtime.snapshot().thinking && h.runtime.snapshot().inFlight === 1,
    'phone result did not settle');
  job.stdout.write('\n集合在天桥下');
  job.finish();
  await h.idle(8);
  assert.deepEqual(values(h), ['收到', '牛奶', '牛奶和鸡蛋', '集合在天桥下']);
  assert.equal(h.runtime.snapshot().stale, 0);
});
