// dsh-dot/trunk/channel: QQ in and out for the new trunk. In: messages from one place are held until that place has
// been quiet quietMs (every message restarts it), never longer than maxMs after the first, then go to her as one
// message (text.js messageText). Out: send() — one to three bubbles, one QQ message each, paced like typing; when
// the place she is sending to says something meanwhile, what is not sent yet is not sent, and she is told so.
// Nothing she writes outside send goes anywhere: this file is the only thing in the trunk that calls qq.send.
// What did not go because QQ was not connected is written down (and kept across restarts); when QQ connects again
// she is told so, and what those words were, in a message from the system — whether to send them now is hers.
// Nothing is sent again by itself, and with nothing written down she is not told anything.
import { gapMs, markOf, messageText, placeOf, reconnectedText, sendProblem, withImages } from './text.js';

/** Why a send did not go when QQ is not connected (she is told when it is again). */
export const NOT_CONNECTED = 'QQ 没连上，连上了会告诉你';
const memoryList = () => { let v = []; return { get: () => v, set: (x) => { v = x; } }; };

/** How many of the pictures she was shown are kept by their link, for ask (the newest). */
export const PICTURES_KEPT = 50;
/** A picture's link out of what she may write for it: the link itself, or the `[图片 …]` it stands in. '' when none. */
export const pictureKey = (s) => /https?:\/\/[^\s\]]+/i.exec(String(s ?? ''))?.[0] ?? '';

/** "owner" / a bare number / "user:<n>" / "group:<n>" → the place key a message from there would have. */
export function placeKey(to, owner) {
  const s = String(to ?? '').trim();
  if (s === 'owner') return owner ? `user:${owner}` : '';
  if (/^\d+$/.test(s)) return `user:${s}`;
  return /^(user|group):\d+$/.test(s) ? s : '';
}

/**
 * @param o.qq        () → the dshQq service (or undefined)
 * @param o.into      async (place, content, text) — a batch, as message content, goes into her conversation
 * @param o.origin    () → the place of the last batch she was given ('' before any)
 * @param o.store     () → the attachment store (pictures she can see), or undefined
 * @param o.quietMs / o.maxMs  the batch's clocks
 * @param o.sleep     (ms) → Promise (tests pass a fake)
 * @param o.missed    { get() → [...], set([...]) } where what did not go for want of a connection is kept (default: memory)
 * → { heard(msg), send(args), status(qqStatus), pending(), missed(), stop() }
 */
export const MISSED_MAX = 10;
export function createChannel({ qq, into, origin, store = () => undefined, quietMs = 2000, maxMs = 8000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), audit = () => {}, logger = {}, missed = memoryList() }) {
  const batches = new Map(); // place → { items, first, timer }
  const heardAt = new Map(); // place → when a message from it last came (a send to it stops for that)
  const pictures = new Map(); // a picture's link, as in the message she read → its attachment ref (the last PICTURES_KEPT)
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
    chain = chain.then(() => deliver(place, b.items)).catch((err) => { logger.warn?.(`trunk: a batch from ${place} did not go in: ${err.message}`); audit('trunk-batch-dropped', { place, count: b.items.length, why: String(err.message).slice(0, 200) }); });
  }

  async function quoteOf(id) {
    const q = qq();
    if (typeof q?.getMessage !== 'function') return { error: '这个 QQ 不能按编号取消息' };
    try {
      const m = await q.getMessage(id);
      if (!m) return { error: 'QQ 没给' };
      return { mark: markOf({ self: m.self, owner: q.isOwner?.(m.userId), userId: m.userId, who: m.who }), text: m.text };
    } catch (err) { return { error: err.message }; }
  }

  async function deliver(place, items) {
    const quotes = new Map();
    for (const id of new Set(items.map((m) => m.replyTo).filter(Boolean).map(String))) quotes.set(id, await quoteOf(id));
    const text = messageText(items, quotes);
    const images = items.flatMap((m) => m.images ?? []);
    for (const im of images) { const k = pictureKey(im?.text); if (k && im.ref) { pictures.delete(k); pictures.set(k, im.ref); } }
    while (pictures.size > PICTURES_KEPT) pictures.delete(pictures.keys().next().value);
    const s = store(), limits = s?.imageLimits ?? {};
    const content = images.length && s ? withImages(text, images, { max: Math.min(qq()?.imageSeeMax ?? 4, limits.maxImagesPerMessage || Infinity), maxBytes: limits.maxMessageImageBytes || Infinity }) : [{ type: 'text', text }];
    await into(place, content, text);
    audit('trunk-message', { place, count: items.length, quotes: quotes.size, images: content.filter((c) => c.type === 'image').length });
  }

  /** A send (or its rest) that did not go because QQ was not connected: written down once per place and words. */
  function miss(to, parts) {
    const bubbles = parts.filter((p) => p.text).map((p) => p.text), pictures = parts.flatMap((p) => p.pictures ?? []);
    if (!bubbles.length && !pictures.length) return;
    const same = (m) => m.to === to && JSON.stringify([m.bubbles, m.pictures]) === JSON.stringify([bubbles, pictures]);
    const list = (missed.get() ?? []).filter((m) => !same(m));
    list.push({ at: Date.now(), to, bubbles, pictures });
    missed.set(list.slice(-MISSED_MAX));
    audit('trunk-send-missed', { to, bubbles: bubbles.length, pictures: pictures.length });
  }

  // QQ connected again with something written down: one message to her, in the same line as the batches.
  let telling = false;
  function status(st) {
    if (!(st?.connected || st?.state === 'connected') || telling || !(missed.get() ?? []).length) return;
    telling = true;
    chain = chain.then(async () => {
      const list = missed.get() ?? [];
      if (!list.length) return;
      const text = reconnectedText(list);
      await into(origin() || list[0].to, [{ type: 'text', text }], text);
      missed.set([]);
      audit('trunk-reconnected-told', { count: list.length });
    }).catch((err) => { logger.warn?.(`trunk: could not tell her QQ is back: ${err.message}`); audit('trunk-reconnected-not-told', { why: String(err.message).slice(0, 200) }); })
      .finally(() => { telling = false; });
  }

  /**
   * Her send. → { status: 'sent', to, sent, said, cancelled, unsent, failed? } | { status: 'refused', why }.
   * Each bubble is one QQ message; a line break inside a bubble stays inside that message.
   */
  async function send(args = {}) {
    const refused = (why) => { audit('trunk-send-refused', { why: String(why).slice(0, 200) }); return { status: 'refused', why, sent: 0 }; };
    const problem = sendProblem(args);
    if (problem) return refused(problem);
    const q = qq();
    if (!q) return refused('这里没有 QQ');
    const from = origin();
    const to = String(args.to ?? '').trim() || from;
    if (!to) return refused('还没有人给你发过消息，不知道发去哪：写上 to');
    const key = placeKey(to, q.owner);
    if (!key) return refused(`to 写成 "owner"、"user:QQ号" 或 "group:群号"（这次是 ${to}）`);
    const bubbles = (args.bubbles ?? []).map((b) => String(b).replace(/<sep\s*\/>/gi, ' ').replace(/\r\n?/g, '\n').split('\n').map((l) => l.trim()).filter(Boolean).join('\n'));
    const pictures = [...[].concat(args.images ?? []), ...(args.sticker ? [/^sticker:/.test(args.sticker) ? args.sticker : `sticker:${args.sticker}`] : [])].map(String).filter(Boolean);
    // Somewhere else than where the message came from, or a picture: the same judgement qq_send always had (qq.js sendGate).
    if (key !== from || pictures.length) {
      const why = q.gateFor?.({ to, text: bubbles.join('\n'), images: pictures });
      if (why) return refused(why);
    }
    const parts = [...bubbles.map((text) => ({ text })), ...(pictures.length ? [{ pictures }] : [])];
    const offline = () => { miss(key, parts); return refused(NOT_CONNECTED); };
    if (!q.connected) return offline();
    const began = Date.now(), said = [];
    let failed = '', unsent = [];
    for (const [i, part] of parts.entries()) {
      if (i) {
        await sleep(gapMs(parts[i - 1].text ?? ''));
        // The place she is talking to said something since she began: the rest is not sent; she reads it first.
        if ((heardAt.get(key) ?? 0) >= began) { unsent = parts.slice(i); break; }
      }
      try {
        // Lines of one bubble go to qq.send joined by U+2028, which it sends as one message with its line breaks.
        const r = await q.send(to, part.text ? part.text.replaceAll('\n', ' ') : '', part.pictures ?? []);
        if (part.text && (r?.sent ?? 0) > 0) said.push(part.text);
      } catch (err) {
        if (!i) return q.connected ? refused(err.message) : offline();
        failed = err.message; unsent = parts.slice(i);
        if (!q.connected) { miss(key, unsent); failed = NOT_CONNECTED; }
        break;
      }
    }
    const shown = (p) => p.text ?? p.pictures.join(' ');
    const out = { status: 'sent', to, sent: said.length, said, ...(pictures.length ? { pictures: unsent.some((p) => p.pictures) ? 0 : pictures.length } : {}), cancelled: failed ? 0 : unsent.length, unsent: unsent.map(shown), ...(failed ? { failed } : {}) };
    audit('trunk-sent', { to: key, sent: said.length, cancelled: out.cancelled, ...(failed ? { failed: failed.slice(0, 160) } : {}) });
    return out;
  }

  return {
    heard, send, status,
    /** The attachment ref of a picture she was shown, by its link (or its whole `[图片 …]`), or undefined. */
    picture: (link) => pictures.get(pictureKey(link)),
    /** What did not go for want of a connection and she has not been told about yet. */
    missed: () => missed.get() ?? [],
    /** Places with messages waiting for their clock, and how many each. */
    pending: () => Object.fromEntries([...batches].map(([k, b]) => [k, b.items.length])),
    stop: () => { for (const b of batches.values()) clearTimeout(b.timer); batches.clear(); },
  };
}
