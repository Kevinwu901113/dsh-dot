// dsh-dot/trunk/files: her folder (<home>/her). The host's file tools in her preset (dsh-tool-fs, applyPatch and
// readImage off) are kept to it: a read, write or edit whose `file_path` is not inside her folder — by where it really
// is, a link out of it counting as out — is refused.
import { realpathSync } from 'node:fs';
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
