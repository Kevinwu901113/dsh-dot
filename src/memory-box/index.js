// dot's memory box, level 0 of docs/MEMORY-PROTOCOL.md. A box is everything her memory is, behind the protocol's six
// calls and nothing else: this directory imports nothing of dot's, and dot imports only createMemory from it — so
// another box that answers the same calls can stand in its place.
// This one: one file (<dir>/记忆.md) that she writes herself with the host's write and edit, whole in her system prompt
// under its title, with a hard limit she sees and a write that would go past it refused (C1–C3). It is read when her
// conversation is opened, resumed or compacted — not at every step: it sits in the system prompt, and a change there
// re-sends everything after it (C4). What she writes into it meanwhile is in her conversation already (her call's result).
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const MEMORY_FILE = '记忆.md';
export const MEMORY_LIMIT = 3600;
const TEXTS = join(dirname(fileURLToPath(import.meta.url)), 'texts');
const count = (s) => [...String(s ?? '')].length;
const lf = (s) => String(s ?? '').replace(/\r\n?/g, '\n');
const real = (p) => { try { return realpathSync(p); } catch { return p; } };

/**
 * @param dir    the folder the box keeps her memory in (hers: she writes there with the host's file tools)
 * @param limit  the file's limit in characters (default 3600)
 * @param texts  a folder whose <name>.txt, when there, is used instead of the box's own texts/<name>.txt
 */
export function createMemory({ dir, limit: asked, texts } = {}) {
  /** One of the box's texts, `{key}` filled from vars. */
  const text = (name, vars = {}) => {
    const over = texts ? join(texts, `${name}.txt`) : '';
    return readFileSync(over && existsSync(over) ? over : join(TEXTS, `${name}.txt`), 'utf8').trim().replace(/\{(\w+)\}/g, (m, k) => (Object.hasOwn(vars, k) ? String(vars[k]) : m));
  };
  const file = join(dir, MEMORY_FILE), limit = Number(asked) > 0 ? Math.floor(Number(asked)) : MEMORY_LIMIT;
  const read = () => { try { return { text: readFileSync(file, 'utf8') }; } catch (err) { return err?.code === 'ENOENT' ? { text: '' } : { error: err }; } };
  let now = read();
  /** Is this call about her memory file? */
  const isFile = (path) => Boolean(path) && real(resolve(dir, String(path).replace(/^~(?=$|\/)/, homedir()))) === real(file);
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
    // 1 standing: her block, as it was when her conversation was last opened.
    blocks: (who = 'her') => (who !== 'her' ? [] : [{
      name: 'memory', owner: 'her', title: text('title'), limit, used: count(lf(now.text)),
      text: `${text('usage', { path: file })}\n\n${now.error ? text('unreadable') : now.text?.trim() || text('empty')}`,
    }]),
    // 2 tools: none of its own at this level — she writes the file with the host's.
    tools: () => ({}),
    // 3 check: a write that would take the file past the limit is refused, with the numbers; one that shrinks a file
    // already past it (the limit was lowered) is not. What cannot be told is let through.
    check({ who, tool, input }) {
      if (who !== 'her' || (tool !== 'write' && tool !== 'edit') || !isFile(input.file_path)) return null;
      let n = null, was = 0;
      try { was = count(lf(readFileSync(file, 'utf8'))); } catch { /* none yet */ }
      try { n = after(tool, input); } catch { return null; }
      if (n == null || n <= limit || n <= was) return null;
      const f = (x) => x.toLocaleString('en-US');
      return { refuse: text('full', { now: f(was), limit: f(limit), after: f(n) }) };
    },
    // 4 observe: nothing is kept of what happens — her conversation is the record (C13).
    observe() {},
    // 5 recall: nothing is added to a message (C8).
    recall: () => null,
    // 6 moment: the file is read again when her conversation is opened; in the quiet of the night, what she is asked
    // to look over in it before her conversation is folded (C15). Nothing more at beforeCompact: that turn was it.
    moment(name) {
      if (name === 'opened') now = read();
      if (name !== 'quiet') return undefined;
      const f = (x) => x.toLocaleString('en-US'), fresh = read();
      return fresh.error ? undefined : { text: text('quiet', { used: f(count(lf(fresh.text))), limit: f(limit) }) };
    },
    status: () => `记忆文件：${now.error ? `读不到（${now.error.message}）` : `${count(lf(now.text))}/${limit} 字`}（${file}）`,
  };
}
