// dsh-dot/trunk/own: what she spends on her own doing — the turns nobody asked for (a chance, the night, what her phone
// shows, a reminder she set in such a turn) and the hands handed over in them — in tokens a local day, against one
// number (dot.ownTokens; 0: not held). Past it, a hand is not handed over in such a turn and no chance comes until the
// next day. What he or anyone asks for is neither counted nor held. Kept in dsh-dot-trunk.json "own", written at the
// end of a turn and of a hand, not at every step.
import { prompt } from '../prompts.js';
import { dayOf } from './clock.js';

/** The tokens of one model call, from the host's usage: its total, or what went in and what came out. */
export const tokensOf = (u) => Math.max(0, Number(u?.totalTokens ?? (Number(u?.inputTokens ?? 0) + Number(u?.outputTokens ?? 0))) || 0);

export function createOwn({ limit, store, now, audit }) {
  const max = Number(limit) > 0 ? Number(limit) : 0;
  const kept = () => { const s = store.get('own'), day = dayOf(now()); return s?.day === day ? s : { day, tokens: 0 }; };
  let fresh = 0, told = '';
  const today = () => kept().tokens + fresh;
  const over = () => max > 0 && today() >= max;
  return {
    /** One model call of an own turn or of a hand handed over in one. */
    spent(usage) {
      fresh += tokensOf(usage);
      if (over() && told !== kept().day) { told = kept().day; audit('trunk-own-over', { tokens: today(), limit: max }); }
    },
    keep() { if (fresh) { const s = kept(); store.set('own', { day: s.day, tokens: s.tokens + fresh }); fresh = 0; } },
    over,
    /** Why a hand may not be handed over in an own turn now ('' when it may). */
    refusal: () => (over() ? prompt('dot.trunk.own.over', { used: today().toLocaleString('en-US'), limit: max.toLocaleString('en-US') }) : ''),
    status: () => `自己做事：今天用了 ${today().toLocaleString('en-US')} token${max ? ` / ${max.toLocaleString('en-US')}（dot.ownTokens；到了就不再自己交事给手，也不再有主动机会，第二天重新算）` : '（dot.ownTokens 是 0：不设上限）'}`,
  };
}
