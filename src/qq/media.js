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

/** Image type from the first bytes: png | jpg | gif | webp, or '' (not shown in an album → not synced). */
export function stickerExt(head) {
  const b = Buffer.isBuffer(head) ? head : Buffer.from(head ?? []);
  if (b.length >= 8 && b.readUInt32BE(0) === 0x89504e47) return 'png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (b.length >= 4 && b.toString('latin1', 0, 4) === 'GIF8') return 'gif';
  if (b.length >= 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return '';
}


// Attachments need a complete six-byte GIF header. The album only needs
// the four-byte prefix to choose a file extension.
export function imageType(buf) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf ?? []);
  const ext = stickerExt(b);
  if (!ext || (ext === 'gif' && b.length < 6)) return '';
  return ext === 'jpg' ? 'image/jpeg' : 'image/' + ext;
}
