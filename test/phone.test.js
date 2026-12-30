import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { apply, resolveDownloads, avdConfig, hostTarget, blankPng, screencapRetry, decodePng, encodePng, zoomPng } from '../src/phone/phone.js';
import { deflateSync } from 'node:zlib';
import { registerKeeper } from '../src/pictures.js';
import { keepPictureIn } from '../src/computer/vm.js';
import { imageSource } from '../src/qq/qq.js';

const REPO_XML = `
<remotePackage path="emulator"><revision><major>37</major><minor>3</minor><micro>5</micro></revision><channelRef ref="channel-2"/>
<archives><archive><url>emulator-darwin_x64-2.zip</url></archive><archive><url>emulator-darwin_aarch64-2.zip</url></archive></archives></remotePackage>
<remotePackage path="emulator"><revision><major>37</major><minor>2</minor><micro>12</micro></revision><channelRef ref="channel-0"/>
<archives><archive><url>emulator-darwin_x64-1.zip</url></archive><archive><url>emulator-darwin_aarch64-1.zip</url></archive><archive><url>emulator-linux_x64-1.zip</url></archive><archive><url>emulator-windows_x64-1.zip</url></archive></archives></remotePackage>
<remotePackage path="platform-tools"><channelRef ref="channel-0"/><archives><archive><url>platform-tools_r37.0.1-linux.zip</url></archive><archive><url>platform-tools_r37.0.1-darwin.zip</url></archive><archive><url>platform-tools_r37.0.1-win.zip</url></archive></archives></remotePackage>`;
const SYS_XML = `
<remotePackage path="system-images;android-35;google_apis;arm64-v8a"><channelRef ref="channel-0"/><archives><archive><size>1778384896</size><url>arm64-v8a-35_r09.zip</url></archive></archives></remotePackage>
<remotePackage path="system-images;android-35;google_apis;x86_64"><channelRef ref="channel-0"/><archives><archive><size>1000000000</size><url>x86_64-35_r09.zip</url></archive></archives></remotePackage>`;

/** A tiny RGBA PNG (CRCs left zero; blankPng does not check them); each row filtered with `filter`. */
function png(w, h, pixel, filter = 0) {
  const rows = [];
  for (let y = 0; y < h; y++) {
    const raw = Buffer.alloc(w * 4), prev = y ? Buffer.alloc(w * 4) : null;
    for (let x = 0; x < w; x++) Buffer.from(pixel(x, y)).copy(raw, x * 4);
    if (prev) for (let x = 0; x < w; x++) Buffer.from(pixel(x, y - 1)).copy(prev, x * 4);
    const out = Buffer.alloc(w * 4);
    for (let i = 0; i < raw.length; i++) out[i] = filter === 1 ? (raw[i] - (i >= 4 ? raw[i - 4] : 0)) & 0xff : filter === 2 ? (raw[i] - (prev ? prev[i] : 0)) & 0xff : raw[i];
    rows.push(Buffer.from([filter]), out);
  }
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); return Buffer.concat([len, Buffer.from(type, 'latin1'), data, Buffer.alloc(4)]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}

test('blankPng: all white or all black (any filter) is blank; one other pixel, a grey screen or not-a-PNG is not', () => {
  for (const f of [0, 1, 2]) {
    assert.equal(blankPng(png(8, 6, () => [255, 255, 255, 255], f)), true, `white, filter ${f}`);
    assert.equal(blankPng(png(8, 6, () => [0, 0, 0, 255], f)), true, `black, filter ${f}`);
    assert.equal(blankPng(png(8, 6, (x, y) => (x === 5 && y === 4 ? [10, 200, 30, 255] : [255, 255, 255, 255]), f)), false, `one green pixel, filter ${f}`);
  }
  assert.equal(blankPng(png(8, 6, () => [128, 128, 128, 255])), false, 'grey is a real screen');
  assert.equal(blankPng(png(8, 6, (x) => (x < 4 ? [0, 0, 0, 255] : [255, 255, 255, 255]))), false, 'half black, half white');
  assert.equal(blankPng(Buffer.from('PNGDATA')), false);
});

test('screencapRetry: a blank screenshot is taken once more after 400 ms; a real one is not', async () => {
  const white = png(4, 4, () => [255, 255, 255, 255]), real = png(4, 4, (x) => [x * 40, 10, 10, 255]);
  const waits = [];
  const wait = async (ms) => { waits.push(ms); };
  let shots = [white, real];
  assert.equal(await screencapRetry(async () => shots.shift(), { wait }), real);
  assert.deepEqual(waits, [400]);
  shots = [real, white];
  assert.equal(await screencapRetry(async () => shots.shift(), { wait }), real);
  assert.deepEqual(waits, [400], 'no second shot for a real one');
  shots = [white, white];
  assert.equal(await screencapRetry(async () => shots.shift(), { wait }), white, 'still blank: returned as it is, only one retry');
});

test('resolveDownloads picks the stable emulator for the host, platform-tools and the system image', () => {
  const d = resolveDownloads({ repoXml: REPO_XML, sysImgXml: SYS_XML, osTag: 'darwin', abi: 'arm64-v8a', api: 35 });
  assert.equal(d.emulator.url, 'https://dl.google.com/android/repository/emulator-darwin_aarch64-1.zip');
  assert.equal(d.emulator.version, '37.2.12');
  assert.equal(d.platformTools.url, 'https://dl.google.com/android/repository/platform-tools_r37.0.1-darwin.zip');
  assert.equal(d.systemImage.url, 'https://dl.google.com/android/repository/sys-img/google_apis/arm64-v8a-35_r09.zip');
  assert.equal(d.systemImage.sizeMb, 1696);
  const w = resolveDownloads({ repoXml: REPO_XML, sysImgXml: SYS_XML, osTag: 'windows', abi: 'x86_64', api: 35 });
  assert.match(w.emulator.url, /emulator-windows_x64-1\.zip$/);
  assert.match(w.platformTools.url, /-win\.zip$/);
  assert.throws(() => resolveDownloads({ repoXml: REPO_XML, sysImgXml: SYS_XML, osTag: 'linux', abi: 'arm64-v8a', api: 35 }), /no emulator build for linux\/arm64-v8a/);
  assert.throws(() => resolveDownloads({ repoXml: REPO_XML, sysImgXml: SYS_XML, osTag: 'darwin', abi: 'arm64-v8a', api: 99 }), /no system image/);
});

test('avdConfig and hostTarget', () => {
  const ini = avdConfig({ avd: 'dot', api: 35, tag: 'google_apis', abi: 'arm64-v8a', device: 'pixel_6', ramMb: 3072, dataGb: 8 });
  assert.match(ini, /^AvdId=dot$/m);
  assert.match(ini, /^image\.sysdir\.1=system-images\/android-35\/google_apis\/arm64-v8a\/$/m);
  assert.match(ini, /^hw\.cpu\.arch=arm64$/m);
  assert.match(ini, /^PlayStore\.enabled=false$/m);
  assert.match(ini, /^disk\.dataPartition\.size=8G$/m);
  assert.deepEqual(hostTarget('darwin', 'arm64'), { osTag: 'darwin', abi: 'arm64-v8a' });
  assert.deepEqual(hostTarget('win32', 'x64'), { osTag: 'windows', abi: 'x86_64' });
});

function harness({ installed = true, license = true, bootAfter = 1, running = false, foreign = false, files = {}, config = {} } = {}) {
  const state = { running, foreign };
  const dsh = mkdtempSync(join(tmpdir(), 'dsh-'));
  process.env.DSH_HOME = dsh;
  for (const [f, v] of Object.entries(files)) writeFileSync(join(dsh, f), JSON.stringify(v));
  const home = join(dsh, 'phone');
  if (installed) {
    for (const f of ['emulator/emulator', 'platform-tools/adb', 'system-images/android-35/google_apis/arm64-v8a/system.img']) { mkdirSync(join(home, f, '..'), { recursive: true }); writeFileSync(join(home, f), ''); }
    mkdirSync(join(home, 'emulator', 'resources'), { recursive: true });
    writeFileSync(join(home, 'emulator', 'resources', 'Toren1BD.posters'), 'poster wall\nsize 2 2\nposition -0.807 0.320 5.316\nrotation 0 -150 0\ndefault poster.png\n\nposter table\nsize 1 1\nposition -2.205 -0.077 3.949\nrotation -90 0 120\n');
  }
  const spawned = [], execs = [], effects = [], gates = [], events = [], sections = [], plugins = [], logcats = [], tools = [];
  let cmd, child;
  let polls = 0;
  const run = async (file, args) => {
    if (args.at(-1) === 'pm list packages com.android.adbkeyboard') return { stdout: 'package:com.android.adbkeyboard' };
    execs.push([file.split('/').slice(-1)[0], ...args]);
    // without the agent: uiautomator's XML, the app in front, the apps
    if (args.at(-1)?.startsWith?.('uiautomator dump')) return { stdout: state.xml ?? '' };
    if (args.at(-1)?.startsWith?.('dumpsys activity activities')) return { stdout: '  topResumedActivity=ActivityRecord{1 u0 com.tencent.mm/.ui.LauncherUI t9}\n' };
    if (args.at(-1) === 'pm list packages -3') return { stdout: 'package:com.tencent.mm\n' };
    if (args.includes('wm size')) return { stdout: 'Physical size: 1080x2400\n' };
    if (args[0] === 'devices') return { stdout: `List of devices attached\n${state.running || state.foreign ? 'emulator-5554\tdevice\n' : ''}` };
    if (args.includes('emu') && args.includes('avd') && args.includes('name')) { if (state.running && args.includes('emulator-5554')) return { stdout: 'dot\r\nOK\r\n' }; throw new Error('connection refused'); }
    if (args.includes('emu') && args.includes('kill')) { state.running = false; return { stdout: '' }; }
    if (args.includes('get-state')) { if (state.gone) throw new Error("error: device 'emulator-5554' not found"); return { stdout: 'device\n' }; }
    if (args.includes('sys.boot_completed')) return { stdout: ++polls >= bootAfter ? '1\n' : '\n' };
    return { stdout: '' };
  };
  const fake = () => Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill() { this.emit('exit', 0); } });
  const spawn = (file, args, opts) => { const c = fake(); if (args.includes('logcat')) { logcats.push(c); return c; } child = c; spawned.push({ file, args, opts }); return c; };
  const ctx = {
    logger: () => ({ debug() {}, info() {}, warn() {}, error() {} }),
    on: (name, fn, o) => { if (name === 'tools/pre-execute') gates[o?.prepend ? 'unshift' : 'push'](fn); if (name === 'session/event') events.push(fn); return () => {}; },
    effect(fn) { effects.push(fn()); },
    provide(n, v) { ctx[n] = v; },
    plugin(p, c) { plugins.push({ p, c }); return { dispose() {} }; },
    inject(deps, fn) { if (deps.every((d) => ctx.get(d))) fn({ ...ctx, ...Object.fromEntries(deps.map((d) => [d, ctx.get(d)])) }); },
    get: (n) => ({
      systemPrompt: { section: (c) => { sections.push(c); return () => {}; } }, commands: { register: (c) => { cmd = c; return () => {}; } },
      webServer: { register: (r) => { routes.push(r); return () => {}; }, getOrigin: () => 'http://127.0.0.1:3080' },
      connection: { requestRejection: () => undefined },
      tools: { register: (t) => { tools.push(t); return () => {}; } },
    }[n]),
  };
  const routes = [];
  // The agent on her phone (agent.js), as the backend sees it: every command recorded; up unless state.agentDown.
  const agentCalls = [];
  const answer = (cmd) => {
    agentCalls.push(cmd);
    if (state.agentDown) throw new Error('agent not up');
    if (/^(dump|settle) /.test(cmd)) return JSON.stringify(state.dump ?? { windows: [] });
    if (state.noReply && cmd.startsWith(state.noReply)) throw Object.assign(Error('timeout'), { sent: true });
    if (cmd.startsWith('text ') && state.readBack != null) return JSON.stringify({ now: state.readBack });
    if (cmd.startsWith('display_create')) return '{"id":2}';
    if (cmd === 'displays') return '[{"id":2,"owned":true}]';
    if (cmd === 'apps') return JSON.stringify(state.apps ?? [{ pkg: 'com.tencent.mm', label: '微信' }]);
    if (cmd.startsWith('screenshot')) return state.picture ?? 'jpeg';
    return '{"ok":true}';
  };
  const json = async (cmd) => {
    if (state.beforeRead) await state.beforeRead(cmd);
    return JSON.parse(answer(cmd));
  };
  const createAgent = () => ({ get up() { return !state.agentDown; }, call: async (c) => Buffer.from(answer(c)), json, text: async (c) => answer(c), listen: async (cmd, send) => { if (!cmd.startsWith('watch ')) throw new Error('no stream in tests'); state.frame = send; return () => {}; }, close: async () => {}, dispose: async () => {} });
  apply(ctx, { home, abi: 'arm64-v8a', acceptLicense: license, bootTimeoutMs: 2000, restartDelayMs: 10, aliveEveryMs: 20, mcp: true, ...config }, { spawn, run, createAgent, fetch: async () => { throw new Error('no network in tests'); }, mcpClient: { name: 'fake-mcp' } });
  const gate = async (name, input, session) => { const exec = { name, input, agent: session ? { session: { id: session } } : undefined }; const run = (i) => (i < gates.length ? gates[i](exec, () => run(i + 1)) : { kind: 'allow', via: 'next' }); return run(0); };
  const turnEnd = (id) => events.forEach((fn) => fn({ id }, { type: 'turn/end' }));
  return { ctx, turnEnd, home, state, spawned, execs, agentCalls, effects, gate, sections, plugins, logcats, tools, cmd: () => cmd, child: () => child, stop: () => effects.forEach((d) => typeof d === 'function' && d()) };
}
const until = async (pred, ms = 1500) => { const end = Date.now() + ms; while (Date.now() < end) { if (pred()) return true; await new Promise((r) => setTimeout(r, 10)); } return pred(); };

test('an attached emulator that stops answering adb (QEMU crash) is noticed and relaunched', async () => {
  const h = harness({ running: true }); // left from an earlier run: attached, not our child
  assert.ok(await until(() => h.ctx.dshPhone.isReady), 'attached and ready');
  assert.equal(h.spawned.length, 0, 'nothing spawned: it was attached');
  h.state.running = false; h.state.gone = true; // QEMU died: adb no longer lists or answers it
  assert.ok(await until(() => h.ctx.dshPhone.state === 'error', 2000), 'three missed heartbeats → error');
  assert.match(h.ctx.dshPhone.error, /gone/);
  h.state.gone = false; // the relaunch brings a fresh one
  assert.ok(await until(() => h.spawned.length === 1, 2000), 'relaunched after restartDelayMs');
  h.stop();
});

test('phone: installed SDK → AVD written, emulator spawned, booted, settled, its seven tools there (no MCP server); /phone reflects it', async () => {
  const h = harness();
  assert.ok(await until(() => h.ctx.dshPhone.isReady), 'ready');
  assert.ok(existsSync(join(h.home, 'avd', 'dot.avd', 'config.ini')));
  assert.match(readFileSync(join(h.home, 'avd', 'dot.ini'), 'utf8'), /target=android-35/);
  assert.equal(h.spawned.length, 1);
  assert.deepEqual(h.spawned[0].args.slice(0, 4), ['-avd', 'dot', '-port', '5554']);
  assert.ok(!h.spawned[0].args.includes('-virtualscene-poster'), 'no launch flag: the scene file decides where posters hang');
  { const res = join(h.home, 'emulator', 'resources');
    assert.equal(readFileSync(join(res, 'Toren1BD.posters'), 'utf8'), 'poster wall\nsize 1 1\nposition 0 0 -1.5\nrotation 0 0 0\ndefault poster.png\n\nposter table\nsize 1 1\nposition -2.205 -0.077 3.949\nrotation -90 0 120\n', 'before launch the wall poster moved in front of the camera; table kept');
    assert.match(readFileSync(join(res, 'Toren1BD.posters.orig'), 'utf8'), /position -0\.807 0\.320 5\.316/, 'stock list kept');
    const a = await h.ctx.dshPhone.showToCamera(Buffer.from('qr'));
    await new Promise((r) => setTimeout(r, 5));
    const b = await h.ctx.dshPhone.showToCamera(Buffer.from('qr2'));
    assert.notEqual(a, b, 'a new path each time: the emulator keeps the old picture for a path it already shows');
    assert.equal(readFileSync(b, 'utf8'), 'qr2'); assert.ok(!existsSync(a), 'the previous picture is removed');
    const swap = h.execs.findIndex((e) => e.join(' ') === `adb -s emulator-5554 emu virtualscene-image wall ${b}`);
    assert.ok(swap > 0, 'swapped live through the emulator console');
    assert.equal(h.execs[swap - 1].join(' '), 'adb -s emulator-5554 emu virtualscene-image wall', 'the poster is cleared right before each new picture'); }
  assert.ok(h.execs.some((e) => e.some((a) => String(a).includes('stayon'))), 'screen kept on');
  assert.equal(h.plugins.length, 0, 'no MCP server: the tools are the plugin\'s own');
  assert.deepEqual(h.tools.map((t) => t.name).filter((n) => n.startsWith('phone_')), ['phone_look', 'phone_tap', 'phone_type', 'phone_swipe', 'phone_key', 'phone_open', 'phone_wait']);
  assert.ok(h.spawned[0].args.includes('-no-window'), 'headless by default: she is watched on the dot page');
  const out = await h.cmd().handler({ rawInput: '' });
  assert.match(out.text, /phone: ready/);
  assert.match(out.text, /live view: http:\/\/127\.0\.0\.1:3080\/dsh-dot\/phone\//, 'the live view lives on dsh\'s own web server');
  // the emulator dies → error state, relaunch
  h.child().emit('exit', 1);
  assert.equal(h.ctx.dshPhone.state, 'error');
  assert.ok(await until(() => h.spawned.length === 2), 'relaunched');
  h.stop();
});

test('phone: launch is cold-boot, windowless console, own adb port; three quick exits stop the relaunch loop', async () => {
  const h = harness();
  assert.ok(await until(() => h.spawned.length === 1));
  const { args, opts } = h.spawned[0];
  assert.ok(args.includes('-no-snapshot'), 'no Quick Boot snapshot by default');
  assert.equal(opts.windowsHide, true, 'no console window to close on Windows');
  assert.equal(opts.env.ANDROID_ADB_SERVER_PORT, '5137', 'her own adb server, away from 5037');
  writeFileSync(join(h.home, 'emulator.log'), 'boot...\nFATAL: x86_64 emulation currently requires hardware acceleration\n');
  for (let i = 1; i <= 3; i++) {
    await until(() => h.spawned.length === i);
    h.child().emit('exit', 1);
  }
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(h.spawned.length, 3, 'not relaunched a fourth time');
  assert.match(h.ctx.dshPhone.error, /keeps exiting right after launch[\s\S]*hardware acceleration/, 'the reason from emulator.log is in the error');
  h.stop();
});

test('phone handoff: leave the page untouched, then send Home once on ordinary completion', async t => {
  const h = harness({ running: true });
  t.after(() => h.stop());
  const phone = h.ctx.dshPhone;
  assert.ok(await until(() => phone.isReady));
  const start = h.execs.length;
  const keys = () => h.execs.slice(start).map(cmd => cmd.at(-1)).filter(cmd => String(cmd).startsWith('input keyevent'));
  await phone.handDone({ keep: true });
  await phone.handDone({ keep: false, homePressed: true });
  assert.deepEqual(keys(), []);
  await phone.handDone();
  assert.deepEqual(keys(), ['input keyevent KEYCODE_HOME']);
});

test('phone: quickBoot and adbPort 0 restore the stock behaviour', async () => {
  const h = harness({ config: { quickBoot: true, adbPort: 0 } });
  assert.ok(await until(() => h.spawned.length === 1));
  assert.ok(!h.spawned[0].args.includes('-no-snapshot'));
  assert.equal(h.spawned[0].opts.env.ANDROID_ADB_SERVER_PORT, process.env.ANDROID_ADB_SERVER_PORT);
  h.stop();
});

test('phone: an emulator left running from the last dsh run is attached, not launched again', async () => {
  const h = harness({ running: true });
  assert.ok(await until(() => h.ctx.dshPhone.isReady));
  assert.equal(h.spawned.length, 0);
  h.stop();
});

test('phone: another emulator on the port (MuMu and the like) is never attached; hers takes the next port', async () => {
  const h = harness({ foreign: true });
  assert.ok(await until(() => h.ctx.dshPhone.isReady));
  assert.equal(h.spawned.length, 1, 'launched her own');
  assert.deepEqual(h.spawned[0].args.slice(0, 4), ['-avd', 'dot', '-port', '5556']);
  assert.equal(h.ctx.dshPhone.serial, 'emulator-5556');
  assert.equal(h.ctx.dshPhone.status().serial, 'emulator-5556');
  assert.ok(!h.execs.some((e) => e.includes('emulator-5554') && e.includes('shell')), 'nothing run on the other emulator');
  h.stop();
});

test('phone: /phone restart on an attached emulator kills it and launches a new one', async () => {
  const h = harness({ running: true });
  assert.ok(await until(() => h.ctx.dshPhone.isReady));
  assert.equal(h.spawned.length, 0, 'attached, not launched');
  await h.cmd().handler({ rawInput: 'restart' });
  assert.ok(await until(() => h.spawned.length === 1), 'launched after the kill');
  assert.ok(await until(() => h.ctx.dshPhone.isReady), 'ready again');
  h.stop();
});

test('phone: nothing installed and no license → needs-license; /phone accept records it and starts', async () => {
  const h = harness({ installed: false, license: false });
  assert.ok(await until(() => h.ctx.dshPhone.state === 'needs-license'));
  assert.match(h.ctx.dshPhone.error, /license/);
  const out = await h.cmd().handler({ rawInput: 'accept' });
  assert.match(out.text, /license accepted/);
  assert.ok(await until(() => h.ctx.dshPhone.state === 'error'), 'download attempted (fails offline in tests)');
  assert.match(h.ctx.dshPhone.error, /no network/);
  assert.equal(JSON.parse(readFileSync(join(process.env.DSH_HOME, 'dsh-phone.json'), 'utf8')).acceptLicense, true);
  h.stop();
});

/** A stand-in for dsh's web server and login, with the live view mounted on it. */
async function liveView(opts = {}) {
  const { mountLiveView, LIVE_VIEW_PATH } = await import('../src/phone/live-view.js');
  const http = await import('node:http');
  let route = null;
  const webServer = { register: (r) => { route = r; return () => { route = null; }; } };
  const connection = opts.connection ?? { requestRejection: () => undefined };
  const logs = [];
  const logger = { info: (m) => logs.push(m), debug: (m) => logs.push(m), warn: (m) => logs.push(m) };
  const view = mountLiveView({ webServer, connection, shell: async () => '', ready: () => true, logger, ...opts });
  const server = http.createServer((req, res) => (req.url.startsWith(LIVE_VIEW_PATH) && route ? route.handler(req, res, opts.peer?.()) : (res.writeHead(404), res.end())));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}${LIVE_VIEW_PATH}`;
  return { base, logs, route: () => route, close: () => { view.close(); server.close(); server.closeAllConnections?.(); } };
}
const PIC = png(4, 4, () => [10, 200, 30, 255]);
const PIC2 = png(4, 4, () => [200, 10, 30, 255]);

test('live view maps both ends of each gesture using the current display, even after rotation', async (t) => {
  const calls = [], sizes = [{ w: 800, h: 1280 }, { w: 1280, h: 800 }];
  const v = await liveView({ screenshot: async () => PIC, displaySize: async () => sizes.shift(), shell: async c => calls.push(c) });
  t.after(v.close);
  const post = async (path, body) => {
    const r = await fetch(v.base + path, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });
    assert.equal(r.status, 204);
  };
  await post('/tap', { x: 0.25, y: 0.5 });
  await post('/swipe', { from: { x: 0.75, y: 0.25 }, to: { x: 0.25, y: 0.5 }, ms: 250 });
  assert.deepEqual(calls, ['input tap 200 640', 'input swipe 960 200 320 400 250']);
});

test('live view: a native PNG already tells the rotated size when the stream is down', async (t) => {
  const frame = png(80, 40, () => [24, 180, 20, 255]), calls = [];
  const v = await liveView({ screenshot: async () => frame, shell: async (c) => { calls.push(c); return 'Physical size: 40x80'; } });
  t.after(v.close);
  await (await fetch(v.base + '/frame?after=0')).arrayBuffer();
  await fetch(v.base + '/tap', { method: 'POST', body: '{"x":0.75,"y":0.5}', headers: { 'content-type': 'application/json' } });
  assert.deepEqual(calls, ['input tap 60 20']);
});

test('dsh 0.3: phone display and input use the admitted Peer', async () => {
  let kind = 'guest';
  const shells = [];
  const view = await liveView({ connection: {}, peer: () => ({ principal: { kind } }), shell: async (cmd) => { shells.push(cmd); } });
  try {
    const back = () => fetch(view.base + '/key', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"key":"KEYCODE_BACK"}' });
    assert.equal((await back()).status, 403);
    assert.deepEqual(shells, []);
    kind = 'owner';
    assert.equal((await fetch(view.base + '/status')).status, 200);
    assert.equal((await back()).status, 204);
    assert.equal(shells.at(-1), 'input keyevent KEYCODE_BACK');
  } finally { view.close(); }
});
/** A small JPEG by its structure: SOI, one APP0 segment, a scan with stuffed 0xFF and a restart marker, EOI. */
const jpeg = (fill = 0x55) => Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x06, 0xff, 0xd9, 0x00, 0x01, 0xff, 0xda, 0x00, 0x04, 0x01, 0x02, fill, 0xff, 0x00, fill, 0xff, 0xd3, fill, 0xff, 0xd9]);

test('live view on dsh\'s web server: every request passes dsh\'s connection gate; forwarded headers buy nothing', async () => {
  const { shellQuote } = await import('../src/phone/live-view.js');
  const shells = [];
  // dsh's connection service admits only the signed-in owner (here: the dsh login cookie) and ignores X-Forwarded-* entirely.
  const connection = { requestRejection: (req) => (/\bdsh=owner\b/.test(String(req.headers.cookie ?? '')) ? undefined : 401) };
  const v = await liveView({ connection, screenshot: async () => PIC, shell: async (c) => { shells.push(c); return c === 'wm size' ? 'Physical size: 1080x2400\n' : ''; } });
  const { base } = v;
  assert.equal(v.route().kind, 'prefix');
  const owner = { cookie: 'dsh=owner' };
  // Nobody without dsh's login: not the page, not a frame, not a tap — whatever headers they bring.
  assert.equal((await fetch(`${base}/`)).status, 401);
  assert.equal((await fetch(`${base}/frame?after=0`)).status, 401);
  assert.equal((await fetch(`${base}/status`, { headers: { 'x-forwarded-host': 'dsh.local', 'x-forwarded-for': '127.0.0.1' } })).status, 401);
  assert.equal((await fetch(`${base}/tap`, { method: 'POST', body: '{"x":0.5,"y":0.5}', headers: { 'content-type': 'application/json', 'x-forwarded-host': 'dsh.local', origin: 'http://127.0.0.1' } })).status, 401);
  assert.equal(shells.length, 0, 'the phone was never touched');
  // The owner, on dsh's origin.
  const page = await (await fetch(`${base}/`, { headers: owner })).text();
  assert.match(page, /<canvas id="screen"/);
  assert.doesNotMatch(page, /<img|multipart|stream\?/, 'no pushed stream: the page pulls frames');
  assert.deepEqual(await (await fetch(`${base}/status`, { headers: owner })).json(), { ready: true, size: null, source: 'none', fps: 0 });
  const post = (path, body, headers = {}) => fetch(`${base}${path}`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...owner, ...headers } });
  assert.equal((await post('/tap', { x: 0.5, y: 0.25 })).status, 204);
  assert.equal(shells.at(-1), 'input tap 540 600');
  assert.equal((await post('/swipe', { from: { x: 0.5, y: 0.8 }, to: { x: 0.5, y: 0.2 }, ms: 300 })).status, 204);
  assert.equal(shells.at(-1), 'input swipe 540 1920 540 480 300');
  assert.equal((await post('/key', { key: 'KEYCODE_BACK' })).status, 204);
  assert.equal((await post('/key', { key: 'rm -rf' })).status, 400);
  assert.equal((await post('/text', { text: 'hi there' })).status, 204);
  assert.equal(shells.at(-1), "input text 'hi%sthere'");
  assert.equal((await fetch(`${base}/tap`, { method: 'POST', body: 'x=1', headers: { ...owner, 'content-type': 'application/x-www-form-urlencoded' } })).status, 415, 'a form post (what a cross-site page can send) is not accepted');
  assert.equal(shellQuote("a b'c"), "'a%sb'\\''c'");
  v.close();
  assert.equal(v.route(), null, 'close unregisters the route');
});

test('live view: a frame is one whole answer to one request — newer than the one the page has, or 204', async () => {
  let shot = PIC, caps = 0;
  const v = await liveView({ screenshot: async () => { caps++; return shot; }, timing: { waitMs: 300, idleMs: 200 } });
  const first = await fetch(`${v.base}/frame?after=0`);
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('content-type'), 'image/png');
  assert.equal(first.headers.get('content-length'), String(PIC.length));
  const seq = Number(first.headers.get('x-frame-seq'));
  assert.ok(Buffer.from(await first.arrayBuffer()).equals(PIC), 'the body is the picture and nothing else');
  // The screen has not changed: nothing to send, the request ends empty.
  assert.equal((await fetch(`${v.base}/frame?after=${seq}`)).status, 204);
  // It changes while a request waits: that request gets the new frame.
  const waiting = fetch(`${v.base}/frame?after=${seq}`);
  await new Promise((r) => setTimeout(r, 50));
  shot = PIC2;
  const next = await waiting;
  assert.equal(next.status, 200);
  assert.ok(Number(next.headers.get('x-frame-seq')) > seq);
  assert.ok(Buffer.from(await next.arrayBuffer()).equals(PIC2));
  // A page that outlived a restart of the view carries a number from the old one: it gets the current frame at once.
  assert.equal((await fetch(`${v.base}/frame?after=999999999999`)).status, 200);
  // Nobody asking: the captures stop.
  await new Promise((r) => setTimeout(r, 600));
  const after = caps;
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(caps, after, 'no requests, no captures');
  v.close();
});

test('live view: what is not a picture is never sent — an empty or error-text screencap, a truncated one', async () => {
  const { pictureType } = await import('../src/phone/live-view.js');
  assert.equal(pictureType(PIC), 'image/png');
  assert.equal(pictureType(jpeg()), 'image/jpeg');
  for (const bad of [Buffer.alloc(0), Buffer.from('error: device offline\n'), PIC.subarray(0, 20), jpeg().subarray(0, 10), 'a string', undefined]) assert.equal(pictureType(bad), '', String(bad).slice(0, 20));
  const shots = [PIC, Buffer.alloc(0), Buffer.from('error: device offline\n'), PIC2];
  const v = await liveView({ screenshot: async () => shots.shift() ?? PIC2, timing: { waitMs: 4000, idleMs: 200, backoffMs: 20 } });
  const a = await fetch(`${v.base}/frame?after=0`);
  assert.ok(Buffer.from(await a.arrayBuffer()).equals(PIC));
  // The two bad captures are skipped (with a back-off); the next thing the page gets is the next real picture.
  const b = await fetch(`${v.base}/frame?after=${a.headers.get('x-frame-seq')}`);
  assert.equal(b.status, 200);
  assert.ok(Buffer.from(await b.arrayBuffer()).equals(PIC2));
  assert.equal(v.logs.filter((l) => /not a picture/.test(l)).length, 2);
  v.close();
});

test('live view: pages share one capture loop, paced by how long a capture takes', async () => {
  let caps = 0;
  // A slow capture (software-rendered emulator): 150 ms each, a different screen every time.
  const screenshot = async () => { caps++; await new Promise((r) => setTimeout(r, 150)); return png(4, 4, () => [caps, 0, 0, 255]); };
  const v = await liveView({ screenshot, timing: { waitMs: 2000, idleMs: 200 } });
  const page = async () => { let seq = 0; const end = Date.now() + 1500; while (Date.now() < end) { const r = await fetch(`${v.base}/frame?after=${seq}`); if (r.status === 200) seq = Number(r.headers.get('x-frame-seq')); await r.arrayBuffer(); } };
  await Promise.all([page(), page()]);
  // Two pages asking as fast as they can; one loop that rests 3× the capture time does ≤ 1500 / (150 + 450) + 2.
  assert.ok(caps <= 5, `captures: ${caps}`);
  v.close();
});

test('jpegSplitter: whole JPEGs out of a byte stream, whatever stands between them and however it is cut', async () => {
  const { jpegSplitter } = await import('../src/phone/live-view.js');
  const a = jpeg(0x11), b = jpeg(0x22);
  const streams = {
    multipart: Buffer.concat([Buffer.from(`--b\r\nContent-Type: image/jpeg\r\nContent-Length: ${a.length}\r\n\r\n`), a, Buffer.from(`\r\n--b\r\nContent-Type: image/jpeg\r\nContent-Length: ${b.length}\r\n\r\n`), b, Buffer.from('\r\n')]),
    bare: Buffer.concat([a, b]),
    'junk first': Buffer.concat([Buffer.from([0x00, 0xff, 0xd8, 0x00, 0xff]), a, Buffer.from('xx'), b]),
  };
  for (const [name, bytes] of Object.entries(streams)) {
    for (const cut of [1, 3, 7, bytes.length]) {
      const got = [];
      const s = jpegSplitter((f) => got.push(f));
      for (let i = 0; i < bytes.length; i += cut) s.push(bytes.subarray(i, i + cut));
      assert.equal(got.length, 2, `${name}, ${cut} bytes at a time`);
      assert.ok(got[0].equals(a) && got[1].equals(b), `${name}, ${cut} bytes at a time`);
    }
  }
  // Something that never becomes a picture is not kept: the buffer is let go at the limit.
  const s = jpegSplitter(() => assert.fail('no frame'), { maxBytes: 64 });
  s.push(Buffer.from([0xff, 0xd8, 0xff, 0xda, 0x00, 0x02]));
  for (let i = 0; i < 10; i++) s.push(Buffer.alloc(32, 0x41));
  assert.ok(s.pending() <= 64 + 32, `pending ${s.pending()}`);
});

test('live view: the phone\'s screen stream carries the view when it gives pictures; screencaps when it does not', async () => {
  const { EventEmitter } = await import('node:events');
  const { PassThrough } = await import('node:stream');
  const fake = () => { const p = new EventEmitter(); p.stdout = new PassThrough(); p.killed = false; p.kill = () => { p.killed = true; p.stdout.destroy(); queueMicrotask(() => p.emit('exit', null)); }; return p; };
  // A stream that works: its JPEGs are what the page gets, and the screencaps stop.
  let proc = null, caps = 0;
  let v = await liveView({ screenshot: async () => { caps++; return PIC; }, openStream: () => (proc = fake()), timing: { waitMs: 500, idleMs: 300, firstFrameMs: 400 } });
  const first = await fetch(`${v.base}/frame?after=0`); await first.arrayBuffer();
  assert.ok(proc, 'the stream is started when a page asks for frames');
  proc.stdout.write(jpeg(0x11));
  const a = await fetch(`${v.base}/frame?after=${first.headers.get('x-frame-seq')}`);
  assert.equal(a.headers.get('content-type'), 'image/jpeg');
  assert.ok(Buffer.from(await a.arrayBuffer()).equals(jpeg(0x11)));
  const before = caps;
  proc.stdout.write(jpeg(0x22));
  const b = await fetch(`${v.base}/frame?after=${a.headers.get('x-frame-seq')}`);
  assert.ok(Buffer.from(await b.arrayBuffer()).equals(jpeg(0x22)));
  assert.equal(caps, before, 'no screencaps while the stream gives pictures');
  assert.equal((await (await fetch(`${v.base}/status`)).json()).source, 'stream');
  // Nobody asking any more: the stream process is ended.
  await new Promise((r) => setTimeout(r, 1600));
  assert.equal(proc.killed, true, 'an unwatched phone is not streaming its screen');
  v.close();
  // A stream that gives no picture (or text instead of one): screencaps carry the view, and it is said once.
  let silent = null, shot = PIC;
  v = await liveView({ screenshot: async () => shot, openStream: () => (silent = fake()), timing: { waitMs: 1500, idleMs: 300, firstFrameMs: 200 } });
  const c = await fetch(`${v.base}/frame?after=0`);
  assert.equal(c.headers.get('content-type'), 'image/png');
  await c.arrayBuffer();
  silent.stdout.write(Buffer.from('error: no such device\n'));
  await new Promise((r) => setTimeout(r, 350));
  assert.equal(silent.killed, true);
  shot = PIC2;
  const d = await fetch(`${v.base}/frame?after=${c.headers.get('x-frame-seq')}`);
  assert.equal(d.headers.get('content-type'), 'image/png');
  await d.arrayBuffer();
  assert.equal(v.logs.filter((l) => /no screen stream/.test(l)).length, 1);
  // One that cannot even start is the same.
  v.close();
  v = await liveView({ screenshot: async () => PIC, openStream: () => { throw new Error('mobilecli not found'); }, timing: { waitMs: 300, idleMs: 200 } });
  assert.equal((await fetch(`${v.base}/frame?after=0`)).status, 200);
  v.close();
});

test('phone.screenshot: what screencap gives is checked to be a picture — adb reports success either way', async () => {
  const h = harness();
  assert.ok(await until(() => h.ctx.dshPhone.isReady));
  const real = png(8, 6, (x) => (x < 4 ? [0, 0, 255, 255] : [255, 255, 255, 255]));
  let out = real;
  h.ctx.dshPhone.adbExec = async (args) => ({ stdout: args.includes('screencap') ? out : '' });
  assert.ok((await h.ctx.dshPhone.screenshot()).equals(real));
  for (const bad of [Buffer.alloc(0), Buffer.from('error: device offline\n')]) { out = bad; await assert.rejects(() => h.ctx.dshPhone.screenshot(), /screencap gave no picture/); }
  h.stop();
});

import { shade, SYSTEM, QQ_KUAN } from './fixtures/shade.js';

test('phone: notifications flow through the policy to /phone; mute persists', async () => {
  let dump = shade([SYSTEM, QQ_KUAN('嘿嘿')]);
  const h = harness();
  h.ctx.dshPhone.adbExec = async (args) => (args.includes('dumpsys') ? { stdout: dump } : { stdout: '' });
  assert.ok(await until(() => h.ctx.dshPhone.isReady));
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(h.logcats.length, 1, 'events tail started once ready');
  dump = shade([SYSTEM, QQ_KUAN('在吗[2条]嘿嘿')]);
  h.logcats[0].stdout.emit('data', '[10171,1234,com.tencent.mobileqq,1,NULL,0,Notification(...)]\n');
  await new Promise((r) => setTimeout(r, 400));
  assert.match((await h.cmd().handler({ rawInput: 'notifications' })).text, /com\.tencent\.mobileqq: 宽 — 在吗\[2条\]嘿嘿/);
  assert.match((await h.cmd().handler({ rawInput: 'notify mute com.tencent.mobileqq' })).text, /except: com\.tencent\.mobileqq/);
  dump = shade([SYSTEM, QQ_KUAN('第三条')]);
  h.logcats[0].stdout.emit('data', '[10171,1234,com.tencent.mobileqq,1,NULL,0,Notification(...)]\n');
  await new Promise((r) => setTimeout(r, 400));
  assert.doesNotMatch((await h.cmd().handler({ rawInput: 'notifications' })).text, /第三条/, 'a muted app is not taken');
  assert.deepEqual(JSON.parse(readFileSync(join(process.env.DSH_HOME, 'dsh-phone.json'), 'utf8')).notifyMuted, ['com.tencent.mobileqq']);
  h.stop();
});

test('phone.onNotification: each notification the policy lets through goes to the listeners; a muted app\'s does not', async () => {
  let dump = shade([SYSTEM, QQ_KUAN('嘿嘿')]);
  const h = harness();
  h.ctx.dshPhone.adbExec = async (args) => (args.includes('dumpsys') ? { stdout: dump } : { stdout: '' });
  const got = [];
  const off = h.ctx.dshPhone.onNotification((n) => got.push(n));
  assert.ok(await until(() => h.ctx.dshPhone.isReady));
  assert.ok(await until(() => h.logcats.length === 1));
  await new Promise((r) => setTimeout(r, 300));
  got.length = 0; // whatever the first read of the shade gave
  dump = shade([SYSTEM, QQ_KUAN('在吗')]);
  h.logcats[0].stdout.emit('data', '[10171,1234,com.tencent.mobileqq,1,NULL,0,Notification(...)]\n');
  assert.ok(await until(() => got.length > 0), 'a posted notification reaches the listener');
  assert.equal(got.at(-1).pkg, 'com.tencent.mobileqq');
  assert.equal(got.at(-1).title, '宽');
  assert.match(got.at(-1).text, /在吗/);
  assert.ok(!got.some((n) => n.pkg === 'android'), 'the system\'s own notification is not taken');
  await h.cmd().handler({ rawInput: 'notify mute com.tencent.mobileqq' });
  got.length = 0;
  dump = shade([SYSTEM, QQ_KUAN('第三条')]);
  h.logcats[0].stdout.emit('data', '[10171,1234,com.tencent.mobileqq,1,NULL,0,Notification(...)]\n');
  await new Promise((r) => setTimeout(r, 400));
  assert.deepEqual(got, [], 'a muted app is not passed on');
  off();
  h.stop();
});

test('phone camera: the AVD has a virtual-scene back camera; showToCamera writes the poster an app\'s camera sees', async () => {
  const { avdConfig } = await import('../src/phone/phone.js');
  assert.match(avdConfig({ avd: 'a', api: 35, tag: 'google_apis', abi: 'arm64-v8a', device: 'pixel', ramMb: 2048, dataGb: 8 }), /^hw\.camera\.back=virtualscene$/m);
});

test('phone storage: 16 GB by default, chosen before the phone exists, fixed after', async () => {
  const { avdConfig } = await import('../src/phone/phone.js');
  const h = harness();
  assert.ok(await until(() => h.ctx.dshPhone.isReady), 'ready');
  assert.match(readFileSync(join(h.home, 'avd', 'dot.avd', 'config.ini'), 'utf8'), /^disk\.dataPartition\.size=16G$/m, 'a new phone gets 16 GB');
  assert.deepEqual(h.ctx.dshPhone.storage(), { gb: 16, fixed: true });
  assert.throws(() => h.ctx.dshPhone.setStorage(32), /already exists with 16 GB/);
  assert.throws(() => h.ctx.dshPhone.setStorage(4), /8 to 256/);
  assert.match((await h.cmd().handler({ rawInput: 'size' })).text, /storage: 16 GB \(fixed: the phone exists\)/);
  assert.match((await h.cmd().handler({ rawInput: '' })).text, /storage: 16 GB · license/);
  assert.match(avdConfig({ avd: 'a', api: 35, tag: 'google_apis', abi: 'arm64-v8a', device: 'pixel', ramMb: 2048, dataGb: 48 }), /^disk\.dataPartition\.size=48G$/m);
  h.stop();
});

test('phone number: /phone number persists and wins over dsh-dot.json', async () => {
  const h = harness();
  assert.ok(await until(() => h.ctx.dshPhone.isReady), 'ready');
  assert.match((await h.cmd().handler({ rawInput: '' })).text, /number: \(none: \/phone number <digits>\) · accounts: 0 app\(s\)/);
  assert.match((await h.cmd().handler({ rawInput: 'number 138 0013-8000' })).text, /number set to 13800138000/);
  assert.equal(JSON.parse(readFileSync(join(process.env.DSH_HOME, 'dsh-phone.json'), 'utf8')).number, '13800138000');
  assert.equal(h.ctx.dshPhone.number(), '13800138000');
  assert.match((await h.cmd().handler({ rawInput: 'number abc' })).text, /digits only/);
  assert.equal(h.ctx.dshPhone.number(), '13800138000', 'a bad number changes nothing');
  assert.match((await h.cmd().handler({ rawInput: 'number -' })).text, /number cleared/);
  assert.equal(h.ctx.dshPhone.number(), '');
  h.stop();
  // dsh-dot.json sets it; one set by /phone number (dsh-phone.json) wins, like /phone size.
  const h2 = harness({ files: { 'dsh-dot.json': { phone: { number: 13900000000 } } } });
  assert.equal(h2.ctx.dshPhone.number(), '13900000000');
  h2.stop();
  const h3 = harness({ files: { 'dsh-dot.json': { phone: { number: '13900000000' } }, 'dsh-phone.json': { number: '' } } });
  assert.equal(h3.ctx.dshPhone.number(), '', 'cleared by the command, stays cleared');
  h3.stop();
});

test('account tool: get hands out the number or the login and never a password, set records, list hides passwords, audit never has one', async () => {
  const h = harness();
  assert.ok(await until(() => h.ctx.dshPhone.isReady), 'ready');
  await h.cmd().handler({ rawInput: 'number 13800138000' });
  const tool = h.tools.find((t) => t.name === 'account');
  assert.ok(tool, 'registered');
  const render = (v) => tool.output.render({}, v)[0].text;
  const previous = h.ctx.get;
  const decisions = [];
  h.ctx.get = name => name === 'approval' ? { request: async q => {
    decisions.push(q);
    return 'allowed-once';
  } } : previous(name);
  const run = args => tool.execute(args, { agent: {}, signal: new AbortController().signal,
    name: tool.name, callId: 'account-' + decisions.length });
  await assert.rejects(tool.execute({ action: 'get', app: '小红书' }), /授权/);
  const g = await run({ action: 'get', app: '小红书' });
  assert.equal(g.found, false); assert.equal(g.number, '13800138000'); assert.equal(g.password, undefined);
  assert.equal(render(g), '小红书 还没记过账号。注册用：手机号 13800138000；密码不给你看：点进密码框，打字的工具写 account: "小红书"，它替你打。注册好了用 account set 记下登录名。');
  const secret = h.ctx.dshPhone.accounts.secret('小红书'); assert.match(secret, /^[A-HJ-NP-Za-km-np-z2-9]{12}$/);
  assert.equal(render(await run({ action: 'set', app: '小红书', login: '13800138000', password: 'Forced-Other-1' })), '记下了：小红书（登录名、密码）');
  const g2 = await run({ action: 'get', app: '小红书' });
  assert.equal(render(g2), '小红书：登录名 13800138000。密码不给你看：点进密码框，打字的工具写 account: "小红书"，它替你打。'); assert.ok(!JSON.stringify(g2).includes('Forced-Other-1'));
  assert.equal(render(await run({ action: 'list' })), '- 小红书：13800138000');
  await assert.rejects(run({ action: 'set', app: 'x' }), /参数不完整/);
  assert.equal(decisions.length, 4);
  assert(!JSON.stringify(decisions).includes('Forced-Other-1'));
  assert.match((await h.cmd().handler({ rawInput: '' })).text, /accounts: 1 app\(s\)/);
  const log = readFileSync(join(process.env.DSH_HOME, 'dsh-phone-audit.jsonl'), 'utf8');
  assert.match(log, /"kind":"account-get"/); assert.match(log, /"kind":"account-set"/);
  assert.ok(!log.includes(secret) && !log.includes('Forced-Other-1'), 'no password in the audit log');
  const { isHers, hasLands } = await import('../src/lands.js');
  assert.ok(isHers('account') && hasLands('account'), 'hers in her conversation, and her hands\' (it has lands)');
  h.stop();
  assert.ok(!isHers('account') && !hasLands('account'), 'taken back with the phone');
});

test('phone zoom crops on the agent and keeps the same bounds over adb if the crop is unavailable', async (t) => {
  const h = harness();
  t.after(h.stop);
  const phone = h.ctx.dshPhone;
  assert.ok(await until(() => phone.isReady));
  h.state.dump = { display: 0, size: { width: 420, height: 240, rotation: 1 }, windows: [] };
  const full = png(420, 240, (x, y) => [x % 256, y, 77, 255]);
  const expected = zoomPng(full, { x: 220, y: 30, w: 360, h: 360 }).png;
  let grabs = 0;
  phone.screenshot = async () => { grabs++; return full; };
  const look = () => phone.tools.run('phone_look', { zoom: [400, 210] });
  h.state.picture = expected;
  const crop = await look();
  assert.equal(grabs, 0);
  assert.deepEqual(crop.image.data, expected);
  assert.match(crop.text, /220,30.*200×210/);
  assert.ok(h.agentCalls.includes('screenshot display=0 x=220 y=30 w=200 h=210 outW=600 outH=630'));
  h.state.picture = null;
  assert.deepEqual((await look()).image.data, expected);
  assert.equal(grabs, 1);
  // A rotation after the reading invalidates the coordinates on the fallback screenshot.
  phone.screenshot = async () => png(240, 420, (x, y) => [x, y % 256, 77, 255]);
  const turned = await look();
  assert.ok(turned.error && !turned.image);
  assert.match(turned.text, /240×420/);
});

test('zoomPng: crops screen px (clamped), enlarges ≤ 3× (bilinear), encodes a valid PNG; decodePng reads every filter', async () => {
  const zlib = await import('node:zlib');
  const red = [255, 0, 0, 255], white = [255, 255, 255, 255];
  for (const f of [0, 1, 2]) {
    const img = decodePng(png(8, 6, (x, y) => (x >= 4 && y >= 3 ? red : white), f));
    assert.deepEqual([img.width, img.height, img.bpp], [8, 6, 4]);
    assert.deepEqual([...img.pixels.subarray((3 * 8 + 4) * 4, (3 * 8 + 4) * 4 + 4)], red, `filter ${f}`);
  }
  const src = png(8, 6, (x, y) => (x >= 4 && y >= 3 ? red : white));
  const z = zoomPng(src, { x: 4, y: 3, w: 2, h: 2, scale: 2 });
  assert.deepEqual({ x: z.x, y: z.y, w: z.w, h: z.h, scale: z.scale, width: z.width, height: z.height }, { x: 4, y: 3, w: 2, h: 2, scale: 2, width: 4, height: 4 });
  const out = decodePng(z.png);
  assert.equal(out.width, 4); assert.ok(out.pixels.every((v, i) => v === red[i % 4]), 'all red inside the red block');
  // valid chunk CRCs (encodePng computes them)
  if (zlib.crc32) for (let o = 8; o < z.png.length;) { const len = z.png.readUInt32BE(o); assert.equal(z.png.readUInt32BE(o + 8 + len), zlib.crc32(z.png.subarray(o + 4, o + 8 + len))); o += 12 + len; }
  assert.equal(zoomPng(src, { x: 6, y: 5, w: 100, h: 100, scale: 9 }).scale, 3, 'scale capped at 3');
  const c = zoomPng(src, { x: 6, y: 5, w: 100, h: 100, scale: 1 });
  assert.deepEqual([c.w, c.h], [2, 1], 'clamped to the image');
  assert.equal(zoomPng(src, { x: 0, y: 0, w: 4, h: 2 }).scale, 3, 'default: as large as fits, at most 3×');
  assert.match(zoomPng(Buffer.from('nope'), { x: 0, y: 0, w: 1, h: 1 }).error, /not a PNG/);
  assert.equal(blankPng(encodePng({ width: 3, height: 2, bpp: 3, pixels: Buffer.alloc(18, 255) })), true);
});

test('phone tools through the agent on her phone: the screen read from its dump of the main display, a tap by number at the element\'s centre, the wait for a quiet screen done there; over adb the same answers while it is down; a picture through the attachment store; each call says what it lands on', async () => {
  const { lands } = await import('../src/lands.js');
  const h = harness();
  assert.ok(await until(() => h.ctx.dshPhone.isReady), 'ready');
  h.state.dump = { display: 0, windows: [
    { type: 2, pkg: 'com.google.android.inputmethod.latin', root: { cls: 'android.widget.FrameLayout', flags: 'ev', bounds: [0, 1600, 1080, 2400], children: [{ cls: 'android.widget.Button', desc: 'q', flags: 'ev', bounds: [0, 1600, 100, 1700] }] } },
    { type: 1, pkg: 'com.tencent.mm', root: { cls: 'android.widget.FrameLayout', flags: 'ev', bounds: [0, 0, 1080, 2400], children: [{ cls: 'android.widget.Button', text: '发送', flags: 'ev', bounds: [900, 2200, 1060, 2300] }, { cls: 'android.widget.EditText', text: '', flags: 'Fev', bounds: [100, 2190, 800, 2310] }] } }] };
  const tool = (n) => h.tools.find((t) => t.name === n);
  const text = async (n, args) => tool(n).output.render({}, await tool(n).execute(args)).map((c) => c.text ?? c.type).join('\n');
  const LOOK = '微信（com.tencent.mm）\n[1] 输入框「」(450,2250) ←光标\n[2] 按钮「发送」(980,2250)';
  assert.equal(await text('phone_look', {}), LOOK, 'the keyboard\'s keys are not on her screen');
  assert.equal(await lands('phone_tap', { target: 2 }), '在 微信（com.tencent.mm） 里点 [2] 按钮「发送」(980,2250)');
  h.agentCalls.length = 0;
  assert.match(await text('phone_tap', { target: 2 }), /^微信（com\.tencent\.mm） 点了 \[2\] 按钮「发送」\(980,2250\)\n屏幕上读得出的字和上次一样/);
  assert.deepEqual(h.agentCalls.slice(0, 3), ['dump display=0', 'tap x=980 y=2250', 'settle display=0 idle_ms=140 timeout_ms=1500'], 'read again after the check, pressed, then waited on the phone');
  await tool('phone_key').execute({ key: 'back' });
  assert.ok(h.agentCalls.includes('key name=BACK'));
  // the agent down: the same tools over adb (uiautomator, input), the same answers
  h.state.agentDown = true;
  h.state.xml = '<hierarchy><node text="发送" class="android.widget.Button" bounds="[900,2200][1060,2300]" /><node text="" class="android.widget.EditText" focused="true" bounds="[100,2190][800,2310]" /></hierarchy>';
  assert.match(await text('phone_look', {}), /^微信（com\.tencent\.mm）\n屏幕上读得出的字和上次一样.*\n\[1\] 输入框「」\(450,2250\) ←光标\n\[2\] 按钮「发送」\(980,2250\)$/, 'read the same through uiautomator');
  await tool('phone_tap').execute({ target: 2 });
  assert.ok(h.execs.some((e) => e.at(-1) === 'input tap 980 2250'), 'tapped through adb');
  h.state.agentDown = false;
  // a picture: through the attachment store, or said that it cannot go; kept as a file where pictures are kept, or said that it was not
  assert.match(await text('phone_look', { image: true }), /整屏的截图在下面。\n（图传不过去：没有附件仓库）\n截图没存成文件：没有她的电脑可存$/);
  // her computer keeps it (computer/vm.js; a backend whose exec runs here, into a folder of this test): the file is there
  // when the result comes back, and its path is one her send takes as a picture in her computer
  const dir = mkdtempSync(join(tmpdir(), 'dot-pictures-'));
  const unkeep = registerKeeper((pic) => keepPictureIn({ backend: { execArgv: ({ argv }) => argv }, user: 'gem' }, pic, { dir, keep: 2 }));
  const kept = /截图存在 (\S+)$/.exec(await text('phone_look', { image: true }))?.[1];
  assert.ok(kept?.startsWith(`${dir}/phone-screen-`) && kept.endsWith('.jpg'), kept);
  assert.ok(readFileSync(kept).length > 0, 'the file is there, whole, when the result returns');
  assert.deepEqual(imageSource(kept), { kind: 'computer', ref: kept });
  for (let i = 0; i < 2; i++) await text('phone_look', { image: true });
  assert.equal(readdirSync(dir).length, 2, 'only the newest are kept');
  unkeep();
  const saved = [], get0 = h.ctx.get;
  h.ctx.get = (n) => (n === 'attachments' ? { saveImages: async (inputs) => { saved.push(...inputs); return inputs.map(() => ({ id: 'att-1', mediaType: 'image/jpeg' })); } } : get0(n));
  const v = await tool('phone_look').execute({ image: true });
  assert.equal(saved[0].mediaType, 'image/jpeg');
  assert.deepEqual(tool('phone_look').output.render({}, v).at(-1), { type: 'image', attachment: { id: 'att-1', mediaType: 'image/jpeg' } });
  assert.equal(JSON.stringify(v).includes('"data"'), false, 'the bytes are not in the value');
  const tapped = await tool('phone_tap').execute({ target: 2, image: true });
  assert.equal(saved.length, 2, 'one attachment for the look and one for the tap');
  assert.match(tapped.text, /点了.*发送/);
  assert.match(tapped.receipt, /点了.*发送/);
  assert.deepEqual(tool('phone_tap').output.render({}, tapped).at(-1), { type: 'image', attachment: v.image });
  assert.match(readFileSync(join(process.env.DSH_HOME, 'dsh-phone-audit.jsonl'), 'utf8'), /"kind":"phone-tool","tool":"phone_tap"/);
  h.stop();
  assert.equal(await lands('phone_tap', { target: 2 }), null, 'gone with the phone');
});

test('phone: no lease of its own — who may drive it is dsh-dot\'s one lock a place; two sessions\' calls both go on here', async () => {
  const h = harness({ config: { leaseWaitMs: 300, leaseIdleMs: 700 } }); // keys of the old lease, as an older settings file still has them: read by nothing
  assert.equal((await h.gate('phone_tap', {}, 'errand')).via, 'next');
  assert.equal((await h.gate('phone_look', {}, 'interlude')).via, 'next', 'not held here, not waited for');
  assert.equal(h.ctx.dshPhone.lease, undefined);
  assert.equal(h.ctx.dshPhone.setPriority, undefined);
  h.stop();
});

test('phone power: off shuts her phone down, refuses her phone tools and nothing relaunches it; the choice is kept; on boots again', async () => {
  const h = harness();
  assert.ok(await until(() => h.ctx.dshPhone.isReady), 'ready');
  h.state.running = true; // adb lists the emulator we launched
  await h.ctx.dshPhone.power(false);
  assert.equal(h.ctx.dshPhone.status().state, 'off');
  assert.ok(h.execs.some((e) => e.includes('emu') && e.includes('kill')), 'the emulator was asked to shut down');
  assert.equal(JSON.parse(readFileSync(join(process.env.DSH_HOME, 'dsh-dot.json'), 'utf8')).phone.power, false, 'written to the settings file');
  const r = await h.tools.find((t) => t.name === 'phone_look').execute({});
  assert.equal(r.error, true); assert.match(r.text, /^手机关着/);
  const n = h.spawned.length;
  await new Promise((r2) => setTimeout(r2, 80)); // restartDelayMs 10, aliveEveryMs 20: nothing brings it back
  assert.equal(h.spawned.length, n, 'not relaunched while off');
  assert.match((await h.cmd().handler({ rawInput: '' })).text, /phone: off/);
  await h.cmd().handler({ rawInput: 'on' });
  assert.ok(await until(() => h.spawned.length === n + 1 && h.ctx.dshPhone.isReady), 'booted again');
  assert.equal(JSON.parse(readFileSync(join(process.env.DSH_HOME, 'dsh-dot.json'), 'utf8')).phone, undefined, 'back to the default (on)');
  h.stop();
});

test('phone power: switched off in dsh-dot.json → not booted at start; /phone restart switches it on', async () => {
  const h = harness({ files: { 'dsh-dot.json': { phone: { power: false } } } });
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(h.ctx.dshPhone.status().state, 'off');
  assert.equal(h.spawned.length, 0, 'nothing launched');
  await h.cmd().handler({ rawInput: 'restart' });
  assert.ok(await until(() => h.ctx.dshPhone.isReady), 'restart is a way to switch it on');
  h.stop();
});


test('phone: a correction during the final screen read cancels the tap before agent or adb dispatch', async t => {
  const h = harness();
  t.after(() => h.stop());
  assert.ok(await until(() => h.ctx.dshPhone.isReady));
  const tap = h.tools.find(tool => tool.name === 'phone_tap');
  const pending = Promise.withResolvers(), resume = Promise.withResolvers();
  h.state.beforeRead = async cmd => {
    if (cmd.startsWith('dump ')) {
      pending.resolve();
      await resume.promise;
    }
  };
  let current = true;
  const action = tap.execute({ target: [120, 300] }, { dotCurrent: () => current });
  await pending.promise;
  current = false;
  resume.resolve();
  const result = await action;
  assert.equal(result.error, true);
  assert.match(result.text, /判断已失效/);
  assert.ok(!h.agentCalls.some(c => c.startsWith('tap ')));
  assert.ok(!h.execs.some(a => String(a.at(-1)).startsWith('input tap')));
});

test('phone: a correction after typing stops a second action without submitting the text', async t => {
  const h = harness();
  t.after(() => h.stop());
  assert.ok(await until(() => h.ctx.dshPhone.isReady));
  const type = h.tools.find(tool => tool.name === 'phone_type');
  h.state.readBack = 'abc';
  const result = await type.execute({ text: 'abc', enter: true }, {
    dotCurrent: () => !h.agentCalls.some(c => c.startsWith('text ')),
  });
  assert.equal(result.error, true);
  assert.equal(h.agentCalls.filter(c => c.startsWith('text ')).length, 1);
  assert.ok(!h.agentCalls.some(c => c.startsWith('key ')));
  assert.ok(!h.execs.some(a => String(a.at(-1)).includes('input keyevent 66')));
});

test('patch 111 P1: a lost tap acknowledgement through the registered tool does not trigger an adb tap', async () => {
  const h = harness();
  try {
    assert.ok(await until(() => h.ctx.dshPhone.isReady));
    h.state.noReply = 'tap ';
    const tool = h.tools.find(t => t.name === 'phone_tap');
    const r = await tool.execute({ target: [120, 300] });
    assert.match(JSON.stringify(r), /可能已经做了/);
    assert.equal(h.agentCalls.filter(c => c.startsWith('tap ')).length, 1);
    assert.ok(!h.execs.some(a => String(a.at(-1)).startsWith('input tap')));
  } finally { h.stop(); }
});

test('patch 111 P2: append inserts text without rewriting a whole field from display labels', async () => {
  const h = harness();
  try {
    assert.ok(await until(() => h.ctx.dshPhone.isReady));
    await h.tools.find(t => t.name === 'phone_type').execute({ text: 'abc', append: true });
    assert.ok(!h.agentCalls.some(c => c.startsWith('text ')));
    assert.ok(h.execs.some(a => String(a.at(-1)).includes('ADB_INPUT_B64 --es msg YWJj')));
  } finally { h.stop(); }
});

test('patch 111 P3: open sees an app installed after the last screen read', async () => {
  const h = harness();
  try {
    assert.ok(await until(() => h.ctx.dshPhone.isReady));
    await h.tools.find(t => t.name === 'phone_look').execute({});
    h.state.apps = [{ pkg: 'test.newapp', label: 'New' }];
    await h.tools.find(t => t.name === 'phone_open').execute({ app: 'test.newapp' });
    assert.ok(h.agentCalls.includes('start pkg=test.newapp'));
  } finally { h.stop(); }
});

test('resident: typing is not evidence that an incoming line is our own', async t => {
  const pkg = 'example.chat';
  const h = harness({ config: { resident: [pkg] } });
  t.after(() => h.stop());
  assert.ok(await until(() => h.state.frame));
  const notices = [];
  h.ctx.dshPhone.onNotification(n => notices.push(n));
  await h.tools.find(t => t.name === 'phone_type').execute({ text: '收到' });
  assert.ok(h.agentCalls.some(c => c.startsWith('text ')));
  const added = ['甲：收到快递了吗？', '乙：晚点见', '丙：收到'];
  h.state.frame(Buffer.from(JSON.stringify({ pkg, display: 2, added })));
  h.ctx.dshPhone.resident.stop();
  assert.deepEqual(notices.map(n => n.text), [added.join('\n')]);
});

test('picture rotation only counts and removes generated regular files, even with older directories', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dot-rotation-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const computer = { backend: { execArgv: ({ argv }) => argv } };
  const save = (name, n) => keepPictureIn(computer, { name, mediaType: 'image/png', data: Buffer.of(n) }, { dir, keep: 2, now: new Date(2026, 11, 13, 1, 2, n) });
  const other = join(dir, 'notes');
  mkdirSync(other);
  writeFileSync(join(dir, 'private.png'), 'untouched');
  writeFileSync(join(dir, 'phone-screen-mine.jpg'), 'untouched');
  const first = await save('phone-screen', 1);
  const link = join(dir, 'phone-screen-20261213-010222-000.png');
  symlinkSync('private.png', link);
  const second = await save('browser-page', 2);
  const last = await save('phone-zoom', 3);
  assert.ok(!existsSync(first));
  assert.deepEqual(readFileSync(second), Buffer.of(2));
  assert.deepEqual(readFileSync(last), Buffer.of(3));
  assert.ok(existsSync(other));
  assert.ok(existsSync(link));
  await assert.rejects(keepPictureIn(computer, { name: 'phone-screen', data: Buffer.of(0) }, { dir: join(dir, 'private.png') }));
  for (const f of ['private.png', 'phone-screen-mine.jpg']) assert.equal(readFileSync(join(dir, f), 'utf8'), 'untouched');
});

test('picture rotation warns on cleanup failure but returns the saved copy', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dot-cleanup-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const backend = { execArgv: ({ argv }) => {
    argv[2] = 'rm() { echo denied >&2; return 1; }\n' + argv[2];
    return argv;
  } };
  const warnings = [];
  writeFileSync(join(dir, 'browser-page-20260315-120001-002-1.jpg'), 'old');
  const path = await keepPictureIn({ backend }, { name: 'phone-screen', data: Buffer.of(4) }, { dir, keep: 1, warn: m => warnings.push(m) });
  assert.deepEqual(readFileSync(path), Buffer.of(4));
  assert.deepEqual(warnings, ['denied']);
});

test('phone: a replacement must match the readback. Losing the submit response cannot retype the text', async t => {
  const h = harness();
  t.after(() => h.stop());
  assert.ok(await until(() => h.ctx.dshPhone.isReady));
  const type = h.tools.find((tool) => tool.name === 'phone_type');
  h.state.readBack = 'old abc';
  const wrong = await type.execute({ text: 'abc', enter: true });
  assert.match(wrong.text, /old abc/);
  assert.match(wrong.text, /未确认.*未按回车/);
  assert.equal(wrong.error, undefined);
  assert.equal(wrong.receipt, undefined);
  assert.ok(!h.agentCalls.some((c) => c.startsWith('key ')));
  h.state.readBack = 'abc';
  h.state.noReply = 'key ';
  const unknown = await type.execute({ text: 'abc', enter: true });
  assert.match(unknown.text, /可能已经做了/);
  assert.equal(h.agentCalls.filter((c) => c.startsWith('text ')).length, 2);
  assert.equal(h.agentCalls.filter((c) => c.startsWith('key ')).length, 1);
  assert.ok(!h.execs.some((a) => /ADB_INPUT_B64|input keyevent 66/.test(String(a.at(-1)))));
});
