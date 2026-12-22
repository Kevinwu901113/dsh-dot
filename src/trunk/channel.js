// dsh-dot/trunk/channel: QQ, in and out. In: messages from one place are held until that place has been quiet
// quietMs (every message restarts it), never longer than maxMs after the first, then go to her as one `message` (the
// trunk's deliver). Out: her `send` — one to three bubbles, one QQ message each, paced like typing; when the place she
// is sending to says something meanwhile, what is not sent yet is not sent, and she is told so.
// Nothing she writes outside send goes anywhere: this file is the only thing in the trunk that calls qq.send.
import { prompt } from '../prompts.js';
import { oneLine } from '../cut.js';
import { gapMs, linesOf, placeOf, sendProblem, sentText, whereOf, markOf } from './text.js';
import { textOf } from './probe.js';
import { markerOf } from '../qq/qq.js';

/** A bubble or a picture as she is told of it: its words, or [图 <what she gave>]. */
const shown = (p) => (p.text !== undefined ? p.text : `[图 ${p.picture}]`);

/** "owner" / a bare number / "user:<n>" / "group:<n>" → the place key a message from there would have. */
export function placeKey(to, owner) {
  const s = String(to ?? '').trim();
  if (s === 'owner') return owner ? `user:${owner}` : '';
  if (/^\d+$/.test(s)) return `user:${s}`;
  return /^(user|group):\d+$/.test(s) ? s : '';
}

/**
 * @param o.qq        () → the dshQq service (or undefined)
 * @param o.deliver   async (event) — a batch, as one `message`, goes into her conversation (the trunk's one way in)
 * @param o.replyTo   () → where a send without `to` goes ('' before anything came in)
 * @param o.store     () → the attachment store (pictures she can see), or undefined
 * @param o.quietMs / o.maxMs  the batch's clocks
 * @param o.sleep     (ms) → Promise (tests pass a fake)
 * → { heard(msg), send(args), pending(), stop() }
 */
export function createChannel({ qq, deliver, replyTo, store = () => undefined, quietMs = 2000, maxMs = 8000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), audit = () => {}, logger = {} }) {
  const batches = new Map(); // place → { items, first, timer }
  const heardAt = new Map(); // place → when a message from it last came (a send to it stops for that)
  let chain = Promise.resolve();

  function heard(msg) {
    if (!msg?.text && !msg?.images?.length) return;
    const place = placeOf(msg), now = Date.now();
    heardAt.set(place, now);
    const b = batches.get(place) ?? { items: [], first: now, timer: null };
    b.items.push(msg);
    batches.set(place, b);
    clearTimeout(b.timer);
    b.timer = setTimeout(() => flush(place), Math.max(0, Math.min(now + quietMs, b.first + maxMs) - now));
    b.timer.unref?.();
  }

  // One batch at a time, in the order the clocks ran out: nothing overtakes what came before it.
  function flush(place) {
    const b = batches.get(place);
    if (!b) return;
    batches.delete(place); clearTimeout(b.timer);
    chain = chain.then(() => go(place, b.items)).catch((err) => { logger.warn?.(`trunk: a batch from ${place} did not go in: ${err.message}`); audit('trunk-batch-dropped', { place, count: b.items.length, why: String(err.message).slice(0, 200) }); });
  }

  async function quoteOf(id) {
    const q = qq();
    if (typeof q?.getMessage !== 'function') return { error: prompt('dot.trunk.quote.unsupported').trim() };
    try {
      const m = await q.getMessage(id);
      if (!m) return { error: prompt('dot.trunk.quote.none').trim() };
      return { mark: markOf({ self: m.self, owner: q.isOwner?.(m.userId), userId: m.userId, who: m.who }), text: m.text };
    } catch (err) { return { error: err.message }; }
  }

  async function go(place, items) {
    const quotes = new Map();
    for (const id of new Set(items.map((m) => m.replyTo).filter(Boolean).map(String))) quotes.set(id, await quoteOf(id));
    const text = linesOf(items, quotes), first = items[0] ?? {}, at = Date.parse(first.at ?? '');
    // The pictures she can see: as many as QQ and the attachment store allow, whose words are in the text.
    const s = store(), limits = s?.imageLimits ?? {}, max = Math.min(qq()?.imageSeeMax ?? 4, limits.maxImagesPerMessage || Infinity), maxBytes = limits.maxMessageImageBytes || Infinity;
    const images = [];
    let bytes = 0;
    for (const im of s ? items.flatMap((m) => m.images ?? []) : []) {
      const b = Number(im?.ref?.bytes) || 0;
      if (!im?.ref || !im.text || images.length >= max || bytes + b > maxBytes || !text.includes(im.text)) continue;
      images.push(im); bytes += b;
    }
    await deliver({ at: Number.isFinite(at) ? at : Date.now(), kind: 'message', place, label: whereOf(first), from: items.some((m) => m.owner) ? 'owner' : String(first.userId ?? ''), text, images, replyTo: place });
    audit('trunk-message', { place, count: items.length, quotes: quotes.size, images: images.length });
  }

  /**
   * Her send. → { status: 'sent', to, sent, said, pictures, lost, cancelled, unsent, failed? } | { status: 'refused', why, lost? }.
   * Each bubble is one QQ message, each picture another, after the bubbles; a line break inside a bubble stays inside
   * that message. Every one either went (`said` / `pictures`) or is in `lost` with why, or was not tried (`unsent`):
   * a picture that does not go does not stop the ones after it; a bubble that fails stops the rest (`failed`).
   */
  async function send(args = {}) {
    const refused = (why, lost) => { audit('trunk-send-refused', { why: String(why).slice(0, 300), ...(lost ? { lost: lost.map(clip) } : {}) }); return { status: 'refused', why, sent: 0, ...(lost ? { lost } : {}) }; };
    const clip = (l) => ({ item: l.item.slice(0, 80), why: l.why.slice(0, 160) });
    const problem = sendProblem(args);
    if (problem) return refused(problem);
    const q = qq();
    if (!q?.connected) return refused(prompt('dot.trunk.send.offline').trim());
    const from = placeKey(replyTo(), q.owner) || replyTo();
    const to = String(args.to ?? '').trim() || from;
    if (!to) return refused(prompt('dot.trunk.send.nowhere').trim());
    const key = placeKey(to, q.owner);
    if (!key) return refused(prompt('dot.trunk.send.to', { to }).trim());
    // qq.send splits a text on <sep/> (several bubbles in one text): a bubble here is one
    // QQ message, so a <sep/> inside one is made a space rather than let split it.
    // A line that is an image marker ([图 <ref>], [表情包 sticker:<id>] — what her transcript writes for a picture) is
    // that picture, decided here and only here (qq.js markerOf): the words go to qq.send as words and the picture as a
    // picture, so what is sent and what she is told it was are one thing; a bare [图片] names nothing and goes nowhere.
    const typed = [], bare = [];
    const bubbles = (args.bubbles ?? []).map((b) => String(b).replace(/<sep\s*\/>/gi, ' ').replace(/\r\n?/g, '\n').split('\n').map((l) => l.trim()).filter(Boolean)
      .filter((l) => { const m = markerOf(l); if (m) (m.image ? typed : bare).push(m.image || l); return !m; }).join('\n')).filter(Boolean);
    const pictures = [...typed, ...[].concat(args.images ?? []), ...(args.sticker ? [/^sticker:/.test(args.sticker) ? args.sticker : `sticker:${args.sticker}`] : [])].map(String).filter(Boolean);
    // One QQ send a picture, so that what happened to each is known and said of it.
    const parts = [...bubbles.map((text) => ({ text })), ...pictures.map((picture) => ({ picture }))];
    const marked = bare.map((l) => ({ item: `「${l}」`, why: prompt('dot.trunk.sent.marker').trim() }));
    if (!parts.length) return refused(marked.map((l) => prompt('dot.trunk.sent.lost', l).trim()).join('\n'), marked);
    const began = Date.now(), said = [], went = [], lost = [...marked], unknown = [];
    let failed = '', unsent = [], unknownWhy = '';
    // QQ took it and did not answer (`sent`): not known whether it went — said so, never as "not sent".
    const notKnown = (part, err) => { unknown.push(shown(part)); unknownWhy ||= err.message; };
    for (const [i, part] of parts.entries()) {
      if (i) {
        await sleep(gapMs(parts[i - 1].text ?? ''));
        // The place she is talking to said something since she began: the rest is not sent; she reads it first.
        if ((heardAt.get(key) ?? 0) >= began) { unsent = parts.slice(i); break; }
      }
      try {
        if (part.text) {
          // Lines of one bubble go to qq.send joined by U+2028, which it sends as one message with its line breaks.
          const r = await q.send(to, part.text.replaceAll('\n', '\u2028'), []);
          if ((r?.sent ?? 0) > 0) said.push(part.text);
          else lost.push({ item: `「${part.text}」`, why: r?.note || prompt('dot.trunk.sent.nothing').trim() });
        } else {
          const r = await q.send(to, '', [part.picture]);
          if ((r?.imagesSent ?? 0) > 0) went.push(part.picture);
          else lost.push({ item: shown(part), why: r?.failed?.[0]?.error || r?.note || prompt('dot.trunk.sent.nothing').trim() });
        }
      } catch (err) {
        if (part.picture) { if (err?.sent) notKnown(part, err); else lost.push({ item: shown(part), why: err.message }); continue; }
        // A bubble not known to have gone: the rest wait for her, as after a bubble that failed.
        if (err?.sent) { notKnown(part, err); unsent = parts.slice(i + 1); break; }
        if (!i) return refused(err.message);
        failed = err.message; unsent = parts.slice(i); break;
      }
    }
    if (!said.length && !went.length && !unknown.length && !unsent.length && lost.length) return refused(lost.map((l) => prompt('dot.trunk.sent.lost', l).trim()).join('\n'), lost);
    const out = { status: said.length || went.length || !unknown.length ? 'sent' : 'unknown', to, sent: said.length + went.length, said, pictures: went, lost, cancelled: failed || unknown.length ? 0 : unsent.length, unsent: unsent.map(shown), ...(failed ? { failed } : {}), ...(unknown.length ? { unknown, unknownWhy } : {}) };
    audit('trunk-sent', { to: key, sent: said.length, pictures: went.length, cancelled: out.cancelled, ...(unknown.length ? { unknown: unknown.length } : {}), ...(lost.length ? { lost: lost.map(clip) } : {}), ...(failed ? { failed: failed.slice(0, 160) } : {}) });
    return out;
  }

  return {
    heard, send,
    /** Places with messages waiting for their clock, and how many each. */
    pending: () => Object.fromEntries([...batches].map(([k, b]) => [k, b.items.length])),
    stop: () => { for (const b of batches.values()) clearTimeout(b.timer); batches.clear(); },
  };
}

/** His words typed into dsh itself (host kind `user`): a message of his, not from QQ, to his private chat. */
export const typedEvent = (m) => ({ kind: 'message', place: 'dsh', from: 'owner', label: prompt('dot.trunk.typed').trim(), text: `${markOf({ owner: true })}：${oneLine(textOf(m?.content))}`, replyTo: 'owner' });

/** Her `send` (the channel's), whose sends that said something are passed to `said` (the result). */
export const sendTool = (ch, said) => ({
  name: 'send',
  description: prompt('dot.trunk.send-tool'),
  parameters: { type: 'object', properties: { to: { type: 'string' }, bubbles: { type: 'array', minItems: 1, maxItems: 3, items: { type: 'string' } }, images: { type: 'array', items: { type: 'string' } }, sticker: { type: 'string' } }, additionalProperties: false },
  output: { schema: { type: 'object', properties: { status: { type: 'string' } }, required: ['status'], additionalProperties: true }, render: (_a, v) => [{ type: 'text', text: sentText(v) }] },
  execute: async (args) => {
    const r = await ch.send(args);
    if (r.sent) said(r);
    return r;
  },
});
