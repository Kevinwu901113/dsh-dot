// dsh-dot/ask: her one way of asking a model outside (dot.ask in dsh-dot.json): a command on this machine, run once
// for each question — the Antigravity CLI (`agy -p …`) is what it was made for, any command that answers on stdout
// will do. Without dot.ask.command there is no such tool at all.
//   What goes out: a fixed frame (dot.ask.frame) and her question — nothing of the conversation, her memory or her card.
//   How it runs: spawn with an argument list (no shell: nothing in the question is read as anything), stdin closed, in
//   an empty temporary folder made for this question and removed after, killed at timeoutSec. One at a time; a second
//   question while one is out is answered at once with that fact (not queued: her turn would wait the first one out).
//   What comes back: stdout, without colour codes, at most ANSWER_MAX characters (the rest counted, not hidden).
//   stderr goes to the audit line only.
//   A picture (12-04, the new trunk): only when the command has {image} somewhere. The picture is written into the
//   run's empty folder (image.png / .jpg / .gif / .webp) and {image} becomes its absolute path; without a picture,
//   every argument — or line of an argument — that has {image} is left out, so the command is what it was. A run that was started counts against perDay (today's count is the plugin's
//   persisted day stats, so a restart does not reset it); not found, busy and the day used up do not start one.
import { spawn } from 'node:child_process';
import { accessSync, constants, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, delimiter, isAbsolute, join } from 'node:path';
import { prompt } from '../prompts.js';
import { head } from '../cut.js';

export const ANSWER_MAX = 4000;
const OUT_MAX = 1 << 20; // what is read of stdout at most; past ANSWER_MAX it only counts toward "the rest"
const ERR_MAX = 8192;
const PLACEHOLDER = '{question}';
const IMAGE = '{image}';
const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
/** Can this command be given a picture (does it have {image} anywhere)? */
export const takesImage = (command) => command.some((a) => a.includes(IMAGE));
/** Where a CLI installed by hand or by Homebrew usually is — a DSH started from the Dock often has none of these on its PATH. */
export const extraDirs = (home = homedir()) => [join(home, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin'];

/** dot.ask as it is used, or null when there is no command (then there is no tool). */
export function askSettings(raw) {
  const command = Array.isArray(raw?.command) ? raw.command.map((x) => String(x ?? '')) : [];
  if (!command.length || !command[0].trim()) return null;
  const n = (v, d) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : d);
  return {
    command,
    name: String(raw.name ?? '').trim() || basename(command[0]),
    timeoutMs: Math.max(1, n(raw.timeoutSec, 90)) * 1000,
    perDay: Math.floor(n(raw.perDay, 50)), // 0: no limit
  };
}

/** The PATH a command is looked for on (and the one it is run with): the process's own, then extraDirs, each once. */
export const searchPath = (env = process.env, home = homedir()) => [...new Set([...String(env.PATH ?? '').split(delimiter).filter(Boolean), ...extraDirs(home)])];

/** The command's executable: `~/…` and absolute paths as given, a bare name looked for on searchPath. '' when there is none. */
export function resolveCommand(cmd, { env = process.env, home = homedir() } = {}) {
  const ok = (p) => { try { accessSync(p, constants.X_OK); return true; } catch { return false; } };
  const c = cmd === '~' || cmd.startsWith('~/') ? join(home, cmd.slice(1)) : cmd;
  if (isAbsolute(c) || c.includes('/')) return ok(c) ? c : '';
  for (const d of searchPath(env, home)) if (ok(join(d, c))) return join(d, c);
  return '';
}

/** Colour and cursor codes out, \r\n as \n, other control characters out (tabs and line breaks stay). */
export const plainText = (s) => String(s ?? '')
  .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
  .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
  .replace(/\x1b[@-_]/g, '')
  .replace(/\r\n?/g, '\n')
  .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')
  .trim();

/**
 * The argument list with the text in place of {question} (in a part that has it; with none, the text is the last
 * argument), and the picture's path in place of {image} — or, without one, each line that has {image} left out
 * (an argument left with nothing is left out whole).
 */
export const argsFor = (command, text, image = '') => {
  const pic = (a) => {
    if (!a.includes(IMAGE)) return a;
    if (image) return a.split(IMAGE).join(image);
    const kept = a.split('\n').filter((l) => !l.includes(IMAGE));
    return kept.length ? kept.join('\n') : null;
  };
  const cmd = command.map(pic).filter((a) => a !== null);
  return cmd.some((a) => a.includes(PLACEHOLDER)) ? cmd.map((a) => a.split(PLACEHOLDER).join(text)) : [...cmd, text];
};

/**
 * Run the command once. → { code, signal, timedOut, out, outBytes, outKept, err, ms, cwd, error? } — never throws.
 * `cwd` is the temporary folder it ran in (gone by the time this returns).
 */
export function runOnce({ file, args, timeoutMs, env, files = [] }) {
  const cwd = mkdtempSync(join(tmpdir(), 'dot-ask-'));
  // Files it is given (a picture) go into its folder first; `args` may be made from that folder: (cwd) → [...].
  try { for (const f of files) writeFileSync(join(cwd, f.name), f.data); } catch (error) { try { rmSync(cwd, { recursive: true, force: true }); } catch { /* left */ } return Promise.resolve({ out: '', outBytes: 0, outKept: 0, err: '', ms: 0, cwd, timedOut: false, code: null, signal: null, error }); }
  if (typeof args === 'function') args = args(cwd);
  const started = Date.now();
  const group = process.platform !== 'win32';
  return new Promise((resolve) => {
    const outBufs = [], errBufs = [];
    let outBytes = 0, kept = 0, errKept = 0, timedOut = false, done = false, hard;
    const end = (r) => {
      if (done) return; done = true;
      clearTimeout(timer); clearTimeout(hard);
      try { rmSync(cwd, { recursive: true, force: true }); } catch { /* left in the temp folder */ }
      resolve({ out: Buffer.concat(outBufs).toString('utf8'), outBytes, outKept: kept, err: Buffer.concat(errBufs).toString('utf8'), ms: Date.now() - started, cwd, timedOut, ...r });
    };
    let child;
    try { child = spawn(file, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: group, windowsHide: true }); } catch (error) { end({ code: null, signal: null, error }); return; }
    // Killed as a group: a CLI that starts a helper of its own does not leave it running.
    const kill = (sig) => { try { if (group) process.kill(-child.pid, sig); else child.kill(sig); } catch { try { child.kill(sig); } catch { /* gone */ } } };
    const timer = setTimeout(() => { timedOut = true; kill('SIGTERM'); hard = setTimeout(() => kill('SIGKILL'), 3000); }, timeoutMs);
    child.stdout.on('data', (b) => { outBytes += b.length; if (kept < OUT_MAX) { outBufs.push(b); kept += b.length; } });
    child.stderr.on('data', (b) => { if (errKept < ERR_MAX) { errBufs.push(b); errKept += b.length; } });
    child.on('error', (error) => end({ code: null, signal: null, error }));
    child.on('close', (code, signal) => end({ code, signal }));
  });
}

/**
 * @param o.settings  askSettings(dot.ask) (null: no tool — this returns null)
 * @param o.used      () → how many were asked today;  o.use: () → count one more (both the plugin's persisted day stats)
 * @param o.audit     the plugin's audit
 * @param o.env       the environment it runs with (default process.env; PATH extended with extraDirs)
 * → { name, perDay, images, left(), ask(question, image?) } — ask never throws: { status: 'answered', answer, name, left,
 *   truncated } | { status: 'failed', why, left }. `image`: { data, mediaType } of one picture, only when `images`
 *   (the command has {image}).
 */
export function createAsk({ settings, used, use, audit = () => {}, env = process.env, home = homedir() }) {
  if (!settings) return null;
  const { command, name, timeoutMs, perDay } = settings;
  const images = takesImage(command);
  let busy = false;
  const left = () => (perDay > 0 ? Math.max(0, perDay - used()) : null);
  const failed = (why, rec = {}) => { audit('ask', { ok: false, why: head(why, 200), ...rec }); return { status: 'failed', why, left: left() }; };
  async function ask(question, image) {
    const q = String(question ?? '').trim();
    if (!q) return failed('没写要问什么');
    if (image && !images) return failed(`${name} 这里问不了图（dot.ask.command 里没有 {image}）`, { question: head(q, 500) });
    if (image && !image.data?.length) return failed('那张图是空的', { question: head(q, 500) });
    if (busy) return failed(`上一个问题还在等 ${name} 回，等它回来再问`, { question: head(q, 500) });
    if (perDay > 0 && used() >= perDay) return failed(`今天的 ${perDay} 次已经问完了，明天再问`, { question: head(q, 500) });
    const file = resolveCommand(command[0], { env, home });
    if (!file) return failed(`找不到 ${command[0]}（没装，或者不在 PATH 和 ${extraDirs(home).join('、')} 里）`, { question: head(q, 500) });
    busy = true;
    let r;
    try {
      use();
      const text = prompt('dot.ask.frame', { question: q });
      const pic = image ? `image.${EXT[image.mediaType] ?? 'img'}` : '';
      r = await runOnce({ file, args: (cwd) => argsFor(command.slice(1), text, pic && join(cwd, pic)), files: pic ? [{ name: pic, data: image.data }] : [], timeoutMs, env: { ...env, PATH: searchPath(env, home).join(delimiter) } });
    } finally { busy = false; }
    const errLine = plainText(r.err).split('\n').find((l) => l.trim())?.trim() ?? '';
    const rec = { question: head(q, 500), ...(image ? { image: image.mediaType || 'yes' } : {}), ms: r.ms, code: r.code, ...(r.signal ? { signal: r.signal } : {}), ...(errLine ? { stderr: head(errLine, 200) } : {}) };
    if (r.error) return failed(`${name} 没能启动：${r.error.message}`, rec);
    if (r.timedOut) return failed(`等了 ${Math.round(timeoutMs / 1000)} 秒没回，停掉了`, rec);
    if (r.code !== 0) return failed(`${name} 出错退出了（${r.code === null ? `被 ${r.signal} 中止` : `退出码 ${r.code}`}）${errLine ? `：${head(errLine, 200)}` : ''}`, rec);
    const all = plainText(r.out);
    if (!all) return failed(`${name} 什么也没回`, rec);
    const truncated = all.length > ANSWER_MAX || r.outBytes > r.outKept;
    const answer = all.length > ANSWER_MAX ? `${head(all, ANSWER_MAX)}\n……（后面还有 ${all.length - ANSWER_MAX} 字没给）` : truncated ? `${all}\n……（后面还有，没读完）` : all;
    audit('ask', { ok: true, ...rec, chars: all.length, ...(truncated ? { truncated: true } : {}) });
    return { status: 'answered', answer, name, left: left(), truncated };
  }
  return { name, perDay, images, left, ask };
}
