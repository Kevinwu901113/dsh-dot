import test from 'node:test';
import assert from 'node:assert/strict';
import { compactionCheck, diagnose, report, hostDeps, noRoom, phoneNeedGb, computerNeedGb, freeBytesAt, existingDir } from '../src/doctor.js';
import { progressView } from '../src/phone/phone.js';
import DshComputerSubprocess, { notReady } from '../src/computer/subprocess.js';

const GB = 1024 ** 3;

test('doctor: compaction follows the mounted preset and exact model, including explicit opt-outs', () => {
  const route = { provider: 'one', model: 'same' };
  const agent = { ctx: {}, model: { current: () => route } };
  const check = config => compactionCheck(agent, { composedPreset: () => 'dot-chat', serviceFor: () => ({ config }) });
  const old = { retainTokens: 24000 };
  const current = { retainTail: true, retainRatio: 0.04 };
  assert.match(check(old).detail, /24000/);
  assert.match(check(current).detail, /近期原文.*4%/);
  assert.equal(check({ ...current, modelPolicies: [{ ...route, provider: 'two', retainTail: false }] }).level, 'ok');
  const disabled = check({ ...current, modelPolicies: [{ ...route, retainTail: false }] });
  assert.equal(disabled.level, 'warn');
  assert.match(disabled.detail, /模型覆盖.*近期引用/);
  assert.match(check({ ...old, retainTail: false, modelPolicies: [{ ...route, retainTail: true, retainRatio: 0.05 }] }).detail, /模型覆盖.*5%/);
  assert.match(check({ ...current, modelPolicies: [{ ...route, retainTokens: 12000 }] }).detail, /12000/);
  assert.equal(check({ ...current, auto: false }).level, 'warn');
  assert.equal(check({ ...old, retainTail: false }).level, 'warn');
});

test('doctor: no session, missing preset and unknown settings never report a healthy default', () => {
  assert.match(compactionCheck().detail, /尚未载入/);
  assert.match(compactionCheck({}, { composedPreset: () => 'other' }).detail, /dot-chat/);
  const presets = { composedPreset: () => 'dot-chat' };
  assert.equal(compactionCheck({}, presets).level, 'warn');
  presets.serviceFor = () => ({ config: { retainRatio: 0.04, modelPolicies: [{ provider: 'one', model: 'a' }] } });
  assert.match(compactionCheck({}, presets).detail, /模型未确定/);
});

/** A fake Windows host: commands answered from a table (by "cmd arg0"), the rest fail. */
function windows({ hypervisor = 'True', freeGb = 100, totalGb = 16, commitGb = 20, netstat = '', tasks = {}, curl = '200' } = {}) {
  return hostDeps({
    os: 'win32', arch: 'x64', totalmem: () => totalGb * GB, freemem: () => 8 * GB,
    statfs: () => ({ bavail: freeGb * GB / 4096, bsize: 4096 }), exists: () => false, canRw: () => true, proxyEnv: () => ({}),
    exec: async (cmd, args) => {
      if (cmd === 'powershell' && /HypervisorPresent/.test(args.at(-1))) return { stdout: hypervisor };
      if (cmd === 'powershell' && /FreeVirtualMemory/.test(args.at(-1))) return { stdout: `${commitGb * 1024 * 1024} ${(commitGb + 4) * 1024 * 1024}` };
      if (cmd === 'netstat') return { stdout: netstat };
      if (cmd === 'tasklist') { const pid = /PID eq (\d+)/.exec(args[1])[1]; return { stdout: `"${tasks[pid] ?? 'x.exe'}","${pid}"` }; }
      if (cmd === 'curl') { if (curl === 'fail') throw new Error('could not resolve'); return { stdout: curl }; }
      throw new Error(`unexpected ${cmd}`);
    },
  });
}
const phone = { installed: false, running: false, ramMb: 3072, dataGb: 16, port: 5554, adbPort: 5137, paths: { emulator: 'C:/x/emulator.exe' } };
const computer = { installed: false, memory: '4G', rootDisk: '16G', image: 'ghcr.io/agent-infra/sandbox:latest' };
const levels = (items) => Object.fromEntries(items.map((i) => [i.name, i.level]));

test('doctor: a healthy Windows host passes', async () => {
  const items = await diagnose({ phone, computer, home: 'C:/Users/a/.dsh' }, windows({ totalGb: 32, commitGb: 40 }));
  assert.ok(items.every((i) => i.level === 'ok'), report(items));
  assert.match(report(items), /都没问题/);
});

test('doctor: no WHPX, a full disk, a small page file, BlueStacks on 5555, no route to Google — each with its fix', async () => {
  const netstat = '  TCP    127.0.0.1:5037   0.0.0.0:0  LISTENING  111\r\n  TCP    0.0.0.0:5555   0.0.0.0:0  LISTENING  222\r\n';
  const items = await diagnose({ phone, computer, home: 'C:/Users/a/.dsh' }, windows({ hypervisor: 'False', freeGb: 20, commitGb: 7, netstat, tasks: { 111: 'MuMuPlayer-adb.exe', 222: 'HD-Player.exe' }, curl: 'fail' }));
  const l = levels(items);
  assert.equal(l['硬件虚拟化'], 'bad');
  assert.equal(l['磁盘空间'], 'bad');
  assert.equal(l['可提交内存（页面文件）'], 'bad');
  assert.equal(l['模拟器端口'], 'bad');
  assert.equal(l['下载源：手机'], 'bad');
  const text = report(items);
  assert.match(text, /HypervisorPlatform/);
  assert.match(text, /5555 被 HD-Player\.exe 占了[\s\S]*phone\.port 为 5556/);
  assert.match(text, /5037 被 MuMuPlayer-adb\.exe 占着.*5137，不受影响/);
  assert.match(text, /^dot 体检：6 项会导致装不上/);
  assert.ok(text.indexOf('❌') < text.indexOf('✅'), 'problems first');
});

test('doctor: nothing left to install means no download or disk demands; phone off skips its ports', async () => {
  const items = await diagnose({ phone: null, computer: { ...computer, installed: true }, home: '/h' }, windows({ freeGb: 3 }));
  assert.ok(!items.some((i) => i.name.startsWith('下载源')));
  assert.equal(levels(items)['磁盘空间'], 'ok');
  assert.ok(!items.some((i) => /端口/.test(i.name)));
});

test('doctor: Linux without /dev/kvm', async () => {
  const items = await diagnose({ phone, computer: null, home: '/h' }, hostDeps({ os: 'linux', exists: () => false, totalmem: () => 64 * GB, statfs: () => ({ bavail: 1e9, bsize: 4096 }), exec: async () => ({ stdout: '200' }), proxyEnv: () => ({}) }));
  assert.equal(levels(items)['硬件虚拟化'], 'bad');
});

test('phone download progress: MB, percent and a rough ETA', () => {
  const v = progressView({ what: 'system image', done: 500 * 1048576, total: 1500 * 1048576, startedAt: 0 }, 100_000);
  assert.equal(v.pct, 33);
  assert.equal(v.etaMin, 3);
  assert.equal(v.text, '下载系统镜像 500/1500 MB，约 3 分钟');
});

test('computer subprocess: a booting or failed computer fails a command at once instead of holding the turn', async () => {
  const vm = { isReady: false, error: null, lockFile: '/nonexistent/lock', status: () => ({ state: 'starting', stage: 'downloading' }), backend: {} };
  const sp = Object.create(DshComputerSubprocess.prototype);
  sp.vm = vm; sp.backend = vm.backend;
  const t0 = Date.now();
  await assert.rejects(sp.resolveExecutable('ls', {}, undefined), /电脑还在下载中.*不用等/);
  assert.throws(() => sp.holdUntilReady(['x']), /电脑还在下载中/);
  assert.ok(Date.now() - t0 < 1000);
  vm.error = new Error('no hypervisor');
  await assert.rejects(sp.resolveExecutable('ls', {}, undefined), /电脑出错了.*no hypervisor/);
  assert.match(notReady({ state: 'starting' }), /电脑还在开机中/);
});

test('doctor: a running phone is not counted again against the page file; a crash suggests software rendering', async () => {
  const items = await diagnose({ phone: { ...phone, installed: true, running: true, crashed: 3221225477, gpu: 'auto' }, computer: { ...computer, installed: true, running: false }, home: 'C:/h' }, windows({ totalGb: 16, commitGb: 7.5 }));
  const commit = items.find((i) => i.name === '可提交内存（页面文件）');
  assert.equal(commit.level, 'warn', commit.detail); // 4 GB computer pending, 7.5 free: tight, not failing
  const crash = items.find((i) => i.name === '手机崩溃');
  assert.equal(crash.action.id, 'phone-gpu-software');
});

test('doctor: an unreachable ghcr.io offers the mainland mirror', async () => {
  const items = await diagnose({ phone: null, computer: { ...computer, image: 'ghcr.io/agent-infra/sandbox:latest' }, home: 'C:/h' }, windows({ curl: 'fail' }));
  assert.equal(items.find((i) => i.name === '下载源：电脑').action.id, 'computer-image-cn');
});

test('doctor: not enough room where the phone / computer goes is said before installing, and only when clearly short', () => {
  // the need: what is not there yet (the SDK pieces 6, her storage), the computer's image 4 + half its disk
  assert.equal(phoneNeedGb({ sdk: true, avd: true, dataGb: 16 }), 22);
  assert.equal(phoneNeedGb({ sdk: false, avd: true, dataGb: 32 }), 32);
  assert.equal(phoneNeedGb({ sdk: false, avd: false, dataGb: 16 }), 0);
  assert.equal(computerNeedGb({ rootDisk: '16G' }), 12);
  assert.equal(computerNeedGb({ rootDisk: '32768M' }), 20);
  const phoneMsg = noRoom({ device: 'phone', dir: 'C:\\Users\\a\\.dsh\\phone', free: 3.2 * GB, needGb: 22, detail: '下载约 2 GB + 模拟器和系统约 4 GB + 存储 16 GB', os: 'win32' });
  assert.match(phoneMsg, /^空间不够：C:\\Users\\a\\.dsh\\phone 所在的盘只剩 3\.2 GB，装手机大约要 22 GB（下载约 2 GB/);
  assert.match(phoneMsg, /「手机·资源 → 安装位置」（phone\.home）/);
  assert.match(phoneMsg, /例如 D:\\dsh-phone/);
  const pcMsg = noRoom({ device: 'computer', dir: '/home/a/.microsandbox', free: 5 * GB, needGb: 12, os: 'linux' });
  assert.match(pcMsg, /只剩 5\.0 GB，下载镜像、新建电脑大约要 12 GB/);
  assert.match(pcMsg, /「电脑 → 数据位置」（computer\.home）/);
  assert.doesNotMatch(pcMsg, /D:/, 'the Windows example only on Windows');
  // enough, merely tight, or not known: nothing to say (a hint, not a gate)
  assert.equal(noRoom({ device: 'phone', dir: '/x', free: 22 * GB, needGb: 22 }), '');
  assert.equal(noRoom({ device: 'phone', dir: '/x', free: 23 * GB, needGb: 22 }), '', 'tight is not short');
  assert.equal(noRoom({ device: 'phone', dir: '/x', free: null, needGb: 22 }), '', 'statfs unavailable');
  assert.equal(noRoom({ device: 'phone', dir: '/x', free: 0, needGb: 0 }), '', 'nothing to install');
  // free space: of the nearest folder that exists; a statfs that throws or is missing is "not known"
  assert.equal(existingDir('/a/b/c', (d) => d === '/a'), '/a');
  const seen = [];
  assert.equal(freeBytesAt('/a/b/c', (d) => { seen.push(d); return { bavail: 10, bsize: 4096 }; }, (d) => d === '/a'), 40960);
  assert.deepEqual(seen, ['/a']);
  assert.equal(freeBytesAt('/a', () => { throw new Error('ENOSYS'); }, () => true), null);
  assert.equal(freeBytesAt('/a', null, () => true), null);
});

test('doctor: a phone or computer kept on another drive is checked for room there', async () => {
  const room = { 'D:/dsh-phone': 100, 'C:/h': 3 };
  const deps = windows({ totalGb: 32, commitGb: 40 });
  deps.statfs = (p) => ({ bavail: (room[p] ?? 50) * GB / 4096, bsize: 4096 });
  deps.exists = (p) => p in room;
  const items = await diagnose({ phone: { ...phone, home: 'D:/dsh-phone' }, computer: null, home: 'C:/h' }, deps);
  const disks = items.filter((i) => i.name.startsWith('磁盘空间'));
  assert.deepEqual(disks.map((i) => [i.name, i.level]), [['磁盘空间（C:/h）', 'ok'], ['磁盘空间（D:/dsh-phone）', 'ok']]);
  assert.match(disks[1].detail, /手机/);
  // the same phone kept in DSH_HOME on a nearly full C: is a problem, with the setting named in the fix
  const bad = (await diagnose({ phone, computer: null, home: 'C:/h' }, deps)).find((i) => i.name === '磁盘空间');
  assert.equal(bad.level, 'bad');
  assert.match(bad.fix, /phone\.home \/ computer\.home/);
});

test('guest disks: df available blocks inside the two devices, no wake-up or invented zero', async () => {
  const { doctorFor, guestDisks } = await import('../src/doctor.js');
  const pc = { isReady: true, backend: { rootShell: async (cmd) => {
    assert.equal(cmd, 'df -k /');
    return 'Filesystem 1K-blocks Used Available Use% Mounted on\noverlay 4038336 4028344 9992 100% /';
  } } };
  const mobile = { isReady: true, adbExec: async (args) => {
    assert.deepEqual(args, ['shell', 'df', '-k', '/data']);
    return { stdout: '/dev/block/dm-44 32847728 7982128 24718144 25% /data/user/0\r\n' };
  } };
  const items = await doctorFor({ phone: mobile, computer: pc, home: 'C:/x' }, windows());
  const root = items.find(i => i.name === '电脑根盘');
  assert.equal(root.level, 'warn'); assert.match(root.detail, /9.8 MiB/);
  assert.match(items.find(i => i.name === '手机数据盘').detail, /23.6 GiB/);
  let calls = 0;
  mobile.adbExec = async () => { calls++; throw Error('offline'); };
  pc.backend.rootShell = async () => 'not df';
  assert.deepEqual(await guestDisks({ computer: pc, phone: mobile }), []);
  mobile.isReady = false;
  assert.deepEqual(await guestDisks({ phone: mobile }), []);
  assert.equal(calls, 1);
});
