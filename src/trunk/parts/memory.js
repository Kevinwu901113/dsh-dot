// dsh-dot/trunk/parts/memory: her memory, level 0 of docs/MEMORY-PROTOCOL.md — one file in her own folder
// (<home>/her/记忆.md) that she writes herself with the host's file tools (her folder's part), whole in her system
// prompt under its title, with a hard limit she sees (the core adds the use of it to the title) and a write that would go past it refused (C1–C3). It is read when her conversation is
// opened, resumed or compacted — not at every step: it sits in the system prompt, and a change there re-sends everything
// after it (C4). What she writes into it meanwhile is in her conversation already (her own call's result).
import { readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { prompt } from '../../prompts.js';

export const MEMORY_FILE = '记忆.md';
export const MEMORY_LIMIT = 3600;
const count = (s) => [...String(s ?? '')].length;
const lf = (s) => String(s ?? '').replace(/\r\n?/g, '\n');
const real = (p) => { try { return realpathSync(p); } catch { return p; } };
export const memorySettings = (m) => ({ limit: Number(m?.limit) > 0 ? Math.floor(Number(m.limit)) : MEMORY_LIMIT });

export function memoryPart({ herDir, settings }) {
  const file = join(herDir, MEMORY_FILE), { limit } = memorySettings(settings);
  const read = () => { try { return { text: readFileSync(file, 'utf8') }; } catch (err) { return err?.code === 'ENOENT' ? { text: '' } : { error: err }; } };
  let now = read();
  /** Is this call about her memory file? */
  const isFile = (path) => Boolean(path) && real(resolve(herDir, String(path).replace(/^~(?=$|\/)/, homedir()))) === real(file);
  /** How long the file would be after this write or edit (null: cannot be told — the host will say what is wrong). */
  function after(tool, input) {
    if (tool === 'write') return typeof input.content === 'string' ? count(lf(input.content)) : null;
    const was = lf(readFileSync(file, 'utf8')), from = lf(input.old_string), to = lf(input.new_string ?? '');
    const n = from ? was.split(from).length - 1 : 0;
    if (!n || (n > 1 && input.replace_all !== true)) return null;
    return count(input.replace_all === true ? was.split(from).join(to) : was.replace(from, () => to));
  }
  return {
    name: 'memory', file,
    blocks: (who = 'her') => {
      if (who !== 'her') return [];
      const usage = prompt('dot.trunk.memory.usage', { path: file }).trim(), mem = now.text?.trim() ?? '';
      return [{ name: 'memory', owner: 'her', title: prompt('dot.trunk.memory.title').trim(), limit, used: count(lf(now.text)), text: `${usage}\n\n${now.error ? prompt('dot.trunk.memory.unreadable').trim() : mem || prompt('dot.trunk.memory.empty').trim()}` }];
    },
    // A write that would take the file past the limit is refused, with the numbers; one that shrinks a file already
    // past it (the limit was lowered) is not. What cannot be told is let through.
    check({ who, tool, input }) {
      if (who !== 'her' || (tool !== 'write' && tool !== 'edit') || !isFile(input.file_path)) return null;
      let n = null, was = 0;
      try { was = count(lf(readFileSync(file, 'utf8'))); } catch { /* none yet */ }
      try { n = after(tool, input); } catch { return null; }
      if (n == null || n <= limit || n <= was) return null;
      const f = (x) => x.toLocaleString('en-US');
      return { refuse: prompt('dot.trunk.memory.full', { now: f(was), limit: f(limit), after: f(n) }) };
    },
    recall: () => null, // level 0: nothing is added to a message (C8)
    moment(name) { if (name === 'opened') now = read(); },
    status: () => `记忆文件：${now.error ? `读不到（${now.error.message}）` : `${count(lf(now.text))}/${limit} 字`}（${file}）`,
  };
}
