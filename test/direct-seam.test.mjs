import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createUserMessage, createToolResultMessage } from '@deepseek-ai/dsh-llm';
import { createDirectHistory, projectHistory } from '../src/trunk/direct-history.js';
import { MESSAGE_SOURCE, messageText, sentText } from '../src/trunk/text.js';

const self = '1', place = 'user:2';
const text = text => ({ type: 'text', text });
const bytes = value => Buffer.byteLength(JSON.stringify(value));
const user = (words, source = {}, owner = true) => {
  const body = messageText([words].flat().map(text => ({
    kind: 'private', owner, userId: '2', text, at: '2026-12-29T07:11:00Z',
  })));
  return { arrival: createUserMessage({
    source: { ...MESSAGE_SOURCE, self, place, replyTo: place, ...source },
    content: [text(body)],
  }) };
};
const call = (id, name, args) => ({ type: 'tool-call', id, name, arguments: JSON.stringify(args) });
const result = (callId, body, units = []) => ({
  returns: [createToolResultMessage({ callId, content: [text(body)], isError: false })], units,
});
const send = (id, ...said) => [
  { actions: [call(id, 'send', { bubbles: said })] },
  ...said.map((word, i) => ({ arrival: {
    role: 'assistant', id: id + '-' + i, content: [text(word)],
    source: { kind: 'dsh-dot', form: 'sent', self, place, to: place, callId: id },
  } })),
  result(id, sentText({ status: 'sent', to: place, sent: said.length, said }), [id]),
];
const fixture = t => {
  const dir = mkdtempSync(join(tmpdir(), 'dot-seam-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'history.json');
  const h = createDirectHistory(file);
  h.isolate(self, place);
  return { h, file };
};
const append = (h, rows) => rows.forEach(row => h.append(row));

const quiet = id => [
  { actions: [call(id, 'quiet', {})] },
  result(id, 'quiet'),
];
const ask = rows => rows.filter(r => r.arrival?.role === 'user').map(r => r.arrival.id);

const read = (id, value) => [
  { actions: [call(id, 'read', { file_path: 'note.txt' })] },
  result(id, value),
];
const long = value => value + '\n'.repeat(65415) + '末行';
const decode = message => {
  const encoded = JSON.parse(message.content[0].text);
  assert.equal(encoded.encoding, 'run-length');
  return encoded.parts.map(part => typeof part === 'string' ? part : part.text.repeat(part.repeat)).join('');
};


const limit = 8192;
const tools = rows => projectHistory(rows).filter(m => m.role === 'tool');
const ids = rows => tools(rows).map(m => m.toolCallId);
const readOnly = (h, file) => {
  const disk = readFileSync(file);
  const version = h.version;
  const view = h.read(limit);
  assert(bytes(view) <= limit);
  assert.deepEqual(h.read(limit), view);
  assert.deepEqual(createDirectHistory(file).read(limit), view);
  assert.deepEqual(readFileSync(file), disk);
  assert.equal(h.version, version);
  return view;
};

test('two readings in the same turn keep the exact confirmed conversation already in view', t => {
  const { h, file } = fixture(t);
  const prior = [
    user('明早按原来的时间走'), ...send('advice', '九点十分出发','准时到就行'),
    user('我爸已经安排好接送'), ...send('handover','那就按你们商量好的时间'),
    user('现在请再看一下通知'),
  ];
  append(h, prior);
  const before = readOnly(h, file);
  assert.deepEqual(before, prior);
  for (const [id, value] of [['first',long('时间第一次有变')], ['again',long('再核对一次')]]) {
    append(h, read(id, value));
    const after = readOnly(h, file);
    assert.deepEqual(after.slice(0, before.length), before);
    assert.deepEqual(ask(after), ask(before));
    const responses = tools(after);
    assert.deepEqual(responses.slice(0, 2), tools(before));
    assert.deepEqual(ids(after), ['advice','handover','first', ...(id === 'again' ? ['again'] : [])]);
    assert.equal(decode(responses.at(-1)), value);
    assert.equal(decode(responses[2]), long('时间第一次有变'));
    assert.deepEqual(h.read(bytes(after)), after);
    assert(bytes(h.read(bytes(after) - 1)) <= bytes(after) - 1);
  }
});

test('a fresh conversation only sees the native suffix after a completed large read', t => {
  const { h, file } = fixture(t);
  const first = user('旧条件是路上四十分钟');
  const current = user('这次查另外一份');
  const previous = [
    first, ...send('advice', '旧建议是八点'),
    user('这张通知给我看一下'), ...read('lookup',long('早已过期的设备读数')),
  ];
  const suffix = [...send('sent', '之前看到了'), ...quiet('done'), current];
  append(h, [...previous, ...suffix]);
  const next = readOnly(h, file);
  assert.deepEqual(next, suffix);
  assert.deepEqual(ask(next), [current.arrival.id]);
  assert.deepEqual(ids(next), ['sent','done']);
  assert(!JSON.stringify(next).includes('旧条件'));
  assert(!JSON.stringify(next).includes('早已过期的设备读数'));
  append(h, read('again',long('最新证据')));
  const later = readOnly(h, file);
  assert.deepEqual(ask(later), [current.arrival.id]);
  assert(!ids(later).includes('lookup'));
  assert(!ids(later).includes('advice'));
  assert.equal(decode(tools(later).at(-1)), long('最新证据'));
});

test('a previous private exchange already outside the window stays outside during a new read', t => {
  const { h, file } = fixture(t);
  const old = user('旧的行程');
  const recent = user('全新的事');
  const separator = user('查一份材料');
  const rows = [
    old, ...send('answered','旧建议'),
    separator, ...read('earlier',long('旧结果')), ...send('done','收到'),
    recent,
  ];
  append(h, rows);
  assert.deepEqual(ask(readOnly(h, file)), [recent.arrival.id]);
  append(h, read('now', long('新结果')));
  const view = readOnly(h, file);
  assert.deepEqual(ask(view), [recent.arrival.id]);
  assert(!ids(view).includes('answered'));
  assert(!ids(view).includes('earlier'));
  assert.equal(decode(tools(view).at(-1)), long('新结果'));
});

test('an account change and an intervening speaker cannot import the previous exchange', t => {
  for (const barrier of ['rebind', 'different sender', 'group', 'notice', 'unverified']) {
    const { h, file } = fixture(t);
    const previous = user('我先前交代的');
    const sent = structuredClone(send('a','原来的回复'));
    if (barrier === 'unverified') sent.at(-1).units = [];
    append(h, [previous, ...sent]);
    const latest = user('新消息');
    if (barrier === 'rebind') {
      h.isolate('1','user:3');
      append(h, [user('换账号了', {place:'user:3', replyTo:'user:3'}), ...read('new', long('新材料'))]);
    } else {
      if (barrier === 'different sender') append(h, [user('不是本人', {}, false)]);
      if (barrier === 'group') append(h, [user('群里的话', {place:'group:7', replyTo:'group:7'})]);
      if (barrier === 'notice') append(h, [user('通知', {place:'', replyTo:''})]);
      append(h, [latest, ...read('new',long('新材料'))]);
    }
    const view = readOnly(h, file);
    assert(!ask(view).includes(previous.arrival.id), barrier);
    assert(!ids(view).includes('a'), barrier);
    assert.equal(decode(tools(view).at(-1)), long('新材料'), barrier);
    if (barrier === 'rebind') {
      h.isolate('1',place);
      assert.deepEqual(h.read(), [previous,...sent]);
    }
  }
});

test('an incomplete or noncompressible result cannot import historical speech', t => {
  for (const mode of ['failed', 'opaque', 'mixed']) {
    const { h, file } = fixture(t);
    const current = user('现在看看');
    const rows = [user('之前'), ...send('early','已交付'), current];
    const one = structuredClone(read('new', mode === 'opaque' ? '甲乙'.repeat(10000) : long('新材料')));
    if (mode === 'failed') one.at(-1).returns[0].isError = true;
    if (mode === 'mixed') one.at(-1).returns[0].content.push(text('第二条附件'));
    append(h, [...rows, ...one]);
    const view = readOnly(h, file);
    assert.deepEqual(ask(view), [current.arrival.id], mode);
    assert.deepEqual(ids(view), ['new'], mode);
    assert.deepEqual(view[0], current);
  }
});

test('a short read or a new utterance does not reopen an expired interval', t => {
  const { h, file } = fixture(t);
  const old = user('历史安排');
  const recent = user('新的交代');
  const light = read('short', '几行正文');
  const rows = [old, ...send('asked','历史建议'), recent, ...light];
  append(h, rows);
  assert.deepEqual(readOnly(h, file), rows);
  const tail = [recent, ...light];
  assert.deepEqual(h.read(bytes(tail)), tail);
  assert.deepEqual(h.read(bytes(tail) + bytes(rows[1]) + 2), tail);
});

test('a new large result cannot pull a partially confirmed send into the restored prefix', t => {
  for (const mode of ['missing', 'wrong text', 'wrong target', 'partial', 'malformed']) {
    const { h, file } = fixture(t);
    const old = structuredClone(user('第一件事'));
    const sent = structuredClone(send('a','确认第一条','确认第二条'));
    if (mode === 'missing') sent.splice(2, 1);
    if (mode === 'wrong text') sent[2].arrival.content[0].text = '改过的文字';
    if (mode === 'wrong target') sent[0].actions[0].arguments = JSON.stringify({to:'user:9',bubbles:['确认第一条','确认第二条']});
    if (mode === 'partial') sent.at(-1).units = [];
    if (mode === 'malformed') old.arrival.content[0].text = {words:'已损坏的记录'};
    const latest = user('本轮消息');
    append(h, [old,...sent,latest,...read('new',long('当下读数'))]);
    const view = readOnly(h,file);
    assert.deepEqual(ask(view), [latest.arrival.id], mode);
    assert.deepEqual(ids(view), ['new'], mode);
  }
});

test('one compressed result does not validate another excerpt in the same turn', t => {
  const { h, file } = fixture(t);
  const latest = user('两份资料一起看');
  append(h, [user('之前'),...send('old','早先交付'), latest,
    ...read('packed',long('第一份')), ...read('clipped','甲乙'.repeat(10000)),
  ]);
  const view = readOnly(h,file);
  assert.deepEqual(ask(view),[latest.arrival.id]);
  assert.deepEqual(ids(view),['packed','clipped']);
  const [first, second] = tools(view);
  assert.equal(decode(first), long('第一份'));
  assert.match(second.content[0].text,/后文省略/);
});

test('a changed speaker at the current input cannot see earlier confirmed private dialogue', t => {
  const { h, file } = fixture(t);
  const latest = user('另一个人的来话',{},false);
  append(h, [user('此前的私聊'), ...send('a','此前的答复'), latest, ...read('r',long('当前读数'))]);
  const view = readOnly(h,file);
  assert.deepEqual(ask(view),[latest.arrival.id]);
  assert.deepEqual(ids(view),['r']);
  assert.equal(decode(tools(view)[0]),long('当前读数'));
});
