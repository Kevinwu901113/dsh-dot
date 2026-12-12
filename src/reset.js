// Reset her, in levels. Nothing is deleted: what a level covers is moved into
// $DSH_HOME/dsh-dot-resets/<time>/ — outside her home, so she cannot read her old memory back — and
// moving it back undoes it. Her persona, her folder, her conversation, the settings file and what is
// installed on her phone and computer are never touched (the phone has its own rebuild).
//
// A reset is not done while dsh runs: the memory box keeps its state in RAM and would
// write it straight back. The dot page schedules it ($DSH_HOME/dsh-dot-reset.json); it is carried out
// at the next start of dsh, by whichever component is applied first, before any of them reads its
// files (runPendingReset at the top of each apply). "Next start" is enforced: a request made in this
// process is never carried out by this process (a component re-applied while the others are alive
// would otherwise run it under them), and one process carries out at most one.
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { dshHome } from './settings.js';

// When this process started, and whether it has carried a reset out — kept on the process, not on this module,
// so a host that loads the plugin again (a second copy of the module) still sees one process.
const PROCESS_STARTED_AT = Date.now() - Math.round(process.uptime() * 1000);
const RAN = Symbol.for('dsh-dot.reset.ran');

/** A note left in main's data folder by a reset: memory does not read the old conversation back in (backfill), and main's box is the one in use. */
export const NO_BACKFILL = 'no-backfill';

/** The levels, each including the ones before it. */
export const RESET_LEVELS = [
  { id: 'memory', name: '只清记忆', what: '<home>/memory：聊天记录、关于你和她自己的笔记、没了的事、认识的人、日记、事实条、召回索引（不换对话：她当前对话的上下文里还留着旧聊天）' },
  { id: 'all', name: '记忆 + 表情包和日志', what: '存下的表情包（手机相册里同步过去的那些也会被清掉）、三份运行日志' },
];
/**
 * The levels as the page shows them, for the memory box in use (dot.memory.box as the trunk resolved it): 只清记忆
 * covers that box's data — main's folder, or the simple box's one file; a box of his own (a module path) keeps its data
 * where it keeps it, and the level says so rather than move what it does not know.
 */
export function resetLevels(box = 'main', data = '') {
  if (box === 'main') return data ? [{ ...RESET_LEVELS[0], what: RESET_LEVELS[0].what.replace('<home>/memory', data) }, ...RESET_LEVELS.slice(1)] : RESET_LEVELS;
  const what = box === 'simple'
    ? '<home>/her/记忆.md：她自己写的那份记忆（她文件夹里别的不动；不换对话：她当前对话的上下文里还留着旧聊天）'
    : `记忆盒子是 ${box}：它的数据在它自己存的地方，这里不动，要清自己去清（不换对话）`;
  return [{ ...RESET_LEVELS[0], what }, ...RESET_LEVELS.slice(1)];
}
const rank = (id) => RESET_LEVELS.findIndex((l) => l.id === id);
const markerPath = () => join(dshHome(), 'dsh-dot-reset.json');
const lastPath = () => join(dshHome(), 'dsh-dot-reset.last.json');
const readJson = (file) => { try { return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null; } catch { return null; } };
/** Where the backups go: next to dsh's own state, not in her home. */
export const resetsDir = () => join(dshHome(), 'dsh-dot-resets');

/** The reset waiting for the next start ({ level, home, requestedAt }), or null. */
export const pendingReset = () => { const p = readJson(markerPath()); return p && rank(p.level) >= 0 ? p : null; };
/** The last reset carried out ({ level, at, backup, moved, error? }), or null. */
export const lastReset = () => readJson(lastPath());
/** Schedule a reset of `level` for the next start. `home` is her home as the running dot sees it, `box` the memory box in
 *  use, `data` main's data folder (when it is not <home>/memory). */
export function scheduleReset(level, home, box, data) {
  if (rank(level) < 0) throw new Error(`unknown reset level "${level}"`);
  mkdirSync(dshHome(), { recursive: true });
  const p = { level, home: home || process.env.DSH_DOT_HOME || join(homedir(), 'dot'), ...(box ? { box: String(box) } : {}), ...(data ? { data: String(data) } : {}), requestedAt: new Date().toISOString() };
  writeFileSync(markerPath(), `${JSON.stringify(p, null, 2)}\n`);
  return p;
}
/** Drop a scheduled reset. True when there was one. */
export function cancelReset() { const had = existsSync(markerPath()); rmSync(markerPath(), { force: true }); return had; }

/**
 * Carry out the scheduled reset, if any. Call first thing in a component's apply.
 * @param {number} [opts.startedAt] - when this process started (tests pass their own).
 * @returns the record written to dsh-dot-reset.last.json, or null when nothing was carried out.
 */
export function runPendingReset({ logger, now = new Date(), startedAt = PROCESS_STARTED_AT, again = false } = {}) {
  const p = pendingReset();
  if (!p) { if (existsSync(markerPath())) rmSync(markerPath(), { force: true }); return null; }
  // Scheduled by this very process, or this process already carried one out: the others are alive. Leave it for the next start.
  const asked = Date.parse(p.requestedAt); // a marker without a readable time (written by hand) is taken as an old one
  if ((Number.isFinite(asked) && asked >= startedAt) || (globalThis[RAN] && !again)) return null;
  globalThis[RAN] = true;
  const r = rank(p.level), dsh = dshHome(), home = p.home;
  const backup = join(resetsDir(), now.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-'));
  const moved = [], undo = [];
  const mv = (from, to) => {
    if (!existsSync(from)) return;
    mkdirSync(dirname(to), { recursive: true });
    try { renameSync(from, to); undo.push(() => { mkdirSync(dirname(from), { recursive: true }); renameSync(to, from); }); } catch (err) {
      if (err.code !== 'EXDEV') throw err; // another volume: copy, then remove
      cpSync(from, to, { recursive: true });
      // Registered before the removal: one that stops half-way (a file in use) leaves a partial source, and putting
      // back means clearing what is left of it and copying the whole backup over.
      undo.push(() => { rmSync(from, { recursive: true, force: true }); mkdirSync(dirname(from), { recursive: true }); cpSync(to, from, { recursive: true }); rmSync(to, { recursive: true, force: true }); });
      rmSync(from, { recursive: true, force: true });
    }
    moved.push(from);
  };
  const box = p.box || 'main'; // a marker from before 1.1.1 names none: main's, as it was
  const record = { level: p.level, at: now.toISOString(), requestedAt: p.requestedAt, home, box, backup, moved };
  try {
    if (box === 'main') {
      const data = p.data || join(home, 'memory');
      mv(data, join(backup, 'memory'));
      // Her memory starts empty on purpose: the old conversation is not read back into it; the note also says main's box
      // is the one in use here (an unnamed box stays main after this, the trunk reads it).
      undo.push(() => rmSync(data, { recursive: true, force: true })); // before it is made: put back even if making it fails
      mkdirSync(data, { recursive: true });
      writeFileSync(join(data, NO_BACKFILL), `${record.at} reset (${p.level})\n`);
    } else if (box === 'simple') mv(join(home, 'her', '记忆.md'), join(backup, 'her', '记忆.md'));
    // A box of his own: its data is where it keeps it — not moved here (resetLevels says so on the page).
    if (r >= rank('all')) {
      mv(join(dsh, 'stickers'), join(backup, 'stickers'));
      mv(join(dsh, 'dsh-qq-stickers.json'), join(backup, 'dsh-qq-stickers.json'));
      for (const log of ['dsh-computer-audit.jsonl', 'dsh-phone-audit.jsonl', 'dsh-qq-audit.jsonl']) for (const f of [log, `${log}.1`]) mv(join(dsh, f), join(backup, 'logs', f));
    }
    logger?.info?.(`reset (${p.level}): ${moved.length} item(s) moved to ${backup}`);
  } catch (err) {
    // Half a reset is worse than none: put back what was moved.
    record.error = err.message;
    let restored = 0;
    for (const back of undo.reverse()) { try { back(); restored++; } catch (error) { void error; } }
    record.rolledBack = restored === undo.length;
    logger?.warn?.(`reset (${p.level}) failed: ${err.message} — ${record.rolledBack ? 'everything was put back' : `could not put everything back; see ${backup}`}`);
  } finally {
    // One attempt per request: a reset that failed is reported on the page, not retried at every start.
    rmSync(markerPath(), { force: true });
    try { writeFileSync(lastPath(), `${JSON.stringify(record, null, 2)}\n`); } catch (error) { void error; }
  }
  return record;
}
