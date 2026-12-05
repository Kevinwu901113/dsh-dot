// dsh-dot/web: looking things up is the host's own two tools (dsh-tool-web: web_search, web_fetch, in the hands
// preset); they run where the host runs them and are not rebuilt here. What this package adds is what a call of theirs
// lands on (src/lands.js), for the valve: nothing — a search or a page fetched to read lands nowhere. Only a money link
// in the input is refused, as for any call.
import { registerLands } from '../lands.js';

export const name = 'dot-web';
export const WEB_TOOLS = ['web_search', 'web_fetch'];

export function apply(ctx) {
  ctx.effect(() => {
    const offs = WEB_TOOLS.map((n) => registerLands(n, async () => null));
    return () => { for (const f of offs) f(); };
  }, 'dsh-dot/web: what its calls land on');
}
