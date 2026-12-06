import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readCard } from '../src/persona/card.js';

test('readCard: <home>/persona.md as he wrote it; none is empty', () => {
  const home = mkdtempSync(join(tmpdir(), 'persona-'));
  writeFileSync(join(home, 'persona.md'), '# 我自己写的\n');
  assert.equal(readCard(home), '# 我自己写的');
  assert.equal(readCard(mkdtempSync(join(tmpdir(), 'persona-'))), '');
});
