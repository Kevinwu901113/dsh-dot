// The memory box stands alone: it imports nothing of dot's, and answers the protocol's six calls (docs/MEMORY-PROTOCOL.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMemory, MEMORY_FILE } from '../src/memory-box/index.js';

test('memory box: nothing in it imports from outside its own directory', () => {
  const dir = new URL('../src/memory-box/', import.meta.url);
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.js'))) {
    const from = [...readFileSync(new URL(f, dir), 'utf8').matchAll(/from\s+'([^']+)'/g)].map((m) => m[1]);
    assert.deepEqual(from.filter((x) => !x.startsWith('node:') && !x.startsWith('./')), [], f);
  }
});

test('memory box: the six calls, with no host and no dot around it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-box-')), file = join(dir, MEMORY_FILE);
  const m = createMemory({ dir, limit: 10 });
  for (const call of ['blocks', 'tools', 'check', 'observe', 'recall', 'moment']) assert.equal(typeof m[call], 'function', call);
  const [b] = m.blocks('her');
  assert.deepEqual([b.owner, b.limit, b.used, b.title], ['her', 10, 0, '你的记忆']);
  assert.match(b.text, /（还是空的）$/);
  assert.deepEqual(m.blocks('hand'), [], 'hers alone');
  assert.deepEqual(m.tools(), {});
  assert.equal(m.check({ who: 'her', tool: 'write', input: { file_path: file, content: '短' } }), null);
  assert.match(m.check({ who: 'her', tool: 'write', input: { file_path: file, content: 'x'.repeat(11) } }).refuse, /上限 10 字，这次写完会是 11 字/);
  assert.equal(m.check({ who: 'hand', tool: 'write', input: { file_path: file, content: 'x'.repeat(11) } }), null, 'not her: not this box\'s to refuse');
  writeFileSync(file, '一二三');
  assert.equal(m.blocks('her')[0].used, 0, 'as it was when her conversation was opened');
  assert.equal(m.observe({ kind: 'message', text: '在吗' }), undefined);
  assert.equal(m.recall({ kind: 'message', text: '在吗' }), null);
  m.moment('opened', { how: 'resume' });
  assert.equal(m.blocks('her')[0].used, 3);
  assert.match(m.check({ who: 'her', tool: 'edit', input: { file_path: file, old_string: '二', new_string: 'x'.repeat(9) } }).refuse, /现在 3 字/);
});

test('memory box: a text of his in the texts folder is used instead of the box\'s own', () => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-box-')), texts = mkdtempSync(join(tmpdir(), 'memory-box-texts-'));
  writeFileSync(join(texts, 'empty.txt'), '（什么都还没记）\n');
  const [b] = createMemory({ dir, texts }).blocks('her');
  assert.match(b.text, /（什么都还没记）$/);
  assert.equal(b.title, '你的记忆', 'the others stay the box\'s');
});

test('memory box: dot.memory.box names another box, which stands in the built-in one\'s place; one that cannot be loaded leaves the built-in', async () => {
  const { loadMemoryBox } = await import('../src/trunk/index.js');
  const home = mkdtempSync(join(tmpdir(), 'dot-home-'));
  writeFileSync(join(home, 'box.mjs'), "export const createMemory = ({ dir, limit }) => ({ name: 'memory', blocks: () => [{ name: 'memory', owner: 'her', title: '别的盒子', limit, text: dir }] });\n");
  const made = await loadMemoryBox({ home, memory: { box: 'box.mjs' } });
  assert.equal(made({ dir: '/x', limit: 5 }).blocks()[0].title, '别的盒子');
  const warned = [];
  assert.equal(await loadMemoryBox({ home, memory: { box: 'none.mjs' } }, { warn: (m) => warned.push(m) }), null);
  assert.match(warned[0], /none\.mjs.*using the simple one/);
  assert.equal(await loadMemoryBox({ home, memory: { limit: 10, box: 'simple' } }), null);
  const main = await loadMemoryBox({ home, memory: { limit: 10 } });
  assert.equal(main, (await import('../src/memory-main/index.js')).createMemory, 'the default is main\'s memory system');
});

test('a box given no key of its own gets the host\'s model: the selector\'s model, the box\'s effort when the model offers it, text and usage read from the stream; no model to ask is thrown', async () => {
  const { hostModel } = await import('../src/trunk/model.js');
  const asked = [];
  const llm = {
    resolveCallConfig: async (c) => { if (c.reasoningEffort === 'high') { const e = new Error('no'); e.code = 'UNSUPPORTED_REASONING_EFFORT'; throw e; } },
    async* stream(o) { asked.push(o); yield { type: 'text-delta', text: '好' }; yield { type: 'text-delta', text: '的' }; yield { type: 'usage', usage: { inputTokens: 5, cacheReadTokens: 95, outputTokens: 2 } }; yield { type: 'finish', reason: { kind: o.maxTokens === 1 ? 'max-tokens' : 'stop' } }; },
  };
  const ctx = { get: (n) => (n === 'llm' ? llm : n === 'agentDefaultModel' ? { currentSelection: () => ({ provider: 'p', model: 'm', reasoningEffort: 'low' }) } : undefined) };
  const ask = hostModel(ctx, {});
  assert.deepEqual(await ask({ text: '在吗', foreground: true, maxTokens: 64 }), { text: '好的', truncated: false, usage: { in: 100, cached: 95, out: 2 } });
  assert.deepEqual(asked[0], { provider: 'p', model: 'm', reasoningEffort: 'none', maxTokens: 64, messages: [{ role: 'user', content: [{ type: 'text', text: '在吗' }] }] });
  assert.equal((await ask({ text: 'x', maxTokens: 1 })).truncated, true);
  assert.equal(asked[1].reasoningEffort, 'low', 'an effort the model does not offer is not sent: the selector\'s stays');
  await assert.rejects(hostModel({ get: () => undefined }, {})({ text: 'x' }), /no model to ask/);
});
