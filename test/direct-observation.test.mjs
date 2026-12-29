import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createToolResultMessage, createUserMessage } from '@deepseek-ai/dsh-llm';
import { createDirectHistory, projectHistory } from '../src/trunk/direct-history.js';

const text = value => ({ type: 'text', text: value });
const chat = (words, place = 'user:2') => ({ arrival: createUserMessage({
  source: { kind: 'dsh-dot', form: 'trunk-message', self: '1', place, replyTo: place },
  content: [text('[12-29 07:11] 私聊\n[他]：' + words)],
}) });
const call = (id, name, args) => ({ type: 'tool-call', id, name, arguments: JSON.stringify(args) });
const result = (id, content, isError = false) => createToolResultMessage({ callId: id, content, isError });
const file = t => {
  const dir = mkdtempSync(join(tmpdir(), 'dot-observation-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, 'history.json');
};
const put = (h, id, payload) => {
  h.append({ actions: [call(id, 'bash', { command: 'cat notice' })] });
  h.append({ returns: [result(id, [text(payload)])], units: [] });
};
const decode = block => {
  const { encoding, parts } = JSON.parse(block.text);
  assert.equal(encoding, 'run-length');
  return parts.map(p => typeof p === 'string' ? p : p.text.repeat(p.repeat)).join('');
};

test('squeezed observations round-trip as exact strings across Unicode, controls and multiple runs', t => {
  for (const point of ['🌅', '甲', '\n', '\\', '"', '\u0000', '\u000b', '\ud800', '\udfff', '\u20e3']) {
    const path = file(t);
    const history = createDirectHistory(path);
    history.isolate('1', '2');
    const old = chat('前一件事我自己来。');
    const request = chat('请核对通知。');
    history.append(old);
    history.append(request);
    const body = '头部：' + point.repeat(8000) + '中间的更正。\n' +
      '甲'.repeat(44000) + '末尾：' + point.repeat(8000) + '\n[exit code: 0]';
    put(history, 'r', body);
    const raw = readFileSync(path);
    const version = history.version;
    const rows = history.read();
    const visible = projectHistory(rows);
    assert.deepEqual(visible.filter(m => m.role === 'user'), [request.arrival]);
    const evidence = visible.find(m => m.toolCallId === 'r');
    assert.equal(evidence.isError, false);
    assert.equal(decode(evidence.content[0]), body);
    assert.equal(history.version, version);
    assert.deepEqual(readFileSync(path), raw);
    assert.deepEqual(createDirectHistory(path).read(), rows);
    rows.at(-1).returns[0].content[0].text = '本地副本已经改动';
    assert.equal(decode(history.read().at(-1).returns[0].content[0]), body);
    assert.equal(history.read(400000).at(-1).returns[0].content[0].text, body);
  }
});

test('different observations do not collapse even when calls and shapes match', t => {
  const history = createDirectHistory(file(t));
  history.append(chat('看两份通知。'));
  const left = '甲'.repeat(30000) + '中间第一版安排' + '乙'.repeat(26000);
  const right = '甲'.repeat(30000) + '中间第二版安排' + '乙'.repeat(26000);
  history.append({ actions: [call('a', 'bash', { command: 'cat plan' }), call('b', 'bash', { command: 'cat plan' })] });
  history.append({ returns: [result('a', [text(left)]), result('b', [text(right)])], units: [] });
  const view = projectHistory(history.read());
  assert.deepEqual(view.filter(m => m.role === 'tool').map(m => m.toolCallId), ['a', 'b']);
  assert.deepEqual(view.filter(m => m.role === 'tool').map(m => decode(m.content[0])), [left, right]);
  assert.deepEqual(view[1].content.map(c => c.id), ['a', 'b']);
});

test('delivery and new private messages keep their original scope after a large read', t => {
  const path = file(t);
  const history = createDirectHistory(path);
  history.isolate('1', '2');
  const ask = chat('把地点发给我。');
  const confirmation = '在西门。';
  const sent = { arrival: {
    role: 'assistant', id: 'confirmed', content: [text(confirmation)],
    source: { kind: 'dsh-dot', form: 'sent', self: '1', place: 'user:2', to: 'user:2', callId: 'mail' },
  } };
  history.append(ask);
  put(history, 'lookup', '地点在西门。' + '\n'.repeat(65500) + '[exit code: 0]');
  history.append({ actions: [call('mail', 'send', { bubbles: [confirmation] })] });
  history.append(sent);
  history.append({ returns: [result('mail', [text('发送成功')])], units: ['mail'] });
  const messages = projectHistory(history.read());
  assert.equal(JSON.parse(messages.find(m => m.toolCallId === 'mail').content[0].text).to, 'user:2');
  assert.equal(messages.filter(m => m.role === 'tool').length, 2);
  assert.deepEqual(createDirectHistory(path).read(), history.read());
  const handoff = chat('我自己安排了。');
  history.append(handoff);
  const current = projectHistory(history.read());
  assert(!current.some(m => m.toolCallId === 'lookup'));
  assert.deepEqual(current.filter(m => m.role === 'user'), [handoff.arrival]);
  assert.equal(current.find(m => m.toolCallId === 'mail').toolCallId, 'mail');
  history.isolate('1', '3');
  assert.deepEqual(history.read(), []);
  history.isolate('1', '2');
  assert.deepEqual(projectHistory(history.read()).map(m => m.role), current.map(m => m.role));
});

test('small repeated bodies and a full window of nonrepetitive text stay native', t => {
  const h = createDirectHistory(file(t));
  h.append(chat('请核对。'));
  put(h, 'short', '短内容' + '甲'.repeat(300));
  const body = Array.from({ length: 44000 }, (_, i) => String.fromCodePoint(0x4e00 + (i % 500))).join('');
  put(h, 'long', body);
  const view = projectHistory(h.read());
  assert.equal(view.find(m => m.toolCallId === 'short').content[0].text, '短内容' + '甲'.repeat(300));
  const clipped = view.find(m => m.toolCallId === 'long').content[0].text;
  assert.match(clipped, /后文省略/);
  assert(!clipped.includes('run-length'));
});
