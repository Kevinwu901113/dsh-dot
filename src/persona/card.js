// dsh-dot/persona: her card. One Markdown file, <home>/persona.md: who she is, the people and places around her, how
// she talks, what talking looks like. It is his and fixed: nothing here rewrites it; the trunk puts it in her system
// prompt as it is (src/trunk/index.js herBlocks).
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const CARD_FILE = 'persona.md';

/** <home>/persona.md, or '' when there is none (or it is empty). */
export function readCard(home) {
  const file = join(home, CARD_FILE);
  try { return statSync(file).isFile() ? readFileSync(file, 'utf8').replace(/^﻿/, '').replace(/\r\n/g, '\n').trim() : ''; } catch { return ''; }
}
