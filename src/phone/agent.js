// dsh-dot/phone agent: the host's side of the phone agent (docs/PHONE-AGENT.md), a program of ours that runs on her
// phone as the shell user, holds the phone's only UiAutomation connection and answers commands: read the screen of
// a display, wait until it is quiet, tap, type, take a picture, stream frames, make a display of her own, watch one.
//
// The jar ships in vendor/ and is pushed when the phone's copy is another build; the agent is started over adb
// (`app_process`) and listens on an abstract local socket that only adb can reach, which `adb forward tcp:0` turns
// into a local port. Commands go one at a time over one connection; a stream or a watch takes a connection of its
// own. When the agent dies or a command fails at the connection, the agent is restarted after a pause that grows
// (1 s … 30 s) and the command fails, so the caller can do it the slow way over adb meanwhile.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { fileURLToPath } from 'node:url';

export const AGENT_JAR = fileURLToPath(new URL('../../vendor/dsh-dot-phone.jar', import.meta.url));
export const AGENT_INFO = fileURLToPath(new URL('../../vendor/dsh-dot-phone.json', import.meta.url));
const REMOTE = '/data/local/tmp/dsh-dot-phone.jar';
const SOCKET = 'dsh-dot-phone';
const MAIN = 'dev.dshdot.phone.Main';

/** Frames of a byte stream: 4-byte big-endian length, then that many bytes. `push(chunk)` → the whole frames so far. */
export function frameReader() {
  // A full-resolution screenshot can arrive in dozens of chunks. Join only at a frame boundary.
  let parts = [], bytes = 0, need = 4;
  return (chunk) => {
    parts.push(chunk);
    bytes += chunk.length;
    if (bytes < need) return [];
    let buf = parts.length === 1 ? chunk : Buffer.concat(parts, bytes);
    const out = [];
    while (buf.length >= 4) {
      const n = buf.readUInt32BE(0);
      if (buf.length < 4 + n) break;
      out.push(buf.subarray(4, 4 + n));
      buf = buf.subarray(4 + n);
    }
    bytes = buf.length;
    parts = bytes ? [buf] : [];
    need = bytes < 4 ? 4 : 4 + buf.readUInt32BE(0);
    return out;
  };
}
export const frame = (text) => { const b = Buffer.from(String(text), 'utf8'), h = Buffer.alloc(4); h.writeUInt32BE(b.length); return Buffer.concat([h, b]); };
const isErr = (b) => b.length >= 4 && b.subarray(0, 4).toString() === 'ERR:';

/**
 * @param o.adb      async (args, opts?) => { stdout } — adb for this phone
 * @param o.spawn    (args) => child process — a long-running `adb …` for this phone
 * @param o.connect  (port) => socket (tests give their own)
 */
export function createAgent({ adb, spawn, connect = (port) => createConnection({ host: '127.0.0.1', port }), info = () => JSON.parse(readFileSync(AGENT_INFO, 'utf8')), jar = () => readFileSync(AGENT_JAR), audit = () => {}, logger = {}, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now, timeoutMs = 15_000 }) {
  let child = null, port = null, sock = null, starting = null, stopped = false;
  let downSince = 0, retryAt = 0, backoff = 1000, said = '';
  let queue = Promise.resolve();
  const extra = new Set(); // stream and watch connections, closed with the agent

  const down = (why) => {
    if (!downSince) downSince = now();
    retryAt = now() + backoff;
    backoff = Math.min(backoff * 2, 30_000);
    if (why !== said) { said = why; audit({ kind: 'phone-agent-down', why: String(why).slice(0, 200) }); logger.warn?.(`phone agent: ${why}`); }
    try { sock?.destroy(); } catch { /* gone */ }
    sock = null;
  };

  async function ensureJar() {
    const want = info().sha256;
    const have = String((await adb(['shell', `sha256sum ${REMOTE} 2>/dev/null`]).catch(() => ({ stdout: '' }))).stdout ?? '').split(/\s+/)[0];
    if (have === want) return;
    const bytes = jar();
    if (createHash('sha256').update(bytes).digest('hex') !== want) throw new Error('vendor/dsh-dot-phone.jar is not the build vendor/dsh-dot-phone.json names');
    await adb(['push', AGENT_JAR, REMOTE], { timeout: 60_000 });
  }

  async function open() {
    await ensureJar();
    // Only one may hold UiAutomation: an older agent of ours, or mobilecli's device server left by a version of
    // dot that still used it. ([d]… so that pkill does not match the shell it runs in, whose command line has the name.)
    await adb(['shell', String.raw`pkill -f '[d]ev\.dshdot\.phone\.Main'; pkill -f '[c]om\.mobilenext\.mobilecli'; true`]).catch(() => {});
    child = spawn(['shell', `CLASSPATH=${REMOTE} app_process / ${MAIN} --socket=${SOCKET}`]);
    const mine = child;
    child.on?.('exit', () => { if (child === mine) { child = null; if (!stopped) down('the agent exited'); } });
    port = Number(String((await adb(['forward', 'tcp:0', `localabstract:${SOCKET}`])).stdout).trim());
    if (!(port > 0)) throw new Error('adb forward gave no port');
    // It takes a moment to come up (UiAutomation connects, the socket binds): ask until it answers.
    for (let i = 0; i < 40; i++) {
      try {
        const s = await dial();
        const pong = String(await ask(s, 'ping', 3000));
        const source = pong.split(' ')[2];
        if (source !== info().source) logger.warn?.(`phone agent: it says it is ${source}, the jar is ${info().source}`);
        sock = s;
        if (downSince) audit({ kind: 'phone-agent-up', after: now() - downSince });
        downSince = 0; backoff = 1000; said = '';
        return;
      } catch { await sleep(250); }
    }
    throw new Error('the agent did not answer');
  }

  function dial() {
    return new Promise((resolve, reject) => {
      const s = connect(port);
      s.once('connect', () => resolve(s));
      s.once('error', reject);
    });
  }

  /** One command on `s`, its answer (a Buffer). */
  function ask(s, cmd, ms = timeoutMs) {
    return new Promise((resolve, reject) => {
      const read = frameReader();
      const t = setTimeout(() => done(new Error(`no answer to ${cmd.split(' ')[0]} in ${ms} ms`)), ms);
      const onData = (chunk) => { const f = read(chunk); if (f.length) done(null, f[0]); };
      const onEnd = () => done(new Error('the agent closed the connection'));
      function done(err, value) {
        clearTimeout(t); s.off('data', onData); s.off('close', onEnd); s.off('error', onEnd);
        if (err) reject(err); else resolve(value);
      }
      s.on('data', onData); s.once('close', onEnd); s.once('error', onEnd);
      s.write(frame(cmd));
    });
  }

  async function ready() {
    if (stopped) throw new Error('the phone agent is stopped');
    if (sock) return sock;
    if (now() < retryAt) throw new Error('the phone agent is restarting');
    if (!starting) starting = open().catch((err) => { down(err.message); throw err; }).finally(() => { starting = null; });
    await starting;
    return sock;
  }

  /** A command; its answer as a Buffer. An "ERR:" answer throws with the agent's words, a broken connection too —
   *  a lost answer or input-unconfirmed has `sent: true`: the command may have run. */
  function call(cmd, ms, check) {
    const run = queue.then(async () => {
      const s = await ready();
      // The queue and reconnect may have outlived the requesting decision.
      check?.();
      let b;
      // Past this point the command was written: no answer or a broken connection does not say whether it ran (`sent`).
      try { b = await ask(s, cmd, ms); } catch (err) { down(err.message); throw Object.assign(err, { sent: true }); }
      if (isErr(b)) {
        const why = b.toString('utf8').slice(4);
        throw Object.assign(new Error(why), { sent: why === 'input-unconfirmed' });
      }
      return b;
    });
    queue = run.catch(() => {});
    return run;
  }

  /** A connection of its own that the agent sends frames on (`stream …`, `watch …`): onFrame(Buffer) for each. */
  /** A connection that only listens. `quietMs`: it is closed when nothing (not even the empty frames a watch sends
   * at least every minute) came for that long — an agent that answers commands but whose watch stopped. */
  async function listen(cmd, onFrame, onClose = () => {}, { quietMs = 0 } = {}) {
    await ready();
    const s = await dial();
    extra.add(s);
    const read = frameReader();
    let quiet = null;
    const heard = () => { if (!quietMs) return; clearTimeout(quiet); quiet = setTimeout(() => { logger.warn?.(`phone agent ${cmd.split(' ')[0]}: nothing for ${quietMs / 1000} s, reconnecting`); s.destroy(); }, quietMs); quiet.unref?.(); };
    heard();
    s.on('data', (chunk) => { heard(); for (const f of read(chunk)) { if (isErr(f)) logger.warn?.(`phone agent ${cmd.split(' ')[0]}: ${f.toString().slice(4)}`); else if (f.length) onFrame(f); } });
    s.once('close', () => { clearTimeout(quiet); extra.delete(s); onClose(); });
    s.on('error', () => {});
    s.write(frame(cmd));
    return () => { try { s.destroy(); } catch { /* gone */ } };
  }

  return {
    call,
    json: async (cmd, ms) => JSON.parse((await call(cmd, ms)).toString('utf8')),
    text: async (cmd, ms) => (await call(cmd, ms)).toString('utf8'),
    listen,
    get up() { return Boolean(sock); },
    /** Closed with the phone (switched off, restarted); the next call starts it again. */
    close,
    /** For good (the plugin goes). */
    async dispose() { stopped = true; await close(); },
  };

  async function close() {
    const was = child; child = null; // its exit is ours, not a failure
    for (const s of extra) { try { s.destroy(); } catch { /* gone */ } }
    try { if (sock) await ask(sock, 'quit', 2000); } catch { /* it is going anyway */ }
    try { sock?.destroy(); } catch { /* gone */ }
    try { was?.kill(); } catch { /* gone */ }
    if (port) await adb(['forward', '--remove', `tcp:${port}`]).catch(() => {});
    sock = null; port = null; retryAt = 0; backoff = 1000; downSince = 0; said = '';
  }
}
