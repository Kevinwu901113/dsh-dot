import { test } from 'node:test';
import assert from 'node:assert/strict';

test('cut: a text is never cut in the middle of a character', async () => {
  const { head, tail } = await import('../src/cut.js');
  const s = '真废啊🤣好';
  assert.equal(head(s, 4), '真废啊', 'half an emoji is dropped, not sent');
  assert.equal(head(s, 5), '真废啊🤣');
  assert.equal(tail(s, 2), '好');
  assert.equal(tail(s, 3), '🤣好');
});
