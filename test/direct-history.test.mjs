import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createAssistantMessage, createToolResultMessage, createUserMessage } from '@deepseek-ai/dsh-llm';
import { createDirectHistory, legacyBinding, projectHistory, readLegacy } from '../src/trunk/direct-history.js';

const source = { provider: 'local', model: 'test' };
const text = value => ({ type: 'text', text: value });
const user = (value, blocks = []) => ({ arrival: createUserMessage({
  source: { kind: 'dsh-dot', form: 'trunk-message', place: 'user:2', replyTo: 'user:2' },
  content: [text(value), ...blocks],
}) });
const call = (id, name, args) => ({ type: 'tool-call', id, name, arguments: JSON.stringify(args) });
const result = (id, content, isError = false) => createToolResultMessage({ callId: id, content, isError });
const bubble = (callId, value) => ({ arrival: {
  id: 'sent-' + callId + value, role: 'assistant', source: { kind: 'dsh-dot', form: 'sent', callId },
  content: [text(value)],
} });
const fixture = t => {
  const dir = mkdtempSync(join(tmpdir(), 'dot-history-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, 'history.json');
};

test('the first import uses only the named current surface, preserving original messages and tool results', async t => {
  const file = fixture(t);
  const prompt = user('请看图片', [{ type: 'image', attachment: { id: 'i1', bytes: 123 } }]).arrival;
  const action = call('old-1', 'send', { bubbles: ['收到'] });
  const message = createAssistantMessage({ source, content: [text('我来看看'), action] });
  const returned = result(action.id, [text('发送结果未知')]);
  const query = { async readSurface(id) {
    assert.equal(id, 's1');
    return { session: { id }, events: [
      { type: 'system/message', data: { message: { role: 'system' } } },
      { type: 'user/message', data: prompt },
      { type: 'assistant/message', data: { message } },
      { type: 'tool/result', data: { message: returned } },
    ] };
  } };
  const legacy = await readLegacy({ get: name => name === 'sessionQuery' ? query : undefined }, 's1');
  const history = createDirectHistory(file, { legacy: { ...legacy, self: '10001', owner: 'user:2' } });
  assert.deepEqual(projectHistory(history.read()), [prompt, message, returned]);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const newInput = user('接着说');
  const version = history.append(newInput);
  const opened = createDirectHistory(file, { legacy: { id: 's2', messages: [user('别的会话').arrival] } });
  assert.equal(opened.version, version);
  assert.deepEqual(projectHistory(opened.read()), [prompt, message, returned, newInput.arrival]);
  assert.equal(await readLegacy({}, ''), undefined);
  const missing = { sessionQuery: { readSurface() { throw Object.assign(new Error(), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' }); } } };
  assert.equal(await readLegacy(missing, 's1'), undefined);
  await assert.rejects(readLegacy({}, 's1'), /sessionQuery/);
});

test('only a verified owner suffix is imported. A delayed receipt stays with its original account', t => {
  const file = fixture(t);
  const dir = join(file, '..');
  const memory = { name: 'memory', dir };
  const legacy = { id: 'old', messages: [user('旧账号').arrival, user('当前账号').arrival] };
  const transcript = join(dir, 'transcript.jsonl');
  const lines = legacy.messages.map((m, i) => ({
    who: 'owner', chat: { id: m.id, place: 'user:2', self: String(10001 + i) },
  }));
  const write = entries => writeFileSync(transcript, entries.map(row => JSON.stringify(row)).join('\n'));
  write([...lines, { who: 'owner' }]);
  assert.equal(legacyBinding(memory, legacy), undefined);
  write(lines);
  const known = legacyBinding(memory, legacy);
  assert.deepEqual(known, { self: '10002', owner: 'user:2', from: 1 });
  const history = createDirectHistory(file, { legacy: { ...legacy, ...known } });
  assert.equal(history.isolate(10002, 2), false);
  assert.deepEqual(projectHistory(history.read()), [legacy.messages[1]]);
  history.append({ actions: [call('late', 'send', { bubbles: ['旧回复'] })] });
  const oldVersion = history.version;
  assert(history.isolate(10003, 'user:2'));
  assert(history.version > oldVersion);
  assert.deepEqual(history.read(), []);
  const current = user('现在是另一个账号');
  history.append(current);
  const newVersion = history.version;
  assert.throws(() => history.append({ actions: [call('late', 'bash', { command: 'cat notice' })] }), /Ambiguous/);
  history.append(bubble('late', '旧回复'));
  history.append({ returns: [result('late', [text('发出去了')])], units: ['late'] });
  assert.equal(history.version, newVersion);
  assert.deepEqual(history.read(), [current]);
  const reopened = createDirectHistory(file);
  reopened.isolate(10002, 2);
  assert.deepEqual(projectHistory(reopened.read()).map(m => m.role), ['user', 'assistant', 'tool']);
  reopened.isolate(10002, 9);
  assert.deepEqual(reopened.read(), []);
  reopened.isolate(undefined, undefined);
  assert.deepEqual(reopened.read(), []);
  reopened.isolate(10003, 2);
  assert.deepEqual(reopened.read(), [current]);
});

test('the first association starts a new partition and never imports an unverified legacy identity', t => {
  const legacy = { id: 'old', messages: [user('不可跨账号继承的旧话').arrival] };
  const history = createDirectHistory(fixture(t), { legacy });
  assert(history.isolate('10001', '2'));
  assert(!history.isolate('10001', 'user:2'));
  assert.deepEqual(history.read(), []);
  assert(history.isolate('10001', '3'));
  assert.deepEqual(history.read(), []);
});

test('host notices after a verified chat preserve its binding, but foreign and unknown speakers do not', t => {
  const memory = { name: 'memory', dir: join(fixture(t), '..') };
  const prompt = user('最近的私聊').arrival;
  const chat = { id: prompt.id, self: '10001', place: 'user:2' };
  writeFileSync(join(memory.dir, 'transcript.jsonl'), JSON.stringify({ who: 'owner', chat }));
  const host = source => createUserMessage({ source, content: [text('自动通知')] });
  const system = { kind: 'dsh-dot', form: 'trunk-message', place: '', replyTo: '' };
  const idle = { ...system, idle: { self: chat.self, place: chat.place } };
  const checkpoint = host({ kind: 'compact-checkpoint' });
  const verified = { self: '10001', owner: 'user:2', from: 1 };
  const messages = [checkpoint, prompt, host(system), host({ kind: 'runtime-context' }), host(idle)];
  assert.deepEqual(legacyBinding(memory, { messages }), verified);
  for (const source of [{ kind: 'user' }, { ...system, place: 'user:9' },
    { ...idle, idle: { ...idle.idle, self: '10002' } }]) {
    assert.equal(legacyBinding(memory, { messages: [...messages, host(source)] }), undefined);
  }
  // A checkpoint can summarize a different account. Only the attested idle suffix survives.
  const compacted = [checkpoint, host(system), host(idle), host(system)];
  assert.deepEqual(legacyBinding(memory, { messages: compacted }), { ...verified, from: 2 });
  assert.equal(legacyBinding(memory, { messages: compacted.slice(0, 2) }), undefined);
});

test('a restart keeps real confirmations without replaying a pending send or claiming its second bubble', t => {
  const file = fixture(t);
  const history = createDirectHistory(file);
  const proposal = call('send-1', 'send', { bubbles: ['先说第一句', '还没发的第二句'] });
  history.append(user('请告诉我两件事'));
  history.append({ actions: [proposal] });
  history.append(bubble(proposal.id, '先说第一句'));
  const correction = user('算了，第二句别发');
  history.append(correction);
  const reopened = createDirectHistory(file);
  const pending = projectHistory(reopened.read(), source);
  assert.deepEqual(pending.map(m => m.role), ['user', 'assistant', 'assistant', 'user']);
  assert.deepEqual(pending[1].source, { kind: 'model', ...source });
  assert.match(pending[1].content[0].text, /send-1/);
  assert.equal(pending[2].content[1].text, '先说第一句');
  assert.deepEqual(pending.at(-1), correction.arrival);
  assert(!JSON.stringify(pending).includes('还没发的第二句'));
  assert(!JSON.stringify(pending).includes('tool-call'));
  reopened.append({ returns: [result(proposal.id, [text('只发出第一句，第二句未发')])], units: [] });
  const settled = projectHistory(reopened.read());
  assert.deepEqual(settled.map(m => m.role), ['user', 'assistant', 'assistant', 'user', 'assistant', 'tool']);
  assert.deepEqual(settled.at(-2).content, [proposal]);
  assert.equal(settled.at(-1).toolCallId, proposal.id);
  assert.equal(settled.at(-1).content.at(-1).text, '只发出第一句，第二句未发');
});

test('a confirmed output and an independent device result retain their call IDs, media and error status', t => {
  const history = createDirectHistory(fixture(t));
  const send = call('s', 'send', { bubbles: ['收到'] });
  const read = call('r', 'bash', { command: 'cat notice' });
  const image = { type: 'image', attachment: { id: 'site', bytes: 778 } };
  history.append(user('请看一下'));
  history.append({ actions: [send, read] });
  history.append(bubble('s', '收到'));
  const results = [result('s', [text('已发送')]), result('r', [text('原件'), image], true)];
  assert.throws(() => history.append({ returns: results.toReversed(), units: ['s'] }), /out-of-order/);
  assert.equal(history.version, 3);
  history.append({ returns: results, units: ['s'] });
  const messages = projectHistory(history.read());
  assert.deepEqual(messages.map(m => m.role), ['user', 'assistant', 'tool', 'tool']);
  assert.deepEqual(messages[1].content, [send, read]);
  assert.deepEqual(JSON.parse(messages[2].content[0].text), { confirmed: [3] });
  assert.equal(messages[2].toolCallId, 's');
  assert.deepEqual(messages[3], results[1]);
  assert.deepEqual(history.read(0), []);
  assert.deepEqual(history.read(Buffer.byteLength(JSON.stringify(history.read().slice(1)))), history.read().slice(1));
});

test('a second batch can finish during a read. Its confirmation never closes the read or persists the preview', t => {
  const file = fixture(t);
  const history = createDirectHistory(file);
  const read = call('a', 'bash', { command: 'cat notice' });
  const send = call('b', 'send', { bubbles: ['正在看'] });
  history.append(user('帮我看看'));
  history.append({ actions: [read] });
  history.append({ actions: [send] });
  history.append(bubble('b', '正在看'));
  history.append({ returns: [result('b', [text('已收到')])], units: ['b'] });
  const partial = new Map([['a', '首段'], ['b', '不能混入已完成的调用']]);
  const snapshot = projectHistory(history.read(), source, partial);
  assert.deepEqual(snapshot.map(m => m.role), ['user', 'assistant', 'tool', 'assistant', 'tool']);
  assert.deepEqual(snapshot[1].content, [read]);
  assert.deepEqual(JSON.parse(snapshot[2].content[0].text), { state: 'pending', partial: '首段' });
  assert.equal(snapshot[2].toolCallId, 'a');
  assert.equal(snapshot[4].toolCallId, 'b');
  assert(!JSON.stringify(snapshot).includes(partial.get('b')));
  assert(!readFileSync(file, 'utf8').includes('首段'));
  assert(!JSON.stringify(projectHistory(createDirectHistory(file).read())).includes('首段'));
  history.append({ returns: [result('a', [text('完整结果')])], units: [] });
  const done = projectHistory(history.read(), source, partial);
  assert.deepEqual(done.filter(m => m.role === 'tool').map(m => m.toolCallId), ['b', 'a']);
  assert.equal(done.at(-1).content.at(-1).text, '完整结果');
  assert(!JSON.stringify(done).includes('首段'));
});

test('an unresolved call from a previous run does not permanently pin all future exchanges', t => {
  const file = fixture(t);
  const original = createDirectHistory(file);
  original.append(user('旧问题'));
  original.append({ actions: [call('old', 'send', { bubbles: ['旧答复'] })] });
  const reopened = createDirectHistory(file);
  const current = user('新的问题');
  reopened.append(current);
  assert.deepEqual(reopened.read(Buffer.byteLength(JSON.stringify([current]))), [current]);
  assert.equal(projectHistory(reopened.read())[1].content[0].type, 'text');
  for (let i = 0; i < 4; i++) reopened.append(user(String(i).repeat(300000)));
  assert(statSync(file).size < 1024 * 1024);
  assert.equal(createDirectHistory(file).version, 7);
});

test('the byte budget keeps the user and aligned call/result after a large device read', t => {
  const file = fixture(t);
  const history = createDirectHistory(file, { maxBytes: 1024 });
  const input = user('请核对最后一份文件');
  const body = '内容'.repeat(30000);
  history.append(input);
  history.append({ actions: [call('a', 'bash', { command: 'cat notice' })] });
  history.append({ returns: [result('a', [text(body)])], units: [] });
  const view = history.read();
  assert(Buffer.byteLength(JSON.stringify(view)) <= 1024);
  assert.deepEqual(view[0], input);
  assert.match(view.at(-1).returns[0].content[0].text, /省略/);
  assert.equal(createDirectHistory(file).read(300000).at(-1).returns[0].content[0].text, body);
  view[0].arrival.content[0].text = 'local mutation';
  assert.deepEqual(history.read()[0], input);
  const old = history.version;
  history.append(user('另一个问题'));
  assert.equal(history.version, old + 1);
  assert.deepEqual(history.read().map(r => r.arrival.content[0].text), ['另一个问题']);
});

test('a large current input stays intact up to the hard bound and fails explicitly beyond it', t => {
  const history = createDirectHistory(fixture(t));
  const current = user('a'.repeat(140 * 1024));
  history.append(current);
  assert.deepEqual(history.read(), [current]);
  history.append(user('b'.repeat(256 * 1024)));
  assert.throws(() => history.read(), { code: 'HISTORY_TOO_LARGE' });
  history.append(user('新的请求'));
  assert.equal(history.read()[0].arrival.content[0].text, '新的请求');
});

test('bad storage never becomes a fresh ledger, and a failed write cannot advance the version', t => {
  const file = fixture(t);
  const history = createDirectHistory(file);
  history.append(user('一次'));
  const old = history.version;
  const backup = file + '.test';
  renameSync(file, backup);
  writeFileSync(file, '{');
  assert.throws(() => createDirectHistory(file), /Unreadable/);
  assert.equal(readFileSync(file, 'utf8'), '{');
  assert(readdirSync(join(file, '..')).some(s => s.includes('.broken-')));
  renameSync(backup, file);
  // A directory where the sibling temporary file should be causes an open failure before rename.
  mkdirSync(file + '.tmp-' + process.pid);
  assert.throws(() => history.append(user('再来')));
  assert.equal(history.version, old);
  assert.equal(createDirectHistory(file).version, old);
});
