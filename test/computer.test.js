import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, readFileSync, statSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { computerApiKey, KEY_HEADER } from '../src/computer/key.js';
import { mountComputerView, createTicketStore, LIVE_VIEW_PATH, WEBSOCKIFY_PATH } from '../src/computer/live-view.js';

test('gateway key: generated once per machine, owner-only file, explicit value wins', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dot-key-'));
  const file = join(dir, 'k');
  try {
    const a = computerApiKey('', file);
    assert.match(a, /^[0-9a-f]{48}$/);
    assert.equal(readFileSync(file, 'utf8').trim(), a);
    if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(computerApiKey(undefined, file), a, 'reused');
    assert.equal(computerApiKey('given', file), 'given');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

/** A stand-in for the VM gateway: records what reaches it, insists on the key, echoes on websockify. */
function fakeGateway() {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push({ url: req.url, headers: req.headers });
    if (req.headers[KEY_HEADER.toLowerCase()] !== 'secret') { res.writeHead(401).end('no key'); return; }
    if (req.url.startsWith('/vnc/')) { res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'leak=1' }).end(`<html>${req.url}</html>`); return; }
    res.writeHead(200, { 'content-type': 'application/json' }).end('{"open":true}');
  });
  server.on('upgrade', (req, socket) => {
    seen.push({ url: req.url, headers: req.headers, upgrade: true });
    if (req.headers[KEY_HEADER.toLowerCase()] !== 'secret') { socket.end('HTTP/1.1 401 Unauthorized\r\nconnection: close\r\n\r\n'); return; }
    socket.write('HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\nsec-websocket-accept: x\r\n\r\n');
    socket.on('data', (d) => socket.write(d)); // echo
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ server, port: server.address().port, seen })));
}

/** dsh's web server, reduced to what the relay uses: prefix routes, upgrade routes, an origin. */
function fakeDsh(peer) {
  const routes = [], upgrades = [];
  const server = http.createServer((req, res) => {
    const r = routes.find((x) => req.url === x.path || req.url.startsWith(`${x.path}/`));
    if (!r) { res.writeHead(404).end(); return; }
    r.handler(req, res, peer?.());
  });
  server.on('upgrade', (req, socket, head) => {
    const u = upgrades.find((x) => new URL(req.url, 'http://x').pathname === x.path);
    if (!u) { socket.end('HTTP/1.1 404 Not Found\r\n\r\n'); return; }
    u.handler(req, socket, head, peer?.());
  });
  const webServer = {
    register: (r) => { routes.push(r); return () => routes.splice(routes.indexOf(r), 1); },
    registerUpgrade: (r) => { upgrades.push(r); return () => upgrades.splice(upgrades.indexOf(r), 1); },
    getOrigin: () => `http://127.0.0.1:${server.address().port}`,
  };
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ server, port: server.address().port, webServer })));
}

const shut = (...servers) => { for (const s of servers) { s.closeAllConnections?.(); s.close(); } };

const owner = { requestRejection: (req) => (/\bdsh=owner\b/.test(String(req.headers.cookie ?? '')) ? undefined : 401) };

function get(port, path, headers = {}) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path, headers }, (res) => {
      let body = ''; res.on('data', (d) => (body += d)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    }).on('error', reject);
  });
}

test('computer live view: only the signed-in owner reaches the relay, and only the desktop paths', async () => {
  const gw = await fakeGateway();
  const dsh = await fakeDsh();
  const view = mountComputerView({ webServer: dsh.webServer, connection: owner, gateway: { host: '127.0.0.1', port: gw.port }, key: () => 'secret', status: () => ({ state: 'ready' }), logger: {} });
  try {
    // No dsh login → 401, nothing reaches the gateway. Forwarded headers change nothing.
    assert.equal((await get(dsh.port, `${LIVE_VIEW_PATH}/vnc/index.html`)).status, 401);
    assert.equal((await get(dsh.port, `${LIVE_VIEW_PATH}/vnc/index.html`, { 'x-forwarded-host': '127.0.0.1', 'x-forwarded-for': '127.0.0.1' })).status, 401);
    assert.equal(gw.seen.length, 0);
    // The owner gets the page; the gateway saw the key and not the dsh cookie; the gateway's cookie is not relayed.
    const page = await get(dsh.port, `${LIVE_VIEW_PATH}/vnc/index.html?autoconnect=true`, { cookie: 'dsh=owner' });
    assert.equal(page.status, 200);
    assert.equal(page.body, '<html>/vnc/index.html?autoconnect=true</html>');
    assert.equal(page.headers['set-cookie'], undefined);
    assert.equal(gw.seen[0].headers[KEY_HEADER.toLowerCase()], 'secret');
    assert.equal(gw.seen[0].headers.cookie, undefined);
    // Status for the tab; the gateway's API is not reachable through the relay.
    assert.deepEqual(JSON.parse((await get(dsh.port, `${LIVE_VIEW_PATH}/status`, { cookie: 'dsh=owner' })).body), { state: 'ready' });
    assert.equal((await get(dsh.port, `${LIVE_VIEW_PATH}/v1/sandbox`, { cookie: 'dsh=owner' })).status, 404);
    assert.equal((await get(dsh.port, `${LIVE_VIEW_PATH}/mcp`, { cookie: 'dsh=owner' })).status, 404);
    assert.equal(gw.seen.length, 1);
    // The bare path is a page that sends the owner on to noVNC with dsh's real host/port and a socket ticket.
    const entry = await get(dsh.port, `${LIVE_VIEW_PATH}/`, { cookie: 'dsh=owner' });
    assert.equal(entry.status, 200);
    assert.match(entry.body, new RegExp(`host=127\\.0\\.0\\.1&port=${dsh.port}&encrypt=false&path=dsh-dot%2Fcomputer%2Fwebsockify%3Ft%3D[0-9a-f]{48}`));
    assert.equal((await get(dsh.port, `${LIVE_VIEW_PATH}/`)).status, 401, 'no ticket without login');
  } finally { view.close(); shut(dsh.server, gw.server); }
});

function upgrade(port, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-key': 'abc', 'sec-websocket-version': '13', ...headers } });
    req.on('upgrade', (res, socket, head) => resolve({ status: res.statusCode, socket, head }));
    req.on('response', (res) => { res.resume(); resolve({ status: res.statusCode }); });
    req.on('error', reject);
    req.end();
  });
}

test('computer live view: the VNC socket is relayed for the owner with the key, refused otherwise', async () => {
  const gw = await fakeGateway();
  const dsh = await fakeDsh();
  const view = mountComputerView({ webServer: dsh.webServer, connection: owner, gateway: { host: '127.0.0.1', port: gw.port }, key: () => 'secret', status: () => ({}), logger: {} });
  try {
    assert.equal((await upgrade(dsh.port, WEBSOCKIFY_PATH)).status, 401);
    assert.equal(gw.seen.length, 0);
    const ok = await upgrade(dsh.port, WEBSOCKIFY_PATH, { cookie: 'dsh=owner' });
    assert.equal(ok.status, 101);
    assert.equal(gw.seen[0].url, '/websockify');
    assert.equal(gw.seen[0].headers[KEY_HEADER.toLowerCase()], 'secret');
    assert.equal(gw.seen[0].headers.cookie, undefined);
    const echoed = await new Promise((r) => { ok.socket.once('data', (d) => r(String(d))); ok.socket.write('ping'); });
    assert.equal(echoed, 'ping');
    ok.socket.destroy();
    // A ticket from an admitted page load opens the socket without a cookie (the desktop app's case) — once.
    const page = await get(dsh.port, `${LIVE_VIEW_PATH}/`, { cookie: 'dsh=owner' });
    const t = /%3Ft%3D([0-9a-f]{48})/.exec(page.body)[1];
    const byTicket = await upgrade(dsh.port, `${WEBSOCKIFY_PATH}?t=${t}`);
    assert.equal(byTicket.status, 101);
    byTicket.socket.destroy();
    assert.equal((await upgrade(dsh.port, `${WEBSOCKIFY_PATH}?t=${t}`)).status, 401, 'single use');
    assert.equal((await upgrade(dsh.port, `${WEBSOCKIFY_PATH}?t=${'0'.repeat(48)}`)).status, 401, 'unknown ticket');
  } finally { view.close(); shut(dsh.server, gw.server); }
});

test('dsh 0.3: the same owner Peer is required for the computer page and WebSocket, without a URL ticket', async () => {
  const gw = await fakeGateway();
  let peer = { principal: { kind: 'owner' } };
  const dsh = await fakeDsh(() => peer);
  const view = mountComputerView({ webServer: dsh.webServer, connection: {}, gateway: { host: '127.0.0.1', port: gw.port }, key: () => 'secret' });
  try {
    const page = await get(dsh.port, LIVE_VIEW_PATH + '/');
    assert.equal(page.status, 200);
    assert.doesNotMatch(page.body, /websockify%3F/);
    const ok = await upgrade(dsh.port, WEBSOCKIFY_PATH);
    assert.equal(ok.status, 101);
    ok.socket.destroy();
    peer = { principal: { kind: 'guest' } };
    assert.equal((await get(dsh.port, LIVE_VIEW_PATH + '/status')).status, 403);
    assert.equal((await upgrade(dsh.port, WEBSOCKIFY_PATH + '?t=invalid')).status, 403);
    peer = undefined;
    assert.notEqual((await upgrade(dsh.port, WEBSOCKIFY_PATH)).status, 101);
    assert.equal(gw.seen.length, 1);
  } finally { view.close(); shut(dsh.server, gw.server); }
});

test('computer live view: close() releases routes and open sockets', async () => {
  const gw = await fakeGateway();
  const dsh = await fakeDsh();
  const view = mountComputerView({ webServer: dsh.webServer, connection: owner, gateway: { host: '127.0.0.1', port: gw.port }, key: () => 'secret', status: () => ({}), logger: {} });
  const ok = await upgrade(dsh.port, WEBSOCKIFY_PATH, { cookie: 'dsh=owner' });
  assert.equal(ok.status, 101);
  const closed = new Promise((r) => ok.socket.on('close', r));
  view.close();
  await closed;
  assert.equal((await get(dsh.port, `${LIVE_VIEW_PATH}/status`, { cookie: 'dsh=owner' })).status, 404);
  shut(dsh.server, gw.server);
});

/** A gateway stand-in with switchable behaviour: keyed or open, relay closed or open. */
function gatewayLike({ keyed, relayClosed }) {
  const server = http.createServer((req, res) => {
    const host = String(req.headers.host ?? '');
    if (/^\d+-/.test(host)) { res.writeHead(relayClosed ? 404 : 502).end(); return; }
    if (keyed && req.headers[KEY_HEADER.toLowerCase()] !== 'secret') { res.writeHead(401).end(); return; }
    res.writeHead(200).end('ok');
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ server, port: server.address().port })));
}

async function fakeComputer(gw) {
  const { ensureServices } = await import('../src/computer/vm.js');
  const shells = [];
  const computer = { baseUrl: `http://127.0.0.1:${gw.port}`, authHeaders: () => ({ [KEY_HEADER]: 'secret' }), backend: { rootShell: async (s) => { shells.push(s); return ''; }, restartServices: async () => {} } };
  const logger = { info() {}, warn() {}, error() {}, debug() {} };
  return { run: () => ensureServices({ readyTimeoutMs: 3000 }, computer, logger), computer, shells };
}

test('ensureServices: a keyed gateway with the relay closed becomes ready', async () => {
  const gw = await gatewayLike({ keyed: true, relayClosed: true });
  const { run, computer } = await fakeComputer(gw);
  try {
    await run();
    assert.equal(computer.gatewayOpen, false); assert.equal(computer.portRelayOpen, false); assert.equal(computer.unsafe, undefined);
  } finally { gw.server.closeAllConnections?.(); gw.server.close(); }
});

test('ensureServices: an open gateway or an open relay is a failure, never "ready"', async () => {
  for (const [scenario, why] of [[{ keyed: false, relayClosed: true }, /accepts requests without the key/], [{ keyed: true, relayClosed: false }, /relays Host/]]) {
    const gw = await gatewayLike(scenario);
    const { run, computer } = await fakeComputer(gw);
    try {
      await assert.rejects(run, why);
      assert.ok(computer.unsafe, 'marked unsafe');
    } finally { gw.server.closeAllConnections?.(); gw.server.close(); }
  }
});

test('live view tickets: single use, short life, bound to the address that loaded the page', async () => {
  let t0 = 1000;
  const store = createTicketStore({ ttlMs: 100, now: () => t0 });
  const a = store.mint('127.0.0.1');
  assert.equal(store.redeem(a, '10.0.0.9'), false, 'another address');
  assert.equal(store.redeem(a, '127.0.0.1'), false, 'and the failed try spent it');
  const b = store.mint('::ffff:127.0.0.1');
  assert.equal(store.redeem(b, '127.0.0.1'), true, 'v4-mapped equals v4');
  const c = store.mint('127.0.0.1'); t0 += 101;
  assert.equal(store.redeem(c, '127.0.0.1'), false, 'expired');
  // Over the wire: the entry page keeps its ticket out of caches and Referer headers.
  const gw = await fakeGateway();
  const dsh = await fakeDsh();
  const view = mountComputerView({ webServer: dsh.webServer, connection: owner, gateway: { host: '127.0.0.1', port: gw.port }, key: () => 'secret', status: () => ({}), logger: {} });
  try {
    const page = await get(dsh.port, `${LIVE_VIEW_PATH}/`, { cookie: 'dsh=owner' });
    assert.equal(page.headers['cache-control'], 'no-store');
    assert.equal(page.headers['referrer-policy'], 'no-referrer');
    assert.match(page.body, /<meta name="referrer" content="no-referrer">/);
    assert.equal((await get(dsh.port, `${LIVE_VIEW_PATH}/vnc/index.html`, { cookie: 'dsh=owner' })).headers['referrer-policy'], 'no-referrer');
  } finally { view.close(); shut(dsh.server, gw.server); }
});

test('ticket store: a ticket minted with no peer address (desktop bridge) is not address-bound', async () => {
  const { createTicketStore } = await import('../src/computer/live-view.js');
  const store = createTicketStore();
  assert.equal(store.redeem(store.mint(undefined), '127.0.0.1'), true);
  assert.equal(store.redeem(store.mint('10.0.0.5'), '127.0.0.1'), false);
});

test('computer power: off shuts the VM down and refuses commands; kept in dsh-dot.json; on boots it again; off at start boots nothing', async () => {
  const { apply } = await import('../src/computer/vm.js');
  const { default: Subprocess } = await import('../src/computer/subprocess.js');
  const gw = await gatewayLike({ keyed: true, relayClosed: true });
  const old = process.env.DSH_HOME;
  process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'dot-power-'));
  const settings = () => { try { return JSON.parse(readFileSync(join(process.env.DSH_HOME, 'dsh-dot.json'), 'utf8')); } catch { return {}; } };
  const until = async (pred, ms = 3000) => { const end = Date.now() + ms; while (Date.now() < end) { if (pred()) return true; await new Promise((r) => setTimeout(r, 10)); } return pred(); };
  const make = () => {
    const calls = [];
    const backend = { kind: 'fake', bin: 'fake', rootShell: async () => '', ensure: async () => { calls.push('ensure'); return { fresh: true }; }, stop: async () => { calls.push('stop'); } };
    let cmd;
    const ctx = { logger: () => ({ debug() {}, info() {}, warn() {}, error() {} }), provide(n, v) { ctx[n] = v; }, effect() {},
      inject(deps, fn) { if (deps.join() === 'commands') fn({ effect: (f) => f(), commands: { register: (c) => { cmd = c; return () => {}; } } }); } };
    apply(ctx, { port: gw.port, apiKey: 'secret', mcp: false, mounts: [tmpdir()] }, { backend });
    return { computer: ctx.dshComputer, calls, cmd: () => cmd };
  };
  try {
    const a = make();
    assert.ok(await until(() => a.computer.status().state === 'ready'), 'booted');
    await a.computer.power(false);
    assert.equal(a.computer.status().state, 'off');
    assert.deepEqual(a.calls, ['ensure', 'stop']);
    assert.equal(settings().computer.power, false);
    assert.throws(() => Subprocess.prototype.usable.call({ vm: a.computer }), /电脑关着/, 'a command is refused with the reason, at once');
    assert.equal(a.computer.ensureShared(join(tmpdir(), 'x')), null, 'no folder is shared (no VM re-creation) while off');
    assert.match((await a.cmd().handler({ rawInput: 'on' })).text, /computer: (starting|shell-only|ready)/);
    assert.ok(await until(() => a.computer.status().state === 'ready'), 'booted again');
    assert.deepEqual(a.calls, ['ensure', 'stop', 'ensure']);
    assert.equal(settings().computer, undefined, 'back to the default (on)');
    assert.equal(await a.computer.ready, true, 'a fresh ready promise per boot');

    await a.computer.power(false);
    const b = make(); // dsh restarted with the switch off
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(b.computer.status().state, 'off');
    assert.deepEqual(b.calls, [], 'nothing booted');
  } finally { shut(gw.server); process.env.DSH_HOME = old; if (old === undefined) delete process.env.DSH_HOME; }
});

test('sharing with the computer: only what is configured; a folder shared before by a command run in it is taken back at boot; nothing is shared on the fly', async () => {
  const { apply } = await import('../src/computer/vm.js');
  const gw = await gatewayLike({ keyed: true, relayClosed: true });
  const old = process.env.DSH_HOME;
  process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'dot-share-'));
  const kept = mkdtempSync(join(tmpdir(), 'dot-kept-')), stray = mkdtempSync(join(tmpdir(), 'dot-stray-'));
  const { writeFileSync } = await import('node:fs');
  writeFileSync(join(process.env.DSH_HOME, 'dsh-computer-state.json'), JSON.stringify({ mounts: [kept, stray] }));
  const until = async (pred, ms = 3000) => { const end = Date.now() + ms; while (Date.now() < end) { if (pred()) return true; await new Promise((r) => setTimeout(r, 10)); } return pred(); };
  const remounts = [];
  const backend = { kind: 'fake', bin: 'fake', rootShell: async () => '', ensure: async () => ({ fresh: false, mounts: [kept, stray] }), stop: async () => {},
    remount: async (o) => { remounts.push({ mounts: [...o.mounts], previous: [...o.previous] }); } };
  const ctx = { logger: () => ({ debug() {}, info() {}, warn() {}, error() {} }), provide(n, v) { ctx[n] = v; }, effect() {}, inject() {} };
  try {
    apply(ctx, { port: gw.port, apiKey: 'secret', mcp: false, mounts: [kept] }, { backend });
    assert.ok(await until(() => ctx.dshComputer.status().state === 'ready'), 'booted');
    assert.deepEqual(remounts, [{ mounts: [kept], previous: [kept, stray] }], 'rebound without the stray folder, reconciled against the recorded list');
    assert.deepEqual(JSON.parse(readFileSync(join(process.env.DSH_HOME, 'dsh-computer-state.json'), 'utf8')).mounts, [kept]);
    assert.equal(ctx.dshComputer.ensureShared(mkdtempSync(join(tmpdir(), 'dot-new-'))), null, 'a command run elsewhere shares nothing');
    assert.equal(remounts.length, 1);
  } finally { shut(gw.server); process.env.DSH_HOME = old; if (old === undefined) delete process.env.DSH_HOME; }
});

test('computer.home: msb keeps the image and her disk there — MSB_HOME for every msb run here and for the exec commands spawned, snapshots read from the same place', async () => {
  const { createMicrosandboxBackend, msbHome } = await import('../src/computer/backends/microsandbox.js');
  const { settingPath } = await import('../src/settings.js');
  const { default: Subprocess } = await import('../src/computer/subprocess.js');
  const { homedir } = await import('node:os');
  const logger = { info() {}, warn() {}, error() {}, debug() {} };
  const dir = join(mkdtempSync(join(tmpdir(), 'msbhome-')), 'with space', 'msb');
  try {
    assert.equal(settingPath('~/x'), join(homedir(), 'x'));
    assert.equal(settingPath('  '), '');
    const b = createMicrosandboxBackend({ name: 'dsh-computer', home: dir }, logger);
    assert.equal(b.home, dir);
    assert.deepEqual(b.hostEnv, { MSB_HOME: dir });
    assert.ok(statSync(dir).isDirectory(), 'made when missing');
    assert.equal(msbHome({ home: dir }), dir);
    // not set: msb's own default, and the plugin adds nothing to its environment
    const plain = createMicrosandboxBackend({ name: 'dsh-computer' }, logger);
    assert.equal(plain.hostEnv, undefined);
    assert.equal(plain.home, process.env.MSB_HOME || join(homedir(), '.microsandbox'));
    // the exec commands of her shell are spawned with it (env is merged onto dsh's own by the local runner)
    const parent = Object.getPrototypeOf(Subprocess.prototype), was = parent.spawn;
    let got;
    parent.spawn = function (spec) { got = spec; return { terminate() {}, done: Promise.resolve() }; };
    try {
      const self = { routeFor: () => 'vm', vm: { user: 'gem' }, vmCwd: () => '/home/gem', wrap: (a) => a, holdUntilReady: (a) => a, killRemote: async () => {}, backend: b };
      Subprocess.prototype.spawn.call(self, { argv: ['true'], cwd: '/x' });
      assert.deepEqual(got.env, { MSB_HOME: dir });
      Subprocess.prototype.spawn.call({ ...self, backend: plain }, { argv: ['true'], cwd: '/x' });
      assert.equal(got.env, undefined);
    } finally { parent.spawn = was; }
  } finally { rmSync(dirname(dirname(dir)), { recursive: true, force: true }); }
});

test('msb streams a foreground pipe without changing the tty or closing another caller’s input', async t => {
  const { createMicrosandboxBackend } = await import('../src/computer/backends/microsandbox.js');
  const { default: Subprocess } = await import('../src/computer/subprocess.js');
  const backend = createMicrosandboxBackend({ name: 'fixture-vm' }, {});
  const opts = { user: 'gem', cwd: '/home/gem', argv: ['true'] };
  let args;
  t.mock.method(Object.getPrototypeOf(Subprocess.prototype), 'spawn', spec => {
    args = spec.argv.slice(1);
    return { terminate() {}, done: Promise.resolve() };
  });
  const service = {
    vm: { user: 'gem' }, backend, wrap: a => a, holdUntilReady: a => a, killRemote: async () => {},
  };
  const prefix = ['exec', '-u', 'gem', '-w', '/home/gem'];
  const command = ['fixture-vm', '--', 'true'];
  const spawn = (stdin, stream) => Subprocess.prototype.spawnInVm.call(service,
    { argv: opts.argv, stdio: { stdin, stdout: 'pipe' } }, opts.cwd, { stream });
  spawn('ignore', true);
  assert.deepEqual(args, [...prefix, '--no-tty', '--no-stdin', '--stream', ...command]);
  spawn('ignore', false);
  assert.deepEqual(args, [...prefix, '--no-tty', ...command]);
  spawn('pipe', true);
  assert.deepEqual(args, [...prefix, '--no-tty', ...command]);
  const tty = backend.execArgv({ ...opts, tty: true, stream: true });
  assert.deepEqual(tty.slice(1), [...prefix, '-t', ...command]);
});

test('msb: grow an existing managed root only when smaller, never recreate or restart', async () => {
  const { createMicrosandboxBackend } = await import('../src/computer/backends/microsandbox.js');
  async function boot(size_mib, { kind = 'managed', rootDisk = '16G', running = true, fail = false } = {}) {
    const calls = [], warnings = [];
    const b = createMicrosandboxBackend({ name: 'dot-test', rootDisk }, { info() {}, warn(m) { warnings.push(m); } }, {
      execFile: async (_, args) => {
        calls.push(args);
        if (args[0] === 'list') return { stdout: !running && args.includes('--running') ? '' : 'dot-test' };
        if (args[0] === 'inspect') return { stdout: JSON.stringify({ config: { image: { Oci: { root_disk: { kind, size_mib } } } } }) };
        if (args[0] === 'modify' && fail) throw Error('not supported');
        return { stdout: '' };
      },
    });
    await b.ensure({ mounts: [], port: 0, waitHealthy: async () => true });
    assert.ok(!calls.some(([verb]) => ['remove', 'create', 'stop', 'restart'].includes(verb)));
    return { changes: calls.filter(([v]) => v === 'modify'), warnings };
  }
  assert.deepEqual((await boot(4096)).changes, [['modify', 'dot-test', '--root-disk', '16G']]);
  assert.equal((await boot(4096, { running: false, rootDisk: '8192M' })).changes.length, 1);
  for (const s of [16384, 32768, undefined]) assert.deepEqual((await boot(s)).changes, []);
  assert.deepEqual((await boot(4096, { kind: 'tmpfs' })).changes, []);
  assert.ok((await boot(4096, { fail: true })).warnings.length);
});

test('Direct waits for the guest command in both pipe modes without changing regular subprocesses or terminals', async t => {
  const { default: Subprocess } = await import('../src/computer/subprocess.js');
  const { createMicrosandboxBackend } = await import('../src/computer/backends/microsandbox.js');
  const { createDockerBackend } = await import('../src/computer/backends/docker.js');
  const parent = Object.getPrototypeOf(Subprocess.prototype);
  const launches = [];
  t.mock.method(parent, 'spawn', spec => {
    launches.push(spec.argv);
    return { done: Promise.resolve({ exitCode: 17, signal: null }), terminate() {} };
  });
  t.mock.method(parent, 'spawnTerminal', async spec => {
    launches.push(spec.argv);
    return {};
  });
  const command = ['/bin/bash', '-c', 'exit 17'];
  const spec = { cwd: '/home/gem', argv: command, stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' } };
  for (const create of [createMicrosandboxBackend, createDockerBackend]) {
    const backend = create({ name: 'fixture-vm' }, {});
    const runner = Object.assign(Object.create(Subprocess.prototype), {
      vm: { user: 'gem', isReady: true, isShared: () => true, lockFile: '/nonexistent/lock' },
      backend, compat: () => undefined, killRemote: async () => {},
    });
    for (const stream of [false, true]) {
      const result = await runner.spawnInVm(spec, spec.cwd, { stream }).done;
      assert.equal(result.exitCode, 17);
      const argv = launches.pop();
      const at = argv.indexOf('setsid');
      assert.deepEqual(argv.slice(at, at + 4), ['setsid', '-w', '/bin/sh', '-c']);
      assert.match(argv[at + 4], /echo \$\$ > .*; exec "\$@"/);
      assert.deepEqual(argv.slice(-3), command);
      assert.equal(argv.includes('--stream'), stream && backend.kind === 'microsandbox');
      assert.equal(argv.includes('-it') || argv.includes('-t'), false);
    }
    await runner.spawn(spec).done;
    const ordinary = launches.pop();
    assert.deepEqual(ordinary.slice(ordinary.indexOf('setsid'), ordinary.indexOf('setsid') + 3),
      ['setsid', '/bin/sh', '-c']);
    await runner.spawnTerminal(spec);
    const tty = launches.pop();
    assert.equal(tty.includes('setsid'), false);
    assert.ok(tty.includes(backend.kind === 'docker' ? '-it' : '-t'));
    assert.deepEqual(tty.slice(-3), command);
  }
});
