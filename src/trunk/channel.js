// dsh-dot/trunk/channel: QQ, in and out. In: messages from one place are held until that place has been quiet
// quietMs (every message restarts it), never longer than maxMs after the first, then go to her as one `message` (the
// trunk's deliver). Out: her `send` — one to three bubbles, one QQ message each, paced like typing; when the place she
// is sending to says something meanwhile, what is not sent yet is not sent, and she is told so.
// Nothing she writes outside send goes anywhere: this file is the only thing in the trunk that calls qq.send.
import { prompt } from '../prompts.js';
import { oneLine } from '../cut.js';
import { bubbleLines, gapMs, linesOf, placeOf, sendProblem, sentText, whereOf, markOf } from './text.js';
import { textOf } from './probe.js';
import { markerOf } from '../qq/media.js';
import { rejectReason } from '../memory-main/store.js';

// Only literal text survives projection. Any transformation, attachment,
// or unrecognised argument leaves the original send to native validation.
export function literalBubbles(args) {
  if (!args || Object.keys(args).some(k => k !== 'to' && k !== 'bubbles') ||
      (args.to !== undefined && (typeof args.to !== 'string' || !args.to.trim())) ||
      sendProblem(args)) return;
  const { bubbles } = args;
  if (new Set(bubbles).size !== bubbles.length || rejectReason(bubbles.join(' / ')) === 'secret') return;
  if (bubbles.every(b => bubbleLines(b).join('\n') === b && !/[\p{Cc}\p{Cf}]/u.test(b) &&
      !markerOf(b))) return bubbles;
}

/** A bubble or a picture as she is told of it: its words, or [图 <what she gave>]. */
const shown = (p) => (p.text !== undefined ? p.text : `[图 ${p.picture}]`);

/** "owner" / a bare number / "user:<n>" / "group:<n>" → the place key a message from there would have. */
export function placeKey(to, owner) {
  const s = String(to ?? '').trim();
  const m = /^(?:(user|group):)?(\d+)$/.exec(s === 'owner' ? String(owner ?? '') : s);
  if (!m || !Number.isSafeInteger(Number(m[2])) || Number(m[2]) <= 0) return '';
  return `${m[1] || 'user'}:${Number(m[2])}`;
}

/**
 * @param o.qq        () → the dshQq service (or undefined)
 * @param o.deliver   async (event, ticket) — a batch, as one `message`, goes into her conversation (the trunk's one way in)
 * @param o.replyTo   () → where a send without `to` goes ('' before anything came in)
 * @param o.store     () → the attachment store (pictures she can see), or undefined
 * @param o.quietMs / o.maxMs  the batch's clocks
 * @param o.duplex    wait for related arrivals to enter her next decision, including while writing the first bubble
 * @param o.sleep     (ms) → Promise (tests pass a fake)
 * @param o.scope     () → the current host turn's places and verified speakers
 */
export function createChannel({ qq, deliver, replyTo, onBubble, onArrival, onDropped, duplex = false, scope = () => undefined, store = () => undefined, quietMs = 2000, maxMs = 8000, sleep, audit = () => {}, logger = {} }) {
  const batches = new Map(); // place → { items, first, timer }
  const heardAt = new Map(); // place → when a message from it last came (a send to it stops for that)
  let chain = Promise.resolve(), closed = false;

  // One short-lived marker per accepted arrival. No copies of the words, images or history. A host may queue
  // A, then receive B, then admit A. Neither sharing a place nor having the same timestamp makes B read.
  const early = new WeakMap(), unread = new Set(), typing = new Set();
  function arriving(msg, source, self = qq()?.selfId) {
    const mark = { place: placeKey(placeOf(msg)), owner: msg.owner ? placeKey(msg.userId) : '', source, self };
    if (onArrival) mark.identity = JSON.stringify([self, qq()?.owner]);
    unread.add(mark);
    onArrival?.(mark);
    for (const check of typing) check();
    if (source) early.set(msg, mark);
    return mark;
  }
  function listen(endpoint, receive = heard) {
    const source = Symbol();
    const off = endpoint.onMessage?.(receive, duplex ? msg => { if (!closed) arriving(msg, source, endpoint.selfId); } : undefined);
    // Replacing the QQ service can strand pictures still loading on the previous subscription.
    // A batch already handed to the trunk has its own lifetime and must survive this change.
    return () => {
      off?.();
      drop(m => m.source === source && !m.ticket, 'qq detached');
    };
  }
  // Rejection and replacement by the host are terminal too. Invalidate only the decision already in
  // flight. No later turn should wait for a batch the host will never admit.
  function drop(matches, reason) {
    const turn = scope();
    let count = 0;
    for (const m of unread) if (matches(m)) {
      unread.delete(m); count++;
      if (turn) (turn.missed ??= []).push(m);
    }
    if (count) { audit('trunk-unread-dropped', { count, reason }); onDropped?.(); }
  }
  function discarded(message) {
    if (message?.id) drop(m => m.ticket?.id === message.id, 'not admitted');
  }
  // Cancellation between inbox claim and pre-step can clear the claim without a discard event.
  // At turn end the host has already returned retryable claims. Leave both queues and media in flight alone.
  function settled(inbox) {
    if (!unread.size || !Array.isArray(inbox?.nextTurn) || !Array.isArray(inbox.nextStep)) return;
    const pending = new Set([...inbox.nextTurn, ...inbox.nextStep].map(m => m.id));
    drop(m => m.ticket?.id && !pending.has(m.ticket.id), 'turn ended');
  }
  function entered(message, turn) {
    if (message?.id) for (const m of unread) {
      if (m.ticket?.id !== message.id) continue;
      if (turn && m.owner) turn.speakers.add(m.owner);
      if (turn && m.binding) turn.speakers.add(m.binding);
      if (turn?.missed) turn.missed = turn.missed.filter(x => x.owner ? x.owner !== m.owner : x.place !== m.place);
      for (const place of m.places ?? []) turn?.places.add(place);
      unread.delete(m);
    }
  }
  // A correction can arrive at the source even when delivery is elsewhere. A private recipient can
  // interrupt too. A bystander in another group cannot speak for the person who asked.
  function boundary(q, origin, key = '', alias = false) {
    const from = placeKey(origin, q?.owner) || origin;
    const turn = scope(), owner = turn?.owner ?? placeKey('owner', q?.owner);
    const personal = alias || origin === 'owner' || turn?.speakers.size || (owner && (key === owner || from === owner || turn?.places.has(owner)));
    const changedOwner = () => duplex && ((turn?.self && (turn.self !== q?.selfId || q !== qq())) ||
      (personal && (owner !== placeKey('owner', q?.owner)
        || (turn?.speakers.size && (turn.speakers.size > 1 || !turn.speakers.has(owner))))));
    const related = m => m.place === from || turn?.places.has(m.place)
      || (m.place === key && (!from || key.startsWith('user:'))) || (m.owner && (m.place === key || personal));
    function blocked() {
      if (closed || turn?.invalid?.() || changedOwner() || turn?.missed?.some(related)) return true;
      for (const m of unread) if (related(m)) return true;
      return false;
    }
    // Only the interrupting batch inherits the affected places and owner binding. A different person
    // can interrupt at the destination, but cannot transfer an old request to a newly bound account.
    function carry() {
      if (closed || changedOwner()) return;
      for (const m of unread) if (related(m)) {
        if (personal && owner) m.binding ??= owner;
        m.places ??= new Set(turn?.places);
        if (from) m.places.add(from);
        if (key) m.places.add(key);
      }
    }
    return { blocked, changedOwner, carry };
  }
  function pauseStart() {
    if (!duplex) return false;
    const b = boundary(qq(), replyTo());
    if (!b.blocked()) return false;
    b.carry();
    return true;
  }
  function pause(ms, blocked) {
    if (sleep) return sleep(ms);
    return new Promise((resolve) => {
      const timer = setTimeout(done, ms);
      function done() { clearTimeout(timer); typing.delete(check); resolve(); }
      function check() { if (blocked()) done(); }
      if (duplex) typing.add(check);
    });
  }

  function heard(msg, original = msg) {
    if (closed || (!msg?.text && !msg?.images?.length)) return;
    const place = placeOf(msg), now = Date.now();
    if (!duplex) heardAt.set(place, now);
    const mark = duplex && (early.get(original) ?? arriving(msg));
    if (onArrival && mark.identity !== JSON.stringify([qq()?.selfId, qq()?.owner])) {
      drop(m => m === mark, 'qq binding changed');
      return;
    }
    const old = batches.get(place);
    if (onArrival && old && old.ticket?.binding !== mark.identity) {
      clearTimeout(old.timer);
      batches.delete(place);
      drop(m => m.ticket === old.ticket, 'qq binding changed');
    }
    const b = batches.get(place) ?? { items: [], first: now, timer: null, ticket: duplex ? { self: qq()?.selfId } : undefined };
    if (duplex) {
      if (onArrival) b.ticket.binding = mark.identity;
      if (b.ticket.self !== mark.self) b.ticket.self = undefined;
      mark.ticket = b.ticket;
      early.delete(original);
    }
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
    chain = chain.then(() => go(place, b.items, b.ticket)).catch((err) => {
      drop(m => m.ticket === b.ticket, 'delivery failed');
      logger.warn?.(`trunk: a batch from ${place} did not go in: ${err.message}`);
      audit('trunk-batch-dropped', { place, count: b.items.length, why: String(err.message).slice(0, 200) });
    });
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

  async function go(place, items, ticket) {
    if (closed) return;
    if (ticket?.binding && ticket.binding !== JSON.stringify([qq()?.selfId, qq()?.owner])) throw Error('QQ binding changed');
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
    if (closed) return;
    // A text-only transcript cannot reproduce a picture or the context of a quotation.
    if (ticket && (quotes.size || items.some(m => m.images?.length))) ticket.self = undefined;
    if (onArrival && ticket?.self && items.every(m => m.kind === 'private' && m.owner &&
        placeKey(m.userId) === placeKey('owner', qq()?.owner))) {
      ticket.words = items.map(m => String(m.text ?? ''));
    }
    await deliver({ at: Number.isFinite(at) ? at : Date.now(), kind: 'message', place, label: whereOf(first), from: items.some((m) => m.owner) ? 'owner' : String(first.userId ?? ''), text, images, replyTo: place }, ticket);
    for (const check of typing) check();
    audit('trunk-message', { place, count: items.length, quotes: quotes.size, images: images.length });
  }

  /**
   * Her send. → { status: 'sent', to, sent, said, pictures, lost, cancelled, unsent, failed? } | { status: 'interrupted' | 'unknown' | 'refused', ... }.
   * Each bubble is one QQ message, each picture another, after the bubbles; a line break inside a bubble stays inside
   * that message. Every one either went (`said` / `pictures`) or is in `lost` with why, or was not tried (`unsent`):
   * a refused picture lets later pictures through. Uncertain writes and failed bubbles stop the rest.
   */
  async function send(args = {}, callId) {
    const refused = (why, lost) => { audit('trunk-send-refused', { why: String(why).slice(0, 300), ...(lost ? { lost: lost.map(clip) } : {}) }); return { status: 'refused', why, sent: 0, ...(lost ? { lost } : {}) }; };
    const clip = (l) => ({ item: l.item.slice(0, 80), why: l.why.slice(0, 160) });
    const problem = sendProblem(args);
    if (problem) return refused(problem);
    const q = qq();
    if (closed || !q?.connected) return refused(prompt('dot.trunk.send.offline').trim());
    const origin = replyTo();
    const from = placeKey(origin, q.owner) || origin;
    const to = String(args.to ?? '').trim() || from;
    if (!to) return refused(prompt('dot.trunk.send.nowhere').trim());
    const key = placeKey(to, q.owner);
    if (scope()?.reader?.size && key !== placeKey('owner', q.owner)) return refused('这次读取的内容仅限本人');
    if (scope()?.vault?.size && key !== placeKey('owner', q.owner)) return refused('本次查看的账号资料仅限本人');
    if (!key) return refused(prompt('dot.trunk.send.to', { to }).trim());
    // qq.send splits a text on <sep/> (several bubbles in one text): a bubble here is one
    // QQ message, so a <sep/> inside one is made a space rather than let split it.
    // A line that is an image marker ([图 <ref>], [表情包 sticker:<id>] — what her transcript writes for a picture) is
    // that picture, decided here and only here (qq.js markerOf): the words go to qq.send as words and the picture as a
    // picture, so what is sent and what she is told it was are one thing; a bare [图片] names nothing and goes nowhere.
    const typed = [], bare = [];
    const bubbles = (args.bubbles ?? []).map((b) => bubbleLines(b)
      .filter((l) => { const m = markerOf(l); if (m) (m.image ? typed : bare).push(m.image || l); return !m; }).join('\n')).filter(Boolean);
    const pictures = [...typed, ...[].concat(args.images ?? []), ...(args.sticker ? [/^sticker:/.test(args.sticker) ? args.sticker : `sticker:${args.sticker}`] : [])].map(String).filter(Boolean);
    // One QQ send a picture, so that what happened to each is known and said of it.
    const parts = [...bubbles.map((text) => ({ text })), ...pictures.map((picture) => ({ picture }))];
    const receipt = scope()?.acknowledged;
    if (receipt?.to === key && parts.some(part => receipt.parts.has(shown(part)))) {
      return refused('本次已向同一地址尝试发送相同内容，未重复发送');
    }
    const marked = bare.map((l) => ({ item: `「${l}」`, why: prompt('dot.trunk.sent.marker').trim() }));
    if (!parts.length) return refused(marked.map((l) => prompt('dot.trunk.sent.lost', l).trim()).join('\n'), marked);
    const began = Date.now(), said = [], went = [], lost = [...marked], unknown = [];
    let rejected = false;
    let failed = '', unsent = [], unknownWhy = '', paused = false;
    const { blocked, changedOwner, carry } = boundary(q, origin, key, to === 'owner');
    // Resolve an alias once. A change of binding during the gap or inside QQ must not redirect the remainder.
    const target = duplex ? key : to;
    const sendCurrent = scope()?.sendCurrent;
    const verify = duplex ? scope()?.verifySend : undefined;
    const maySend = duplex ? () => !blocked() && (!sendCurrent || sendCurrent()) : undefined;
    // QQ took it and did not answer (`sent`): not known whether it went — said so, never as "not sent".
    const notKnown = (part, err) => { unknown.push(shown(part)); unknownWhy ||= err.message; };
    for (const [i, part] of parts.entries()) {
      if (i && !blocked()) await pause(gapMs(parts[i - 1].text ?? ''), blocked);
      if (duplex ? blocked() : i && (heardAt.get(key) ?? 0) >= began) { paused = duplex; unsent = parts.slice(i); break; }
      try {
        // U+2028 keeps the lines of one bubble in one socket write.
        const r = await q.send(target, part.text?.replaceAll('\n', '\u2028') ?? '', part.picture ? [part.picture] : [], maySend, verify);
        if (duplex && r?.interrupted && !r.sent && !r.imagesSent) {
          if (!blocked() && (verify || (sendCurrent && !sendCurrent()))) {
            // The pending suffix has no write. Earlier receipts remain real.
            if (!said.length && !went.length) return refused('进程状态已变化，未发送', lost.length ? lost : undefined);
            unsent = parts.slice(i);
            break;
          }
          paused = true; unsent = parts.slice(i); break;
        }
        if (part.text) {
          if ((r?.sent ?? 0) > 0) { said.push(part.text); onBubble?.({ callId, to: key, text: part.text }); }
          else lost.push({ item: `「${part.text}」`, why: r?.note || prompt('dot.trunk.sent.nothing').trim() });
        } else {
          if ((r?.imagesSent ?? 0) > 0) { went.push(part.picture); onBubble?.({ callId, to: key, text: shown(part), picture: true }); }
          else lost.push({ item: shown(part), why: r?.failed?.[0]?.error || r?.note || prompt('dot.trunk.sent.nothing').trim() });
        }
      } catch (err) {
        // An unacknowledged write must never enter the unsent suffix.
        if (err?.sent) {
          notKnown(part, err);
          unsent = parts.slice(i + 1);
          paused = duplex && unsent.length > 0 && blocked();
          break;
        }
        // A refused image can need a different file or location. Preserve
        // that diagnostic and the independent pictures that follow.
        if (part.picture) { lost.push({ item: shown(part), why: err.message }); continue; }
        const why = err?.code === 'QQ_REMOTE_REJECTED'
          ? JSON.stringify({ status: 'rejected', retcode: Number.isSafeInteger(err.retcode) ? err.retcode : null })
          : err.message;
        rejected = err?.code === 'QQ_REMOTE_REJECTED';
        if (!i) {
          const result = refused(why);
          return rejected ? { ...result, rejected, to: key, unsent: parts.map(shown) } : result;
        }
        failed = why; unsent = parts.slice(i); break;
      }
    }
    if (paused && (closed || changedOwner())) {
      paused = false;
      failed = prompt(closed ? 'dot.trunk.send.offline' : 'dot.trunk.send.rebound').trim();
      if (!said.length && !went.length && !unknown.length) return refused(failed, lost.length ? lost : undefined);
    }
    if (paused) carry();
    if (!said.length && !went.length && !unknown.length && !unsent.length && lost.length) return refused(lost.map((l) => prompt('dot.trunk.sent.lost', l).trim()).join('\n'), lost);
    const sent = said.length + went.length;
    const status = !sent && unknown.length ? 'unknown' : !sent && paused ? 'interrupted' : 'sent';
    const out = { status, ...(rejected && { rejected }), to: target, sent, said, pictures: went, lost, ...(paused ? { paused } : {}), cancelled: failed || (unknown.length && !paused) ? 0 : unsent.length, unsent: unsent.map(shown), ...(failed ? { failed } : {}), ...(unknown.length ? { unknown, unknownWhy } : {}) };
    audit('trunk-sent', { to: key, sent: said.length, pictures: went.length, cancelled: out.cancelled, ...(unknown.length ? { unknown: unknown.length } : {}), ...(lost.length ? { lost: lost.map(clip) } : {}), ...(failed ? { failed: failed.slice(0, 160) } : {}) });
    return out;
  }

  return {
    heard, listen, entered, discarded, settled, pauseStart, send,
    hasUnread: () => unread.size > 0,
    /** Places with messages waiting for their clock, and how many each. */
    pending: () => Object.fromEntries([...batches].map(([k, b]) => [k, b.items.length])),
    stop() {
      closed = true;
      for (const b of batches.values()) clearTimeout(b.timer);
      batches.clear(); unread.clear();
      for (const check of typing) check();
    },
  };
}

/** His words typed into dsh itself (host kind `user`): a message of his, not from QQ, to his private chat. */
export const typedEvent = (m) => ({ kind: 'message', place: 'dsh', from: 'owner', label: prompt('dot.trunk.typed').trim(), text: `${markOf({ owner: true })}：${oneLine(textOf(m?.content))}`, replyTo: 'owner' });

/** Her `send` (the channel's), whose sends that said something are passed to `said` (the result). */
export const sendTool = (ch, said, pausedCall = () => true, alone, uncertain) => ({
  name: 'send',
  description: prompt('dot.trunk.send-tool'),
  parameters: { type: 'object', properties: {
    to: { type: 'string' }, bubbles: { type: 'array', minItems: 1, maxItems: 3, items: { type: 'string' } },
    images: { type: 'array', items: { type: 'string' } }, sticker: { type: 'string' },
    ...(alone ? { end_turn: { type: 'boolean', description: prompt('dot.trunk.send.end-turn').trim() } } : {}),
  }, additionalProperties: false },
  output: { schema: { type: 'object', properties: { status: { type: 'string' } }, required: ['status'], additionalProperties: true }, render: (_a, v) => [{ type: 'text', text: sentText(v) }] },
  execute: async (args, exec) => {
    const r = await ch.send(args, exec?.callId);
    // A confirmed prefix still counts as speech. It cannot stand for the entire exchange.
    const complete = r.status === 'sent' && r.sent > 0 && !r.paused &&
      !r.failed && !r.cancelled && !r.unknown?.length && !r.lost?.length && !r.unsent?.length;
    if (r.unknown?.length) uncertain?.();
    if (r.sent) said(r, complete ? exec?.callId : undefined);
    // The receipt stays in history. Only the extra inference for this action is waived.
    if ((r.paused && pausedCall()) || (complete && args?.end_turn === true && alone?.(exec, 'send'))) exec?.concludeTurn?.();
    return r;
  },
});

/** An explicit end to this thought, with no transmission or claim about other work. */
export const quietTool = (alone) => ({
  name: 'quiet',
  description: prompt('dot.trunk.quiet-tool').trim(),
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  output: { schema: { type: 'object', properties: { status: { type: 'string' } }, required: ['status'] },
    render: (_a, v) => [{ type: 'text', text: v.status }] },
  execute: async (_args, exec) => {
    if (alone(exec, 'quiet')) exec.concludeTurn?.();
    return { status: 'quiet' };
  },
});
