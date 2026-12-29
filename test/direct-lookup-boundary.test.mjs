import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createToolResultMessage, createUserMessage } from '@deepseek-ai/dsh-llm';
import { createDirectHistory, projectHistory } from '../src/trunk/direct-history.js';
import { MESSAGE_SOURCE, messageText, sentText, withRecall } from '../src/trunk/text.js';

const self = '1', place = 'user:2';
const text = text => ({ type: 'text', text });
const user = (words, source = {}) => ({ arrival: createUserMessage({
  source: { ...MESSAGE_SOURCE, self, place, replyTo: place, ...source },
  content: [text(messageText([words].flat().map(text => ({
    kind: 'private', owner: true, userId: '2', text, at: '2026-12-29T07:11:00Z',
  }))))],
}) });
const call = (id, name, args = {}) => ({
  actions: [{ type: 'tool-call', id, name, arguments: JSON.stringify(args) }],
});
const result = (callId, body, units = [], isError = false) => ({
  returns: [createToolResultMessage({ callId, content: [text(body)], isError })], units,
});
const send = (id, word, to = place) => [
  call(id, 'send', { bubbles: [word], to }),
  { arrival: { id: 'sent-' + id, role: 'assistant', content: [text(word)],
    source: { kind: 'dsh-dot', form: 'sent', callId: id, self, place: to, to } } },
  result(id, sentText({ status: 'sent', to, sent: 1, said: [word] }), [id]),
];
const read = (id, body) => [call(id, 'bash', { command: 'cat notice' }), result(id, body)];
const fixture = t => {
  const dir = mkdtempSync(join(tmpdir(), 'dot-lookup-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const h = createDirectHistory(join(dir, 'history.json'), { maxBytes: 8192 });
  h.isolate(self, place);
  return h;
};
const append = (h, rows) => rows.forEach(row => h.append(row));
const users = messages => messages.filter(m => m.role === 'user').map(m => m.id);
const toolIds = messages => messages.filter(m => m.role === 'tool').map(m => m.toolCallId);
const project = (h, peer) => projectHistory(h.read(), undefined, undefined, undefined, peer);

function open(t) {
  const h = fixture(t);
  const old = user('旧委托'), middle = user('看看通知'), latest = user('改期了');
  append(h, [old, ...send('a', '收到'), middle, ...read('r', '旧通知'.repeat(5000)),
    ...send('c', '查到了'), latest]);
  const snapshot = h.exchanges(h.read());
  assert(snapshot);
  append(h, [call('h', 'history'), result('h', JSON.stringify({ count: snapshot.count }))]);
  const peer = { self, owner: place, opened: new Map([['h', snapshot]]) };
  assert.deepEqual(users(project(h, peer)), [old, middle, latest].map(r => r.arrival.id));
  assert.deepEqual(toolIds(project(h, peer)), ['a', 'c', 'h']);
  return { h, peer, latest };
}

test('a later result that displaces the original cut cannot reintroduce an already answered request alone', t => {
  for (const body of ['甲'.repeat(2500), '\n'.repeat(15000)]) {
    const { h, peer, latest } = open(t);
    append(h, read('new', body));
    const native = project(h);
    assert.deepEqual(toolIds(native), ['h', 'new']);
    const after = project(h, peer);
    assert.deepEqual(users(after), [latest.arrival.id], 'later result length ' + body.length);
    assert.deepEqual(toolIds(after), ['h', 'new']);
    assert.deepEqual(after.at(-1), native.at(-1));
  }
});

test('a later tool result wins over an expanded view if both no longer fit together', t => {
  const { h, peer } = open(t);
  append(h, read('new', '资料'.repeat(1000)));
  const native = project(h);
  assert.deepEqual(toolIds(native), ['c', 'h', 'new']);
  const after = project(h, peer);
  assert.deepEqual(users(after), users(native));
  assert.deepEqual(toolIds(after), toolIds(native));
  assert.deepEqual(after.at(-1), native.at(-1));
});

test('an unchanged cut keeps the conversation and each native receipt once after another send', t => {
  const { h, peer } = open(t);
  const before = project(h, peer);
  append(h, send('d', '记下了'));
  const after = project(h, peer);
  assert.deepEqual(users(after), users(before));
  assert.deepEqual(toolIds(after), ['a', 'c', 'h', 'd']);
  assert.deepEqual(after.filter(m => m.role === 'tool').slice(0, -1), before.filter(m => m.role === 'tool'));
  const group = user('新的发言', { place: 'group:7', replyTo: 'group:7' });
  h.append(group);
  assert(!JSON.stringify(project(h, peer)).includes('旧委托'));
});

test('a failed, unrelated or absent quiet cannot bridge the missing exchange', t => {
  for (const [silent, valid] of [
    [[call('q', 'quiet'), result('q', '拒绝', [], true)], false],
    [[call('q', 'quiet'), result('q', '未生效')], false],
    [[], false],
    [[call('q', 'quiet'), result('q', 'quiet')], true],
  ]) {
    const h = fixture(t);
    append(h, [user('旧委托'), ...send('a', '知道了'), user('我接手'), ...silent,
      user('再看下'), ...read('r', '资料'.repeat(6000)), ...send('c', '看了'), user('改了')]);
    const snapshot = h.exchanges(h.read());
    if (valid) {
      assert.equal(snapshot.count, 3);
      assert(snapshot.prefix.some(row => row.arrival?.content[0].text.includes('我接手')));
    } else assert.equal(snapshot, undefined);
  }
});

test('automatic continuation and lookup require the same confirmed sender and receipt', t => {
  for (const mismatch of ['arguments', 'receipt', 'secret', 'recipient', 'unconfirmed']) {
    const previous = structuredClone([user('旧委托'), ...send('a', '知道了')]);
    if (mismatch === 'arguments') previous[1] = call('a', 'send', { bubbles: ['另一句话'] });
    if (mismatch === 'receipt') previous[3] = result('a', '另一条回执', ['a']);
    if (mismatch === 'secret') previous[0] = user('密码只用于测试');
    if (mismatch === 'recipient') previous[2].arrival.source.to = 'user:7';
    if (mismatch === 'unconfirmed') previous[3].units = [];
    const lookup = fixture(t);
    append(lookup, [...previous, user('再看下'), ...read('r', '资料'.repeat(6000)),
      ...send('c', '看了'), user('改了')]);
    assert.equal(lookup.exchanges(lookup.read()), undefined, mismatch);
    const continuation = fixture(t);
    const latest = user('新通知');
    append(continuation, [...previous, latest, ...read('r', '\n'.repeat(15000))]);
    assert.deepEqual(users(project(continuation)), [latest.arrival.id], mismatch);
  }
});

test('the same private speaker can have several lines and deliver one normalized multiline bubble', t => {
  const h = fixture(t);
  const earlier = structuredClone(user(['第一句', '第二句']));
  const prior = earlier.arrival.content[0].text;
  earlier.arrival.content[0].text = withRecall(prior, '不属于原始发言');
  const answer = send('a', '第一行\n第二行');
  answer[0] = call('a', 'send', { bubbles: ['第一行\r\n 第二行 '] });
  append(h, [earlier, ...answer, user('再看下'), ...read('r', '资料'.repeat(6000)),
    ...send('c', '看了'), user('改了')]);
  const snapshot = h.exchanges(h.read());
  assert(snapshot);
  assert.equal(snapshot.prefix[0].arrival.content[0].text, prior);
  assert.deepEqual(snapshot.prefix.slice(1, 4), answer);
});

test('a send to another recipient blocks automatic restoration during a large read', t => {
  const h = fixture(t);
  const latest = user('查看新资料');
  append(h, [user('旧委托'), ...send('a', '知道了'), latest,
    ...send('g', '刚刚发给另一方', 'group:7'), ...read('r', '\n'.repeat(15000))]);
  assert.deepEqual(users(project(h)), [latest.arrival.id]);
  assert.deepEqual(toolIds(project(h)), ['g', 'r']);
});
