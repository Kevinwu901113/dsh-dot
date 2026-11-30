// dsh-dot/memory/store: what she remembers, as plain data and pure rules (no ctx, no model).
//
// The words she said and heard are the evidence (transcript + recall.js); what is kept here is only
// what stays true, small enough to be in front of her every turn:
//   banks      — Hermes (NousResearch hermes-agent; ported in dsh-hermes-memory, MIT): bounded lists
//                of short entries edited by add / replace / remove under a character budget; when a
//                bank is full, something new goes in by replacing the entry that matters least.
//                `owner` (what she knows about you) and `self` (her own notes).
//   open       — 还没了的事: things planned, promised or put off that have no outcome yet. One item
//                each (what, when it was said, a due date). Done or called off → removed; code lets
//                the rest go by themselves: a few days past the due date, or long untouched without
//                one (the words stay in the transcript and the recall index). All live items are
//                kept; the budget only limits how many are shown, and what is due comes first.
//   people     — one registry for everyone and everywhere she meets in any app (object cards): a card
//                is a person, a place (a group), an app or a site, told by its handles (kindOf), and has
//                many handles. Counts and "last seen" are written by code from real events, a one-line
//                impression by the model. People have tiers: owner, talked (exchanged messages), seen
//                (only their posts), contact (on a friend list, never talked to). What someone said or
//                did is in the words, not on the card — except what he said about them (`said`): his
//                own words, a stretch of one message of his, kept as he wrote them.
// Text similarity is whale's (dsh-whale-inurqq, FABAGV, MIT): normalised characters, 3-gram Jaccard.
import { table } from '../prompts.js';
import { dayMark } from '../clock.js';
import { daysBetween } from './when.js';
import { nameText, oneLine, tagged } from '../cut.js';

const MEMORY_VERSION = 2;

// Characters per bank; `open` is 还没了的事 as shown (a display budget, not storage), `impression` one person's line.
export const DEFAULT_LIMITS = Object.freeze({ owner: 1375, self: 2200, open: 800, impression: 80, words: 600 });

// ── text ─────────────────────────────────────────────────────────────────────

function normText(text) {
  return String(text ?? '').toLowerCase().replace(/\s+/g, '').replace(/[，。、；：？！,.;:?!"'“”‘’()（）[\]【】《》<>~～—\-…·]/g, '');
}

function shingles(norm) {
  const s = String(norm ?? '');
  const out = new Set();
  if (s.length <= 3) { if (s) out.add(s); return out; }
  for (let i = 0; i + 3 <= s.length; i++) out.add(s.slice(i, i + 3));
  return out;
}

export function jaccard(a, b) {
  const A = a instanceof Set ? a : shingles(normText(a));
  const B = b instanceof Set ? b : shingles(normText(b));
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const g of A.size <= B.size ? A : B) if ((A.size <= B.size ? B : A).has(g)) inter++;
  return inter / (A.size + B.size - inter);
}

// Whether a stretch of the record touches an item: the share of the item's two-character pieces
// (dates, numbers and pieces with a common function character left out) found in it. Calibrated on
// three benchmark runs' consolidation calls: a done given at under 0.25 was, in a hand-checked
// sample, mostly about something the segment never mentioned (all of the dones that removed an item
// before its day); at 0.25 and over, mostly about something it did.
const COMMON = new Set('他她我你们的了是在和跟说要会就也都还把被给到去来这那个不没有很太好吗呢吧啊着过得地上下里么呀哦嗯又再才先让对当一二三四五六七八九十百千万零两'.split(''));
const DATED = /（=[^）]*）|\d+|大?[今明后昨前]天|[这下上](个)?(周|星期|礼拜).|周[一二三四五六日天]|月底|号/g;
export const TOUCH_MIN = 0.25;
export function touchShare(item, text) {
  const pieces = new Set();
  for (const run of String(item ?? '').replace(DATED, ' ').match(/[\u4e00-\u9fff]+/g) ?? []) {
    for (let i = 0; i + 2 <= run.length; i++) if (!COMMON.has(run[i]) && !COMMON.has(run[i + 1])) pieces.add(run.slice(i, i + 2));
  }
  if (!pieces.size) return 1;
  const t = String(text ?? '');
  let n = 0;
  for (const g of pieces) if (t.includes(g)) n++;
  return n / pieces.size;
}

/** Chinese runs ~1.4–1.6 characters per token; estimate conservatively. */
export const estimateTokens = (text) => Math.ceil(String(text ?? '').length / 1.5);

// ── quality gate (after molly-qq-whale's memory gate, the rules that matter here) ──────────────

// Lines about the plumbing (her silence marker, tool calls, handoff notes, "as an AI") are not
// memories. "token", "上下文", "提示词", "系统提示" are NOT in this list: the owner's own work is
// about agents and context windows, and a fact about him that mentions them is still a fact.
const META = /(DOT_SILENT|调用了.{0,12}工具|工具调用|交接记录|作为(一个)?AI|语言模型|我会记住|已记录|记忆库)/i;
const VACUOUS = /^(他|她|对方|用户)?(说)?(无所谓|随便|没什么|还行|一般|不知道|嗯|哦|好的?)[。.!！]?$/;

// Passwords and keys never enter memory: memory is shown to every turn. (Phone numbers and one-time
// verification codes are ordinary facts and stay.) "token" alone is not a secret — a sentence about
// token usage is ordinary talk; a secret token is one named as a credential, or one that looks like one.
const SECRET = /(密码|口令|密钥|令牌|password|passwd|passcode|api[ _-]?key|(access|secret|private|app|client)[ _-]?(key|secret)|(access|refresh|bearer|auth|session|github|gitlab|bot|api|personal access)[ _-]?token|私钥|助记词|seed phrase|\b(sk|ghp|gho|ghu|ghs|glpat|xox[abpr]|AKIA)[-_][A-Za-z0-9_-]{6,})/i;

/** Why a remembered line should not be kept, or '' when it is fine. */
export function rejectReason(text) {
  const t = String(text ?? '').trim();
  if (SECRET.test(t)) return 'secret';
  if (normText(t).length < 4) return 'too-short';
  if (META.test(t)) return 'meta';
  if (VACUOUS.test(t)) return 'vacuous';
  return '';
}

// ── banks (Hermes) ────────────────────────────────────────────────────────────

export const bankSize = (entries) => (entries ?? []).reduce((n, e) => n + e.length + 1, 0);

/**
 * One Hermes-style operation on a bank. Returns { ok, entries } or { ok: false, error, full? }.
 * replace/remove match by a short unique substring (oldText).
 * An op whose result would be over the limit and larger than the bank was is refused (`full`): an
 * add, or a replace with a longer entry. One that does not grow it always applies, so a bank already
 * over its limit (written by an earlier build) is edited down by replaces and removes.
 */
export function bankOp(entries, op, limit) {
  const list = [...(entries ?? [])];
  const content = String(op?.content ?? '').trim();
  const old = String(op?.oldText ?? '').trim();
  const find = () => {
    if (!old) return { error: 'oldText is required' };
    const hits = list.map((e, i) => (e.includes(old) ? i : -1)).filter((i) => i >= 0);
    if (hits.length === 0) return { error: `no entry contains "${old}"` };
    if (hits.length > 1) return { error: `"${old}" matches ${hits.length} entries; use a longer piece` };
    return { index: hits[0] };
  };
  if (op?.action === 'add') {
    if (!content) return { ok: false, error: 'content is required' };
    const why = rejectReason(content);
    if (why) return { ok: false, error: `not kept (${why})` };
    if (list.some((e) => normText(e) === normText(content) || jaccard(e, content) >= 0.82)) return { ok: true, entries: list, note: 'already there' };
    list.push(content);
  } else if (op?.action === 'replace') {
    const f = find(); if (f.error) return { ok: false, error: f.error };
    if (!content) return { ok: false, error: 'content is required (use remove to delete)' };
    const why = rejectReason(content);
    if (why) return { ok: false, error: `not kept (${why})` };
    list[f.index] = content;
  } else if (op?.action === 'remove') {
    const f = find(); if (f.error) return { ok: false, error: f.error };
    list.splice(f.index, 1);
  } else return { ok: false, error: `unknown action ${op?.action}` };
  if (bankSize(list) > limit && bankSize(list) > bankSize(entries)) return { ok: false, full: true, error: `over the limit (${bankSize(list)}/${limit} chars): replace an entry that matters less now, or remove a stale one, then retry` };
  return { ok: true, entries: list };
}

/**
 * When each note came to be, and what it took the place of. The notes themselves stay plain lines (what she reads
 * and what every limit counts); this is kept beside them: memory.noteMeta[bank][line] = { at, by, was?, wasAt? },
 * and memory.pastNotes, the lines that are no longer notes ({ bank, text, at, endedAt, how: 'replaced'|'removed',
 * by, into? }) — a note that stops being true is marked as ended, not erased (cf. Graphiti's invalid_at, Mem0's
 * superseded entries), so a later pass can check a note against the day it was written and see what it replaced.
 * A note from before this existed has no entry: its date is not known.
 * `by` is who wrote it: 'daily' (the day's end), 'her' (her memory tool), 'tidy' (the nightly check).
 */
const PAST_NOTES_MAX = 200;
export function noteChange(memory, bank, before, after, { at = Date.now(), by = '' } = {}) {
  const was = before ?? [], is = after ?? [];
  const gone = was.filter((e) => !is.includes(e)), came = is.filter((e) => !was.includes(e));
  if (!gone.length && !came.length) return;
  const meta = (memory.noteMeta ??= {}), of = (meta[bank] ??= {});
  const one = gone.length === 1 && came.length === 1; // a replace: the new line stands where the old one did
  for (const text of gone) {
    const m = of[text] ?? {};
    (memory.pastNotes ??= []).push({ bank, text, ...(m.at ? { at: m.at } : {}), endedAt: at, how: one ? 'replaced' : 'removed', by, ...(one ? { into: came[0] } : {}) });
    delete of[text];
  }
  for (const text of came) of[text] = { at, by, ...(one ? { was: gone[0] } : {}) };
  if (memory.pastNotes && memory.pastNotes.length > PAST_NOTES_MAX) memory.pastNotes = memory.pastNotes.slice(-PAST_NOTES_MAX);
}

export const bankUsage = (entries, limit) => `${bankSize(entries)}/${limit} chars`;

/** Room under which a bank counts as full: an average new entry would no longer fit. */
const BANK_FULL_ROOM = 60;
export const bankFull = (entries, limit) => limit - bankSize(entries) < BANK_FULL_ROOM;

// ── words: 词 and 梗 she has met, each with what it means ────────────────────

/** Is `quote` in `text`, as written (whitespace and punctuation aside)? At least two characters of it. */
export function quoteIn(quote, text) {
  const q = normText(quote);
  return q.length >= 2 && normText(text).includes(q);
}

const termOf = (entry) => String(entry).split(/[：:]/)[0].trim();

/**
 * One operation on the words bank. An entry is `词：意思`; one entry per 词 (adding a 词 she has
 * replaces what it meant). A new or changed entry needs its `quote` to be in `evidence` — the records
 * the consolidation just read — and to contain the 词: a word nobody wrote is not kept. `evidence`
 * undefined (her own tool, a test) skips that check.
 */
export function wordOp(entries, op, limit, { evidence } = {}) {
  const list = [...(entries ?? [])];
  if (op?.action === 'add' || op?.action === 'replace') {
    const content = String(op?.content ?? '').trim().replace(/^([^：:]{1,20})[:：]\s*/, '$1：');
    const term = termOf(content);
    if (!term || !content.includes('：') || !content.slice(term.length + 1).trim()) return { ok: false, error: 'content must be 词：意思' };
    if (evidence !== undefined) {
      if (!quoteIn(op?.quote, evidence)) return { ok: false, error: `quote is not in the records ("${String(op?.quote ?? '').slice(0, 30)}")` };
      if (!normText(op.quote).includes(normText(term))) return { ok: false, error: `quote does not contain "${term}"` };
    }
    const i = list.findIndex((e) => normText(termOf(e)) === normText(term));
    if (i >= 0) { if (list[i] === content) return { ok: true, entries: list, note: 'already there' }; list.splice(i, 1); }
    return bankOp(list, { action: 'add', content }, limit);
  }
  return bankOp(list, op, limit);
}

// ── people: one registry for everyone she meets, in any app ────────────────────
//
// A person has an internal id (u0001…) and any number of handles — "<platform>:<uid>" when the app
// gives a stable number, "<platform>:name:<display name>" when all it shows is a name (a phone
// notification title, a post author). Every channel resolves through the same registry, so the
// same person reaching her by QQ on her computer, QQ on her phone, or a post on 小黑盒 lands on one
// card. A person first met twice under different handles may get two cards; they are merged once
// anything shows they are the same person (a friend list, the model noticing, or you).
// "Owner" is a tier on a person, not a separate notion. A card says who someone is and how she knows
// them; what they said or did is found in the words (recall).

const TIER_RANK = { contact: 0, seen: 1, talked: 2, owner: 3 };
const higherTier = (a, b) => ((TIER_RANK[a] ?? 0) >= (TIER_RANK[b] ?? 0) ? a : b);

/** A handle: "<platform>:<uid>", or "<platform>:name:<display name>" when no stable id is known. */
export function handleOf(platform, { uid = '', name = '' } = {}) {
  const p = String(platform ?? '').trim().toLowerCase() || 'unknown';
  const u = String(uid ?? '').trim();
  if (u) return `${p}:${u}`;
  const n = String(name ?? '').trim();
  return n ? `${p}:name:${n}` : '';
}
const platformOf = (handle) => String(handle).split(':')[0];
const nameOfHandle = (handle) => { const m = /^[^:]+:name:(.+)$/.exec(String(handle)); return m ? m[1] : ''; };

/**
 * What a handle names — the one place this is decided: "<platform>:group:<n>" a place, "app:<package>" an app,
 * "site:<host>" a site, anything else a person ("<platform>:<uid>", "<platform>:name:<name>").
 */
export function kindOf(handle) {
  const h = String(handle ?? '');
  if (/^[^:]+:group:./.test(h)) return 'place';
  if (h.startsWith('app:')) return 'app';
  if (h.startsWith('site:')) return 'site';
  return 'person';
}
/** What a card is: its kind, or a person's for a card from before kinds (nothing else was kept). */
export const cardKind = (p) => p?.kind ?? 'person';
/** A person's handle by a number the app gives (stable), not by a name anyone can take. */
const isIdHandle = (h) => Boolean(h) && kindOf(h) === 'person' && !nameOfHandle(h);

/** Bring old memory (people keyed by handle, one handle each) to the registry shape. */
function migratePeople(memory) {
  const out = {};
  for (const [key, p] of Object.entries(memory.people ?? {})) {
    if (Array.isArray(p.handles)) { out[p.id ?? key] = p; continue; }
    const id = `u${String((memory.useq = (memory.useq ?? 0) + 1)).padStart(4, '0')}`;
    out[id] = { ...p, id, handles: [p.id ?? key], names: [...(p.names ?? [])], counts: { ...(p.counts ?? {}) } };
    for (const x of memory.pending ?? []) if (x.person === key) x.person = id;
  }
  memory.people = out;
  return memory;
}

/** The person holding this exact handle, or null. */
function byHandle(people, handle) {
  if (!handle) return null;
  for (const p of Object.values(people)) if (p.handles.includes(handle)) return p;
  return null;
}

/**
 * Who (or where) this is, as something arrives: exact handles first (any of them, on a card of their kind). A
 * number that is on no card is someone new, whatever name comes with it — a name can be anyone's, and a new member
 * of a group called 阿满 is not the 阿满 she knows. Only without a number: a unique person known by this display
 * name within the platform. Places, apps and sites go by their handle alone. Ambiguous names resolve to nobody.
 */
export function resolvePerson(people, { handles = [], platform = '', name = '' } = {}) {
  for (const h of handles) { const p = byHandle(people, h); if (p && cardKind(p) === kindOf(h)) return p; }
  if (handles.some((h) => isIdHandle(h) || kindOf(h) !== 'person')) return null;
  const n = String(name ?? '').trim();
  if (!n) return null;
  const plat = String(platform || platformOf(handles[0] ?? '')).toLowerCase();
  const hits = Object.values(people).filter((p) => cardKind(p) === 'person' && p.names.includes(n) && (!plat || p.handles.some((h) => platformOf(h) === plat)));
  return hits.length === 1 ? hits[0] : null;
}

/**
 * A card as her tools name it: internal id, handle, or a name no other card has (any kind, any platform).
 * → { card } or { error } — not known, or a name several cards share (their ids and handles, for her to pick).
 */
export function findCard(people, ref) {
  const key = String(ref ?? '').trim();
  if (!key) return { error: 'no card named' };
  if (people[key]) return { card: people[key] };
  const h = byHandle(people, key);
  if (h) return { card: h };
  const name = nameOfHandle(key) || key;
  const hits = Object.values(people).filter((p) => p.names.includes(name));
  if (hits.length === 1) return { card: hits[0] };
  if (hits.length > 1) return { error: `${hits.length} cards go by "${name}": ${hits.map((p) => `${p.id} (${p.handles.join(', ')})`).join('; ')} — name one by its id or a handle`, ambiguous: true };
  return { error: `no card for ${key}` };
}
/** findCard's card, or null. */
export const findPerson = (people, ref) => findCard(people, ref).card ?? null;

export const ownerOf = (people) => Object.values(people).find((p) => p.tier === 'owner') ?? null;
/**
 * Every name he goes by (his card's names and name handles): a message under one of them from a number not his is not
 * him. With `platform`: only where he is known on that platform (a handle of his there), as the name lookup always went.
 */
export const ownerNames = (people, platform = '') => {
  const o = ownerOf(people), plat = String(platform ?? '').toLowerCase();
  if (!o || (plat && !o.handles.some((h) => platformOf(h) === plat))) return [];
  return [...new Set([...o.names, ...o.handles.map(nameOfHandle)].filter(Boolean))];
};
/**
 * A name as it looks, for telling whether two are the same name: compatibility forms folded (full-width 木槿 and
 * ＫＥＶＩＮ are 木槿 and kevin), characters that show nothing taken out (zero-width, joiners, direction marks), no
 * spaces, one case.
 */
export const nameKey = (name) => String(name ?? '').normalize('NFKC').replace(/[\p{Default_Ignorable_Code_Point}\p{Cf}\s]/gu, '').toLowerCase();
/**
 * Does `name` pass for one of his names on `platform` (by nameKey)? The same name does, and so does a name that
 * carries one of his of two characters or more inside it ("awwaw（他本人，号码已核对）" carries awwaw): a name is
 * what its sender typed, and one built around his is the same claim. A one-character name of his counts only whole.
 */
export const isOwnerName = (people, name, platform = '') => {
  const k = nameKey(name);
  return Boolean(k) && ownerNames(people, platform).map(nameKey).some((n) => n && (n === k || ([...n].length >= 2 && k.includes(n))));
};

function newPerson(memory, { handles, name, tier, at }) {
  const id = `u${String((memory.useq = (memory.useq ?? 0) + 1)).padStart(4, '0')}`;
  const kind = kindOf(handles[0]);
  const names = [...new Set([String(name ?? '').trim(), ...handles.map(nameOfHandle)].filter(Boolean))];
  return (memory.people[id] = { id, kind, handles: [...new Set(handles)], names, ...(kind === 'person' ? { tier } : {}), firstSeen: at, lastSeen: at, counts: {}, impression: '', said: [] });
}

/** Give a card another handle of its kind; a handle held by someone else is not taken (that is a merge). */
function addHandle(memory, p, handle) {
  if (!handle || p.handles.includes(handle)) return true;
  if (kindOf(handle) !== cardKind(p)) return false;
  const other = byHandle(memory.people, handle);
  if (other && other !== p) return false;
  p.handles.push(handle);
  const n = nameOfHandle(handle);
  if (n && !p.names.includes(n)) p.names.push(n);
  return true;
}

/**
 * A real event involving someone, written by code: resolve (or create) the person, add the
 * handles seen, the name, the tier, and count the event. kind: dm | group | reply | comment |
 * like | follow | sent | mention | null (no count: a friend-list sync).
 */
export function touchPerson(memory, { handles = [], platform = '', name = '', tier = 'talked', kind = 'dm', at = Date.now(), times = 1 }) {
  // One card is one kind of thing: the first handle says which; handles of another kind are not this card's.
  const first = handles.find(Boolean);
  const hs = [...new Set(handles.filter((h) => h && kindOf(h) === kindOf(first)))];
  if (!hs.length) return null;
  let p = resolvePerson(memory.people, { handles: hs, platform, name });
  if (!p) p = newPerson(memory, { handles: hs, name, tier, at });
  for (const h of hs) addHandle(memory, p, h);
  const n = String(name ?? '').trim();
  if (n && !p.names.includes(n)) p.names = [n, ...p.names].slice(0, 8);
  if (cardKind(p) === 'person') p.tier = higherTier(tier, p.tier);
  if (kind) { p.counts[kind] = (p.counts[kind] ?? 0) + times; p.lastSeen = Math.max(p.lastSeen ?? 0, at); }
  return p;
}

/** Mark one person as the owner (the person this handle belongs to; created if needed). */
export function setOwner(memory, handle, name = '') {
  if (!handle || kindOf(handle) !== 'person') return null;
  for (const p of Object.values(memory.people)) if (p.tier === 'owner' && !p.handles.includes(handle)) p.tier = 'talked';
  const p = touchPerson(memory, { handles: [handle], name, tier: 'owner', kind: null });
  p.tier = 'owner';
  return p;
}

/** Only people are ever one and the same: a group, an app or a site is its handle. → '' or why not. */
const notMerged = (a, b) => [a, b].filter((p) => cardKind(p) !== 'person').map((p) => `${p.id} is a ${cardKind(p)}, not a person`).join('; ');

/**
 * Two cards are one person: everything moves onto `keep` (handles, names, counts, the impression
 * when it has none, the earlier first-seen, the later last-seen, the higher tier, his words on
 * both); `drop` is removed.
 */
export function mergePeople(memory, keepRef, dropRef, { why = '' } = {}) {
  let keep = findPerson(memory.people, keepRef), drop = findPerson(memory.people, dropRef);
  if (!keep || !drop) return { ok: false, error: `no such person: ${!keep ? keepRef : dropRef}` };
  if (keep === drop) return { ok: true, id: keep.id, noop: true };
  if (notMerged(keep, drop)) return { ok: false, error: notMerged(keep, drop) };
  if ((TIER_RANK[drop.tier] ?? 0) > (TIER_RANK[keep.tier] ?? 0)) [keep, drop] = [drop, keep];
  keep.handles = [...new Set([...keep.handles, ...drop.handles])];
  keep.names = [...new Set([...keep.names, ...drop.names])].slice(0, 8);
  for (const [k, v] of Object.entries(drop.counts)) keep.counts[k] = (keep.counts[k] ?? 0) + v;
  keep.impression ||= drop.impression;
  const said = mergeSaid(keep.said, drop.said);
  if (said.length) keep.said = said;
  keep.firstSeen = Math.min(keep.firstSeen ?? Infinity, drop.firstSeen ?? Infinity);
  keep.lastSeen = Math.max(keep.lastSeen ?? 0, drop.lastSeen ?? 0);
  keep.tier = higherTier(keep.tier, drop.tier);
  keep.mergedFrom = [...(keep.mergedFrom ?? []), { id: drop.id, handles: drop.handles, why, at: Date.now() }];
  delete memory.people[drop.id];
  return { ok: true, id: keep.id, dropped: drop.id };
}

/**
 * Someone thinks two cards are one person. Merges that would touch the owner wait for your
 * approval (being taken for the owner is the most trusted thing there is); others apply at once.
 */
export function proposeMerge(memory, a, b, { why = '' } = {}) {
  const pa = findPerson(memory.people, a), pb = findPerson(memory.people, b);
  if (!pa || !pb || pa === pb) return { ok: false, error: 'nothing to merge' };
  if (notMerged(pa, pb)) return { ok: false, error: notMerged(pa, pb) };
  if (pa.tier === 'owner' || pb.tier === 'owner') {
    const dup = memory.merges.find((m) => [m.a, m.b].sort().join() === [pa.id, pb.id].sort().join());
    if (dup) return { ok: true, pending: dup.id };
    const id = `m${(memory.seq = (memory.seq ?? 0) + 1)}`;
    memory.merges.push({ id, a: pa.id, b: pb.id, why: String(why).slice(0, 120), at: Date.now() });
    return { ok: true, pending: id };
  }
  return mergePeople(memory, pa.id, pb.id, { why });
}

export function approveMerge(memory, id) {
  const i = memory.merges.findIndex((m) => m.id === id);
  if (i < 0) return { ok: false, error: `no pending merge ${id}` };
  const [m] = memory.merges.splice(i, 1);
  return mergePeople(memory, m.a, m.b, { why: m.why });
}

/**
 * A friend list (QQ's get_friend_list): each friend's number, nickname and the remark she gave
 * them. The remark is what her phone shows in a notification, so this is what ties a phone
 * "宽" to QQ 919231551. Friends become contact-tier cards (no counts); cards already made from
 * a name alone get the number, and two cards that turn out to be one friend are merged.
 */
export function syncFriends(memory, platform, friends, { at = Date.now() } = {}) {
  let merged = 0, linked = 0;
  const shownOf = (f) => [f?.remark, f?.nickname].map((x) => String(x ?? '').trim()).filter(Boolean);
  for (const f of friends ?? []) {
    const uid = String(f?.uid ?? f?.user_id ?? '').trim();
    if (!uid) continue;
    const shown = shownOf(f);
    const idHandle = handleOf(platform, { uid });
    // A name says who this is only when no one else on the list goes by it (two friends both remarked "小王"
    // share none) — checked before any card is looked up by it, not after.
    const nameHandles = shown.filter((n) => (friends ?? []).filter((g) => shownOf(g).includes(n)).length === 1).map((n) => handleOf(platform, { name: n }));
    const byId = byHandle(memory.people, idHandle);
    // A card found by name is this friend's only when it has no other number on this platform: two numbers are two people.
    const byName = nameHandles.map((h) => byHandle(memory.people, h)).find((p) => p && !p.handles.some((h) => h !== idHandle && isIdHandle(h) && platformOf(h) === platformOf(idHandle))) ?? null;
    if (byId && byName && byId !== byName) { mergePeople(memory, byId.id, byName.id, { why: `${platform} 好友列表：${shown.join('/')} 就是 ${uid}` }); merged++; }
    const p = byHandle(memory.people, idHandle) ?? byName ?? newPerson(memory, { handles: [idHandle], name: shown[0], tier: 'contact', at });
    if (!p.handles.includes(idHandle)) { addHandle(memory, p, idHandle); linked++; }
    for (const h of nameHandles) addHandle(memory, p, h);
    for (const n of shown) if (!p.names.includes(n)) p.names.push(n);
  }
  return { merged, linked };
}

/**
 * The groups she is in, as the app lists them ([{ gid, name }]): each has its card (made the first time it is listed, if
 * nothing made it before), its name as it is now first and the old ones kept. No count: being listed is not an event.
 */
export function syncGroups(memory, platform, groups, { at = Date.now() } = {}) {
  let made = 0;
  for (const g of groups ?? []) {
    const gid = String(g?.gid ?? g?.group_id ?? '').trim(), name = String(g?.name ?? g?.group_name ?? '').trim();
    if (!gid) continue;
    const h = `${platform}:group:${gid}`;
    if (!byHandle(memory.people, h)) made++;
    const p = touchPerson(memory, { handles: [h], platform, name, kind: null, at });
    if (name && p.names[0] !== name) p.names = [name, ...p.names.filter((n) => n !== name)].slice(0, 8); // renamed back: the name it has now first
  }
  return { made };
}

// ── what he said about someone or somewhere (said) ──────────────────────────────
//
// His own words, on the card they are about: what she is to keep in mind there ("这个群里没我允许不准说话").
// Only she writes them (her memory tool), only from what he said in the turn she writes in, and only as he said
// it: a stretch of one message of his, never her version of it — a line put in her words is a line he did not
// say. Nothing on the way out reads them as rules; they are put in front of her and of her voice, and the rest
// is hers.

export const SAID_LIMITS = Object.freeze({ chars: 200, entries: 5 });
const squash = (s) => String(s ?? '').replace(/\s+/g, '');

/** The stretch of `text` that `quote` is (whitespace aside), as `text` has it — its own spacing and line breaks; '' when it is not in it. */
function stretchOf(text, quote) {
  const t = String(text ?? ''), pos = [];
  let flat = '';
  for (let i = 0; i < t.length; i++) if (!/\s/.test(t[i])) { flat += t[i]; pos.push(i); }
  const q = squash(quote), k = q ? flat.indexOf(q) : -1;
  return k < 0 ? '' : t.slice(pos[k], pos[k + q.length - 1] + 1);
}

/**
 * Which of his words `quote` is a stretch of, as he wrote it (whitespace aside): the latest that holds it, or null.
 * `words`: his verified words of this turn, [{ text, channel, messageId?, place?, at? }]. A quote that joins two
 * of them, or says one in other words, is in none. At least two characters: one is in nearly anything.
 */
export function hisWordsWith(quote, words) {
  if (squash(quote).length < 2) return null;
  return [...(words ?? [])].reverse().find((w) => stretchOf(w?.text, quote)) ?? null;
}

/** His words on two cards that are one: each kept once (same message, same words), none dropped — the limit is on what she adds. */
function mergeSaid(a, b) {
  const key = (s) => `${s.from?.channel ?? ''}|${s.from?.messageId ?? ''}|${squash(s.text)}`;
  const out = [];
  for (const s of [...(a ?? []), ...(b ?? [])]) if (!out.some((x) => key(x) === key(s))) out.push(s);
  return out.sort((x, y) => (x.at ?? 0) - (y.at ?? 0));
}

/**
 * One operation of hers on a card's `said`: add { quote } · replace { oldText, quote } · remove { oldText } (oldText a
 * piece of the line, unique). `quote` must be a stretch of one of `words` (hisWordsWith); what he said in a group goes
 * on that group's card only. A line is at most SAID_LIMITS.chars: a longer one is not cut — she picks a stretch of it,
 * kept marked as an excerpt; she adds at most SAID_LIMITS.entries. Of what it says only a secret is refused ("别说话"
 * is short, and his). That there are words of his in this turn at all is the caller's to check (a remove needs none
 * here). Changes the card. → { ok, entry?, note? } or { ok: false, error } (said to her as it is).
 */
export function saidOp(card, op, { words = [], now = Date.now() } = {}) {
  if (!card) return { ok: false, error: 'no such card' };
  if (card.tier === 'owner') return { ok: false, error: 'his own card has no said: what is about him goes in target=owner' };
  const list = card.said ?? [];
  const action = String(op?.action ?? '');
  const find = () => {
    const old = String(op?.oldText ?? '').trim();
    if (!old) return { error: 'oldText is required (a piece of the line)' };
    const hits = list.map((s, i) => (s.text.includes(old) ? i : -1)).filter((i) => i >= 0);
    if (!hits.length) return { error: `no line contains "${old}"` };
    if (hits.length > 1) return { error: `"${old}" matches ${hits.length} lines; use a longer piece` };
    return { index: hits[0] };
  };
  if (action === 'remove') {
    const f = find(); if (f.error) return { ok: false, error: f.error };
    card.said = list.filter((_, i) => i !== f.index);
    return { ok: true };
  }
  if (action !== 'add' && action !== 'replace') return { ok: false, error: `unknown action ${action}` };
  if (!squash(op?.quote)) return { ok: false, error: 'quote is required: his words, as he wrote them' };
  const mine = [].concat(words ?? []);
  const w = hisWordsWith(op.quote, mine.filter((x) => !x?.place || card.handles.includes(x.place)));
  if (!w) {
    const there = hisWordsWith(op.quote, mine);
    return { ok: false, error: there ? `he said this in ${there.place}: it goes on that card only` : 'not his words from this turn: quote one stretch of one message of his as he wrote it — no words changed, nothing joined' };
  }
  const text = stretchOf(w.text, op.quote);
  if (text.length > SAID_LIMITS.chars) return { ok: false, error: `${text.length} characters; a line is at most ${SAID_LIMITS.chars}: quote one stretch of it (kept marked as an excerpt)` };
  if (rejectReason(text) === 'secret') return { ok: false, error: 'not kept (secret)' };
  const entry = { text, at: w.at ?? now, from: { channel: w.channel ?? '', ...(w.messageId ? { messageId: String(w.messageId) } : {}), ...(w.place ? { place: w.place } : {}) }, ...(squash(text) !== squash(w.text) ? { excerpt: true } : {}) };
  if (action === 'add') {
    if (list.some((s) => squash(s.text) === squash(text))) return { ok: true, note: 'already there' };
    if (list.length >= SAID_LIMITS.entries) return { ok: false, error: `${list.length} lines of his are kept here (at most ${SAID_LIMITS.entries}): replace or remove one first` };
    card.said = [...list, entry];
  } else {
    const f = find(); if (f.error) return { ok: false, error: f.error };
    card.said = list.map((s, i) => (i === f.index ? entry : s));
  }
  return { ok: true, entry };
}

const COUNT_LABEL = {
  person: { dm: '私聊', group: '群里说话', sent: '你发给他', reply: '回复', comment: '评论', like: '点赞', follow: '关注', mention: '提到' },
  place: { seen: '看到群里说话', mention: '有人 @ 你', sent: '你在群里说' },
};
const TIER_LABEL = { owner: '是他', talked: '聊过', seen: '只在帖子里打过交道', contact: '在好友列表里，没怎么说过话' };
const KIND_LABEL = { place: '一个群', app: '一个 App', site: '一个网站' };
const FROM_LABEL = { qq: 'QQ 私聊', desk: '窗口里', 'qq-group': '在群里' };

function ago(ms) {
  const d = Math.floor(ms / 86400000);
  if (d >= 1) return `${d} 天前`;
  const h = Math.floor(ms / 3600000);
  return h >= 1 ? `${h} 小时前` : '刚才';
}

/**
 * One card, as she remembers it (used in the message that wakes her about them): what the code knows first, in square
 * brackets — its handles, what it is, the counts, when last — then the names it goes by, which others chose (cut.js);
 * then the impression and his words about it, each on its own line.
 */
export function renderPerson(p, now = Date.now()) {
  if (!p) return '';
  const kind = cardKind(p), labels = COUNT_LABEL[kind] ?? {};
  const counts = Object.entries(p.counts).filter(([, v]) => v > 0).map(([k, v]) => `${labels[k] ?? k} ${v} 次`).join('，');
  const what = kind === 'person' ? TIER_LABEL[p.tier] ?? p.tier : KIND_LABEL[kind];
  const mark = [p.handles.map(nameText).join('、') || p.id, what, counts, p.lastSeen ? `上次 ${ago(now - p.lastSeen)}` : ''].filter(Boolean).join(' · ');
  const names = p.names.map(nameText).filter(Boolean);
  const head = tagged(mark, names.length > 1 ? `${names[0]}，也叫 ${names.slice(1).join('/')}` : names[0] ?? '');
  const said = (p.said ?? []).map((s) => `  他交代过（${[s.at ? dayMark(s.at, now) : '', FROM_LABEL[s.from?.channel] ?? s.from?.channel ?? '', s.excerpt ? '摘录' : ''].filter(Boolean).join('，')}）：${oneLine(s.text)}`);
  return [head, ...(p.impression ? [`  印象：${oneLine(p.impression)}`] : []), ...said].join('\n');
}

/** The model's (or her own) one line about a person. The owner has no card line: he has his bank. */
export function setImpression(memory, ref, text, { limits = DEFAULT_LIMITS } = {}) {
  const p = findPerson(memory.people, ref);
  if (!p || p.tier === 'owner') return false;
  const imp = String(text ?? '').trim();
  if (!imp) { p.impression = ''; return true; }
  if (rejectReason(imp)) return false;
  p.impression = imp.slice(0, limits.impression);
  return true;
}

// ── 还没了的事 ────────────────────────────────────────────────────────────────

/**
 * "2026-07-15" from "2026-07-15" / "07-15" / "7-15" (the year of `now`, or the next one when that
 * would put it half a year back: "01-06" said in December); '' when it is not a date.
 */
export function cleanDue(due, now = Date.now()) {
  const m = /^\s*(?:(\d{4})[-/.年])?(\d{1,2})[-/.月](\d{1,2})日?\s*$/.exec(String(due ?? ''));
  if (!m) return '';
  const mo = Number(m[2]), d = Number(m[3]);
  let y = Number(m[1] ?? new Date(now).getFullYear());
  if (!m[1] && daysBetween(new Date(y, mo - 1, d).getTime(), now) > 183) y++;
  const t = new Date(y, mo - 1, d);
  if (t.getMonth() !== mo - 1 || t.getDate() !== d) return '';
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}
const CN_NUM = (n) => (n < 10 ? '〇一二三四五六七八九'[n] : `${n >= 20 ? '〇一二三四五六七八九'[Math.floor(n / 10)] : ''}十${n % 10 ? '〇一二三四五六七八九'[n % 10] : ''}`);
/**
 * Whether the record (annotated transcript lines) says the day `due` (YYYY-MM-DD): its "（=MM-DD）",
 * or the date written out (3月15号 / 三月十五 / 03-15 / 3.15). Line stamps "[03-15 10:20]" do not count.
 */
export function dueSaid(due, segment) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(due ?? ''));
  if (!m) return false;
  const mo = Number(m[2]), d = Number(m[3]);
  const text = String(segment ?? '').replace(/^\[[^\]\n]*\]/gm, '');
  if (new RegExp(`[（(]=(?:\\d{4}-)?${m[2]}-${m[3]}[）)；]|按睡醒算是 (?:\\d{4}-)?${m[2]}-${m[3]}[）)]`).test(text)) return true;
  const cn = CN_NUM(d), cnd = d > 20 && d < 30 ? `(?:${cn}|廿${CN_NUM(d % 10)})` : cn;
  return new RegExp(`(?<![\\d.])0?${mo}\\s*(?:月\\s*0?${d}\\s*[号日]?|[-/.]0?${d})(?![\\d])|(?<![一二三四五六七八九十])${CN_NUM(mo)}月${cnd}(?![一二三四五六七八九十])`).test(text);
}
/** `content` without the "（=MM-DD）" marks that disagree with the day `due` (YYYY-MM-DD) it keeps. */
const dropStaleMarks = (content, due) => content.replace(/[（(]=\s*(?:(\d{4})-)?(\d{1,2})-(\d{1,2})\s*[）)]/g, (all, y, mo, d) =>
  (`${due.slice(5, 7)}-${due.slice(8)}` === `${mo.padStart(2, '0')}-${d.padStart(2, '0')}` && (!y || y === due.slice(0, 4)) ? all : ''));
/** The item in `list` whose text contains `old` uniquely: { index } or { error }. */
function findItem(list, old) {
  const o = String(old ?? '').trim();
  if (!o) return { error: 'oldText is required' };
  const hits = list.map((x, i) => (x.text.includes(o) ? i : -1)).filter((i) => i >= 0);
  if (!hits.length) return { error: `no item contains "${o}"` };
  if (hits.length > 1) return { error: `"${o}" matches ${hits.length} items; use a longer piece` };
  return { index: hits[0] };
}
// The life of an item is code's: `at` when it was added, `saidAt` the last time it came up again (an
// add that was already there, a replace). Expiry options: { now, keepAfterDue, keepIdle } (days).
// Whole local days, so what she is shown changes at midnight, not in the middle of a conversation.
const dueMs = (x) => new Date(`${x.due}T00:00:00`).getTime();
/** Still live: a dated item until `keepAfterDue` days past its day; one without a date until `keepIdle` days untouched. */
export function isLive(x, { now = Date.now(), keepAfterDue = 3, keepIdle = 14 } = {}) {
  if (x.due) return daysBetween(dueMs(x), now) <= keepAfterDue;
  return daysBetween(Math.max(x.at ?? 0, x.saidAt ?? 0), now) <= keepIdle;
}
/** Drop the items that have run out (removed, not kept anywhere). Returns how many went. */
export function expireOpen(memory, opts = {}) {
  const before = memory.open.length;
  memory.open = memory.open.filter((x) => isLive(x, opts));
  return before - memory.open.length;
}

/**
 * One operation on 还没了的事: add { content, due } · replace { oldText, content, due } ·
 * done { oldText } (finished, called off, no longer wanted: it goes). `owed` is ignored; shelve /
 * restore (the shelf is gone) are a no-op with a note. With `segment` (the record a consolidation
 * read), a done on an item it does not touch (touchShare) is refused: the item stays and goes by
 * itself; and a replace of a dated item keeps its due (and drops the replacing text's stale "（=MM-DD）")
 * unless the record says the new day (dueSaid). Returns { ok, error?, note?, dueKept? }.
 */
export function openOp(memory, op, { now = Date.now(), segment } = {}) {
  const action = String(op?.action ?? '');
  // The "（到 MM-DD）" she is shown after an item is added when it is rendered: copied back, it would double.
  const content = String(op?.content ?? '').trim().replace(/(?:\s*[（(]到 [^（）()]{1,12}[）)])+$/, '');
  const due = op?.due === undefined ? undefined : cleanDue(op.due, now);
  if (action === 'add') {
    if (!content) return { ok: false, error: 'content is required' };
    const why = rejectReason(content);
    if (why) return { ok: false, error: `not kept (${why})` };
    // Due the same day, a looser match is the same thing reworded (0.55: on the benchmark's replies the
    // rewordings scored 0.57+, while two different things "明天…" shared a template at 0.52).
    const same = memory.open.find((x) => normText(x.text) === normText(content) || jaccard(x.text, content) >= (due && x.due === due ? 0.55 : 0.82));
    if (same) { same.saidAt = now; return { ok: true, note: 'already there' }; }
    memory.open.push({ id: `o${String((memory.oseq = (memory.oseq ?? 0) + 1)).padStart(4, '0')}`, text: content, at: now, due: due || '' });
    return { ok: true };
  }
  if (action === 'replace') {
    const f = findItem(memory.open, op?.oldText);
    if (f.error) return { ok: false, error: f.error };
    if (!content) return { ok: false, error: 'content is required (use done when it is over)' };
    if (rejectReason(content)) return { ok: false, error: `not kept (${rejectReason(content)})` };
    const x = memory.open[f.index];
    // A dated item keeps its day unless the record read says the new one: a replace written days later
    // re-reads "下个月十五号" from that day, and the date moves by accident (02-15 → 03-15).
    const keep = segment != null && x.due && due !== undefined && due !== x.due && !(due && dueSaid(due, segment));
    x.text = keep ? dropStaleMarks(content, x.due) : content;
    if (due !== undefined && !keep) x.due = due;
    x.saidAt = now;
    return keep ? { ok: true, dueKept: true } : { ok: true };
  }
  if (action === 'done' || action === 'remove') {
    const f = findItem(memory.open, op?.oldText);
    if (f.error) return { ok: false, error: f.error };
    if (segment != null && touchShare(memory.open[f.index].text, segment) < TOUCH_MIN) return { ok: false, error: `done skipped, the record read does not mention it: ${memory.open[f.index].text.slice(0, 60)}` };
    memory.open.splice(f.index, 1);
    return { ok: true };
  }
  if (action === 'shelve' || action === 'restore') return { ok: true, note: 'shelve / restore no longer exist: items stay until done, or go by themselves after their date' };
  return { ok: false, error: `unknown action ${action}` };
}

/** One item as she reads it: its words, and the due date when it has one. */
export const renderItem = (x, now = Date.now()) => `${x.text}${x.due ? `（到 ${dayMark(dueMs(x), now)}）` : ''}`;

// ── the whole thing ───────────────────────────────────────────────────────────

export function emptyMemory() {
  return { version: MEMORY_VERSION, gen: 1, seq: 0, oseq: 0, owner: [], self: [], words: [], open: [], people: {}, merges: [], cursor: 0, consolidations: 0, useq: 0 };
}

/**
 * 0.19 memory (fragments, facts on cards, pending facts) → 0.20. Open fragments become 还没了的事
 * (and then run out like any other). Pinned fragments join the owner bank
 * while there is room. Everything else that is no longer kept — the other fragments, the facts on
 * cards, pending facts — is returned as `archive` for the caller to write to a file (the words they
 * came from are still in the transcript and the recall index), with a `report` of where each went.
 */
function migrateV1(m, { limits = DEFAULT_LIMITS, now = Date.now() } = {}) {
  const frags = (m.fragments ?? []).filter((f) => f && typeof f.text === 'string' && f.text.trim());
  const report = { open: [], toOwner: [], archived: 0, facts: 0, pending: 0 };
  const archive = { from: 'dsh-dot memory v1 (0.19)', at: new Date(now).toISOString(), fragments: [], facts: {}, pending: [...(m.pending ?? [])] };
  const out = { ...m, version: MEMORY_VERSION, open: [...(m.open ?? [])] };
  for (const f of frags.filter((x) => x.open).sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))) {
    out.open.push({ id: `o${String((out.oseq = (out.oseq ?? 0) + 1)).padStart(4, '0')}`, text: f.text, at: f.createdAt ?? now, due: '' });
  }
  for (const f of frags.filter((x) => !x.open)) {
    if (f.pinned && bankSize([...(out.owner ?? []), f.text]) <= limits.owner) { out.owner = [...(out.owner ?? []), f.text]; report.toOwner.push(f.text); continue; }
    archive.fragments.push(f);
  }
  report.open = out.open.map((x) => x.text);
  report.archived = archive.fragments.length;
  for (const p of Object.values(out.people ?? {})) {
    if (p.facts?.length) { archive.facts[p.id] = { names: p.names, facts: p.facts }; report.facts += p.facts.length; }
    delete p.facts;
    if (p.impression && p.impression.length > limits.impression) p.impression = p.impression.slice(0, limits.impression);
  }
  report.pending = archive.pending.length;
  for (const k of ['fragments', 'pending', 'fseq']) delete out[k];
  return { memory: out, archive, report };
}

/**
 * Memory as loaded from disk, brought to the current shape. A 0.19 file is migrated on the way; the
 * migration's archive and report ride along as `migration` (not saved: the caller writes them out
 * and deletes the key).
 */
export function normalizeMemory(m, { limits = DEFAULT_LIMITS, now = Date.now() } = {}) {
  const e = emptyMemory();
  if (!m || typeof m !== 'object') return e;
  let migration = null;
  if (Array.isArray(m.fragments) || Array.isArray(m.pending) || (m.version ?? 1) < MEMORY_VERSION) {
    const r = migrateV1(migratePeople({ ...m, people: { ...(m.people ?? {}) } }), { limits, now });
    m = r.memory;
    migration = { archive: r.archive, report: r.report };
  }
  // 0.23 kept a shelf and an `owed` flag: shelved items join the list (and run out like the rest).
  const open = [...(m.open ?? []), ...(Array.isArray(m.shelved) ? m.shelved : [])].map((x) => { const y = { ...x }; delete y.owed; delete y.shelvedAt; return y; });
  const keepMeta = (bank, list) => Object.fromEntries(Object.entries(m.noteMeta?.[bank] ?? {}).filter(([text]) => list.includes(text))); // only of lines that are still notes
  const out = migratePeople({ ...e, ...m, noteMeta: { owner: keepMeta('owner', m.owner ?? []), self: keepMeta('self', m.self ?? []) }, pastNotes: [...(m.pastNotes ?? [])], owner: [...(m.owner ?? [])], self: [...(m.self ?? [])], words: [...(m.words ?? [])], open, people: { ...(m.people ?? {}) }, merges: [...(m.merges ?? [])] });
  delete out.shelved;
  if (migration) out.migration = migration;
  return out;
}

const TODAY_MAX = 5;
/**
 * Shown order of 还没了的事: what is still to come first (nearest date first), then the items without
 * a date (newest first), then the ones whose date has passed (latest first). The list is cut at
 * `limits.open` characters, so the overdue ones are what falls off, not tomorrow's.
 */
const openOrder = (now) => {
  const rank = (x) => (!x.due ? 1 : daysBetween(dueMs(x), now) > 0 ? 2 : 0);
  return (a, b) => rank(a) - rank(b)
    || (a.due && b.due ? (rank(a) === 2 ? b.due.localeCompare(a.due) : a.due.localeCompare(b.due)) : 0)
    || (b.at ?? 0) - (a.at ?? 0) || b.id.localeCompare(a.id);
};

/**
 * 还没了的事 as she is shown it, from all live items: `today` — due today and not brought up yet today
 * (at most TODAY_MAX; overdue ones are at the end of the list); `list` — the rest in
 * openOrder, as many as fit in `limits.open` characters (what does not fit is still stored).
 */
export function openView(memory, { limits = DEFAULT_LIMITS, now = Date.now(), keepAfterDue, keepIdle } = {}) {
  const live = memory.open.filter((x) => isLive(x, { now, keepAfterDue, keepIdle }));
  const today = live.filter((x) => x.due && daysBetween(dueMs(x), now) === 0 && !((x.saidAt ?? 0) >= dueMs(x)))
    .sort((a, b) => (a.at ?? 0) - (b.at ?? 0) || a.id.localeCompare(b.id)).slice(0, TODAY_MAX);
  const list = [];
  let used = 0;
  for (const x of live.filter((y) => !today.includes(y)).sort(openOrder(now))) {
    const n = x.text.length + 1;
    if (list.length && used + n > limits.open) continue;
    list.push(x); used += n;
  }
  return { today, list };
}

/**
 * What every turn of hers sees: you, her own notes, what is due today, what else is not over yet.
 * Byte-stable for the same memory and day (no counters; the clock only through the day), because a
 * context snapshot is re-sent only when its text changes.
 */
export function renderStanding(memory, { banks = true, now = Date.now(), limits = DEFAULT_LIMITS, ...view } = {}) {
  const { today, list } = openView(memory, { now, limits, ...view });
  const t = table('memory.standing');
  const parts = [];
  // banks: false when another memory plugin narrates the owner/self memories (coexist people-only).
  if (banks && memory.owner.length) parts.push(`${t.owner}\n${memory.owner.map((e) => `- ${e}`).join('\n')}`);
  if (banks && memory.self.length) parts.push(`${t.self}\n${memory.self.map((e) => `- ${e}`).join('\n')}`);
  if (memory.words?.length) parts.push(`${t.words}\n${memory.words.map((e) => `- ${e}`).join('\n')}`);
  if (today.length) parts.push(`${t.today}\n${today.map((x) => `- ${renderItem(x, now)}`).join('\n')}`);
  if (list.length) parts.push(`${t.open}\n${list.map((x) => `- ${renderItem(x, now)}`).join('\n')}`);
  if (!parts.length) return '';
  return ['<memory>', t.intro, ...parts, '</memory>'].join('\n');
}

/** Lines matching a query (character bigrams), for the recall tool. */
export function search(items, query, limit = 8) {
  const q = normText(query);
  if (!q) return [];
  const grams = new Set();
  for (let i = 0; i + 2 <= q.length; i++) grams.add(q.slice(i, i + 2));
  if (q.length < 2) grams.add(q);
  const scored = [];
  for (const item of items) {
    const t = normText(item.text);
    let s = 0;
    for (const g of grams) if (t.includes(g)) s++;
    if (s > 0) scored.push({ item, s: s / grams.size });
  }
  return scored.sort((a, b) => b.s - a.s || (b.item.at ?? 0) - (a.item.at ?? 0)).slice(0, limit).map((x) => x.item);
}
