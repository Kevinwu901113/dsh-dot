// dsh-dot/trunk/parts/memory: her memory, level 0 of docs/MEMORY-PROTOCOL.md — one file in her own folder
// (<home>/her/记忆.md) that she writes herself with the host's file tools, whole in her system prompt. It is read when
// her conversation is opened, resumed or compacted — not at every step: it sits in the system prompt, and a change
// there re-sends everything after it. What she writes into it meanwhile is in her conversation already (her own call).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { prompt } from '../../prompts.js';

export const MEMORY_FILE = '记忆.md';

export function memoryPart({ herDir }) {
  const file = join(herDir, MEMORY_FILE);
  const read = () => { try { return readFileSync(file, 'utf8'); } catch { return ''; } };
  let text = read();
  return {
    name: 'memory', file,
    blocks: (who = 'her') => (who === 'her' ? [{ name: 'memory', owner: 'her', limit: null, text: `${prompt('dot.trunk.memory', { path: file }).trim()}\n${text.trim() || '（还是空的）'}` }] : []),
    tools: () => ({ host: ['read', 'write', 'edit'], paths: [herDir] }),
    moment(name) { if (name === 'opened') text = read(); },
    status: () => `记忆文件：${text.trim() ? `${text.length} 字` : '空'}（${file}）`,
  };
}
