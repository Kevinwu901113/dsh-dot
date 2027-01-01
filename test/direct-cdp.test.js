import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { connectPages } from '../src/computer/browser-cdp.js';

const settle = 40;
const timeout = 900;
const detach = 'Target.detachFromTarget';

class Socket extends EventEmitter {
  readyState = 1;
  sent = [];
  terminated = 0;

  send(text) {
    assert.equal(typeof text, 'string');
    assert.equal(this.readyState, 1);
    this.sent.push(JSON.parse(text));
  }

  receive(message) {
    this.emit('message', Buffer.from(JSON.stringify(message)));
  }

  terminate() {
    this.terminated++;
    this.readyState = 3;
    this.emit('close');
  }

  get detaches() {
    return this.sent.filter(m => m.method === detach);
  }
}

// This fake only drives the transport contract. No browser or network is used.
function setup(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const socket = new Socket();
  const browser = {};
  const received = [];
  let transport, resolve, reject, id = 0;
  const chromium = {
    connectOverCDP(connection, options) {
      assert.deepEqual(options, { noDefaults: true, timeout });
      transport = connection;
      transport.onmessage = message => received.push(message);
      return new Promise((yes, no) => { resolve = yes; reject = no; });
    },
  };
  const result = connectPages(socket, chromium, { timeout, settle });
  const tick = ms => t.mock.timers.tick(ms);
  const send = (method, sessionId, params = {}) => {
    const packet = { id: ++id, method, params, ...(sessionId && { sessionId }) };
    transport.send(packet);
    assert.deepEqual(socket.sent.at(-1), packet);
    return packet;
  };
  const reply = ({ id, sessionId }, result = {}) => {
    const packet = { id, result, ...(sessionId && { sessionId }) };
    socket.receive(packet);
    return packet;
  };
  const attach = (sessionId, { type = 'page', waitingForDebugger = false, parent } = {}) => {
    const packet = {
      method: 'Target.attachedToTarget',
      ...(parent && { sessionId: parent }),
      params: {
        sessionId, waitingForDebugger,
        targetInfo: {
          targetId: 'target-' + sessionId, type, title: '', url: 'about:blank',
          attached: true, canAccessOpener: false, browserContextId: 'context',
        },
      },
    };
    socket.receive(packet);
    return packet;
  };
  const detached = sessionId => {
    const packet = { method: 'Target.detachedFromTarget', params: { sessionId, targetId: 'target-' + sessionId } };
    socket.receive(packet);
    return packet;
  };
  const probe = session => [send('Page.enable', session), send('Page.getFrameTree', session)];
  const auto = send('Target.setAutoAttach', undefined, { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
  return { socket, received, result, auto, send, reply, attach, detached, probe, tick,
    finish: () => resolve(browser), reject, browser };
}

test('healthy pages and normal CDP events pass through in order', async t => {
  const c = setup(t);
  const attached = c.attach('ok');
  const [enable, tree] = c.probe('ok');
  const root = c.reply(c.auto);
  const event = { sessionId: 'ok', method: 'Page.loadEventFired', params: { timestamp: 1 } };
  c.socket.receive(event);
  const ready = c.reply(tree, { frameTree: { frame: { id: 'main' } } });
  const enabled = c.reply(enable);
  c.tick(settle);
  assert.deepEqual(c.received, [attached, root, event, ready, enabled]);
  assert.deepEqual(c.socket.detaches, []);
  c.finish();
  assert.deepEqual(await c.result, { browser: c.browser, unavailableTabs: 0 });
  const later = c.attach('later');
  assert.deepEqual(c.received.at(-1), later);
  assert.equal(c.socket.terminated, 0);
});

test('only silent initial pages are detached once, by session, with distinct private ids', async t => {
  const c = setup(t);
  c.attach('a');
  c.attach('b');
  c.attach('ok');
  const a = c.probe('a');
  c.probe('b');
  const ok = c.probe('ok');
  c.reply(c.auto);
  ok.forEach(command => c.reply(command));
  c.tick(settle - 1);
  assert.deepEqual(c.socket.detaches, []);
  c.tick(1);
  const requests = c.socket.detaches;
  assert.equal(requests.length, 2);
  assert.deepEqual(requests.map(m => m.params.sessionId).sort(), ['a', 'b']);
  assert.equal(new Set(requests.map(m => m.id)).size, 2);
  for (const request of requests) {
    assert.ok(Number.isInteger(request.id) && request.id < 0);
    assert.equal(request.sessionId, undefined);
  }
  // A raw detach acknowledgement belongs to the bridge. Only Chrome's
  // actual detached event can release Playwright's pending page session.
  const count = c.received.length;
  c.reply(requests[0]);
  assert.equal(c.received.length, count);
  const event = c.detached('a');
  const late = c.reply(a[0]);
  const other = c.detached('b');
  c.reply(requests[1]);
  assert.deepEqual(c.received.slice(count), [event, late, other]);
  c.tick(settle);
  assert.equal(c.socket.detaches.length, 2);
  c.finish();
  assert.deepEqual(await c.result, { browser: c.browser, unavailableTabs: 2 });
  assert.equal(c.socket.terminated, 0);
});

test('one response, even a protocol error, rules out a completely silent page', async t => {
  const c = setup(t);
  for (const session of ['enabled', 'framed', 'failed', 'incomplete', 'gone']) c.attach(session);
  const [enable] = c.probe('enabled');
  const [, tree] = c.probe('framed');
  const [failed] = c.probe('failed');
  c.send('Page.enable', 'incomplete');
  c.probe('gone');
  c.reply(c.auto);
  const lost = c.detached('gone');
  const error = { sessionId: 'failed', id: failed.id, error: { code: -32000, message: 'failed' } };
  c.socket.receive(error);
  c.tick(settle - 1);
  const a = c.reply(enable);
  const b = c.reply(tree);
  c.tick(1);
  assert.deepEqual(c.received.slice(-4), [lost, error, a, b]);
  assert.deepEqual(c.socket.detaches, []);
  c.finish();
  assert.deepEqual(await c.result, { browser: c.browser, unavailableTabs: 0 });
});

test('debugger-paused, non-page, nested and late targets are outside the initial cohort', async t => {
  const c = setup(t);
  const events = [
    c.attach('paused', { waitingForDebugger: true }),
    c.attach('worker', { type: 'service_worker' }),
    c.attach('child', { parent: 'some-parent' }),
  ];
  const nested = c.send('Target.setAutoAttach', 'child');
  c.reply(nested);
  events.push(c.attach('initial'));
  c.reply(c.auto);
  events.push(c.attach('late'));
  for (const event of events) c.probe(event.params.sessionId);
  c.tick(settle);
  assert.deepEqual(c.received.filter(m => m.method === 'Target.attachedToTarget'), events);
  assert.deepEqual(c.socket.detaches.map(m => m.params.sessionId), ['initial']);
  c.detached('initial');
  c.reply(c.socket.detaches[0]);
  c.finish();
  assert.deepEqual(await c.result, { browser: c.browser, unavailableTabs: 1 });
});

test('successful connection cancels pending checks but leaves the transport live', async t => {
  const c = setup(t);
  c.attach('old');
  c.probe('old');
  c.reply(c.auto);
  c.finish();
  assert.deepEqual(await c.result, { browser: c.browser, unavailableTabs: 0 });
  c.tick(settle * 2);
  assert.deepEqual(c.socket.detaches, []);
  assert.equal(c.socket.terminated, 0);
  const event = c.detached('old');
  assert.deepEqual(c.received.at(-1), event);
});

test('a rejected connection terminates the socket and cancels all delayed actions', async t => {
  const c = setup(t);
  c.attach('pending');
  c.probe('pending');
  c.reply(c.auto);
  c.reject(new Error('connect failed'));
  await assert.rejects(c.result);
  assert.equal(c.socket.terminated, 1);
  c.tick(settle * 2);
  assert.deepEqual(c.socket.detaches, []);
});

test('a detach acknowledgement alone cannot substitute for the native event', async t => {
  const c = setup(t);
  c.attach('stalled');
  c.probe('stalled');
  c.reply(c.auto);
  c.tick(settle);
  assert.equal(c.socket.detaches.length, 1);
  c.reply(c.socket.detaches[0]);
  c.finish();
  await assert.rejects(c.result);
  assert.equal(c.socket.terminated, 1);
  assert.equal(c.received.some(m => m.method === 'Target.detachedFromTarget'), false);
});

test('an unsuccessful root auto-attach does not start the release timer', async t => {
  const c = setup(t);
  c.attach('initial');
  c.probe('initial');
  const error = { id: c.auto.id, error: { code: -32000, message: 'root failed' } };
  c.socket.receive(error);
  c.tick(settle * 2);
  assert.deepEqual(c.socket.detaches, []);
  assert.deepEqual(c.received.at(-1), error);
  c.reject(new Error('auto-attach failed'));
  await assert.rejects(c.result);
  assert.equal(c.socket.terminated, 1);
});

test('an incomplete cold tab list never redirects a new URL into a surviving page', async () => {
  const { createCdpBrowser } = await import('../src/computer/browser-cdp.js');
  const old = { on() {}, isClosed: () => false, goto: () => assert.fail('existing page replaced') };
  const visited = [];
  const fresh = { on() {}, isClosed: () => false, goto: async url => visited.push(url) };
  let created = 0, released = false;
  const ctx = { on() {}, pages: () => [old], newPage: async () => { created++; return fresh; } };
  const browser = { contexts: () => [ctx], on() {}, isConnected: () => true, close: async () => { released = true; },
    newBrowserCDPSession: async () => ({ on() {}, send: async () => {} }) };
  const backend = createCdpBrowser({
    endpoint: async () => ({ url: 'ws://example.invalid' }),
    load: async () => ({ attach: async () => ({ browser, unavailableTabs: 1 }) }),
  });
  await assert.rejects(backend.open('https://example.invalid/old', () => { throw Error('stale'); }), /stale/);
  assert.equal(created, 0);
  await assert.rejects(backend.read(), /当前页面不可用/);
  await backend.open('https://example.invalid/new');
  assert.equal(created, 1);
  assert.deepEqual(visited, ['https://example.invalid/new']);
  await backend.disconnect();
  assert.equal(released, true);
});
