// dsh-dot/phone: the character's own phone — an Android emulator this plugin installs, boots and
// keeps alive, given to the model as seven tools (phone_look, phone_tap … — tools.js) over the phone agent (a
// program of ours on the phone, agent.js, docs/PHONE-AGENT.md) and adb. Nothing to install by hand: on first start the plugin fetches the
// emulator, platform-tools and one system image from Google's repository (after the SDK license is
// accepted), writes the AVD itself (no Java, no sdkmanager) and boots it. She runs headless and is
// watched (and operated by hand) on dsh's own pages; state (apps, logins) lives in the AVD's data partition and survives dsh restarts.
import { PHONE_TOOLS } from '../tool-prefixes.js';
import { KEYBOARD, createTyping, dumpUi, itemsFromNodes } from './typing.js';
import { recognize } from './vision.js';
import { createAgent } from './agent.js';
import { createResident } from './resident.js';
import { createPhoneTools, toolDefs, said as phoneSaid } from './tools.js';
import { registerHers, registerLands } from '../lands.js';
import { picture } from '../pictures.js';
import { spawn, execFile } from 'node:child_process';
import { chmodSync, closeSync, readdirSync, createWriteStream, existsSync, openSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, appendFileSync } from 'node:fs';
import { platform, arch as osArch } from 'node:os';
import { join, dirname } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { PassThrough, Readable, Transform } from 'node:stream';
import { EventEmitter } from 'node:events';
import { deflateSync, inflateSync } from 'node:zlib';
import { createAudit } from '../computer/audit.js';
import { systemProxyEnv } from '../computer/backends/proxy.js';
import { mountLiveView, LIVE_VIEW_PATH, pictureType } from './live-view.js';
import { localUrl, publicUrlOf } from '../web-auth.js';
import { createShadeWatch, createPolicy, parseShade } from './notifications.js';
import { dshHome, fileError, sectionOf, settingPath, setValues, writeSections } from '../settings.js';
import { doctorFor, FIXES, freeBytesAt, noRoom, phoneNeedGb, report as doctorReport } from '../doctor.js';
import { prompt } from '../prompts.js';
import { createAccounts, renderAccount } from './accounts.js';

/** The virtual scene's "wall" poster, moved to 1.5 m straight in front of the camera's start pose (1 m square). */
const WALL_POSTER = ['poster wall', 'size 1 1', 'position 0 0 -1.5', 'rotation 0 0 0', 'default poster.png', ''].join('\n');

/** @deprecated name kept for callers; see notifications.js */

export const name = 'dot-phone';
export const inject = [];

export const defaults = {
  home: '',                 // where the SDK pieces, the system image and the AVD (her storage) live; default $DSH_HOME/phone; ~ and D:\x read as `mounts` is
  api: 35,                  // Android API level of the system image (35 = Android 15)
  tag: 'google_apis',       // system image flavour; google_apis has no Play Store (fewer checks, sideload apks)
  abi: '',                  // arm64-v8a | x86_64; default follows the host CPU
  avd: 'dot',               // AVD name; also the phone's name
  device: 'pixel_6',        // hw.device.name
  ramMb: 3072,
  dataGb: 16,               // her storage (/data), fixed when the phone is created: /phone accept <GB> or /phone size <GB> before that
  port: 5554,               // console port; the adb serial is emulator-<port>
  window: false,            // false = headless: she is watched on the dot page / the live view (like her computer); true also opens the emulator's own window on the desktop
  power: true,              // the power switch (the dot page, /phone on|off): false = shut down, and stays down across dsh restarts until switched on
  gpu: '',                  // '' = per platform: Windows swiftshader_indirect (host GPU crashed the emulator there: 0xC0000005, 'context was preempted'), else auto
  connectivityCheck: 'cn',  // Android's "is there internet" probe: 'cn' (reachable in mainland China), 'google' (stock), or an http(s) URL answering 204
  dnsServer: '',            // '' = the emulator picks the host's DNS; e.g. '223.5.5.5' (a network that blocks outside DNS, like many campuses, must keep '')
  proxy: '',                // '' = none; 'system' = the host's system proxy; or 'http://host:port' — the phone's traffic goes through it
  quickBoot: false,         // Quick Boot snapshots (save on exit, load on start); off = cold boot, never a half-written snapshot
  adbPort: 5137,            // her own adb server port (ANDROID_ADB_SERVER_PORT), away from other adbs on 5037; 0 = 5037
  locale: 'zh-CN',          // the phone's language (emulator -change-locale)
  timezone: 'Asia/Shanghai',
  number: '',               // her phone number for registering and logging into apps ('' = none); /phone number also sets it
  // Apps she installs herself, the way a person does: her browser may install downloaded APKs.
  // Packages granted "install unknown apps" at boot; [] = she must grant it in Settings first.
  installers: ['com.android.chrome', 'com.google.android.documentsui', 'com.android.documentsui'],
  keepAppsAlive: true,      // no doze / standby / freezer for her apps, so chat apps keep receiving in the background
  keepAliveEveryMinutes: 10, // re-apply for apps installed since boot
  acceptLicense: false,     // Android SDK license (https://developer.android.com/studio/terms); `/phone accept` also sets it
  channel: 'stable',        // emulator release channel
  bootTimeoutMs: 600_000,   // a failure after 10 min; past bootSlowMs /phone says it is a slow boot
  bootSlowMs: 300_000,
  restartDelayMs: 10_000,   // relaunch the emulator this long after it exits by itself
  aliveEveryMs: 15_000,     // once ready, adb is asked this often whether the emulator still answers; 3 misses = relaunch
  liveView: true,           // the live view page (screen + tap/swipe/type) at /dsh-dot/phone/ on dsh's own web server, behind dsh's login
  liveStream: true,         // the live view takes the phone's own screen stream (smooth) when it gives one; false = screencaps only
  publicUrl: '',            // the public origin of THIS dsh (your own exposure, e.g. tailscale serve of dsh's port); the live view is <publicUrl>/dsh-dot/phone/
  // Notifications: the phone's notification shade is polled (adb dumpsys) and new ones are handed to
  // listeners (dot wakes her for them). notifyApps: packages that count; [] = every non-system app.
  notifications: true,      // watch the shade at all
  notifyPollMs: 4000,       // reconcile snapshot interval (events trigger immediate reads); 0 = events only
  notifyApps: [],           // [] = every app she installs, now or later, until muted
  notifyMuted: [],          // packages whose notifications never wake her (also /phone notify mute <pkg>, persisted)
  notifyCatchUpMs: 12 * 3600_000, // at start, notifications that arrived while dsh was down (no older than this) still wake her
  // Apps kept open on a display of the phone's own that nobody looks at (resident.js): what newly shows there comes to
  // her as a notice, an app's lines of residentMergeMs as one. [] = none, no such display.
  resident: [],
  residentMergeMs: 10_000,
};

const REPO = 'https://dl.google.com/android/repository';
const LICENSE_URL = 'https://developer.android.com/studio/terms';
const CHANNELS = { stable: 'channel-0', beta: 'channel-1', dev: 'channel-2', canary: 'channel-3' };

export const settingsFile = () => join(dshHome(), 'dsh-phone.json');
export const auditFile = () => join(dshHome(), 'dsh-phone-audit.jsonl');

export const CN_CONNECTIVITY = 'connect.rom.miui.com/generate_204';
/** The -gpu mode: an explicit setting, else per platform. */
export const gpuMode = (gpu, os = process.platform) => gpu || (os === 'win32' ? 'swiftshader_indirect' : 'auto');
/** The shell commands that point Android's connectivity probe where it can be answered. */
export function connectivityCommands(check) {
  const keys = ['captive_portal_https_url', 'captive_portal_http_url', 'captive_portal_fallback_url', 'captive_portal_other_fallback_urls'];
  if (check === 'google') return keys.map((k) => `settings delete global ${k}`);
  const url = check === 'cn' || !check ? CN_CONNECTIVITY : String(check).replace(/^https?:\/\//, '');
  return [`settings put global ${keys[0]} https://${url}`, ...keys.slice(1).map((k) => `settings put global ${k} http://${url}`)];
}
/** -http-proxy for the emulator: '' none, 'system' the host's, else as given. */
export function proxyArg(proxy, system = () => systemProxyEnv()) {
  if (!proxy) return '';
  if (proxy === 'system') { const e = system(); return e.HTTPS_PROXY || e.https_proxy || e.HTTP_PROXY || e.http_proxy || ''; }
  return proxy;
}

const PART = { 'platform-tools': '工具', emulator: '模拟器', 'system image': '系统镜像' };
/** A download in progress as people read it: { what, doneMb, totalMb, pct, etaMin, text }. */
export function progressView({ what, done, total, startedAt }, now = Date.now()) {
  const mb = (b) => Math.round(b / 1048576);
  const pct = total ? Math.min(100, Math.round((done / total) * 100)) : null;
  const rate = done / Math.max(1, (now - startedAt) / 1000);
  const etaMin = total && rate > 0 && done > 1048576 ? Math.max(1, Math.round((total - done) / rate / 60)) : null;
  const text = `下载${PART[what] ?? what} ${mb(done)}${total ? `/${mb(total)}` : ''} MB${etaMin ? `，约 ${etaMin} 分钟` : ''}`;
  return { what, doneMb: mb(done), totalMb: total ? mb(total) : null, pct, etaMin, text };
}
export const shadeFile = () => join(dshHome(), 'dsh-phone-shade.json');

/** Optional user settings file ($DSH_HOME/dsh-phone.json), for the desktop app which has no shell env. */
export function readSettingsFile() {
  try { return existsSync(settingsFile()) ? JSON.parse(readFileSync(settingsFile(), 'utf8')) : {}; } catch { return {}; }
}
function writeSettings(patch) {
  const next = { ...readSettingsFile(), ...patch };
  mkdirSync(dirname(settingsFile()), { recursive: true });
  writeFileSync(settingsFile(), JSON.stringify(next, null, 2), { mode: 0o600 });
  try { chmodSync(settingsFile(), 0o600); } catch {}
  return next;
}

/** Host OS tag used in Google's archive names and the matching default ABI. */
/** A press whose outcome is not known: the agent got it and did not answer (phone.unknown, shown with the screen). */
export const unknownError = (cause) => Object.assign(new Error(prompt('phone.unknown').trim()), { unknown: true, cause });

/**
 * One phone call through the agent, else the slow way over adb. A read, or anything the agent never got (it was not up,
 * or restarting), goes over adb. A press (`act`) the agent got and then did not answer for may have happened: doing it
 * again over adb could press twice, so it is not — `unknownError`, and she looks at the screen before trying again.
 */
export async function agentOr(fast, slow, { act = false, onFallback = () => {} } = {}) {
  try { return await fast(); } catch (err) {
    if (act && err?.sent) throw unknownError(err);
    onFallback(err);
    return slow();
  }
}

export function hostTarget(os = platform(), cpu = osArch()) {
  const osTag = os === 'darwin' ? 'darwin' : os === 'win32' ? 'windows' : 'linux';
  const abi = cpu === 'arm64' ? 'arm64-v8a' : 'x86_64';
  return { osTag, abi };
}

/**
 * Pick the three archives to fetch from Google's repository indexes (repository2-3.xml for the
 * emulator and platform-tools; sys-img2-3.xml of the tag for the system image).
 * @returns {{emulator: {url: string, version: string}, platformTools: {url: string}, systemImage: {url: string, path: string, sizeMb: number}}}
 */
export function resolveDownloads({ repoXml, sysImgXml, osTag, abi, api, tag = 'google_apis', channel = 'stable' }) {
  const wantChannel = CHANNELS[channel] ?? CHANNELS.stable;
  const pkgs = (xml, path) => [...xml.matchAll(new RegExp(`<remotePackage path="${path.replace(/[.*+?^${}()|[\]\\;]/g, '\\$&')}">([\\s\\S]*?)</remotePackage>`, 'g'))].map((m) => m[1]);
  const channelOf = (blk) => /<channelRef ref="(channel-\d)"/.exec(blk)?.[1] ?? 'channel-0';
  const urls = (blk) => [...blk.matchAll(/<url>([^<]+)<\/url>/g)].map((m) => m[1]);
  const version = (blk) => { const m = /<revision>\s*<major>(\d+)<\/major>\s*<minor>(\d+)<\/minor>\s*<micro>(\d+)<\/micro>/.exec(blk); return m ? `${m[1]}.${m[2]}.${m[3]}` : '?'; };
  const emulatorOs = osTag === 'windows' ? 'windows' : osTag;
  const emuBlocks = pkgs(repoXml, 'emulator').filter((b) => channelOf(b) === wantChannel);
  const emuBlock = emuBlocks.find((b) => urls(b).some((u) => u.includes(`-${emulatorOs}_${abi === 'arm64-v8a' ? 'aarch64' : 'x64'}-`))) ?? emuBlocks[0];
  if (!emuBlock) throw new Error(`no emulator package on the ${channel} channel`);
  const emuUrl = urls(emuBlock).find((u) => u.includes(`-${emulatorOs}_${abi === 'arm64-v8a' ? 'aarch64' : 'x64'}-`));
  if (!emuUrl) throw new Error(`no emulator build for ${emulatorOs}/${abi}`);
  const ptBlock = pkgs(repoXml, 'platform-tools').find((b) => channelOf(b) === 'channel-0') ?? pkgs(repoXml, 'platform-tools')[0];
  const ptUrl = ptBlock && urls(ptBlock).find((u) => u.includes(osTag === 'windows' ? '-win.' : `-${osTag}.`));
  if (!ptUrl) throw new Error(`no platform-tools build for ${osTag}`);
  const path = `system-images;android-${api};${tag};${abi}`;
  const imgBlock = pkgs(sysImgXml, path).find((b) => channelOf(b) === 'channel-0') ?? pkgs(sysImgXml, path)[0];
  if (!imgBlock) throw new Error(`no system image ${path}`);
  const size = Number(/<size>(\d+)<\/size>/.exec(imgBlock)?.[1] ?? 0);
  return {
    emulator: { url: `${REPO}/${emuUrl}`, version: version(emuBlock) },
    platformTools: { url: `${REPO}/${ptUrl}` },
    systemImage: { url: `${REPO}/sys-img/${tag}/${urls(imgBlock)[0]}`, path, sizeMb: Math.round(size / 1048576) },
  };
}

/** The AVD's config.ini — what avdmanager would write, minus Java. */
export function avdConfig({ avd, api, tag, abi, device, ramMb, dataGb }) {
  const cpuArch = abi === 'arm64-v8a' ? 'arm64' : 'x86_64';
  const lines = {
    AvdId: avd, 'avd.ini.displayname': avd, 'avd.ini.encoding': 'UTF-8',
    'abi.type': abi, 'hw.cpu.arch': cpuArch, 'hw.cpu.ncore': 4,
    'image.sysdir.1': `system-images/android-${api}/${tag}/${abi}/`, 'tag.id': tag, 'tag.display': tag === 'google_apis' ? 'Google APIs' : tag,
    'PlayStore.enabled': 'false', 'hw.device.name': device, 'hw.device.manufacturer': 'Google',
    'hw.lcd.width': 1080, 'hw.lcd.height': 2400, 'hw.lcd.density': 420, 'skin.name': '1080x2400', 'skin.dynamic': 'yes',
    'hw.ramSize': ramMb, 'vm.heapSize': 256, 'disk.dataPartition.size': `${dataGb}G`,
    'hw.keyboard': 'yes', 'hw.mainKeys': 'no', 'hw.dPad': 'no', 'hw.trackBall': 'no',
    'hw.gpu.enabled': 'yes', 'hw.gpu.mode': 'auto', 'hw.initialOrientation': 'portrait',
    'hw.accelerometer': 'yes', 'hw.gyroscope': 'yes', 'hw.sensors.orientation': 'yes', 'hw.sensors.proximity': 'yes',
    // The back camera is the emulator's virtual scene: a room with a poster on the wall. Whatever PNG
    // dsh-dot puts on that poster (a login QR, say) is what an app's camera sees — a real scan, not an album import.
    'hw.audioInput': 'no', 'hw.audioOutput': 'yes', 'hw.camera.back': 'virtualscene', 'hw.camera.front': 'none',
    'hw.gps': 'yes', 'hw.battery': 'yes', 'hw.sdCard': 'no', 'fastboot.forceColdBoot': 'no', 'showDeviceFrame': 'no',
  };
  return `${Object.entries(lines).map(([k, v]) => `${k}=${v}`).join('\n')}\n`;
}

function withFileLog(logger) {
  const file = join(dshHome(), 'dsh-phone.log');
  try { if (statSync(file).size > 1_000_000) rmSync(file, { force: true }); } catch {}
  const write = (level, args) => { try { appendFileSync(file, `${new Date().toISOString()} ${level} ${args.map((a) => (a instanceof Error ? a.message : String(a))).join(' ')}\n`); } catch {} };
  const wrapped = Object.create(logger);
  for (const level of ['debug', 'info', 'warn', 'error']) wrapped[level] = (...args) => { write(level, args); return logger[level]?.(...args); };
  return wrapped;
}

const run = (file, args, opts = {}) => new Promise((resolve, reject) => {
  // windowsHide: adb, sdkmanager and the emulator's tools are console programs; from the desktop app
  // (no console of its own) each call would otherwise open a console window on Windows.
  execFile(file, args, { maxBuffer: 64 * 1024 * 1024, windowsHide: true, ...opts }, (err, stdout, stderr) => (err ? reject(Object.assign(err, { stdout, stderr })) : resolve({ stdout, stderr })));
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Google's repository is unreachable from some networks without a proxy. Node's fetch ignores the
 * OS proxy (Clash, Surge…), curl honors HTTPS_PROXY; so the real downloads go through curl with
 * the system proxy translated into env, resumable (-C -) because the system image is 1.7 GB.
 */
const curlEnv = () => ({ ...process.env, ...systemProxyEnv() });
async function curlText(url) {
  const { stdout } = await run('curl', ['-sSL', '--fail', '--retry', '3', '--max-time', '120', url], { env: curlEnv(), maxBuffer: 64 * 1024 * 1024 });
  return stdout;
}
async function curlDownload(url, file, onProgress) {
  mkdirSync(dirname(file), { recursive: true });
  const part = `${file}.part`;
  const tick = setInterval(() => { try { onProgress?.(statSync(part).size, 0); } catch { /* not started yet */ } }, 5000);
  try { await run('curl', ['-sSL', '--fail', '--retry', '5', '--retry-all-errors', '-C', '-', '-o', part, url], { env: curlEnv(), timeout: 0 }); } finally { clearInterval(tick); }
  renameSync(part, file);
}

/** Download `url` to `file` with Node's fetch (tests inject it; production uses curl above). */
async function download(url, file, fetchImpl, onProgress) {
  mkdirSync(dirname(file), { recursive: true });
  const res = await fetchImpl(url);
  if (!res.ok || !res.body) throw new Error(`${url}: HTTP ${res.status}`);
  const total = Number(res.headers.get('content-length') ?? 0);
  let got = 0, lastTick = 0;
  const counter = new Transform({ transform(chunk, _e, cb) { got += chunk.length; if (Date.now() - lastTick > 5000) { lastTick = Date.now(); onProgress?.(got, total); } cb(null, chunk); } });
  await pipeline(Readable.fromWeb(res.body), counter, createWriteStream(`${file}.part`));
  renameSync(`${file}.part`, file);
}

/** Unzip with what the host has: bsdtar/unzip on macOS and Linux, PowerShell on Windows. */
async function unzip(zip, into) {
  mkdirSync(into, { recursive: true });
  if (platform() === 'win32') return run('powershell', ['-NoProfile', '-Command', `Expand-Archive -Force -LiteralPath '${zip}' -DestinationPath '${into}'`]);
  try { return await run('unzip', ['-oq', zip, '-d', into]); } catch (err) { if (err.code !== 'ENOENT') throw err; }
  return run('tar', ['-xf', zip, '-C', into]);
}

/**
 * Decode an 8-bit RGB/RGBA, non-interlaced PNG (the screencap formats) → { width, height, bpp, pixels }
 * with `pixels` the unfiltered rows; anything else → null. CRCs are not checked.
 */
export function decodePng(buf) {
  try {
    if (!Buffer.isBuffer(buf) || buf.length < 33 || buf.readUInt32BE(0) !== 0x89504e47) return null;
    const width = buf.readUInt32BE(16), height = buf.readUInt32BE(20), depth = buf[24], color = buf[25], interlace = buf[28];
    const bpp = color === 6 ? 4 : color === 2 ? 3 : 0;
    if (!bpp || depth !== 8 || interlace || !width || !height) return null;
    const idat = [];
    for (let o = 8; o + 8 <= buf.length;) { const len = buf.readUInt32BE(o), type = buf.toString('latin1', o + 4, o + 8); if (type === 'IDAT') idat.push(buf.subarray(o + 8, o + 8 + len)); if (type === 'IEND') break; o += 12 + len; }
    const raw = inflateSync(Buffer.concat(idat));
    const stride = width * bpp;
    if (raw.length < (stride + 1) * height) return null;
    const pixels = Buffer.alloc(stride * height);
    let prev = Buffer.alloc(stride);
    for (let y = 0; y < height; y++) {
      const f = raw[y * (stride + 1)], line = pixels.subarray(y * stride, (y + 1) * stride);
      raw.copy(line, 0, y * (stride + 1) + 1, (y + 1) * (stride + 1));
      if (f) for (let i = 0; i < stride; i++) {
        const a = i >= bpp ? line[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
        let add = f === 1 ? a : f === 2 ? b : f === 3 ? (a + b) >> 1 : 0;
        if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
        line[i] = (line[i] + add) & 0xff;
      }
      prev = line;
    }
    return { width, height, bpp, pixels };
  } catch { return null; }
}

// A changed clock or spinner elsewhere need not invalidate the words under the finger.
// The box uses fractions of the image. Only the two frames under comparison are decoded.
export function sameRegion(a, b, box) {
  if (a.equals(b)) return true;
  if (!box) return false;
  const x = decodePng(a), y = decodePng(b);
  if (!x || !y || x.width !== y.width || x.height !== y.height || x.bpp !== y.bpp) return false;
  const [left, top, width, height] = box;
  const l = Math.max(0, Math.floor(left * x.width)), r = Math.min(x.width, Math.ceil((left + width) * x.width));
  const t = Math.max(0, Math.floor(top * x.height)), end = Math.min(x.height, Math.ceil((top + height) * x.height));
  if (!(r > l && end > t)) return false;
  for (let i = t; i < end; i++) {
    const start = (i * x.width + l) * x.bpp, stop = (i * x.width + r) * x.bpp;
    if (!x.pixels.subarray(start, stop).equals(y.pixels.subarray(start, stop))) return false;
  }
  return true;
}

const CRC = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
/** Encode 8-bit RGB (bpp 3) or RGBA (bpp 4) rows as a PNG. */
export function encodePng({ width, height, bpp, pixels }) {
  const chunk = (type, data) => { const t = Buffer.from(type, 'latin1'), len = Buffer.alloc(4), crc = Buffer.alloc(4); len.writeUInt32BE(data.length); crc.writeUInt32BE(crc32(Buffer.concat([t, data]))); return Buffer.concat([len, t, data, crc]); };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = bpp === 4 ? 6 : 2;
  const stride = width * bpp, raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) pixels.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

export const ZOOM_MAX_SCALE = 3;
const ZOOM_LONG_EDGE = 1200; // default output size: the long edge, unless scale says otherwise
// The agent and the PNG fallback crop exactly the same screen pixels, including at the edges.
function zoomBox(img, { x, y, w, h, scale }) {
  const x0 = Math.max(0, Math.min(img.width - 1, Math.round(Number(x) || 0))), y0 = Math.max(0, Math.min(img.height - 1, Math.round(Number(y) || 0)));
  const cw = Math.max(1, Math.min(img.width - x0, Math.round(Number(w) || 0))), ch = Math.max(1, Math.min(img.height - y0, Math.round(Number(h) || 0)));
  const k = Math.min(ZOOM_MAX_SCALE, Math.max(1, Number(scale) > 0 ? Number(scale) : ZOOM_LONG_EDGE / Math.max(cw, ch)));
  return { x: x0, y: y0, w: cw, h: ch, width: Math.round(cw * k), height: Math.round(ch * k), scale: k };
}

/**
 * Crop {x, y, w, h} (screen px; clamped to the image) out of a PNG and enlarge it `scale` times
 * (bilinear; ≤ ZOOM_MAX_SCALE; default: as large as fits ZOOM_LONG_EDGE, at least 1×).
 * → { png, x, y, w, h, scale, width, height } or { error }.
 */
export function zoomPng(buf, region = {}, expected) {
  const img = decodePng(buf);
  if (!img) return { error: 'the screenshot is not a PNG this can read' };
  if (expected && (expected.width !== img.width || expected.height !== img.height)) {
    return { error: `${phoneSaid('rotated')} ${phoneSaid('bounds', img)}` };
  }
  const { x: x0, y: y0, w: cw, h: ch, width: ow, height: oh, scale: k } = zoomBox(img, region), { bpp } = img;
  const out = Buffer.alloc(ow * oh * bpp), src = img.pixels, stride = img.width * bpp;
  for (let j = 0; j < oh; j++) {
    const sy = Math.min(ch - 1, Math.max(0, (j + 0.5) / k - 0.5)), y1 = Math.floor(sy), y2 = Math.min(ch - 1, y1 + 1), fy = sy - y1;
    for (let i = 0; i < ow; i++) {
      const sx = Math.min(cw - 1, Math.max(0, (i + 0.5) / k - 0.5)), x1 = Math.floor(sx), x2 = Math.min(cw - 1, x1 + 1), fx = sx - x1;
      const a = (y0 + y1) * stride + (x0 + x1) * bpp, b = (y0 + y1) * stride + (x0 + x2) * bpp, c = (y0 + y2) * stride + (x0 + x1) * bpp, d = (y0 + y2) * stride + (x0 + x2) * bpp;
      for (let n = 0; n < bpp; n++) out[(j * ow + i) * bpp + n] = Math.round((src[a + n] * (1 - fx) + src[b + n] * fx) * (1 - fy) + (src[c + n] * (1 - fx) + src[d + n] * fx) * fy);
    }
  }
  return { png: encodePng({ width: ow, height: oh, bpp, pixels: out }), x: x0, y: y0, w: cw, h: ch, scale: Math.round(k * 100) / 100, width: ow, height: oh };
}

/**
 * Is this PNG one flat colour, all white or all black? (`screencap` gives that mid-transition or with
 * the screen off.) Decodes 8-bit RGB/RGBA, the screencap formats; anything else counts as not blank.
 */
export function blankPng(buf) {
  const img = decodePng(buf);
  if (!img) return false;
  const { pixels, bpp } = img;
  const first = pixels[0];
  if (first !== 0 && first !== 255) return false;
  for (let i = 0; i < pixels.length; i += bpp) if (pixels[i] !== first || pixels[i + 1] !== first || pixels[i + 2] !== first) return false;
  return true;
}

/** One screenshot; a blank one (all white/black) is taken once more after `waitMs`. */
export async function screencapRetry(grab, { waitMs = 400, wait = sleep } = {}) {
  const png = await grab();
  if (!blankPng(png)) return png;
  await wait(waitMs);
  return grab();
}


/** A phone number as typed (spaces, dashes allowed); '' clears it. Throws on anything else. */
export function parseNumber(s) {
  const n = String(s ?? '').replace(/[\s-]/g, '');
  if (n === '' || n === '-' || n === 'none') return '';
  if (!/^\+?\d{5,15}$/.test(n)) throw new Error('phone number: digits only (5–15, an optional leading +)');
  return n;
}

export function apply(ctx, config = {}, deps = {}) {
  const logger = withFileLog(ctx.logger('dsh-dot/phone'));
  const settings = readSettingsFile();
  const user = sectionOf('phone', (m) => logger.warn(m));
  const cfg = { ...defaults, ...settings, ...setValues(config, { dropEmptyArrays: true }), ...user };
  if (cfg.enabled === false) { logger.info('off (dsh-dot.json: phone.enabled = false)'); return; }
  // The license, once accepted (settings file), stays accepted whatever the patch's default says.
  cfg.acceptLicense = Boolean(cfg.acceptLicense || settings.acceptLicense);
  // The storage size the owner chose (/phone size, /phone accept <GB>) wins over any file.
  if (settings.dataGb) cfg.dataGb = settings.dataGb;
  // …and so does the number set by /phone number.
  if (Object.hasOwn(settings, 'number')) cfg.number = settings.number;
  cfg.number = String(cfg.number ?? '');
  const fetchImpl = deps.fetch ?? globalThis.fetch;
  const spawnImpl = deps.spawn ?? spawn;
  const exec = deps.run ?? run;
  const home = settingPath(cfg.home) || join(dshHome(), 'phone');
  const { osTag, abi: hostAbi } = hostTarget();
  const abi = cfg.abi || hostAbi;
  const exe = (p) => (osTag === 'windows' ? `${p}.exe` : p);
  const paths = {
    sdk: home,
    emulator: join(home, 'emulator', exe('emulator')),
    adb: join(home, 'platform-tools', exe('adb')),
    sysdir: join(home, 'system-images', `android-${cfg.api}`, cfg.tag, abi),
    avdHome: join(home, 'avd'),
    downloads: join(home, 'downloads'),
  };
  // The console port is claimed at start (see claimPort): another emulator may already sit on cfg.port.
  let port = cfg.port;
  let serial = `emulator-${port}`;
  const audit = createAudit(auditFile());

  const phone = {
    serial, home, abi, api: cfg.api, avd: cfg.avd, adb: paths.adb,
    state: 'starting', error: undefined, isReady: false, licenseUrl: LICENSE_URL,
    liveViewUrl: undefined, // filled when the live view mounts (dsh's origin + /dsh-dot/phone/)
    publicLiveViewUrl: cfg.liveView ? publicUrlOf(cfg.publicUrl, `${LIVE_VIEW_PATH}/`) : undefined,
    audit,
  };
  const listeners = new Set();
  let lastState;
  const setState = (state, error) => {
    phone.state = state; phone.error = error; phone.isReady = state === 'ready';
    if (state === lastState) return;
    lastState = state;
    audit({ kind: 'status', state, error });
    for (const fn of listeners) { try { fn(phone.status()); } catch {} }
  };
  // The phone's name as it is shown: its AVD ("dot").
  const cliDevice = () => String(cfg.avd).replace(/_/g, ' ');
  phone.status = () => ({ state: phone.state, ...(phone.slowBoot && phone.state === 'booting' ? { slowBoot: true } : {}), device: cliDevice(), ...(phone.progress && phone.state === 'downloading' ? { progress: progressView(phone.progress) } : {}), serial, error: phone.error, api: cfg.api, abi, window: cfg.window, home, liveViewUrl: phone.liveViewUrl, publicLiveViewUrl: phone.publicLiveViewUrl });
  phone.onStatus = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
  /** For the check (doctor.js): what is configured, and what is already on disk / running. */
  phone.doctorInfo = () => ({ installed: installed(), running: Boolean(child) || phone.isReady, ramMb: cfg.ramMb, dataGb: phone.storage().gb, port, adbPort: cfg.adbPort || 5037, gpu: gpuMode(cfg.gpu), crashed: lastCrash, paths: { emulator: paths.emulator }, ...(settingPath(cfg.home) ? { home } : {}) });
  /** Android's own verdict on its network: validated | partial | none (null when it cannot be read). */
  /** The machine check (src/doctor.js) for the phone and, when it is on, the computer. */
  phone.doctor = () => { const svc = (n) => { try { return ctx.get(n); } catch { return undefined; } }; return doctorFor({ phone, computer: svc('dshComputer'), compat: svc('dshDotCompat'), home: dshHome() }); };
  phone.network = async () => {
    if (!phone.isReady) return null;
    const out = String((await phone.adbExec(['shell', 'dumpsys connectivity']).catch(() => ({ stdout: '' }))).stdout);
    const active = out.split(/\n/).find((l) => /NetworkAgentInfo\{/.test(l) && /CONNECTED/.test(l) && /INTERNET/.test(l));
    if (!active) return out ? 'none' : null;
    return /&VALIDATED|VALIDATED&/.test(active.replace(/EVER_VALIDATED/g, '')) ? 'validated' : /PARTIAL_CONNECTIVITY/.test(active) ? 'partial' : 'none';
  };
  let markReady;
  phone.ready = new Promise((r) => (markReady = r));
  // Every direct adb call talks to her own adb server (env: adbPort) and cannot hang a turn: a
  // stuck adb (offline device, another server) ends after 30 s unless the caller asks for longer.
  phone.adbExec = (args, opts = {}) => exec(paths.adb, ['-s', serial, ...args], { env: env(), timeout: 30_000, ...opts });
  phone.shell = async (cmd) => (await phone.adbExec(['shell', cmd])).stdout;
  /** Third-party packages on her phone — the apps she installed herself (cached a minute). */
  let appsCache = { at: 0, pkgs: [] };
  phone.apps = async () => {
    if (!phone.isReady) return [];
    if (Date.now() - appsCache.at < 60000) return appsCache.pkgs;
    try { appsCache = { at: Date.now(), pkgs: (await phone.shell('pm list packages -3')).split('\n').map((l) => l.replace(/^package:/, '').trim()).filter(Boolean) }; } catch (error) { void error; }
    return appsCache.pkgs;
  };
  /** The resumed activity, "pkg/.Activity" ('' when unknown). */
  phone.foreground = async () => { try { return /([\w.]+\/[\w.$]+)/.exec(await phone.shell("dumpsys activity activities | grep -m1 -E 'topResumedActivity|mResumedActivity'"))?.[1] ?? ''; } catch { return ''; } };
  // The phone agent (agent.js): reads and presses for her tools, started on the phone the first time it is asked
  // for and again whenever it dies. While it is not there, each call below does the same the slow way over adb.
  const agent = (deps.createAgent ?? createAgent)({
    adb: (args, opts) => phone.adbExec(args, opts),
    spawn: (args) => spawnImpl(paths.adb, ['-s', serial, ...args], { env: env(), stdio: ['ignore', 'ignore', 'pipe'] }),
    audit, logger,
  });
  phone.agent = agent;
  const viaAgent = async (fast, slow, act = false) => { resident.used(); if (!phone.isReady) return slow(); return agentOr(fast, slow, { act, onFallback: (err) => logger.debug?.(`phone agent: ${err.message}; over adb`) }); };
  const press = (fast, slow) => viaAgent(fast, slow, true);
  const dispatch = (cmd, adb, check, ms) => press(
    () => agent.call(cmd, ms, check),
    () => { check?.(); return phone.shell(adb); },
  );
  // What is on the screen, as items (typing.js): the agent's reading of the main display, else uiautomator's (it can
  // read only while the agent does not hold UiAutomation — which is when this is reached).
  const fromDump = (d) => {
    const windows = d?.windows ?? [];
    const app = windows.find((w) => w.type === 1 && w.focused && w.pkg) ?? windows.find((w) => w.type === 1 && w.pkg);
    const scroll = d?.scroll && d.scroll[0] === app?.id ? d.scroll.slice(1) : null;
    return { items: itemsFromNodes(d), size: d?.size, pkg: app?.pkg, window: app?.id, bounds: app?.root?.bounds, busy: d?.waited < 0, scroll };
  };
  phone.screenItems = async () => {
    const { items } = await viaAgent(async () => fromDump(await agent.json('dump display=0')), async () => ({ items: await dumpUi((cmd) => phone.shell(cmd)) }));
    phone.lastScreen = { items, at: Date.now() };
    return items;
  };
  // Typing (typing.js): through the input method, installed on her phone the first time it is needed.
  const typing = createTyping({
    shell: (cmd) => phone.shell(cmd),
    read: () => phone.screenItems(),
    install: async () => {
      const file = join(home, 'adb-keyboard.apk');
      if (!existsSync(file)) {
        let last;
        for (const url of KEYBOARD.urls) { try { await (deps.fetch ? download(url, file, fetchImpl, () => {}) : curlDownload(url, file, () => {})); last = null; break; } catch (err) { last = err; try { rmSync(file, { force: true }); } catch {} } }
        if (last) throw new Error(`could not download the keyboard: ${last.message}`);
      }
      await phone.adbExec(['install', '-r', file], { timeout: 120_000 });
      logger.info('keyboard installed on her phone (ADB Keyboard): text goes in through the input method');
    },
    audit,
  });
  phone.type = (text, opts) => typing.type(text, opts);
  /** PNG of the screen right now (a blank frame — mid-transition, screen waking — is retaken once). */
  // `adb exec-out` reports success whatever screencap did on the phone (offline mid-restart: no bytes, or an
  // error line), so what comes back is checked here, once, for everyone who takes a screenshot.
  phone.screenshot = () => screencapRetry(async () => {
    const png = Buffer.from((await phone.adbExec(['exec-out', 'screencap', '-p'], { encoding: 'buffer' })).stdout);
    if (pictureType(png) !== 'image/png') throw new Error(`screencap gave no picture (${png.length} bytes)`);
    return png;
  });
  // The phone's own screen stream, for the live view: the agent's frames of the main display, shaped like the child
  // process the live view takes (stdout with JPEG bytes, kill, 'exit').
  phone.openScreenStream = () => {
    const proc = new EventEmitter(), stdout = new PassThrough();
    let close = null, ended = false;
    const end = (code) => { if (ended) return; ended = true; stdout.end(); proc.emit('exit', code); };
    proc.stdout = stdout;
    proc.kill = () => { close?.(); end(null); };
    agent.listen('stream display=0 fps=10 q=70 size=1080', (jpeg) => stdout.write(jpeg), () => end(0))
      .then((c) => { close = c; if (ended) c(); }, (err) => { proc.emit('error', err); end(1); });
    return proc;
  };
  /**
   * Put a PNG in front of her camera, live: the emulator console's `virtualscene-image wall <png>`
   * swaps the "wall" poster's picture while the phone runs, and ensureCameraScene (before launch) has
   * moved that poster to 1.5 m straight in front of the camera's start pose. After this, QQ → 扫一扫
   * sees the image filling the view. Returns the image path.
   */
  phone.showToCamera = async (png) => {
    const f = posterFiles();
    mkdirSync(f.dir, { recursive: true });
    // A new file name every time too, so no cached picture is ever taken for the new one.
    const file = join(f.dir, `dsh-dot-poster-${Date.now()}.png`);
    writeFileSync(file, png);
    // The emulator ignores a poster change while an app has the camera open: go to the home screen
    // first (the scanner releases the camera when paused); the next 扫一扫 then shows the new picture.
    try { await phone.adbExec(['shell', 'input', 'keyevent', 'KEYCODE_HOME']); await new Promise((r) => setTimeout(r, 1500)); } catch {}
    // Clear first: after the first picture an emulator process takes a new one only from a cleared poster.
    try { await phone.adbExec(['emu', 'virtualscene-image', 'wall']); } catch {}
    const out = String((await phone.adbExec(['emu', 'virtualscene-image', 'wall', file])).stdout ?? '');
    if (/\bKO\b/.test(out)) throw new Error(`the emulator refused the camera image: ${out.trim()}`);
    for (const n of readdirSync(f.dir)) if (/^dsh-dot-poster(-\d+)?\.png$/.test(n) && join(f.dir, n) !== file) { try { rmSync(join(f.dir, n), { force: true }); } catch {} }
    return file;
  };
  phone.clearCamera = async () => { try { await phone.adbExec(['emu', 'virtualscene-image', 'wall']); } catch {} };
  // Notifications: what her phone shows her (see notifications.js): posted and updated ones are kept (the last 20, for
  // /phone notifications) and audited once each; the policy decides which apps count.
  const recent = [];
  const policy = createPolicy({ only: cfg.notifyApps, muted: [...(cfg.notifyMuted ?? []), ...(settings.notifyMuted ?? [])] });
  phone.notifyPolicy = () => ({ muted: policy.muted(), apps: policy.apps() });
  phone.setNotifyPolicy = (pkg, p) => { policy.set(pkg, p); writeSettings({ notifyMuted: policy.muted() }); audit({ kind: 'notify-policy', pkg, policy: p }); };
  phone.notifications = () => [...recent];
  const noticed = new Set();
  /** Each notification posted or updated on her phone that the policy lets through: fn({ pkg, title, text, postedAt }). */
  phone.onNotification = (fn) => { noticed.add(fn); return () => noticed.delete(fn); };
  // Her resident apps (resident.js): what shows on their display goes to the same listeners, under the same policy.
  const resident = createResident({
    pkgs: () => (phone.isReady ? cfg.resident ?? [] : []), shell: (cmd) => phone.shell(cmd), agent, audit, logger, mergeMs: cfg.residentMergeMs,
    notice: (n) => {
      if (!policy.wanted(n)) return;
      recent.push(n); if (recent.length > 20) recent.shift();
      for (const fn of noticed) { try { fn(n); } catch (err) { logger.warn(`notification listener: ${err.message}`); } }
      audit({ kind: 'resident-notice', pkg: n.pkg, text: n.text.slice(0, 200) });
    },
  });
  phone.resident = resident;
  /** A user taking over needs the same page on the main display. */
  phone.handDone = async ({ keep = false, homePressed = false } = {}) => {
    await resident.putBack({ keep });
    if (!keep && !homePressed) await phone.shell('input keyevent KEYCODE_HOME');
  };
  const shade = createShadeWatch({
    // Not while she is booting or down: every poll would fail and fill the log (one line per 4 s).
    readShade: async () => { if (!phone.isReady) throw Object.assign(new Error('phone not ready'), { quiet: true }); return (await phone.adbExec(['shell', 'dumpsys', 'notification', '--noredact'], { env: env(), timeout: 10_000 })).stdout; },
    tailEvents: (onEvent) => {
      // `-T 1`: from now, not the buffer's history. Restarted if it dies while the phone is up.
      let proc = null, stopped = false;
      const open = () => {
        if (stopped) return;
        if (!phone.isReady) { setTimeout(open, 5000).unref?.(); return; } // the phone is restarting: try again once it is up
        try { proc = spawnImpl(paths.adb, ['-s', serial, 'logcat', '-b', 'events', '-v', 'raw', '-T', '1', 'notification_enqueue:I', '*:S'], { env: env(), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }); } catch (err) { logger.warn(`notification tail: ${err.message}`); return; }
        proc.stdout?.on('data', (d) => { if (String(d).includes('[')) onEvent(); });
        proc.on('exit', () => { proc = null; if (!stopped) setTimeout(open, 5000).unref?.(); });
      };
      open();
      return () => { stopped = true; proc?.kill(); proc = null; };
    },
    pollMs: cfg.notifyPollMs,
    catchUpMs: cfg.notifyCatchUpMs,
    load: () => { try { return JSON.parse(readFileSync(shadeFile(), 'utf8')); } catch { return null; } },
    save: (known) => { try { writeFileSync(shadeFile(), JSON.stringify(known)); } catch (err) { logger.warn(`shade file: ${err.message}`); } },
    wanted: (n) => policy.wanted(n),
    onChange: (kind, n) => {
      if (kind === 'removed') return;
      recent.push(n); if (recent.length > 20) recent.shift();
      for (const fn of noticed) { try { fn(n); } catch (err) { logger.warn(`notification listener: ${err.message}`); } }
      audit({ kind: 'notification', change: kind, pkg: n.pkg, title: n.title, text: n.text.slice(0, 200), postedAt: n.postedAt ? new Date(n.postedAt).toISOString() : undefined, lagMs: n.lagMs });
    },
    logger,
  });
  /** The size of her storage: what the existing phone was built with, or what a new one will get. */
  phone.storage = () => {
    const ini = join(paths.avdHome, `${cfg.avd}.avd`, 'config.ini');
    const built = existsSync(ini) ? /^disk\.dataPartition\.size=(\d+)G$/m.exec(readFileSync(ini, 'utf8'))?.[1] : undefined;
    return built ? { gb: Number(built), fixed: true } : { gb: cfg.dataGb, fixed: false };
  };
  /** Choose the storage size before the phone is created (8–256 GB). Throws once it exists. */
  phone.setStorage = (gb) => {
    const n = Number(gb);
    if (!Number.isInteger(n) || n < 8 || n > 256) throw new Error('storage size: a whole number of GB from 8 to 256');
    const st = phone.storage();
    if (st.fixed) throw new Error(`her phone already exists with ${st.gb} GB; the size is fixed when a phone is created (an Android emulator does not grow an existing data partition)`);
    cfg.dataGb = n; writeSettings({ dataGb: n }); audit({ kind: 'storage', gb: n });
  };
  /** Her phone number ('' = none) and her app accounts (host-side, see accounts.js). */
  phone.number = () => cfg.number;
  phone.setNumber = (n) => { cfg.number = parseNumber(n); writeSettings({ number: cfg.number }); audit({ kind: 'number', set: Boolean(cfg.number) }); return cfg.number; };
  phone.accounts = deps.accounts ?? createAccounts({ number: () => cfg.number });
  phone.accept = () => { cfg.acceptLicense = true; writeSettings({ acceptLicense: true }); audit({ kind: 'license', accepted: true }); if (phone.state === 'needs-license' || phone.state === 'error') void start(); };

  const installed = () => existsSync(paths.emulator) && existsSync(paths.adb) && existsSync(join(paths.sysdir, 'system.img'));
  const avdMade = () => existsSync(join(paths.avdHome, `${cfg.avd}.avd`, 'config.ini'));
  /** Before downloading the SDK pieces or creating her storage: fail at once, saying so, when the drive clearly lacks the room (doctor.js noRoom). */
  const checkRoom = () => {
    const sdk = !installed(), avd = !avdMade();
    const needGb = phoneNeedGb({ sdk, avd, dataGb: cfg.dataGb });
    if (!needGb) return;
    const detail = [sdk ? '下载约 2 GB + 模拟器和系统约 4 GB' : '', avd ? `存储 ${cfg.dataGb} GB` : ''].filter(Boolean).join(' + ');
    const short = noRoom({ device: 'phone', dir: home, free: (deps.freeBytesAt ?? freeBytesAt)(home), needGb, detail });
    if (short) { audit({ kind: 'no-room', home, needGb }); throw new Error(short); }
  };

  async function ensureSdk() {
    if (installed()) return;
    if (!cfg.acceptLicense) {
      setState('needs-license', `the Android SDK license (${LICENSE_URL}) has not been accepted — reply /phone accept to install the phone (storage ${cfg.dataGb} GB; /phone accept <GB> to choose another size — it cannot grow later)`);
      throw new Error('license not accepted');
    }
    checkRoom();
    setState('downloading');
    const text = (url) => (deps.fetch ? fetchImpl(url).then((r) => r.text()) : curlText(url));
    const proxy = systemProxyEnv().HTTPS_PROXY;
    if (proxy) logger.info(`downloading through the system proxy ${proxy}`);
    const [repoXml, sysImgXml] = await Promise.all([text(`${REPO}/repository2-3.xml`), text(`${REPO}/sys-img/${cfg.tag}/sys-img2-3.xml`)]);
    const dl = resolveDownloads({ repoXml, sysImgXml, osTag, abi, api: cfg.api, tag: cfg.tag, channel: cfg.channel });
    logger.info(`installing: emulator ${dl.emulator.version}, platform-tools, ${dl.systemImage.path} (${dl.systemImage.sizeMb} MB) → ${home}`);
    // Progress for /phone, the panel and her rules (not only the log): which file, MB, and a rough ETA.
    const progress = (what) => { const startedAt = Date.now(); let logged = 0; return (got, total) => {
      phone.progress = { what, done: got, total: total || 0, startedAt };
      if (Date.now() - logged > 5_000) { logged = Date.now(); logger.info(`${what}: ${Math.round(got / 1048576)}${total ? `/${Math.round(total / 1048576)}` : ''} MB`); }
    }; };
    const fetchZip = async (what, url) => { const file = join(paths.downloads, url.split('/').pop()); if (!existsSync(file)) await (deps.fetch ? download(url, file, fetchImpl, progress(what)) : curlDownload(url, file, progress(what))); return file; };
    if (!existsSync(paths.adb)) await unzip(await fetchZip('platform-tools', dl.platformTools.url), home);
    if (!existsSync(paths.emulator)) await unzip(await fetchZip('emulator', dl.emulator.url), home);
    if (!existsSync(join(paths.sysdir, 'system.img'))) {
      const tmp = join(home, 'downloads', 'sysimg');
      rmSync(tmp, { recursive: true, force: true });
      await unzip(await fetchZip('system image', dl.systemImage.url), tmp);
      mkdirSync(dirname(paths.sysdir), { recursive: true });
      renameSync(join(tmp, abi), paths.sysdir);
    }
    mkdirSync(join(home, 'platforms'), { recursive: true }); // the emulator expects the folder to exist
    rmSync(paths.downloads, { recursive: true, force: true });
    phone.progress = null;
    audit({ kind: 'installed', emulator: dl.emulator.version, systemImage: dl.systemImage.path });
  }

  /** The poster file of the virtual-scene camera (read when an app opens the camera) and the PNG it shows. */
  /** The emulator's scene poster list (resources/Toren1BD.posters, read at launch) and the folder her camera images go in. */
  const posterFiles = () => { const dir = join(dirname(paths.emulator), 'resources'); return { dir, posters: join(dir, 'Toren1BD.posters') }; };
  /** Before launch: the stock "wall" poster (behind the camera's start pose) moves in front of it; "table" stays. The original is kept as .orig. */
  function ensureCameraScene() {
    try {
      const f = posterFiles();
      if (!existsSync(f.posters)) return;
      if (!existsSync(`${f.posters}.orig`)) writeFileSync(`${f.posters}.orig`, readFileSync(f.posters));
      const stock = readFileSync(`${f.posters}.orig`, 'utf8');
      const table = /poster table[\s\S]*?(?=\n\s*\n|\n?$)/.exec(stock)?.[0];
      const want = `${WALL_POSTER}${table ? `\n${table.trimEnd()}\n` : ''}`;
      if (readFileSync(f.posters, 'utf8') !== want) writeFileSync(f.posters, want);
    } catch (err) { logger.warn(`camera scene: ${err.message}`); }
  }
  function ensureAvd() {
    const dir = join(paths.avdHome, `${cfg.avd}.avd`);
    if (existsSync(join(dir, 'config.ini'))) {
      // An AVD created before the camera existed: give it one (takes effect at the emulator's next start).
      try {
        const ini = readFileSync(join(dir, 'config.ini'), 'utf8');
        if (/^hw\.camera\.back=none$/m.test(ini)) { writeFileSync(join(dir, 'config.ini'), ini.replace(/^hw\.camera\.back=none$/m, 'hw.camera.back=virtualscene')); audit({ kind: 'avd-camera-enabled', avd: cfg.avd }); }
      } catch (err) { logger.warn(`could not enable the camera on ${cfg.avd}: ${err.message}`); }
      return;
    }
    checkRoom();
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'config.ini'), avdConfig({ ...cfg, abi }));
    writeFileSync(join(paths.avdHome, `${cfg.avd}.ini`), `avd.ini.encoding=UTF-8\npath=${dir}\npath.rel=avd/${cfg.avd}.avd\ntarget=android-${cfg.api}\n`);
    audit({ kind: 'avd-created', avd: cfg.avd, api: cfg.api, abi });
  }

  // Her own adb server port: another adb on 5037 (MuMu, LDPlayer, phone assistants ship old ones)
  // kills and restarts the server on every version mismatch, and she drops offline. 0 = the default 5037.
  const adbPortEnv = () => (cfg.adbPort ? { ANDROID_ADB_SERVER_PORT: String(cfg.adbPort) } : {});
  const env = () => ({ ...process.env, ANDROID_HOME: home, ANDROID_SDK_ROOT: home, ANDROID_AVD_HOME: paths.avdHome, ANDROID_SERIAL: serial, ...adbPortEnv(), PATH: `${join(home, 'platform-tools')}${osTag === 'windows' ? ';' : ':'}${process.env.PATH ?? ''}` });

  let off = cfg.power === false; // the power switch: nothing boots or relaunches her phone while it is off
  let child = null, stopping = false, quickExits = 0, lastCrash = 0, crashTimes = [];
  /** The last lines of emulator.log, for the error a failed launch leaves. */
  const logTail = (n = 8) => { try { return readFileSync(join(home, 'emulator.log'), 'utf8').trimEnd().split(/\r?\n/).slice(-n).join('\n'); } catch { return ''; } };
  /** Windows: no WHPX / AEHD → x86_64 emulation exits at once. Say how to turn it on instead of launching. */
  async function checkAccel() {
    if (osTag !== 'windows') return;
    try { await exec(paths.emulator, ['-accel-check'], { env: env(), timeout: 30_000, windowsHide: true }); } catch (err) {
      const why = String(err.stdout || err.message).trim().split(/\r?\n/).slice(-3).join(' ');
      throw new Error(`hardware acceleration is not available (${why}). Run as administrator: Enable-WindowsOptionalFeature -Online -FeatureName HypervisorPlatform -All -NoRestart and bcdedit /set "{current}" hypervisorlaunchtype auto, enable virtualization (VT-x/AMD-V) in the BIOS if needed, reboot, then /phone restart`);
    }
  }
  async function waitBooted() {
    const startedAt = Date.now(), gen = generation;
    const deadline = startedAt + cfg.bootTimeoutMs;
    phone.slowBoot = false;
    while (Date.now() < deadline) {
      if (stopping) throw new Error('stopped');
      if (gen !== generation) throw Object.assign(new Error('superseded by a restart'), { superseded: true });
      try {
        const { stdout } = await exec(paths.adb, ['-s', serial, 'shell', 'getprop', 'sys.boot_completed'], { env: env(), timeout: 10_000 });
        if (String(stdout).trim() === '1') { phone.slowBoot = false; return; }
      } catch { /* adb not up yet, or the device not listed yet */ }
      if (!phone.slowBoot && Date.now() - startedAt > cfg.bootSlowMs) { phone.slowBoot = true; logger.warn(`phone still booting after ${Math.round(cfg.bootSlowMs / 60000)} min`); }
      await sleep(3000);
    }
    phone.slowBoot = false;
    const tail = logTail(5);
    throw new Error(`the phone did not finish booting in ${Math.round(cfg.bootTimeoutMs / 60000)} min — a crash dialog from the emulator left open, no hardware acceleration, or a GPU problem: /phone doctor${tail ? `\nemulator.log:\n${tail}` : ''}`);
  }
  const sh = async (cmd) => { try { return (await exec(paths.adb, ['-s', serial, 'shell', cmd], { env: env(), timeout: 10_000 })).stdout; } catch { return ''; } };
  async function settle() {
    // Keep the screen on and animations off: the model reads screenshots, not motion.
    for (const cmd of ['svc power stayon true', 'settings put system screen_off_timeout 2147483647', 'settings put global window_animation_scale 0', 'settings put global transition_animation_scale 0', 'settings put global animator_duration_scale 0', 'input keyevent KEYCODE_WAKEUP', 'wm dismiss-keyguard',
      // She gets her apps herself — download the APK in her browser, tap install — so the browser and the file manager may install.
      ...cfg.installers.map((pkg) => `appops set ${pkg} REQUEST_INSTALL_PACKAGES allow`),
      // Her apps must stay connected in the background: no doze, no standby buckets, no adaptive battery.
      // (The emulator has no battery to save; Android would still freeze QQ a few minutes after she
      // leaves it, and a frozen chat app receives nothing until it is opened again.)
      ...(cfg.keepAppsAlive ? ['dumpsys deviceidle disable', 'settings put global app_standby_enabled 0', 'settings put global adaptive_battery_management_enabled 0', 'settings put global cached_apps_freezer disabled'] : [])]) {
      await sh(cmd);
    }
    // Android probes Google to decide "connected, no internet"; unreachable in mainland China, so the
    // phone shows limited connectivity and saved Wi-Fi is not joined. Point it at a reachable 204.
    for (const cmd of connectivityCommands(cfg.connectivityCheck)) await sh(cmd).catch(() => {});
    if (cfg.keepAppsAlive) await keepAppsAlive();
  }
  /** Per-app background allowances for every third-party app on the phone — the ones she installed included. */
  async function keepAppsAlive() {
    const pkgs = (await sh('pm list packages -3')).split('\n').map((l) => l.replace(/^package:/, '').trim()).filter(Boolean);
    for (const pkg of pkgs) {
      for (const cmd of [`dumpsys deviceidle whitelist +${pkg}`, `cmd appops set ${pkg} RUN_ANY_IN_BACKGROUND allow`, `cmd appops set ${pkg} RUN_IN_BACKGROUND allow`, `am set-standby-bucket ${pkg} active`]) await sh(cmd);
    }
    return pkgs;
  }
  /** Console ports of every emulator adb lists. MuMu, LDPlayer, BlueStacks and other AVDs show up as emulator-<port> too. */
  async function listedPorts() {
    try { const { stdout } = await exec(paths.adb, ['devices'], { env: env(), timeout: 10_000 }); return [...String(stdout).matchAll(/^emulator-(\d+)\s+\S+/gm)].map((m) => Number(m[1])); } catch { return []; }
  }
  /** The AVD behind emulator-<p>, from its console; '' for anything that is not an Android emulator console (MuMu and the like). */
  async function avdNameAt(p) {
    try { const { stdout } = await exec(paths.adb, ['-s', `emulator-${p}`, 'emu', 'avd', 'name'], { env: env(), timeout: 5_000 }); return String(stdout).split(/\r?\n/)[0].trim(); } catch { return ''; }
  }
  /**
   * Her AVD if it is already up (left from a previous dsh run): attach. Otherwise the first console port
   * from cfg.port that nothing listed is using. Never attach to an emulator just because it holds the port:
   * that is the user's own emulator, and settle() would rewrite its settings.
   */
  async function claimPort() {
    const listed = await listedPorts();
    for (const p of listed) if ((await avdNameAt(p)) === cfg.avd) return { port: p, attach: true };
    for (let p = cfg.port; p <= 5584; p += 2) if (!listed.includes(p)) return { port: p, attach: false };
    throw new Error('no free emulator port: adb lists an emulator on every console port 5554–5584');
  }
  const setPort = (p) => { port = p; serial = `emulator-${p}`; phone.serial = serial; };
  /** Is her emulator (on the claimed port) still listed by adb? */
  async function alreadyRunning() { return (await listedPorts()).includes(port); }
  // One start at a time: a relaunch after an exit, /phone retry, /phone restart and the dot page can
  // all ask; a second caller joins the start in flight instead of racing it.
  let starting = null, inFlight = false, again = false, generation = 0;
  function start() {
    if (off) return Promise.resolve();
    if (inFlight) { again = true; return starting; }
    inFlight = true;
    starting = startOnce();
    return starting;
  }
  async function startOnce() {
    try { await startBody(); } finally {
      inFlight = false;
      // Asked again while this one ran (accepting the license as it stopped for it, a retry): go on
      // if this one ended where a new start helps.
      if (again) { again = false; if (phone.state === 'needs-license' ? cfg.acceptLicense : phone.state === 'error') void start(); }
    }
  }
  async function startBody() {
    try {
      await ensureSdk();
      ensureAvd();
      setState('booting');
      const claim = child ? { port, attach: true } : await claimPort();
      if (claim.port !== cfg.port && !claim.attach) logger.warn(`emulator-${cfg.port} belongs to another emulator; hers takes console port ${claim.port}`);
      setPort(claim.port);
      if (claim.attach) {
        logger.info(`${serial} is already running (AVD ${cfg.avd}); attaching`);
      } else {
        await checkAccel();
        ensureCameraScene();
        // No Quick Boot by default: the watchdog and `emu kill` can stop her mid-save, and the next
        // launch then loads a half-written snapshot (Windows reports "Bug report interrupted by snapshot load?").
        const args = ['-avd', cfg.avd, '-port', String(port), '-no-boot-anim', '-gpu', gpuMode(cfg.gpu), '-netdelay', 'none', '-netspeed', 'full', ...(cfg.quickBoot ? [] : ['-no-snapshot']), ...(cfg.locale ? ['-change-locale', cfg.locale] : []), ...(cfg.timezone ? ['-timezone', cfg.timezone] : []), ...(cfg.window ? [] : ['-no-window']), ...(cfg.dnsServer ? ['-dns-server', cfg.dnsServer] : []), ...(proxyArg(cfg.proxy) ? ['-http-proxy', proxyArg(cfg.proxy)] : [])];
        // The phone outlives dsh (see the lifecycle effect), so it must not hold dsh's event loop:
        // no pipes back to us (output goes to emulator.log), its own process group, and unref'd.
        // A piped, referenced child kept the Host alive after shutdown until the desktop updater
        // timed out ("Host did not complete graceful task teardown").
        mkdirSync(home, { recursive: true });
        const log = openSync(join(home, 'emulator.log'), 'a');
        // windowsHide: on Windows a detached child gets its own console window; closing it kills the emulator.
        try { child = spawnImpl(paths.emulator, args, { env: env(), stdio: ['ignore', log, log], detached: true, windowsHide: true }); } finally { closeSync(log); }
        child.unref?.();
        // spawn failures (ENOENT, EACCES) arrive as 'error', not 'exit'.
        child.on('error', (err) => { logger.error(`emulator could not be started: ${err.message}`); setState('error', `the emulator could not be started: ${err.message}`); });
        const launchedAt = Date.now();
        child.on('exit', (code) => {
          child = null;
          if (stopping) return;
          if (code && code !== 0 && code !== 1) lastCrash = code; // a crash (0xC0000005 …), not a closed window or a failed start
          // Exits within a minute of launch in a row = it cannot start (no hypervisor, GPU, broken AVD):
          // stop relaunching and say why instead of flashing a window every few seconds.
          // A crash an hour later is news, a crash every few minutes is a loop too.
          quickExits = Date.now() - launchedAt < 60_000 ? quickExits + 1 : 0;
          crashTimes = [...crashTimes.filter((t) => Date.now() - t < 30 * 60_000), Date.now()];
          if (crashTimes.length >= 5) quickExits = Math.max(quickExits, 3);
          const tail = logTail();
          if (quickExits >= 3) {
            const message = `the emulator keeps exiting right after launch (code ${code}); stopped relaunching — /phone restart to try again${tail ? `\nemulator.log:\n${tail}` : ''}`;
            setState('error', message); logger.error(message); audit({ kind: 'emulator-crash-loop', code });
            return;
          }
          setState('error', `the emulator exited (code ${code})`);
          logger.warn(`emulator exited with ${code}; relaunching in ${cfg.restartDelayMs / 1000}s${tail ? `\n${tail}` : ''}`);
          setTimeout(() => { if (!stopping) void start(); }, cfg.restartDelayMs).unref?.();
        });
      }
      await waitBooted();
      await settle();
      if (stopping) return; // disposed while booting: leave nothing running on our side
      setState('ready');
      markReady();
      if (cfg.notifications) shade.start();
      resident.start();
      logger.info(`phone ready — ${serial}, Android API ${cfg.api} (${abi}), ${cfg.window ? 'window on the desktop' : 'headless'}`);
      watchAlive();
    } catch (err) {
      if (err.superseded) return;
      if (phone.state !== 'needs-license') {
        const message = /fetch failed|curl|ENOTFOUND|ECONN|timed out/i.test(err.message) && phone.state === 'downloading' ? `download failed (${err.message}) — dl.google.com must be reachable; set HTTPS_PROXY or the system proxy and /phone retry` : err.message;
        setState('error', message); logger.error(`phone failed: ${message}`);
      }
    }
  }
  // An attached emulator (left from an earlier run) is not our child: when QEMU hangs and crashes
  // (11-03: all QEMU threads unresponsive 15 s, then a crash dump), nothing fires 'exit' and the
  // phone stayed "ready" while every adb call said "device not found". So: once ready, ask adb every
  // aliveEveryMs; three misses in a row = gone → error, shade off, relaunch like an exit.
  let aliveTimer = null;
  function watchAlive() {
    if (aliveTimer) clearInterval(aliveTimer);
    let misses = 0;
    aliveTimer = setInterval(async () => {
      if (stopping || phone.state !== 'ready') return;
      let ok = false;
      try { ok = /^device\s*$/.test(String((await exec(paths.adb, ['-s', serial, 'get-state'], { env: env(), timeout: 8_000 })).stdout)); } catch {}
      if (ok) { misses = 0; return; }
      // A flaky adb (another adb server fighting over the port) is not a dead emulator: ask adb to
      // reconnect first, and give our own still-running child longer before it is killed.
      if (++misses < (child && child.exitCode == null ? 8 : 3)) { try { await exec(paths.adb, ['reconnect', 'offline'], { env: env(), timeout: 8_000 }); } catch {} return; }
      clearInterval(aliveTimer); aliveTimer = null;
      shade.stop?.();
      audit({ kind: 'emulator-gone', serial });
      setState('error', 'the emulator is gone (crashed or killed); relaunching');
      logger.warn(`${serial} no longer answers adb; relaunching in ${cfg.restartDelayMs / 1000}s`);
      const ours = child; child = null; ours?.removeAllListeners('exit'); try { ours?.kill('SIGKILL'); } catch {}
      setTimeout(() => { if (!stopping) void start(); }, cfg.restartDelayMs).unref?.();
    }, cfg.aliveEveryMs);
    aliveTimer.unref?.();
  }
  /**
   * Stop the emulator and start it again. An emulator dsh attached to (left from an earlier run) is
   * not our child, so nothing would relaunch it on exit: wait until adb no longer lists it, then start.
   */
  /** Stop her emulator and any boot in flight (used by restart and rebuild). */
  async function stopEmulator() {
    resident.stop();
    await agent.close();
    quickExits = 0; crashTimes = []; generation++;
    const ours = child;
    if (ours) ours.removeAllListeners('exit'); // its own relaunch-on-exit must not race this one
    child = null;
    try { await exec(paths.adb, ['-s', serial, 'emu', 'kill'], { env: env(), timeout: 10_000 }); } catch { ours?.kill(); }
    for (let i = 0; i < 30 && (await alreadyRunning()); i++) await new Promise((r) => setTimeout(r, 1000));
    try { ours?.kill('SIGKILL'); } catch {}
    if (inFlight) await starting.catch(() => {}); // a boot in flight gives up (generation changed) before the new one
  }
  /**
   * The power switch. Off: her phone is shut down (apps, logins and files stay) and nothing relaunches
   * it; on: it boots like at startup. The choice is written to dsh-dot.json, so it holds across dsh restarts.
   */
  phone.power = async (on) => {
    on = Boolean(on);
    writeSections({ phone: { power: on ? null : false } });
    if (on === !off) return phone.status();
    audit({ kind: 'power', on });
    if (on) { off = false; logger.info('phone switched on'); void start(); return phone.status(); }
    off = true; logger.info('phone switched off');
    if (aliveTimer) { clearInterval(aliveTimer); aliveTimer = null; }
    shade.stop?.();
    setState('off');
    await stopEmulator();
    setState('off'); // a boot that was in flight may have reported its own end
    return phone.status();
  };
  const switchOn = () => { if (off) { off = false; try { writeSections({ phone: { power: null } }); } catch (err) { logger.warn(err.message); } } };
  phone.restart = async () => {
    switchOn();
    setState('booting');
    await stopEmulator();
    void start();
  };
  /**
   * Rebuild her phone: a new AVD with the current storage/RAM settings. Everything on the phone goes
   * (apps she installed, logins, photos); the downloaded SDK stays, so it boots in minutes.
   */
  phone.rebuild = async ({ gb } = {}) => {
    if (gb !== undefined && (!Number.isInteger(Number(gb)) || Number(gb) < 8 || Number(gb) > 256)) throw new Error('storage size: a whole number of GB from 8 to 256');
    switchOn();
    setState('booting');
    await stopEmulator();
    rmSync(join(paths.avdHome, `${cfg.avd}.avd`), { recursive: true, force: true });
    rmSync(join(paths.avdHome, `${cfg.avd}.ini`), { force: true });
    if (gb !== undefined) phone.setStorage(gb);
    lastCrash = 0;
    audit({ kind: 'rebuilt', avd: cfg.avd, dataGb: cfg.dataGb });
    void start();
  };
  /** Space the phone's leftovers take that can go: the download cache (re-downloaded only if the SDK is reinstalled). */
  phone.cleanup = () => {
    let bytes = 0;
    const walk = (d) => { try { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) walk(p); else bytes += statSync(p).size; } } catch {} };
    walk(paths.downloads);
    rmSync(paths.downloads, { recursive: true, force: true });
    return bytes;
  };

  ctx.provide('dshPhone', phone);
  // The live view rides on dsh's own web server and login (see src/web-auth.js): no port of its own.
  if (cfg.liveView) {
    ctx.inject(['webServer', 'connection'], (c) => c.effect(() => {
      const displaySize = async () => agent.up ? (await agent.json('displays')).find((d) => d.id === 0) : null;
      const view = (deps.mountLiveView ?? mountLiveView)({ webServer: c.webServer, connection: c.connection, screenshot: phone.screenshot, displaySize, openStream: cfg.liveStream ? phone.openScreenStream : undefined, shell: (cmd) => { resident.used(); return phone.shell(cmd); }, ready: () => phone.isReady, logger, name: cfg.avd });
      phone.liveViewUrl = localUrl(c.webServer, `${LIVE_VIEW_PATH}/`) || `${LIVE_VIEW_PATH}/`;
      return () => { view.close(); phone.liveViewUrl = undefined; };
    }, 'dsh-dot/phone: live view'));
  }

  // Her phone as the tools see it (tools.js): everything through the agent on the phone (agent.js) while it is up, else
  // adb (uiautomator, input, screencap) — slower, the same answers.
  const backend = {
    ready: () => (off ? '手机关着（他关的）。不用等，也别自己去开；要用就请他在左侧栏 dot 页面打开，或发 /phone on' : phone.isReady ? '' : `手机还没就绪（${phone.state}）`),
    read: async () => {
      const d = await viaAgent(async () => fromDump(await agent.json('dump display=0')), async () => ({ items: await dumpUi((cmd) => phone.shell(cmd)), pkg: (await phone.foreground()).split('/')[0] }));
      phone.lastScreen = { items: d.items, at: Date.now() };
      return { ...d, app: { pkg: d.pkg, name: (await labels())[d.pkg] } };
    },
    // The screen once it is quiet, waited for on the phone (one round trip): the agent counts the main display's own
    // accessibility events, so an app kept on another display does not keep it from being quiet. Without the agent
    // there is no `settle`, and the tools read until two reads agree (tools.js).
    settle: async () => {
      if (!phone.isReady || !agent.up) return null;
      try {
        const d = fromDump(await agent.json('settle display=0 idle_ms=140 timeout_ms=1500', 5000));
        phone.lastScreen = { items: d.items, at: Date.now() };
        return { ...d, app: { pkg: d.pkg, name: (await labels())[d.pkg] } };
      } catch { return null; }
    },
    size: async () => { const m = /(\d+)x(\d+)\s*$/.exec(String(await phone.shell('wm size')).trim()); return m ? { width: Number(m[1]), height: Number(m[2]) } : null; },
    apps: async () => Object.entries(await labels(true)).map(([pkg, name]) => ({ pkg, name })),
    tap: (x, y, check) => dispatch(`tap x=${x} y=${y}`, `input tap ${x} ${y}`, check),
    doubleTap: (x, y, check) => dispatch(`doubletap x=${x} y=${y}`, `input tap ${x} ${y}; input tap ${x} ${y}`, check),
    longPress: (x, y, ms, check) => dispatch(`longpress x=${x} y=${y} ms=${Math.round(ms)}`, `input swipe ${x} ${y} ${x} ${y} ${Math.round(ms)}`, check, 15_000 + ms),
    swipe: (x1, y1, x2, y2, check) => dispatch(`swipe x1=${x1} y1=${y1} x2=${x2} y2=${y2} ms=300`, `input swipe ${x1} ${y1} ${x2} ${y2} 300`, check),
    drag: (x1, y1, x2, y2, check) => dispatch(`drag x1=${x1} y1=${y1} x2=${x2} y2=${y2} ms=600`, `input draganddrop ${x1} ${y1} ${x2} ${y2} 1200`, check),
    // One touch from the press to the release: down at the first point, straight to each next point in equal steps,
    // up at the last. The times are lower bounds, so what it took is measured and returned.
    gesture: (g, check) => press(async () => {
      const pts = g.points.map((p) => [Math.round(p.x), Math.round(p.y)]), STEPS = 6, legs = pts.length - 1;
      const nap = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : null);
      const began = Date.now();
      await agent.call(`touch do=down x=${pts[0][0]} y=${pts[0][1]}`, undefined, check);
      // The finger is down on the phone: whatever fails from here, the touch has begun — not done again over adb.
      try { try {
        await nap(g.holdMs ?? 0);
        for (let i = 0; i < legs; i++) {
          const [x1, y1] = pts[i], [x2, y2] = pts[i + 1];
          for (let k = 1; k <= STEPS; k++) { await agent.call(`touch do=move x=${Math.round(x1 + (x2 - x1) * k / STEPS)} y=${Math.round(y1 + (y2 - y1) * k / STEPS)}`); await nap((g.moveMs ?? 0) / (legs * STEPS)); }
        }
        await nap(g.stayMs ?? 0);
        if (g.beforeUp) await g.beforeUp();
      } finally { await agent.call(`touch do=up x=${pts.at(-1)[0]} y=${pts.at(-1)[1]}`); } } catch (err) { throw Object.assign(err, { sent: true }); }
      return Date.now() - began;
    }, () => { check?.(); return gestureOverAdb(g); }),
    key: (name, check) => dispatch(`key name=${name}`, `input keyevent KEYCODE_${name === 'BACKSPACE' ? 'DEL' : name}`, check),
    // One of her resident apps is brought from its display to the main one; any other is opened.
    launch: async (pkg, check) => {
      if (await resident.front(pkg, check).catch(() => false)) return true;
      check?.();
      return dispatch(`start pkg=${pkg}`, `monkey -p ${pkg} -c android.intent.category.LAUNCHER 1`, check);
    },
    stop: (pkg, check) => dispatch(`stop pkg=${pkg}`, `am force-stop ${pkg}`, check),
    openLink: (url, check) => dispatch(`start url="${String(url).replace(/"/g, '%22')}"`, `am start -a android.intent.action.VIEW -d '${String(url).replace(/'/g, '%27')}'`, check),
    // Typing: the agent puts the words into the focused field as they are (any script, a password too, and it reads
    // back what the field now holds); a field that takes no such thing (a web page's, a game's own) gets them through
    // the input method, as before.
    type: async (text, opts = {}) => {
      // setText replaces the field. Append through the IME, never reconstruct it from display text.
      if (!opts.clear) return typing.type(text, opts);
      if (!phone.isReady) return typing.type(text, opts);
      let bytes;
      try {
        bytes = await agent.call(`text b64=${Buffer.from(text, 'utf8').toString('base64')}`, undefined, opts.check);
      } catch (err) {
        if (err?.sent) throw unknownError(err);
        opts.check?.();
        logger.debug?.(`phone agent text: ${err.message}; through the input method`);
        return typing.type(text, opts);
      }
      // A readback or Enter failure cannot undo the write. Never send the text again.
      const r = JSON.parse(bytes.toString('utf8'));
      const verified = r.password ? null : r.now === text;
      const submitted = Boolean(opts.submit && verified !== false);
      if (submitted) {
        opts.check?.();
        await backend.key('ENTER', opts.check);
      }
      const typed = [...text].length;
      audit({ kind: 'typed', chars: typed, verified, submit: submitted, via: 'agent' });
      return { typed, verified, submitted, field: r.password ? undefined : r.now?.slice(0, 200), cleared: verified && !text };
    },
    recognize, sameRegion,
    picture: (size) => viaAgent(async () => {
      // Only a rotated display reading can tell us the native dimensions.
      if (size?.rotation == null) return { data: await agent.call('screenshot display=0 size=1280 q=80', 20_000), mediaType: 'image/jpeg' };
      const edge = Math.max(size.width, size.height);
      return { data: await agent.call(`screenshot display=0 size=${edge} format=png`, 20_000), mediaType: 'image/png' };
    }, async () => ({ data: await phone.screenshot(), mediaType: 'image/png' })),
    zoom: async (region, size, source) => {
      const crop = async () => {
        const z = zoomPng(source?.data ?? await phone.screenshot(), region, size);
        if (z.error) throw new Error(z.error);
        return { ...z, data: z.png, mediaType: 'image/png' };
      };
      if (source || !size) return crop();
      return viaAgent(async () => {
        const z = zoomBox(size, region);
        const data = await agent.call(`screenshot display=0 x=${z.x} y=${z.y} w=${z.w} h=${z.h} outW=${z.width} outH=${z.height}`, 20_000);
        if (pictureType(data) !== 'image/png') throw new Error('phone agent gave no crop');
        return { ...z, scale: Math.round(z.scale * 100) / 100, data, mediaType: 'image/png' };
      }, crop);
    },
  };
  // The apps one can open, by package with the name a person sees (cached a minute).
  let labelCache = { at: 0, map: {} };
  async function labels(refresh = false) {
    if (!refresh && Date.now() - labelCache.at < 60_000) return labelCache.map;
    const map = await viaAgent(async () => Object.fromEntries((await agent.json('apps')).map((a) => [a.pkg, a.label])), async () => Object.fromEntries((await phone.apps()).map((p) => [p, p])));
    labelCache = { at: Date.now(), map };
    return map;
  }
  // One touch from the press to the release, as plain motion events (adb `input motionevent`, one shell script so the
  // finger is down throughout): down at the first point, straight to each next point in equal steps, up at the last.
  // The times are lower bounds — each event costs the phone a moment — so what it took is measured and returned.
  async function gestureOverAdb({ points, holdMs = 0, moveMs = 0, stayMs = 0, beforeUp }) {
    const pts = points.map((p) => [Math.round(p.x), Math.round(p.y)]), STEPS = 6, legs = pts.length - 1;
    const nap = (ms) => (ms > 0 ? `sleep ${(ms / 1000).toFixed(2)}; ` : '');
    let script = `input motionevent DOWN ${pts[0][0]} ${pts[0][1]}; ${nap(holdMs)}`;
    for (let i = 0; i < legs; i++) {
      const [x1, y1] = pts[i], [x2, y2] = pts[i + 1];
      for (let k = 1; k <= STEPS; k++) script += `input motionevent MOVE ${Math.round(x1 + (x2 - x1) * k / STEPS)} ${Math.round(y1 + (y2 - y1) * k / STEPS)}; ${nap(moveMs / (legs * STEPS))}`;
    }
    const [xe, ye] = pts.at(-1);
    script += nap(stayMs);
    const began = Date.now();
    // The release is its own command, so the caller can look at the screen while the finger is still down; it is
    // sent whatever happened before it — a finger left down would hold every touch after it.
    try { await phone.adbExec(['shell', `${script}true`], { timeout: 30_000 + holdMs + moveMs + stayMs }); if (beforeUp) await beforeUp(); }
    finally { await phone.adbExec(['shell', `input motionevent UP ${xe} ${ye}`]); }
    return Date.now() - began;
  }
  const tools = createPhoneTools({ backend, audit, secret: (app) => phone.accounts.secret(app) });
  phone.tools = tools;
  // What each call lands on, for whoever holds calls back before they run (src/lands.js).
  ctx.effect(() => { const offs = PHONE_TOOLS.map((n) => registerLands(n, (input, session) => tools.lands(n, input, session))); return () => { for (const f of offs) f(); }; }, 'dsh-dot/phone: what its calls land on');

  // Her app accounts. Registered whatever the emulator's state, so her conversation and her hands both have it.
  ctx.effect(() => { const offs = [registerLands('account', async () => null), registerHers('account')]; return () => { for (const f of offs) f(); }; }, 'dsh-dot/phone: account is hers and her hands\'');
  // No password is in what she reads or in the audit log: the typing tools type it (accounts.secret).
  ctx.inject(['tools'], (scope) => {
    scope.effect(() => scope.tools.register({
      name: 'account',
      description: '你各个 App 的账号密码（存在主机上，不进记忆）。action：get 取某个 App 的登录名——没记过的会给你手机号，拿去注册；密码不给你看，打字的工具写 account: "App 名" 就替你打进密码框。set 在注册成功后马上记下 login（密码已经是替你打的那个，不用填；App 逼你换了别的密码才填 password）；list 列出记过哪些 App 和登录名。app 写 App 的名字，比如 "小红书"。',
      parameters: { type: 'object', properties: { action: { type: 'string', enum: ['get', 'set', 'list'] }, app: { type: 'string' }, login: { type: 'string' }, password: { type: 'string' }, note: { type: 'string' } }, required: ['action'], additionalProperties: false },
      output: { schema: { type: 'object', properties: { action: { type: 'string' } }, required: ['action'], additionalProperties: true }, render: (_a, v) => [{ type: 'text', text: renderAccount(v) }] },
      async execute(args) {
        const action = args.action;
        try {
          if (action === 'list') return { action, accounts: phone.accounts.list() };
          if (action === 'get') { const r = phone.accounts.get(args.app); audit({ kind: 'account-get', app: r.app, found: r.found }); return { action, ...r }; }
          if (action === 'set') { const r = phone.accounts.set(args.app, args); audit({ kind: 'account-set', app: r.app, login: args.login, changed: r.changed }); return { action, ...r }; }
          return { action: String(action), error: 'action: get, set or list' };
        } catch (err) { return { action: String(action), error: err.message }; }
      },
    }), 'dsh-dot/phone: account tool');
  });

  // The seven tools (tools.js). A picture goes through the attachment store, like any tool's, and is kept as a file
  // where pictures are kept (src/pictures.js: her computer), the path said.
  ctx.inject(['tools'], (scope) => {
    for (const def of toolDefs()) {
      scope.effect(() => scope.tools.register({
        ...def,
        output: { schema: { type: 'object', properties: { text: { type: 'string' } }, additionalProperties: true }, render: (_a, v) => [{ type: 'text', text: String(v?.text ?? '') }, ...(v?.image ? [{ type: 'image', attachment: v.image }] : [])] },
        async execute(args, exec) {
          const r = await tools.run(def.name, args, exec?.agent?.session, exec);
          const p = r.image ? await picture(r.image, { store: ctx.get?.('attachments'), said: phoneSaid, warn: (m) => logger.warn(`phone picture: ${m}`) }) : null;
          audit({ kind: 'phone-tool', tool: def.name, error: Boolean(r.error), lines: String(r.text ?? '').split('\n').length, ...(p ? { image: Boolean(p.image) } : {}) });
          return { text: p ? `${r.text}\n${p.line}` : r.text, ...(r.receipt ? { receipt: r.receipt } : {}), ...(r.error ? { error: true } : {}), ...(p?.image ? { image: p.image } : {}) };
        },
      }), `dsh-dot/phone: ${def.name}`);
    }
  });

  ctx.inject(['commands'], (scope) => {
    scope.effect(() => scope.commands.register({
      name: 'phone',
      description: 'the phone: status; "doctor" checks this machine (virtualization, disk, memory, ports, downloads, the phone network) and "doctor fix <id>" applies a one-click fix; "accept [GB]" accepts the Android SDK license and installs it (with that much storage, default 16); "size <GB>" sets the storage of a phone not yet created; "number <digits>" sets her phone number ("number -" clears it); "restart" reboots the emulator; "screenshot" saves the screen to the phone home',
      input: { hint: '[doctor [fix <id>] | accept [GB] | size <GB> | number <digits> | on | off | retry | restart | screenshot | notifications | notify [mute|wake <pkg>]]' },
      handler: async ({ rawInput }) => {
        const arg = String(rawInput ?? '').trim();
        let extra = '';
        const [verb0, arg1] = arg.split(/\s+/);
        if (verb0 === 'doctor') {
          // /phone doctor · /phone doctor fix <id>: the machine check, independent of the dot component.
          if (arg1 === 'fix') {
            const id = arg.split(/\s+/)[2];
            const f = FIXES[id];
            if (!f) return { kind: 'success', text: `phone: unknown fix "${id ?? ''}" — one of ${Object.keys(FIXES).join(', ')}` };
            try { writeSections({ [f.section]: f.values }); } catch (err) { return { kind: 'success', text: `phone: ${err.message}` }; }
            return { kind: 'success', text: `✅ ${f.label}（写入 ~/.dsh/dsh-dot.json）${f.apply === 'restart-phone' ? '\n/phone restart 生效' : '\n重启 dsh 生效'}` };
          }
          try { return { kind: 'success', text: doctorReport(await phone.doctor()) }; } catch (err) { return { kind: 'success', text: `phone: doctor failed: ${err.message}` }; }
        }
        if (verb0 === 'accept') {
          try { if (arg1) phone.setStorage(arg1); } catch (err) { return { kind: 'success', text: `phone: ${err.message}` }; }
          phone.accept(); extra = `\nlicense accepted; installing/booting now with ${phone.storage().gb} GB of storage — about 2 GB to download, often 10–30 min. /phone or the dsh-dot panel shows progress; she can talk meanwhile and says so when the phone is ready`;
        }
        else if (verb0 === 'size') {
          if (!arg1) { const st = phone.storage(); extra = `\nstorage: ${st.gb} GB${st.fixed ? ' (fixed: the phone exists)' : ' (used when the phone is created)'}`; }
          else { try { phone.setStorage(arg1); extra = `\nstorage set to ${arg1} GB for when the phone is created`; } catch (err) { extra = `\n${err.message}`; } }
        }
        else if (verb0 === 'number') {
          const rest = arg.slice('number'.length).trim();
          if (rest) { try { phone.setNumber(rest); extra = `\nnumber ${cfg.number ? `set to ${cfg.number}` : 'cleared'}`; } catch (err) { extra = `\n${err.message}`; } }
        }
        else if (arg === 'retry') { if (phone.state === 'error') { void start(); extra = '\nretrying'; } else extra = `\nnothing to retry (state ${phone.state})`; }
        else if (arg === 'restart') { await phone.restart(); extra = '\nrestarting'; }
        else if (arg === 'on' || arg === 'off') { try { await phone.power(arg === 'on'); extra = arg === 'on' ? '\nswitched on; booting' : '\nswitched off (stays off across dsh restarts; /phone on to switch it on)'; } catch (err) { extra = `\n${err.message}`; } }
        else if (arg === 'screenshot' && phone.isReady) { const file = join(home, 'last.png'); writeFileSync(file, await phone.screenshot()); extra = `\nsaved ${file}`; }
        if (arg === 'notifications') extra = `\n${recent.length ? recent.map((n) => `${n.at.slice(11, 19)} ${n.pkg}: ${n.title} — ${n.text}${n.lagMs !== undefined ? ` (seen ${(n.lagMs / 1000).toFixed(1)}s after the app posted it)` : ''}`).join('\n') : '(none since start)'}`;
        else if (/^notify\b/.test(arg)) {
          const [, verb, pkg] = arg.split(/\s+/);
          if ((verb === 'mute' || verb === 'wake') && pkg) { phone.setNotifyPolicy(pkg, verb); extra = `\n${pkg}: ${verb}`; }
          const pol = phone.notifyPolicy();
          extra += `\nnotifications wake her from every app except: ${pol.muted.length ? pol.muted.join(', ') : '(none muted)'}\napps seen: ${pol.apps.length ? pol.apps.map((a) => `${a.pkg} ×${a.count} (${a.policy})`).join(', ') : '(none yet)'}\n/phone notify mute <pkg> · /phone notify wake <pkg>`;
        }
        const s = phone.status();
        return { kind: 'success', text: `${fileError() ? `⚠️ ~/.dsh/dsh-dot.json 格式不对，整个文件被忽略：${fileError()}\n` : ''}phone: ${s.state}${s.slowBoot ? ' — booting slowly, still going' : ''}${s.progress ? ` — ${s.progress.text}` : ''}${s.error ? ` — ${s.error}` : ''}\nserial: ${serial} · Android API ${cfg.api} (${abi}) · ${cfg.window ? 'window' : 'headless'} · home: ${home}\nlive view: ${phone.publicLiveViewUrl ?? phone.liveViewUrl ?? 'off'}\nstorage: ${phone.storage().gb} GB · license: ${cfg.acceptLicense ? 'accepted' : `not accepted (${LICENSE_URL})`}\nnumber: ${cfg.number || '(none: /phone number <digits>)'} · accounts: ${phone.accounts.count()} app(s) in ${phone.accounts.file ?? 'the account store'}${extra}` };
      },
    }), 'dsh-dot/phone: /phone command');
  });

  ctx.effect(() => () => shade.stop(), 'dsh-dot/phone: notification watch');
  ctx.effect(() => {
    const timer = cfg.keepAppsAlive && cfg.keepAliveEveryMinutes > 0 ? setInterval(() => { if (phone.isReady) void keepAppsAlive(); }, cfg.keepAliveEveryMinutes * 60000) : null;
    return () => { if (timer) clearInterval(timer); };
  }, 'dsh-dot/phone: keep apps alive');
  ctx.effect(() => {
    if (off) { setState('off'); logger.info('phone is switched off (/phone on, or the dot page, to switch it on)'); } else void start();
    return () => {
      stopping = true;
      if (aliveTimer) { clearInterval(aliveTimer); aliveTimer = null; }
      // The phone keeps running across dsh restarts, like the computer does; the agent on it goes with us (the next
      // start pushes and starts its own).
      resident.stop();
      void agent.dispose();
    };
  }, 'dsh-dot/phone: emulator lifecycle');
}
