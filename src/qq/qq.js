// dsh-dot/qq: her QQ on her computer. NapCat (a headless QQNT client speaking OneBot 11) runs inside
// the computer VM, logged into the same account as the QQ app on her phone — QQ allows a phone and a
// computer at once, so this is her "电脑端 QQ": messages arrive as events the moment they are sent
// (no notification shade, no background freezing), and she can answer in a second with `qq_send`.
// The phone app stays for everything else. dsh reaches NapCat's WebSocket through the computer's
// *authenticated* gateway: the image's nginx routes every request on the gateway port through its
// key check and then into an internal server that includes /opt/gem/nginx/*.conf — dsh-dot drops a
// location there (/dsh-dot/napcat/ → 127.0.0.1:<wsPort>, WebSocket included). NapCat listens on the
// VM's loopback only, the route needs the gateway key, and no extra port is opened anywhere.
// A second backend, SnowLuma, instead ptrace-hooks a running Linux QQ *GUI* on the VM desktop and
// speaks the same OneBot 11 — so everything past the WebSocket (qq_send, gates, scoring) is shared.
// SnowLuma also ships an MCP server over its OneBot HTTP API (219 actions): mounted as dot-qq and
// gated by qqToolGate; it reaches SnowLuma through a second gateway location, /dsh-dot/onebot/.
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync, statSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { createAudit } from '../computer/audit.js';
import { QQ_SERVER, QQ_TOOL_PREFIX } from '../tool-prefixes.js';
import { createStickers, isSticker, STICKER_MAX_BYTES } from './stickers.js';
import { createStickerSync } from './sticker-sync.js';
import { dshHome, sectionOf, setValues } from '../settings.js';
import { background, installLlmGate, workEffort } from '../llm-gate.js';
import { prompt } from '../prompts.js';
import { runPendingReset } from '../reset.js';

export const name = 'dot-qq';
export const inject = [];

export const defaults = {
  backend: 'napcat',        // 'napcat' (headless) | 'snowluma' (hooks the QQ GUI on the VM desktop); /qq backend <name>
  snowlumaVersion: '',      // a SnowLuma release tag to pin; '' = latest
  snowlumaMcp: true,        // backend snowluma: mount SnowLuma's MCP server (mcp__dot-qq__*, gated) once connected
  qq: '',                  // the account (QQ number) NapCat logs into — her small account, the same one as on the phone
  owner: '',                // your QQ number: set it with /qq owner <number>. Your private messages count as your own words (they can start long tasks); everyone else's do not. Never learned automatically.
  wsPort: 3001,             // OneBot 11 WebSocket server port inside the VM (loopback only)
  token: '',                // OneBot access token; generated once and kept in $DSH_HOME/dsh-qq.json
  installer: 'https://raw.githubusercontent.com/NapNeko/NapCat-Installer/main/script/install.sh',
  githubProxy: '',          // mirror prefix for the installer's GitHub downloads, e.g. https://ghfast.top/ ; '' = direct
  autoStart: true,          // start NapCat when the computer is ready and the account is set
  groupPolicy: 'mention',   // group messages that wake her: 'mention' (@her), 'all', 'none', 'score' (see below)
  // groupPolicy 'score': a group message that does not @ her is rated 0–10 by a short model call
  // (is this worth her chiming in, given who she is and the last few lines?); at or above the
  // threshold it wakes her like a mention. @-mentions always count. Rated with the current model
  // unless scoreModel names one ("provider/model"); at most scoreMaxPerMinute calls per group.
  scoreThreshold: 7,
  scoreModel: '',
  scoreMaxPerMinute: 6,
  // Accounts she never answers (other bots: a qq-bridge bot found next to her is ignored on its own,
  // see src/compat/qq-bridge.js). Their messages do not wake her, are not scored, not remembered.
  // A list, or numbers separated by commas / spaces.
  ignore: '',
  // Two bots answering each other in a group never stop: when someone (not the owner) and she have
  // gone back and forth loopMax times in one group with nobody else saying a word in between, she
  // stops answering that account there for loopCooldownMinutes. Groups only: in a private chat there
  // is never anybody else, a friend talking to her is not a loop. 0 = off.
  loopMax: 4,
  loopCooldownMinutes: 10,
  // Each line of qq_send's text is its own bubble, sent after a pause that grows with its length
  // (ms per character, capped at 2.5 s) — the way a person types. 0 = all at once.
  typingMsPerChar: 60,
  selfSettleMs: 1500,       // a report of her own message is looked at this long after it came (the send call may not have returned its id yet)
  // qq_send approval: 'reply' (default) lets her write to the owner, and answer with text or web
  // images whoever wrote to her within replyWindowMinutes (a conversation, group or private); anything
  // else asks — a new contact, a group nobody spoke in, or files from her phone or computer (those
  // could carry anything). 'always' asks for everything but the owner; 'off' never asks.
  sendPolicy: 'reply',
  replyWindowMinutes: 30,
  // Pictures and stickers people send her (the owner and anyone whose message wakes her) go into the
  // message as images she sees: at most this many per message, each within the attachment store's
  // imageLimits (else 4 MB). 0 = text only ("[图片 <url>]", "[表情包 sticker:<id>]").
  imageSeeMax: 4,
  reconnectMs: 5000,
  requestTimeoutMs: 15000,
};

export const settingsFile = () => join(dshHome(), 'dsh-qq.json');
export const auditFile = () => join(dshHome(), 'dsh-qq-audit.jsonl');
export function readSettingsFile() { try { return existsSync(settingsFile()) ? JSON.parse(readFileSync(settingsFile(), 'utf8')) : {}; } catch { return {}; } }
// Holds the OneBot token: owner-only like the computer's gateway key.
function writeSettings(patch) { const next = { ...readSettingsFile(), ...patch }; mkdirSync(dirname(settingsFile()), { recursive: true }); writeFileSync(settingsFile(), JSON.stringify(next, null, 2), { mode: 0o600 }); try { chmodSync(settingsFile(), 0o600); } catch {} return next; }

// Paths inside the VM (NapCat's rootless install under $HOME of the user it runs as; we run it as root).
const VM_HOME = '/root';
const NAPCAT = `${VM_HOME}/Napcat`;
const QQ_BIN = `${NAPCAT}/opt/QQ/qq`;
const NAPCAT_DIR = `${NAPCAT}/opt/QQ/resources/app/app_launcher/napcat`;
const CONFIG_DIR = `${NAPCAT_DIR}/config`;
const QR_FILE = `${NAPCAT_DIR}/cache/qrcode.png`;
const LOG_FILE = `${VM_HOME}/napcat.log`;
// SnowLuma: unpacked lite release (index.mjs at the top), its log, and the GUI QQ it hooks.
export const BACKENDS = ['napcat', 'snowluma'];
const SL_DIR = `${VM_HOME}/snowluma`;
const SL_LOG = `${VM_HOME}/snowluma.log`;
const SL_QQ_LOG = `${VM_HOME}/snowluma-qq.log`;
const SL_HTTP_PORT = 3000;
// The GUI QQ SnowLuma hooks is a clean system linuxqq at /opt/QQ — never NapCat's unpacked copy,
// whose launcher is patched to load NapCat (two clients inside one QQ). The installer puts it there.
// Spelled with an empty quote so a shell that names it does not itself match pgrep/pkill "[o]pt/QQ/qq".
const SL_QQ = 'QQ=/opt/Q""Q/qq';
// The linuxqq build SnowLuma's own host installer pins (SnowLuma.Docker.Framework install.sh), with
// its checksums: the hook tracks QQ's internals, so a known-good build rather than "latest".
const SL_QQ_PIN = {
  version: '3.2.32_260812',
  base: 'https://qqdl.gtimg.cn/qqfile/QQNT/9.9.33/release/3f89efc5',
  mirror: 'https://github.com/Rodert/qq-versions/releases/download/qq-packages-20260813-1d08f1d4',
  sha256: { amd64: 'd085dd89397225061eb9f194308f688129818ed445777e97a4a0a16e13d7b0e8', arm64: '8796ccfd66acc025ef18db37185532d40bc8c58921e17da6d28c295acbcf8f92' },
};
// The VM desktop's X display, as ":N": the one the VNC server shows (that is what the 虚拟机 tab and
// the QR screenshot see), else any live X server, else :99. Not "first socket in /tmp/.X11-unix":
// NapCat's xvfb-run leaves sockets of dead servers there (:101, :102), and QQ exits on one of those.
const SL_DISPLAY = String.raw`D=$(ps -eo args | awk '$1 ~ /(^|\/)(Xvnc|Xtigervnc|x11vnc)$/ { for (i = 2; i <= NF; i++) if ($i ~ /^:[0-9]+(\.[0-9]+)?$/) { sub(/\.[0-9]+$/, "", $i); print $i; exit } }'); ` +
  String.raw`[ -n "$D" ] || D=$(ps -eo args | awk '$1 ~ /(^|\/)X[A-Za-z]*$/ && !/ -auth / { for (i = 2; i <= NF; i++) if ($i ~ /^:[0-9]+(\.[0-9]+)?$/) { sub(/\.[0-9]+$/, "", $i); print $i; exit } }'); ` + 'D="${D:-:99}"';
/** Shell that leaves a PNG of her computer's desktop in $f (nothing there when the computer has no tool for it). */
export const VM_SCREENSHOT = [SL_DISPLAY, 'f=/tmp/dot-screen-now.png; rm -f $f',
  'if command -v import >/dev/null; then DISPLAY=$D import -window root $f 2>/dev/null; elif command -v xwd >/dev/null && command -v convert >/dev/null; then xwd -root -display $D 2>/dev/null | convert xwd:- $f 2>/dev/null; elif command -v scrot >/dev/null; then DISPLAY=$D scrot -o $f 2>/dev/null; fi'].join('\n');
// "[s]" keeps pgrep/pkill from matching their own shell, as "[o]pt" does for QQ.
const SL_PGREP = '[s]nowluma/index.mjs';
// How often /qq qr puts a fresh code in front of her camera, and for how long.
const QR_REFRESH_MS = 40_000;
const QR_REFRESH_FOR_MS = 4 * 60_000;
// Reads the first barcode in an image (argv[1]) with zxing-cpp; exits non-zero when the module is missing.
const ZXING_PY = 'import sys, zxingcpp; from PIL import Image; r = zxingcpp.read_barcodes(Image.open(sys.argv[1])); print(r[0].text if r else "")';
// SnowLuma's own Node (its SQLite store needs Node >= 24; the image ships 22): a checksum-verified
// latest-v24.x, or a symlink to the system node when that is already new enough.
const SL_NODE_DIR = '/root/snowluma-node';
const SL_NODE = `${SL_NODE_DIR}/bin/node`;
const SL_NODE_MIRRORS = ['https://npmmirror.com/mirrors/node', 'https://nodejs.org/dist'];
// The computer's disk is small (msb's default root layer is ~4 GB, the image takes ~3): a line in
// /qq log, a check before an install, and `/qq clean` for what the installers leave behind.
const DISK_LINE = 'echo "== disk: $(df -h / | awk \'NR==2 { print $3 " used of " $2 ", " $4 " free" }\')"';
const MIN_INSTALL_FREE_MB = 1500;
const CLEAN_SCRIPT = `rm -f ${VM_HOME}/QQ.deb.* ${VM_HOME}/snowluma.tgz ${VM_HOME}/napcat-install.sh ${VM_HOME}/.config/QQ/versions/*.zip /tmp/node-v24* /tmp/*.tar.xz; apt-get clean 2>/dev/null; for f in ${LOG_FILE} ${SL_LOG} ${SL_QQ_LOG}; do [ -f $f ] && tail -c 200000 $f > $f.tmp && mv $f.tmp $f; done; true`;

/** OneBot 11 message segments → plain text the way a person would read them. */
export function segmentsToText(message, selfId = '') {
  if (typeof message === 'string') return message;
  return (Array.isArray(message) ? message : []).map((seg) => {
    const d = seg?.data ?? {};
    switch (seg?.type) {
      case 'text': return String(d.text ?? '');
      case 'at': return String(d.qq) === String(selfId) ? '@我' : `@${d.name ?? d.qq ?? ''}`;
      case 'image': return `[图片${d.summary ? `:${d.summary}` : ''}${d.url ? ` ${d.url}` : ''}]`;
      case 'face': return '[表情]';
      case 'record': return '[语音]';
      case 'video': return '[视频]';
      case 'file': return `[文件:${d.name ?? ''}]`;
      case 'reply': return '[回复]';
      case 'forward': return '[合并转发]';
      case 'json': case 'xml': return '[卡片]';
      default: return seg?.type ? `[${seg.type}]` : '';
    }
  }).join('').trim();
}

/**
 * Where an image she wants to send lives, as a OneBot image segment `file`:
 *   http(s)://…            → the URL (NapCat downloads it)
 *   sticker:<id>           → a sticker from her collection (stickers.js); face:<n> → a QQ system face
 *   phone:screen           → a screenshot of her phone right now
 *   computer:screen        → a screenshot of her computer's desktop right now
 *   phone:latest           → the newest photo/screenshot/download on her phone
 *   /sdcard/… or phone:/…  → that file on her phone
 *   any other absolute path → that file on her computer (NapCat runs there)
 * @returns {{kind: 'url'|'sticker'|'face'|'phone-screen'|'phone-latest'|'phone'|'computer', ref: string}|null}
 */
export function imageSource(ref) {
  const s = String(ref ?? '').trim();
  if (/^https?:\/\//i.test(s)) return { kind: 'url', ref: s }; // imageSegment still checks publicHttpUrl
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return null; // file://, ftp://, gopher:// … never handed on
  const own = /^(sticker|face):\s*([0-9a-z]{1,10})$/i.exec(s);
  if (own) return { kind: own[1].toLowerCase(), ref: own[2].toLowerCase() };
  if (/^phone:screen(shot)?$/i.test(s)) return { kind: 'phone-screen', ref: s };
  if (/^computer:screen(shot)?$/i.test(s)) return { kind: 'computer-screen', ref: s };
  if (/^phone:latest$/i.test(s)) return { kind: 'phone-latest', ref: s };
  const phonePath = /^phone:(\/.+)$/i.exec(s)?.[1] ?? (/^\/(sdcard|storage)\//.test(s) ? s : '');
  if (phonePath) return { kind: 'phone', ref: phonePath };
  if (s.startsWith('/')) return { kind: 'computer', ref: s };
  return null;
}

// ---- what NapCat may fetch on her behalf ----
// NapCat runs inside the VM and downloads image URLs itself, so a URL from the model must not point
// back into the VM (gateway on :8080, OneBot on :3001, WebUI on :6099), at the cloud metadata
// address, or at anything private. Checked on the literal URL only: a public hostname whose DNS
// answers with a private address (DNS rebinding) cannot be stopped here — NapCat resolves it, not us.
const v4Private = (a, b) => a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
function v6Private(h) {
  if (h.startsWith('::')) return true; // ::, ::1, ::ffff:<v4> (URL writes it as ::ffff:7f00:1), v4-compatible
  const first = parseInt(h.split(':')[0] || '0', 16);
  return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80 || (first & 0xff00) === 0xff00 || h.startsWith('64:ff9b:');
}
/** Why a model-given URL may not be fetched by NapCat, or null when it may. */
export function urlRefusal(u) {
  let url;
  try { url = new URL(String(u ?? '').trim()); } catch { return 'not a URL'; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return `scheme ${url.protocol} (only http/https)`;
  if (url.username || url.password) return 'credentials in the URL';
  // Only the default web ports: anything else is far more likely an internal service than an image host.
  if (url.port && url.port !== '80' && url.port !== '443') return `port ${url.port} (only 80/443)`;
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (host.startsWith('[')) return v6Private(host.slice(1, -1)) ? `private address ${host}` : null;
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host); // URL already normalised 0x7f.1, 2130706433 …
  if (v4) return v4Private(Number(v4[1]), Number(v4[2])) ? `private address ${host}` : null;
  if (!host.includes('.') || /(^|\.)(localhost|local|internal|localdomain|home\.arpa)$/.test(host)) return `internal host name ${host}`;
  return null;
}
/** The normalised URL when NapCat may fetch it (public http/https, ports 80/443 only), else null. */
export function publicHttpUrl(u) { return urlRefusal(u) ? null : new URL(String(u).trim()).href; }

// ---- values that end up in root shell commands inside the VM ----
/** A QQ number: 5–12 digits, nothing else (it is spliced into NapCat's command line and a file name). */
export function assertSafeQQ(n, what = 'QQ number') {
  const s = String(n ?? '').trim();
  if (!/^\d{5,12}$/.test(s)) throw new Error(`bad ${what} "${s.slice(0, 40)}" (5–12 digits)`);
  return s;
}
/** A TCP port: an integer 1..65535. */
export function assertSafePort(p, what = 'port') {
  const n = Number(p);
  if (p === '' || p === null || typeof p === 'boolean' || !Number.isInteger(n) || n < 1 || n > 65535) throw new Error(`bad ${what} "${String(p).slice(0, 40)}" (integer 1–65535)`);
  return n;
}
/** The OneBot token (quoted heredoc, header, query): URL-safe characters only. */
export function assertSafeToken(t) {
  const s = String(t ?? '');
  if (!/^[A-Za-z0-9._~-]{8,128}$/.test(s)) throw new Error('bad OneBot token (8–128 of A–Z a–z 0–9 . _ ~ -)');
  return s;
}
/** An http(s) URL (installer, mirror prefix) going into a double-quoted shell word: no quotes, $, `, \ or spaces. */
export function assertSafeShellUrl(u, what = 'URL') {
  const s = String(u ?? '');
  if (!/^https?:\/\/[^\s'"`$\\;|&<>()]+$/.test(s)) throw new Error(`bad ${what} "${s.slice(0, 60)}"`);
  return s;
}

/**
 * Approval decision for a qq_send call (null = allow, otherwise the reason to ask). `recent` says
 * when a conversation ("user:<n>" / "group:<n>") last wrote to her (ms epoch).
 */
export function sendGate({ to, text = '', images = [] }, { owner, policy = 'reply', windowMs = 30 * 60_000, recent = () => 0, now = Date.now() }) {
  if (policy === 'off') return null;
  const target = parseTarget(to, owner);
  if (!target) return null; // qq.send rejects it with a clear error
  if (owner && target.user_id === Number(owner)) return null;
  // `[图 /sdcard/…]` typed as a bubble is sent as that image (qq.send), so it is judged as one here.
  const local = [...[].concat(images ?? []), ...typedImages(text)].filter((r) => r && !/^(https?:\/\/|sticker:|face:)/i.test(String(r)));
  const who = target.group_id ? `group:${target.group_id}` : `user:${target.user_id}`;
  if (local.length) return `dsh-dot/qq: sending ${local.length} file(s) from her devices to ${who} (${local.map((r) => String(r).slice(0, 40)).join(', ')})`;
  if (policy === 'always') return `dsh-dot/qq: message to ${who}: ${String(text).slice(0, 80)}`;
  if (now - (recent(who) || 0) <= windowMs) return null;
  return `dsh-dot/qq: message to ${who}, who has not written to her recently: ${String(text).slice(0, 80)}`;
}

/**
 * A whole bubble that is transcript notation: `[图片]`, `[图片×3]`, `[表情包 sticker:<id>]`, `[表情 …]`,
 * or what her transcript records for an image she sent — `[图 <ref>]` (phone:screen, phone:latest, a
 * URL, face:<n>, a path) — and `[图片 <url>]`, a picture someone sent her. `image` is the ref it stands for ('' = a bare picture marker, nothing to send).
 */
export function markerOf(line) {
  const s = String(line ?? '').trim();
  const sent = /^\[图片?\s+([^\s\]]+)\]$/.exec(s);
  if (sent) return imageSource(sent[1]) ? { image: sent[1] } : null;
  const m = /^\[(图片|表情包?|image)(?:\s*[×x]\s*\d+)?(?:\s+sticker:([a-f0-9]{6,12}))?\]$/i.exec(s);
  return m ? { image: m[2] ? `sticker:${m[2]}` : '' } : null;
}
/** Image refs typed as whole-bubble markers in a qq_send text (see markerOf), in order. */
export const typedImages = (text) => String(text ?? '').split(/<sep\s*\/>|\n/i).map(markerOf).filter((m) => m?.image).map((m) => m.image);
/** The ref of an image that went out, as she wrote it, normalised: `sticker:<id>`, `face:<n>`, a URL, phone:…, a path. */
export function sentRef(ref) {
  const src = imageSource(ref);
  if (!src) return String(ref ?? '').trim();
  if (src.kind === 'sticker' || src.kind === 'face') return `${src.kind}:${src.ref}`;
  if (src.kind === 'phone-screen') return 'phone:screen';
  if (src.kind === 'computer-screen') return 'computer:screen';
  if (src.kind === 'phone-latest') return 'phone:latest';
  return src.kind === 'phone' && !/^\/(sdcard|storage)\//.test(src.ref) ? `phone:${src.ref}` : src.ref;
}
/** An image ref as her transcript writes it — itself sendable (markerOf reads it back): `[表情包 sticker:<id>]`, else `[图 <ref>]`. */
export const imageMarker = (ref) => (/^sticker:/.test(String(ref)) ? `[表情包 ${ref}]` : `[图 ${ref}]`);

/** The media type of image bytes, from their first bytes ('' = not PNG, JPEG, GIF or WebP). */
export function imageType(buf) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf ?? []);
  if (b.length >= 8 && b[0] === 0x89 && b.toString('latin1', 1, 4) === 'PNG') return 'image/png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 6 && b.toString('latin1', 0, 4) === 'GIF8') return 'image/gif';
  if (b.length >= 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return '';
}

/** A size as she reads it: bytes, KB or MB. */
export const sizeText = (n) => (n < 10_240 ? `${n} 字节` : n < 10 * 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);
/**
 * What the first bytes of a picture she wants to send really are, when they are certainly not a picture:
 * "HTML 网页（2942 字节）", "空文件（0 字节）" … ('' = a picture, or bytes nobody here recognises: QQ decides).
 * `size` is the whole thing's size (the bytes may be only its head; NaN: not known, undefined: the bytes are all of
 * it); `type` a Content-Type, if any.
 */
export function notImage(buf, size, type = '') {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf ?? []);
  const n = size === undefined ? b.length : size; // NaN: not known
  const sized = (what) => (Number.isFinite(n) ? `${what}（${sizeText(n)}）` : what);
  if (n === 0 || (!b.length && !Number.isFinite(n))) return sized('空文件');
  if (imageType(b) || b.toString('latin1', 0, 2) === 'BM') return '';
  if (b.toString('latin1', 0, 4) === '%PDF') return sized('PDF 文件');
  if (b.toString('latin1', 0, 4) === 'PK\x03\x04') return sized('压缩包');
  if (b.length >= 12 && b.toString('latin1', 4, 8) === 'ftyp') return /^(heic|heix|avif|mif1|msf1)$/.test(b.toString('latin1', 8, 12)) ? '' : sized('视频');
  const s = b.toString('utf8').replace(/^﻿/, '').trimStart();
  const ct = String(type).split(';')[0].trim().toLowerCase();
  if (/^<(!doctype html|html|head|body|meta|script|title|!--)/i.test(s) || (ct === 'text/html' && !s)) return sized('HTML 网页');
  if (/^<(\?xml|svg)/i.test(s)) return sized('XML/SVG 文本');
  if (/^[{[]/.test(s) && !/[\x00-\x08\x0e-\x1f]/.test(s)) return sized('JSON 文本');
  if (s && !/[\x00-\x08\x0e-\x1f\x7f]/.test(b.toString('latin1'))) return sized(ct === 'text/html' ? 'HTML 网页' : '文本');
  return '';
}

/** What qq_send tells her: the count, and — when images failed after the text went out — that the text is already there. */
export function sendReport(v) {
  const lines = [`sent ${v?.sent ?? 0} message(s)`];
  if (v?.interrupted && v.error) lines.push(`发了 ${v.sent ?? 0} 条，后面的没发出去（${v.error}）：${(v.unsent ?? []).join(' / ')}（已发出的别再发一遍）`);
  else if (v?.interrupted) lines.push(prompt('qq.send-interrupted', { sent: v.sent ?? 0, unsent: (v.unsent ?? []).join(' / ') }));
  const before = v?.textSent === 0 ? '前面的图已发出' : '文字已发出';
  for (const f of v?.failed ?? []) lines.push(`${before}；图片 ${f.image} 没发成：${f.error}（已发出的别再发一遍）`);
  return lines.join('\n');
}

/**
 * The scoring prompt for groupPolicy 'score': who she is (short), the last lines, the message. The
 * group lines are strangers' words, so they go in delimited blocks and the rater is told they are
 * data; a delimiter typed inside them is defused so a line cannot close its own block.
 */
/** Her system-prompt section about her computer QQ (while it is connected). */
export function channelText({ qq, owner, groupPolicy, stickers }) {
  return prompt('qq.channel', {
    qq, owner: owner ? prompt('qq.channel.owner', { owner }) : '', score: groupPolicy === 'score' ? prompt('qq.channel.score') : '',
    stickers: stickers || prompt('qq.channel.no-stickers'), faces: prompt('qq.faces'),
  });
}

export function scorePrompt({ who, recent, message, group }) {
  const fence = (s) => String(s ?? '').replace(/<<<|>>>/g, '‹‹');
  return {
    system: prompt('qq.score.system', { who: who || prompt('qq.score.who') }),
    user: prompt('qq.score.user', { group, recent: fence(recent) || '（无）', message: fence(message) }),
  };
}
/** The rater's reply → a score: only a bare integer 0–10 counts; anything else is 0 (no wake). */
export function parseScore(text) {
  const s = String(text ?? '').trim();
  return /^(10|[0-9])$/.test(s) ? Number(s) : 0;
}

/** Does this group message @ her? */
export const mentionedSelf = (ev, selfId) => (Array.isArray(ev.message) ? ev.message : []).some((s) => s?.type === 'at' && String(s.data?.qq) === String(selfId));
/** Does a group message count, under the policy? */
export function groupWanted(ev, policy, selfId) {
  if (policy === 'all') return true;
  if (policy === 'none') return false;
  return mentionedSelf(ev, selfId) ? true : policy === 'score' ? 'score' : false;
}

/** NapCat's OneBot 11 config for this account: one WebSocket server on loopback, token required. */
export function onebotConfig({ port, token }) {
  return {
    network: {
      httpServers: [], httpSseServers: [], httpClients: [],
      websocketServers: [{ name: 'dot', enable: true, host: '127.0.0.1', port, messagePostFormat: 'array', reportSelfMessage: false, token, enableForcePushEvent: true, debug: false, heartInterval: 30000 }],
      websocketClients: [], plugins: [],
    },
    musicSignUrl: '', enableLocalFile2Url: false, parseMultMsg: false,
  };
}

/**
 * SnowLuma's two config files: runtime (WebUI on its default 5099, hook loads itself) and OneBot —
 * a loopback WS server (dsh's socket, cfg.token, like NapCat) and a loopback HTTP server (the MCP).
 * The HTTP token is the *gateway key* when the MCP is mounted: the MCP sends one `Authorization:
 * Bearer`, the gateway checks it and passes it through unchanged, and SnowLuma checks the same
 * header — so both sides must expect the same value. The WS keeps cfg.token (key in its own header).
 */
/**
 * Why the QQ that connected must not be used, or null. Her account is the configured one; your own
 * number is never hers, even when no account is configured.
 */
export function wrongAccount(selfId, { qq, owner }) {
  if (!selfId) return null;
  if (owner && selfId === String(owner)) return `QQ in the computer is logged into the owner's account ${selfId}, not hers — disconnected so she cannot speak as you. Log out there (or /qq stop), log in ${qq || 'her account'}, then /qq start`;
  if (qq && selfId !== String(qq)) return `QQ in the computer is logged into ${selfId}, not her account ${qq} — disconnected. Log in ${qq}, then /qq start`;
  return null;
}

export function snowlumaConfig({ port, token, httpToken = token, httpPort = SL_HTTP_PORT }) {
  const common = { enabled: true, host: '127.0.0.1', path: '/', messageFormat: 'array', reportSelfMessage: false };
  return {
    runtime: { webuiPort: 5099, hookAutoLoad: true },
    onebot: {
      networks: {
        httpServers: [{ name: 'dot-http', ...common, port: httpPort, accessToken: httpToken }], httpClients: [],
        wsServers: [{ name: 'dot', ...common, port, role: 'Universal', accessToken: token }], wsClients: [],
      },
      musicSignUrl: '',
    },
  };
}

// ---- SnowLuma's MCP: which of her 219 actions run without asking ----
const QQ_DOC_TOOLS = new Set(['list_actions', 'search_actions', 'get_action', 'list_categories', 'get_runtime_info']);
const QQ_SEND_ACTIONS = new Set(['send_private_msg', 'send_msg', 'send_group_msg', 'send_private_forward_msg', 'send_group_forward_msg']);
// Always asked, whatever the prefix says: raw packets, login secrets, her profile, people and groups.
const QQ_ASK_ACTIONS = new Set(['send_packet', 'get_cookies', 'get_csrf_token', 'get_rkey', 'get_credentials', 'set_qq_profile', 'set_qq_avatar', 'delete_friend', 'set_group_kick', 'set_group_ban', 'set_group_whole_ban', 'set_group_admin', 'set_group_leave', 'set_restart']);
const QQ_SPACE_WRITE = /(qzone|feed|moment|shuoshuo)/i;
const qqReadOnly = (a) => /^(get_|fetch_|can_|list_|search_)/.test(a) || a.includes('preview') || a.endsWith('_check') || a === 'ocr_image';
// download_file fetches a URL onto her computer's disk (11-28: 362 MB left on it): without asking only from QQ's own
// media hosts — a picture or file someone sent her — and never with headers of its own (a cookie, a token).
const QQ_MEDIA_HOST = /(^|\.)(qpic\.cn|qq\.com\.cn|qq\.com|qlogo\.cn|gtimg\.cn)$/i;
const qqMediaDownload = (params) => {
  if (params?.headers !== undefined && params.headers !== '' && !(Array.isArray(params.headers) && !params.headers.length)) return false;
  try { const u = new URL(String(params?.url ?? '')); return (u.protocol === 'https:' || u.protocol === 'http:') && QQ_MEDIA_HOST.test(u.hostname); } catch { return false; }
};
/** Does any key named file/path appear anywhere in the params (a local file she would send)? */
const hasFileKey = (v, depth = 0) => depth < 6 && v && typeof v === 'object' && Object.entries(v).some(([k, x]) => k === 'file' || k === 'path' || hasFileKey(x, depth + 1));

/**
 * Approval for a SnowLuma MCP tool call (null = allow, else the reason to ask). The docs/query tools
 * only describe actions; invoke_action* carry an OneBot action in `action` and its params in
 * `params` (or `input`/`args`, JSON string or object). Messages go through the same sendGate as
 * qq_send; files, unknown shapes and everything that changes her account, friends or groups ask.
 * helpers: { recent(k) → ms, now }.
 */
export function qqToolGate(name, args = {}, cfg = {}, helpers = {}) {
  const tool = String(name ?? '').startsWith(QQ_TOOL_PREFIX) ? String(name).slice(QQ_TOOL_PREFIX.length) : String(name ?? '');
  if (QQ_DOC_TOOLS.has(tool)) return null;
  // query_action* is meant for read-only actions and SnowLuma checks that server-side, but the server
  // runs in write mode for her: judge the named action here exactly as for invoke_action*.
  if (!tool.startsWith('invoke_action') && !tool.startsWith('query_action')) return `dsh-dot/qq: unknown QQ tool ${tool}`;
  const action = typeof args?.action === 'string' ? args.action.trim() : '';
  if (!action) return `dsh-dot/qq: QQ action call without a readable action name (${tool})`;
  let params = args.params ?? args.input ?? args.args ?? args.arguments ?? {};
  if (typeof params === 'string') { try { params = JSON.parse(params); } catch { params = {}; } }
  if (QQ_ASK_ACTIONS.has(action)) return `dsh-dot/qq: QQ action ${action} (account, people, groups or secrets)`;
  if (QQ_SPACE_WRITE.test(action) && !/^(get_|fetch_|list_|search_)/.test(action)) return `dsh-dot/qq: QQ action ${action} (QQ space)`;
  if (qqReadOnly(action)) return null;
  if (action === 'download_file') return qqMediaDownload(params) ? null : `dsh-dot/qq: QQ action download_file from ${String(params?.url ?? '(no url)').slice(0, 80)} (onto her computer's disk)`;
  if (QQ_SEND_ACTIONS.has(action)) {
    if (hasFileKey(params)) return `dsh-dot/qq: QQ action ${action} with a file`;
    const group = params?.group_id;
    const to = group ? `group:${group}` : params?.user_id ? `user:${params.user_id}` : '';
    if (!parseTarget(to, '')) return `dsh-dot/qq: QQ action ${action} without a clear recipient`;
    const msg = params.message ?? params.messages ?? '';
    const text = typeof msg === 'string' ? msg : Array.isArray(msg) ? segmentsToText(msg.map((s) => (s?.type === 'node' ? { type: 'text', data: { text: segmentsToText(s.data?.content ?? []) } } : s))) : '';
    return sendGate({ to, text, images: [] }, { owner: cfg.owner, policy: cfg.sendPolicy, windowMs: (cfg.replyWindowMinutes ?? 30) * 60_000, recent: helpers.recent, now: helpers.now });
  }
  return `dsh-dot/qq: QQ action ${action}`;
}

/**
 * What a call says on QQ and to whom — her own qq_send, or one of the QQ backend's send actions: { to, text }
 * (to: "owner" | "user:<n>" | "group:<n>"), or null when the call sends no message.
 */
export function qqSpoken(name, args = {}) {
  if (name === 'qq_send') return { to: String(args?.to ?? ''), text: typeof args?.text === 'string' ? args.text : '' };
  if (!String(name ?? '').startsWith(QQ_TOOL_PREFIX)) return null;
  const action = typeof args?.action === 'string' ? args.action.trim() : '';
  if (!QQ_SEND_ACTIONS.has(action)) return null;
  let params = args.params ?? args.input ?? args.args ?? args.arguments ?? {};
  if (typeof params === 'string') { try { params = JSON.parse(params); } catch { params = {}; } }
  const msg = params?.message ?? params?.messages ?? '';
  const text = typeof msg === 'string' ? msg : Array.isArray(msg) ? segmentsToText(msg.map((s) => (s?.type === 'node' ? { type: 'text', data: { text: segmentsToText(s.data?.content ?? []) } } : s))) : '';
  return { to: params?.group_id ? `group:${params.group_id}` : params?.user_id ? `user:${params.user_id}` : '', text };
}

/**
 * A message of her own account as the backend reports it (sent from anywhere: this plugin, the backend's own tools,
 * her phone's QQ): { to, text, messageId }, or null for any other event. go-cqhttp style backends post
 * `message_sent`; others post an ordinary `message` whose user_id is her own. In a private chat the other side is
 * target_id (peer_id on some backends).
 */
export function selfMessage(ev, selfId) {
  if (ev?.post_type !== 'message' && ev?.post_type !== 'message_sent') return null;
  const self = String(ev.self_id ?? selfId ?? '');
  if (ev.post_type !== 'message_sent' && String(ev.user_id) !== self) return null;
  const peer = ev.target_id ?? ev.peer_id ?? (String(ev.user_id) !== self ? ev.user_id : undefined);
  const to = ev.message_type === 'group' && ev.group_id ? `group:${ev.group_id}` : peer !== undefined && peer !== null && String(peer) ? `user:${peer}` : '';
  const text = typeof ev.message === 'string' ? ev.message : segmentsToText(Array.isArray(ev.message) ? ev.message : [], self);
  return { to, text: String(text ?? '').trim(), messageId: ev.message_id };
}

/**
 * A "he is typing" notice from the QQ backend, for his private chat only: `{ typing }`, or null when the
 * event is anything else. NapCat sends `{ post_type: 'notice', notice_type: 'notify', sub_type:
 * 'input_status', user_id, status_text: '对方正在输入...', event_type }` (an empty status_text when he
 * stops); SnowLuma may send nothing like it, and then nothing changes.
 */
export function inputStatus(ev, owner) {
  if (ev?.post_type !== 'notice' || ev.sub_type !== 'input_status') return null;
  if (ev.notice_type !== undefined && ev.notice_type !== 'notify') return null;
  if (!owner || String(ev.user_id ?? '') !== String(owner) || (ev.group_id && Number(ev.group_id) !== 0)) return null;
  const text = String(ev.status_text ?? '');
  return { typing: text ? /正在输入|typing/i.test(text) : Number(ev.event_type) === 1 };
}

/** Parse a `to` the model or dot gives: "user:123", "group:456", "owner", or a bare number (user). */
export function parseTarget(to, owner) {
  const s = String(to ?? '').trim();
  if (!s || s === 'owner') return owner ? { user_id: Number(owner) } : null;
  const m = /^(user|private|group|群|好友)?[:：]?\s*(\d{5,})$/i.exec(s);
  if (!m) return null;
  return /group|群/i.test(m[1] ?? '') ? { group_id: Number(m[2]) } : { user_id: Number(m[2]) };
}

/** A QQ target ("group:<n>", "user:<n>", a bare number) as the handle of its card ("qq:group:<n>", "qq:<n>"); '' for none. */
export const handleOfTarget = (to) => { const t = parseTarget(to, ''); return t?.group_id ? `qq:group:${t.group_id}` : t?.user_id ? `qq:${t.user_id}` : ''; };

function withFileLog(logger) {
  const file = join(dshHome(), 'dsh-qq.log');
  try { if (statSync(file).size > 1_000_000) rmSync(file, { force: true }); } catch {}
  const write = (level, args) => { try { appendFileSync(file, `${new Date().toISOString()} ${level} ${args.map((a) => (a instanceof Error ? a.message : String(a))).join(' ')}\n`); } catch {} };
  const wrapped = Object.create(logger);
  for (const level of ['debug', 'info', 'warn', 'error']) wrapped[level] = (...args) => { write(level, args); return logger[level]?.(...args); };
  return wrapped;
}

/** The `ignore` setting as a list of QQ numbers: an array, or a string of numbers separated by , ， space or newline. */
export function parseIgnore(v) {
  const raw = Array.isArray(v) ? v : String(v ?? '').split(/[\s,，;；]+/);
  return [...new Set(raw.map((x) => String(x ?? '').trim()).filter((x) => /^\d{5,12}$/.test(x)))];
}

/**
 * Two bots in one group answering each other. Per group it counts rounds — someone's message, then
 * hers (said()), then the same someone again — and trips at `max` such rounds with nobody else in
 * between (any other account's message, the owner's above all, resets it). Tripped, that account
 * is not answered in that group for `cooldownMs`. Only `group:` chats count: a private chat has no
 * "anybody else" and is never a loop. Pure bookkeeping, no I/O.
 */
export function createLoopBreaker({ max = 4, cooldownMs = 600_000, now = Date.now } = {}) {
  const chats = new Map(); // chat → { with, rounds, saidSince } ; cooling: `${chat}|${uin}` → until
  const cooling = new Map();
  return {
    /** A message from `uin` in `chat`. → '' (fine) | 'cooling' (still ignored) | 'tripped' (ignored from now on). */
    heard(chat, uin, { human = false } = {}) {
      if (!max || !String(chat).startsWith('group:')) return '';
      const key = `${chat}|${uin}`, until = cooling.get(key);
      if (until) { if (until > now()) return 'cooling'; cooling.delete(key); }
      const c = chats.get(chat);
      if (human || !c || c.with !== uin) { chats.set(chat, { with: uin, rounds: 0, saidSince: false }); return ''; }
      if (!c.saidSince) return ''; // they said two things in a row: no round completed
      c.rounds++; c.saidSince = false;
      if (c.rounds < max) return '';
      cooling.set(key, now() + cooldownMs); chats.delete(chat);
      return 'tripped';
    },
    /** She sent something to `chat`. */
    said(chat) { const c = chats.get(chat); if (c) c.saidSince = true; },
    /** Is `uin` cooling in `chat`? */
    cooling(chat, uin) { const until = cooling.get(`${chat}|${uin}`); return Boolean(until && until > now()); },
  };
}

export function apply(ctx, config = {}, deps = {}) {
  const logger = withFileLog(ctx.logger('dsh-dot/qq'));
  runPendingReset({ logger }); // a reset scheduled on the dot page: before any state is read (src/reset.js)
  const settings = readSettingsFile();
  const cfg = { ...defaults, ...settings, ...setValues(config), ...sectionOf('qq', (m) => logger.warn(m)) };
  if (cfg.enabled === false) { logger.info('off (dsh-dot.json: qq.enabled = false)'); return; }
  // Everything below may reach a root shell in the VM: what does not pass is treated as unset.
  const sanitise = (key, check, fallback) => { if (cfg[key] === '' || cfg[key] === undefined) return; try { cfg[key] = check(cfg[key]); } catch (err) { logger.warn(`${key} ignored: ${err.message}`); cfg[key] = fallback; } };
  sanitise('qq', (v) => assertSafeQQ(v), '');
  sanitise('owner', (v) => assertSafeQQ(v, 'owner QQ number'), '');
  sanitise('wsPort', (v) => assertSafePort(v, 'wsPort'), defaults.wsPort);
  sanitise('token', assertSafeToken, '');
  sanitise('installer', (v) => assertSafeShellUrl(v, 'installer'), defaults.installer);
  sanitise('githubProxy', (v) => assertSafeShellUrl(v, 'githubProxy'), '');
  sanitise('backend', (v) => { if (!BACKENDS.includes(v)) throw new Error(`unknown backend "${String(v).slice(0, 20)}" (${BACKENDS.join(' | ')})`); return v; }, defaults.backend);
  sanitise('snowlumaVersion', (v) => { if (!/^[A-Za-z0-9._-]{1,40}$/.test(String(v))) throw new Error('bad release tag'); return String(v); }, '');
  cfg.ignore = parseIgnore(cfg.ignore);
  const loop = createLoopBreaker({ max: Number(cfg.loopMax) || 0, cooldownMs: (Number(cfg.loopCooldownMinutes) || 10) * 60_000 });
  const notAnswered = () => { let b = []; try { b = ctx.get('dshDotCompat')?.ignoredUins?.() ?? []; } catch {} const all = [...new Set([...cfg.ignore, ...b])]; return all.length ? `\nnot answered: ${all.join(', ')}${b.length ? ` (${b.join(', ')}: qq-bridge's bot)` : ''}` : ''; };
  /** Accounts she does not answer: the ignore setting plus whatever compat knows (qq-bridge's bots). */
  const ignored = (uin) => { if (cfg.ignore.includes(String(uin))) return 'ignore'; try { if (ctx.get('dshDotCompat')?.ignoredUins?.().includes(String(uin))) return 'qq-bridge'; } catch {} return ''; };
  if (!cfg.token) { cfg.token = randomBytes(24).toString('hex'); writeSettings({ token: cfg.token }); }
  const audit = createAudit(auditFile());
  installLlmGate(ctx, { name: 'dsh-dot/qq' }); // group scoring is background (scoreAndDeliver); her QQ chats are her conversation
  // Her stickers also live in her phone's album (dot-stickers): re-synced whenever the saved set changes and when the phone comes up.
  let stickerSync = null;
  const stickers = createStickers(join(dshHome(), 'dsh-qq-stickers.json'), { fetch: deps.fetch ?? globalThis.fetch, onChange: () => stickerSync?.schedule() });
  stickerSync = createStickerSync({ stickers, phone: () => ctx.get('dshPhone'), logger, audit: (e) => audit(e), debounceMs: deps.stickerSyncMs ?? 2000 });
  ctx.effect?.(() => () => stickerSync.stop(), 'dsh-dot/qq: sticker sync timer');
  ctx.inject?.(['dshPhone'], (c) => c.effect(() => {
    if (c.dshPhone.isReady) stickerSync.schedule();
    return c.dshPhone.onStatus?.((st) => { if (st.state === 'ready') stickerSync.schedule(); }) ?? (() => {});
  }, 'dsh-dot/qq: stickers to the phone'));
  const computer = () => ctx.get('dshComputer');
  let WebSocketImpl = deps.WebSocket; // the `ws` package, loaded on first connect (tests inject a fake)

  const qq = { state: 'idle', error: undefined, connected: false, selfId: '', qq: cfg.qq, owner: cfg.owner, audit };
  const listeners = new Set();
  qq.onMessage = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
  // Her own messages as the backend reports them: what this plugin sent itself is known (by message id, or a send
  // to that conversation under way) and is not news; anything else went out some other way — the backend's own
  // tools, her phone — and is told to the listeners, so it is on record as said wherever it was said.
  const selfListeners = new Set();
  qq.onSelf = (fn) => { selfListeners.add(fn); return () => selfListeners.delete(fn); };
  const ownIds = new Set(), sendingTo = new Map(), selfSeen = new Set();
  const cap = (set, n) => { while (set.size > n) set.delete(set.values().next().value); };
  const own = (id) => { if (id !== undefined && id !== null) { ownIds.add(String(id)); cap(ownIds, 400); } return id; };
  let selfReported = false;
  const heardSelf = (m) => {
    // Once per run: this backend does report her own messages (what she sends from her phone will be seen).
    if (!selfReported) { selfReported = true; audit({ kind: 'self-reported' }); }
    if (!m.text) return;
    const id = m.messageId === undefined || m.messageId === null ? '' : String(m.messageId);
    if (id) { if (selfSeen.has(id)) return; selfSeen.add(id); cap(selfSeen, 400); }
    const busy = (sendingTo.get(m.to) ?? 0) > 0;
    // The report can come before the send call returns its id: look again shortly.
    const timer = setTimeout(() => {
      if ((id && ownIds.has(id)) || busy || (sendingTo.get(m.to) ?? 0) > 0) return;
      audit({ kind: 'self-message', to: m.to, chars: m.text.length });
      for (const fn of selfListeners) { try { fn({ to: m.to, text: m.text, at: new Date().toISOString(), messageId: m.messageId }); } catch (err) { logger.warn(`qq self listener: ${err.message}`); } }
    }, cfg.selfSettleMs);
    timer.unref?.();
  };
  // Every group message that gets past the ignore list and the loop breaker, woken for or not: { groupId, userId,
  // mentioned, at } — what memory counts on the group's card. No words: what is said there is not kept unless it wakes her.
  const seenListeners = new Set();
  qq.onGroupSeen = (fn) => { seenListeners.add(fn); return () => seenListeners.delete(fn); };
  // "He is typing" (NapCat input_status notices, his private chat only): { userId, fromOwner, typing }.
  const typingListeners = new Set();
  qq.onTyping = (fn) => { typingListeners.add(fn); return () => typingListeners.delete(fn); };
  // When he last said something: a send to him stops between bubbles once he has spoken since it began.
  let lastOwnerAt = 0;
  qq.ownerSaidSince = (ts) => lastOwnerAt > ts;
  /** Is this number his? In a group as in a private chat: the number is what is checked, never a name. */
  qq.isOwner = (userId) => Boolean(qq.owner) && String(userId ?? '') === String(qq.owner);
  qq.status = () => ({ state: qq.state, connected: qq.connected, qq: qq.qq, owner: qq.owner, selfId: qq.selfId, error: qq.error, wsPort: cfg.wsPort, backend: cfg.backend });
  const setState = (state, error) => { if (qq.state !== state || qq.error !== error) { qq.state = state; qq.error = error; audit({ kind: 'status', state, error }); } if (state === 'connected') void mountMcp(); };
  // ---- SnowLuma's MCP server (backend snowluma): her 219 OneBot actions as mcp__dot-qq__* ----
  let mcpFork = null;
  async function mountMcp() {
    if (mcpFork || !mcpWanted() || !ctx.plugin) return;
    const c = computer();
    const key = gatewayKey();
    if (!c?.port || !key) { logger.warn(`${QQ_TOOL_PREFIX}* not mounted: no gateway key`); return; }
    let mcpClient;
    try { mcpClient = deps.mcpClient ?? await import('@deepseek-ai/dsh-mcp-client'); } catch (err) { logger.error(`${QQ_TOOL_PREFIX}* unavailable: ${err.message}`); return; }
    if (mcpFork) return;
    mcpFork = ctx.plugin(mcpClient, {
      transport: 'stdio', serverName: QQ_SERVER, command: 'npx', args: ['-y', '@snowluma/mcp'],
      // The key is SnowLuma's HTTP token too (snowlumaConfig): one Bearer satisfies gateway and SnowLuma.
      env: { SNOWLUMA_MCP_ENDPOINT: `http://127.0.0.1:${c.port}${ONEBOT_ROUTE}`, SNOWLUMA_MCP_TOKEN: key, SNOWLUMA_MCP_MODE: 'write', SNOWLUMA_MCP_EVENTS_URL: '' },
      failOnStartupError: false, reconnect: { maxAttempts: 1000 },
    });
    audit({ kind: 'mcp-mounted' });
    logger.info(`${QQ_TOOL_PREFIX}* mounted (SnowLuma MCP via the gateway)`);
  }
  function unmountMcp() { const f = mcpFork; mcpFork = null; try { f?.dispose?.(); } catch {} }

  // ---- the VM side: install, configure, start, stop, QR ----
  const vmShell = async (script, timeoutMs = 120_000) => {
    const c = computer();
    if (!c?.backend?.rootShell) throw new Error('the computer is not available (dsh-dot/computer)');
    return deps.rootShell ? deps.rootShell(script, timeoutMs) : c.backend.rootShell(script);
  };
  const sl = () => cfg.backend === 'snowluma';
  /** Is the given backend (default: the configured one) installed in the computer? */
  qq.installed = async (which = cfg.backend) => {
    // SnowLuma needs both its own files and a Linux QQ to hook.
    const probe = which === 'snowluma' ? `${SL_QQ}; test -x "$QQ" && test -f ${SL_DIR}/index.mjs && test -x ${SL_NODE} && echo yes || echo no` : `test -x ${QQ_BIN} && echo yes || echo no`;
    try { return (await vmShell(probe)).trim() === 'yes'; } catch { return false; }
  };
  const INSTALL_LOG = `${VM_HOME}/napcat-install.log`;
  const INSTALL_DONE = `${VM_HOME}/napcat-install.done`;
  const SL_INSTALL_LOG = `${VM_HOME}/snowluma-install.log`;
  const SL_INSTALL_DONE = `${VM_HOME}/snowluma-install.done`;
  const MIRRORS = ['', 'https://ghfast.top/', 'https://gh-proxy.com/', 'https://mirror.ghproxy.com/'];
  let installing = null;
  /** Run `script` detached in the VM (nohup), then poll its done file (exit code) for up to 40 minutes. */
  async function runDetached(label, script, log, done) {
    await vmShell(`cat > ${VM_HOME}/${label}-install-run.sh <<'DOT_RUN_EOF'\n${script}\nDOT_RUN_EOF\nnohup bash ${VM_HOME}/${label}-install-run.sh > ${log} 2>&1 < /dev/null & disown; echo started`);
    const deadline = Date.now() + 40 * 60_000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, deps.pollMs ?? 10_000));
      const rc = (await vmShell(`cat ${done} 2>/dev/null || true`)).trim();
      if (rc === '') continue;
      if (rc !== '0') { const tail = await vmShell(`tail -n 25 ${log} 2>/dev/null || true`); throw new Error(`installer exited ${rc}:\n${tail.trim().slice(-1200)}`); }
      return;
    }
    throw new Error('installer still running after 40 minutes — /qq log');
  }
  /**
   * The NapCat installer script. The work runs detached inside the VM (a host-side `msb exec` is cut
   * off after a couple of minutes; apt + linuxqq take longer) and is polled to completion. GitHub is
   * tried direct first, then through public mirrors; QQ itself comes from Tencent.
   */
  function napcatInstallScript() {
    const prefixes = cfg.githubProxy ? [cfg.githubProxy] : MIRRORS;
    const attempts = prefixes.map((pre) => `(curl -fsSL --connect-timeout 15 --max-time 120 -o napcat-install.sh ${JSON.stringify(pre + cfg.installer)} && echo ${JSON.stringify(pre || 'direct')} > github.prefix)`).join(' || ');
    return [
      `cd ${VM_HOME}; export HOME=${VM_HOME}; rm -f ${INSTALL_DONE} github.prefix`,
      // A half-finished earlier attempt leaves the folder behind and the installer refuses to touch it.
      `test -x ${QQ_BIN} || rm -rf ${NAPCAT} ${VM_HOME}/NapCat`,
      `{ ${attempts}; } || { echo "cannot download the installer from GitHub (direct or mirrors)"; echo 2 > ${INSTALL_DONE}; exit 2; }`,
      'pre=$(cat github.prefix); [ "$pre" = direct ] && flag="--github-proxy 0" || flag="--github-proxy $pre"',
      'echo "installer fetched via $pre"; bash napcat-install.sh --docker n --cli n $flag --confirm y; rc=$?',
      `test -x ${QQ_BIN} && rc=0; echo $rc > ${INSTALL_DONE}`,
    ].join('\n');
  }
  /** Shell lines that leave a Node >= 24 at SL_NODE (the system one if new enough, else latest-v24.x, sha256-checked). Needs $arch (x64|arm64). */
  function snowlumaNodeScript(failure) {
    return [
      'nodeok() { [ -x "$1" ] && "$1" -e \'process.exit(+process.versions.node.split(".")[0] >= 24 ? 0 : 1)\' 2>/dev/null; }',
      `if ! nodeok ${SL_NODE}; then`,
      // The image's fnm may already hold a Node 24 (121 MB saved on a 4 GB disk); else the system node; else download.
      `  f24=$(ls -d /opt/fnm/node-versions/v24.*/installation/bin/node 2>/dev/null | sort -V | tail -1); if nodeok "$f24"; then mkdir -p ${SL_NODE_DIR}/bin && ln -sf "$f24" ${SL_NODE};`,
      `  elif nodeok "$(command -v node)"; then mkdir -p ${SL_NODE_DIR}/bin && ln -sf "$(command -v node)" ${SL_NODE};`,
      '  else ok=;',
      `    for base in ${SL_NODE_MIRRORS.join(' ')}; do`,
      '      line=$(curl -fsSL --connect-timeout 15 --max-time 60 "$base/latest-v24.x/SHASUMS256.txt" | grep -E " node-v24\\.[0-9.]+-linux-$arch\\.tar\\.xz$" | head -1); [ -n "$line" ] || continue',
      '      f=${line##* }; curl -fSL --connect-timeout 15 --max-time 900 -o "/tmp/$f" "$base/latest-v24.x/$f" || continue',
      '      ( cd /tmp && echo "$line" | sha256sum -c - >/dev/null ) || { rm -f "/tmp/$f"; continue; }',
      `      rm -rf ${SL_NODE_DIR} && mkdir -p ${SL_NODE_DIR} && tar -xJf "/tmp/$f" -C ${SL_NODE_DIR} --strip-components=1 && rm -f "/tmp/$f" && ok=1 && break`,
      '    done',
      `    [ -n "$ok" ] || ${failure}`,
      '  fi',
      'fi',
      `nodeok ${SL_NODE} || ${failure}; echo "SnowLuma node $(${SL_NODE} -v)"`,
    ];
  }
  /**
   * The SnowLuma installer script: the lite release for the VM's arch (run by its own Node ≥ 24, see snowlumaNodeScript),
   * unpacked so index.mjs sits in SL_DIR, our config written before its first start, and QQ's hot
   * update host blocked (an updated QQ may no longer match the hook). QQ is a clean, pinned system
   * linuxqq at /opt/QQ — separate from NapCat's patched copy. SnowLuma reads config/ from its working
   * directory (its host units set WorkingDirectory to the data dir), so config lives in SL_DIR/config.
   */
  function snowlumaInstallScript() {
    const prefixes = cfg.githubProxy ? [cfg.githubProxy] : MIRRORS;
    const fail = (rc, msg) => `{ echo ${JSON.stringify(msg)}; echo ${rc} > ${SL_INSTALL_DONE}; exit ${rc}; }`;
    const fetch = prefixes.map((pre) => `curl -fSL --connect-timeout 15 --max-time 600 -o snowluma.tgz "${pre}$asset"`).join(' || ');
    return [
      `cd ${VM_HOME}; export HOME=${VM_HOME}; rm -f ${SL_INSTALL_DONE} snowluma.tgz; rm -rf ${SL_DIR}.tmp`,
      `case "$(uname -m)" in aarch64|arm64) arch=arm64; qarch=arm64; qsum=${SL_QQ_PIN.sha256.arm64};; x86_64|amd64) arch=x64; qarch=amd64; qsum=${SL_QQ_PIN.sha256.amd64};; *) ${fail(4, 'unsupported CPU for SnowLuma')};; esac`,
      ...snowlumaNodeScript(fail(4, 'cannot install Node 24 for SnowLuma (npmmirror and nodejs.org both failed)')),
      // A clean system linuxqq (the pinned build, checksum-verified) plus what QQ and the QR screenshot need.
      `export DEBIAN_FRONTEND=noninteractive; apt-get update -qq || true; apt-get install -y -qq libgbm1 libnss3 libgtk-3-0 libxshmfence1 libxdamage1 libdrm2 libxkbcommon0 fontconfig fonts-noto-cjk dbus-x11 imagemagick xz-utils zbar-tools qrencode >/dev/null || apt-get install -y -qq libasound2t64 || apt-get install -y -qq libasound2 || true`,
      `if [ ! -x /opt/QQ/qq ]; then q="QQ_${SL_QQ_PIN.version}_\${qarch}_01.deb"; { curl -fSL --connect-timeout 15 --max-time 900 -o "/tmp/$q" "${SL_QQ_PIN.base}/$q" || curl -fSL --connect-timeout 15 --max-time 900 -o "/tmp/$q" "${(cfg.githubProxy || '')}${SL_QQ_PIN.mirror}/$q"; } || ${fail(3, 'cannot download Linux QQ')}; echo "$qsum  /tmp/$q" | sha256sum -c - >/dev/null || ${fail(3, 'Linux QQ package checksum mismatch — not installing it')}; apt-get install -y -qq "/tmp/$q" >/dev/null || apt-get -f install -y -qq >/dev/null; rm -f "/tmp/$q"; fi`,
      `[ -x /opt/QQ/qq ] || ${fail(3, 'Linux QQ did not install to /opt/QQ/qq')}`,
      `tag=${JSON.stringify(cfg.snowlumaVersion)}`,
      // The latest tag: the release page's redirect first (not rate-limited like the API, which
      // answers 403 to busy shared IPs), then the API directly and through the mirrors.
      '[ -n "$tag" ] || tag=$(curl -fsSIL -o /dev/null -w \'%{url_effective}\' --connect-timeout 15 --max-time 30 https://github.com/SnowLuma/SnowLuma/releases/latest | sed -n \'s#.*/releases/tag/##p\')',
      `for pre in ${prefixes.map((p) => JSON.stringify(p)).join(' ')}; do [ -n "$tag" ] && break; tag=$(curl -fsSL --connect-timeout 15 --max-time 30 "\${pre}https://api.github.com/repos/SnowLuma/SnowLuma/releases/latest" | sed -n 's/.*"tag_name": *"\\([^"]*\\)".*/\\1/p' | head -1); done`,
      `case "$tag" in ''|*[!A-Za-z0-9._-]*) ${fail(2, 'cannot resolve the latest SnowLuma release (set snowlumaVersion to pin one)')};; esac`,
      'asset="https://github.com/SnowLuma/SnowLuma/releases/download/$tag/SnowLuma-$tag-linux-$arch-lite.tar.gz"; echo "SnowLuma $tag ($arch)"',
      `{ ${fetch}; } || ${fail(2, 'cannot download SnowLuma from GitHub (direct or mirrors)')}`,
      // Whatever the tarball's top level is, take the folder that holds index.mjs; config/ survives an update.
      `mkdir -p ${SL_DIR}.tmp && tar -xzf snowluma.tgz -C ${SL_DIR}.tmp || ${fail(5, 'bad SnowLuma tarball')}`,
      `src=$(dirname "$(find ${SL_DIR}.tmp -maxdepth 3 -name index.mjs | head -1)"); [ -f "$src/index.mjs" ] || ${fail(5, 'no index.mjs in the SnowLuma tarball')}`,
      `mkdir -p ${SL_DIR} && cp -a "$src"/. ${SL_DIR}/ && rm -rf ${SL_DIR}.tmp snowluma.tgz`,
      snowlumaConfigScript(),
      "grep -q 'qqpatch.gtimg.cn' /etc/hosts || echo '0.0.0.0 qqpatch.gtimg.cn' >> /etc/hosts",
      `echo "$tag" > ${SL_DIR}/.dot-version; echo 0 > ${SL_INSTALL_DONE}`,
    ].join('\n');
  }
  /** Install a backend: 'napcat' (NapCat + its patched linuxqq) or 'snowluma' (its own pinned linuxqq, Node 24, SnowLuma). */
  qq.install = (which = 'napcat') => (installing ??= (async () => {
    const snow = which === 'snowluma';
    const free = Number((await vmShell("df -Pm / | awk 'NR==2 { print $4 }'").catch(() => '0')).trim());
    if (free && free < MIN_INSTALL_FREE_MB) { setState('error', `only ${free} MB free on the computer's disk; an install needs ~${MIN_INSTALL_FREE_MB} MB — /qq clean, or /qq clean napcat (removes NapCat), or a new computer with a bigger rootDisk`); logger.warn(qq.error); installing = null; return false; }
    setState('installing');
    logger.info(snow ? 'installing SnowLuma in the computer (lite release); /qq log follows it' : 'installing NapCat in the computer (apt deps, linuxqq, NapCat.Shell) — several minutes; /qq log follows it');
    try {
      if (snow) await runDetached('snowluma', snowlumaInstallScript(), SL_INSTALL_LOG, SL_INSTALL_DONE);
      else await runDetached('napcat', napcatInstallScript(), INSTALL_LOG, INSTALL_DONE);
      audit({ kind: 'installed', backend: which });
      logger.info(`${snow ? 'SnowLuma' : 'NapCat'} installed`);
      setState('installed');
      return true;
    } catch (err) { setState('error', `install failed: ${String(err.message).slice(0, 1500)}`); logger.error(`install failed: ${err.message}`); return false; }
    finally { installing = null; }
  })());
  /** The gateway key, which the SnowLuma MCP presents as its Bearer token (see snowlumaConfig). */
  const gatewayKey = () => { const c = computer(); const k = String(c?.authHeaders?.()?.[c?.keyHeader ?? 'X-AIO-API-Key'] ?? ''); return /^[\x21-\x7e]{1,256}$/.test(k) ? k : ''; };
  const mcpWanted = () => sl() && cfg.snowlumaMcp !== false && cfg.snowlumaMcp !== 'false';
  /** Shell lines writing SnowLuma's config. Written into both config/ and data/config/: which one a release reads is not pinned down in its docs. */
  function snowlumaConfigScript() {
    const { runtime, onebot } = snowlumaConfig({ port: cfg.wsPort, token: cfg.token, httpToken: (mcpWanted() && gatewayKey()) || cfg.token });
    return [`${SL_DIR}/config`, `${SL_DIR}/data/config`].map((d) => `mkdir -p ${d}; cat > ${d}/runtime.json <<'EOF'\n${JSON.stringify(runtime, null, 2)}\nEOF\ncat > ${d}/onebot.json <<'EOF'\n${JSON.stringify(onebot, null, 2)}\nEOF`).join('\n');
  }
  qq.configure = async () => {
    if (sl()) { await vmShell(snowlumaConfigScript()); return; }
    if (!cfg.qq) throw new Error('set the QQ number first: /qq account <number>');
    const ob = JSON.stringify(onebotConfig({ port: cfg.wsPort, token: cfg.token }));
    await vmShell(`mkdir -p ${CONFIG_DIR}; cat > ${CONFIG_DIR}/onebot11_${cfg.qq}.json <<'EOF'\n${ob}\nEOF\n` +
      // WebUI stays on loopback inside the VM with its own token; not reachable from outside anyway.
      `test -f ${CONFIG_DIR}/webui.json || cat > ${CONFIG_DIR}/webui.json <<'EOF'\n${JSON.stringify({ host: '127.0.0.1', port: 6099, token: cfg.token.slice(0, 16), loginRate: 10 })}\nEOF\n`);
  };
  // "[o]pt" keeps pgrep/pkill from matching the shell that runs them (which would say "running" forever, or kill itself).
  // NapCat: a QQ without SnowLuma; SnowLuma: the GUI QQ and SnowLuma both.
  qq.running = async () => {
    const probe = sl() ? `pgrep -f "[o]pt/QQ/qq" >/dev/null && pgrep -f "${SL_PGREP}" >/dev/null && echo yes || echo no` : `pgrep -f "[o]pt/QQ/qq" >/dev/null && ! pgrep -f "${SL_PGREP}" >/dev/null && echo yes || echo no`;
    try { return (await vmShell(probe)).trim() === 'yes'; } catch { return false; }
  };
  // One account, one desktop client: NapCat and SnowLuma's QQ are both "the computer"; never both.
  // Always its own shell call: pkill -f matches whole command lines, and a start script names the QQ
  // path it launches, so a script that kills and then starts would kill itself first.
  const KILL_ALL = `pkill -f "${SL_PGREP}" || true; pkill -f "[o]pt/QQ/qq" || true; pkill -f "^Xvfb .*xvfb-run" || true; sleep 1`;
  /** The GUI QQ on the VM desktop, then SnowLuma hooking it (as root: no setcap needed for ptrace). */
  const snowlumaStartScript = () => [
    `cd ${VM_HOME}; export HOME=${VM_HOME}`,
    'ps=$(cat /proc/sys/kernel/yama/ptrace_scope 2>/dev/null || echo 0); [ "$ps" = 3 ] && { echo ptrace-blocked; exit 0; }',
    "grep -q 'qqpatch.gtimg.cn' /etc/hosts || echo '0.0.0.0 qqpatch.gtimg.cn' >> /etc/hosts",
    `${SL_QQ}; ${SL_DISPLAY}; export DISPLAY=$D`,
    `setsid nohup "$QQ" --no-sandbox --disable-gpu --disable-software-rasterizer --disable-gpu-compositing > ${SL_QQ_LOG} 2>&1 < /dev/null & disown`,
    'sleep 5',
    // By absolute path, so pgrep -f sees "snowluma/index.mjs"; spelled through $SL so this shell's own
    // command line does not match it (a later KILL_ALL or running() probe sees only the real process).
    `SL=${SL_DIR}; cd "$SL" && setsid nohup ${SL_NODE} "$SL"/index.mjs >> ${SL_LOG} 2>&1 < /dev/null & disown`,
    'sleep 1; echo "started on $D"',
  ].join('\n');
  qq.start = async () => {
    if (!(await qq.installed())) { setState('not-installed', sl() ? 'SnowLuma is not installed in the computer (it needs /opt/QQ, /root/snowluma and its Node 24) — /qq install snowluma' : 'NapCat is not installed in the computer — /qq install'); return false; }
    if (!sl() && !cfg.qq) { setState('needs-account', 'set the QQ number: /qq account <number>'); return false; }
    await qq.configure();
    await qq.ensureRoute().catch((err) => logger.warn(`OneBot route: ${err.message}`));
    if (!(await qq.running())) {
      if (sl()) {
        await vmShell(KILL_ALL);
        let out = '';
        try { out = String(await vmShell(snowlumaStartScript())); } catch (err) {
          // msb exec sometimes reports failure after both launches went off; trust the processes, not the exit.
          if (!(await qq.running())) throw err;
          logger.warn(`SnowLuma start shell: ${err.message.split('\n')[0]} (QQ and SnowLuma are running)`);
        }
        if (out.includes('ptrace-blocked')) { setState('error', 'the computer forbids ptrace (kernel.yama.ptrace_scope = 3); SnowLuma cannot hook QQ — use the napcat backend'); return false; }
        audit({ kind: 'snowluma-started' });
        logger.info('SnowLuma started (QQ on the computer desktop; log in by QR there)');
      } else {
        await vmShell(KILL_ALL);
        await vmShell(`cd ${VM_HOME}; export HOME=${VM_HOME}; rm -f ${QR_FILE}; setsid nohup xvfb-run -a ${QQ_BIN} --no-sandbox -q ${cfg.qq} > ${LOG_FILE} 2>&1 < /dev/null & disown; sleep 1; echo started`);
        audit({ kind: 'napcat-started', qq: cfg.qq });
        logger.info(`NapCat started for ${cfg.qq}`);
      }
    }
    setState('starting');
    connect();
    return true;
  };
  qq.stop = async () => { if (qrFreshTimer) { clearInterval(qrFreshTimer); qrFreshTimer = null; } closeWs(); unmountMcp(); try { await vmShell(KILL_ALL); } catch {} setState('stopped'); audit({ kind: `${cfg.backend}-stopped` }); };
  /** SnowLuma: keep a live code in front of her camera while she scans (QQ's codes last about a minute). */
  let qrFreshTimer = null;
  function keepCameraFresh(phone, firstCode) {
    if (qrFreshTimer) clearInterval(qrFreshTimer);
    let lastCode = firstCode;
    const until = Date.now() + QR_REFRESH_FOR_MS;
    qrFreshTimer = setInterval(async () => {
      if (qq.connected || Date.now() > until || !phone?.isReady) { clearInterval(qrFreshTimer); qrFreshTimer = null; return; }
      const got = await screenQr();
      if (got?.redrawn && got.code !== lastCode) {
        lastCode = got.code;
        try { await phone.showToCamera(got.png); logger.info('qr: a new login code is in front of her camera (close and reopen 扫一扫 to see it)'); } catch (err) { logger.debug(`qr refresh: ${err.message}`); }
      }
    }, QR_REFRESH_MS);
    qrFreshTimer.unref?.();
  }
  async function screenQr() {
    try {
      const out = String(await vmShell([
        `${SL_DISPLAY}`,
        // Just the QQ window when it can be found, else the whole screen.
        `W=$(xwininfo -display $D -root -tree 2>/dev/null | awk '/ "QQ": / { print $1; exit }'); W=\${W:-root}`,
        'f=/tmp/dot-screen.png; q=/tmp/dot-qr.png; rm -f $f $q',
        'shot() { if command -v import >/dev/null; then DISPLAY=$D import -window "$W" $f; elif command -v xwd >/dev/null && command -v convert >/dev/null; then xwd -root -display $D | convert xwd:- $f; elif command -v scrot >/dev/null; then DISPLAY=$D scrot -o $f; fi; }',
        'shot',
        '[ -s $f ] || { echo no-screenshot-tool; exit 0; }',
        // The code itself, redrawn large and sharp: a small code inside a window, rendered through the
        // phone camera's virtual room, is too soft for QQ's scanner. Decoded from the screen, re-encoded.
        // QQ draws its code with round dots and round finders: zbar and OpenCV miss it, zxing-cpp reads it.
        `dec() { python3 -I -c ${JSON.stringify(ZXING_PY)} "$1" 2>/dev/null; }`,
        // Older pip (Ubuntu 22.04's) has no --break-system-packages and refuses the whole command with it.
        'if ! dec $f >/dev/null; then bsp=; python3 -m pip install --help 2>/dev/null | grep -q break-system-packages && bsp=--break-system-packages; for idx in https://pypi.tuna.tsinghua.edu.cn/simple https://pypi.org/simple; do timeout 180 python3 -m pip install -q $bsp -i $idx zxing-cpp pillow >/tmp/dot-pip.log 2>&1 && break; done; dec $f >/dev/null || echo "note: zxing-cpp unavailable: $(tail -1 /tmp/dot-pip.log 2>/dev/null)"; fi',
        'command -v qrencode >/dev/null || DEBIAN_FRONTEND=noninteractive timeout 120 apt-get install -y -qq qrencode zbar-tools >/dev/null 2>&1',
        'read_code() { t=$(dec $f | head -1); [ -n "$t" ] || t=$(zbarimg -q --raw $f 2>/dev/null | head -1); }',
        'read_code',
        // No code readable: it has expired (QQ greys it out under 刷新). Click 刷新 then — and only then:
        // clicking a live code replaces it, which voids the one already in front of her camera.
        // The login window is 680×440 with the code centred at (540, 182).
        'if [ -z "$t" ] && [ "$W" != root ]; then command -v xdotool >/dev/null || DEBIAN_FRONTEND=noninteractive timeout 120 apt-get install -y -qq xdotool >/dev/null 2>&1; g=$(xwininfo -display $D -id $W | awk \'/Width:/ { w = $2 } /Height:/ { h = $2 } END { print w "x" h }\'); if [ "$g" = 680x440 ] && command -v xdotool >/dev/null; then DISPLAY=$D xdotool mousemove --window $W 540 182 click 1 2>/dev/null; sleep 3; shot; read_code; echo "note: the code had expired; clicked 刷新"; fi; fi',
        '[ -n "$t" ] && echo "code: $(printf %s "$t" | sha1sum | cut -c1-12)"',
        '[ -n "$t" ] || echo "note: no code read off the screen"',
        // Redrawn on a square twice its size, a quarter of its width right of centre: QQ's scanner shows
        // the poster cropped tighter than the camera app and shifted, and cut off the left finder pattern.
        'if [ -n "$t" ] && qrencode -s 16 -m 4 -o $q "$t" 2>/dev/null; then w=$(identify -format %w $q 2>/dev/null); [ -n "$w" ] && convert -size $((w*2))x$((w*2)) xc:white $q -gravity center -geometry +$((w/4))+0 -composite $q 2>/dev/null; echo redrawn; base64 -w0 $q; else base64 -w0 $f; fi',
        'rm -f $f $q',
      ].join('\n'))).trim();
      if (!out || out.includes('no-screenshot-tool')) { logger.warn('qr: no screenshot tool in the computer (ImageMagick import, xwd+convert or scrot); open the 虚拟机 tab instead'); return null; }
      const png = Buffer.from(out.split('\n').pop(), 'base64');
      const notes = out.split('\n').filter((l) => l.startsWith('note: ')).map((l) => l.slice(6));
      if (!out.includes('redrawn')) logger.info(`qr: showing the window as it is (${notes.join('; ') || 'code not read'})`);
      const code = /^code: (\w+)$/m.exec(out)?.[1] ?? '';
      return png.length ? { png, ageS: 0, redrawn: out.includes('redrawn'), notes, code } : null;
    } catch (err) { logger.warn(`qr: ${err.message}`); return null; }
  }
  /**
   * A fresh login QR. QQ's codes live about a minute, and after a failed or expired attempt NapCat
   * does not always draw another, so: if the file is older than `maxAgeS` or the log shows a login
   * error after it was written, restart NapCat and wait for the new code. Returns { png, ageS } or null.
   * SnowLuma: the VM screen (the QQ window draws the code itself).
   */
  qq.qr = async ({ maxAgeS = 45 } = {}) => {
    if (sl()) return screenQr();
    const probe = async () => {
      const out = await vmShell(`if [ -f ${QR_FILE} ]; then age=$(( $(date +%s) - $(stat -c %Y ${QR_FILE}) )); err=$(awk -v t="$(date -r ${QR_FILE} '+%H:%M:%S')" '/Login Error|登录失败|二维码已过期/ && $2 > t' ${LOG_FILE} 2>/dev/null | tail -1); echo "age=$age"; echo "err=$err"; base64 -w0 ${QR_FILE}; else echo "age=-1"; fi`);
      const age = Number(/age=(-?\d+)/.exec(out)?.[1] ?? -1);
      const err = /err=(.*)/.exec(out)?.[1]?.trim() ?? '';
      const b64 = out.trim().split('\n').pop().trim();
      return { age, err, png: age >= 0 && b64 && !b64.startsWith('age=') && !b64.startsWith('err=') ? Buffer.from(b64, 'base64') : null };
    };
    try {
      let r = await probe();
      if (r.png && r.age <= maxAgeS && !r.err) return { png: r.png, ageS: r.age };
      // Stale, failed, or absent: start over so the code she scans is one QQ still accepts.
      audit({ kind: 'qr-refresh', age: r.age, err: r.err.slice(0, 120) });
      await vmShell(`pkill -f "[o]pt/QQ/qq" || true; sleep 1; rm -f ${QR_FILE}`);
      await vmShell(`cd ${VM_HOME}; export HOME=${VM_HOME}; setsid nohup xvfb-run -a ${QQ_BIN} --no-sandbox -q ${cfg.qq} > ${LOG_FILE} 2>&1 < /dev/null & disown; echo restarted`);
      for (let i = 0; i < 20; i++) { await new Promise((t) => setTimeout(t, 2000)); r = await probe(); if (r.png && r.age <= maxAgeS) return { png: r.png, ageS: r.age }; }
      return null;
    } catch (err) { logger.warn(`qr: ${err.message}`); return null; }
  };
  qq.log = async (lines = 40) => {
    try {
      if (sl()) return await vmShell([
        `if [ -f ${SL_INSTALL_LOG} ] && [ ! -f ${SL_INSTALL_DONE} ]; then echo "== installing SnowLuma =="; tail -n ${lines} ${SL_INSTALL_LOG}; exit 0; fi`,
        `echo "== snowluma.log (${SL_LOG}) =="; tail -n ${lines} ${SL_LOG} 2>/dev/null || echo "(no log file)"`,
        // SnowLuma prints a one-time WebUI admin password on first start.
        `echo "== WebUI password =="; grep -E "临时密码|initial credentials" ${SL_LOG} 2>/dev/null | tail -2 || echo "(none in the log)"`,
        `echo "== processes =="; pgrep -af "[o]pt/QQ/qq|${SL_PGREP}" || echo "(none)"`,
        `echo "== listening =="; (ss -ltnp 2>/dev/null || netstat -ltnp 2>/dev/null) | grep -E ":${cfg.wsPort}|:${SL_HTTP_PORT}|:5099" || echo "(nothing on ${cfg.wsPort}/${SL_HTTP_PORT}/5099)"`,
        `echo "== ptrace_scope: $(cat /proc/sys/kernel/yama/ptrace_scope 2>/dev/null || echo n/a) · version: $(cat ${SL_DIR}/.dot-version 2>/dev/null || echo ?)"`,
        DISK_LINE,
      ].join('\n'));
      return await vmShell([
        `if [ -f ${INSTALL_LOG} ] && [ ! -f ${INSTALL_DONE} ]; then echo "== installing =="; tail -n ${lines} ${INSTALL_LOG}; exit 0; fi`,
        `echo "== napcat.log (${LOG_FILE}) =="; tail -n ${lines} ${LOG_FILE} 2>/dev/null || echo "(no log file)"`,
        'echo "== processes =="; pgrep -af "[o]pt/QQ/qq|[X]vfb" || echo "(none)"',
        'echo "== listening =="; (ss -ltnp 2>/dev/null || netstat -ltnp 2>/dev/null) | grep -E ":3001|:6099" || echo "(nothing on 3001/6099)"',
        `echo "== files =="; ls -la ${QQ_BIN} ${CONFIG_DIR} 2>&1 | head -12; which xvfb-run Xvfb || echo "(no xvfb-run)"`,
        DISK_LINE,
      ].join('\n'));
    } catch (err) { return `log unavailable: ${err.message}`; }
  };

  // ---- the OneBot side: one WebSocket through the computer's keyed gateway ----
  /** The gateway path that reaches NapCat (served by the location below, behind the gateway's key check). */
  const ROUTE = '/dsh-dot/napcat/';
  const ROUTE_FILE = '/opt/gem/nginx/dsh-dot-napcat.conf';
  const ONEBOT_ROUTE = '/dsh-dot/onebot/';
  const routeConf = () => [
    '# dsh-dot: her QQ (NapCat, OneBot 11 WebSocket on the VM loopback) behind the gateway key.',
    `location ${ROUTE} {`,
    `    proxy_pass http://127.0.0.1:${cfg.wsPort}/;`,
    '    proxy_http_version 1.1;',
    '    proxy_set_header Upgrade $http_upgrade;',
    '    proxy_set_header Connection "upgrade";',
    `    proxy_set_header Host 127.0.0.1:${cfg.wsPort};`,
    '    proxy_read_timeout 3600s;',
    '    proxy_send_timeout 3600s;',
    '}',
    // SnowLuma's OneBot HTTP API, for its MCP server (same key check; Authorization passes through).
    `location ${ONEBOT_ROUTE} {`,
    `    proxy_pass http://127.0.0.1:${SL_HTTP_PORT}/;`,
    '    proxy_http_version 1.1;',
    `    proxy_set_header Host 127.0.0.1:${SL_HTTP_PORT};`,
    '    proxy_read_timeout 300s;',
    '}',
  ].join('\n');
  /** Put the route in the VM's nginx (idempotent; reloads only when the file changed). */
  qq.ensureRoute = async () => {
    const conf = routeConf();
    await vmShell(`mkdir -p /opt/gem/nginx; want=$(cat <<'EOF'\n${conf}\nEOF\n); if [ "$(cat ${ROUTE_FILE} 2>/dev/null)" != "$want" ]; then printf '%s\n' "$want" > ${ROUTE_FILE}; nginx -t -c /opt/gem/nginx.conf >/dev/null 2>&1 && (nginx -s reload || supervisorctl -c /opt/gem/supervisord.conf restart nginx) || echo route-failed; fi`).then((out) => { if (String(out).includes('route-failed')) logger.warn('nginx rejected the NapCat route; /qq log'); });
  };
  let ws = null, closed = false, reconnectTimer = null, echo = 0, failedConnects = 0, authMode = 'header';
  const pending = new Map(); // echo → { resolve, reject, timer }
  function closeWs() { closed = true; if (reconnectTimer) clearTimeout(reconnectTimer); reconnectTimer = null; const s = ws; ws = null; qq.connected = false; try { s?.close(); } catch {} }
  function connect() { void connectAsync(); }
  async function connectAsync() {
    const c = computer();
    if (!c?.port) return;
    if (!WebSocketImpl) { try { WebSocketImpl = (await import('ws')).default; } catch (err) { setState('error', `the ws package is missing: ${err.message}`); return; } }
    closed = false;
    if (ws) return;
    // NapCat never came up, or went down with the VM's services: every few failed attempts, look and restart it.
    if (failedConnects && failedConnects % 6 === 0 && (sl() || cfg.qq) && !(await qq.running().catch(() => true))) {
      logger.warn(`${cfg.backend} is not running in the computer; starting it again`);
      audit({ kind: `${cfg.backend}-restart`, after: failedConnects });
      try { await qq.start(); return; } catch (err) { logger.warn(`restart failed: ${err.message}`); }
    }
    let opened = false;
    // The gateway key in its own header; `Authorization` carries the OneBot token for NapCat. Should
    // the gateway insist on the key in Authorization (401 from nginx, not from NapCat), the OneBot
    // token moves to the query string NapCat also accepts, and the key takes Authorization.
    const key = c.authHeaders?.()?.[c.keyHeader ?? 'X-AIO-API-Key'] ?? '';
    const url = `ws://127.0.0.1:${c.port}${ROUTE}${authMode !== 'header' ? `?access_token=${encodeURIComponent(cfg.token)}` : ''}`;
    const headers = { ...(c.authHeaders?.() ?? {}), ...(authMode === 'header' ? { Authorization: `Bearer ${cfg.token}` } : authMode === 'query' ? { Authorization: `Bearer ${key}` } : {}) };
    const socket = new WebSocketImpl(url, { headers });
    ws = socket;
    socket.on('open', () => { opened = true; failedConnects = 0; logger.info(`OneBot connected (${cfg.backend} in the computer, via the gateway${authMode === 'query' ? ', token in query' : ''})`); });
    socket.on('unexpected-response', (_req, res) => {
      // nginx's 401 page (not NapCat's JSON 1403 over an open socket): the gateway wants the key in Authorization.
      if (res?.statusCode === 401 && authMode === 'header') { authMode = 'query'; logger.info('gateway rejected the header combination; switching the OneBot token to the query string'); }
      else if (res?.statusCode === 404) { logger.warn('the NapCat route is missing in the VM nginx; adding it'); void qq.ensureRoute().catch(() => {}); }
      try { socket.terminate?.(); } catch {}
    });
    socket.on('message', (data) => { try { onEvent(JSON.parse(String(data))); } catch (err) { logger.debug(`bad event: ${err.message}`); } });
    socket.on('close', () => { if (ws !== socket) return; ws = null; qq.connected = false; if (!opened) failedConnects++; if (qq.state === 'connected') setState('reconnecting'); if (!closed) reconnectTimer = setTimeout(connect, cfg.reconnectMs); });
    socket.on('error', (err) => { logger.debug(`OneBot socket: ${err.message}`); });
  }
  /** Conversations that wrote to her lately: "user:<n>" / "group:<n>" → last message time (sendGate). */
  const recent = new Map();
  // Per private chat: what they last said (an echo is measured against it) and whether her last reply closed on a question.
  function onEvent(ev) {
    // NapCat refusing the token while the key sits in Authorization: send the key in its own header only.
    if (ev.retcode === 1403 && authMode === 'query') { authMode = 'query-only'; logger.info('NapCat rejected the Authorization header; keeping the token in the query string only'); }
    if (ev.echo !== undefined && pending.has(ev.echo)) {
      const p = pending.get(ev.echo); pending.delete(ev.echo); clearTimeout(p.timer);
      if (ev.status === 'ok' || ev.retcode === 0) p.resolve(ev.data); else p.reject(new Error(ev.message || ev.wording || `retcode ${ev.retcode}`));
      return;
    }
    // Logged into some other account (a cached quick login can pick yours): she must never speak as
    // it. Drop the socket, unmount her QQ tools, and say so; /qq start after logging in the right one.
    if (ev.self_id !== undefined && ev.self_id !== null) {
      const why = wrongAccount(String(ev.self_id), { qq: qq.qq, owner: qq.owner });
      if (why) {
        if (qq.state !== 'wrong-account') { closeWs(); unmountMcp(); setState('wrong-account', why); audit({ kind: 'wrong-account', selfId: String(ev.self_id) }); logger.warn(`qq: ${why}`); }
        return;
      }
    }
    if (ev.post_type === 'meta_event') {
      if (ev.meta_event_type === 'lifecycle' && ev.sub_type === 'connect') { qq.connected = true; qq.selfId = String(ev.self_id ?? ''); setState('connected'); audit({ kind: 'connected', selfId: qq.selfId }); }
      if (ev.meta_event_type === 'heartbeat') { qq.connected = true; qq.selfId ||= String(ev.self_id ?? ''); if (qq.state !== 'connected') setState('connected'); }
      return;
    }
    if (ev.post_type === 'notice') {
      const st = inputStatus(ev, qq.owner);
      if (st) for (const fn of typingListeners) { try { fn({ userId: String(ev.user_id), fromOwner: true, ...st }); } catch (err) { logger.warn(`qq typing listener: ${err.message}`); } }
      return;
    }
    const selfId = String(ev.self_id ?? qq.selfId);
    const mine = selfMessage(ev, selfId);
    if (mine) { heardSelf(mine); return; }
    if (ev.post_type !== 'message') return;
    const isGroup = ev.message_type === 'group';
    const chat = isGroup ? `group:${ev.group_id}` : `user:${ev.user_id}`;
    // Another bot's words: not hers to answer (an owner message is never ignored).
    if (!qq.isOwner(ev.user_id)) {
      const why = ignored(ev.user_id);
      if (why) { audit({ kind: 'ignored', why, from: String(ev.user_id), chat }); return; }
      const cooling = loop.heard(chat, String(ev.user_id));
      if (cooling === 'tripped') { audit({ kind: 'loop-break', chat, with: String(ev.user_id), max: cfg.loopMax, cooldownMinutes: cfg.loopCooldownMinutes }); logger.warn(`qq: ${chat} — ${cfg.loopMax} rounds back and forth with ${ev.user_id} and nobody else: not answering them there for ${cfg.loopCooldownMinutes} min`); }
      if (cooling) return;
    } else loop.heard(chat, String(ev.user_id), { human: true });
    const who = ev.sender?.card || ev.sender?.nickname || String(ev.user_id);
    // Every picture in it, in order, with the words that stand for it in `text` — what she may get to see (seeImages).
    const seen = [];
    const segs = Array.isArray(ev.message) ? ev.message.map((s) => {
      if (s?.type !== 'image') return s;
      if (!isSticker(s.data)) { if (s.data?.url) seen.push({ url: s.data.url, text: segmentsToText([s]) }); return s; }
      const k = keepSticker(s.data, who);
      if (k.id) seen.push({ sticker: k.id, text: k.seg.data.text, fetching: k.fetching });
      return k.seg;
    }) : ev.message;
    const text = segmentsToText(segs, selfId);
    if (!text) return;
    const wanted = isGroup ? groupWanted(ev, cfg.groupPolicy, selfId) : true;
    if (isGroup) {
      // The last lines of each group, for the scorer's context (kept whether or not she is woken).
      const g = groupLines.get(String(ev.group_id)) ?? [];
      g.push(`${who}：${text.slice(0, 120)}`); while (g.length > 8) g.shift(); groupLines.set(String(ev.group_id), g);
    }
    if (isGroup) for (const fn of seenListeners) { try { fn({ groupId: String(ev.group_id), userId: String(ev.user_id), mentioned: mentionedSelf(ev, selfId), at: Date.now() }); } catch (err) { logger.warn(`qq group-seen listener: ${err.message}`); } }
    if (!wanted) return;
    // `fromOwner`: his words in her main line (private only). `owner`: the number is his, wherever it was said — in a
    // group it stays a group message, marked as his.
    const owner = qq.isOwner(ev.user_id), fromOwner = !isGroup && owner;
    // The message it quotes, when it quotes one (a reply segment): its id, for whoever wants the quoted words (get_msg).
    const replyTo = Array.isArray(ev.message) ? ev.message.find((s) => s?.type === 'reply')?.data?.id : undefined;
    const msg = { kind: isGroup ? 'group' : 'private', userId: String(ev.user_id), groupId: isGroup ? String(ev.group_id) : '', who, text, fromOwner, owner, at: new Date().toISOString(), messageId: ev.message_id,
      ...(replyTo !== undefined && replyTo !== null && replyTo !== '' ? { replyTo: String(replyTo) } : {}),
      ...(isGroup ? { mentioned: mentionedSelf(ev, selfId), ...(ev.group_name ? { groupName: String(ev.group_name) } : {}) } : {}) };
    if (fromOwner) lastOwnerAt = Date.now();
    recent.set(isGroup ? `group:${msg.groupId}` : `user:${msg.userId}`, Date.now());
    if (recent.size > 500) recent.delete(recent.keys().next().value);
    if (wanted === 'score') { void scoreAndDeliver(msg, seen); return; }
    deliver(msg, seen);
  }
  /** A sticker someone sent: into her collection (downloaded once, in the background) and named in the text she reads. */
  function keepSticker(d, who) {
    const got = urlRefusal(d.url) ? null : stickers.note({ file: d.file, url: d.url, from: who });
    if (!got) return { seg: { type: 'text', data: { text: '[表情包]' } } };
    // `fetching`: the one download, which seeing it (seeImages) waits for instead of fetching again.
    const fetching = got.isNew ? stickers.fetch(got.id).then((ok) => { if (ok) audit({ kind: 'sticker-kept', id: got.id, from: who }); return ok; }, (err) => { logger.debug(`sticker ${got.id}: ${err.message}`); return false; }) : undefined;
    return { seg: { type: 'text', data: { text: `[表情包 sticker:${got.id}]` } }, id: got.id, fetching };
  }
  // ---- what she sees: pictures and stickers in a message that wakes her, as images in that message ----
  const warned = new Set();
  const warnOnce = (key, m) => { if (warned.has(key)) return; warned.add(key); logger.warn(m); };
  const SEE_MAX_BYTES = 4 * 1024 * 1024;
  const SEE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
  /** The bytes of one picture in a message: a sticker from her collection (downloaded once), else its QQ URL. */
  async function seenBytes(item, cap) {
    let buf;
    if (item.sticker) {
      if (!(await (item.fetching ?? stickers.fetch(item.sticker).catch(() => false)))) throw new Error(`sticker ${item.sticker} not downloaded`);
      buf = stickers.read(item.sticker);
      if (!buf) throw new Error(`sticker ${item.sticker} not in her collection`);
    } else {
      const why = urlRefusal(item.url);
      if (why) throw new Error(`image URL refused: ${why}`);
      const res = await (deps.fetch ?? globalThis.fetch)(publicHttpUrl(item.url), { signal: AbortSignal.timeout(15_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      if (Number(res.headers?.get?.('content-length') ?? 0) > cap) throw new Error(`image over ${cap} bytes`);
      buf = Buffer.from(await res.arrayBuffer());
    }
    if (!buf.length || buf.length > cap) throw new Error(`image is ${buf.length} bytes (1 – ${cap})`);
    return buf;
  }
  /**
   * The message with `images: [{ ref, text }]`: each picture she can see, saved in dsh's attachment store
   * (`ctx.attachments`), with the words that stand for it in the message text (`[表情包 sticker:<id>]`,
   * `[图片 <url>]` — the URL stays, for qq_sticker_keep). The text itself is unchanged. At most
   * imageSeeMax, each within the store's imageLimits. No store, nothing fetchable, or every save
   * refused: the message as it was (text only).
   */
  async function seeImages(msg, seen) {
    if (!seen.length || !(cfg.imageSeeMax > 0)) return msg;
    const store = ctx.get?.('attachments');
    if (typeof store?.saveImages !== 'function') { warnOnce('no-store', 'no attachment store (ctx.attachments): pictures and stickers reach her as text only'); return msg; }
    const limits = store.imageLimits ?? {};
    const max = Math.min(cfg.imageSeeMax, limits.maxImagesPerMessage || Infinity);
    const cap = limits.maxImageBytes || SEE_MAX_BYTES;
    const types = limits.mediaTypes ?? SEE_TYPES;
    const got = [];
    for (const item of seen) {
      if (got.length >= max) break;
      try {
        const data = await seenBytes(item, cap);
        const mediaType = imageType(data);
        if (!types.includes(mediaType)) throw new Error(`not an image she can see (${mediaType || 'unknown type'})`);
        got.push({ item, input: { data: new Uint8Array(data), mediaType, name: item.sticker ? `sticker-${item.sticker}` : 'qq-image' } });
      } catch (err) { logger.debug(`picture not seen: ${err.message}`); }
    }
    if (!got.length) return msg;
    const refs = new Map();
    try { (await store.saveImages(got.map((g) => g.input))).forEach((ref, i) => refs.set(got[i].item, ref)); } catch (err) {
      // The batch is all or nothing: one bad picture must not hide the others.
      for (const g of got) { try { refs.set(g.item, (await store.saveImages([g.input]))[0]); } catch (e) { logger.warn(`picture not saved for her to see: ${e.message}`); } }
      if (!refs.size) warnOnce(`save:${err.message}`, `attachment store refused the pictures (${err.message}): text only`);
    }
    if (!refs.size) return msg;
    const images = seen.filter((item) => refs.has(item)).map((item) => ({ ref: refs.get(item), text: item.text }));
    audit({ kind: 'images-seen', from: msg.userId, count: images.length });
    return { ...msg, images };
  }
  // Messages reach her in the order they came: one with pictures waits for them, and those after it wait too.
  let delivering = Promise.resolve(), queued = 0;
  function deliver(msg, seen = []) {
    if (!seen.length && !queued) { emit(msg); return; }
    queued++;
    delivering = delivering.then(() => seeImages(msg, seen)).catch((err) => { logger.warn(`pictures not seen: ${err.message}`); return msg; }).then((m) => emit(m)).finally(() => { queued--; });
  }
  function emit(msg) {
    audit({ kind: 'message', ...msg, text: msg.text.slice(0, 200), ...(msg.images ? { images: msg.images.length } : {}) });
    for (const fn of listeners) { try { fn(msg); } catch (err) { logger.warn(`qq listener: ${err.message}`); } }
  }
  /** groupPolicy 'score': one short model call decides whether this group message wakes her. */
  const groupLines = new Map();
  const scoreBudget = new Map(); // group → [timestamps of calls in the last minute]
  async function scoreAndDeliver(msg, seen = []) {
    const llm = ctx.get?.('llm');
    const sel = (() => { try { return ctx.get?.('agentDefaultModel')?.currentSelection?.(); } catch { return null; } })();
    if (!llm?.stream) return;
    const now = Date.now();
    const used = (scoreBudget.get(msg.groupId) ?? []).filter((t) => now - t < 60_000);
    if (used.length >= cfg.scoreMaxPerMinute) { audit({ kind: 'group-score-skipped', group: msg.groupId, why: 'budget' }); return; }
    used.push(now); scoreBudget.set(msg.groupId, used);
    const [provider, model] = cfg.scoreModel ? [cfg.scoreModel.split('/')[0], cfg.scoreModel.split('/').slice(1).join('/')] : [sel?.provider, sel?.model];
    if (!provider || !model) return;
    const lines = (groupLines.get(msg.groupId) ?? []).slice(0, -1).join('\n');
    const who = (() => { try { return String(ctx.get?.('dshInterlude')?.who?.() ?? '').slice(0, 300); } catch { return ''; } })();
    const { system, user } = scorePrompt({ who, recent: lines, message: `${msg.who}：${msg.text.slice(0, 300)}`, group: msg.groupId });
    let text = '';
    try {
      const effort = await workEffort(ctx, { provider, model }, 'off'); // one digit out: nothing to think about (and 8 tokens leave no room to)
      for await (const chunk of llm.stream(background({ provider, model, ...(effort ? { reasoningEffort: effort } : {}), system, maxTokens: 8, messages: [{ role: 'user', content: [{ type: 'text', text: user }] }] }))) {
        if (chunk?.type === 'text-delta') text += chunk.text ?? chunk.delta ?? '';
      }
    } catch (err) { logger.debug(`group score failed: ${err.message}`); return; }
    const score = parseScore(text);
    audit({ kind: 'group-score', group: msg.groupId, from: msg.userId, score, raw: text.slice(0, 40), text: msg.text.slice(0, 80) });
    if (score >= cfg.scoreThreshold) deliver({ ...msg, score }, seen);
  }
  function call(action, params) {
    return new Promise((resolve, reject) => {
      if (!ws || ws.readyState !== 1) return reject(new Error('QQ is not connected'));
      const id = `dot-${++echo}`;
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`${action}: no reply in ${cfg.requestTimeoutMs} ms`)); }, cfg.requestTimeoutMs);
      pending.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify({ action, params, echo: id }));
    });
  }
  /** Send text to "user:123" | "group:456" | "owner" | a number. Several bubbles: split on <sep/>. */
  const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
  /** The bytes of an image on her phone (phone:screen | phone:latest | a path there). */
  async function phoneBytes(src) {
    const phone = ctx.get('dshPhone');
    if (!phone?.isReady) throw new Error('her phone is not ready');
    if (src.kind === 'phone-screen') return phone.screenshot();
    let path = src.ref;
    if (src.kind === 'phone-latest') {
      path = (await phone.shell('ls -td /sdcard/DCIM/Camera/* /sdcard/Pictures/Screenshots/* /sdcard/DCIM/Screenshots/* /sdcard/Pictures/* /sdcard/Download/* 2>/dev/null | grep -iE "\\.(jpe?g|png|webp|gif|heic)$" | head -1')).trim();
      if (!path) throw new Error('no photos on her phone yet');
    }
    const buf = Buffer.from((await phone.adbExec(['exec-out', 'cat', path], { encoding: 'buffer', maxBuffer: MAX_IMAGE_BYTES * 2 })).stdout);
    if (!buf.length) throw new Error(`empty or missing on the phone: ${path}`);
    if (buf.length > MAX_IMAGE_BYTES) throw new Error(`image too large (${Math.round(buf.length / 1048576)} MB > 10 MB)`);
    return buf;
  }
  /**
   * A file in her computer that the QQ backend (which reads `file://` there, as the user it runs as) is to send:
   * looked at in the computer first, so that a missing, unreadable or non-picture file is said, not left to an
   * upload error or to nothing. Throws the reason in her words; returns when it can go (or when the computer
   * could not be asked: then QQ itself is the judge).
   */
  async function checkComputerFile(path) {
    const sq = `'${String(path).replaceAll("'", `'\\''`)}'`;
    let out;
    try {
      out = String(await vmShell([
        `f=${sq}; me=$(id -un); u=$(ps -o user= -p "$(pgrep -f '[o]pt/QQ/qq' | head -1)" 2>/dev/null | tr -d ' '); [ -n "$u" ] || u=$me`,
        'if [ ! -e "$f" ]; then echo "dot-image missing"',
        'elif [ ! -f "$f" ]; then if [ -d "$f" ]; then echo "dot-image notfile dir"; else echo "dot-image notfile other"; fi',
        'elif ! { if [ "$u" = "$me" ]; then [ -r "$f" ]; else runuser -u "$u" -- test -r "$f" 2>/dev/null; fi; }; then echo "dot-image unreadable $u $(stat -c \'%A %U\' "$f")"',
        'else echo "dot-image ok $(stat -c %s "$f") $(head -c 512 "$f" | od -An -v -tx1 | tr -d \' \\n\')"; fi',
      ].join('\n'), 30_000));
    } catch (err) { logger.debug(`qq: could not look at ${path} in the computer: ${err.message}`); return; }
    const [, what, ...rest] = (out.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('dot-image ')).pop() ?? '').split(' ');
    if (what === 'missing') throw new Error(prompt('qq.image.missing').trim());
    if (what === 'notfile') throw new Error(prompt('qq.image.not-file', { what: rest[0] === 'dir' ? '一个文件夹' : '一个特殊文件（不是普通文件）' }).trim());
    if (what === 'unreadable') throw new Error(prompt('qq.image.unreadable', { user: rest[0], mode: rest[1] ?? '', owner: rest[2] ?? '' }).trim());
    if (what === 'ok') {
      const not = notImage(Buffer.from(rest[1] ?? '', 'hex'), Number(rest[0]));
      if (not) throw new Error(prompt('qq.image.file-not-image', { what: not }).trim());
    }
  }
  /**
   * A web picture QQ is to download (in her computer): its head fetched from here first (a Range of 512 bytes,
   * redirects followed by hand and each checked like the URL), so that a page that is not a picture or an
   * address that does not answer with one is said before QQ tries. Throws the reason in her words; returns when
   * it looks like a picture, or when it could not be fetched from here (this machine's network is not the
   * computer's: QQ then is the judge).
   */
  async function checkImageUrl(url) {
    const get = deps.fetch ?? globalThis.fetch;
    let at = url, res;
    try {
      for (let hop = 0; ; hop++) {
        res = await get(at, { headers: { range: 'bytes=0-511' }, redirect: 'manual', signal: AbortSignal.timeout(10_000) });
        const status = res.status ?? 200, next = res.headers?.get?.('location');
        if (!(status >= 300 && status < 400 && next)) break;
        at = new URL(next, at).href;
        if (hop >= 5 || urlRefusal(at)) { res.body?.cancel?.().catch?.(() => {}); return; }
      }
    } catch (err) { logger.debug(`qq: could not look at ${url}: ${err.message}`); return; }
    const status = res.status ?? 200;
    if (!(res.ok ?? (status >= 200 && status < 300))) { res.body?.cancel?.().catch?.(() => {}); throw new Error(prompt('qq.image.url-status', { status }).trim()); }
    const type = res.headers?.get?.('content-type') ?? '';
    const range = /\/(\d+)\s*$/.exec(res.headers?.get?.('content-range') ?? '')?.[1], length = status === 200 ? res.headers?.get?.('content-length') : null;
    let head = Buffer.alloc(0), whole = false;
    try {
      const reader = res.body?.getReader?.();
      if (reader) {
        while (head.length < 512) { const { done, value } = await reader.read(); if (done) { whole = true; break; } head = Buffer.concat([head, Buffer.from(value)]); }
        if (!whole) reader.cancel().catch(() => {});
      } else { head = Buffer.from(await res.arrayBuffer()); whole = true; }
    } catch (err) { logger.debug(`qq: reading ${url}: ${err.message}`); return; }
    const total = range ? Number(range) : length ? Number(length) : whole ? head.length : NaN;
    const not = notImage(head.subarray(0, 512), total, type);
    if (not) throw new Error(prompt('qq.image.url-not-image', { what: not }).trim());
  }
  /** One OneBot image segment for an image she refers to (see imageSource). */
  async function imageSegment(ref) {
    const src = imageSource(ref);
    if (!src) throw new Error(`can't find image "${ref}" (sticker:<id> | face:<n> | http(s) URL | phone:screen | computer:screen | phone:latest | /sdcard/… | a path on your computer)`);
    if (src.kind === 'url') {
      const why = urlRefusal(src.ref);
      if (why) throw new Error(`refusing image URL "${src.ref.slice(0, 80)}": ${why} — only public http/https addresses on ports 80/443`);
      await checkImageUrl(publicHttpUrl(src.ref));
      return { type: 'image', data: { file: publicHttpUrl(src.ref) } };
    }
    if (src.kind === 'computer') { await checkComputerFile(src.ref); return { type: 'image', data: { file: `file://${src.ref}` } }; }
    if (src.kind === 'computer-screen') {
      const out = String(await vmShell([VM_SCREENSHOT, '[ -s $f ] && base64 -w0 $f; rm -f $f'].join('\n'))).trim().split('\n').pop() ?? '';
      if (out.length < 100) throw new Error('could not take a picture of the computer screen (no screenshot tool in the computer)');
      return { type: 'image', data: { file: `base64://${out}` } };
    }
    if (src.kind === 'face') return { type: 'face', data: { id: src.ref } };
    if (src.kind === 'sticker') {
      const buf = stickers.read(src.ref);
      if (!buf) throw new Error(`no sticker ${src.ref} in her collection (ids come from [表情包 sticker:…] in messages, or qq_sticker_keep)`);
      return { type: 'image', data: { file: `base64://${buf.toString('base64')}`, sub_type: 1 } };
    }
    const buf = await phoneBytes(src), not = src.kind === 'phone-screen' ? '' : notImage(buf);
    if (not) throw new Error(prompt('qq.image.phone-not-image', { what: not }).trim());
    return { type: 'image', data: { file: `base64://${buf.toString('base64')}` } };
  }
  /** Keep an image as one of her stickers: from her phone (phone:latest | /sdcard/…) or a public web image. */
  qq.keepSticker = async (ref, note = '') => {
    const src = imageSource(ref);
    // One already in her collection (sent to her, kept on its own): picking it is naming it and making it hers.
    if (src?.kind === 'sticker') {
      const got = await stickers.pick(src.ref, note);
      audit({ kind: 'sticker-picked', id: got.id, note: String(note).slice(0, 40) });
      return got;
    }
    let buf;
    if (src?.kind === 'url') {
      const why = urlRefusal(src.ref);
      if (why) throw new Error(`refusing image URL: ${why}`);
      const res = await (deps.fetch ?? globalThis.fetch)(publicHttpUrl(src.ref), { signal: AbortSignal.timeout(30_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      buf = Buffer.from(await res.arrayBuffer());
    } else if (src && ['phone-latest', 'phone'].includes(src.kind)) buf = await phoneBytes(src);
    else throw new Error(`keep a sticker from "sticker:<id>" (one sent to you), "phone:latest", a path on your phone (/sdcard/…) or a web image URL — not "${ref}"`);
    if (buf.length > STICKER_MAX_BYTES) throw new Error(`too big for a sticker (${Math.round(buf.length / 1048576)} MB > ${STICKER_MAX_BYTES / 1048576} MB)`);
    const got = stickers.keep(buf, { from: '自己存的', note });
    audit({ kind: 'sticker-kept', id: got.id, from: 'self', note: String(note).slice(0, 40), isNew: got.isNew });
    return got;
  };
  qq.stickerCount = () => stickers.count();
  /** At most this many pictures per message she is woken with (dot caps a whole wake the same). */
  qq.imageSeeMax = cfg.imageSeeMax;
  qq.stickerSync = stickerSync;
  /**
   * Send to "user:123" | "group:456" | "owner" | a number: text (one bubble per line or <sep/>, paced) and/or images, in that order.
   * Every image is resolved before anything goes out, so a bad one fails the call with nothing sent. If
   * QQ then refuses an image after something was already delivered, the call does not throw (she would
   * resend the text): it returns `failed: [{ image, error }]` next to what was sent.
   * To him: if he says something while the bubbles are going out, the rest is not sent — `{ sent,
   * interrupted: true, unsent: [lines…] }` (images not yet sent are listed as `[图 <ref>]` / `[表情包 sticker:<id>]`).
   */
  // Sends to one conversation go out one after another: the bubbles of two sends never interleave.
  const lanes = new Map(); // "user:<n>" / "group:<n>" → the last send to it
  // What she said on QQ is on record from here, the moment it has gone out — whoever called: her qq_send, the relay
  // of a turn's answer. A notice of the plugin's own (an approval waiting, a device down) is sent with hers: false.
  const sentListeners = new Set();
  qq.onSent = (fn) => { sentListeners.add(fn); return () => sentListeners.delete(fn); };
  qq.send = (to, text = '', images = [], { hers = true } = {}) => {
    const target = parseTarget(to, qq.owner);
    if (!target) return Promise.reject(new Error(`bad target "${to}" (user:<number> | group:<number> | owner)`));
    const key = target.group_id ? `group:${target.group_id}` : `user:${target.user_id}`;
    const began = Date.now(); // when she started saying it: what he says meanwhile comes after it in her record
    sendingTo.set(`${key}`, (sendingTo.get(key) ?? 0) + 1);
    const done = () => { const t = setTimeout(() => { const n = (sendingTo.get(key) ?? 1) - 1; if (n > 0) sendingTo.set(key, n); else sendingTo.delete(key); }, 3000); t.unref?.(); };
    // A send that delivered nothing is on record too, with why: the audit never has only the sends that went.
    const mine = (lanes.get(key) ?? Promise.resolve()).then(() => sendNow(target, to, text, images)).catch((err) => {
      audit({ kind: 'send-failed', to: target, text: String(text ?? '').slice(0, 200), images: [].concat(images ?? []).map((r) => String(r).slice(0, 80)), error: String(err.message).slice(0, 300) });
      throw err;
    }).then((r) => {
      for (const id of r?.messageIds ?? []) own(id);
      if (hers && ((r?.said?.length ?? 0) || (r?.images?.length ?? 0))) {
        const m = { to: key, toOwner: Boolean(qq.owner) && target.user_id === Number(qq.owner), said: r.said ?? [], images: r.images ?? [], at: began };
        for (const fn of sentListeners) { try { fn(m); } catch (err) { logger.warn(`qq sent listener: ${err.message}`); } }
      }
      return r;
    }).finally(done);
    const tail = mine.catch(() => {}); lanes.set(key, tail);
    void tail.then(() => { if (lanes.get(key) === tail) lanes.delete(key); });
    return mine;
  };
  const sendNow = async (target, to, text, images) => {
    const action = target.group_id ? 'send_group_msg' : 'send_private_msg';
    // What she wrote goes out as she wrote it, a line a bubble: how she sounds is her card's business, not this file's.
    // (Lines she meant as one message come here joined by U+2028 — dot/say.js WITHIN — and are one bubble.)
    let parts = String(text ?? '').split(/<sep\s*\/>|\n/i).map((t) => t.trim()).filter(Boolean);
    // Transcript notation typed as words ("[图片]", "[图片×2]", "[表情包 sticker:ab12]", "[图 phone:latest]"):
    // not chat. A marker that names an image becomes that image; a bare picture marker is dropped.
    const markers = parts.map(markerOf).filter(Boolean);
    if (markers.length) { parts = parts.filter((p) => !markerOf(p)); images = [...[].concat(images ?? []), ...markers.map((m) => m.image).filter(Boolean)]; }
    const refs = [].concat(images ?? []).filter(Boolean);
    const segments = [];
    for (const ref of refs) segments.push(await imageSegment(ref));
    if (!parts.length && !segments.length && markers.length) return { sent: 0, messageIds: [], said: [], imagesSent: 0, images: [], note: '只有 [图片] 这种记录标记，没有要发的内容；发图用 images' };
    if (!parts.length && !segments.length) throw new Error('nothing to send (text and images both empty)');
    const ids = [], failed = [];
    const started = Date.now();
    const toOwner = Boolean(qq.owner) && target.user_id === Number(qq.owner);
    loop.said(target.group_id ? `group:${target.group_id}` : `user:${target.user_id}`);
    let unsent = null, cutBy = '';
    for (const [i, part] of parts.entries()) {
      if (i && cfg.typingMsPerChar > 0) await new Promise((r) => setTimeout(r, Math.min(2500, part.length * cfg.typingMsPerChar)));
      // He spoke while she was typing these out: stop, she reads him first.
      if (i && toOwner && qq.ownerSaidSince(started)) { unsent = [...parts.slice(i), ...refs.map((r) => imageMarker(sentRef(r).slice(0, 80)))]; break; }
      try { ids.push(own((await call(action, { ...target, message: [{ type: 'text', data: { text: part.replaceAll('\u2028', '\n') } }] }))?.message_id)); } catch (err) {
        if (!ids.length) throw err; // nothing delivered yet: an ordinary failure
        // Some bubbles are already with them: say what went out and what did not, instead of failing the whole send.
        unsent = [...parts.slice(i), ...refs.map((r) => imageMarker(sentRef(r).slice(0, 80)))]; cutBy = err.message; break;
      }
    }
    if (unsent) {
      audit({ kind: 'sent', to: target, text: parts.slice(0, ids.length).join(' / ').slice(0, 200), interrupted: true, unsent: unsent.length, ...(cutBy ? { error: cutBy } : {}) });
      return { sent: ids.length, messageIds: ids, interrupted: true, unsent, said: parts.slice(0, ids.length), imagesSent: 0, images: [], ...(cutBy ? { error: cutBy } : {}) };
    }
    const went = []; // the refs of the images that went out, in order (her transcript records them)
    for (const [i, seg] of segments.entries()) {
      // What the backend says when it does not take a picture (an upload QQ refused, no answer…) is said as that.
      try { ids.push(own((await call(action, { ...target, message: [seg] }))?.message_id)); went.push(sentRef(refs[i])); } catch (err) {
        const e = new Error(prompt('qq.image.refused', { why: err.message }).trim());
        if (!ids.length) throw e; // nothing delivered yet: an ordinary failure
        failed.push({ image: String(refs[i]).slice(0, 80), error: e.message });
      }
    }
    const n = ids.length;
    // On record: the pictures that went (not the ones asked for), what did not and why, and the backend's message ids.
    audit({ kind: 'sent', to: target, text: parts.join(' / ').slice(0, 200), images: went.map((r) => (String(r).startsWith('http') ? r : String(r).slice(0, 80))), ids, ...(failed.length ? { failed } : {}) });
    return { sent: n, messageIds: ids, said: parts, imagesSent: went.length, images: went, ...(failed.length ? { failed, textSent: parts.length } : {}) };
  };
  /** Her friend list: [{ uid, nickname, remark }] (OneBot get_friend_list). */
  /** The groups she is in: [{ gid, name }] (OneBot get_group_list). */
  qq.groups = async () => ((await call('get_group_list', {})) ?? []).map((g) => ({ gid: String(g.group_id ?? ''), name: String(g.group_name ?? '') })).filter((g) => g.gid);
  qq.friends = async () => ((await call('get_friend_list', {})) ?? []).map((f) => ({ uid: String(f.user_id ?? ''), nickname: String(f.nickname ?? ''), remark: String(f.remark ?? '') })).filter((f) => f.uid);
  /** One message by its id (OneBot get_msg) → { userId, who, text, self } (self: hers) — the words someone quoted. */
  qq.getMessage = async (id) => {
    const d = await call('get_msg', { message_id: /^-?\d+$/.test(String(id)) ? Number(id) : id });
    if (!d) return null;
    const userId = String(d.sender?.user_id ?? d.user_id ?? '');
    return { userId, who: String(d.sender?.card || d.sender?.nickname || ''), text: segmentsToText(d.message ?? d.raw_message ?? '', qq.selfId), self: Boolean(qq.selfId) && userId === String(qq.selfId) };
  };
  qq.setAccount = (n) => { cfg.qq = assertSafeQQ(n); qq.qq = cfg.qq; writeSettings({ qq: cfg.qq }); };
  qq.setOwner = (n) => { qq.owner = assertSafeQQ(n, 'owner QQ number'); writeSettings({ owner: qq.owner }); };

  /** The stickers she has, newest last: [{ id, note }]. */
  qq.stickerList = (n) => stickers.saved(n);
  ctx.provide('dshQq', qq);

  // The computer may come up after us; start when it is ready.
  ctx.inject(['dshComputer'], (c) => {
    const boot = async () => { if (!cfg.autoStart || !cfg.qq) { setState(cfg.qq ? 'idle' : 'needs-account', cfg.qq ? undefined : 'set the QQ number: /qq account <number>'); return; } try { await qq.start(); } catch (err) { setState('error', err.message); logger.warn(`qq start failed: ${err.message}`); } };
    // Her QQ is reached through the gateway, so it waits for the computer's web services to be
    // declared ready (which they are not while the gateway is unprotected), not merely for the shell.
    c.effect(() => {
      let gone = false, booted = false;
      const onState = (snap) => {
        if (gone) return;
        if (snap.state === 'ready' && !booted) { booted = true; void boot(); }
        else if (snap.state === 'off' && booted) { booted = false; closeWs(); setState('idle', 'her computer is switched off'); }
        else if (snap.state === 'unsafe' && booted) { booted = false; closeWs(); setState('blocked', `the computer's gateway is unprotected (${snap.error ?? ''}); not connecting through it`); }
      };
      const off = c.dshComputer.onStatus?.(onState);
      const now = c.dshComputer.status?.();
      if (now) onState(now); else c.dshComputer.ready?.then(() => { if (!gone) void boot(); }); // older computer service: no status()
      return () => { gone = true; off?.(); closeWs(); unmountMcp(); };
    }, 'dsh-dot/qq: boot with the computer');
  });

  // Approval in front of qq_send (see defaults.sendPolicy): the owner always; a conversation that is
  // going on, with text or web images; everything else — new people, silent groups, files from her
  // devices — is asked, with the live-view-free reason the IM approval card shows.
  ctx.on('tools/pre-execute', async (exec, next) => {
    const args = exec.input ?? exec.args ?? exec.arguments ?? {};
    if (String(exec.name ?? '').startsWith(QQ_TOOL_PREFIX)) {
      // SnowLuma's MCP tools: docs and reads run; sends go through sendGate; the rest asks.
      const why = qqToolGate(exec.name, args, { owner: qq.owner, sendPolicy: cfg.sendPolicy, replyWindowMinutes: cfg.replyWindowMinutes }, { recent: (k) => recent.get(k) });
      if (!why) return next();
      audit({ kind: 'approval-asked', tool: exec.name, session: exec.agent?.session?.id, action: args?.action, reason: why });
      return { kind: 'ask', reason: why };
    }
    if (exec.name !== 'qq_send') return next();
    const reason = sendGate(args, { owner: qq.owner, policy: cfg.sendPolicy, windowMs: cfg.replyWindowMinutes * 60_000, recent: (k) => recent.get(k) });
    if (!reason) return next();
    audit({ kind: 'approval-asked', tool: exec.name, session: exec.agent?.session?.id, to: args.to, reason });
    return { kind: 'ask', reason };
  });

  /** Would a message to `to` (with these pictures) need his yes? → null, or the reason (sendGate). */
  qq.gateFor = ({ to, text = '', images = [] }) => sendGate({ to, text, images }, { owner: qq.owner, policy: cfg.sendPolicy, windowMs: cfg.replyWindowMinutes * 60_000, recent: (k) => recent.get(k) });

  // The tool she answers with. Only text, only to a user or a group; nothing that manages friends,
  // groups or files — those are not hers to do from here.
  ctx.inject(['tools'], (scope) => {
    scope.effect(() => scope.tools.register({
      name: 'qq_send',
      description: '用你的 QQ（电脑端在线）发消息：文字和/或图片。to: "user:<QQ号>"、"group:<群号>" 或 "owner"（和你说话的人）。text 里每一行是单独一条消息，像人打字那样一句一句发。images 是要发的图片，每张直接作为图片发出去（不是链接）："sticker:<id>"（你存的表情包，id 见收到的 [表情包 sticker:…]）；"face:<编号>"（QQ 小黄脸）；图片网址；"phone:screen"（你手机此刻的屏幕截图）；"computer:screen"（你电脑此刻的屏幕截图）；"phone:latest"（你手机里最新的照片/截图/下载）；手机上的路径 "/sdcard/..."；或你电脑上的绝对路径。只在你确实想回或想说时用。',
      parameters: { type: 'object', properties: { to: { type: 'string' }, text: { type: 'string' }, images: { type: 'array', items: { type: 'string' } } }, required: ['to'], additionalProperties: false },
      // presentationMeta lands on the durable tool/result: what really went out, for her memory's transcript.
      output: { schema: { type: 'object', properties: { sent: { type: 'number' } }, required: ['sent'], additionalProperties: true }, render: (_a, v) => [{ type: 'text', text: sendReport(v) }], presentationMeta: (_a, v) => ({ sent: v?.sent ?? 0, said: v?.said ?? [], imagesSent: v?.imagesSent ?? 0, images: v?.images ?? [], ...(v?.interrupted ? { interrupted: true } : {}) }) },
      async execute(args) {
        const r = await qq.send(args.to, args.text ?? '', args.images ?? []);
        const out = { sent: r.sent, said: r.said ?? [], imagesSent: r.imagesSent ?? 0, images: r.images ?? [], ...(r.failed ? { failed: r.failed, textSent: r.textSent } : {}), ...(r.interrupted ? { interrupted: true, unsent: r.unsent, ...(r.error ? { error: r.error } : {}) } : {}) };
        return r.failed || r.interrupted ? { ...out, note: sendReport(out).split('\n').slice(1).join('\n') } : out;
      },
    }), 'dsh-dot/qq: qq_send tool');
    scope.effect(() => scope.tools.register({
      name: 'qq_sticker_keep',
      description: '把一张图存成你自己的表情包，以后说话时会自己挑着用。image：别人发给你的表情包就写它的 "sticker:编号"（消息里 [表情包 sticker:…] 那个）；"phone:latest"（你手机里刚保存的图，在 App 里长按图片保存后用这个）、手机上的路径 "/sdcard/..."，或图片网址。note 是你给它起的名字，照你自己的叫法（比如 "无语"、"又在偷乐"），以后挑的时候看的就是它。你挑过的排在前面。存下的也会同步到手机相册的 dot-stickers 里。',
      parameters: { type: 'object', properties: { image: { type: 'string' }, note: { type: 'string' } }, required: ['image'], additionalProperties: false },
      output: { schema: { type: 'object', properties: { id: { type: 'string' }, isNew: { type: 'boolean' } }, required: ['id'], additionalProperties: true }, render: (_a, v) => [{ type: 'text', text: `sticker:${v?.id}${v?.isNew ? '' : ' (already kept)'}` }] },
      async execute(args) { return qq.keepSticker(args.image, args.note ?? ''); },
    }), 'dsh-dot/qq: qq_sticker_keep tool');
  });

  ctx.inject(['systemPrompt'], (scope) => {
    // Her QQ is hers: the section goes only to her sessions (compat says whose a session is; without
    // compat, every session, as before). Another plugin's session has no qq_send to use it with.
    const hers = (c) => { try { const o = ctx.get('dshDotCompat')?.ownerOf?.(c); return o === undefined || o === 'dot'; } catch { return true; } };
    scope.effect(() => scope.systemPrompt.section({
      name: 'qq:channel',
      order: 61,
      text: (c) => (qq.connected && hers(c)
        ? channelText({ qq: qq.qq, owner: qq.owner, groupPolicy: cfg.groupPolicy, stickers: stickers.prompt() })
        : ''),
    }), 'dsh-dot/qq: channel section');
  });

  ctx.inject(['commands'], (scope) => {
    scope.effect(() => scope.commands.register({
      name: 'qq',
      description: 'her QQ on the computer (NapCat or SnowLuma): status; "install" (NapCat + QQ), "install snowluma", "backend <napcat|snowluma>", "account <number>", "start", "stop", "qr" (login QR → her camera and album), "log", "clean [napcat]" (free disk: installer leftovers, caches; with napcat also NapCat itself), "stickers [sync]" (her collection and how much of it is in the phone album; sync pushes now), "owner <number>", "group <mention|all|none|score>" (which group messages wake her)',
      input: { hint: '[install [snowluma] | backend <napcat|snowluma> | account <n> | start | stop | qr | log | clean [napcat] | stickers [sync] | owner <n> | group <mention|all|none|score>]' },
      handler: async ({ rawInput }) => {
        const [verb, arg] = String(rawInput ?? '').trim().split(/\s+/);
        let extra = '';
        try {
          if (verb === 'install') {
            const which = arg === 'snowluma' ? 'snowluma' : 'napcat';
            void qq.install(which); extra = `\ninstalling ${which} in the background (several minutes) — /qq log to follow, /qq for the state`;
          }
          else if (verb === 'backend') {
            if (BACKENDS.includes(arg)) { cfg.backend = arg; writeSettings({ backend: arg }); audit({ kind: 'backend', backend: arg }); extra = `\nbackend: ${arg}; /qq start to switch (stops the other one — one account, one desktop client)`; }
            else extra = `\nbackend: ${cfg.backend} (${BACKENDS.join(' | ')})`;
          }
          else if (verb === 'account' && arg) { qq.setAccount(arg); extra = `\naccount set: ${arg}; /qq start`; }
          else if (verb === 'owner' && arg) { qq.setOwner(arg); extra = `\nowner set: ${arg}`; }
          else if (verb === 'group') {
            if (['mention', 'all', 'none', 'score'].includes(arg)) { cfg.groupPolicy = arg; writeSettings({ groupPolicy: arg }); audit({ kind: 'group-policy', policy: arg }); extra = `\ngroup policy: ${arg}`; }
            else extra = `\ngroup policy: ${cfg.groupPolicy} (mention | all | none | score — score rates each message with a short model call, threshold ${cfg.scoreThreshold})`;
          }
          else if (verb === 'clean') {
            // Installer leftovers, QQ's hot-update downloads, apt's cache, logs trimmed; `clean napcat` also removes NapCat's install.
            const out = await vmShell(`${arg === 'napcat' ? `${KILL_ALL}; rm -rf ${NAPCAT} ${VM_HOME}/NapCat ${INSTALL_DONE}; ` : ''}${CLEAN_SCRIPT}; ${DISK_LINE}`, 300_000);
            audit({ kind: 'cleaned', napcat: arg === 'napcat' });
            extra = `\ncleaned${arg === 'napcat' ? ' (NapCat removed; /qq install to put it back)' : ''} · ${String(out).trim()}`;
          }
          else if (verb === 'stickers') {
            let done = '';
            if (arg === 'sync') { const r = await stickerSync.sync(); done = r.ready ? ` · pushed ${r.pushed.length}, removed ${r.removed.length}` : ' · phone not ready, nothing pushed'; }
            extra = `\nstickers: ${stickers.count()} saved · ${stickerSync.statusLine()}${done}`;
          }
          else if (verb === 'start') { extra = (await qq.start()) ? '\nstarting; if this account is new here, /qq qr to log in' : `\n${qq.error}`; }
          else if (verb === 'stop') { await qq.stop(); extra = '\nstopped'; }
          else if (verb === 'log') { extra = `\n${await qq.log(30)}`; }
          else if (verb === 'qr') {
            const got = await qq.qr();
            if (!got) extra = sl() ? '\nno screenshot of the computer screen (/qq log; or open the 虚拟机 tab)' : '\nno login QR (already logged in, or NapCat could not draw one — /qq log)';
            else {
              // A new file name every time: the phone's gallery caches thumbnails by path, and a stale
              // thumbnail of an expired code is exactly what "一直过期" looks like.
              const stamp = new Date().toISOString().slice(11, 19).replace(/:/g, '');
              const file = join(dshHome(), 'phone', `qq-login-${stamp}.png`);
              mkdirSync(dirname(file), { recursive: true });
              writeFileSync(file, got.png);
              extra = sl() ? `\n${got.redrawn ? 'login code read off the QQ window and redrawn large' : `the QQ window as it is — the code itself was not read (${(got.notes ?? []).join('; ') || 'unknown'})`}: ${file}` : `\nQR saved: ${file} (drawn ${got.ageS}s ago; valid about a minute)`;
              const phone = ctx.get('dshPhone');
              if (phone?.isReady) {
                try {
                  await phone.shell('rm -f /sdcard/Pictures/qq-login*.png; am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d file:///sdcard/Pictures');
                  await phone.adbExec(['push', file, `/sdcard/Pictures/qq-login-${stamp}.png`]);
                  await phone.shell(`am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d file:///sdcard/Pictures/qq-login-${stamp}.png`);
                  extra += `\nin her phone's album as qq-login-${stamp}.png`;
                } catch (err) { extra += `\n(could not push to the phone: ${err.message})`; }
                // QQ's login codes refuse album imports; the camera is the way. The code becomes the poster the
                // phone's virtual-scene camera looks at, so QQ → 扫一扫 (camera) sees it directly.
                try {
                  if (phone.showToCamera) {
                    await phone.showToCamera(got.png);
                    extra += `\nand in front of her camera: on the phone open QQ → 扫一扫: the code fills the camera view → confirm. If QQ says the code expired, close 扫一扫, wait a few seconds and open it again. If the camera shows a room with a checkerboard TV and no code, /phone restart once (the code's frame moves in front of the camera at launch).`;
                    if (sl()) { keepCameraFresh(phone, got.code); extra += `\nfor ${Math.round(QR_REFRESH_FOR_MS / 60000)} minutes (or until QQ connects) an expired code is renewed and put in front of her camera; each new code sends her phone to the home screen (the camera only takes a new picture while closed), so she reopens 扫一扫`; }
                  }
                } catch (err) { extra += `\n(camera: ${err.message})`; }
              }
            }
          }
        } catch (err) { extra = `\nerror: ${err.message}`; }
        const s = qq.status();
        return { kind: 'success', text: `qq: ${s.state}${s.error ? ` — ${s.error}` : ''} · backend: ${s.backend}${sl() ? ` · mcp: ${mcpFork ? 'mounted' : 'not mounted'}` : ''}\naccount: ${s.qq || '(not set)'} · owner: ${s.owner || '(not set — /qq owner <your QQ number>)'} · connected: ${s.connected} · ws: ${s.wsPort} in the computer${notAnswered()}${extra}` };
      },
    }), 'dsh-dot/qq: /qq command');
  });
}
