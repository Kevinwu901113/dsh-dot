// dsh-dot/phone agent: the jar shipped is the build of the sources in the repo; frames; the host's side over a fake
// adb and a fake socket — pushed when the phone has another build, started, asked, restarted after it dies.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AGENT_INFO, AGENT_JAR, createAgent, frame, frameReader } from '../src/phone/agent.js';
import { agentSource } from '../scripts/phone-agent-source.mjs';
import { agentOr } from '../src/phone/phone.js';

test('phone agent: vendor/dsh-dot-phone.jar is the build of android/phone-agent as it is (else: scripts/build-phone-agent.sh)', () => {
  const info = JSON.parse(readFileSync(AGENT_INFO, 'utf8'));
  assert.equal(info.source, agentSource(), 'the Java sources changed since the jar was built');
  assert.equal(createHash('sha256').update(readFileSync(AGENT_JAR)).digest('hex'), info.sha256);
  assert.equal(info.version, JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version);
});

test('phone agent: frames are a 4-byte length and the bytes, whole however the stream cuts them', () => {
  const bytes = Buffer.concat([frame('pong 1.0.0 abc'), frame(''), frame('鲸鱼')]);
  const read = frameReader(), got = [];
  for (let i = 0; i < bytes.length; i += 3) got.push(...read(bytes.subarray(i, i + 3)));
  assert.deepEqual(got.map(String), ['pong 1.0.0 abc', '', '鲸鱼']);
});

/** A phone with the agent on it: adb answers, the agent answers on each socket; `alive = false` and it is gone. */
function phone({ have = '' } = {}) {
  const info = { version: '1.0.0', source: 'src1', sha256: createHash('sha256').update('JAR').digest('hex') };
  const p = { adb: [], spawned: [], cmds: [], audits: [], alive: true, have, t: 1 };
  p.agent = createAgent({
    adb: async (args) => { p.adb.push(args.join(' ')); if (args[1]?.startsWith('sha256sum')) return { stdout: p.have ? `${p.have}  /data/local/tmp/dsh-dot-phone.jar\n` : '' }; if (args[0] === 'push') p.have = info.sha256; if (args[0] === 'forward' && args[1] === 'tcp:0') return { stdout: '41234\n' }; return { stdout: '' }; },
    spawn: (args) => { const c = Object.assign(new EventEmitter(), { kill() { c.emit('exit', 0); } }); p.spawned.push(args.join(' ')); p.child = c; return c; },
    connect: () => {
      const s = new EventEmitter(), read = frameReader();
      s.write = (b) => { for (const f of read(b)) { const cmd = String(f); p.cmds.push(cmd); setImmediate(() => { if (!p.alive) { s.emit('close'); return; } s.emit('data', frame(cmd === 'ping' ? 'pong dsh-dot-phone src1' : cmd === 'bad' ? 'ERR:unknown command bad' : cmd === 'partial' ? 'ERR:input-unconfirmed' : `{"echo":"${cmd}"}`)); }); } };
      s.destroy = () => { if (!s.gone) { s.gone = true; s.emit('close'); } }; s.off = s.removeListener;
      setImmediate(() => (p.alive ? s.emit('connect') : s.emit('error', new Error('ECONNREFUSED'))));
      return s;
    },
    info: () => info, jar: () => Buffer.from('JAR'), audit: (e) => p.audits.push(e), sleep: async () => {}, now: () => p.t, timeoutMs: 500,
  });
  return p;
}

test('phone agent: pushed once when the phone has another build, started over adb, asked one command at a time', async () => {
  const p = phone({ have: 'old' });
  assert.deepEqual(await p.agent.json('dump display=0'), { echo: 'dump display=0' });
  assert.ok(p.adb.some((a) => a.startsWith('push ') && a.endsWith(' /data/local/tmp/dsh-dot-phone.jar')), 'pushed');
  assert.ok(p.adb.some((a) => a.includes("pkill -f '[d]ev\\.dshdot\\.phone\\.Main'")), 'an older one stopped first');
  assert.deepEqual(p.spawned, ['shell CLASSPATH=/data/local/tmp/dsh-dot-phone.jar app_process / dev.dshdot.phone.Main --socket=dsh-dot-phone']);
  assert.ok(p.agent.up);
  const [a, b] = await Promise.all([p.agent.text('tap x=1 y=2'), p.agent.text('key name=BACK')]);
  assert.deepEqual([a, b], ['{"echo":"tap x=1 y=2"}', '{"echo":"key name=BACK"}']);
  await assert.rejects(p.agent.call('bad'), /^Error: unknown command bad$/, 'its error, in its words');
  await assert.rejects(agentOr(() => p.agent.call('partial'), () => assert.fail('would repeat a touch'), { act: true }), (err) => err.unknown);
  assert.ok(p.agent.up, 'an error answer is not a broken agent');
  // the same build already there: not pushed again
  const q = phone({ have: createHash('sha256').update('JAR').digest('hex') });
  await q.agent.call('ping');
  assert.ok(!q.adb.some((x) => x.startsWith('push ')));
});

test('phone agent: when it dies the call fails (the caller goes over adb), it is said once, and it is started again after a pause that grows', async () => {
  const p = phone();
  await p.agent.call('ping');
  p.alive = false;
  await assert.rejects(p.agent.call('dump display=0'));
  assert.equal(p.agent.up, false);
  await assert.rejects(p.agent.call('dump display=0'), /restarting/, 'within the pause: not tried');
  p.t += 1000;
  await assert.rejects(p.agent.call('dump display=0'), /did not answer/, 'tried, still dead');
  assert.deepEqual(p.audits.map((e) => e.kind), ['phone-agent-down', 'phone-agent-down'], 'said again only when the reason changes');
  p.t += 1500;
  await assert.rejects(p.agent.call('x'), /restarting/, 'the pause has grown to 2 s');
  p.t += 1000; p.alive = true;
  assert.deepEqual(await p.agent.json('x'), { echo: 'x' });
  assert.equal(p.audits.at(-1).kind, 'phone-agent-up');
  assert.equal(p.audits.at(-1).after, 3500);
  // closed with the phone: the forward removed; the next call starts it again
  await p.agent.close();
  assert.ok(p.adb.includes('forward --remove tcp:41234'));
  assert.equal(p.agent.up, false);
  await p.agent.call('ping');
  assert.ok(p.agent.up);
  await p.agent.dispose();
  await assert.rejects(p.agent.call('ping'), /stopped/);
});

test('phone agent: a watch that has sent nothing, not even its empty frames, for quietMs is closed (to be made again)', async () => {
  const p = phone();
  let closed = false;
  await p.agent.listen('watch display=2', () => {}, () => { closed = true; }, { quietMs: 30 });
  await new Promise((r) => setTimeout(r, 60));
  assert.ok(closed);
});

test('phone agent: a watched display\'s lines that only changed their time are not news; a new line is (needs a JDK, else skipped)', async (t) => {
  const { execFileSync } = await import('node:child_process');
  const { mkdtempSync, cpSync, mkdirSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  try { execFileSync('javac', ['-version'], { stdio: 'ignore' }); } catch { t.skip('no javac'); return; }
  const dir = mkdtempSync(join(tmpdir(), 'lines-')), pkg = join(dir, 'dev/dshdot/phone');
  mkdirSync(pkg, { recursive: true });
  cpSync(new URL('../android/phone-agent/src/dev/dshdot/phone/Lines.java', import.meta.url), join(pkg, 'Lines.java'));
  cpSync(new URL('./java/LinesCheck.java', import.meta.url), join(pkg, 'LinesCheck.java'));
  execFileSync('javac', ['-encoding', 'UTF-8', join(pkg, 'Lines.java'), join(pkg, 'LinesCheck.java')], { stdio: 'ignore' });
  const out = execFileSync('java', ['-Dfile.encoding=UTF-8', '-Dstdout.encoding=UTF-8', '-cp', dir, 'dev.dshdot.phone.LinesCheck'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().split('\n');
  assert.deepEqual(out, ['[]', '[阿青,QX7052刚刚朋友在线,, 周末羽毛球（？,未读39条消息,小周: 昨天那份表刚刚有群友在线,, 39]', '||false|false']);
});

test('phone agent P1: a press the agent got and did not answer for is not pressed again over adb — said as not known; a read, or a press the agent never got, still goes over adb', async () => {
  const p = phone();
  await p.agent.call('ping');
  p.alive = false;
  const lost = await p.agent.call('tap x=1 y=2').catch((e) => e);
  assert.equal(lost.sent, true, 'written, then the connection broke: it may have run');
  const early = await p.agent.call('tap x=1 y=2').catch((e) => e);
  assert.match(early.message, /restarting/); assert.ok(!early.sent, 'never written');
  const overAdb = [];
  const slow = (what) => async () => { overAdb.push(what); return 'adb'; };
  const sent = () => Promise.reject(Object.assign(new Error('no answer to tap in 15000 ms'), { sent: true }));
  await assert.rejects(agentOr(sent, slow('tap'), { act: true }), (e) => e.unknown === true && /可能已经做了/.test(e.message));
  assert.deepEqual(overAdb, [], 'not pressed twice');
  assert.equal(await agentOr(() => Promise.reject(early), slow('tap'), { act: true }), 'adb', 'the agent never got it: over adb');
  assert.equal(await agentOr(sent, slow('dump')), 'adb', 'a read is asked again over adb');
  assert.equal(await agentOr(() => Promise.reject(new Error('bad target')), slow('key'), { act: true }), 'adb', 'an error answer: the agent said it did not do it');
  assert.deepEqual(overAdb, ['tap', 'dump', 'key']);
});
