// dsh-dot/trunk/files: her folder (<home>/her). The host's file tools in her preset (dsh-tool-fs, applyPatch and
// readImage off) are kept to it: a read, write or edit whose `file_path` is not inside her folder — by where it really
// is, a link out of it counting as out — is refused. And her folder is kept in versions.
import { execFile } from 'node:child_process';
import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { MEMORY_FILE } from '../memory-box/index.js';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { prompt } from '../prompts.js';

/** The host's file tools in her preset. */
export const FILE_TOOLS = ['read', 'write', 'edit'];

// Only a complete entry name mentioned in this input can become visible.
// Segment boundaries permit unquoted names in continuous text. An embedded
// shorter name, a path component or part of a URL is not a separate address.
function namedEntries(words, entries) {
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'word' });
  const names = new Set();
  for (const text of words) {
    if (!text || text.length > 8192) return [];
    const bounds = new Set(Array.from(segmenter.segment(text), part => part.index));
    bounds.add(text.length);
    const hits = [];
    for (const { name } of entries) {
      if (!name || !text.includes(name)) continue;
      for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, at + name.length)) {
        const end = at + name.length;
        if (!bounds.has(at) || !bounds.has(end)) continue;
        // A name composed entirely of ordinary word characters cannot
        // establish a unique object boundary inside a longer phrase.
        if (/^[\p{L}\p{M}\p{N}]+$/u.test(name) &&
            /[\p{L}\p{M}\p{N}]/u.test((text[at - 1] ?? '') + (text[end] ?? ''))) continue;
        if (/[^ \t\r\n，。！？、；：]*[\\/:][^ \t\r\n，。！？、；：]*$/u.test(text.slice(0, at)) ||
            /^[^ \t\r\n，。！？、；：]*[\\/:]/u.test(text.slice(end)) ||
            /[.\-_]/u.test(text[at - 1] ?? '') || /[.\-_]/u.test(text[end] ?? '')) continue;
        hits.push({ name, at, end });
        if (hits.length > 64) return [];
      }
    }
    hits.sort((a, b) => a.at - b.at);
    for (const hit of hits) {
      if (!hits.some(other => other !== hit && hit.at < other.end && other.at < hit.end)) names.add(hit.name);
    }
  }
  return [...names];
}

// This metadata is not a read. Execution still uses the normal scoped
// file tool. No mutable directory listing is ever sent to the provider.
export async function namedFiles(fs, herDir, input, memory, signal) {
  if (!fs?.listDir || !fs?.lstat || !input?.words?.length) return [];
  if (memory?.dir && resolve(memory.dir) === resolve(herDir)) return [];
  try {
    if (!input.names) {
      const root = await fs.resolve('.', { cwd: herDir, signal });
      if (realpathSync(fs.processPath(root)) !== realpathSync(herDir)) return [];
      const entries = await fs.listDir(root, signal);
      input.names = namedEntries(input.words, entries);
    }
    const visible = [];
    for (const name of input.names) {
      if (name.startsWith('.') || name === MEMORY_FILE || /[\\/\x00-\x1f]/u.test(name)) continue;
      const path = join(herDir, name);
      if (memory?.file && resolve(memory.file) === resolve(path)) continue;
      const info = await fs.lstat(name, { cwd: herDir }, signal);
      if (info?.type !== 'file' || info.size > 2 * 1024 * 1024) continue;
      const stat = lstatSync(path);
      if (stat.isFile() && stat.nlink === 1 && stat.size === info.size &&
          realpathSync(path) === join(realpathSync(herDir), name)) visible.push({ file_path: name, bytes: info.size });
      if (visible.length > 8) return [];
    }
    return visible;
  } catch {
    return [];
  }
}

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
