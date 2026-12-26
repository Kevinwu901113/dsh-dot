// dsh-dot/doctor: before (and whenever) her phone and computer are installed, check what the host
// has to give them — hardware virtualization, disk, memory (Windows: commit charge), the adb and
// emulator ports, the download servers — and say in plain words what is wrong and the command that
// fixes it. The dot page's check and `/phone doctor` run it.
import { execFile } from 'node:child_process';
import { accessSync, constants, existsSync, statfsSync } from 'node:fs';
import { arch, freemem, platform, totalmem } from 'node:os';
import { dirname } from 'node:path';
import { promisify } from 'node:util';
import { systemProxyEnv } from './computer/backends/proxy.js';

const run = promisify(execFile);
const GB = 1024 ** 3;
const gb = (bytes) => `${(bytes / GB).toFixed(bytes < 10 * GB ? 1 : 0)} GB`;
const parseGb = (v) => { const m = /^(\d+(?:\.\d+)?)\s*([GM])?/i.exec(String(v ?? '')); return m ? Number(m[1]) / (m[2]?.toUpperCase() === 'M' ? 1024 : 1) : 0; };

/** One finding: level ok | warn | bad, what was seen, and (when not ok) how to fix it. */
const item = (name, level, detail, fix = '', action = null) => ({ name, level, detail, fix, ...(action ? { action } : {}) });
/** One-click fixes the dot page (and /phone doctor fix <id>) can apply: settings written to dsh-dot.json. */
export const FIXES = {
  'computer-image-cn': { label: '电脑改用国内镜像', section: 'computer', values: { image: 'enterprise-public-cn-beijing.cr.volces.com/vefaas-public/all-in-one-sandbox:latest' }, apply: 'restart-dsh' },
  'phone-gpu-software': { label: '手机改用软件渲染', section: 'phone', values: { gpu: 'swiftshader_indirect' }, apply: 'restart-phone' },
  'phone-connectivity-cn': { label: '手机联网检测改用国内地址', section: 'phone', values: { connectivityCheck: 'cn' }, apply: 'restart-phone' },
  'phone-adb-port': { label: '手机 adb 换到 5139 端口', section: 'phone', values: { adbPort: 5139 }, apply: 'restart-phone' },
};

/**
 * Everything the doctor needs from the outside, injectable for tests:
 * { os, arch, exec(cmd, args, opts) → { stdout }, statfs(path) → { bavail, bsize }, totalmem(), freemem(), exists(path), canRw(path), env }
 */
export function hostDeps(over = {}) {
  return {
    os: platform(), arch: arch(), totalmem, freemem,
    exec: (cmd, args, opts = {}) => run(cmd, args, { timeout: 15_000, windowsHide: true, ...opts }),
    statfs: (p) => statfsSync(p),
    exists: existsSync,
    canRw: (p) => { try { accessSync(p, constants.R_OK | constants.W_OK); return true; } catch { return false; } },
    proxyEnv: () => ({ ...process.env, ...systemProxyEnv() }),
    ...over,
  };
}

async function checkVirtualization(h, phone) {
  const name = '硬件虚拟化';
  if (h.os === 'darwin') {
    if (h.arch === 'arm64') return item(name, 'ok', 'Apple silicon');
    const out = await h.exec('sysctl', ['-n', 'kern.hv_support']).then((r) => r.stdout.trim(), () => '');
    return out === '1' ? item(name, 'ok', 'Intel Mac, Hypervisor.framework 可用') : item(name, 'bad', 'Intel Mac 没有 Hypervisor.framework', '这台 Mac 跑不了手机和电脑虚拟机');
  }
  if (h.os === 'linux') {
    if (!h.exists('/dev/kvm')) return item(name, 'bad', '没有 /dev/kvm', 'BIOS 里打开 VT-x / AMD-V；云服务器要选支持嵌套虚拟化的机型');
    return h.canRw('/dev/kvm') ? item(name, 'ok', '/dev/kvm 可用') : item(name, 'bad', '/dev/kvm 没有读写权限', 'sudo usermod -aG kvm $USER，然后重新登录');
  }
  if (h.os === 'win32') {
    const fix = '用管理员 PowerShell 运行：\nEnable-WindowsOptionalFeature -Online -FeatureName HypervisorPlatform -All -NoRestart\nbcdedit /set "{current}" hypervisorlaunchtype auto\n然后重启；还不行就进 BIOS 打开 VT-x / AMD-V（SVM）';
    // The emulator's own check is the most direct, once it is installed.
    const emulator = phone?.paths?.emulator;
    if (emulator && h.exists(emulator)) {
      const r = await h.exec(emulator, ['-accel-check']).then((x) => ({ ok: true, out: x.stdout }), (e) => ({ ok: false, out: String(e.stdout || e.message) }));
      const said = r.out.trim().split(/\r?\n/).filter(Boolean).slice(-1)[0] ?? '';
      return r.ok ? item(name, 'ok', `模拟器自检通过（${said}）`) : item(name, 'bad', `模拟器自检失败：${said}`, fix);
    }
    const out = await h.exec('powershell', ['-NoProfile', '-NonInteractive', '-Command', '(Get-CimInstance Win32_ComputerSystem).HypervisorPresent']).then((r) => r.stdout.trim(), () => '');
    if (/true/i.test(out)) return item(name, 'ok', 'Windows 虚拟机监控程序在运行（WHPX）');
    if (/false/i.test(out)) return item(name, 'bad', 'Windows 虚拟机监控程序没开（WHPX）', fix);
    return item(name, 'warn', '查不到虚拟化状态', fix);
  }
  return item(name, 'warn', `没见过的系统 ${h.os}`);
}

// What a phone / computer not installed yet takes on disk, in GB: the doctor's estimate, and the one the phone's install
// and the computer's first pull check against before they start (one estimate, so the two never disagree).
/** The phone: the SDK pieces (downloads 2 + emulator and system image 4) when not installed, her storage when not created. */
export const phoneNeedGb = ({ sdk = true, avd = true, dataGb = 16 } = {}) => (sdk ? 6 : 0) + (avd ? Number(dataGb || 16) : 0);
/** The computer (microsandbox): the image (about 4) and her disk, which grows as it is used (counted at half its size). */
export const computerNeedGb = ({ rootDisk = '16G' } = {}) => 4 + Math.ceil(parseGb(rootDisk || '16G') / 2);
/** The nearest folder of `dir` that exists: a folder not made yet is on the volume of its parent. */
export function existingDir(dir, exists = existsSync) {
  let d = String(dir ?? '');
  for (let i = 0; i < 64 && d && !exists(d); i++) { const up = dirname(d); if (up === d) break; d = up; }
  return d;
}
/** Free bytes on the volume `dir` is (or will be) on; null when that cannot be told (no statfs, or it throws). */
export function freeBytesAt(dir, statfs = statfsSync, exists = existsSync) {
  try { if (typeof statfs !== 'function') return null; const s = statfs(existingDir(dir, exists)); const n = Number(s.bavail) * Number(s.bsize); return Number.isFinite(n) ? n : null; } catch { return null; }
}
const ROOM = {
  phone: { what: '装手机', setting: '手机·资源 → 安装位置', key: `phone.home`, after: '重启 dsh（只是清理了空间的话，/phone retry 就行）' },
  computer: { what: '下载镜像、新建电脑', setting: '电脑 → 数据位置', key: `computer.home`, after: '重启 dsh' },
};
/**
 * Before the phone is installed / the computer's image is pulled: is there clearly not enough room where it goes?
 * → '' (enough, merely tight, or not known: a hint, not a gate) or the one message that step fails with.
 * @param {object} a
 * @param {'phone'|'computer'} a.device
 * @param {string} a.dir      the folder it goes in
 * @param {number|null} a.free  free bytes there (freeBytesAt); null = not known
 * @param {number} a.needGb   phoneNeedGb / computerNeedGb
 * @param {string} [a.detail] what the need is made of, e.g. 下载约 2 GB + 系统约 4 GB + 存储 16 GB
 */
export function noRoom({ device, dir, free, needGb, detail = '', os = platform() }) {
  const r = ROOM[device];
  if (!r || free == null || !Number.isFinite(free) || !(needGb > 0) || free >= needGb * GB) return '';
  return `空间不够：${dir} 所在的盘只剩 ${gb(free)}，${r.what}大约要 ${needGb} GB${detail ? `（${detail}）` : ''}。清理出空间，或在 dot 页面的设置里把「${r.setting}」（${r.key}）改到空间够的盘${os === 'win32' ? `（例如 D:\\dsh-${device}）` : ''}，然后${r.after}。`;
}

/** Free disk where her phone/computer live, against what a not-yet-installed one will take. */
function checkDisk(h, where, needs) {
  const name = '磁盘空间';
  let free;
  try { const s = h.statfs(where); free = Number(s.bavail) * Number(s.bsize); } catch (err) { return item(name, 'warn', `查不到 ${where} 的剩余空间（${err.message}）`); }
  const need = needs.reduce((a, n) => a + n.gb, 0) * GB;
  const what = needs.map((n) => `${n.what} 约 ${n.gb} GB`).join('，');
  if (!needs.length) return item(name, free < 2 * GB ? 'warn' : 'ok', `剩余 ${gb(free)}`, free < 2 * GB ? '空间快满了，手机和电脑写不下东西会出错；清理一下' : '');
  if (free < need) return item(name, 'bad', `剩余 ${gb(free)}，还要装的：${what}`, `清理出 ${gb(need - free)} 以上；或把手机存储设小：/phone accept 8；或在设置里把手机、电脑放到别的盘（phone.home / computer.home）`);
  if (free < need + 5 * GB) return item(name, 'warn', `剩余 ${gb(free)}，装完只剩 ${gb(free - need)}（${what}）`, '装得下，但余量很少');
  return item(name, 'ok', `剩余 ${gb(free)}（${what}）`);
}

/** RAM for what is configured; on Windows the emulator commits all its guest RAM up front (page file). */
async function checkMemory(h, wantGb, pendingGb = wantGb) {
  const name = '内存';
  const total = h.totalmem();
  const want = wantGb * GB;
  const out = [];
  const tight = '少开几个程序；或在 ~/.dsh/dsh-dot.json 调小：phone.ramMb（默认 3072）、computer.memory（默认 4G），不要电脑就设环境变量 DSH_DOT_COMPUTER=off 后重启 dsh（别只在插件页关 computer/subprocess：那样 dsh 就没法执行命令了）';
  if (total < want + 3 * GB) out.push(item(name, 'bad', `总共 ${gb(total)}，手机+电脑要 ${wantGb} GB，系统自己还要几 GB`, tight));
  else if (total < want + 6 * GB) out.push(item(name, 'warn', `总共 ${gb(total)}，手机+电脑要 ${wantGb} GB，比较紧`, tight));
  else out.push(item(name, 'ok', `总共 ${gb(total)}，手机+电脑要 ${wantGb} GB`));
  if (h.os === 'win32') {
    // KB: what can still be committed (RAM + page file) — the emulator fails to start below its RAM.
    const r = await h.exec('powershell', ['-NoProfile', '-NonInteractive', '-Command', '$o=Get-CimInstance Win32_OperatingSystem; "$($o.FreeVirtualMemory) $($o.TotalVirtualMemorySize)"']).then((x) => x.stdout.trim().split(/\s+/).map(Number), () => []);
    const [freeKb, totalKb] = r;
    if (freeKb > 0) {
      const freeCommit = freeKb * 1024;
      const fix = '加大页面文件：系统属性 → 高级 → 性能设置 → 高级 → 虚拟内存，设为"系统管理的大小"或至少 16 GB；或者关掉一些程序';
      // Only what is not running yet still has to be committed; a running phone/computer already is.
      const pending = pendingGb * GB;
      if (!pending) out.push(item('可提交内存（页面文件）', freeCommit < 2 * GB ? 'warn' : 'ok', `还能分配 ${gb(freeCommit)}（手机、电脑都已在运行）`, freeCommit < 2 * GB ? fix : ''));
      else if (freeCommit < pending + GB) out.push(item('可提交内存（页面文件）', 'bad', `还能分配 ${gb(freeCommit)}（上限 ${gb(totalKb * 1024)}），还没启动的要 ${pendingGb} GB，启动时要一次性占下`, fix));
      else if (freeCommit < pending + 4 * GB) out.push(item('可提交内存（页面文件）', 'warn', `还能分配 ${gb(freeCommit)}，比较紧`, fix));
      else out.push(item('可提交内存（页面文件）', 'ok', `还能分配 ${gb(freeCommit)}`));
    }
  }
  return out;
}

/** Who listens on a TCP port: { pid, name } or null. */
async function listener(h, port) {
  if (h.os === 'win32') {
    const net = await h.exec('netstat', ['-ano', '-p', 'tcp']).then((r) => r.stdout, () => '');
    const line = net.split(/\r?\n/).find((l) => new RegExp(`:${port}\\s`).test(l) && /LISTENING/i.test(l));
    const pid = line?.trim().split(/\s+/).pop();
    if (!pid) return null;
    const task = await h.exec('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH']).then((r) => r.stdout, () => '');
    return { pid, name: /^"([^"]+)"/.exec(task.trim())?.[1] ?? `PID ${pid}` };
  }
  const out = await h.exec('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fpc']).then((r) => r.stdout, () => '');
  const pid = /^p(\d+)/m.exec(out)?.[1];
  return pid ? { pid, name: /^c(.+)$/m.exec(out)?.[1] ?? `PID ${pid}` } : null;
}

const OWN = /^(adb|emulator|qemu-system[\w-]*|crashpad_handler)(\.exe)?$/i;
async function checkPorts(h, phone) {
  const out = [];
  const adbPort = phone?.adbPort || 5037;
  const port = phone?.port ?? 5554;
  const other = await listener(h, 5037);
  if (other && adbPort !== 5037) out.push(item('adb 端口', 'ok', `5037 被 ${other.name} 占着（模拟器、手机助手常自带旧 adb）；插件用自己的 ${adbPort}，不受影响`));
  else if (other && !OWN.test(other.name)) out.push(item('adb 端口', 'warn', `5037 被 ${other.name} 占着`, '在 ~/.dsh/dsh-dot.json 设 phone.adbPort 为 5137，让插件用自己的 adb'));
  const own = adbPort !== 5037 ? await listener(h, adbPort) : null;
  if (own && !OWN.test(own.name)) out.push(item('adb 端口', 'bad', `插件要用的 ${adbPort} 被 ${own.name} 占了`, `在 ~/.dsh/dsh-dot.json 把 phone.adbPort 换成别的，比如 ${adbPort + 2}`, { id: 'phone-adb-port', label: FIXES['phone-adb-port'].label }));
  if (!phone?.running) {
    // emulator-<port>: console on port, adb on port+1. BlueStacks and others like 5555.
    for (const p of [port, port + 1]) {
      const l = await listener(h, p);
      if (l && !OWN.test(l.name)) out.push(item('模拟器端口', 'bad', `${p} 被 ${l.name} 占了，手机的 emulator-${port} 会起不来或被别的模拟器抢走`, `关掉 ${l.name}，或在 ~/.dsh/dsh-dot.json 设 phone.port 为 ${port + 2}`));
    }
  }
  if (!out.length) out.push(item('端口', 'ok', `adb ${adbPort}、模拟器 ${port}/${port + 1} 没有冲突`));
  return out;
}

/** The phone's own view of its network (Android's validation): validated | partial | none. */
function checkPhoneNetwork(state) {
  const name = '手机网络';
  if (state === 'validated') return item(name, 'ok', '已联网（安卓验证通过）');
  if (state === 'partial') return item(name, 'warn', '部分连通：能上网，但安卓的联网检测没通过（状态栏显示受限，有的 App 会以为没网）', '把联网检测改成国内地址', { id: 'phone-connectivity-cn', label: FIXES['phone-connectivity-cn'].label });
  return item(name, 'bad', '手机里没网', '电脑能上网的话，多半是 DNS 或代理：在 dot 页面设置里试试手机的 DNS / 代理；导出诊断包发给作者');
}

/** Can the downloads be reached (through the system proxy, as the installers use it)? */
async function checkDownloads(h, targets) {
  const out = [];
  if (!targets.length) return out;
  const env = h.proxyEnv();
  const proxy = env.HTTPS_PROXY || env.https_proxy || '';
  for (const t of targets) {
    const started = Date.now();
    const ok = await h.exec('curl', ['-sS', '-o', h.os === 'win32' ? 'NUL' : '/dev/null', '-I', '-L', '-m', '12', '-w', '%{http_code}', t.url], { env, timeout: 20_000 }).then((r) => /^[23]\d\d$/.test(r.stdout.trim().slice(-3)), () => false);
    const ms = Date.now() - started;
    out.push(ok
      ? item(`下载源：${t.what}`, ms > 8000 ? 'warn' : 'ok', `${t.host} 能连上（${(ms / 1000).toFixed(1)} 秒${proxy ? `，经代理 ${proxy}` : ''}）`, ms > 8000 ? '很慢，第一次下载可能要很久' : '')
      : item(`下载源：${t.what}`, 'bad', `连不上 ${t.host}${proxy ? `（已经走了代理 ${proxy}）` : '（没检测到代理）'}`, t.action ? `点「${t.action.label}」；或开代理（系统代理即可）后重启 dsh` : '开代理（系统代理即可，插件会自动用），或设环境变量 HTTPS_PROXY=http://127.0.0.1:端口 后重启 dsh', t.action));
  }
  return out;
}

/**
 * Run every check. `phone`/`computer` describe what is configured and what is installed:
 * phone: { installed, running, ramMb, dataGb, port, adbPort, paths: { emulator }, home? } (null = phone off)
 * computer: { installed, memory, rootDisk, image, backend, home? } (null = computer off)
 * home (on either): the folder it is kept in when the setting moves it elsewhere; unset = `home` (DSH_HOME)
 * Returns [{ name, level, detail, fix }].
 */
export async function diagnose({ phone, computer, home }, deps = hostDeps()) {
  const h = deps;
  const needs = [];
  // phone.home / computer.home (another drive) when set: the room each takes is counted where it goes.
  if (phone && !phone.installed) needs.push({ what: `手机（下载 2 + 系统 4 + 存储 ${phone.dataGb}）`, gb: phoneNeedGb({ dataGb: phone.dataGb }), where: phone.home || '' });
  if (computer && !computer.installed) needs.push({ what: '电脑（镜像约 4 + 磁盘）', gb: computerNeedGb({ rootDisk: computer.rootDisk }), where: computer.home || '' });
  const places = [home, ...new Set([phone?.home, computer?.home].filter((p) => p && p !== home))];
  const phoneGb = phone ? Number(phone.ramMb || 3072) / 1024 : 0, computerGb = computer ? parseGb(computer.memory || '4G') : 0;
  const wantGb = phoneGb + computerGb;
  const pendingGb = (phone && !phone.running ? phoneGb : 0) + (computer && !computer.running ? computerGb : 0);
  const downloads = [];
  if (phone && !phone.installed) downloads.push({ what: '手机', host: 'dl.google.com', url: 'https://dl.google.com/android/repository/repository2-3.xml' });
  const registry = String(computer?.image ?? '').split('/')[0];
  if (computer && !computer.installed && registry.includes('.')) downloads.push({ what: '电脑', host: registry, url: `https://${registry}/v2/`, action: registry === 'ghcr.io' ? { id: 'computer-image-cn', label: FIXES['computer-image-cn'].label } : null });
  const results = await Promise.all([
    phone || computer ? checkVirtualization(h, phone) : null,
    ...places.map((where) => {
      const it = checkDisk(h, where === home ? home : existingDir(where, h.exists), needs.filter((n) => (n.where || home) === where));
      return places.length > 1 ? { ...it, name: `${it.name}（${where}）` } : it;
    }),
    wantGb ? checkMemory(h, Math.ceil(wantGb), Math.ceil(pendingGb)) : [],
    phone?.network ? checkPhoneNetwork(phone.network) : null,
    phone?.crashed && phone.gpu !== 'swiftshader_indirect' ? item('手机崩溃', 'bad', `模拟器崩过（退出码 ${phone.crashed}），多半是显卡渲染`, '改用软件渲染（画面稍慢，更稳）', { id: 'phone-gpu-software', label: FIXES['phone-gpu-software'].label }) : null,
    phone ? checkPorts(h, phone) : [],
    checkDownloads(h, downloads),
  ]);
  return results.flat().filter(Boolean);
}

/** Read the mounted conversation only. A user's preset can replace the bundle's entire plugin list. */
export function compactionCheck(agent, presets) {
  const name = '主会话自动压缩';
  if (!agent) return item(name, 'warn', '主会话尚未载入', '与她聊过后再运行 /dot doctor');
  if (presets?.composedPreset?.(agent.ctx) !== 'dot-chat') return item(name, 'warn', '未确认主会话已挂载 dot-chat 预设', '用 /dot status 检查预设与降级情况');
  const config = presets.serviceFor?.(agent, 'compaction')?.config;
  if (!config) return item(name, 'warn', '无法读取当前压缩设置');
  if (config.auto === false) return item(name, 'warn', '已关闭');
  const route = agent.model?.current?.();
  if (!route?.model && config.modelPolicies?.length) return item(name, 'warn', '当前模型未确定，无法判断模型覆盖');
  const policy = config.modelPolicies?.find(p => p.provider === route?.provider && p.model === route?.model);
  const scope = policy ? '模型覆盖' : '预设';
  if ((policy?.retainTail ?? config.retainTail) === false) {
    return item(name, 'warn', scope + '使用近期引用，可能缺少转入的消息和手的回报', '若希望保留近期原文，请检查 dot-chat 自定义预设和 modelPolicies 中的 retainTail');
  }
  // A route can switch between an absolute count and a fraction, in either direction.
  const rule = policy?.retainTokens != null || policy?.retainRatio != null ? policy : config;
  const budget = rule.retainTokens ?? rule.retainRatio;
  if (budget == null) return item(name, 'warn', '无法确定近期原文的保留量');
  const amount = rule.retainTokens != null ? budget + ' token' : Number((budget * 100).toFixed(2)) + '%';
  return item(name, budget > 0 ? 'ok' : 'warn', scope + '保留近期原文，目标 ' + amount);
}

const MARK = { ok: '✅', warn: '⚠️', bad: '❌' };
/** Plain text for /phone doctor and the diagnostics: problems first, each with its fix. */
export function report(items, { onlyProblems = false } = {}) {
  const order = { bad: 0, warn: 1, ok: 2 };
  const shown = [...items].sort((a, b) => order[a.level] - order[b.level]).filter((i) => !onlyProblems || i.level !== 'ok');
  const bad = items.filter((i) => i.level === 'bad').length, warn = items.filter((i) => i.level === 'warn').length;
  const head = bad ? `dot 体检：${bad} 项会导致装不上或用不了${warn ? `，${warn} 项要留意` : ''}` : warn ? `dot 体检：能用，${warn} 项要留意` : 'dot 体检：都没问题';
  return [head, ...shown.map((i) => `${MARK[i.level]} ${i.name}：${i.detail}${i.fix ? `\n   → ${i.fix.replace(/\n/g, '\n     ')}` : ''}`)].join('\n');
}

// Read the filesystem in each guest only when it is up. df reports available 1 KiB blocks
// separately from used blocks (reserved space). A failed probe says nothing about capacity.
export async function guestDisks({ phone, computer }) {
  const amount = k => k >= 1048576 ? `${(k / 1048576).toFixed(1)} GiB` : `${(k / 1024).toFixed(1)} MiB`;
  async function read(name, query) {
    try {
      const row = (await query()).trim().split('\n').at(-1).trim().split(/\s+/);
      const total = Number(row[1]), free = Number(row[3]), used = Number(row[4]?.replace('%', ''));
      if (!(total > 0 && free >= 0 && free <= total && used >= 0 && used <= 100)) return;
      return item(name, used >= 90 ? 'warn' : 'ok', `剩余 ${amount(free)} / ${amount(total)}，已用 ${used}%`);
    } catch { /* device went away or df is unavailable */ }
  }
  const opts = { timeout: 3000 };
  return (await Promise.all([
    phone?.isReady && read('手机数据盘', async () => (await phone.adbExec(['shell', 'df', '-k', '/data'], opts)).stdout),
    computer?.isReady && !computer.remounting && read('电脑根盘', () => computer.backend.rootShell('df -k /', opts)),
  ])).filter(Boolean);
}

/**
 * Run the doctor against whatever services exist right now (any subset of components):
 * phone/computer are the dshPhone / dshComputer services or undefined.
 */
export async function doctorFor({ phone, computer, compat, home }, deps) {
  const p = phone?.doctorInfo?.() ?? null;
  if (p && phone.network && p.running) p.network = await phone.network().catch(() => null);
  const c = computer?.doctorInfo?.() ?? null;
  const [items, disks] = await Promise.all([diagnose({ phone: p, computer: c, home }, deps), guestDisks({ phone, computer })]);
  items.push(...disks);
  // Living next to qq-bridge (dshDotCompat): its own findings, when it is here.
  try { items.push(...((await compat?.doctor?.()) ?? [])); } catch (err) { items.push({ name: 'qq-bridge', level: 'warn', detail: `检查没跑完：${err.message}`, fix: '' }); }
  return items;
}
