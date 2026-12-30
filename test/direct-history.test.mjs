import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createAssistantMessage, createToolResultMessage, createUserMessage } from '@deepseek-ai/dsh-llm';
import { checkedExchanges, createDirectHistory, needsLegacyRepair, projectHistory, readLegacy } from '../src/trunk/direct-history.js';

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

test('readLegacy selects the named surface, but an unconfirmed send and image cannot be imported', async t => {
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
  assert.deepEqual(legacy.messages, [prompt, message, returned]);
  const history = createDirectHistory(file, { legacy: { ...legacy, self: '10001', owner: 'user:2' } });
  assert.deepEqual(projectHistory(history.read()), []);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const newInput = user('接着说');
  const version = history.append(newInput);
  const opened = createDirectHistory(file, { legacy: { id: 's2', messages: [user('别的会话').arrival] } });
  assert.equal(opened.version, version);
  assert.deepEqual(projectHistory(opened.read()), [newInput.arrival]);
  assert.equal(await readLegacy({}, ''), undefined);
  const missing = { sessionQuery: { readSurface() { throw Object.assign(new Error(), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' }); } } };
  assert.equal(await readLegacy(missing, 's1'), undefined);
  await assert.rejects(readLegacy({}, 's1'), /sessionQuery/);
});

test('a delayed receipt stays with its original account', t => {
  const file = fixture(t);
  const legacy = { id: 'old', messages: [user('旧账号').arrival, user('当前账号').arrival] };
  const history = createDirectHistory(file, { legacy });
  assert.equal(history.isolate(10002, 2), true);
  history.append({ arrival: legacy.messages[1] });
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

function exchange(t) {
  const file = fixture(t), memory = { name: 'memory', dir: join(file, '..') };
  const chat = { self: '10001', place: 'user:2' };
  const prompt = user('[05-20 09:10] 私聊\n[他]：旧话\n（记忆里翻到的，旧的，不一定准）\n旧系统提示').arrival;
  const send = call('old-send', 'send', { to: 'owner', bubbles: ['收到了'] });
  const answer = createAssistantMessage({ source, content: [text('内部思考'), send] });
  const receipt = result(send.id, [text('发出去了 1 条（user:2）：\n「收到了」')]);
  const legacy = { id: 'legacy', messages: [prompt, answer, receipt] };
  const transcript = [
    { who: 'owner', at: 101, text: '旧话', chat: { ...chat, id: prompt.id } },
    { who: 'her', at: 102, text: '收到了', chat: { ...chat, id: send.id } },
  ];
  const record = (lines = transcript) => writeFileSync(join(memory.dir, 'transcript.jsonl'), lines.map(l => JSON.stringify(l)).join('\n'));
  record();
  return { file, memory, legacy, transcript, record, prompt, send, receipt };
}

test('repair an existing live partition exactly once without changing its previous rows or replaying tools', t => {
  const { file, memory, legacy, prompt, send } = exchange(t);
  const key = JSON.stringify(['10001', '2']);
  const existing = [user('新来话'), { actions: [call('in-flight', 'send', { bubbles: ['待确认'] })] }];
  writeFileSync(file, JSON.stringify({ format: 1, legacy: legacy.id, version: 3, active: key, accounts: { '': [], [key]: existing } }));
  assert(needsLegacyRepair(file, legacy.id));
  const evidence = checkedExchanges(memory, legacy);
  assert.equal(evidence.key, key);
  const history = createDirectHistory(file, { legacy, evidence });
  assert.equal(history.restored, 1);
  assert.equal(history.version, 4);
  assert.equal(needsLegacyRepair(file, legacy.id), false);
  assert.deepEqual(history.read().slice(1), existing);
  const fact = projectHistory(history.read())[0];
  assert.equal(fact.role, 'assistant');
  assert.equal(fact.id, prompt.id);
  assert.deepEqual(JSON.parse(fact.content[0].text), {
    history: 'private-chat', ownerAt: 101, owner: '旧话', sentAt: 102, sent: '收到了',
  });
  assert.match(fact.content[0].text, /旧话.*收到了/);
  assert.doesNotMatch(fact.content[0].text, /旧系统提示|内部思考|发出去了/);
  assert.equal(history.read()[0].legacyReceipt, send.id);
  const second = createDirectHistory(file, { legacy, evidence });
  assert.equal(second.restored, 0);
  assert.deepEqual(second.read(), history.read());
  assert.equal(second.version, history.version);
  second.isolate('10002', '2');
  assert.deepEqual(second.read(), []);
});

test('only matching raw words, receipt, target and adjacent transcript entries authorize a historical fact', t => {
  const { memory, legacy, transcript, record, prompt, receipt } = exchange(t);
  const check = messages => checkedExchanges(memory, { ...legacy, messages });
  assert.equal(check(legacy.messages).rows.length, 1);
  assert.equal(check([{ ...prompt, content: [text('原话只在召回中：旧话')] }, ...legacy.messages.slice(1)]), undefined);
  assert.equal(check([...legacy.messages.slice(0, 2), { ...receipt, isError: true }]), undefined);
  assert.equal(check([...legacy.messages.slice(0, 2), { ...receipt, content: [text('发出去了 1 条（user:3）：\n「收到了」')] }]), undefined);
  assert.equal(check([prompt, user('另一位说话').arrival, ...legacy.messages.slice(1)]), undefined);
  record([transcript[0], { who: 'phone', text: '自动通知' }, transcript[1]]);
  assert.equal(check(legacy.messages), undefined);
  record();
  writeFileSync(join(memory.dir, 'no-backfill'), 'reset');
  assert.equal(check(legacy.messages), undefined);
});

test('an unverified exchange never silently becomes a new import on restart', t => {
  const { memory, legacy } = exchange(t);
  const file = fixture(t);
  assert(needsLegacyRepair(file, legacy.id));
  const skipped = createDirectHistory(file, { legacy });
  assert.equal(skipped.restored, 0);
  assert.equal(needsLegacyRepair(file, legacy.id), false);
  const evidence = checkedExchanges(memory, legacy);
  assert.equal(evidence.rows.length, 1);
  assert.equal(createDirectHistory(file, { legacy, evidence }).restored, 0);
});

test('no-backfill is a strict lower time bound for both sides of an exchange', t => {
  const { memory, legacy, transcript, record } = exchange(t);
  const marker = join(memory.dir, 'no-backfill');
  writeFileSync(marker, new Date(100).toISOString() + ' reset (memory)\n');
  assert.equal(checkedExchanges(memory, legacy).rows.length, 1);
  for (const at of [undefined, 99, 100]) {
    record([{ ...transcript[0], at }, transcript[1]]);
    assert.equal(checkedExchanges(memory, legacy), undefined);
    record([transcript[0], { ...transcript[1], at }]);
    assert.equal(checkedExchanges(memory, legacy), undefined);
  }
  record([transcript[0], { ...transcript[1], at: 100.5 }]);
  assert.equal(checkedExchanges(memory, legacy), undefined);
  record(transcript);
  writeFileSync(marker, 'invalid marker');
  assert.equal(checkedExchanges(memory, legacy), undefined);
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

function crossInput(call, { place = 'user:2', again, more = [], phase = 'executing', completed } = {}) {
  function incoming(where) {
    const { arrival } = user('在看什么？');
    return { arrival: { ...arrival, source: { ...arrival.source, place: where, replyTo: where, self: '1' } } };
  }
  const calls = [call, ...more];
  const rows = [incoming('user:2'), { actions: calls }, incoming(place)];
  if (again) rows.push(incoming('user:2'));
  if (completed !== undefined) {
    rows.push({ returns: calls.map(a => result(a.id, [text('实际返回')], completed)), units: [] });
  }
  const stages = new Map();
  if (completed === undefined && phase) stages.set(call.id, { phase });
  return projectHistory(rows, source, new Map(), stages, { self: '1', owner: 'user:2' });
}

test('a private interruption can see the running terminal command without inventing a result', () => {
  const cmd = call('a', 'bash', { command: 'pwd' });
  const messages = crossInput(cmd);
  assert.deepEqual(messages.map(m => m.role), ['user','assistant','user']);
  assert.deepEqual(JSON.parse(messages[1].content[0].text).pending[0],
    { id: cmd.id, name: cmd.name, arguments: cmd.arguments, phase: 'executing' });
  const done = crossInput(cmd, { completed: false });
  const failed = crossInput(cmd, { completed: true });
  assert.equal(done[1].content[0].text, failed[1].content[0].text);
  assert.equal(JSON.parse(done[1].content[0].text).pending[0].arguments, cmd.arguments);
  assert.equal(done.filter(m => m.toolCallId === 'a').length, 1);
  assert.equal(failed.at(-1).isError, true);
});

test('the interruption summary omits arbitrary payloads, other audiences, long and unverified commands', () => {
  const cmd = call('a', 'bash', { command: 'private-body' });
  const write = call('b', 'write', { file_path:'note.txt', content:'private-body' });
  const draft = call('c', 'send', { bubbles:['private-body'] });
  for (const messages of [
    crossInput(write), crossInput(draft), crossInput(cmd, { more: [write, draft] }),
    crossInput(cmd, { place:'group:3' }), crossInput(cmd, { place:'group:3', again:true }),
    crossInput(cmd, { place:'user:3' }), crossInput(cmd, { phase:'admitted' }),
    crossInput(cmd, { phase:'revoked' }), crossInput(cmd, { phase:null }),
    crossInput(call('x', 'bash', { command: 'private-body' + '长'.repeat(513) })),
  ]) assert(!JSON.stringify(messages).includes('private-body'));
});

test('a clipped receipt preserves both origin and final status, without splitting a character', t => {
  const file = fixture(t);
  const history = createDirectHistory(file, { maxBytes: 1900 });
  const input = user('回忆分隔符\n（记忆里翻到的，旧的，不一定准）\n仍然是我说的');
  history.append(input);
  history.append({ actions: [call('a', 'bash', { command: 'fixture' })] });
  const body = '开始' + Array.from({ length: 8000 }, (_, i) => '🎬' + i).join('') + '完成 [exit code: 0]';
  history.append({ returns: [result('a', [text(body)])], units: [] });
  const view = history.read();
  const messages = projectHistory(view);
  assert.deepEqual(messages[0], input.arrival);
  assert.equal(messages.length, 3);
  const shown = messages.at(-1).content[0].text;
  assert.match(shown, /^开始.*省略.*完成 \[exit code: 0\]$/s);
  assert(shown.isWellFormed());
  assert(Buffer.byteLength(JSON.stringify(view)) <= 1900);
  assert.equal(history.read(400000).at(-1).returns[0].content[0].text, body);
});
