// dsh-dot/trunk/files: her folder (<home>/her). The host's file tools in her preset (dsh-tool-fs, applyPatch and
// readImage off) are kept to it: a read, write or edit whose `file_path` is not inside her folder — by where it really
// is, a link out of it counting as out — is refused. And her folder is kept in versions.
import { execFile } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { prompt } from '../prompts.js';

/** The host's file tools in her preset. */
export const FILE_TOOLS = ['read', 'write', 'edit'];

/** Where `p` really is (the longest existing part resolved through its links), so a link out of her folder is seen as out. */
function realOf(p) {
  let at = p, rest = '';
  for (;;) {
    try { return join(realpathSync(at), rest); } catch { /* up one */ }
    const up = dirname(at);
    if (up === at) return p;
    rest = join(at.slice(up.length + 1), rest); at = up;
  }
}

/** Why her read, write or edit may not run ('' when it may): its `file_path` (relative to her folder, `~` his home) is not inside her folder. */
export function pathRefusal(herDir, tool, input) {
  if (!FILE_TOOLS.includes(tool)) return '';
  const path = String(input.file_path ?? ''), p = realOf(resolve(herDir, path.replace(/^~(?=$|\/)/, homedir()))), mine = realOf(herDir);
  return p === mine || p.startsWith(`${mine}/`) ? '' : prompt('dot.trunk.refused.path', { path, dir: herDir });
}

const git = (args) => new Promise((ok) => { execFile('git', args, { timeout: 30_000 }, (error, stdout, stderr) => ok(error && typeof error.code !== 'number' ? { error } : { status: error ? error.code : 0, stdout, stderr })); });
/**
 * One more version of her folder, named `label` (git, when this machine has it): what she changed can be seen and
 * taken back. Not waited for on the event loop. → { ok, changed } | { ok: false, why } (no git here: said, not thrown).
 */
export async function version(dir, label, run = git) {
  const g = (...a) => run(['-C', dir, '-c', 'user.name=dot', '-c', 'user.email=dot@localhost', '-c', 'commit.gpgsign=false', ...a]);
  const bad = (r) => (r.error ? String(r.error.message ?? r.error) : r.status ? String(r.stderr || r.stdout || `git exited ${r.status}`).replace(/\s+/g, ' ').trim().slice(0, 200) : '');
  if (!existsSync(join(dir, '.git'))) { const made = await g('init', '-q'); if (bad(made)) return { ok: false, why: bad(made) }; }
  const added = await g('add', '-A');
  if (bad(added)) return { ok: false, why: bad(added) };
  if ((await g('diff', '--cached', '--quiet')).status === 0) return { ok: true, changed: false };
  const done = await g('commit', '-q', '-m', label);
  return bad(done) ? { ok: false, why: bad(done) } : { ok: true, changed: true };
}
