import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { registerLands } from '../src/lands.js';
import { createBrowserTools, toolDefs as browserDefs } from '../src/computer/browser.js';
import { createCdpBrowser } from '../src/computer/browser-cdp.js';
import { createPhoneTools, toolDefs as phoneDefs } from '../src/phone/tools.js';
import { setTimeout as wait } from 'node:timers/promises';
import { Context } from '@deepseek-ai/cordis';
import { LlmAdapter, LlmRuntime } from '@deepseek-ai/dsh-llm';
import { ToolsService } from '@deepseek-ai/dsh-tools';
import { applyTrunk, defaults } from '../src/trunk/index.js';

const call = (id, name, args = {}) => ({ type: 'tool-call', id, name, arguments: JSON.stringify(args) });
const send = (id, ...bubbles) => call(id, 'send', { bubbles });
const text = message => message.content.map(b => b.text ?? '').join('');

async function until(check, label) {
  const deadline = Date.now() + 2500;
  while (!check()) {
    assert(Date.now() < deadline, label);
    await wait(2);
  }
}

// Exercise the actual trunk, channel, LLM adapter registration, scoped tool executor and
// on-disk history. Only the provider, QQ endpoint and device backends are local test doubles.
async function setup(t, steps, install) {
  const home = mkdtempSync(join(tmpdir(), 'dot-screen-'));
  const prev = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  const root = new Context();
  const requests = [], peer = [];
  t.after(async () => {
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
      if (!allowed()) return { interrupted: true, sent: 0 };
      peer.push({ to, value });
      return { sent: 1 };
    },
  };
  const box = { tools: () => ({ tools: [] }) };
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
    install(ctx);
    trunk = applyTrunk(ctx, { ...defaults, home, direct: true, herEffort: 'off' }, {
      logger: { info() {}, warn() {} },
      deps: { createMemory: () => box, quietMs: 1, sleep: async () => {}, audit() {} },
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
  await runtime.ready;
  return {
    runtime, requests, peer, hear, idle,
    history: () => JSON.parse(readFileSync(join(home, 'dsh-dot-direct.json'), 'utf8')),
  };
}

const article = 'https://example.invalid/article?ignored=private-field';
const app = { pkg: 'org.example.reader', name: '阅读器' };
function device(t, name, result, advance) {
  const screen = { app, size: { width: 1080, height: 1920 }, items: [{ words: '文章正文', x: 100, y: 200 }] };
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  t.after(() => release.resolve());
  const page = Object.assign(new EventEmitter(), {
    isClosed: () => false,
    url: () => article,
    title: async () => '阅读',
    mainFrame: () => page,
    ariaSnapshotJSON: async () => ['文章正文'],
    waitForLoadState: async () => {},
    async goto() {
      const response = (frame, status, from = article) => ({
        request: () => ({ isNavigationRequest: () => true, frame: () => frame,
          redirectedFrom: () => ({ url: () => from, redirectedFrom: () => null }) }),
        status: () => status, url: () => article,
      });
      this.emit('response', response({}, 503));
      this.emit('response', response(page, 404, 'https://example.invalid/other'));
      this.emit('response', response(page, 302));
      this.emit('response', response(page, 200));
      entered.resolve();
      await release.promise;
      if (result === 'failure') throw Error('navigation timeout');
    },
  });
  const browser = createCdpBrowser({
    endpoint: async () => ({ url: 'fixture' }),
    load: async () => ({ chromium: { connectOverCDP: async () => ({
      isConnected: () => true,
      contexts: () => [{ pages: () => [page], on() {} }], on() {},
      newBrowserCDPSession: async () => ({ on() {}, send: async () => {} }),
    }) } }),
  });
  browser.settle = async () => {};
  const phone = {
    apps: async () => [app],
    launch: async () => {},
    read: async () => screen,
    settle: async () => {
      entered.resolve();
      await release.promise;
      return screen;
    },
  };
  let calls = 0;
  const mobile = name.startsWith('phone_');
  const tools = mobile ? createPhoneTools({
    backend: phone,
    sleep: async () => {
      if (advance) return advance(screen);
      entered.resolve();
      await release.promise;
      screen.items = [{ words: '加载结束', x: 100, y: 200 }];
    },
  }) : createBrowserTools({ backend: browser });
  const def = (mobile ? phoneDefs() : browserDefs()).find(d => d.name === name);
  const install = ctx => {
    t.after(registerLands(name, (input, session) => tools.lands(name, input, session)));
    ctx.tools.register({
      ...def,
      output: { schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => [{ type: 'text', text: value.text }] },
      async execute(args, exec) {
        calls++;
        return tools.run(name, args, exec.agent.session, exec);
      },
    });
  };
  return { page, install, entered, release, calls: () => calls };
}

for (const name of ['browser_open', 'phone_open']) {
  const args = name === 'browser_open' ? { url: article } : { app: app.name };
  const action = call('open', name, args);
  const message = '帮我打开文章，先告诉我进展，再告诉我结果。';
  const receipt = req => req.messages.find(m => m.toolCallId === action.id);
  const first = async function* () {
    yield { type: 'block-end', index: 0, block: action };
    yield { type: 'finish', reason: { kind: 'tool-calls' } };
  };
  test(name + ' gives one genuine observation while waiting and one durable outcome', async t => {
    const d = device(t, name);
    const next = async function* (request) {
      const item = receipt(request);
      const pending = text(item).includes('"state":"pending"');
      yield { type: 'block-end', index: 0, block: pending ? send('progress', '正在查') : send('result', '已读到正文') };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
    };
    const h = await setup(t, [first, next, next, 'idle'], d.install);
    h.hear(message);
    await until(() => h.requests.length > 1 || h.runtime.snapshot().error, 'no device observation');
    const interim = h.requests[1];
    assert(interim, h.runtime.snapshot().error);
    assert(!interim.tools.some(tool => tool.name === name));
    assert(interim.tools.some(tool => tool.name === 'send'));
    const stage = JSON.parse(text(receipt(interim)));
    assert.equal(stage.state, 'pending');
    assert.deepEqual(JSON.parse(stage.partial), name === 'browser_open'
      ? { httpStatus: 200, origin: 'https://example.invalid' } : { launchReturned: app.pkg });
    assert(!JSON.stringify(interim.messages).includes('private-field'));
    await until(() => h.peer.length === 1 && h.runtime.snapshot().inFlight === 1, 'no delivery during the device call');
    assert.deepEqual(h.peer, [{ to: 'user:2', value: '正在查' }]);
    assert(!JSON.stringify(h.history()).includes(stage.partial));
    d.release.resolve();
    await h.idle(4);
    assert.match(text(receipt(h.requests[2])), /文章正文/);
    assert.deepEqual(h.peer.map(x => x.value), ['正在查', '已读到正文']);
    assert.equal(d.calls(), 1);
    assert.equal(d.page.listenerCount('response'), 0);
    assert.equal(h.runtime.snapshot().progress, 1);
    assert.equal(h.runtime.snapshot().overlap, 1);
  });

  test(name + ' folds a fast return into its normal receipt', async t => {
    const d = device(t, name);
    d.release.resolve();
    const h = await setup(t, [first, [send('result', '已读到正文')], 'idle'], d.install);
    h.hear(message);
    await h.idle(3);
    assert.match(text(receipt(h.requests[1])), /文章正文/);
    assert.equal(h.runtime.snapshot().progress, 0);
    assert.equal(h.runtime.snapshot().overlap, 0);
    assert.equal(d.calls(), 1);
    assert.equal(d.page.listenerCount('response'), 0);
  });
}

test('a real failed navigation supersedes an earlier response and never confirms the page', async t => {
  const d = device(t, 'browser_open', 'failure');
  const h = await setup(t, [
    [call('open', 'browser_open', { url: article })], [send('progress', '页面仍在加载')],
    [send('result', '打不开')], 'idle',
  ], d.install);
  h.hear('打开这一篇，先跟我说进展。');
  await until(() => h.peer.length === 1 && h.runtime.snapshot().inFlight === 1, 'no progress');
  d.release.resolve();
  await h.idle(4);
  assert.deepEqual(h.peer.map(m => m.value), ['页面仍在加载', '打不开']);
  const result = h.requests[2].messages.find(m => m.toolCallId === 'open');
  assert(result.isError);
  assert(!text(result).includes('"state":"pending"'));
  assert.equal(d.page.listenerCount('response'), 0);
  assert.equal(d.calls(), 1);
});

test('a withdrawal supersedes a pending response, without repeating the action', async t => {
  const d = device(t, 'browser_open');
  const deciding = Promise.withResolvers();
  const release = Promise.withResolvers();
  t.after(() => release.resolve());
  const h = await setup(t, [
    [call('open', 'browser_open', { url: article })],
    async function* () {
      yield { type: 'block-end', index: 0, block: send('stale', '我还在查') };
      deciding.resolve();
      await release.promise;
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
    },
    [send('cancel', '好，不查了')], 'idle',
  ], d.install);
  h.hear('帮我查这篇文章。');
  await deciding.promise;
  h.hear('不用继续了。');
  await until(() => h.peer.length === 1 && h.runtime.snapshot().inFlight === 1, 'new reply missing');
  release.resolve();
  d.release.resolve();
  await h.idle(4);
  assert.deepEqual(h.peer.map(m => m.value), ['好，不查了']);
  assert.equal(d.calls(), 1);
  assert.equal(d.page.listenerCount('response'), 0);
  assert(!JSON.stringify(h.history()).includes('stale'));
});

test('a screen actually seen during a wait is distinct from the awaited change', async t => {
  const d = device(t, 'phone_wait');
  const h = await setup(t, [
    [call('wait', 'phone_wait', { appear: '加载结束' })], [send('seen', '已经看到文章，还在等加载')],
    [send('end', '加载结束')], 'idle',
  ], d.install);
  h.hear('看一下文章加载情况。');
  await until(() => h.peer.length === 1 && h.runtime.snapshot().inFlight === 1, 'waiting screen missing');
  const pending = h.requests[1].messages.find(m => m.toolCallId === 'wait');
  assert.match(text(pending), /文章正文/);
  assert.doesNotMatch(text(pending), /加载结束/);
  d.release.resolve();
  await h.idle(4);
  const receipt = h.requests[2].messages.find(m => m.toolCallId === 'wait');
  assert.match(text(receipt), /加载结束/);
  assert.deepEqual(h.peer.map(m => m.value), ['已经看到文章，还在等加载', '加载结束']);
  assert.equal(d.calls(), 1);
});

test('a private screen invalidates an earlier phone answer before it can reach the peer', async t => {
  const hide = Promise.withResolvers(), finish = Promise.withResolvers(), release = Promise.withResolvers();
  const blocked = Promise.withResolvers(), deciding = Promise.withResolvers();
  t.after(() => { hide.resolve(); finish.resolve(); release.resolve(); });
  let reads = 0;
  const d = device(t, 'phone_wait', undefined, async screen => {
    if (++reads === 1) {
      await hide.promise;
      screen.items = [{ words: 'private-field', x: 100, y: 200, password: true }];
    } else {
      blocked.resolve();
      await finish.promise;
      screen.items = [{ words: '加载结束', x: 100, y: 200 }];
    }
  });
  const h = await setup(t, [
    [call('wait', 'phone_wait', { appear: '加载结束' })],
    async function* () {
      yield { type: 'block-end', index: 0, block: send('stale', '文章正文') };
      deciding.resolve();
      await release.promise;
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
    },
    [call('quiet', 'quiet')], [send('end', '加载结束')], 'idle',
  ], d.install);
  h.hear('看下文章，查完告诉我。');
  await deciding.promise;
  hide.resolve();
  await blocked.promise;
  release.resolve();
  await until(() => h.requests.length >= 3, 'no updated state');
  const state = JSON.parse(text(h.requests[2].messages.find(m => m.toolCallId === 'wait')));
  assert.deepEqual(JSON.parse(state.partial), { screenAvailable: false });
  assert.doesNotMatch(JSON.stringify(h.requests[2].messages), /private-field|文章正文/);
  assert.deepEqual(h.peer, []);
  finish.resolve();
  await h.idle(5);
  assert.deepEqual(h.peer.map(m => m.value), ['加载结束']);
  assert.equal(d.calls(), 1);
});

const action = call('visit', 'browser_open', { url: article });
const quiet = id => call(id, 'quiet');
const receipt = req => req.messages.find(m => m.toolCallId === 'visit');
const sample = req => JSON.parse(JSON.parse(text(receipt(req))).partial);

function fixture(t) {
  let body = '东门', reads = 0, visits = 0;
  const release = Promise.withResolvers(), gate = Promise.withResolvers();
  const page = Object.assign(new EventEmitter(), {
    isClosed: () => false, url: () => article, title: async () => '公告',
    mainFrame: () => page, ariaSnapshotJSON: async () => ['正式结果'],
    waitForLoadState: async () => {},
    locator(name) {
      assert.equal(name, 'body');
      return { async evaluate(fn) {
        reads++;
        if (reads > 1 && page.stalled) await gate.promise;
        if (reads > 1 && page.broken) throw Error('unavailable');
        const elt = { ownerDocument: { visibilityState: 'visible' },
          isConnected: true, checkVisibility: () => !page.hidden, innerText: body };
        elt.ownerDocument.body = elt;
        return fn(elt);
      } };
    },
    async goto() {
      visits++;
      const request = { isNavigationRequest: () => true, frame: () => page,
        redirectedFrom: () => null, url: () => article };
      page.emit('request', request);
      page.emit('response', { request: () => request, status: () => 200, url: () => article });
      page.emit('framenavigated', page);
      await release.promise;
    },
  });
  t.after(() => { release.resolve(); gate.resolve(); });
  const backend = createCdpBrowser({
    endpoint: async () => ({ url: 'fixture' }),
    load: async () => ({ chromium: { connectOverCDP: async () => ({
      isConnected: () => true, contexts: () => [{ pages: () => [page], on() {} }], on() {},
      newBrowserCDPSession: async () => ({ on() {}, send: async () => {} }),
    }) } }),
  });
  backend.settle = async () => {};
  const tools = createBrowserTools({ backend });
  const def = browserDefs().find(d => d.name === action.name);
  const install = ctx => {
    t.after(registerLands(action.name, (input, session) => tools.lands(action.name, input, session)));
    ctx.tools.register({
      ...def,
      output: { schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => [{ type: 'text', text: value.text }] },
      async execute(args, exec) { return tools.run(action.name, args, exec.agent.session, exec); },
    });
  };
  return { page, install, release, gate, set: value => { body = value; }, stats: () => ({ reads, visits }) };
}

function propose(fn) {
  return async function* (req) {
    const block = fn(req);
    yield { type: 'block-end', index: 0, block };
    yield { type: 'finish', reason: { kind: 'tool-calls' } };
  };
}

for (const condition of ['stable', 'changed', 'moving', 'hidden', 'broken', 'stalled', 'quiet']) {
  test('current document before admission / ' + condition, async t => {
    const d = fixture(t);
    const expected = { stable: ['东门'], changed: ['北门'] }[condition] ?? [];
    const steps = [
      [action], propose(req => {
        assert.equal(sample(req).text, '东门');
        if (['changed', 'moving'].includes(condition)) d.set('北门');
        if (['hidden', 'broken', 'stalled'].includes(condition)) d.page[condition] = true;
        return condition === 'quiet' ? quiet('silent') : send('old', '东门');
      }),
      ...(['changed', 'moving'].includes(condition) ? [propose(req => {
        assert.equal(sample(req).text, '北门');
        if (condition === 'moving') d.set('南门');
        return send('new', '北门');
      })] : []),
      ...(expected.length || condition === 'quiet' ? [] : [propose(req => {
        assert.equal(sample(req).invalidated, true);
        return quiet('retired');
      })]),
      [quiet('done')],
    ];
    const h = await setup(t, steps, d.install);
    h.hear('帮我查公告，先告诉我入口。');
    await until(() => h.requests.length === steps.length - 1 && !h.runtime.snapshot().thinking &&
      h.runtime.snapshot().inFlight === 1, 'preview not settled');
    assert.deepEqual(h.peer.map(m => m.value), expected);
    assert.deepEqual(d.stats(), { visits: 1, reads: condition === 'quiet' ? 1 :
      ['changed','moving'].includes(condition) ? 3 : 2 });
    const history = h.history();
    const rows = history.accounts[history.active];
    if (condition !== 'stable') assert(!rows.some(r => r.actions?.some(c => c.id === 'old')));
    if (condition === 'moving') assert(!rows.some(r => r.actions?.some(c => c.id === 'new')));
    d.release.resolve();
    await h.idle(steps.length);
    assert.match(text(receipt(h.requests.at(-1))), /正式结果/);
    assert.deepEqual(h.peer.map(m => m.value), expected);
  });
}

for (const mode of ['withdraw', 'return']) {
  test('in-flight verification cannot delay a ' + mode, async t => {
    const d = fixture(t);
    const h = await setup(t, [[action], propose(req => {
      assert.equal(sample(req).text, '东门');
      d.page.stalled = true;
      return send('old', '东门');
    }), [quiet('done')], [quiet('again')]], d.install);
    h.hear('查一下公告，先告诉我入口。');
    await until(() => d.stats().reads === 2, 'verification not started');
    if (mode === 'withdraw') {
      h.hear('不用了，也不用说。');
      await until(() => h.requests.length >= 3, 'withdrawal not admitted');
    }
    d.release.resolve();
    await until(() => {
      const state = h.history();
      return state.accounts[state.active].some(r => r.returns?.some(m => m.toolCallId === 'visit'));
    }, 'navigation delayed by verification');
    d.set('北门');
    d.gate.resolve();
    await h.idle(mode === 'withdraw' ? 4 : 3);
    assert.deepEqual(h.peer, []);
    assert.doesNotMatch(JSON.stringify(h.history()), /东门|北门/);
    assert.equal(d.stats().visits, 1);
  });
}
