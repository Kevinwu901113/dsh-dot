// dsh-dot/say: the one way her words leave her.
//
// She thinks in her conversation — with her tools, her rules, what she remembers — and what she writes there is
// read by no one. What she says is written by a call of its own that is nothing but her: the system prompt is her
// card, there are no tools and no working rules. It is given what a person has in front of them when they type a
// line: the last of the conversation, what time it is and how long it had been quiet (sayNow: until 11-29 it had no
// clock, and 「早啊」 said at three in the afternoon could only be answered as a morning's), what she is in the middle of,
// what she knows that bears on it (said by her thinking, in a line, or nothing), and the stickers she has. What it writes is what goes out — text, a sticker
// or a face by a marker on a line of its own, or nothing at all ([不回]).
//
// Until 11-21 her words left by eight ways (the answer of a turn of his, qq_send, the QQ backend's own send, a
// scheduled turn, the desktop, another IM, what her hands typed, a handed-back line), checked four different ways
// and held back for his unread words by three. Here it is one: written by speak(), checked once, held once when he
// has said something she has not read, sent by whoever carries it to where it is going.
//
// What she is in the middle of comes from the code (her hands' own state), never from what her thinking says it
// is doing: "我去翻翻" with nothing in her hands was 19 of 25 replays, and a call told only "这就去找" will say so.
import { fill, prompt, table } from '../prompts.js';
import { ago, describeNow } from '../clock.js';
import { outcomeText } from '../llm-gate.js';

const STICKER = /\[表情包?\s*sticker:([a-f0-9]{6,12})[^\]]*\]/gi;
const FACE = /\[face:(\d{1,3})\]/gi;
const SILENT = /^\[\s*不回\s*\]$/;
const FENCE = /^```[\w-]*$/;
/** A line break inside one message: everything on the way out counts a message a line, so it travels as this and is put back where it is sent (qq.js). */
export const WITHIN = '\u2028';
/** One message as it is read: its line breaks back in place. */
export const unfold = (text) => String(text ?? '').replaceAll(WITHIN, '\n');
/**
 * One message as she is told it went out: a message of several lines fenced, so it reads as one (12-01: shown as
 * plain lines, it read as several messages, and she told him a line break inside one message could not be done).
 */
export const shown = (m) => { const s = unfold(m); return s.includes('\n') ? `\`\`\`\n${s}\n\`\`\`` : s; };

/**
 * What she gives the voice comes in two kinds, each by its own way (12-01, "话有两个作者"): `about` is what she means —
 * her view, what she asks, how she takes it up — in a sentence; `points` is what she brings — what she found, was told,
 * worked out — one fact or item each. Until 12-01 both went in `about`, and a meaning written out whole was said
 * back nearly word for word, a few hundred characters of it once. A sentence of Chinese is well under 50 characters
 * (her abouts in the record: 11 and 19; the guide that was copied: several hundred), so more than this is not a
 * meaning: the say tool sends nothing and tells her so (tools.js), it is not cut.
 */
export const ABOUT_MAX = 50;
/** How long an about is, as she is told it: characters, white space at the ends not counted. */
export const aboutChars = (about) => [...String(about ?? '').trim()].length;
/** Her points as the voice is given them: strings, trimmed, none empty. */
export const pointsOf = (points) => [].concat(points ?? []).map((x) => String(x ?? '').trim()).filter(Boolean);
/** The sentences of a report: the book's first, then hers — one input for both, the same sentence once. */
export const mustOf = (book = [], points = []) => [...new Set([...[].concat(book ?? []).map((x) => String(x ?? '').trim()), ...pointsOf(points)].filter(Boolean))];
/**
 * One of her stickers as the call that writes her words sees it: her name for it (or that it has none), what it shows
 * when that is known, who sent it and how often, whether she picked it (11-27: seven of nine were only an id).
 */
export const stickerLine = (s) => [`sticker:${s.id} ${s.note || '没起名'}`, s.looks ? `画面：${s.looks}` : '', s.picked ? '你挑的' : s.from && s.from !== '自己存的' ? `${s.from} 发的${s.seen > 1 ? ` ×${s.seen}` : ''}` : ''].filter(Boolean).join(' · ');

/** A line that is only a marker gone wrong ("[表情包 [sticker:…"): nothing to say and nothing to send. */
const BROKEN = /^\[[^\]]*(sticker|face|表情)[\s\S]*$/i;

/**
 * What the call wrote, as what goes out: { lines, images, silent }. A sticker she does not have is dropped; a
 * marker inside a line is taken out of it; "[不回]" alone is silence, beside other lines it is nothing.
 * @param {string} text
 * @param {{ has?: (id: string) => boolean, pictures?: boolean }} o - which stickers are hers; false: this place takes words only
 */
export function parseSaid(text, { has = () => true, pictures = true } = {}) {
  const lines = [], images = [], unknown = [];
  let silent = false, block = null;
  for (const raw of String(text ?? '').split('\n')) {
    // Several lines that are one message (a report, a list, a table) stand between two fence lines: they go out as
    // one bubble, as written. Everything else is a line a bubble.
    if (FENCE.test(raw.trim())) { if (block) { const body = block.join('\n').replace(/^\n+|\n+$/g, ''); if (body.trim()) lines.push(body.replace(/\n/g, WITHIN)); block = null; } else block = []; continue; }
    if (block) { block.push(raw.replace(/\s+$/, '')); continue; }
    let line = raw.trim();
    // The marks the book's sentences stand between in what she is given (reportInput): written back around a line,
    // they are not hers (11-29: 「【「…」没做成。】」 went to him as it stood).
    line = line.replace(/^【([\s\S]*)】$/, '$1').replace(/^〔([\s\S]*)〕$/, '$1').trim();
    if (!line) continue;
    if (SILENT.test(line)) { silent = true; continue; }
    line = line.replace(STICKER, (_m, id) => { if (pictures && has(id)) images.push(`sticker:${id}`); else if (pictures) unknown.push(id); return ''; });
    line = line.replace(FACE, (_m, n) => { if (pictures) images.push(`face:${Number(n)}`); return ''; }).trim();
    if (!line || BROKEN.test(line)) continue;
    lines.push(line);
  }
  if (block) { const body = block.join('\n').replace(/^\n+|\n+$/g, ''); if (body.trim()) lines.push(body.replace(/\n/g, WITHIN)); } // a fence never closed: what follows it is the block
  return { lines, images, silent: silent && !lines.length && !images.length, ...(unknown.length ? { unknown } : {}) };
}

/**
 * What the call is given, as one message: her stickers (when this place takes pictures), the last of the
 * conversation, what she is in the middle of, what she knows, and what is asked of her now.
 * @param {object} o
 * @param {{ who: 'owner' | 'her', text: string }[]} [o.dialogue] - the conversation with him, oldest first
 * @param {{ id: string, note: string }[] | null} [o.stickers] - hers; null: no pictures here
 * @param {string} [o.state] - what is in her hands, as the code has it
 * @param {string} [o.about] - what she knows that bears on this, in her thinking's words ('' = nothing)
 * @param {string} [o.where] - where the words go when not to him over QQ (a comment box, a group …)
 * @param {boolean} [o.unprompted] - she speaks first: nothing of his is waiting for an answer
 */
/**
 * What is written, made fit to go out: in a line of chat what stands in brackets is a stage direction or a thought and
 * is not said (in a block she fenced, brackets are part of what she wrote); at most one sticker. How much she says is
 * hers to judge (11-23: no count here — a list he asked for lost its last line to one).
 */
export function tidy(parsed) {
  const lines = parsed.lines.map((l) => (l.includes(WITHIN) ? l : l.replace(/[（(][^（()）]*[)）]/g, '').trim())).filter(Boolean);
  let sticker = false;
  const images = parsed.images.filter((i) => (!String(i).startsWith('sticker:') ? true : sticker ? false : (sticker = true)));
  return { lines, images, silent: parsed.silent || (!lines.length && !images.length), ...(parsed.unknown ? { unknown: parsed.unknown } : {}) };
}

/**
 * The clock as the voice is given it, one line among the facts: the time her words are written at — date, weekday and
 * the part of the day, named by code (a model left to tell morning from afternoon by the hour gets it wrong) — and how
 * long it had been quiet before this, worked out here and not left to her to subtract. The lines of the conversation
 * carry no stamps: a stamp on her own lines is a pattern she would write out again. '' without a time.
 * @param {number} now when it is (ms)  @param {number} quietSince when the last line before this was said (ms; 0 = unknown)
 */
export function sayNow(now, quietSince = 0) {
  if (!now) return '';
  const t = table('dot.say.now'), since = ago(quietSince, now);
  return fill(t.line, { now: describeNow(new Date(now)), since: since ? fill(t.since, { ago: since }) : '' }).trim();
}
/** When the last line before this was said: before his words that are being answered (the ones at the end), or, when she speaks first, the last line there is. */
export const quietSinceOf = (dialogue, unprompted = false) => { let i = dialogue.length; if (!unprompted) while (i > 0 && dialogue[i - 1].who === 'owner') i--; return Number(dialogue[i - 1]?.at) || 0; };

/**
 * `target`: whom (and where) it is said to when that is not him — a person, a group: a line of chat like any (the clock,
 * the stickers), only its end says to whom, and `said` are his words about them, each a fact of its own.
 */
export function sayInput({ dialogue = [], stickers = null, facts = [], said: his = [], about = '', where = '', target = '', unprompted = false, past = [], now = 0, quietSince = 0 } = {}) {
  const parts = [];
  if (stickers) parts.push(stickers.length ? prompt('dot.say.stickers', { list: stickers.map(stickerLine).join('；'), faces: prompt('dot.say.faces').trim() }) : prompt('dot.say.stickers.none', { faces: prompt('dot.say.faces').trim() }));
  // How she answered him before on the same kind of thing: hers to look at, not to copy (memory.js sayings).
  const before = [].concat(past ?? []).filter((x) => x?.his && x?.her).map((x) => `他：${x.his}\n你：${x.her}`);
  if (before.length && !where) parts.push(prompt('dot.say.past', { past: before.join('\n\n') }).trim());
  const said = dialogue.filter((l) => String(l.text ?? '').trim()).map((l) => `${l.who === 'her' ? '你' : '他'}：${String(l.text).replace(/\s*\n+\s*/g, ' / ')}`);
  if (said.length && !where) parts.push(`${prompt(unprompted ? 'dot.say.dialogue.unprompted' : 'dot.say.dialogue').trim()}\n${said.join('\n')}`);
  const notes = [];
  const clock = where ? '' : sayNow(now, quietSince); // words her hands type somewhere are not a line of this conversation
  if (clock) notes.push(clock);
  for (const f of [].concat(facts ?? []).map((x) => String(x ?? '').trim()).filter(Boolean)) notes.push(prompt('dot.say.fact', { fact: f }).trim());
  for (const w of [].concat(his ?? []).map((x) => String(x ?? '').replace(/\s*\n+\s*/g, ' / ').trim()).filter(Boolean)) notes.push(prompt('dot.say.fact.said', { said: w }).trim());
  if (String(about).trim()) notes.push(prompt('dot.say.about', { about: String(about).trim() }).trim());
  // To him or to someone else, the same rules for the lines (dot.say.end.lines): only whom it is for differs.
  notes.push(prompt(where ? 'dot.say.end.where' : target ? 'dot.say.end.other' : unprompted ? 'dot.say.end.unprompted' : 'dot.say.end', { where, target, lines: prompt('dot.say.end.lines').trim() }).trim());
  parts.push(notes.join('\n'));
  return parts.map((p) => p.trim()).join('\n\n');
}

/**
 * A report, to be said in her voice: what is to be said comes as sentences, and the voice says them its way and adds
 * nothing. `must` are the book's plain sentences (ledger.js) and her own points (the say tool's `points`), in that
 * order (mustOf) — complete, true, and sayable as they are; `may` is a thing's detail, hers to give when it is what he
 * asked for. How it is said is the card's. The call is given his last words and these sentences, not the conversation:
 * 11-24, measured on one input — written as "the next line of this conversation" with the fact beside it, the voice
 * said a thing just begun was done in 5 of 10 tries (9 of 10 at worst, whatever the wording of the fact); asked to say
 * a given sentence its own way, without the conversation, it added something in 3 of 160.
 * For someone else (`target`): what she knows of them (`facts`, the words they said among them) and his words about
 * the place (`said`) instead of his last words, and an end that says to whom; the book has nothing of theirs.
 * `together`: what is written goes out as one message (speak joins it), and the voice is told so instead of "a line a message".
 */
export function reportInput({ his = '', must = [], may = [], about = '', stickers = null, unprompted = false, lead = null, target = '', facts = [], said = [], together = false } = {}) {
  const parts = [];
  if (stickers) parts.push(stickers.length ? prompt('dot.say.stickers', { list: stickers.map(stickerLine).join('；'), faces: prompt('dot.say.faces').trim() }) : prompt('dot.say.stickers.none', { faces: prompt('dot.say.faces').trim() }));
  const notes = [];
  if (target) {
    for (const f of [].concat(facts ?? []).map((x) => String(x ?? '').trim()).filter(Boolean)) notes.push(prompt('dot.say.fact', { fact: f }).trim());
    for (const w of [].concat(said ?? []).map((x) => String(x ?? '').replace(/\s*\n+\s*/g, ' / ').trim()).filter(Boolean)) notes.push(prompt('dot.say.fact.said', { said: w }).trim());
  } else notes.push(String(his).trim() && !unprompted ? prompt('dot.say.report.his', { his: String(his).trim().replace(/\s*\n+\s*/g, ' / ') }).trim() : prompt('dot.say.report.unprompted').trim());
  if (String(about).trim()) notes.push(prompt('dot.say.about', { about: String(about).trim() }).trim());
  // What he is in beside what is told (a thing stopped with him there, a thing just begun): a fact, not one of the sentences.
  if (lead?.stopped) notes.push(prompt('dot.say.report.stopped').trim());
  if (lead?.opened) notes.push(prompt('dot.say.report.opened').trim());
  const lines = prompt(together ? 'dot.say.together' : 'dot.say.report.lines').trim();
  notes.push(prompt(target ? 'dot.say.report.other' : 'dot.say.report', { target, lines }).trim());
  if (may.length) notes.push(prompt('dot.say.report.may').trim());
  notes.push(`【${must.join('\n')}】`);
  if (may.length) notes.push(`〔${may.join('\n')}〕`);
  parts.push(notes.join('\n'));
  return parts.map((p) => p.trim()).join('\n\n');
}

/** A figure in what is written (a time, a count, a hash, a version): anything with a digit in it. */
const FIGURE = /[A-Za-z0-9._:\/-]*\d[A-Za-z0-9._:\/-]*/g;
/**
 * What code can hold a report against its sentences: every figure in it is one it was given (in the sentences, the
 * detail, his words or hers). → the figures that are not. Wording cannot be checked by code — and a model asked to
 * judge it missed 14 of 50 claims of "done" (11-24) — so this is the part that is checked, and no more is claimed.
 */
export function unfounded(lines, given) {
  const strip = (f) => f.replace(/^[._:\/-]+|[._:\/-]+$/g, '');
  const src = (String(given ?? '').toLowerCase().match(FIGURE) ?? []).map(strip);
  const out = [];
  for (const f of unfold(lines.join('\n')).toLowerCase().match(FIGURE) ?? []) {
    const x = strip(f);
    // The same figure, or a good part of a longer one (the head of a hash): a "2" inside "2c7" is not it.
    if (x && !src.includes(x) && !(x.length >= 4 && src.some((g) => g.includes(x))) && !out.includes(x)) out.push(x);
  }
  return out;
}

/**
 * Of a thing just given to her hands, what is known is that it is given and nothing has come back: that goes to her as
 * a fact, and the line is hers — or none (11-27: a fixed progress saying was put after her own line, and with "我这就去
 * 逛一圈" already said he got the same thing three times; six sayings in turn made it a set phrase). What keeps her
 * from telling it as done is the one sentence that it is not known yet (11-24: told in her own words with the
 * progress hers to give, 21 of 80 said it was done; with "not known, do not say" before her line, 2 of 80 said more).
 * That it is told when it ends is the book's, not this line's: nothing is owed by staying quiet now.
 * The same shape for a thing stopped while he was talking to her (`stopped`): he is in it, so it is a fact she has in
 * front of her and not a result to be told — her line to his words, or none (voice.js planFor).
 */
export function leadInput({ his = '', about = '', stickers = null, opened = true, stopped = false } = {}) {
  const parts = [];
  if (stickers) parts.push(stickers.length ? prompt('dot.say.stickers', { list: stickers.map(stickerLine).join('；'), faces: prompt('dot.say.faces').trim() }) : prompt('dot.say.stickers.none', { faces: prompt('dot.say.faces').trim() }));
  const notes = [prompt('dot.say.report.his', { his: String(his).trim().replace(/\s*\n+\s*/g, ' / ') }).trim()];
  if (String(about).trim()) notes.push(prompt('dot.say.about', { about: String(about).trim() }).trim());
  if (stopped) notes.push(prompt('dot.say.lead.stopped').trim());
  if (opened || !stopped) notes.push(prompt('dot.say.lead').trim());
  parts.push(notes.join('\n'));
  return parts.map((p) => p.trim()).join('\n\n');
}

/** The system of the call that writes her words: her card — how she talks is its 怎么说话 part — and, for a card without one, the plugin's few lines on it after it (voice.js styleFor). */
export const sayingSystem = (card, style = '') => { const own = String(card ?? '').trim(), extra = String(style ?? '').trim(); return extra ? `${own}\n\n${extra}` : own; };

/**
 * @param {object} deps
 * @param {() => string} deps.card - her card, as she reads it ('' = none: nothing can be said)
 * @param {(o: { system: string, text: string }) => Promise<string | { ok: boolean, text: string, outcome: object }>} deps.call - one model call: that
 *   system, that message, no tools → what it wrote, or the call itself (llm-call.js callModel) to read how it ended
 * @param {(n: number) => { who: string, text: string }[]} deps.recent - the last lines between her and him
 * @param {(q: string, o: { before: number }) => Promise<{ his: string, her: string }[]>} [deps.past] - exchanges of long ago that bear on q, from before `before` (memory.js sayings)
 * @param {number} [deps.pastWaitMs] - how long the call waits for them
 * @param {(o: { said: string[], past: object[] }) => void} [deps.used] - a reply that went out and the exchanges it was written with (sayings.js record)
 * @param {string | (() => string)} [deps.style] - put after her card: how to talk, for a card that does not say
 * @param {() => number} [deps.clock] - when it is (ms): given to the voice with a reply (sayNow)
 * @param {() => string} deps.state - what is in her hands right now, as a line
 * @param {() => { id: string, note: string }[]} deps.stickers - the stickers she has
 * @param {(text: string) => { lines: string[], hits: string[] }} deps.check - her card's check of what she says
 * @param {(to: string) => boolean} deps.unread - has the one this goes to said something she has not read?
 * @param {(o: { to: string, text: string, images: string[] }) => Promise<{ said?: string[], images?: string[], interrupted?: boolean, unsent?: string[] }>} deps.send
 */
const UNSENT_KEPT_MS = 15 * 60000; // how long words that did not go out are kept to be sent again as they were

export function createSay({ card, call, recent, stickers, check, unread = () => false, send, audit = () => {}, lines: historyLines = 12, past = async () => [], pastWaitMs = 1500, style = '', used = () => {}, clock = () => Date.now() }) {
  let unsent = null; // { to, out, at }: what was written last and did not go out (speak's again)
  // What one call wrote. A call that brought back no words (the model returned nothing, or spent all of its output on
  // thinking) is not her choosing to say nothing — that is "[不回]", written: it is asked once more, and the second
  // time it is a failure (said to him as one, never recorded as her silence). Cut short with words in it: those words.
  async function wrote(system, text) {
    for (let attempt = 0; ; attempt++) {
      const r = await call({ system, text });
      if (typeof r === 'string' || r.ok) return typeof r === 'string' ? r : r.text;
      const none = r.outcome.kind === 'empty' || (r.outcome.kind === 'truncated' && !String(r.text ?? '').trim());
      if (r.outcome.kind === 'truncated' && !none) return r.text;
      if (none) audit('say-empty', { outcome: r.outcome.kind, attempt });
      if (!none || attempt) throw Object.assign(new Error(outcomeText(r.outcome)), { outcome: r.outcome });
    }
  }
  /** Write it: the card and what is in front of her. A line the check catches is written once more; the second goes as it is. */
  async function write(input, { has, pictures, pre = (t) => t }) {
    const own = String(card() ?? '').trim();
    if (!own) throw new Error('no persona card');
    const system = sayingSystem(own, typeof style === 'function' ? style() : style);
    let out = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      const parsed = tidy(parseSaid(pre(await wrote(system, input)), { has, pictures }));
      // A sticker she chose that is not among hers is dropped — and kept on record, so "did not want one" and "wanted one
      // that was not there" can be told apart afterwards.
      if (parsed.unknown?.length) audit('sticker-unknown', { ids: parsed.unknown });
      // Her card's check reads chat a line at a time; a block she fenced goes as she wrote it.
      const lines = [], hits = [];
      for (const l of parsed.lines) { if (l.includes(WITHIN)) { lines.push(l); continue; } const c = check(l); lines.push(...c.lines); hits.push(...c.hits); }
      out = { ...parsed, lines, silent: parsed.silent || (!lines.length && !parsed.images.length) };
      if (!hits.length) break;
      audit('say-rewritten', { hits, attempt });
    }
    return out;
  }
  return {
    /**
     * Say something to someone. → { status: 'said', said, images, interrupted?, unsent? } · 'silent' (she chose not
     * to) · 'held' (he has said something she has not read: nothing went out, she reads him first) · 'failed'.
     * @param {object} o
     * @param {string} [o.to] - 'owner' (default), user:<n>, group:<n>
     * @param {string} [o.about] - what she means (a sentence: tools.js holds it to ABOUT_MAX)
     * @param {string[]} [o.points] - what she brings, a fact or an item each: said by the report, with the book's sentences when there are any
     * @param {boolean} [o.together] - what is written this time goes out as one message, its lines kept
     * @param {string[]} [o.images] - pictures her thinking wants sent with it (a screenshot, a file): not the call's to choose
     * @param {boolean} [o.unprompted] - nothing of his is waiting for an answer
     * @param {{ his: string, must: string[], may?: string[], underway?: boolean, lead?: { opened: boolean, stopped: boolean } }} [o.plan] - a report from the book: said from these sentences (reportInput), or, of things just begun, her line alone, which may be none (leadInput)
     * @param {string} [o.context] - for someone else than him: what they said, where (a fact in front of the voice)
     * @param {string} [o.target] - for someone else than him: whom and where, as the voice is told it
     * @param {string[]} [o.said] - for someone else than him: his words about them (their card's said)
     * @param {boolean} [o.again] - send again, as it was written, what did not go out last time (within 15 minutes) — unless his
     *   words about them changed since it was written: then it is written anew, with what he said now
     */
    async speak({ to = 'owner', about = '', facts = [], points = [], together = false, plan = null, images = [], unprompted = false, context = '', target = '', said = [], again = false } = {}) {
      const his = to === 'owner';
      // What is to be said as sentences: the book's (his things, a report of planFor's) and hers (points). Either makes
      // a report, and both make one report, said once.
      const must = mustOf(his && !plan?.underway ? plan?.must ?? [] : [], points);
      // What they said, for someone else: a fact in front of the voice, not her meaning (until 12-01 it went in as about).
      const theirs = his ? [] : [...[].concat(facts ?? []), String(context ?? '').trim()].filter(Boolean);
      if (unread(to)) return { status: 'held' };
      let out = null, looked = [];
      try {
        const mine = stickers();
        const has = (id) => mine.some((s) => s.id === id);
        // What did not go out last time, sent again as it was written (her choice, from the failed result): no new call.
        const saidKey = JSON.stringify([].concat(said ?? []));
        let kept = again && unsent?.to === to && Date.now() - unsent.at <= UNSENT_KEPT_MS ? unsent : null;
        if (kept && kept.said !== saidKey) { audit('say-again-rewritten', { to }); kept = null; again = false; } // written before what he said there now
        if (again && !kept) return { status: 'failed', why: '没有刚才没发出去的话可以再发' };
        if (kept) out = kept.out;
        else if (his && plan?.underway && !must.length) {
          // What he is in — a thing just begun, a thing stopped with him there: her line to what he said, knowing that
          // much (given and nothing back yet; stopped) — or nothing.
          out = await write(leadInput({ his: plan.his, about, stickers: mine, opened: plan.lead?.opened ?? true, stopped: Boolean(plan.lead?.stopped) }), { has, pictures: true });
          audit('say-lead', { lines: out.silent ? 0 : out.lines.length });
        } else if (must.length) {
          // A report: the sentences in her voice. A figure nobody gave it is written once more; the second time the
          // sentences go as they are — plain, and true. To him a report is said (what the book has is owed him, and
          // her points are what she chose to bring); to someone else she may still keep quiet, as in any line to them.
          const may = his ? plan?.may ?? [] : [];
          const input = his
            ? reportInput({ his: plan?.his ?? '', must, may, about, stickers: mine, unprompted, lead: plan?.lead ?? null, together })
            : reportInput({ must, about, stickers: mine, target, facts: theirs, said, together });
          const given = [his ? plan?.his ?? '' : '', about, ...theirs, ...[].concat(said ?? []), ...must, ...may].join('\n');
          audit('say-report', { to, book: his ? plan?.must?.length ?? 0 : 0, points: pointsOf(points).length, sentences: must.length, ...(together ? { together: true } : {}) });
          for (let attempt = 0; attempt < 2; attempt++) {
            out = await write(input, { has, pictures: true });
            if (out.silent && !his) break;
            const extra = out.silent ? ['(nothing)'] : unfounded(out.lines, given);
            if (!extra.length) break;
            audit('say-unfounded', { extra: extra.slice(0, 8), attempt });
            if (attempt === 1) { out = tidy(parseSaid(must.join('\n'), { has, pictures: false })); audit('say-plain', { lines: out.lines.length }); }
          }
        } else {
          const dialogue = his ? recent(historyLines) : [];
          // What she said to him back then on the same kind of thing: found by his last words (by what she has to say,
          // when he has said nothing), from before the lines she is shown; waited for a short while, never for long.
          let before = [];
          if (his) {
            const oldest = Math.min(...dialogue.map((l) => Number(l.at) || Infinity));
            const q = unprompted ? about : ([...dialogue].reverse().find((l) => l.who === 'owner')?.text ?? about);
            let timer;
            before = await Promise.race([Promise.resolve().then(() => past(String(q ?? ''), { before: oldest })).catch(() => []), new Promise((r) => { timer = setTimeout(() => r(null), pastWaitMs); timer.unref?.(); })]);
            clearTimeout(timer);
            if (before !== null && !Array.isArray(before)) before = [];
            if (before === null) { audit('say-past-late', { ms: pastWaitMs }); before = []; }
            if (before.length) audit('say-past', { n: before.length, ats: before.map((x) => x.at) });
          }
          looked = before;
          const input = sayInput({ dialogue, stickers: mine, facts: his ? facts : theirs, said: his ? [] : said, about, target: his ? '' : target, unprompted, past: before, now: clock(), quietSince: quietSinceOf(dialogue, unprompted) });
          out = await write(input, { has, pictures: true });
        }
        // One message, as she asked: what was written goes out as one, its lines kept (outlet / qq.js put them back).
        // Words kept from last time went as they were written.
        if (together && !kept && !out.silent && out.lines.length > 1) out = { ...out, lines: [out.lines.join(WITHIN)] };
        // [不回] is the whole of it: nothing goes, the pictures the caller gave with it neither (until 12-01 they went alone).
        if (out.silent) { audit('say-silent', { to, ...(images?.length ? { images: images.length } : {}) }); return { status: 'silent' }; }
        const pictures = [...out.images, ...[].concat(images ?? []).filter(Boolean)];
        if (unread(to)) { audit('say-held', { to, lines: out.lines.length }); return { status: 'held' }; }
        const r = await send({ to, text: out.lines.join('\n'), images: pictures });
        unsent = null;
        if (looked.length) used({ said: r?.said ?? out.lines, past: looked });
        // What went out is told piece by piece: a picture that did not go (r.failed) is kept apart from the words that did.
        audit('said', { to, lines: (r?.said ?? out.lines).length, images: (r?.images ?? pictures).length, ...(r?.interrupted ? { interrupted: true } : {}), ...(r?.failed?.length ? { failedImages: r.failed.length } : {}) });
        return { status: 'said', said: r?.said ?? out.lines, images: r?.images ?? pictures, ...(r?.interrupted ? { interrupted: true, unsent: r.unsent ?? [] } : {}), ...(r?.failed?.length ? { failed: r.failed } : {}) };
      } catch (err) {
        // Written, and nothing of it went out: what was written is kept, and she is told it as it is — whether to send
        // it again as it was, say it otherwise or leave it is hers (11-27: a send failed on waking and was written anew).
        const lines = out && !out.silent ? out.lines : [];
        if (lines.length) unsent = { to, out, at: Date.now(), said: JSON.stringify([].concat(said ?? [])) };
        audit('say-failed', { to, error: String(err?.message ?? err).slice(0, 200), ...(err?.outcome ? { outcome: err.outcome.kind } : {}), ...(lines.length ? { unsent: lines.length } : {}), ...(again ? { again: true } : {}) });
        return { status: 'failed', why: String(err?.message ?? err), ...(lines.length ? { unsent: lines } : {}), ...(err?.outcome ? { outcome: err.outcome } : {}) };
      }
    },
    /** Words for her hands to type somewhere (a comment, a post, a reply in an app): the text only, '' when she would rather not. */
    async compose({ about = '', where = '' } = {}) {
      const out = await write(sayInput({ about, where: where || '手机上的一个输入框' }), { has: () => false, pictures: false });
      return out.silent ? '' : unfold(out.lines.join('\n'));
    },
  };
}
