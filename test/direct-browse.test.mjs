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
  assert.deepEqual(second.messages.filter(m => m.role === 'user').map(m => m.content[0].text.split('：').at(-1)),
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
