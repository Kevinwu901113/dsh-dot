// dsh-dot/things: what the book of things (ledger.js) holds, read for whoever needs it (taken out of core.js as it
// was). Holds no state of its own: every answer is read from the ledger (and consent) when it is asked.
import { ago } from '../clock.js';
import { head } from '../cut.js';
import { prompt } from '../prompts.js';
import { conversationTitle, voiceHow } from './text.js';
import { unitsOf } from '../price.js';

/**
 * One thing's cost in 折算 token (src/price.js): what its calls were charged, one by one. An entry from before they
 * were (no `units`) is counted from its tokens on `route` — the model its session used, or the default one.
 */
export const costOf = (e, route = null) => (Number.isFinite(e?.units) ? e.units : unitsOf(e?.tokens, route));
/** What is in her hands, as the call that writes her words is told it: from the code, not from what she says she is doing. */
// What the voice is told about her doings comes from the book, never from what she wrote: one line a thing, no task
// text beyond its first clause (11-21: given the whole task, the voice read it out as progress).
export const titleOf = (task) => { const t = String(task ?? '').split(/[。\n]/)[0].trim(); return t.length > 40 ? `${head(t, 40)}…` : t; };
export const nameOf = (task) => titleOf(String(task ?? '').replace(/^（[^）]*）/, ''));
/**
 * What a thing is called when it is told to him: her hands' short name for it when they gave one (done's `task`), and
 * only without one the first clause of what she told them — words of hers to her hands, with him in the third person
 * (11-28: 「他同意了，只读排查…」停在一步上 was said to him as 「他同意了！」; 「他点头了」做完了 as 「他点头了，日志读出来了」).
 */
export const whatOf = (e) => (String(e?.name ?? '').trim() ? titleOf(e.name) : nameOf(e?.task));
// A thing that was sent to someone and is done as far as her hands go can still be owed an answer (a text to a
// service number, a message, a request). That is a record on the thing — who is to answer, since when, until when —
// not hands kept on the page: 11-23 a text to 10086 took 169 s, 135 of them her hands watching for the reply, and
// a reply that came later was tied to nothing. When someone by that name writes, the code marks it answered and
// wakes her with it as that thing's — his business when the thing was his.
export const sameName = (a, b) => { const x = String(a ?? '').normalize('NFKC').replace(/\s+/g, '').toLowerCase(), y = String(b ?? '').normalize('NFKC').replace(/\s+/g, '').toLowerCase(); return x.length >= 2 && y.length >= 2 && (x.includes(y) || y.includes(x)); };
// How long an ended thing stays in front of her, and owed to him while he has not heard how it ended.
const ENDED_SHOWN_MS = 3600000;
// QQ as the phone's app and as her own QQ's messages: the same people.
const QQ_APPS = new Set(['qq', 'com.tencent.mobileqq', 'com.tencent.tim']);
// The most lines of the book in front of her at once: one under way in each of the four places, and as many again of
// what ended, waits or is asked. The note is sent with every arrival; past this many she is told how many more there are.
const THINGS_LINES_MAX = 8;

/**
 * @param dot  the plugin's parts (core.js apply): audit; ledger and consent are read from it when asked (they are made later)
 * → { awaited, answerTo, owedToHim, thingsLines, hisUnderWay }
 */
export function createThings(dot) {
  const { audit } = dot;
  // Read from what the book still owes (ledger.owed): no window of the last so many entries (it was 40) cuts one off.
  const awaited = (now = Date.now()) => dot.ledger.owed().filter((e) => e.awaiting?.from && !e.awaiting.answeredAt && now < (e.awaiting.until ?? 0));
  /**
   * Is this message the answer a thing is waiting for? → the thing, marked answered, or null. By the name it was sent
   * to, in the same app when the thing says which (`awaiting.app`). Two things waiting on the same name: neither is
   * taken for answered — the message says it may be either (`maybe`), and which it answers is hers to see.
   */
  const answerTo = (n) => {
    const app = (x) => QQ_APPS.has(x) ? 'qq' : x;
    const fits = awaited().filter((x) => (sameName(x.awaiting.from, n?.name) || sameName(x.awaiting.from, conversationTitle(n?.title)))
      && (!x.awaiting.app || !n?.pkg || app(x.awaiting.app) === app(n.pkg)));
    if (fits.length > 1) { audit('awaited-maybe', { things: fits.map((x) => x.id), from: fits[0].awaiting.from, pkg: n?.pkg ?? '' }); return { maybe: fits }; }
    const e = fits[0];
    if (!e) return null;
    dot.ledger.note(e.id, { awaiting: { ...e.awaiting, answeredAt: Date.now(), text: head(String(n?.text ?? ''), 300) } });
    audit('awaited-answer', { thing: e.id, from: e.awaiting.from, pkg: n?.pkg ?? '', forHim: e.asker === 'him' });
    return dot.ledger.get(e.id);
  };
  /**
   * The things of his that have ended and that he has not been told the end of, oldest first: the book's `told` is
   * written when what the voice said of it reached him (tellHim), and only then. Not one he stopped himself (he knows),
   * not one a later thing carries on from (its end is the one to tell), and again when an answer it waited for came
   * after he was told. Whichever turn of hers comes first — the one the result woke, or one of his words that the
   * result has not reached yet (11-24: a handoff held it 85 s) — has it in front of her, and its end tells him once.
   */
  // However long ago, and however many things came since: what is owed stays owed until he hears it (ledger.owed).
  // Stopped by him, or by her while he was talking to her (cause he-spoke): he is in it, it is not news for him.
  const knownToHim = (e) => e.outcome === 'stopped' && (e.by === 'him' || e.cause === 'he-spoke');
  const owedToHim = () => dot.ledger.owed().filter((e) => e.asker === 'him' && e.state === 'ended' && !knownToHim(e)
    && (!e.told || (e.awaiting?.answeredAt ?? 0) > e.told));
  /** What her hands are on right now, as a line for her conversation ('' when they are free). */
  // What the book holds that bears on what she decides now, one line a thing with what to do about it (cf. DeerFlow's
  // delegation ledger): what is under way, what ended in the last hour that is not just "done", and what of
  // his has ended and he has not heard yet.
  const thingsLines = (now = Date.now()) => {
    const title = (task) => { const t = String(task ?? '').split(/[。\n]/)[0].trim(); return t.length > 40 ? `${head(t, 40)}…` : t; };
    const lines = dot.ledger.unfinished().map((e) => prompt('dot.things.running', { what: title(e.task), since: ago(e.startedAt ?? e.openedAt, now) || '刚' }).trim());
    const recent = dot.ledger.recent(10), takenUp = new Set(recent.map((e) => e.after).filter(Boolean)); // a later thing carries on from it
    const untold = new Set(owedToHim(now).map((e) => e.id));
    // What he stopped himself, in the last hour (he knows: a reminder, not owed); then what is owed, however old.
    for (const e of recent) if (e.state === 'ended' && knownToHim(e) && now - (e.endedAt ?? 0) <= ENDED_SHOWN_MS && !takenUp.has(e.id)) lines.push(prompt(e.by === 'him' ? 'dot.things.stopped.his' : 'dot.things.stopped.her', { what: title(e.task) }).trim());
    // Ended things in front of her: what is still owed, however old, and what came back stuck in the last hour.
    const ended = new Map();
    for (const e of dot.ledger.owed()) if (e.state === 'ended') ended.set(e.id, e);
    for (const e of [...recent].reverse()) if (e.state === 'ended' && e.outcome === 'stuck' && now - (e.endedAt ?? 0) <= ENDED_SHOWN_MS && !ended.has(e.id)) ended.set(e.id, e);
    for (const e of ended.values()) {
      if (takenUp.has(e.id) || knownToHim(e)) continue;
      // A question put to him that his next words have been read since is not waiting any more (askSettled, below):
      // he said yes and the thing was taken up, or he said no or something else — either way it is not "stuck" now.
      else if (e.outcome === 'stuck' && e.ask?.for === 'him' && e.askSettled) continue;
      else if (e.outcome === 'stuck') lines.push(prompt('dot.things.stuck', { what: title(e.task), question: e.question ?? '' }).trim());
      else if (untold.has(e.id) && e.shown) continue; // put before her once with him there (voice.js): hers to raise, not said again each turn
      else if (untold.has(e.id)) lines.push(prompt('dot.things.untold', { what: title(e.task), how: voiceHow(e) || prompt('dot.things.untold.done').trim(), summary: e.summary ? prompt('dot.plain.summary', { summary: e.summary }).trim() : '' }).trim());
    }
    for (const e of awaited(now)) lines.push(prompt('dot.things.awaiting', { what: title(e.task), from: e.awaiting.from, since: ago(e.awaiting.since, now) || '刚' }).trim());
    for (const a of dot.consent.asking()) lines.push(prompt('dot.things.asking', { what: a.what }).trim());
    if (lines.length > THINGS_LINES_MAX) return [...lines.slice(0, THINGS_LINES_MAX), prompt('dot.things.more', { n: lines.length - THINGS_LINES_MAX }).trim()].join('\n');
    return lines.join('\n');
  };
  /** Is something he asked for still in her hands? */
  const hisUnderWay = () => dot.ledger.unfinished().some((e) => e.asker === 'him');
  return { awaited, answerTo, owedToHim, knownToHim, thingsLines, hisUnderWay };
}
