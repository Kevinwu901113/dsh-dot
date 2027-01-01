import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createToolResultMessage, createUserMessage } from '@deepseek-ai/dsh-llm';
import { createDirectHistory, projectHistory } from '../src/trunk/direct-history.js';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dot-view-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'history.json');
  const history = createDirectHistory(file);
  history.isolate('1', '2');
  return { ...history, file };
}

const user = (text, place = 'dsh', extra = {}) => ({ arrival: createUserMessage({
  source: { kind: 'dsh-dot', form: 'trunk-message', self: '1', place,
    replyTo: place === 'dsh' ? 'owner' : place, ...extra },
  content: [{ type: 'text', text }],
}) });
const action = id => ({ actions: [{ type: 'tool-call', name: 'read', id, arguments: '{}' }] });
const result = (callId, text = 'ok') => ({ units: [], returns: [
  createToolResultMessage({ callId, content: [{ type: 'text', text }], isError: false }),
] });
const inputs = view => projectHistory(view).filter(m => m.role === 'user').map(m => m.content[0].text);
const long = '🌱月'.repeat(21000);

for (const channel of ['dsh', 'user:2']) {
  test('keep overlapping speech and exact paired calls on ' + channel, t => {
    const h = fixture(t);
    const first = user('first',channel), second = user('second',channel), third = user('third',channel);
    for (const r of [user('past',channel), first, action('a'), second, action('b'),
      result('a'), third, action('c'), result('c',long)]) h.append(r);
    assert.deepEqual(inputs(h.read()), ['first','second','third']);
    h.append(result('b'));
    const raw = readFileSync(h.file);
    const view = h.read();
    assert.deepEqual(inputs(view), ['first','second','third']);
    assert.ok(Buffer.byteLength(JSON.stringify(view)) <= 128*1024);
    assert.deepEqual(projectHistory(view).filter(m => m.role === 'tool').map(m => m.toolCallId), ['a','c','b']);
    assert.match(JSON.stringify(view), /后文省略/);
    assert.deepEqual(readFileSync(h.file), raw);
    assert.ok(raw.includes(Buffer.from(long)));
    h.append(user('independent', channel));
    assert.deepEqual(inputs(h.read()), ['independent']);
  });
}

test('no added bridge across peer, channel, idle, group, sensitive or oversized inputs', t => {
  for (const first of [user('x','user:2'), user('x','dsh',{ self:'9' }), user('x','dsh',{ idle:true }),
    user('x','group:3'), user('密码'), user('z'.repeat(140000))]) {
    const h = fixture(t);
    for (const r of [first, action('a'), user('current'), result('a',long)]) h.append(r);
    assert.deepEqual(inputs(h.read()), ['current']);
  }
});

test('even within the same group, an earlier speaker is not carried across a cut', t => {
  const h = fixture(t);
  for (const r of [user('x','group:3'), action('a'), user('y','group:3'), result('a',long)]) h.append(r);
  assert.deepEqual(inputs(h.read()), ['y']);
});

test('retain origin when partial suffix would otherwise fit without it', t => {
  const h = fixture(t);
  for (const r of [user('x'), action('a'),result('a',long),action('b'),user('y'),result('b')]) h.append(r);
  assert.deepEqual(inputs(h.read()), ['x','y']);
});

test('a recovered pending call does not tie a new question to an older one', t => {
  const h = fixture(t);
  for (const r of [user('past'), action('a')]) h.append(r);
  const restored = createDirectHistory(h.file);
  for (const r of [user('current'), action('b'),result('b',long)]) restored.append(r);
  assert.deepEqual(inputs(restored.read()), ['current']);
});

test('a finished page before an interruption stays tied to this live private exchange', t => {
  const h = fixture(t);
  const first = user('坐捷运去展馆，哪站下车？');
  const chat = user('你喜欢坐车看展吗？');
  const page = (id, size) => [
    { actions: [{ type: 'tool-call', name: 'web_fetch', id, arguments: '{}' }] },
    result(id, 'a'.repeat(size - 12) + '车站与步行时间'),
  ];
  const earlier = user('先前已结束的谈话');
  for (const row of [earlier, ...page('before', 49932), first, ...page('a', 49932), chat,
    ...page('b', 15356), ...page('c', 49932), ...page('d', 17000)]) h.append(row);
  const bytes = readFileSync(h.file);
  assert.deepEqual(inputs(h.read()), ['你喜欢坐车看展吗？']);
  const admitted = new Set([first.arrival.id, chat.arrival.id]);
  const view = h.read(undefined, undefined, undefined, admitted);
  assert.deepEqual(inputs(view), ['坐捷运去展馆，哪站下车？', '你喜欢坐车看展吗？']);
  assert.ok(Buffer.byteLength(JSON.stringify(view)) <= 128 * 1024);
  const tools = projectHistory(view).filter(m => m.role === 'tool');
  assert.deepEqual(tools.map(m => m.toolCallId), ['a', 'b', 'c', 'd']);
  assert.match(tools.at(-1).content[0].text, /车站与步行时间/);
  assert.deepEqual(readFileSync(h.file), bytes);
  assert.deepEqual(inputs(createDirectHistory(h.file).read()), ['你喜欢坐车看展吗？']);
  const later = user('换一件事');
  h.append(later);
  for (const r of page('new', 49932)) h.append(r);
  assert.deepEqual(inputs(h.read(undefined, undefined, undefined, new Set([later.arrival.id]))), ['换一件事']);
});

test('a live span stops at the first unknown source or changed audience', t => {
  for (const barrier of [user('这里是群', 'group:3'), user('系统通知', '', {replyTo:''}),
    user('换号', 'dsh', {self:'3'}), user('未确认的输入'), user('密码')]) {
    const h = fixture(t);
    const first = user('第一句'), next = user('新的问题');
    for (const r of [first, action('a'), result('a', long), barrier, next, action('b'), result('b', long)]) h.append(r);
    const scope = new Set([first.arrival.id, next.arrival.id]);
    if (barrier.arrival.content[0].text !== '未确认的输入') scope.add(barrier.arrival.id);
    const view = h.read(undefined, undefined, undefined, scope);
    assert.deepEqual(inputs(view), ['新的问题']);
  }
});
