// dsh-dot/trunk/text: the new trunk's words — what reaches her as one message, what she is told a send did, and her
// whole system prompt. No state and no host here: the channel (channel.js) and the wiring (index.js) call these.
//
// A message she gets is one batch from one place: a first line with the time and the place, then one line a QQ
// message. What starts a line is the code's: the time, then [他] (his number, as the QQ settings say) or [<number>]
// (someone else, checked by QQ), and only after that what people chose or wrote — a name, made bracket-free and one
// line (cut.js), the words on one line. A line he quoted comes under his line, marked by the code, with the quoted
// words as QQ has them; when they cannot be had, that is said.
import { head, nameText, oneLine, tagged } from '../cut.js';
import { prompt } from '../prompts.js';
import { readCard } from '../persona/card.js';

/** Source of a batch of QQ messages put into her conversation (the one way in). */
export const MESSAGE_SOURCE = Object.freeze({ kind: 'dsh-dot', form: 'trunk-message' });
/** Her memory file, in her own folder (<home>/her): read into her system prompt, written by her with the host's file tools. */
export const MEMORY_FILE = '记忆.md';

const two = (n) => String(n).padStart(2, '0');
/** "12-04 17:17", local time. */
export const stampOf = (ms) => { const d = new Date(ms); return `${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`; };
/** Where a QQ message came from, the way qq.send names it: "user:<n>" (a private chat) or "group:<n>". */
export const placeOf = (m) => (m.kind === 'group' ? `group:${m.groupId}` : `user:${m.userId}`);

/** Who wrote it, as the code checked: [他] by his number only, else [<number>] and the name they chose. */
export const markOf = ({ owner, self, userId, who }) => (self ? tagged('你') : owner ? tagged('他') : tagged(String(userId ?? ''), who && who !== String(userId) ? who : ''));

/** The line under a message that quoted another: the quoted words, or why they are not there. */
export function quoteLine(q) {
  if (!q || q.error) return `  ↳ 引用的那条取不到（${oneLine(q?.error || '没取')}）`;
  return `  ↳ 引用 ${q.mark}：${head(oneLine(q.text) || '（没有文字）', 200)}`;
}

/**
 * One batch from one place as the text she reads. `quotes`: message id → { mark, text } | { error } for the lines
 * that quoted something (fetched by the channel); a quote not looked up reads as not had.
 */
export function messageText(items, quotes = new Map()) {
  const first = items[0] ?? {};
  const at = Date.parse(first.at ?? '');
  const where = first.kind === 'group' ? ['群', first.groupId, nameText(first.groupName ?? '')].filter(Boolean).join(' ') : '私聊';
  const lines = [`[${stampOf(Number.isFinite(at) ? at : Date.now())}] ${where}`];
  for (const m of items) {
    // QQ writes a quote as "[回复]" in the words (qq.js segmentsToText): the quoted words come on their own line instead.
    const words = m.replyTo ? String(m.text ?? '').replace(/\[回复\]\s*/g, '') : String(m.text ?? '');
    lines.push(`${markOf(m)}：${oneLine(words)}`);
    if (m.replyTo) lines.push(quoteLine(quotes.get(String(m.replyTo))));
  }
  return lines.join('\n');
}

/**
 * The text with the pictures in it: cut right after each picture's words, one image block there (the attachment
 * refs dsh-dot/qq saved). A picture whose words are not in the text, or past `max` / `maxBytes`, is left out (its
 * words stay). The same rule as the old trunk's (dot/text.js withImages), kept here so the two do not share code.
 */
export function withImages(text, images = [], { max = Infinity, maxBytes = Infinity } = {}) {
  const content = [];
  let from = 0, n = 0, bytes = 0;
  for (const im of images ?? []) {
    if (!im?.ref || !im.text || n >= max || bytes + (Number(im.ref.bytes) || 0) > maxBytes) continue;
    const i = text.indexOf(im.text, from);
    if (i < 0) continue;
    const end = i + im.text.length;
    content.push({ type: 'text', text: text.slice(from, end) }, { type: 'image', attachment: im.ref });
    from = end; n++; bytes += Number(im.ref.bytes) || 0;
  }
  if (from < text.length || !content.length) content.push({ type: 'text', text: text.slice(from) });
  return content;
}

/** How long to wait before the next bubble: as long as typing the last one would take, roughly. */
export const gapMs = (prev) => Math.min(4000, Math.round(String(prev ?? '').length * 35 + 1200));

/** A send's arguments checked: '' when they can go, else why not (in her words). */
export function sendProblem(args) {
  const b = args?.bubbles, pics = [...[].concat(args?.images ?? []), ...(args?.sticker ? [args.sticker] : [])];
  if (b === undefined && pics.length) return '';
  if (!Array.isArray(b) || b.length < 1 || b.length > 3) return `bubbles 要一到三条（这次是 ${Array.isArray(b) ? b.length : 0} 条）`;
  if (b.some((x) => typeof x !== 'string' || !x.trim())) return 'bubbles 里每一条都要有字';
  return '';
}

/** What she is told a send did: what went out word for word, what was not sent and why. */
export function sentText(v) {
  if (v?.status === 'refused') return prompt('dot.trunk.send.refused', { why: v.why ?? '' });
  const quote = (xs) => xs.map((s) => `「${s}」`).join('\n');
  const out = [prompt('dot.trunk.sent', { n: v?.sent ?? 0, to: v?.to ?? '', said: quote(v?.said ?? []) })];
  if (v?.cancelled) out.push(prompt('dot.trunk.sent.cancelled', { n: v.cancelled, unsent: quote(v.unsent ?? []) }));
  if (v?.failed) out.push(prompt('dot.trunk.sent.failed', { why: v.failed }));
  return out.join('\n');
}

/** One of her stickers as a line of the list: its id, her name for it, who sent it (how often), the day it was kept. */
export function stickerLine(s) {
  const from = !s.from ? '' : s.from === '自己存的' ? '自己存的' : `${nameText(s.from)} 发的${s.seen > 1 ? ` ×${s.seen}` : ''}`;
  const day = /^\d{4}-(\d{2})-(\d{2})$/.exec(String(s.at ?? ''));
  return [`sticker:${s.id}${s.note ? ` ${oneLine(s.note)}` : ''}`, from, day ? `${day[1]}-${day[2]} 存的` : ''].filter(Boolean).join(' · ');
}

/**
 * What her stickers tool shows her: the list (v.list, of v.total), or the pictures she asked to see (v.shown: { id,
 * ref }), each under its id, and what could not be shown and why (v.missing: { id, why }).
 */
export function stickersBlocks(v) {
  if (v?.status === 'failed') return [{ type: 'text', text: prompt('dot.trunk.stickers.failed', { what: '', why: v.why ?? '' }).trim() }];
  const out = [];
  if (Array.isArray(v?.list)) {
    const more = v.total > v.list.length ? `，这里列了 ${v.list.length} 张（起过名的在前，其余新存的在前）` : '';
    out.push({ type: 'text', text: v.total ? prompt('dot.trunk.stickers', { n: v.total, more, list: v.list.map(stickerLine).join('\n') }).trim() : prompt('dot.trunk.stickers.none').trim() });
  }
  for (const s of v?.shown ?? []) out.push({ type: 'text', text: `sticker:${s.id}` }, { type: 'image', attachment: s.ref });
  for (const m of v?.missing ?? []) out.push({ type: 'text', text: prompt('dot.trunk.stickers.failed', { what: `${m.id} `, why: m.why }).trim() });
  return out.length ? out : [{ type: 'text', text: prompt('dot.trunk.stickers.none').trim() }];
}

/**
 * What she is told when QQ is connected again after sends of hers did not go: when each was, where to, and the words
 * (and pictures) word for word. `list`: [{ at, to, bubbles, pictures }], oldest first.
 */
export function reconnectedText(list, now = Date.now()) {
  const lines = list.map((m) => {
    const hm = stampOf(m.at).slice(6);
    const what = [...(m.bubbles ?? []).map((b) => `「${b}」`), ...(m.pictures ?? []).map((p) => (/^sticker:/.test(p) ? `[表情包 ${p}]` : `[图 ${p}]`))].join('');
    return `- ${hm} 发给 ${m.to}：${what}`;
  });
  return prompt('dot.trunk.reconnected', { stamp: stampOf(now), list: lines.join('\n') }).trim();
}

/**
 * Her whole system prompt, in a fixed order: how this works (dot.trunk.behavior), her card as it is on disk
 * (<home>/persona.md, read the way the persona component reads it), and her memory file as she last left it.
 * The card and the memory are put in as they are — never through the prompt filler, whose {placeholders} they
 * might happen to contain.
 */
export function systemText({ home, memoryFile, memory, ask = false }) {
  const mem = String(memory ?? '').trim();
  return [
    prompt('dot.trunk.behavior', { memoryFile, ask: ask ? '，还有用 ask 问外面的模型' : '' }).trim(),
    readCard(home),
    `${prompt('dot.trunk.memory', { path: memoryFile }).trim()}\n${mem || '（还是空的）'}`,
  ].filter(Boolean).join('\n\n');
}
