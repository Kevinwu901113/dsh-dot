// dsh-dot/trunk/text: the trunk's envelope — every word of layout she reads around what comes in, and what she is
// told a send did. No state and no host here: index.js and the files beside it call these.
//
// One thing that comes in (docs/INTERFACES.md §1) is one message: a first line with the time and where it is from, then
// the thing. For QQ: one line a message, and what starts a line is the code's — the time, then [他] (his number, as the
// QQ settings say) or [<number>] (someone else, checked by QQ), and only after that what people chose or wrote — a name,
// made bracket-free and one line (cut.js), the words on one line. A line he quoted comes under his line, marked by the
// code, with the quoted words as QQ has them; when they cannot be had, that is said.
import { head, nameText, nickText, oneLine, tagged } from '../cut.js';
import { prompt, table } from '../prompts.js';

/** Source of what the trunk itself puts into her conversation (the one way in). */
export const MESSAGE_SOURCE = Object.freeze({ kind: 'dsh-dot', form: 'trunk-message' });

const two = (n) => String(n).padStart(2, '0');
/** "12-04 17:17", local time. */
export const stampOf = (ms) => { const d = new Date(ms); return `${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`; };
/** Where a QQ message came from, the way qq.send names it: "user:<n>" (a private chat) or "group:<n>". */
export const placeOf = (m) => (m.kind === 'group' ? `group:${m.groupId}` : `user:${m.userId}`);

/**
 * Who wrote it, as the code checked. He is one QQ number (the owner the QQ component is bound to) and only that number
 * is ever marked [他]; everyone else's line says 不是他 with their number, and the name they chose for themselves comes
 * after it as a nickname, with no bracket of theirs left in it.
 */
export function markOf({ owner, self, userId, who }) {
  if (self) return tagged('你');
  if (owner) return tagged('他');
  const nick = who && who !== String(userId) ? nickText(who) : '';
  return `[不是他 ${String(userId ?? '')}]${nick ? `（昵称：${nick}）` : ''}`;
}

/** The line under a message that quoted another: the quoted words, or why they are not there. */
export function quoteLine(q) {
  if (!q || q.error) return `  ↳ 引用的那条取不到（${oneLine(q?.error || '没取')}）`;
  return `  ↳ 引用 ${q.mark}：${head(oneLine(q.text) || '（没有文字）', 200)}`;
}

const SYSTEM = '系统（这不是谁发来的消息）';
/** What follows the time on the first line: the place, or that no one sent it. `label` (the caller's own words) wins. */
function labelOf(e) {
  if (e.label) return e.label;
  if (e.kind !== 'message') return SYSTEM;
  const p = String(e.place ?? '');
  return p.startsWith('group:') ? `群 ${p.slice(6)}` : '私聊';
}
/** One thing as she reads it: `[time] where`, then its text. */
export function envelope(e) {
  // Keep the original assignment beside the result, out of the text that memory observes a second time.
  let note = e.after === 'error' ? '之后报错' : e.after === 'action' ? '之后另有操作' : '';
  if (e.earlierUnknown) note = note ? `此前未确认，${e.after === 'error' ? '后报错' : '后有操作'}` : '此前操作未确认';
  const report = note ? '内部回报，需回复用 send。' : '以下是内部回报。需要回复时用 send。';
  const task = e.kind === 'result' && e.task ? `当时交代「${oneLine(e.task)}」\n${report}\n` : '';
  const label = note ? `手机（${note}，${e.earlierUnknown && e.after ? '结果未知' : '效果待核'}）` : '最近一条手机回执（应用结果另看）';
  const receipt = e.receipt ? `${label} ${oneLine(e.receipt)}\n` : '';
  return `[${stampOf(Number.isFinite(e.at) ? e.at : Date.now())}] ${labelOf(e)}\n${task}${receipt}${e.text ?? ''}`;
}

/** What her memory recalled, put under the message it was for (MEMORY-PROTOCOL.md C7). */
const recallSeparator = '\n（记忆里翻到的，旧的，不一定准）\n';
export const withRecall = (text, found) => (found ? text + recallSeparator + found : text);
export const beforeRecall = text => text.split(recallSeparator, 1)[0];

/** A batch's first line after the time: 私聊, or 群 <number> <its name, bracket-free>. */
export const whereOf = (first) => (first.kind === 'group' ? ['群', first.groupId, nameText(first.groupName ?? '')].filter(Boolean).join(' ') : '私聊');
/** The lines of one batch from one place: one a QQ message, the quoted line under the one that quoted it. */
export function linesOf(items, quotes = new Map()) {
  const lines = [];
  for (const m of items) {
    // QQ writes a quote as "[回复]" in the words (qq.js segmentsToText): the quoted words come on their own line instead.
    const words = m.replyTo ? String(m.text ?? '').replace(/\[回复\]\s*/g, '') : String(m.text ?? '');
    lines.push(`${markOf(m)}：${oneLine(words)}`);
    if (m.replyTo) lines.push(quoteLine(quotes.get(String(m.replyTo))));
  }
  return lines.join('\n');
}
/** One batch from one place as the text she reads (`quotes`: message id → { mark, text } | { error }). */
export function messageText(items, quotes = new Map()) {
  const first = items[0] ?? {}, at = Date.parse(first.at ?? '');
  return envelope({ at: Number.isFinite(at) ? at : Date.now(), kind: 'message', label: whereOf(first), text: linesOf(items, quotes) });
}

/**
 * The text with the pictures in it: cut right after each picture's words, one image block there (the attachment
 * refs dsh-dot/qq saved). A picture whose words are not in the text, or past `max` / `maxBytes`, is left out (its
 * words stay).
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

// Preserve the channel's normalization when checking a confirmed receipt.
export function bubbleLines(b) {
  return String(b).replace(/<sep\s*\/>/gi, ' ').replace(/\r\n?/g, '\n').split('\n').map((l) => l.trim()).filter(Boolean);
}

/** A send's arguments checked: '' when they can go, else why not (in her words). */
export function sendProblem(args) {
  const b = args?.bubbles, pics = [...[].concat(args?.images ?? []), ...(args?.sticker ? [args.sticker] : [])];
  if (b === undefined && pics.length) return '';
  if (!Array.isArray(b) || b.length < 1 || b.length > 3) return prompt('dot.trunk.send.count', { n: Array.isArray(b) ? b.length : 0 }).trim();
  if (b.some((x) => typeof x !== 'string' || !x.trim())) return prompt('dot.trunk.send.empty').trim();
  return '';
}

/** What she is told a send did: what went out word for word (a picture as [图 <what she gave>]), and of each thing
 *  that did not go, why. */
export function sentText(v) {
  const lost = (v?.lost ?? []).map((l) => prompt('dot.trunk.sent.lost', l).trim());
  if (v?.status === 'refused') return lost.length ? lost.join('\n') : prompt('dot.trunk.send.refused', { why: v.why ?? '' });
  const quote = (xs) => xs.map((s) => `「${s}」`).join('\n');
  const said = [quote(v?.said ?? []), ...(v?.pictures ?? []).map((p) => `[图 ${p}]`)].filter(Boolean).join('\n');
  const unknown = v?.unknown?.length ? prompt('dot.trunk.sent.unknown', {
    items: v.unknown.map((x) => (x.startsWith('[图 ') ? x : `「${x}」`)).join('\n'), why: v.unknownWhy ?? '',
    after: v.unsent?.length ? prompt('dot.trunk.sent.unknown.after', { n: v.unsent.length, unsent: quote(v.unsent) }) : '',
  }) : '';
  if (v?.status === 'interrupted') return [...lost, prompt('dot.trunk.sent.paused', { to: v.to, n: v.cancelled, unsent: quote(v.unsent) })].join('\n');
  if (v?.status === 'unknown') return [unknown, ...lost].join('\n');
  const out = [prompt('dot.trunk.sent', { n: v?.sent ?? 0, to: v?.to ?? '', said }), ...(unknown ? [unknown] : []), ...lost];
  if (v?.cancelled && !unknown) out.push(prompt('dot.trunk.sent.cancelled', { n: v.cancelled, unsent: quote(v.unsent ?? []) }));
  if (v?.failed) out.push(prompt('dot.trunk.sent.failed', { why: v.failed }));
  return out.join('\n');
}

// A thing she sets going — a hand, a reminder — comes back later as a thing of the host's, and says where a send went
// when she set it going (index.js keeps that by the host's own id of the hand or the reminder).
/** That place in the words of dot.trunk.where; not known: said so, and that a send must name its `to`. */
export function setAt(to, owner) {
  const t = String(to ?? ''), w = table('dot.trunk.where', { n: t.slice(t.indexOf(':') + 1) });
  if (t === 'owner' || (owner && t === `user:${owner}`)) return w.owner;
  return t.startsWith('group:') ? w.group : t.startsWith('user:') ? w.user : w.none;
}
