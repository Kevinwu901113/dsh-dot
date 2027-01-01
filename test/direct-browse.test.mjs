import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { Context } from '@deepseek-ai/cordis';
import { createToolResultMessage, createUserMessage, LlmAdapter, LlmRuntime } from '@deepseek-ai/dsh-llm';
import { ToolsService } from '@deepseek-ai/dsh-tools';
import { applyTrunk, defaults } from '../src/trunk/index.js';
import { createDirectTools, historyTool } from '../src/trunk/direct-tools.js';
import { createDirectHistory, projectHistory } from '../src/trunk/direct-history.js';
import { MESSAGE_SOURCE, messageText, sentText } from '../src/trunk/text.js';

const place = 'user:2', self = '1';
const text = text => ({ type: 'text', text });
const call = (id, name, args) => ({ type: 'tool-call', id, name, arguments: JSON.stringify(args) });
const result = (id, body, units = []) => ({
  returns: [createToolResultMessage({ callId: id, content: [text(body)], isError: false })], units,
});
const user = words => ({ arrival: createUserMessage({
  source: { ...MESSAGE_SOURCE, self, place, replyTo: place },
  content: [text(messageText([{ kind: 'private', at: '2026-12-29T07:11:00Z', userId: '2', owner: true, text: words }]))],
}) });
const send = (id, ...said) => [
  { actions: [call(id, 'send', { bubbles: said })] },
  ...said.map((body, i) => ({ arrival: {
    id: id + '-' + i, role: 'assistant', content: [text(body)],
    source: { kind: 'dsh-dot', form: 'sent', self, place, to: place, callId: id },
  } })),
  result(id, sentText({ status: 'sent', to: place, said, sent: said.length }), [id]),
];
const lookup = request => request.tools.find(t => t.name === 'history');
const hidden = '完整答案的第二句';
const contains = (request, phrase) => JSON.stringify(request.messages).includes(phrase);

async function until(check) {
  const deadline = Date.now() + 2500;
  while (!check()) {
    assert(Date.now() < deadline, 'isolated trunk did not settle');
    await wait(2);
  }
}

async function setup(t, args = {}, nextCall, firstCalls = [call('open', 'history', args)]) {
  const home = mkdtempSync(join(tmpdir(), 'dot-open-'));
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  const root = new Context();
  const requests = [];
  const file = join(home, 'dsh-dot-direct.json');
  const gate = Promise.withResolvers();
  t.after(async () => {
    gate.resolve();
    await root.fiber.dispose();
    if (previous === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  });
  const history = createDirectHistory(file);
  history.isolate(self, place);
  const rows = [
    user('旧委托'), ...send('a', '收到', hidden),
    user('我自己来'), ...send('b', '好'),
    user('看看通知'), { actions: [call('r', 'bash', { command: 'cat notice' })] },
    result('r', '甲'.repeat(44000)), ...send('c', '东门'),
  ];
  rows.forEach(row => history.append(row));

  let receive, early, trunk;
  const sent = [];
  const qq = {
    owner: '2', selfId: self, connected: true,
    onMessage(fn, arriving) { receive = fn; early = arriving; return () => {}; },
    async send(to, value) {
      assert.equal(to, place);
      assert.equal(value, '我记下了');
      sent.push(value);
      return { sent: 1 };
    },
  };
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
      if (requests.push(request) === 1) {
        for (const [index, block] of firstCalls.entries()) yield { type: 'block-end', index, block };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
      } else if (requests.length === 2 && nextCall) {
        yield { type: 'block-end', index: 0, block: nextCall };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
      } else yield { type: 'finish', reason: { kind: 'stop' } };
    }
  }
  root.llm.registerAdapter(['local'], new Adapter());
  await root.inject(['tools', 'llm', 'agentDefaultModel'], ctx => {
    ctx.tools.setRoot({ include: () => () => {}, getAll: () => [], get: () => undefined });
    trunk = applyTrunk(ctx, { ...defaults, home, direct: true, herEffort: 'off' }, {
      logger: { info() {}, warn() {} },
      deps: { createMemory: () => ({ observe() {}, tools: () => ({ tools: [] }) }), quietMs: 1 },
    });
  });
  await trunk.direct.ready;
  const hear = (words, extra = {}) => {
    const message = { kind: 'private', userId: '2', owner: true, text: words, ...extra };
    early(message);
    receive(message);
  };
  const idle = count => until(() => requests.length >= count && !trunk.direct.busy);
  return { root, requests, file, gate, hear, idle, sent };
}

test('only a private cut offers a static history tool and the reply follows the original call', async t => {
  const h = await setup(t);
  h.hear('改到明天');
  await h.idle(2);
  const [first, second] = h.requests;
  assert(lookup(first));
  assert.deepEqual(lookup(first).parameters, { type: 'object', properties: {}, additionalProperties: false });
  assert(!JSON.stringify(lookup(first)).includes('收到'));
  assert(!contains(first, hidden));
  assert(!contains(first, '旧委托'));
  assert(contains(first, '改到明天'));
  assert(!first.messages.some(m => m.source?.model === 'direct-history'));
  assert.equal(second.messages.at(-1).toolCallId, 'open');
  assert.deepEqual(JSON.parse(second.messages.at(-1).content[0].text), { count: 3 });
  assert.deepEqual(second.messages.filter(m => m.role === 'tool').map(m => m.toolCallId), ['a', 'b', 'c', 'open']);
  assert.deepEqual(second.messages.filter(m => m.role === 'user' && m.source.form === 'trunk-message').map(m => m.content[0].text.split('：').at(-1)),
    ['旧委托', '我自己来', '看看通知', '改到明天']);
  assert.equal(second.messages.at(-3).role, 'user');
  assert.match(second.messages.at(-3).content[0].text, /改到明天/);
  assert.equal(second.messages.at(-2).content[0].name, 'history');
  assert.equal(second.messages.at(-2).content[0].arguments, '{}');
  const state = JSON.parse(readFileSync(h.file, 'utf8'));
  const replies = state.accounts[state.active].flatMap(r => r.returns ?? []).filter(r => r.toolCallId === 'open');
  assert.equal(replies.length, 1);
  assert.deepEqual(JSON.parse(replies[0].content[0].text), { count: 3 });
  assert(!JSON.stringify(replies).includes(hidden));
  assert(!JSON.stringify(replies).includes('旧委托'));
  h.hear('我自己来');
  await h.idle(3);
  assert(!contains(h.requests[2], '旧委托'));
  h.hear('群里的新消息', { kind: 'group', groupId: '7' });
  await h.idle(4);
  assert(!lookup(h.requests[3]));
  assert(!contains(h.requests[3], hidden));
  assert(!contains(h.requests[3], '旧委托'));
});

test('a delayed history call loses access after a newer user message', async t => {
  const h = await setup(t);
  let pending = false;
  t.after(h.root.on('tools/execute', async (exec, next) => {
    if (exec.callId === 'open') {
      pending = true;
      await h.gate.promise;
    }
    return next();
  }));
  h.hear('改到明天');
  await until(() => pending);
  h.hear('我自己查，先别动');
  await until(() => h.requests.length > 1);
  h.gate.resolve();
  await h.idle(2);
  assert(contains(h.requests[1], '我自己查，先别动'));
  assert(h.requests.slice(1).every(request => !contains(request, hidden)));
  const state = JSON.parse(readFileSync(h.file, 'utf8'));
  const results = state.accounts[state.active].flatMap(r => r.returns ?? []).filter(r => r.toolCallId === 'open');
  assert.equal(results.length, 1);
  assert(!JSON.stringify(results).includes(hidden));
});

test('a new group message revokes the tool and a pending call cannot return private text', async t => {
  const h = await setup(t);
  let pending = false;
  t.after(h.root.on('tools/execute', async (exec, next) => {
    if (exec.callId === 'open') {
      pending = true;
      await h.gate.promise;
    }
    return next();
  }));
  h.hear('改到明天');
  await until(() => pending);
  h.hear('公共消息', { kind: 'group', groupId: '7' });
  await until(() => h.requests.length > 1);
  h.gate.resolve();
  await h.idle(2);
  assert(h.requests.slice(1).every(request => !lookup(request)));
  assert(h.requests.slice(1).every(request => !contains(request, hidden)));
  const state = JSON.parse(readFileSync(h.file, 'utf8'));
  const replies = state.accounts[state.active].flatMap(r => r.returns ?? []).filter(r => r.toolCallId === 'open');
  assert.equal(replies.length, 1);
  assert(!JSON.stringify(replies).includes(hidden));
  assert(!JSON.stringify(replies).includes('旧委托'));
});

test('invalid parameters do not allow lookup or inject a different record into the transcript', async t => {
  const h = await setup(t, { index: 1 });
  h.hear('改到明天');
  await h.idle(2);
  assert(!contains(h.requests[1], hidden));
  assert(h.requests[1].messages.at(-1).isError);
});

test('a receipt cannot authorize a historical view after moving to a different account', async t => {
  const h = await setup(t);
  h.hear('改到明天');
  await h.idle(2);
  h.root.get('dshQq').selfId = '9';
  h.hear('另一个账号');
  await h.idle(3);
  const current = h.requests[2];
  assert(!lookup(current));
  assert(!contains(current, '旧委托'));
  assert(!contains(current, hidden));
});

test('the current tool result must match its actual invocation and input', t => {
  const { h, file } = (() => {
    const dir = mkdtempSync(join(tmpdir(), 'dot-open-snapshot-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const file = join(dir, 'history.json');
    const h = createDirectHistory(file, { maxBytes: 8192 });
    h.isolate(self, place);
    return { h, file };
  })();
  const rows = [user('被裁掉的话'), ...send('a', '我来'), user('看看通知'),
    { actions: [call('r', 'bash', { command: 'cat note' })] },
    result('r', '旧资料'.repeat(5000)), ...send('c', '知道了'), user('新的要求')];
  rows.forEach(row => h.append(row));
  const snapshot = h.exchanges(h.read());
  assert(snapshot);
  const receipt = result('open', JSON.stringify({ count: snapshot.count }));
  h.append({ actions: [call('open', 'history', {})] });
  h.append(receipt);
  const current = h.read();
  const peer = { self, owner: place, opened: new Map([['open', snapshot]]) };
  const view = peer => projectHistory(current, undefined, undefined, undefined, peer);
  assert(JSON.stringify(view(peer)).includes('被裁掉的话'));
  for (const altered of [{ ...peer, self: '9' }, { ...peer, owner: 'user:9' },
    { ...peer, opened: new Map([['unrelated', snapshot]]) }, { ...peer, opened: new Map() }]) {
    assert(!JSON.stringify(view(altered)).includes('被裁掉的话'));
  }
  assert(!JSON.stringify(projectHistory(createDirectHistory(file).read(8192))).includes('被裁掉的话'));
});

test('the same input keeps the opened answer after a subsequent confirmed reply', async t => {
  const h = await setup(t, {}, call('sent', 'send', { bubbles: ['我记下了'] }));
  h.hear('改到明天');
  await h.idle(3);
  const [, expanded, continued] = h.requests;
  assert(contains(expanded, hidden));
  assert(contains(continued, hidden));
  assert(!lookup(continued));
  assert.deepEqual(continued.messages.filter(m => m.role === 'tool').map(m => m.toolCallId), ['a', 'b', 'c', 'open', 'sent']);
  h.hear('结束');
  await h.idle(4);
  assert(!contains(h.requests[3], hidden));
  assert(!contains(h.requests[3], '旧委托'));
});

test('malformed text in an old input, sent bubble or receipt cannot authorize recovery', t => {
  for (const field of ['user', 'bubble', 'receipt']) {
    const dir = mkdtempSync(join(tmpdir(), 'dot-roots-invalid-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const history = createDirectHistory(join(dir, 'history.json'), { maxBytes: 8192 });
    history.isolate(self, place);
    const [old, action, bubble, receipt] = structuredClone([user('旧请求'), ...send('a', '我来')]);
    const item = { user: old.arrival, bubble: bubble.arrival, receipt: receipt.returns[0] }[field];
    item.content[0].text = { unexpected: '非文本' };
    const rows = [old, action, bubble, receipt, user('查看通知'),
      { actions: [call('r', 'bash', { command: 'cat notice' })] },
      result('r', '旧资料'.repeat(5000)), ...send('c', '已读'), user('有变化')];
    rows.forEach(row => history.append(row));
    assert.equal(history.exchanges(history.read()), undefined, field);
  }
});

test('a history read separates earlier actions from those that require its result', async t => {
  const open = call('open', 'history', {});
  const reply = call('reply', 'send', { bubbles: ['我记下了'] });
  const read = call('read', 'bash', { command: 'cat notice' });
  for (const [batch, expected, sent] of [
    [[open, reply, read], 'open', []],
    [[reply, open, read], 'reply', ['我记下了']],
  ]) {
    const h = await setup(t, {}, undefined, batch);
    h.hear('先确认上一条。');
    await h.idle(2);
    assert(lookup(h.requests[0]));
    assert.deepEqual(h.sent, sent);
    assert.equal(contains(h.requests[1], hidden), expected === 'open');
    const state = JSON.parse(readFileSync(h.file, 'utf8'));
    const rows = state.accounts[state.active];
    const input = h.requests[0].messages.at(-1);
    const start = rows.findIndex(r => r.arrival?.id === input.id);
    assert(start >= 0);
    const admitted = rows.slice(start).flatMap(r => r.actions ?? []);
    assert.deepEqual(admitted, [batch[0]]);
    assert.equal(rows.at(-1).returns[0].toolCallId, expected);
    assert.equal(rows.at(-1).returns[0].isError, false);
  }
});

test('a large later observation must not restore an old question without the intervening delivery', t => {
  const dir = mkdtempSync(join(tmpdir(), 'dot-history-cut-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const history = createDirectHistory(join(dir, 'history.json'));
  history.isolate(self, place);
  const current = user('后来怎么说的？');
  const rows = [user('旧委托'), ...send('a', '收到'), user('看看通知'),
    { actions: [call('r', 'bash', { command: 'cat notice' })] },
    result('r', '甲乙'.repeat(23000)), ...send('c', '通知已读'), current];
  rows.forEach(row => history.append(row));
  const snapshot = history.exchanges(history.read());
  assert(snapshot);
  history.append({ actions: [call('open', 'history', {})] });
  history.append(result('open', JSON.stringify({ count: snapshot.count })));
  const peer = { self, owner: place, opened: new Map([['open', snapshot]]) };
  const view = () => projectHistory(history.read(), undefined, undefined, undefined, peer);
  assert.deepEqual(view().filter(m => m.role === 'tool').map(m => m.toolCallId), ['a', 'c', 'open']);
  history.append({ actions: [call('new', 'bash', { command: 'cat update' })] });
  history.append(result('new', '乙'.repeat(46000)));
  const after = view();
  assert.deepEqual(after.filter(m => m.role === 'user'), [current.arrival]);
  assert.deepEqual(after.filter(m => m.role === 'tool').map(m => m.toolCallId), ['open', 'new']);
  assert.deepEqual(after.at(-1), projectHistory(history.read()).at(-1));
});

test('an existing tool in the direct scope cannot be silently replaced by a private lookup', async t => {
  const root = new Context();
  root.provide('systemPrompt', { tools() {} });
  await root.plugin(ToolsService);
  t.after(() => root.fiber.dispose());
  await root.inject(['tools'], ctx => {
    ctx.tools.setRoot({ include: () => () => {}, getAll: () => [], get: () => undefined });
    const original = historyTool(() => ({ count: 1 }));
    const direct = createDirectTools(ctx, { herDir: tmpdir(), tools: [original] });
    t.after(() => direct.dispose());
    assert.throws(() => direct.register(historyTool(() => ({ count: 2 }))), /registered|duplicate|history/i);
    assert.deepEqual(direct.startupNames(), ['history']);
  });
});

function interruptedChat(t, first, second, { failed = false, silent = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dot-interrupted-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const history = createDirectHistory(join(dir, 'history.json'), { maxBytes: 8192 });
  history.isolate(self, place);
  const initial = user('最初的请求');
  const notice = user('看看通知');
  const input = user('有变化了');
  const read = structuredClone(result('read', '旧资料'.repeat(5000)));
  read.returns[0].isError = failed;
  const followup = silent ? [{ actions: [call('b', 'quiet', {})] }, result('b', 'quiet')] : send('b', '好');
  const rows = [initial, ...send('a', '收到', hidden), first, ...followup, second, ...send('c', '知道了', '第二句\n再一行'),
    notice, { actions: [call('read', 'bash', { command: 'cat note' })] }, read, ...send('d', '已读'), input];
  rows.forEach(row => history.append(row));
  const inputs = new Set([initial, first, second, notice].map(row => row.arrival.id));
  const observed = { inputs, call: 'read' };
  const snapshot = history.exchanges(history.read(), observed);
  const peer = { self, owner: place, interrupted: snapshot?.interrupted, opened: new Map() };
  const view = () => projectHistory(history.read(undefined, peer.interrupted), undefined, undefined, undefined, peer);
  return { history, observed, snapshot, peer, view, initial, notice, input };
}

const previews = messages => messages
  .filter(m => m.source?.model === 'direct-history' && m.role === 'assistant' && m.content[0]?.text?.startsWith('[['))
  .map(m => JSON.parse(m.content[0].text));

test('only the observed conversation before the actual cut is visible, in the order received', t => {
  const taken = user('我自己来');
  const resumed = user('还是你来帮忙');
  for (const [first, second] of [[taken, resumed], [resumed, taken]]) {
    const { history, observed, view, initial, notice, input } = interruptedChat(t, first, second);
    const messages = view();
    const line = (row, reply) => [...row.arrival.content[0].text.split('\n'), ...(reply ? [reply] : [])];
    const receipt = { from: 'user:1', to: place, count: 1 };
    assert.deepEqual(previews(messages), [[
      line(first, receipt),
      line(second, { from: 'user:1', to: place, sent: ['知道了', '第二句\n再一行'] }),
      line(notice),
    ]]);
    assert.deepEqual(messages.filter(m => m.role === 'user'), [input.arrival]);
    assert.deepEqual(messages.flatMap(m => m.content.filter(b => b.type === 'tool-call').map(b => b.id)), ['d']);
    assert(!JSON.stringify(messages).includes('旧资料'));
    assert(!JSON.stringify(messages).includes(hidden));
    assert(!JSON.stringify(messages).includes(initial.arrival.content[0].text));
    for (const seen of [undefined, { ...observed, call: 'd' }, { ...observed, call: 'other' },
      { ...observed, inputs: new Set([first.arrival.id, notice.arrival.id]) },
      { ...observed, inputs: new Set([second.arrival.id, notice.arrival.id]) }]) {
      const snapshot = history.exchanges(history.read(), seen);
      assert.equal(snapshot.interrupted, undefined);
      assert.equal(snapshot.count, 4);
    }
  }
  const { view } = interruptedChat(t, taken, resumed, { silent: true });
  assert.deepEqual(previews(view())[0][0], taken.arrival.content[0].text.split('\n'));
  const failed = interruptedChat(t, taken, resumed, { failed: true });
  assert.deepEqual(previews(failed.view()), []);
});

test('a later read keeps the visible exchange until a matching history receipt replaces it', t => {
  const { history, snapshot, peer, view, initial } = interruptedChat(t, user('我来'), user('再交给你'));
  const preview = previews(view());
  assert.equal(preview.length, 1);
  history.append({ actions: [call('next', 'bash', { command: 'cat update' })] });
  history.append(result('next', '新资料'));
  assert.deepEqual(previews(view()), preview);
  history.append({ actions: [call('open', 'history', {})] });
  history.append(result('open', JSON.stringify({ count: snapshot.count })));
  peer.opened.set('open', snapshot);
  assert.deepEqual(previews(view()), []);
  assert.deepEqual(view().filter(m => m.role === 'tool').map(m => m.toolCallId), ['a', 'b', 'c', 'd', 'next', 'open']);
  assert(JSON.stringify(view()).includes(hidden));
  assert.deepEqual(view().find(m => m.role === 'user'), initial.arrival);
  history.append(user('有变化了'));
  assert(!JSON.stringify(view()).includes('最初的请求'));
});

test('a different recipient or an incomplete history receipt cannot retain the private exchange', t => {
  const { history, snapshot, peer, view } = interruptedChat(t, user('我来'), user('再交给你'));
  assert.equal(previews(view()).length, 1);
  const check = rows => {
    const messages = projectHistory(rows, undefined, undefined, undefined, peer);
    assert.deepEqual(previews(messages), []);
    assert(!JSON.stringify(messages).includes('最初的请求'));
  };
  const group = { actions: [call('group', 'send', { to: 'group:7', bubbles: ['通知'] })] };
  check([...history.read(), group]);
  history.append({ actions: [call('open', 'history', {})] });
  history.append(result('open', JSON.stringify({ count: snapshot.count })));
  peer.opened.set('open', snapshot);
  assert(JSON.stringify(view()).includes(hidden));
  check([...history.read(), group]);
  const incomplete = structuredClone(history.read());
  incomplete.at(-1).returns[0].content[0].text = JSON.stringify({ count: snapshot.count - 1 });
  check(incomplete);
});

test('the live host keeps the actual last confirmed bubbles across a large read and delivers once', async t => {
  const { PassThrough } = await import('node:stream');
  const home = mkdtempSync(join(tmpdir(), 'dot-issued-'));
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  const root = new Context();
  t.after(async () => {
    await root.fiber.dispose();
    if (previous === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  });
  const sent = [], requests = [];
  let receive, early, runtime;
  const qq = {
    owner: '2', selfId: self, connected: true,
    onMessage(fn, arriving) { receive = fn; early = arriving; return () => {}; },
    async send(to, value) {
      assert.equal(to, place);
      sent.push(value);
      return { sent: 1 };
    },
  };
  const vm = {};
  let reads = 0;
  root.provide('systemPrompt', { tools() {} });
  root.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'local', model: 'fake' }) });
  root.provide('dshQq', qq);
  root.provide('dshComputer', vm);
  root.provide('subprocess', {
    vm,
    spawnInVm() {
      const stdout = new PassThrough(), stderr = new PassThrough();
      const done = Promise.withResolvers();
      queueMicrotask(() => {
        stdout.end((reads++ ? '乙' : '甲').repeat(44000));
        stderr.end();
        done.resolve({ exitCode: 0 });
      });
      return { stdout, stderr, done: done.promise, terminate: () => done.resolve({ exitCode: 1 }) };
    },
  });
  await root.plugin(ToolsService);
  await root.plugin(LlmRuntime);
  const card = ['周六见', '祝你天天开心'];
  const steps = [
    call('original', 'send', { bubbles: ['先看看'] }), null,
    call('card', 'send', { bubbles: card }), null,
    call('read', 'bash', { command: 'cat notice' }),
    call('answer', 'send', { bubbles: ['东门'] }), null,
    call('again', 'bash', { command: 'cat update' }),
    // The test provider must recover the text from its actual input.
    request => {
      const original = previews(request.messages)[0]?.at(-2)?.at(-1)?.sent;
      if (!original) return;
      const revision = request.messages.findLast(m => m.role === 'user').content[0].text.split('：').at(-1);
      return call('update', 'send', { bubbles: [revision.slice(-2) + original.join('，').slice(2)] });
    }, null,
  ];
  class Adapter extends LlmAdapter {
    async resolveModel(provider, id) {
      return { provider, id, name: id, defaultMaxTokens: 512, inputModalities: ['text'] };
    }
    async *stream(request) {
      const step = steps[requests.push(request) - 1];
      const block = typeof step === 'function' ? step(request) : step;
      if (block) yield { type: 'block-end', index: 0, block };
      yield { type: 'finish', reason: { kind: block ? 'tool-calls' : 'stop' } };
    }
  }
  root.llm.registerAdapter(['local'], new Adapter());
  await root.inject(['tools', 'llm', 'agentDefaultModel'], ctx => {
    ctx.tools.setRoot({ include: () => () => {}, getAll: () => [], get: () => undefined });
    runtime = applyTrunk(ctx, { ...defaults, home, direct: true, herEffort: 'off' }, {
      logger: { info() {}, warn() {} },
      deps: { createMemory: () => ({ observe() {}, tools: () => ({ tools: [] }) }), quietMs: 1 },
    }).direct;
  });
  await runtime.ready;
  for (const [words, count] of [['写张卡片', 2], ['就用这版', 4], ['看看通知', 7], ['改到周日', 10]]) {
    const message = { kind: 'private', userId: '2', owner: true, text: words };
    early(message);
    receive(message);
    await until(() => requests.length >= count && !runtime.busy);
    assert.equal(requests.length, count);
  }
  const [before, reread, after] = requests.slice(-3);
  const [visible] = previews(before.messages);
  assert.deepEqual(visible.map(([, ...rest]) => rest), [
    ['[他]：就用这版', { from: 'user:1', to: place, sent: card }],
    ['[他]：看看通知'],
  ]);
  assert(lookup(before));
  assert(!contains(before, '先看看'));
  assert(!contains(before, '写张卡片'));
  assert.deepEqual(before.messages.filter(m => m.role === 'user' && m.source.form === 'trunk-message').map(m => m.content[0].text.split('：').at(-1)),
    ['改到周日']);
  assert(!contains(before, '甲甲甲'));
  assert.deepEqual(previews(reread.messages), previews(before.messages));
  assert.deepEqual(previews(after.messages), previews(before.messages));
  assert.deepEqual(reread.messages.filter(m => m.role === 'tool').map(m => m.toolCallId), ['answer', 'again']);
  assert(!contains(reread, '甲甲甲'));
  assert(contains(reread, 'run-length'));
  assert.equal(reads, 2);
  assert.deepEqual(after.messages.filter(m => m.role === 'tool').map(m => m.toolCallId), ['answer', 'again', 'update']);
  assert.deepEqual(sent, ['先看看', ...card, '东门', '周日见，祝你天天开心']);
});

test('a lossless reread retains only the exact original delivery boundary, including after an explicit history lookup', t => {
  for (const opened of [false, true]) {
    const { history, snapshot, peer, view, input } = interruptedChat(t, user('我来'), user('再交给你'));
    const edge = history.read();
    const preview = previews(view());
    if (opened) {
      history.append({ actions: [call('open', 'history', {})] });
      history.append(result('open', JSON.stringify({ count: snapshot.count })));
      peer.opened.set('open', snapshot);
    }
    const original = '乙'.repeat(5000);
    history.append({ actions: [call('again', 'bash', { command: 'cat update' })] });
    history.append(result('again', original));
    const records = history.read(undefined, peer.interrupted);
    assert.deepEqual(records.slice(0, edge.length), edge);
    assert(Buffer.byteLength(JSON.stringify(records)) <= snapshot.limit);
    const encoded = JSON.parse(records.at(-1).returns[0].content[0].text);
    assert.equal(encoded.encoding, 'run-length');
    assert.equal(encoded.parts.map(part => typeof part === 'string' ? part : part.text.repeat(part.repeat)).join(''), original);
    const messages = view();
    assert.deepEqual(previews(messages), opened ? [] : preview);
    assert.equal(JSON.stringify(messages).includes(hidden), opened);
    assert(!JSON.stringify(messages).includes('旧资料'));
    assert.deepEqual(messages.filter(m => m.role === 'tool').map(m => m.toolCallId),
      opened ? ['a', 'b', 'c', 'd', 'open', 'again'] : ['d', 'again']);
    const changed = structuredClone(edge);
    changed[1].arrival.content[0].text = '另一条消息';
    for (const [reason, invalid] of [
      ['different delivered text', { ...peer.interrupted, edge: changed }],
      ['partial group', { ...peer.interrupted, edge: edge.slice(1) }],
      ['switched account', { ...peer.interrupted, self: '9' }],
      ['switched recipient', { ...peer.interrupted, place: 'user:9' }],
      ['different input', { ...peer.interrupted, input: 'another' }],
    ]) {
      const rows = history.read(undefined, invalid);
      assert.deepEqual(rows.filter(row => row.arrival), [input], reason);
      assert(!JSON.stringify(rows).includes('已读'));
    }
    const limited = history.read(Buffer.byteLength(JSON.stringify(records)) - 1, peer.interrupted);
    assert.deepEqual(limited.filter(row => row.arrival), [input]);
    history.append(user('有变化了'));
    assert.deepEqual(previews(view()), []);
    assert(!JSON.stringify(view()).includes(hidden));
  }
});

test('an active read shows only the real returned sibling and the speaker’s verified original words', () => {
  const first = call('a', 'read', { file_path: 'first.txt' });
  const next = call('b', 'read', { file_path: 'private-path.txt' });
  const rows = [user('看两份材料'), { actions: [first, next] },
    ...send('s', '收到', '原文\n下一行'), ...send('t', '收到')];
  const original = structuredClone(rows);
  const peer = { self, owner: place };
  const stages = new Map([
    ['a', { phase: 'settled', result: result('a', '真实内容').returns[0] }],
    ['b', { phase: 'executing', reading: true }],
  ]);
  const project = (entries = rows, scope = peer) => projectHistory(entries, undefined, undefined, stages, scope);
  const messages = project();
  assert.deepEqual(messages.filter(m => m.role === 'tool').map(m => m.toolCallId), ['a']);
  assert.deepEqual(messages.flatMap(m => m.content.filter(b => b.type === 'tool-call')), [first]);
  assert.deepEqual(JSON.parse(messages[2].content[0].text), { state: 'returned', text: '真实内容' });
  assert.deepEqual(JSON.parse(messages[3].content[0].text), { start: 2, pending: [['b', 'read', 'executing']] });
  assert.deepEqual(messages.slice(4).map(m => [m.role, m.content[0].text]),
    [['assistant', '收到'], ['assistant', '原文\n下一行'], ['assistant', '收到']]);
  assert(!JSON.stringify(messages).includes('private-path.txt'));
  assert.deepEqual(rows, original);
  stages.set('b', { phase: 'admitted' });
  assert(!JSON.stringify(project()).includes('private-path.txt'));
  assert.deepEqual(project().filter(m => m.role === 'tool').map(m => m.toolCallId), ['a', 's', 't']);
  stages.set('b', { phase: 'executing', reading: true });
  const other = structuredClone(rows);
  other[3].arrival.source.to = 'user:9';
  const missed = structuredClone(rows);
  missed.at(-1).units = [];
  const media = structuredClone(rows);
  media.at(-2).arrival.source.picture = true;
  for (const [entries, scope, id] of [[other, peer, 's'], [missed, peer, 't'], [media, peer, 't'],
    [rows, { ...peer, owner: 'user:9' }, 's'], [rows, { ...peer, self: '9' }, 't']]) {
    assert(project(entries, scope).some(m => m.toolCallId === id));
  }
  const after = project([...rows, {
    returns: [result('a', '真实内容').returns[0], result('b', '第二份').returns[0]], units: [],
  }]);
  assert.deepEqual(after.filter(m => m.role === 'tool').map(m => m.toolCallId), ['a', 'b']);
  assert.deepEqual(after.flatMap(m => m.content.filter(b => b.type === 'text' && b.text === '收到')).length, 2);
  assert.equal(after.filter(m => m.role === 'assistant' && m.content[0]?.text === '原文\n下一行').length, 1);
  assert.deepEqual(project([...rows, user('新的要求')]).filter(m => m.role === 'tool').map(m => m.toolCallId),
    ['a', 's', 't']);
});
