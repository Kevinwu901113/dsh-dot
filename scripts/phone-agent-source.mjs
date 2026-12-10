// The fingerprint of the phone agent's sources (android/phone-agent/src, without the generated Version.java): each
// file's path from the repository root and its content, in path order, through sha256. The build writes it into the
// agent and into vendor/dsh-dot-phone.json; the test recomputes it to see that the shipped jar is of these sources.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SRC = join(ROOT, 'android', 'phone-agent', 'src');

function files(dir) {
  return readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? files(p) : [p]; });
}

export function agentSource() {
  const h = createHash('sha256');
  for (const p of files(SRC).filter((p) => p.endsWith('.java') && !p.endsWith('Version.java')).map((p) => relative(ROOT, p).split('\\').join('/')).sort()) {
    h.update(`${p}\n`);
    h.update(readFileSync(join(ROOT, p)));
    h.update('\n');
  }
  return h.digest('hex').slice(0, 16);
}

if (import.meta.url === `file://${process.argv[1]}`) console.log(agentSource());
