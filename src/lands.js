// dsh-dot/lands: what a call would land on, said by the tool package that knows. A package registers, per tool name,
// a function (input) → Promise<one line of plain text | null>: where this call lands (on her phone: the app in front,
// the element a tap or typing resolves to, the app or link being opened; for the shell, its command) and never what the
// model writes there; null for a call that only reads or waits. The valve (trunk/gate.js) reads that line next to the
// call's input and knows no tool of its own. A tool with no function here is judged on its input alone.

const said = new Map(); // tool name → (input) => Promise<string | null>
const hers = new Set(); // names of tools registered for every session that are hers to call in her own conversation too

/** Register `fn` for `tool`; → a function that takes it off again (only if it is still this one). */
export function registerLands(tool, fn) {
  said.set(tool, fn);
  return () => { if (said.get(tool) === fn) said.delete(tool); };
}

// A name ending in `*` is registered for every tool whose name starts with what is before it (a server's tools, whose
// names are only known once it is mounted).
const under = (names, tool) => { for (const n of names) if (n.endsWith('*') && tool.startsWith(n.slice(0, -1))) return n; return undefined; };
const keyOf = (tool) => (said.has(tool) ? tool : under(said.keys(), String(tool ?? '')));

/** Has `tool` a function that says what it lands on? */
export const hasLands = (tool) => keyOf(tool) !== undefined;

/** The line for one call: null when `tool` has none or its function gave none. Its errors are the caller's. */
export async function lands(tool, input) {
  const fn = said.get(keyOf(tool));
  if (!fn) return null;
  const line = await fn(input && typeof input === 'object' ? input : {});
  return typeof line === 'string' && line.trim() ? line.trim() : null;
}

/**
 * Say that `tool` (one a package registers for every session) is hers to call in her own conversation as well: the
 * trunk hides every global tool from her but these. → a function that takes it back.
 */
export function registerHers(tool) { hers.add(tool); return () => hers.delete(tool); }
/** Is `tool` one a package said is hers? */
export const isHers = (tool) => hers.has(tool) || under(hers, String(tool ?? '')) !== undefined;
