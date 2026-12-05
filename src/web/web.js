// dsh-dot/web: looking things up is the host's own two tools (dsh-tool-web: web_search, web_fetch, in each hands
// preset that has the web); they run where the host runs them and are not rebuilt here. What this package adds is
// what a call of theirs lands on (src/lands.js), for whoever holds her hands' calls back: the query, the address.
import { fill, table } from '../prompts.js';
import { registerLands } from '../lands.js';

export const name = 'dot-web';
export const WEB_TOOLS = ['web_search', 'web_fetch'];

const said = (key, vars) => fill(table('web.said')[key] ?? key, vars, 'web.said');

/** What one call of a web tool lands on, as one line of facts; null for a tool that is not one. */
export function webLands(tool, a = {}) {
  if (tool === 'web_search') {
    const queries = [].concat(a.queries ?? a.query ?? []).map((q) => String(q).trim()).filter(Boolean);
    return said('lands.search', { queries: queries.join(' / ') });
  }
  if (tool === 'web_fetch') return said('lands.fetch', { url: String(a.url ?? '').trim() });
  return null;
}

export function apply(ctx) {
  ctx.effect(() => {
    const offs = WEB_TOOLS.map((n) => registerLands(n, async (input) => webLands(n, input)));
    return () => { for (const f of offs) f(); };
  }, 'dsh-dot/web: what its calls land on');
}
