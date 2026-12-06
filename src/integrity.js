// dsh-dot/integrity: are the plugin's prompt files on disk still the ones this process started from?
// The code is read once, when dsh starts; the prompt files are read from disk every time they are used. When the
// files are replaced under a running dsh (an install, an update, a restore of another version), the code that runs
// names prompts the disk no longer has (11-22: 0.25.0 running over a disk put back to 0.23.2 — "unknown prompt:
// phone.hers"). What was here at the start is kept, so a file gone since is said as that (prompts.js raw).
import { readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const promptsOnDisk = () => { try { return readdirSync(join(ROOT, 'src', 'prompts')).filter((f) => f.endsWith('.txt')).map((f) => f.slice(0, -4)); } catch { return []; } };

/** What was on disk when this process loaded the plugin: its prompt files. */
export const LOADED = Object.freeze({ prompts: new Set(promptsOnDisk()) });
