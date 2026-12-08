// dsh-dot/trunk/record: what her hands did, where she can read it. The audit log is outside her folder; once a night
// the last day of it — each hand: what it was handed, where from, every step, what failed, how it ended, what it cost —
// is copied into her folder as 记录/<day>.md (the last seven kept). And her folder is kept in versions (git, when this
// machine has it; 记录/ left out), so what she changed in a night can be seen, compared and taken back.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { head, oneLine } from '../cut.js';
import { table } from '../prompts.js';
import { setAt, stampOf } from './text.js';
import { dayOf } from './clock.js';

export const RECORD_DIR = '记录', RECORD_KEEP = 7;
const DAY = 24 * 60 * 60_000;
const rowsOf = (file) => {
  const out = [];
  for (const f of [`${file}.1`, file]) {
    if (!existsSync(f)) continue;
    for (const line of readFileSync(f, 'utf8').split('\n')) { if (line) { try { out.push(JSON.parse(line)); } catch { /* a line less */ } } }
  }
  return out;
};

/**
 * Her hands between `since` and `until` (ms), from audit rows: → [{ id, at, task, from, steps: [{ at, tool, args, ok,
 * error }], failed, stop, tokens }] — a hand by its trunk-hand-started row, its steps its trunk-hand-step rows, its end
 * the trunk-result row.
 */
export function handsOf(rows, { since = 0, until = Infinity } = {}) {
  const hands = new Map();
  for (const r of rows) {
    const at = Date.parse(r?.ts ?? '');
    if (!(at >= since && at < until)) continue;
    if (r.kind === 'dot' && r.event === 'trunk-hand-started') hands.set(r.session, { id: r.session, at, task: r.task ?? '', from: { to: r.to, own: r.own }, steps: [], failed: 0, stop: '', tokens: 0 });
    else if (r.kind === 'dot' && r.event === 'trunk-result' && hands.has(r.hand)) Object.assign(hands.get(r.hand), { stop: r.stop ?? '', tokens: r.tokens ?? 0 });
    else if (r.kind === 'dot' && r.event === 'trunk-hand-step' && hands.has(r.hand)) { const h = hands.get(r.hand); h.steps.push({ at, tool: r.tool, args: r.args, ok: r.ok !== false, error: r.error }); if (r.ok === false) h.failed++; }
  }
  return [...hands.values()];
}

/** One step's input in a line: what the hand said it was doing (a `description`, when the tool has one) before the rest. */
function stepText(args) {
  const raw = String(args ?? '');
  let said = '', rest = raw;
  try { const a = JSON.parse(raw); if (a && typeof a.description === 'string' && a.description.trim()) { const { description, ...others } = a; said = `${oneLine(description)}：`; rest = JSON.stringify(others); } } catch { /* cut short in the log, or not JSON: as it is */ }
  return `${said}${head(oneLine(rest), 160)}`;
}

/** The record as she reads it (the words: dot.trunk.record). */
export function recordText(hands, { day, owner = '', maxSteps = 80 } = {}) {
  const w = (vars) => table('dot.trunk.record', vars);
  const clock = (ms) => stampOf(ms).split(' ').pop();
  const out = [w({ day }).title, w({}).note];
  if (!hands.length) out.push('', w({}).none);
  else { const sum = (f) => hands.reduce((n, h) => n + f(h), 0); out.push('', w({ hands: hands.length, steps: sum((h) => h.steps.length), failed: sum((h) => h.failed), tokens: sum((h) => Number(h.tokens || 0)).toLocaleString('en-US') }).total); }
  for (const h of hands) {
    const hows = table('dot.trunk.result.how', { stop: h.stop }), how = h.stop ? (Object.hasOwn(hows, h.stop) ? hows[h.stop] : hows.other) : w({}).running;
    out.push('', w({ at: clock(h.at), task: oneLine(h.task) || w({}).untold, where: setAt(h.from, owner), how, steps: h.steps.length, failed: h.failed, tokens: Number(h.tokens || 0).toLocaleString('en-US') }).hand);
    const shown = h.steps.length > maxSteps ? [...h.steps.slice(0, maxSteps / 2), null, ...h.steps.slice(-maxSteps / 2)] : h.steps;
    for (const s of shown) out.push(s ? `- ${clock(s.at)} ${s.tool} ${stepText(s.args)} ${s.ok ? '✓' : `✗ ${head(oneLine(String(s.error ?? '')), 160)}`}` : w({ n: h.steps.length - maxSteps }).skipped);
  }
  return `${out.join('\n')}\n`;
}

/** Write the last day's record into `dir`/记录 and drop the old ones. → { name, hands, steps, failed, tokens } */
export function writeRecord({ files, dir, now, owner = '' }) {
  const hands = handsOf(files.flatMap(rowsOf), { since: now - DAY, until: now }), name = `${dayOf(now)}.md`, at = join(dir, RECORD_DIR);
  mkdirSync(at, { recursive: true });
  writeFileSync(join(at, name), recordText(hands, { day: dayOf(now), owner }));
  const old = readdirSync(at).filter((f) => f.endsWith('.md')).map((f) => ({ f, t: Date.parse(f.slice(0, -3).replace(/-(\d)(?!\d)/g, '-0$1')) })).sort((a, b) => b.t - a.t).slice(RECORD_KEEP);
  for (const o of old) rmSync(join(at, o.f), { force: true });
  const sum = (k) => hands.reduce((n, h) => n + (typeof h[k] === 'number' ? h[k] : h[k].length), 0);
  return { name, hands: hands.length, steps: sum('steps'), failed: sum('failed'), tokens: sum('tokens') };
}

/** One more version of her folder, named `label`. → { ok, changed } | { ok: false, why } (no git here: said, not an error). */
export function version(dir, label, run = spawnSync) {
  const git = (...a) => run('git', ['-C', dir, '-c', 'user.name=dot', '-c', 'user.email=dot@localhost', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8', timeout: 30_000 });
  const bad = (r) => (r.error ? r.error.message : r.status ? head(oneLine(String(r.stderr || r.stdout || `git exited ${r.status}`)), 200) : '');
  if (!existsSync(join(dir, '.git'))) {
    const made = git('init', '-q');
    if (bad(made)) return { ok: false, why: bad(made) };
    mkdirSync(join(dir, '.git', 'info'), { recursive: true });
    writeFileSync(join(dir, '.git', 'info', 'exclude'), `${RECORD_DIR}/\n`);
  }
  const added = git('add', '-A');
  if (bad(added)) return { ok: false, why: bad(added) };
  if (git('diff', '--cached', '--quiet').status === 0) return { ok: true, changed: false };
  const done = git('commit', '-q', '-m', label);
  return bad(done) ? { ok: false, why: bad(done) } : { ok: true, changed: true };
}
