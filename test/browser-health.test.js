import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { setImmediate as turn } from 'node:timers/promises';
import { createCdpBrowser } from '../src/computer/browser-cdp.js';

const page = targetId => ({ type: 'page', targetId, title: 'private-title', url: 'https://private.invalid/' });
const inventory = (...names) => ({ targetInfos: names.map(page) });
const report = (total, responding, crashed, unknown) => ({ total, responding, crashed, unknown });
const epoch = 'c96052d0-a7db-4a64-b722-b3df99338102';
const endpoint = 'ws://127.0.0.1:18080/cdp/devtools/browser/' + epoch;

function fixture(options = {}) {
  const socket = Object.assign(new EventEmitter(), {
    readyState: 1, sent: [], closed: 0,
    send(raw) { this.sent.push(JSON.parse(raw)); },
    terminate() { this.closed++; this.readyState = 3; this.emit('close'); },
  });
  const backend = createCdpBrowser({
    endpoint: async () => ({ url: 'memory' }),
    connectSocket: async () => socket,
    load: () => assert.fail('health must not open a Playwright session'),
    ...options,
  });
  const emit = packet => socket.emit('message', JSON.stringify(packet));
  const cmd = (method, sessionId) => socket.sent.find(m => m.method === method && m.sessionId === sessionId);
  const reply = (request, result, error) => emit({ id: request.id, sessionId: request.sessionId, result, error });
  const list = result => reply(cmd('Target.getTargets'), result);
  const attach = targetId => {
    const request = socket.sent.find(m => m.method === 'Target.attachToTarget' && m.params.targetId === targetId);
    reply(request, { sessionId: targetId });
  };
  const event = (sessionId, method) => emit({ sessionId, method, params: {} });
  return { backend, socket, emit, cmd, reply, list, attach, event };
}

test('one isolated inventory counts only renderer replies and native crashes', async () => {
  const f = fixture({ endpoint: async () => ({ url: endpoint, headers: { key: 'private' } }) });
  const result = f.backend.health();
  await turn();
  assert.deepEqual(f.socket.sent.map(m => m.method), ['Target.getTargets']);
  f.list({ targetInfos: [...inventory('a', 'b', 'c').targetInfos, { type: 'service_worker', targetId: 'worker' }] });
  for (const name of ['a', 'b', 'c']) f.attach(name);
  f.reply(f.cmd('Inspector.enable', 'a'), {});
  f.reply(f.cmd('Runtime.getIsolateId', 'a'), { id: 'isolate-a' });
  f.event('b', 'Inspector.targetCrashed');
  f.reply(f.cmd('Runtime.getIsolateId', 'b'), { id: 'late' });
  f.reply(f.cmd('Inspector.enable', 'c'), {});
  f.reply(f.cmd('Runtime.getIsolateId', 'c'), {}, { message: 'private' });
  const counts = await result;
  assert.deepEqual(counts, report(3, 1, 1, 1));
  assert.deepEqual(counts.targets, new Map([['a', 'responding'], ['b', 'crashed'], ['c', 'unknown']]));
  assert.equal(counts.epoch, epoch);
  assert.deepEqual({ ...counts }, report(3, 1, 1, 1));
  assert.equal(JSON.stringify(counts), JSON.stringify(report(3, 1, 1, 1)));
  assert.deepEqual(structuredClone(counts), report(3, 1, 1, 1));
  for (const key of ['targets', 'epoch']) assert.equal(Object.getOwnPropertyDescriptor(counts, key).enumerable, false);
  assert.equal(f.socket.closed, 1);
  assert.deepEqual([...new Set(f.socket.sent.map(m => m.method))],
    ['Target.getTargets', 'Target.attachToTarget', 'Inspector.enable', 'Runtime.getIsolateId']);
  assert.doesNotMatch(JSON.stringify(f.socket.sent), /private|worker|title|url/);
  assert.equal(f.socket.listenerCount('message'), 0);
});

test('a control address, inspector acknowledgement or mismatched session is insufficient', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture();
  const result = f.backend.health();
  await turn();
  f.list(inventory('a', 'b', 'c'));
  f.attach('a');
  f.attach('b');
  f.reply(f.cmd('Inspector.enable', 'a'), {});
  f.emit({ id: f.cmd('Runtime.getIsolateId', 'a').id, sessionId: 'b', result: { id: 'wrong-session' } });
  f.event('not-ours', 'Inspector.targetCrashed');
  f.reply(f.cmd('Runtime.getIsolateId', 'b'), { id: ' ' });
  t.mock.timers.tick(3000);
  const counts = await result;
  assert.deepEqual(counts, report(3, 0, 0, 3));
  assert.deepEqual(counts.targets, new Map([['a', 'unknown'], ['b', 'unknown'], ['c', 'unknown']]));
  assert.equal(counts.epoch, undefined);
  assert.equal(f.socket.closed, 1);
});

test('changed and detached pages lose old evidence; a broken transport leaves unknowns', async () => {
  const f = fixture();
  const result = f.backend.health();
  await turn();
  f.list(inventory('a', 'b', 'c', 'd', 'e'));
  for (const name of ['a', 'b', 'c', 'd']) f.attach(name);
  f.reply(f.cmd('Runtime.getIsolateId', 'a'), { id: 'isolate-a' });
  f.reply(f.cmd('Runtime.getIsolateId', 'b'), { id: 'isolate-b' });
  f.emit({ method: 'Target.detachedFromTarget', params: { sessionId: 'b' } });
  f.event('c', 'Inspector.targetCrashed');
  f.event('c', 'Inspector.targetReloadedAfterCrash');
  f.event('d', 'Inspector.targetCrashed');
  f.socket.emit('close');
  const counts = await result;
  assert.deepEqual(counts, report(5, 1, 1, 3));
  assert.deepEqual(counts.targets, new Map([
    ['a', 'responding'], ['b', 'unknown'], ['c', 'unknown'], ['d', 'crashed'], ['e', 'unknown'],
  ]));
  assert.equal(f.socket.closed, 1);
});

test('only an explicit empty inventory can return zero', async () => {
  for (const evidence of [null, {}, { targetInfos: null }, { targetInfos: [{}] }, { targetInfos: [page(7)] },
    inventory('a', 'a'), inventory('a', ' '), { targetInfos: [page('a'), { type: 'worker', targetId: 'a' }] }]) {
    const f = fixture();
    const result = f.backend.health();
    await turn();
    if (evidence) f.list(evidence);
    else f.socket.emit('error', Error('private'));
    await assert.rejects(result, { code: 'DOT_BROWSER_CONNECT' });
    assert.equal(f.socket.closed, 1);
  }
  const f = fixture();
  const result = f.backend.health();
  await turn();
  f.list(inventory());
  const counts = await result;
  assert.deepEqual(counts, report(0, 0, 0, 0));
  assert.deepEqual(counts.targets, new Map());
  assert.equal(f.socket.closed, 1);
});

test('a duplicate session cannot establish either page, even with a late crash event', async () => {
  const f = fixture();
  const result = f.backend.health();
  await turn();
  f.list(inventory('one', 'two'));
  f.attach('one');
  f.reply(f.cmd('Runtime.getIsolateId', 'one'), { id: 'earlier' });
  const second = f.socket.sent.find(m => m.params.targetId === 'two');
  f.reply(second, { sessionId: 'one' });
  f.event('one', 'Inspector.targetCrashed');
  const counts = await result;
  assert.deepEqual(counts, report(2, 0, 0, 2));
  assert.deepEqual(counts.targets, new Map([['one', 'unknown'], ['two', 'unknown']]));
  assert.equal(f.socket.closed, 1);
});

test('only a consistent browser WebSocket UUID establishes an instance', async () => {
  const other = endpoint.replace(epoch, '8f75d24e-3041-4501-a786-b75896d5ec93');
  for (const [url, socketUrl, expected] of [
    [endpoint, endpoint, epoch], [endpoint.replace('/cdp/', '/').toUpperCase(), undefined, epoch],
    [other, undefined, other.split('/').at(-1)], [endpoint, other],
    [endpoint, 'ws://localhost/'], [endpoint.replace('/browser/', '/page/')],
    [endpoint + '?private=key'], [endpoint + '#fragment'], [endpoint + '/'],
    [endpoint.replace('ws:', 'http:')], [endpoint.replace(epoch, 'opaque')],
    [endpoint.replace(epoch, '00000000-0000-0000-0000-000000000000')],
    [endpoint.replace('127.0.0.1', 'secret@localhost')], ['memory'],
  ]) {
    const f = fixture({ endpoint: async () => ({ url }) });
    f.socket.url = socketUrl;
    const result = f.backend.health();
    await turn();
    f.list(inventory());
    assert.equal((await result).epoch, expected);
  }
});

test('a missing inventory and an unsolicited child-session inventory cannot claim zero', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture();
  const result = f.backend.health();
  await turn();
  f.emit({ id: f.cmd('Target.getTargets').id, sessionId: 'child', result: inventory() });
  t.mock.timers.tick(3000);
  await assert.rejects(result, { code: 'DOT_BROWSER_CONNECT' });
  assert.equal(f.socket.closed, 1);
});

test('cancellation revokes an in-flight snapshot and a late socket', async () => {
  for (const phase of ['opening', 'attached']) {
    const opening = Promise.withResolvers();
    const f = fixture(phase === 'opening' ? { connectSocket: () => opening.promise } : {});
    const controller = new AbortController();
    const result = f.backend.health(undefined, controller.signal);
    await turn();
    if (phase === 'attached') { f.list(inventory('a')); f.attach('a'); }
    controller.abort();
    await assert.rejects(result, { name: 'AbortError' });
    opening.resolve(f.socket);
    await turn();
    assert.equal(f.socket.closed, 1);
    assert.equal(f.socket.listenerCount('message'), 0);
  }
});

test('lost authority stops before sending further probes and cannot report stale totals', async () => {
  const f = fixture();
  let valid = true;
  const result = f.backend.health(() => {
    if (!valid) throw Object.assign(Error('stale'), { code: 'DOT_STALE' });
  });
  await turn();
  f.list(inventory('a'));
  valid = false;
  f.attach('a');
  await assert.rejects(result, { code: 'DOT_STALE' });
  assert.equal(f.socket.closed, 1);
  assert.equal(f.socket.sent.length, 2);
});

test('an endpoint failure is sanitized and never attempts a second connection', async () => {
  let attempts = 0;
  const f = fixture({ endpoint: async () => { attempts++; throw Error('private-token'); } });
  await assert.rejects(f.backend.health(), error => error.code === 'DOT_BROWSER_CONNECT' && !error.message.includes('private'));
  assert.equal(attempts, 1);
  assert.equal(f.socket.sent.length, 0);
});
