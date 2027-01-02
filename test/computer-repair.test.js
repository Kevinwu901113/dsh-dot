import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { apply, ensureServices, recoverBrowser } from '../src/computer/vm.js';
import { KEY_HEADER } from '../src/computer/key.js';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ticket = 'stopped:' + 'a'.repeat(64);

function guest(...answers) {
  const calls = [];
  return {
    calls,
    async rootShell(script) {
      calls.push(script);
      const answer = answers.shift();
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
}

test('an occupied or unverified browser never receives a mutating recovery command', async () => {
  for (const answer of ['occupied', 'unknown', '', 'stopped\nunknown', new Error('process table unavailable')]) {
    const backend = guest(answer);
    assert.equal(await recoverBrowser(backend), false);
    assert.equal(backend.calls.length, 1);
    assert.doesNotMatch(backend.calls[0], /\.unlink\(|\['start'|restart |\bkill\b/);
  }
});

test('only a confirmed stop permits start, with a fresh guest check before touching locks', async () => {
  for (const answer of ['started', '', new Error('browser appeared')]) {
    const backend = guest(ticket, answer);
    assert.equal(await recoverBrowser(backend), answer === 'started');
    assert.equal(backend.calls.length, 2);
    const [probe, repair] = backend.calls;
    const check = probe.split("print('stopped:")[0];
    assert.ok(repair.startsWith(check));
    assert.match(check, /not stopped\('agent-browser'\)/);
    assert.match(check, /'SingletonSocket'/);
    assert.match(check, /rows\('unix'\)/);
    assert.match(check, /'cmdline'/);
    assert.match(repair, /if not idle\(\) or identity\(lock\) != original:[\s\S]*lock\.unlink\(\)/);
    assert.match(repair, /launch\('agent-browser'\)/);
    assert.match(repair, /snapshot\(\) != expected/);
    assert.doesNotMatch(repair, /restart|Singleton\*|\bkill\b|\bqq\b|terminal/i);
  }
});

test('power loss or a superseded boot revokes permission to repair', async () => {
  const backend = guest(ticket);
  let checks = 0;
  assert.equal(await recoverBrowser(backend, () => ++checks === 1), false);
  assert.equal(backend.calls.length, 1);
});

test('a missing CDP endpoint alone cannot restart a healthy guest or block its shell', async t => {
  let cdp = false;
  let fallback = false;
  const backend = guest('', 'occupied');
  const computer = {
    baseUrl: 'http://127.0.0.1:1',
    authHeaders: () => ({ [KEY_HEADER]: 'fixture' }),
    backend,
  };
  t.mock.method(http, 'get', (url, { headers }, receive) => {
    const statusCode = headers.host ? 404 : !headers[KEY_HEADER] ? 401
      : url.endsWith('/cdp/json/version') && !cdp ? 503 : 200;
    receive({ statusCode, resume() {} });
    return { on() {} };
  });
  t.mock.method(globalThis, 'fetch', async url => ({
    ok: fallback && url.endsWith('/v1/browser/info'),
    json: async () => ({ cdp_url: 'ws://127.0.0.1:9222/devtools/browser/fixture' }),
  }));
  let now = 0;
  t.mock.method(Date, 'now', () => now += 31_000);
  t.mock.method(globalThis, 'setTimeout', fn => queueMicrotask(fn));
  const logger = { warn() {}, error() {} };
  assert.equal(await ensureServices({ readyTimeoutMs: 3000 }, computer, logger), false);
  assert.equal(computer.unsafe, undefined);
  assert.equal(backend.calls.filter(script => script.includes('agent-browser')).length, 1);
  assert.doesNotMatch(backend.calls.at(-1), /\.unlink\(|\['start'|restart/);
  fallback = true;
  assert.equal(await ensureServices({ readyTimeoutMs: 3000 }, computer, logger), true);
  cdp = true;
  assert.equal(await ensureServices({ readyTimeoutMs: 3000 }, computer, logger), true);
  assert.equal(backend.calls.filter(script => script.includes('agent-browser')).length, 1);
});

function machine(t, { cdp, gateway }) {
  const home = mkdtempSync(join(tmpdir(), 'dot-browser-repair-'));
  const old = process.env.DSH_HOME;
  const oldHome = process.env.HOME;
  process.env.DSH_HOME = home;
  process.env.HOME = home;
  mkdirSync(join(home, 'new'));
  t.after(() => {
    if (old === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = old;
    if (oldHome === undefined) delete process.env.HOME;
    else process.env.HOME = oldHome;
    rmSync(home, { recursive: true, force: true });
  });
  t.mock.method(http, 'get', (url, { headers }, reply) => {
    const respond = statusCode => reply({ statusCode, resume() {} });
    if (headers.host) respond(404);
    else if (!headers[KEY_HEADER]) respond(401);
    else if (url.endsWith('/cdp/json/version')) cdp(respond);
    else if (gateway) gateway(respond);
    else respond(200);
    return { on() {} };
  });
  const fetch = t.mock.method(globalThis, 'fetch', async () => ({ ok: false }));
  const ctx = { logger: () => ({}), provide(name, value) { this[name] = value; } };
  const backend = {
    kind: 'fixture', ensure: async () => ({ fresh: true }), remount: async () => {},
    rootShell: async () => 'occupied', stop: async () => {},
  };
  apply(ctx, { apiKey: 'fixture', autoShare: true, mounts: [join(home, 'shared')] }, { backend });
  return { computer: ctx.dshComputer, fetch, extra: join(home, 'new') };
}

const turn = () => new Promise(resolve => setImmediate(resolve));

test('gateway and live view remain ready when CDP discovery fails, and look can still probe', async t => {
  let now = 0;
  t.mock.method(Date, 'now', () => now += 31_000);
  t.mock.method(globalThis, 'setTimeout', fn => queueMicrotask(fn));
  const { computer, fetch } = machine(t, { cdp: reply => reply(503) });
  await turn();
  assert.equal(computer.status().state, 'ready');
  assert.equal(computer.status().browserReady, false);
  const calls = fetch.mock.callCount();
  assert.equal((await computer.browser.run('browser_look', {})).error, true);
  assert.equal(fetch.mock.callCount(), calls + 2);
  assert.equal(computer.status().state, 'ready');
});

test('a delayed startup probe cannot overwrite a subsequent remount or power-off', async t => {
  const delayed = [];
  const { computer, extra } = machine(t, { cdp: reply => delayed.push(reply) });
  await turn();
  assert.equal(delayed.length, 1);
  await computer.ensureShared(extra);
  await turn();
  assert.equal(delayed.length, 2);
  delayed[1](200);
  await turn();
  assert.equal(computer.status().browserReady, true);
  delayed[0](503);
  await turn();
  assert.equal(computer.status().browserReady, true);
  await computer.power(false);
  await computer.power(true);
  await turn();
  assert.equal(delayed.length, 3);
  await computer.power(false);
  delayed[2](200);
  await turn();
  assert.equal(computer.status().state, 'off');
  assert.equal(computer.status().browserReady, false);
  assert.equal(computer.servicesReady, false);
});

test('a stale gateway probe cannot supersede the current keys or open the relay', async t => {
  let previous;
  const { computer, extra } = machine(t, {
    gateway: reply => { if (!previous) previous = reply; else reply(200); },
    cdp: reply => reply(200),
  });
  await turn();
  await computer.ensureShared(extra);
  await turn();
  previous(503);
  await turn();
  assert.equal(computer.status().state, 'ready');
  assert.equal(computer.status().gatewayOpen, false);
  assert.equal(computer.status().portRelayOpen, false);
  assert.equal(computer.status().browserReady, true);
  assert.equal((await computer.browser.run('browser_look', {})).error, true);
  assert.equal(computer.status().browserReady, false);
  assert.equal(computer.status().state, 'ready');
});
