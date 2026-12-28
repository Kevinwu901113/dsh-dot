import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { SCHEMA, COMPONENT_DEFAULTS, validatePatch, describe } from '../src/settings-schema.js';
import { redact, redactSettings, bundle, summary } from '../src/page/diag.js';
import { zip, crc32 } from '../src/page/zip.js';
import { createApi, mountApi } from '../src/page/api.js';
import { writeSections, fileError } from '../src/settings.js';
import { connectivityCommands, gpuMode, proxyArg } from '../src/phone/phone.js';

const home = mkdtempSync(join(tmpdir(), 'dsh-dot-page-'));
process.env.DSH_HOME = home;

test('dsh 0.3: both the page and API require the owner Peer admitted by WebServer', async () => {
  const routes = [];
  mountApi({ get: () => undefined }, { register: (r) => routes.push(r) }, {}, {});
  assert.equal(routes.length, 2);
  for (const route of routes) {
    const url = route.path.endsWith('/api') ? route.path + '/setup' : route.path;
    for (const [peer, expected] of [[{ principal: { kind: 'owner' } }, 200], [{ principal: { kind: 'guest' } }, 403], [undefined, 503]]) {
      const res = { writeHead(status) { this.status = status; return this; }, end() {} };
      await route.handler({ method: 'GET', url }, res, peer);
      assert.equal(res.status, expected, url);
    }
  }
});

test('schema: every entry names a real key of its component defaults', () => {
  for (const s of SCHEMA) assert.ok(s.key in COMPONENT_DEFAULTS[s.section], `${s.section}.${s.key} is not in ${s.section} defaults`);
});

test('schema: validation coerces ints, refuses out of range, wrong enums and unknown keys', () => {
  assert.deepEqual(validatePatch({ phone: { dataGb: '32', window: false, gpu: 'swiftshader_indirect', dnsServer: ' 223.5.5.5 ' } }), { phone: { dataGb: 32, window: false, gpu: 'swiftshader_indirect', dnsServer: '223.5.5.5' } });
  assert.equal(COMPONENT_DEFAULTS.dot.duplex, true);
  assert.deepEqual(validatePatch({ dot: { duplex: false } }), { dot: { duplex: false } });
  assert.throws(() => validatePatch({ dot: { duplex: 'false' } }), /true \/ false/);
  assert.throws(() => validatePatch({ phone: { dataGb: 4 } }), /不能小于 8/);
  assert.throws(() => validatePatch({ gate: { mode: 'yolo' } }), /只能是/);
  assert.throws(() => validatePatch({ phone: { api: 34 } }), /页面不能改/);
  // where the phone and the computer are kept (0.26.7: another drive when C: is full) is on the page
  assert.deepEqual(validatePatch({ phone: { home: ' D:\\dsh-phone ' }, computer: { home: '~/msb' } }), { phone: { home: 'D:\\dsh-phone' }, computer: { home: '~/msb' } });
  assert.throws(() => validatePatch({ qq: { token: 'x' } }), /页面不能改/);
  assert.deepEqual(validatePatch({ phone: { gpu: null } }), { phone: { gpu: null } });
});

test('settings file: merge, null removes, comments kept, a broken file is not overwritten unless asked', () => {
  writeFileSync(join(home, 'dsh-dot.json'), JSON.stringify({ _note: 'mine', phone: { dataGb: 16, _x: 1 }, memory: { dailyAt: '01:00' } }));
  writeSections({ phone: { gpu: 'host', dataGb: null } });
  const all = JSON.parse(readFileSync(join(home, 'dsh-dot.json'), 'utf8'));
  assert.deepEqual(all, { _note: 'mine', phone: { _x: 1, gpu: 'host' }, memory: { dailyAt: '01:00' } });
  writeFileSync(join(home, 'dsh-dot.json'), '{ "phone": ');
  assert.match(fileError(), /JSON/);
  assert.throws(() => writeSections({ phone: { gpu: 'host' } }), /not valid JSON/);
  writeSections({ phone: { gpu: 'host' } }, { overwriteBroken: true });
  assert.equal(fileError(), '');
  assert.equal(describe(JSON.parse(readFileSync(join(home, 'dsh-dot.json'), 'utf8'))).find((e) => e.key === 'gpu').value, 'host');
});

test('redaction: keys, tokens, bearer, url keys, phone numbers, e-mails', () => {
  const t = redact('{"apiKey":"abc123","x":"ok"} Authorization: Bearer abcdefgh12345 https://a.b/c?key=SECRET&q=1 call 13812345678 mail kevin@example.com sk-abcdefghijklmnop');
  assert.ok(!/abc123|abcdefgh12345|SECRET|kevin@example|abcdefghijklmnop/.test(t), t);
  assert.match(t, /138\*\*\*\*5678/);
  // the newer shapes (11-28) — built here, not written out: a whole token in the source reads as a leaked one to secret
  // scanners (GitGuardian flagged a sample JWT here, 11-29).
  const fill = (prefix, n, c = 'x') => `${prefix}${c.repeat(n)}`;
  const keys = [fill('sk-ant-api03-', 24), fill('sk-proj-', 20), fill('ghp_', 30), fill('github_pat_', 30), fill('glpat-', 20), fill('xoxb-', 20),
    fill('AKIA', 16, 'X'), ['eyJ', 'eyJ', ''].map((p) => fill(p, 16)).join('.')];
  const u = redact(`${keys.join(' ')} https://kevin:${'hunter'}2@git.example.com/r.git redis://:pw@x.y`);
  for (const k of keys) assert.ok(!u.includes(k.slice(-8)), `${k.slice(0, 6)}… → ${u}`);
  assert.ok(!/hunter2|:pw@/.test(u), u);
  assert.match(u, /https:\/\/\*\*\*:\*\*\*@git\.example\.com/);
  assert.deepEqual(redactSettings({ qq: { token: 't', owner: '1' }, computer: { apiKey: '' } }), { qq: { token: '***', owner: '1' }, computer: { apiKey: '' } });
});

/** Read a zip's entries back (deflate only, as written). */
function unzip(buf) {
  const out = {};
  let p = 0;
  while (buf.readUInt32LE(p) === 0x04034b50) {
    const size = buf.readUInt32LE(p + 18), raw = buf.readUInt32LE(p + 22), n = buf.readUInt16LE(p + 26), x = buf.readUInt16LE(p + 28);
    const name = buf.slice(p + 30, p + 30 + n).toString('utf8');
    const data = inflateRawSync(buf.slice(p + 30 + n + x, p + 30 + n + x + size));
    assert.equal(data.length, raw); assert.equal(crc32(data), buf.readUInt32LE(p + 14));
    out[name] = data.toString('utf8');
    p += 30 + n + x + size;
  }
  return out;
}

test('diagnostics zip: logs redacted, private files only when asked', () => {
  writeFileSync(join(home, 'dsh-dot.json'), JSON.stringify({ qq: { token: 'tok', owner: '12345' } }));
  writeFileSync(join(home, 'dsh-phone.log'), 'boot ok\nkey=abc https://x/?token=zzz\n');
  mkdirSync(join(home, 'phone'), { recursive: true });
  writeFileSync(join(home, 'phone', 'emulator.log'), Array.from({ length: 5000 }, (_, i) => `line ${i}`).join('\n'));
  const privateFiles = ['dsh-qq-audit.jsonl', 'dsh-phone-audit.jsonl', 'dsh-computer-audit.jsonl', 'dsh-phone-shade.json'];
  for (const file of privateFiles) writeFileSync(join(home, file), '{"text":"private fixture"}\n');
  const files = unzip(bundle({ home, status: { phone: { state: 'ready' } }, doctor: [{ name: '磁盘空间', level: 'ok', detail: '够' }], info: { plugin: '0.21.0' } }));
  assert.ok(files['logs/dsh-phone.log'].includes('boot ok'));
  assert.ok(!files['logs/dsh-phone.log'].includes('zzz'));
  assert.equal(files['logs/emulator.log'].split('\n').length, 3000);
  assert.match(files['settings.json'], /"token": "\*\*\*"/);
  assert.ok(!Object.keys(files).some((n) => n.startsWith('private/')));
  assert.ok(!Object.values(files).some((s) => s.includes('private fixture')));
  const priv = unzip(bundle({ home, withPrivate: true }));
  for (const file of privateFiles) assert.match(priv[`private/${file}`], /private fixture/);
  assert.ok(zip([{ name: 'a.txt', data: 'x' }]).length > 0);
});

test('summary: versions, states, doctor problems', () => {
  const s = summary({ status: { phone: { state: 'error', error: 'boom\nmore' }, computer: null }, doctor: [{ name: '下载源：电脑', level: 'bad', detail: '连不上 ghcr.io' }], info: { plugin: '0.21.0', dsh: 'x', os: 'win32', ramGb: 16 } });
  assert.match(s, /phone: error — boom/);
  assert.match(s, /computer: 关/);
  assert.match(s, /❌ 下载源：电脑/);
});

test('api: settings round trip, fixes, actions, unknown routes', async () => {
  writeFileSync(join(home, 'dsh-dot.json'), '{}');
  let accepted = null;
  const phone = { status: () => ({ state: 'needs-license' }), accept: () => { accepted = true; }, setStorage: (gb) => { accepted = gb; }, doctorInfo: () => null };
  const ctx = { get: (n) => (n === 'dshPhone' ? phone : undefined) };
  const api = createApi(ctx);
  const call = async (method, sub, body) => {
    let status, out = '';
    const req = { method, url: sub, async *[Symbol.asyncIterator]() { if (body) yield Buffer.from(JSON.stringify(body)); } };
    const res = { writeHead(s) { status = s; return this; }, end(b) { out = b; } };
    await api(req, res, sub);
    return { status, body: out && !Buffer.isBuffer(out) && out[0] === '{' ? JSON.parse(out) : out };
  };
  assert.equal((await call('GET', '/status')).body.status.phone.state, 'needs-license');
  assert.equal((await call('GET', '/status')).body.status.computer, null);
  const put = await call('PUT', '/settings', { patch: { phone: { gpu: 'swiftshader_indirect' } } });
  assert.equal(put.status, 200);
  assert.equal((await call('PUT', '/settings', { patch: { phone: { dataGb: 1 } } })).status, 400);
  assert.equal((await call('POST', '/fix/computer-image-cn')).status, 200);
  assert.match(readFileSync(join(home, 'dsh-dot.json'), 'utf8'), /volces/);
  assert.equal((await call('POST', '/action/phone-accept', { gb: 32 })).status, 200);
  assert.equal(accepted, true);
  assert.equal((await call('GET', '/nope')).status, 404);
  assert.equal((await call('GET', '/diag')).status, 200);
});

test('phone network/gpu helpers', () => {
  assert.equal(gpuMode('', 'win32'), 'swiftshader_indirect');
  assert.equal(gpuMode('', 'darwin'), 'auto');
  assert.equal(gpuMode('host', 'win32'), 'host');
  assert.match(connectivityCommands('cn')[0], /captive_portal_https_url https:\/\/connect\.rom\.miui\.com\/generate_204/);
  assert.match(connectivityCommands('google')[0], /settings delete global/);
  assert.match(connectivityCommands('https://example.com/204')[1], /http:\/\/example\.com\/204/);
  assert.equal(proxyArg(''), '');
  assert.equal(proxyArg('system', () => ({ HTTPS_PROXY: 'http://127.0.0.1:7890' })), 'http://127.0.0.1:7890');
  assert.equal(proxyArg('http://h:1'), 'http://h:1');
});

test('page: served with its script intact; diag/save writes under ~/.dsh/diag', async () => {
  const { pageHtml } = await import('../src/page/page.js');
  const html = pageHtml();
  assert.match(html, /<title>dot 设置<\/title>/);
  assert.ok(!html.slice(html.indexOf('<script>')).includes('${'), 'no stray template interpolation in the page script');
  const api = createApi({ get: () => undefined });
  let status, out;
  const req = { method: 'POST', url: '/diag/save', async *[Symbol.asyncIterator]() {} };
  await api(req, { writeHead(s) { status = s; return this; }, end(b) { out = JSON.parse(b); } }, '/diag/save');
  assert.equal(status, 200);
  assert.ok(out.file.startsWith(join(home, 'diag')));
  assert.ok(readFileSync(out.file).length > 100);
});

test('setup steps: live facts decide, acknowledgements are stored, off components are skipped', async () => {
  const { setupSteps } = await import('../src/page/api.js');
  writeFileSync(join(home, 'dsh-dot-setup.json'), '{}');
  const ctx = (phoneState) => ({ get: (n) => ({
    dshPhone: { status: () => ({ state: phoneState, progress: { text: '下载 1/2 MB' } }) },
    dshQq: { status: () => ({ state: 'stopped', connected: false, owner: '' }) },
  })[n] });
  let r = setupSteps(ctx('downloading'));
  const by = (id) => r.steps.find((x) => x.id === id);
  assert.equal(by('phone').state, 'working'); assert.equal(by('phone').detail, '下载 1/2 MB');
  assert.equal(by('computer').state, 'skip');
  assert.equal(by('qq').detail, '还没填你的 QQ 号');
  assert.equal(r.done, false);
  r = setupSteps(ctx('ready'), { doctorAck: true, componentsAck: true, qqSkip: true });
  assert.ok(r.done, JSON.stringify(r.steps));
  assert.equal(setupSteps(ctx('error')).steps.find((x) => x.id === 'phone').state, 'blocked');
});

test('api: danger zone actions reach the phone; setup only stores known flags', async () => {
  let rebuilt = null;
  const api = createApi({ get: (n) => (n === 'dshPhone' ? { status: () => ({ state: 'ready' }), rebuild: async (o) => { rebuilt = o; } } : undefined) });
  const call = async (method, sub, body) => { let status, out; await api({ method, url: sub, async *[Symbol.asyncIterator]() { if (body) yield Buffer.from(JSON.stringify(body)); } }, { writeHead(s) { status = s; return this; }, end(b) { out = JSON.parse(b); } }, sub); return { status, out }; };
  assert.equal((await call('POST', '/action/phone-rebuild', { gb: 32 })).status, 200);
  assert.deepEqual(rebuilt, { gb: 32 });
  // reset: scheduled for the next start, listed with the settings, and cancellable
  assert.equal((await call('POST', '/action/reset', { level: 'nope' })).out.error, '没有这个重置等级');
  assert.equal((await call('POST', '/action/reset', { level: 'all' })).out.error, '先在框里输入 dot', 'the confirmation is checked on the server too');
  assert.match((await call('POST', '/action/reset', { level: 'all', confirm: 'dot' })).out.message, /^已安排「记忆 \+ 表情包和日志」：重启 DeepSeek Harness 后生效。旧数据会挪进 .*dsh-dot-resets\/时间/);
  const listed = (await call('GET', '/settings')).out.reset;
  assert.deepEqual(listed.levels.map((l) => l.id), ['memory', 'all']);
  assert.equal(listed.pending.level, 'all');
  assert.equal((await call('POST', '/action/reset-cancel')).out.message, '已取消安排的重置');
  assert.equal((await call('GET', '/settings')).out.reset.pending, null);
  assert.equal((await call('POST', '/action/qq-owner', { number: '1' })).out.error, 'QQ组件没开（在 dsh 的插件页打开）');
  await call('PUT', '/setup', { doctorAck: true, evil: 'x', dismissed: 'yes' });
  const saved = JSON.parse(readFileSync(join(home, 'dsh-dot-setup.json'), 'utf8'));
  assert.equal(saved.doctorAck, true); assert.equal(saved.evil, undefined); assert.equal(saved.dismissed, undefined);
});

test('direct status exposes only runtime counts to the owner page', async () => {
  const { statusOf } = await import('../src/page/api.js');
  const directStatus = () => ({ ready: true, error: null, thinking: 1, inFlight: 1, jobs: 0, decisions: 3,
    overlap: 1, confirmed: 1, stale: 1, progress: 1, returned: 3, failures: 1, private: 'never on the page', selection: { model: 'local' } });
  const { dot } = statusOf({ get: n => n === 'dshDotTrunk' ? { directStatus } : null });
  assert.deepEqual(dot, { state: 'ready', mode: 'direct', error: null, thinking: 1, inFlight: 1, jobs: 0,
    decisions: 3, overlap: 1, confirmed: 1, stale: 1, progress: 1, returned: 3, failures: 1 });
  assert.deepEqual(validatePatch({ dot: { direct: true } }), { dot: { direct: true } });
  assert.equal(COMPONENT_DEFAULTS.dot.direct, false);
});
