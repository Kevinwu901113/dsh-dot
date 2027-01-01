// dot's memory box with main's memory in it (release 0.26.6, src/memory/memory.js and the files beside it, ported):
// the protocol's six calls (docs/MEMORY-PROTOCOL.md) in front of main's transcript, recall, notes, people, facts,
// consolidation and daily call, reading and writing main's own data folder (<dot home>/memory/) as main left it.
// Like every box it imports nothing of dot's (its helpers are in support.js), and dot imports only createMemory.
//
//   transcript  <data>/transcript.jsonl — what really happened, from what the trunk tells (observe): his words, the
//               words of others that reached her ([手机] lines, as main kept QQ messages from others), what she really
//               sent (the trunk tells `said` after a send), what her hands brought back, reminders due.
//   recall      for a message about to reach her (recall): the cards of who and where it is from, what is due today, a
//               note of hers that changed since her system prompt was made, the facts one call picks, and the old turns
//               that bear on it (recall.js) — one text the trunk puts under the message.
//   memory      <data>/memory.json (+ memory.md for him to read) — three notes (about him, her own, 还没了的事) and the
//               people (store.js): her one block, as it was when her conversation was opened (blocks).
//   consolidate one model call over the transcript since the last one, when `consolidateEveryLines` new lines have
//               piled up, and before the daily call: 还没了的事, people, words, the day's note; then the facts.
//   daily       at her first event after midnight, when there was anything that day: one call writes the diary and is
//               the only writer of the owner / self banks besides her own tool.
// The model is the box's own: an OpenAI-compatible chat-completions endpoint it calls itself (`llm`). Without one,
// everything that needs no model still runs, and status() says what is off.
// She edits her notes herself too (`memory`), and looks things up (`recall`).
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_LIMITS, bankOp, noteChange, bankSize, bankUsage, bankFull, emptyMemory, findPerson, normalizeMemory, kindOf, saidOp, openOp, expireOpen, openView, renderItem, setImpression,
  handleOf, renderPerson, search, touchPerson, rejectReason, wordOp, resolvePerson, setOwner, ownerOf, proposeMerge, cardKind, findCard,
} from './store.js';
import { createRecall, factLines } from './recall.js';
import { privateExperience } from './experience.js';
import { createFacts } from './facts.js';
import { annotate } from './when.js';
import { configureTexts, dayMark, head, lastMidnight, nameText, oneLine, prompt, readJsonl, table, tagged } from './support.js';

export const MEMORY_DIR = 'memory';
/** The box's data folder: `data` when set, else <her folder>/../memory (<dot home>/memory, the folder main used). */
export const dataDir = ({ data, dir } = {}) => (data ? String(data) : join(dir ? join(dir, '..') : join(homedir(), 'dot'), MEMORY_DIR));
/** The model the box calls when dot.memory.llm names none: DeepSeek's public API, its chat model. */
export const LLM_DEFAULTS = Object.freeze({ url: 'https://api.deepseek.com/chat/completions', model: 'deepseek-flash', key: '', keyEnv: 'DEEPSEEK_API_KEY', timeoutMs: 180000, effort: 'none', workEffort: 'high' });

/** dot.memory's settings this box reads (the rest of dot.memory — box, limit — is not its). Main's names and defaults. */
export const defaults = {
  data: '',                     // the data folder; '' = <her folder>/../memory, the folder main used (<dot home>/memory)
  llm: LLM_DEFAULTS,            // { url, model, key, keyEnv, timeoutMs, effort, workEffort }: the key from `key`, else from the environment variable keyEnv; the reasoning effort sent with a call she waits on (the facts pick: effort — main followed her conversation's) and with background work (workEffort — main's llm.workEffort); '' sends none and the endpoint's default applies (DeepSeek's: thinking on, high)
  consolidateEveryLines: 120,   // transcript lines since the last consolidation that trigger one (also: before the daily call)
  chunkLines: 160,              // at most this many lines per consolidation call; a backlog is read in several
  minChunkLines: 10,            // after failed calls the chunk is halved, down to this
  inputChars: 40000,            // transcript characters one call reads; a larger backlog is read in chunks
  maxTokens: 16384,             // a reply's output cap, as on main; thinking counts in it (DeepSeek's endpoint takes up to 393216): at 8192 the daily call was cut before it wrote anything
  limits: DEFAULT_LIMITS,       // limits.open is how much of 还没了的事 is shown, not how much is kept
  openKeepDaysAfterDue: 3,      // an item with a due date goes this many days after it
  openKeepDaysIdle: 14,         // an item without one goes after this many days untouched
  // Automatic recall (recall.js); what main's /dot memory recall commands saved in $DSH_HOME/dsh-memory.json wins over these.
  recallBackend: 'local', recallModel: '', recallRerankModel: '', recallMirror: '', recallInstall: true, recallTransformersVersion: '4.3.2',
  recallCandidates: 20, recallTopK: 30, recallMaxTokens: 1500, recallRecentTurns: 20, recallNeighbors: 1, recallRerankMin: 0, recallMinQueryLength: 4,
  recallContrast: 0.35, recallMinScore: 0, recallLexical: true, recallWindowTurns: 0, recallChunkChars: 1200,
  recallWaitMs: 3000,           // recall(event) waits this long for the turns, then goes on without them
  facts: true, factsShown: 60, factsPicked: 6,
  factsWaitMs: 8000,            // recall(event) waits this long for the pick, then goes on without it
  recallSiliconflowUrl: 'https://api.siliconflow.cn/v1', recallDashscopeUrl: 'https://dashscope.aliyuncs.com',
};

const clip = (s, n) => (s.length > n ? `${head(s, n)}…` : s);
const stamp = (ms, now = Date.now()) => { const d = new Date(ms); const p = (n) => String(n).padStart(2, '0'); return `${dayMark(ms, now)} ${p(d.getHours())}:${p(d.getMinutes())}`; };
/** "2026-10-27 周一" — a day as the diary heads it (local time). */
export const dayLabel = (d) => { const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${'周日周一周二周三周四周五周六'.slice(d.getDay() * 2, d.getDay() * 2 + 2)}`; };
const byTime = (a, b) => (a.at ?? 0) - (b.at ?? 0);

/**
 * One transcript line as the consolidation reads it: [MM-DD HH:MM] (or [YYYY-MM-DD HH:MM] from
 * another year), with 明天 / 下周三 given their date by code (when.js).
 */
export function transcriptLine(l, { now = Date.now() } = {}) {
  const who = { owner: '他', her: '我', phone: '[手机]', note: '[我刚做的]', schedule: '[定时任务]' }[l.who] ?? l.who;
  const to = l.who === 'her' && l.to && l.to !== 'owner' ? `（发给 ${l.to}）` : '';
  return `[${stamp(l.at, now)}] ${who}${to}：${annotate(l.who === 'note' ? factLines(l.text) : l.text, l.at, now)}`;
}

/** The oldest transcript lines whose rendered text fits in `maxChars` (always at least one). */
export function takeChunk(fresh, maxChars) {
  const out = [];
  let used = 0;
  for (const l of fresh) {
    const n = transcriptLine(l).length + 1;
    if (out.length && used + n > maxChars) break;
    out.push(l); used += n;
  }
  return out;
}

/** What the consolidation call is asked to do (the JSON it returns, field by field). */
export const extractRules = () => prompt('extract');

/** The whole consolidation prompt, from what changes least to what changes most (the provider's prefix cache). */
export function extractPrompt({ text = '', known = '', open = '', words = [], things = '' }) {
  return [
    extractRules(),
    '',
    prompt('extract.input', { records: text || '（这段时间没有新记录）', people: known || '（还没有）', open: open || '（没有）', things, words: words.map((e) => `- ${e}`).join('\n') || '（还没有）' }),
  ].join('\n');
}

const BANKS = ['owner', 'self'];
/** The daily call: the fixed instructions, then both banks (a full bank's header says so), then the day and its records. */
export function dailyPrompt({ day, text, banks, limits = DEFAULT_LIMITS }) {
  const show = (bank) => `${table('daily.bank', { size: bankSize(banks[bank]), limit: limits[bank] })[bankFull(banks[bank], limits[bank]) ? `${bank}.full` : bank]}\n${banks[bank].map((e) => `- ${e}`).join('\n') || '（空）'}`;
  return prompt('daily', {
    banks: banks ? BANKS.map(show).join('\n') : table('daily.bank', { size: 0, limit: 0 }).off,
    day, records: text || '（今天没有记录）',
  });
}

/** Pull a JSON object out of a reply (bare, fenced, or between the first { and last }). */
export function parseLooseJson(raw) {
  const text = String(raw ?? '').trim();
  const tries = [text];
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  if (fenced?.[1]) tries.push(fenced[1].trim());
  const a = text.indexOf('{'), b = text.lastIndexOf('}');
  if (a >= 0 && b > a) tries.push(text.slice(a, b + 1));
  for (const t of tries) { try { const v = JSON.parse(t); if (v && typeof v === 'object') return v; } catch { /* the next */ } }
  return null;
}

/**
 * Apply one consolidation result to the memory. Returns what changed. Items that have run out go afterwards.
 * `segment` is the record the call read: a done on an item it does not mention is skipped (openOp).
 */
export function applyExtraction(memory, out, { limits = DEFAULT_LIMITS, now = Date.now(), keepAfterDue, keepIdle, segment, evidence = segment } = {}) {
  // owner / self are not the consolidation's (the daily call writes them): in a reply they are ignored.
  const report = { words: 0, open: 0, done: 0, expired: 0, people: 0, errors: [] };
  for (const op of [].concat(out?.words ?? [])) {
    if (!op || typeof op !== 'object') continue;
    const r = wordOp(memory.words ?? [], op, limits.words ?? DEFAULT_LIMITS.words, { evidence });
    if (r.ok) { if (!r.note) report.words++; memory.words = r.entries; } else report.errors.push(`words: ${r.error}`);
  }
  for (const op of [].concat(out?.open ?? [])) {
    if (!op || typeof op !== 'object') continue;
    const r = openOp(memory, { ...op, due: op.due ?? undefined }, { now, segment });
    if (!r.ok) { report.errors.push(`open: ${r.error}`); continue; }
    if (r.note) continue;
    if (op.action === 'done' || op.action === 'remove') report.done++; else report.open++;
  }
  report.expired = expireOpen(memory, { now, keepAfterDue, keepIdle });
  for (const u of [].concat(out?.people ?? [])) {
    if (!u || typeof u !== 'object') continue;
    let p = findPerson(memory.people, u.id) ?? resolvePerson(memory.people, { platform: u.platform, name: u.name });
    if (p && cardKind(p) !== 'person') continue; // groups are not the consolidation's: only she writes on them
    if (!p && u.name && u.platform) {
      const tier = u.tier === 'seen' ? 'seen' : 'talked';
      p = touchPerson(memory, { handles: [handleOf(u.platform, { name: u.name })], platform: u.platform, name: u.name, tier, kind: tier === 'seen' ? 'comment' : 'mention', at: now });
    }
    if (!p) continue;
    if (u.impression && setImpression(memory, p.id, u.impression, { limits })) report.people++;
  }
  for (const m of [].concat(out?.same ?? [])) {
    const r = proposeMerge(memory, m?.a, m?.b, { why: m?.why });
    if (r.ok && !r.noop) report.merges = (report.merges ?? 0) + 1;
  }
  return report;
}

/** An image she sent, as her transcript writes it: `[表情包 sticker:<id>]`, else `[图 <ref>]`. */
export const sentImage = (ref) => { const r = String(ref ?? '').trim(); return /^sticker:/i.test(r) ? `[表情包 ${r}]` : `[图 ${r}]`; };

// ── what the trunk tells, as main's transcript lines ──
// A QQ batch reaches her as one line a message (trunk/text.js): `[他]：…` for his number, `[<number>] <name>：…` for
// anyone else, a quoted line under the one that quoted it ("  ↳ 引用 …"). Typed in dsh: `[他]：…`.
const HIS = /^\[他\]：/;
// A line of someone who is not him, as the trunk writes it: "[不是他 <number>]（昵称：<name>）：" (and, in what was kept before 12-07, "[<number>] <name>：").
const SPEAKER = /^\[(?:不是他 )?(\d+)\](?:（昵称：([^）\n]*)）| ([^：\n]*?))?：/;
const rowsOf = (e) => String(e?.text ?? '').split('\n');
const groupOf = (e) => /^group:(\d+)$/.exec(String(e?.place ?? ''))?.[1] ?? '';
/** Is this his own words in her main line (a private chat with him, or typed in dsh)? In a group he is a speaker there, as main had it. */
const fromHim = (e) => e?.kind === 'message' && e.from === 'owner' && !groupOf(e);
/** His words, without the mark the trunk puts before each line. */
const hisText = (e) => rowsOf(e).map((r) => r.replace(HIS, '')).join('\n').trim();
/** A message from anyone else (or a group's lines) as main kept it: where, then the lines as she read them. */
const othersText = (e) => [String(e.label ?? '').trim(), String(e.text ?? '').trim()].filter(Boolean).join(' ');
/** What a message is looked up by: his words, or the lines as they came. */
const queryOf = (e) => (fromHim(e) ? hisText(e) : String(e?.text ?? '').trim());
/** "group:<n>" / "user:<n>" / a bare number → the card's handle (main took this from dsh-dot/qq). */
const handleOfTarget = (to) => { const s = String(to ?? '').trim(); const g = /^(?:qq:)?group:(\d+)$/.exec(s); if (g) return `qq:group:${g[1]}`; const u = /^(?:user:|qq:)?(\d+)$/.exec(s); return u ? `qq:${u[1]}` : ''; };

/**
 * @param dir     her folder (the trunk's); the data folder is <dir>/../memory unless `data` says otherwise
 * @param texts   a folder whose <id>.txt, when there, is used instead of the box's own texts/<id>.txt
 * @param llm     dot.memory.llm: { url, model, key, keyEnv, timeoutMs } — or, for tests, the model itself:
 *                async ({ text, reason, foreground, maxTokens }) → string | { text, usage?, truncated? }
 * @param recallEmbedder  for tests: (backend, spec) → { embed, rerank } (main's recallEmbedder)
 * @param logger  for tests: { info, warn } (default: <data>/memory-main.log)
 * The rest: dot.memory's settings (defaults above).
 */
export function createMemory(options = {}) {
  const { dir, texts, recallEmbedder, logger: given, ...settings } = options;
  // `llm` is dot.memory.llm (the endpoint), or — in tests — the model itself, a function.
  const injected = typeof options.llm === 'function' ? options.llm : null;
  configureTexts(texts);
  const cfg = { ...defaults, ...settings, llm: { ...LLM_DEFAULTS, ...(injected || !options.llm || typeof options.llm !== 'object' ? {} : options.llm) }, limits: { ...DEFAULT_LIMITS, ...(settings.limits ?? {}) } };
  if (process.env.DSH_DOT_FACTS === 'off') cfg.facts = false;
  const keep = { keepAfterDue: Number(cfg.openKeepDaysAfterDue), keepIdle: Number(cfg.openKeepDaysIdle) };
  const data = dataDir({ data: cfg.data, dir });
  const files = { memory: join(data, 'memory.json'), md: join(data, 'memory.md'), transcript: join(data, 'transcript.jsonl'), calls: join(data, 'calls.jsonl'), diary: join(data, 'diary.md'), archive: join(data, 'memory.v019.json'), migration: join(data, 'memory-migration.md'), log: join(data, 'memory-main.log') };
  mkdirSync(data, { recursive: true });

  // What goes wrong is written down where he can read it (and the last few are in status()); never the key.
  const key = () => String(cfg.llm.key || process.env[cfg.llm.keyEnv || LLM_DEFAULTS.keyEnv] || '');
  const scrub = (s) => { const k = key(); return k ? String(s).split(k).join('***') : String(s); };
  const recent = [];
  const write = (level, msg) => {
    const m = scrub(msg);
    if (level === 'warn') { recent.push(`${new Date().toTimeString().slice(0, 5)} ${clip(m, 160)}`); if (recent.length > 3) recent.shift(); }
    if (given) { given[level]?.(m); return; }
    try { appendFileSync(files.log, `${new Date().toISOString()} ${level} ${m}\n`); } catch { /* a line less */ }
  };
  const logger = { info: (m) => write('info', m), warn: (m) => write('warn', m) };
  const audit = (event, d = {}) => write('info', `audit ${event} ${JSON.stringify(d)}`);

  // ── memory.json: one that cannot be read or migrated is copied aside before anything is saved over it ──
  let memory;
  let frozen = false; // true: saving would destroy data no copy holds; nothing is written until a restart
  const keepAside = (why) => {
    const to = `${files.memory}.broken-${Date.now()}`;
    try { copyFileSync(files.memory, to); logger.warn(`memory.json ${why}: kept as ${to}; starting empty`); return true; } catch (err) { logger.warn(`memory.json ${why}, and it could not be copied aside (${err.message}): not saving until this is fixed`); return false; }
  };
  if (existsSync(files.memory)) {
    let rawMemory = null;
    try { rawMemory = JSON.parse(readFileSync(files.memory, 'utf8')); } catch (err) { frozen = !keepAside(`is not readable (${err.message})`); }
    if (rawMemory) { try { memory = normalizeMemory(rawMemory, { limits: cfg.limits }); } catch (err) { frozen = !keepAside(`could not be migrated (${err.message})`); } }
  }
  memory ??= emptyMemory();
  function save() {
    if (frozen) return;
    try {
      writeFileSync(`${files.memory}.tmp`, JSON.stringify(memory, null, 2));
      renameSync(`${files.memory}.tmp`, files.memory);
      writeFileSync(files.md, renderMarkdown());
    } catch (err) { logger.warn(`memory save failed: ${err.message}`); }
  }
  function renderMarkdown() {
    const cards = Object.values(memory.people).sort((a, b) => (b.lastSeen ?? 0) - (a.lastSeen ?? 0));
    const people = cards.filter((p) => cardKind(p) === 'person'), places = cards.filter((p) => cardKind(p) !== 'person');
    const usage = (items, limit) => `${items.reduce((n, x) => n + x.text.length + 1, 0)}/${limit} chars`;
    return [
      `# 她记得的（第 ${memory.gen} 段，整理过 ${memory.consolidations} 次）`, '',
      `## 关于你（${bankUsage(memory.owner, cfg.limits.owner)}）`, ...memory.owner.map((e) => `- ${e}`), '',
      `## 她自己记下的（${bankUsage(memory.self, cfg.limits.self)}）`, ...memory.self.map((e) => `- ${e}`), '',
      `## 还没了的事（${usage(memory.open, cfg.limits.open)}）`, ...memory.open.map((x) => `- ${x.id} ${renderItem(x)}`), '',
      `## 认识的人（${people.length}）`, ...people.map((p) => renderPerson(p)), '',
      `## 去过的群（${places.length}）`, ...places.map((p) => renderPerson(p)), '',
      `## 待确认的合并（${memory.merges.length}）`, ...memory.merges.map((m) => `- ${m.id} · ${m.a} + ${m.b}：${m.why}`), '',
    ].join('\n');
  }
  // A 0.19 memory was migrated on load: what is no longer kept goes to memory.v019.json (never overwritten), and
  // memory-migration.md says where everything went.
  if (memory.migration) {
    const { archive, report } = memory.migration;
    delete memory.migration;
    let kept = '';
    const target = existsSync(files.archive) ? files.archive.replace(/\.json$/, `-${Date.now()}.json`) : files.archive;
    try { writeFileSync(target, JSON.stringify(archive, null, 2)); kept = target; } catch (err) {
      logger.warn(`migration archive ${target}: ${err.message}`);
      const copy = `${files.memory}.pre-0.20-${Date.now()}`;
      try { copyFileSync(files.memory, copy); kept = copy; } catch (err2) { logger.warn(`could not copy the 0.19 memory aside either (${err2.message}): not saving until this is fixed`); frozen = true; }
    }
    try {
      writeFileSync(files.migration, [
        `# 记忆升级到 0.20（${new Date().toISOString()}）`, '',
        `- 还没了的事：${report.open.length} 件进了第三栏（很久没再提的会自己拿掉，原话都还在）`,
        `- 钉住的碎片进了"关于他"：${report.toOwner.length} 条`, ...report.toOwner.map((t) => `  - ${t}`),
        `- 不再保留、存进 ${kept || '（没能写出，memory.json 未改动）'}：碎片 ${report.archived} 条、人物卡上的事实 ${report.facts} 条、待核实 ${report.pending} 条（原话都还在，提到时会翻出来）`, '',
      ].join('\n'));
    } catch (err) { logger.warn(`migration files: ${err.message}`); }
    save();
    audit('migrated', { open: report.open.length, toOwner: report.toOwner.length, archived: report.archived, facts: report.facts, pending: report.pending });
  }
  // 还没了的事 that ran out while dsh was down go now.
  if (expireOpen(memory, keep)) save();

  // ── transcript ──
  let lines = [];
  { const got = readJsonl(files.transcript); lines = got.rows.sort(byTime); if (got.bad) { logger.warn(`transcript: ${got.bad} unreadable line(s) skipped`); audit('transcript-bad-lines', { bad: got.bad }); } }
  const record = (l) => {
    const line = { at: Date.now(), ...l, text: clip(String(l.text ?? '').trim(), 2000) };
    if (!line.text) return null;
    let i = lines.length;
    while (i > 0 && (lines[i - 1].at ?? 0) > line.at) i--;
    lines.splice(i, 0, line);
    if (lines.length > 5000) lines = lines.slice(-4000);
    try { appendFileSync(files.transcript, `${JSON.stringify(line)}\n`); } catch (err) { logger.warn(`transcript write failed: ${err.message}`); }
    return line;
  };
  // Stable transcript order breaks ties. Old cursors consumed the entire millisecond.
  const sinceCursor = () => {
    let skip = memory.cursorRows ?? Infinity;
    return lines.filter(l => l.at > memory.cursor || (l.at === memory.cursor && skip-- <= 0));
  };

  // Her conversation as recall sees it: main left out her current session (in her window already). Here she has one
  // conversation the host compacts, so the box names a stretch of it (memory.window): a new one when it is started or
  // compacted, the same one when it is resumed. Lines recorded meanwhile carry its id as their `session`.
  const windowId = () => memory.window?.id ?? '';
  const newWindow = (how) => { memory.window = { id: `dot-${Date.now().toString(36)}`, at: Date.now(), how }; save(); };

  // ── the model: the box's own ──
  const hasModel = () => Boolean(injected) || Boolean(key());
  async function chat(text, foreground = false) {
    const effort = String((foreground ? cfg.llm.effort : cfg.llm.workEffort) ?? '').trim();
    // DeepSeek Chat Completions has a separate switch for disabling thinking.
    const thinking = (effort === 'none' || effort === 'off') && new URL(cfg.llm.url).hostname === 'api.deepseek.com'
      ? { thinking: { type: 'disabled' } }
      : effort ? { reasoning_effort: effort } : {};
    const res = await fetch(cfg.llm.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key()}` },
      body: JSON.stringify({ model: cfg.llm.model, messages: [{ role: 'user', content: text }], max_tokens: Number(cfg.maxTokens) || undefined, ...thinking, stream: false }),
      signal: AbortSignal.timeout(Number(cfg.llm.timeoutMs) || LLM_DEFAULTS.timeoutMs),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(cfg.llm.url).host}: ${(await res.text().catch(() => '')).slice(0, 200)}`);
    const j = await res.json();
    const c = j?.choices?.[0];
    if (typeof c?.message?.content !== 'string') throw new Error(`no message in the reply from ${new URL(cfg.llm.url).host}`);
    const u = j.usage ?? {};
    return { text: c.message.content, truncated: c.finish_reason === 'length', usage: { in: Number(u.prompt_tokens ?? 0), cached: Number(u.prompt_cache_hit_tokens ?? u.prompt_tokens_details?.cached_tokens ?? 0), out: Number(u.completion_tokens ?? 0) } };
  }
  /** One completion: { raw, spent } or { error } or { skipped }. Every call is counted in the day's ledger. Never throws. */
  async function complete(text, reason, { foreground = false } = {}) {
    if (!hasModel()) return { skipped: 'no model' };
    let r;
    try { r = injected ? await injected({ text, reason, foreground, maxTokens: cfg.maxTokens }) : await chat(text, foreground); } catch (err) {
      const error = scrub(String(err?.message ?? err));
      logger.warn(`${reason} failed: ${error}`); audit('consolidate-failed', { reason, error: clip(error, 200) });
      return { error };
    }
    const got = typeof r === 'string' ? { text: r } : r ?? {};
    if (typeof got.text !== 'string') { logger.warn(`${reason} failed: no text in the reply`); return { error: 'no text in the reply' }; }
    const spent = got.usage ? { in: Number(got.usage.in ?? 0), cached: Number(got.usage.cached ?? 0), out: Number(got.usage.out ?? 0) } : null;
    const d = dayLabel(new Date()).slice(0, 10);
    if (memory.ledger?.day !== d) memory.ledger = { day: d, in: 0, out: 0, calls: 0 };
    memory.ledger.calls++;
    if (spent) { memory.ledger.in += spent.in; memory.ledger.out += spent.out; }
    return { raw: got.text, spent, ...(got.truncated ? { truncated: true } : {}) };
  }
  const recallEngine = createRecall({ cfg, dir: data, lines: () => lines, transcriptFile: files.transcript, logger, audit, embedder: recallEmbedder });
  // Facts need the model on both ends (written at consolidation, picked at a wake): off without one.
  const factsCfg = Object.defineProperty({ ...cfg }, 'facts', { get: () => cfg.facts !== false && hasModel(), enumerable: true });
  const facts = createFacts({ cfg: factsCfg, dir: data, recall: recallEngine, complete: (text, reason, o) => complete(text, reason, o), lines: () => lines, logger, audit });

  // Work the box does in the background (consolidation, the daily call, indexing): never waited for by the trunk.
  const work = new Set();
  const bg = (p) => { const q = Promise.resolve(p).catch((err) => logger.warn(`memory: ${err?.message ?? err}`)); work.add(q); q.finally(() => work.delete(q)); return q; };
  { const t = setTimeout(() => { bg(recallEngine.sync()); }, 20000); t.unref?.(); } // catch the index up with what happened while dsh was down

  // ── the day: midnight to midnight (no trunk tells her nights) ──
  const herDay = (now = new Date()) => dayLabel(new Date(lastMidnight(now)));
  const endedDay = (now = new Date()) => dayLabel(new Date(lastMidnight(now) - 1));
  const sinceDayEnd = (now = new Date()) => { const last = Number(memory.lastDiaryAt ?? 0), start = lastMidnight(new Date(lastMidnight(now) - 1)); return last > now.getTime() - 36 * 3600000 ? last : start; };
  const dailyDue = () => {
    if (!memory.lastDiary) { memory.lastDiary = endedDay().slice(0, 10); return false; }
    return memory.lastDiary < endedDay().slice(0, 10);
  };
  if (!memory.lastDiary) memory.lastDiary = endedDay().slice(0, 10); // a new memory: its first day ends tonight
  const startOfToday = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); };

  // ── consolidation (main's, as it was) ──
  let consolidating = null;
  let failStreak = 0;
  let holdUntil = 0;
  const chunkLines = () => Math.max(cfg.minChunkLines, Math.floor(cfg.chunkLines / 2 ** failStreak));
  async function consolidate({ reason = 'lines' } = {}) {
    if (!hasModel()) return { skipped: 'no model' };
    if (consolidating) return consolidating;
    consolidating = (async () => {
      let result = { skipped: 'nothing new' };
      for (let round = 0; round < 20; round++) {
        const all = sinceCursor();
        if (!all.length) return result;
        const fresh = takeChunk(all.slice(0, chunkLines()), cfg.inputChars);
        result = await consolidateOnce(fresh, { reason: round ? `${reason}+${round}` : reason });
        if (!result.ok) {
          failStreak = Math.min(failStreak + 1, 6);
          holdUntil = sinceCursor().length + cfg.consolidateEveryLines;
          logger.warn(`consolidation failed (${result.error ?? result.skipped}); next try on ${chunkLines()} line(s), after ${cfg.consolidateEveryLines} more`);
          return result;
        }
        failStreak = 0; holdUntil = 0;
        if (fresh.length === all.length) return result;
      }
      return result;
    })();
    try { return await consolidating; } finally { consolidating = null; }
  }
  let lastChange = null; // what the last consolidation changed, for status()
  async function consolidateOnce(fresh, { reason }) {
    const text = fresh.map((l) => transcriptLine(l)).join('\n');
    const known = Object.values(memory.people).filter((p) => cardKind(p) === 'person' && p.tier !== 'contact').map((p) => `${p.id} · ${p.names.join('/') || '(无名)'} · ${p.handles.join(', ')} · ${p.tier}${p.impression ? ` · ${p.impression}` : ''}`).join('\n');
    const view = openView(memory, { limits: cfg.limits, ...keep });
    const ask = extractPrompt({ text, known, things: '', words: memory.words ?? [], open: [...view.today, ...view.list].map((x) => `- ${renderItem(x)}`).join('\n') });
    const r = await complete(ask, 'consolidation');
    if (!r.raw && r.raw !== '') return r;
    try { appendFileSync(files.calls, `${JSON.stringify({ at: new Date().toISOString(), reason, lines: fresh.length, usage: r.spent, reply: clip(r.raw, 4000) })}\n`); } catch { /* a line less */ }
    if (r.truncated) { audit('consolidate-failed', { reason, error: `output cut at maxTokens (${r.spent?.out ?? '?'} output tokens)` }); return { error: 'reply cut at maxTokens' }; }
    const out = parseLooseJson(r.raw);
    if (!out) { audit('consolidate-unparsed', { reason, chars: r.raw.length, out: r.spent?.out ?? 0 }); return { error: r.raw.trim() ? 'reply was not JSON' : `empty reply (${r.spent?.out ?? '?'} output tokens: the output cap went to reasoning?)` }; }
    const report = applyExtraction(memory, out, { limits: cfg.limits, ...keep, segment: text });
    for (const e of report.errors) if (e.startsWith('open: done skipped')) logger.warn(e);
    const note = typeof out.day === 'string' ? clip(out.day.trim(), 400) : '';
    memory.dayNotes = (memory.dayNotes ?? []).filter((n) => n.at >= startOfToday() - 86400000);
    if (note && !rejectReason(note) && fresh.length) memory.dayNotes.push({ from: fresh[0].at, at: fresh.at(-1).at, text: note });
    const last = fresh.at(-1).at;
    memory.cursorRows = (last === memory.cursor ? memory.cursorRows : 0) + fresh.filter(l => l.at === last).length;
    memory.cursor = last;
    memory.consolidations++;
    save();
    { const f = await facts.write(fresh); if (f?.error) logger.warn(`facts not written for ${fresh.length} line(s): ${f.error}`); }
    audit('consolidated', { reason, lines: fresh.length, ...report, errors: report.errors.length });
    lastChange = { at: Date.now(), lines: fresh.length, ...report };
    logger.info(`consolidated ${fresh.length} line(s): words ${report.words}, open +${report.open} / done ${report.done} / expired ${report.expired}, people ${report.people}`);
    return { ok: true, report };
  }

  // ── the daily call: the diary, and the owner / self banks (main's, as it was) ──
  let writingDiary = null;
  async function diary({ reason = 'daily', day = herDay() } = {}) {
    if (!hasModel()) return { skipped: 'no model' };
    if (writingDiary) return writingDiary;
    writingDiary = (async () => {
      const from = sinceDayEnd();
      const today = sinceCursor().filter((l) => l.at >= from && rejectReason(l.text) !== 'secret');
      const earlier = (memory.dayNotes ?? []).filter((n) => n.at >= from).map((n) => `[${stamp(n.from)} 到 ${stamp(n.at)} 的摘记] ${n.text}`);
      if (!today.length && !earlier.length) { memory.lastDiary = day.slice(0, 10); memory.lastDiaryAt = Date.now(); save(); return { skipped: 'nothing happened today' }; }
      const notes = {};
      const note = (bank, n) => { if (n) notes[bank] = notes[bank] ? `${notes[bank]}; ${n}` : n; };
      // The day is settled only once every call's reply was read and the diary is on disk: until then the banks' changes
      // are on a copy (a later call reads the banks as the earlier ones left them), and a reply that is not the day's
      // JSON, or a diary that could not be written, leaves the day as it was — the notes, the date, the banks — for the
      // next try, which does the whole day again (each op goes in once).
      const initial = { owner: memory.owner, self: memory.self }, work = { ...initial }, changes = [];
      const dayNotes = memory.dayNotes;
      let left = today, out = null, first = true, n = 0;
      do {
        const part = left.length ? takeChunk(left, cfg.inputChars) : [];
        left = left.slice(part.length);
        const text = [...(first ? earlier : []), ...part.map((l) => transcriptLine(l))].join('\n');
        first = false; n++;
        const r = await complete(dailyPrompt({ day, text, banks: { owner: work.owner, self: work.self }, limits: cfg.limits }), 'daily');
        if (r.raw === undefined) return r;
        try { appendFileSync(files.calls, `${JSON.stringify({ at: new Date().toISOString(), reason, lines: part.length, usage: r.spent, reply: clip(r.raw, 4000) })}\n`); } catch { /* a line less */ }
        out = parseLooseJson(r.raw);
        if (r.truncated || typeof out?.diary !== 'string') {
          logger.warn(`daily (${reason}): incomplete reply ${n}; the day is left for the next try`);
          audit('daily-unparsed', { reason, call: n, chars: r.raw.length });
          return { error: 'incomplete diary reply' };
        }
        for (const bank of BANKS) note(bank, applyOps(bank, out, work, changes));
      } while (left.length);
      // The model call yielded. Never commit its stale snapshot over a tool edit or newer notes.
      if (dayNotes !== memory.dayNotes || BANKS.some(b => memory[b] !== initial[b])) {
        logger.warn('daily: memory changed while writing, leaving the day open');
        return { error: 'memory changed while writing' };
      }
      const entry = out.diary.trim().replace(/^["“「]|["”」]$/g, '');
      const rejected = entry ? rejectReason(entry) : '';
      if (entry && !rejected) {
        try { appendFileSync(files.diary, `## ${day}\n${entry}\n\n`); } catch (err) {
          logger.warn(`diary write failed: ${err.message}; the day is left for the next try`);
          audit('diary-write-failed', { reason, error: clip(err.message, 200) });
          return { error: `diary write failed: ${err.message}` };
        }
      }
      for (const [bank, before, after] of changes) noteChange(memory, bank, before, after, { by: 'daily' });
      for (const bank of BANKS) memory[bank] = work[bank];
      memory.lastDiary = day.slice(0, 10); memory.lastDiaryAt = Date.now();
      memory.dayNotes = [];
      save();
      audit('diary', { reason, lines: today.length, notes: earlier.length, written: Boolean(entry && !rejected), ...(rejected ? { rejected } : {}), banks: Object.keys(notes) });
      logger.info(`daily (${reason}): diary ${entry && !rejected ? 'written' : 'not written'}${Object.entries(notes).map(([b, n]) => `; ${b} ${n}`).join('')}`);
      return { ok: true, diary: entry, banks: notes };
    })();
    try { return await writingDiary; } finally { writingDiary = null; }
  }
  /** The day's ops on one bank of `into`, applied in order with bankOp: one that does not apply is skipped with a warning,
   *  the rest go in, each change kept in `changes` ([bank, before, after]) to be noted when the day is settled. */
  function applyOps(bank, out, into, changes) {
    if (out?.[bank] == null) return '';
    let added = 0, replaced = 0;
    const skipped = [];
    for (const op of [].concat(out[bank])) {
      const r = op && typeof op === 'object' && ['add', 'replace'].includes(op.action) ? bankOp(into[bank], op, cfg.limits[bank]) : { ok: false, error: `not an add or replace: ${clip(JSON.stringify(op) ?? '', 60)}` };
      if (!r.ok) { skipped.push(r.error); continue; }
      if (r.note) continue;
      changes.push([bank, into[bank], r.entries]);
      into[bank] = r.entries;
      if (op.action === 'add') added++; else replaced++;
    }
    for (const e of skipped) logger.warn(`daily: ${bank} op skipped (${e})`);
    if (skipped.length) audit('daily-op-skipped', { bank, errors: skipped.map((e) => clip(e, 200)) });
    if (!added && !replaced && !skipped.length) return '';
    return `+${added} added, ${replaced} replaced${skipped.length ? `, ${skipped.length} skipped` : ''} → ${bankUsage(into[bank], cfg.limits[bank])}`;
  }
  // The day's end, at her first event after midnight: the unread lines consolidated first, then the daily call.
  let endingDay = null;
  function dayEnd() {
    endingDay ??= (async () => {
      if (sinceCursor().length) await consolidate({ reason: 'day-end' });
      return diary({ reason: 'daily', day: endedDay() });
    })().finally(() => { endingDay = null; });
    return endingDay;
  }

  // ── her block (C4: as it was when her conversation was opened) and what changed since ──
  const noteSection = (title, items) => (items.length ? `${title}\n${items.map((e) => `- ${e}`).join('\n')}` : '');
  const sectionsNow = (now = Date.now()) => {
    const t = table('standing');
    const { today, list } = openView(memory, { limits: cfg.limits, now, ...keep });
    const open = [...today, ...list];
    return {
      owner: noteSection(t.owner, memory.owner), self: noteSection(t.self, memory.self), words: noteSection(t.words, memory.words ?? []),
      open: noteSection(t.open, open.map((x) => renderItem(x, now))), today: noteSection(t.today, today.map((x) => renderItem(x, now))),
    };
  };
  const SHOWN = ['owner', 'self', 'words', 'open'];
  let block = null; // frozen text and, per section, the version shown and any undelivered tail
  // A compacted conversation has lost the original day. Reuse the dated entry once in its opening block.
  function previousDay() {
    const day = endedDay();
    if (memory.window?.how !== 'compact' || memory.lastDiary !== day.slice(0, 10) || !existsSync(files.diary)) return '';
    try {
      const last = readFileSync(files.diary, 'utf8').trimEnd().split(/^## /m).at(-1);
      if (!last.startsWith(day + '\n')) return '';
      const entry = last.slice(day.length + 1).trim();
      if (!rejectReason(entry)) return `${table('standing').diary} · ${day}\n${clip(oneLine(entry), 150)}`;
    } catch (err) { logger.warn(`diary read failed: ${err.message}`); }
    return '';
  }
  function freeze() {
    const s = sectionsNow(), parts = [...SHOWN.map((k) => s[k]), previousDay()].filter(Boolean);
    block = { text: parts.length ? ['<memory>', table('standing').intro, ...parts, '</memory>'].join('\n') : '', shown: Object.fromEntries(SHOWN.map((k) => [k, { value: s[k] }])) };
  }
  /** She changed this note herself: her tool's result told her, it is not told again. */
  const seen = (k) => { if (block) block.shown[k] = { value: sectionsNow()[k] }; };

  // ── what the trunk tells, as it happened ──
  const touched = new WeakMap(); // message → changed sections in its proposed recall, in order
  let hisWords = [], hisAt = 0, lastSaidAt = 0;
  const ownerNumber = () => /^qq:(\d+)$/.exec(ownerOf(memory.people)?.handles.find((h) => /^qq:\d+$/.test(h)) ?? '')?.[1] ?? '';
  /** The cards of a message: his (his number in a private chat makes his card his), its senders', its group's. */
  function touchFrom(e) {
    if (e?.kind !== 'message' || touched.has(e)) return;
    touched.set(e, []);
    const g = groupOf(e), u = /^user:(\d+)$/.exec(String(e.place ?? ''))?.[1] ?? '';
    if (fromHim(e) && u && ownerNumber() !== u) setOwner(memory, `qq:${u}`);
    if (e.place === 'dsh') return; // typed in dsh: no app, nothing to count
    const rows = rowsOf(e), kind = g ? 'group' : 'dm';
    let n = 0;
    for (const r of rows) {
      const m = SPEAKER.exec(r);
      if (m) { touchPerson(memory, { handles: [`qq:${m[1]}`], platform: 'qq', name: (m[2] ?? m[3] ?? '').trim(), tier: 'talked', kind, at: e.at }); n++; }
      else if (HIS.test(r)) { const o = ownerNumber(); if (o) touchPerson(memory, { handles: [`qq:${o}`], platform: 'qq', tier: 'owner', kind, at: e.at }); n++; }
    }
    if (g) touchPerson(memory, { handles: [`qq:group:${g}`], platform: 'qq', name: String(e.label ?? '').replace(new RegExp(`^群 ${g} ?`), ''), kind: 'seen', at: e.at, times: Math.max(1, n) });
    save();
  }
  /** His words of this turn, each checked by the trunk to be his ([他]): what her `said` is kept from. */
  // Main took them from the turn open in her conversation; the trunk tells no turns, so a turn of his is taken to last
  // from his words until something comes in after she has answered: his next words, or anyone else's.
  function heardHim(e) {
    const his = rowsOf(e).filter((r) => HIS.test(r)).map((r) => r.replace(HIS, '').trim()).filter(Boolean);
    if (lastSaidAt >= hisAt) hisWords = []; // she has answered since: what comes now is a new turn
    if (!his.length) return;
    hisAt = Date.now();
    const g = groupOf(e);
    for (const text of his) hisWords.push({ text, channel: e.place === 'dsh' ? 'desk' : g ? 'qq-group' : 'qq', at: Number.isFinite(e.at) ? e.at : Date.now(), ...(g ? { place: `qq:group:${g}` } : {}) });
  }
  /** One event as main's transcript line (null: main kept nothing of its kind). */
  function lineOf(e) {
    const at = Number.isFinite(e.at) ? { at: e.at } : {}, session = windowId();
    if (e.kind === 'message') return fromHim(e) ? { ...at, session, who: 'owner', text: hisText(e) } : { ...at, session, who: 'phone', text: othersText(e) };
    if (e.kind === 'said') {
      const rows = rowsOf(e).map((r) => r.trim()).filter(Boolean), pics = rows.filter((r) => /^\[图 [^\]]+\]$/.test(r));
      const caption = rows.filter((r) => !pics.includes(r)).join(' / ');
      const text = [caption, ...pics.map((p) => sentImage(p.slice(3, -1)))].filter(Boolean).join(' ');
      const place = String(e.place ?? ''), o = ownerNumber();
      return { ...at, session, who: 'her', ...(e.chat?.images ? { caption: caption.length } : {}), ...(place ? { to: o && place === `user:${o}` ? 'owner' : place } : {}), text };
    }
    if (e.kind === 'result') return { ...at, session, who: 'note', text: clip(factLines(e.text), 600) };
    if (e.kind === 'reminder') return { ...at, session, who: 'schedule', text: String(e.text ?? '') };
    return null; // task (the result tells what came of it), system (the trunk's own words)
  }
  // A contiguous piece of an actual conversation, from the existing transcript. Never
  // select individual "unfinished" lines or cut off a later correction to fit the window.
  function recentPrivate({ self, place, since, at, maxChars, visible }) {
    if (!self || !place || !Number.isFinite(since)) return '';
    const rows = [];
    let remaining = maxChars;
    for (let i = lines.length - 1; i >= 0; --i) {
      const l = lines[i], source = l.chat;
      if (l.at < since || source?.via || source?.images || !source?.id || source.self !== self || source.place !== place) break;
      if (l.at > at || visible.has(source.id) || rejectReason(l.text) === 'secret') return '';
      const line = `[${l.who === 'owner' ? '他' : '你'}]：${oneLine(l.text)}`;
      remaining -= line.length + (rows.length ? 1 : 0);
      if (remaining < 0) break;
      rows.push(line);
    }
    return rows.reverse().join('\n');
  }
  /** What she said reached a place: counted on its card, a group by the messages that reached it. */
  function sentTo(place, times) {
    const m = /^(user|group):(\d+)$/.exec(String(place ?? ''));
    if (!m) return null;
    return m[1] === 'user' ? touchPerson(memory, { handles: [`qq:${m[2]}`], platform: 'qq', tier: 'talked', kind: 'sent' })
      : touchPerson(memory, { handles: [`qq:group:${m[2]}`], platform: 'qq', kind: 'sent', times });
  }
  function observe(e, recalledChars = 0) {
    if (!e || typeof e !== 'object') return;
    touchFrom(e);
    // Only count what entered the conversation. A new block or her own edit supersedes an outstanding read.
    for (const { key, before, value, body, start } of touched.get(e) ?? []) {
      if (block.shown[key] !== before || recalledChars <= start) continue;
      block.shown[key] = { value, rest: body.slice(recalledChars - start) };
    }
    if (e.kind === 'message') heardHim(e);
    const l = lineOf(e);
    // Keep only provenance on complete rows. No shadow transcript, no guesses for old aliases.
    const desktop = e.place === 'dsh' && e.chat?.via === 'dsh' && l?.who === 'owner';
    if (l && e.chat?.id && (desktop || e.place === e.chat.place) && /^user:\d+$/.test(e.chat.place) &&
        l.text.length <= 2000 && (l.who === 'owner' || l.who === 'her')) l.chat = e.chat;
    if (l) record(l);
    if (e.kind === 'said') {
      lastSaidAt = Date.now();
      if (sentTo(e.place, Math.max(1, rowsOf(e).filter((r) => r.trim()).length))) save();
      bg(recallEngine.said()); // her turn's words went out: the turn is complete, it is indexed
    }
    if (!hasModel()) return;
    if (dailyDue()) bg(dayEnd());
    const pending = sinceCursor().length;
    if (pending >= cfg.consolidateEveryLines && pending >= holdUntil) bg(consolidate({ reason: 'lines' }));
  }

  // ── what goes under a message ──
  const waited = (p, ms) => (p ? Promise.race([p, new Promise((r) => { setTimeout(r, ms).unref?.(); })]) : null);
  /** The cards of the group and the people a message is from, the owner left out (main put them in the wake). */
  function cardsOf(e) {
    const g = groupOf(e), out = [], ids = new Set();
    const add = (p) => { if (p && p.tier !== 'owner' && !ids.has(p.id)) { ids.add(p.id); out.push(renderPerson(p)); } };
    if (g) add(resolvePerson(memory.people, { handles: [`qq:group:${g}`] }));
    for (const r of rowsOf(e)) { const m = SPEAKER.exec(r); if (m) add(resolvePerson(memory.people, { handles: [`qq:${m[1]}`] })); }
    return out.join('\n');
  }
  const related = new WeakMap();
  async function recallFor(e) {
    if (e?.kind !== 'message') return null;
    touchFrom(e);
    const now = Date.now(), parts = [];
    const cards = cardsOf(e);
    if (cards) parts.push(cards);
    const s = sectionsNow(now);
    if (s.today) parts.push(s.today);
    if (block) {
      for (const k of SHOWN) {
        const before = block.shown[k], value = s[k];
        const rest = before.value === value && before.rest;
        if (before.value === value && !rest) continue;
        const body = rest || value || `${table('standing')[k]}\n（空）`;
        const title = rest ? `${table('standing')[k]}（续）` : prompt('changed');
        parts.push(`${title}\n${body}`);
        touched.get(e).push({ key: k, before, value, body, start: parts.join('\n\n').length - body.length });
      }
    }
    const q = queryOf(e);
    const turns = q ? recallEngine.query(q, {
      session: windowId(), related: fromHim(e) ? hits => related.set(e, hits) : undefined,
    }).catch((err) => { logger.warn(`recall query failed: ${err.message}`); return null; }) : null;
    const picked = q ? facts.prepare(windowId(), q, { now }) : null;
    const [r, f] = await Promise.all([waited(turns, cfg.recallWaitMs), waited(picked, cfg.factsWaitMs)]);
    if (f?.text) parts.push(f.text);
    if (r?.text) parts.push(r.text);
    const text = parts.join('\n\n').trim();
    return text ? { text } : null;
  }

  // ── her own hands on it ──
  const memoryTool = {
    name: 'memory',
    description: prompt('tool'),
    parameters: { type: 'object', properties: { target: { type: 'string', enum: ['owner', 'self', 'open', 'person', 'said'] }, person: { type: 'string' }, action: { type: 'string', enum: ['add', 'replace', 'remove', 'done'] }, content: { type: 'string' }, quote: { type: 'string' }, oldText: { type: 'string' }, due: { type: 'string' } }, required: ['target', 'action'], additionalProperties: false },
    output: { schema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: true }, render: (_a, v) => [{ type: 'text', text: !v?.ok ? `memory error: ${v?.error}` : v.kept !== undefined ? `memory: ${tagged(nameText(v.handle), v.card)}${v.kept ? `：${oneLine(v.kept)}${v.excerpt ? '（摘录）' : ''}` : ` ${v.usage}`}` : `memory: ${v.usage ?? 'ok'}${v.note ? `（${v.note}）` : ''}` }] },
    async execute(args = {}) {
      const raw = String(args.person ?? '').trim(), target = handleOfTarget(raw);
      const card = () => {
        const r = target ? findCard(memory.people, target) : { error: '' };
        const s = r.card ? r : findCard(memory.people, raw);
        return s.card ? { card: s.card } : { error: s.ambiguous ? s.error : `不认识 ${raw}（先和对方打过交道才会有这张卡）` };
      };
      const newPlace = [target, raw].find((h) => /^[a-z]+:group:\d+$/.test(h) && kindOf(h) === 'place') ?? '';
      if (args.target === 'said') {
        const words = hisWords; // his words of the turn she is in (heardHim)
        if (!words.length) return { ok: false, error: '这一轮里没有他的话：他交代的只在他说这话的那一轮记' };
        let c = card(), made = null;
        if (!c.card && newPlace) c = { card: (made = touchPerson(memory, { handles: [newPlace], platform: newPlace.split(':')[0], kind: null })) };
        if (!c.card) return { ok: false, error: c.error };
        const p = c.card, here = words.filter((w) => !w.place || p.handles.includes(w.place));
        const r = here.length ? saidOp(p, { action: args.action, quote: args.quote ?? args.content, oldText: args.oldText }, { words })
          : { ok: false, error: `他这一轮的话是在 ${[...new Set(words.map((w) => w.place))].join('、')} 里说的，只能记在那张卡上` };
        if (!r.ok) { if (made) delete memory.people[made.id]; return { ok: false, error: r.error }; }
        save();
        const name = p.names[0] || p.handles[0];
        audit('memory-said', { card: p.id, handle: p.handles[0], action: args.action, ...(r.entry ? { text: r.entry.text, excerpt: Boolean(r.entry.excerpt), from: r.entry.from } : {}), ...(r.note ? { note: r.note } : {}) });
        return { ok: true, card: name, handle: p.handles[0], kept: r.entry?.text ?? '', excerpt: Boolean(r.entry?.excerpt), usage: `${(p.said ?? []).length} said`, ...(r.note ? { note: r.note } : {}) };
      }
      if (args.target === 'person') {
        const c = card();
        if (!c.card) return { ok: false, error: c.error };
        const p = c.card;
        if (p.tier === 'owner') return { ok: false, error: '他的事写在 target=owner' };
        if (!setImpression(memory, p.id, args.action === 'remove' ? '' : args.content, { limits: cfg.limits })) return { ok: false, error: `not kept (${rejectReason(args.content) || 'no such card'})` };
        save(); audit('memory-tool', { target: 'person', action: args.action, card: p.id });
        return { ok: true, usage: 'impression' };
      }
      if (args.target === 'open') {
        const r = openOp(memory, { ...args, action: args.action === 'remove' ? 'done' : args.action });
        if (!r.ok) return { ok: false, error: r.error, items: memory.open.map((x) => x.text) };
        expireOpen(memory, keep);
        save(); seen('open'); audit('memory-tool', { target: 'open', action: args.action });
        return { ok: true, usage: `${memory.open.length} open`, ...(r.note ? { note: r.note } : {}) };
      }
      const bank = args.target === 'owner' ? 'owner' : 'self';
      if (!['add', 'replace', 'remove'].includes(args.action)) return { ok: false, error: `${args.action} is for target=open` };
      const r = bankOp(memory[bank], args, cfg.limits[bank]);
      if (r.full) return { ok: false, error: `这一栏满了（${bankSize(memory[bank])}/${cfg.limits[bank]} 字），没记上：要记这条，用 replace 换掉一条现在不那么要紧的（过去了的一次性的事，或同一件事的旧说法）。`, entries: memory[bank] };
      if (!r.ok) return { ok: false, error: r.error, entries: memory[bank] };
      noteChange(memory, bank, memory[bank], r.entries, { by: 'her' });
      memory[bank] = r.entries; save(); seen(bank);
      audit('memory-tool', { target: bank, action: args.action });
      return { ok: true, usage: bankUsage(memory[bank], cfg.limits[bank]), ...(r.note ? { note: r.note } : {}) };
    },
  };
  const recallTool = {
    name: 'recall',
    description: prompt('recall-tool'),
    parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'], additionalProperties: false },
    output: { schema: { type: 'object', properties: { found: { type: 'string' } }, required: ['found'], additionalProperties: true }, render: (_a, v) => [{ type: 'text', text: v?.found ?? '' }] },
    async execute({ query } = {}) {
      const people = search(Object.values(memory.people).map((p) => ({ text: [...p.names, p.impression, ...(p.said ?? []).map((x) => x.text)].join(' '), p })), query, 3).map((x) => renderPerson(x.p));
      const items = search(memory.open, query, 5).map((x) => `- ${renderItem(x)}`);
      let said = '', why = '';
      try { said = (await recallEngine.find(query)).text; } catch (err) { why = err.message; logger.warn(`recall tool: ${err.message}`); }
      const found = [people.length ? `认识的人和群：\n${people.join('\n')}` : '', items.length ? `还没了的事：\n${items.join('\n')}` : '', said].filter(Boolean).join('\n\n');
      return { found: found || (why ? `没翻到（原话没查成：${why}）。` : '没翻到。') };
    },
  };

  /** Never in her way (C12): what goes wrong in a call is written down and taken as nothing. */
  const safe = (name, fn, none) => (...a) => {
    const failed = (err) => { logger.warn(`${name}: ${err?.message ?? err}`); return none; };
    try { const r = fn(...a); return typeof r?.then === 'function' ? r.then(undefined, failed) : r; } catch (err) { return failed(err); }
  };
  freeze();
  const ago = (ms) => { const m = Math.round((Date.now() - ms) / 60000); return m < 60 ? `${m} 分钟前` : m < 1440 ? `${Math.round(m / 60)} 小时前` : `${Math.round(m / 1440)} 天前`; };
  return {
    name: 'memory', dir: data,
    // 1 standing: each new hand sees only her own notes. Reading them never acknowledges a main-session change.
    blocks: safe('blocks', (who = 'her') => {
      const asBlock = (name, text) => [{ name, owner: 'her', title: '', limit: null, used: [...text].length, text }];
      if (who === 'her') return asBlock('memory', block.text);
      if (who === 'hand' && memory.self.length) return asBlock('self', noteSection(table('standing').self, memory.self));
      return [];
    }, [{ name: 'memory', owner: 'her', title: '', limit: null, text: '（记忆暂时读不到）' }]),
    // 2 tools: her memory and recall tools.
    tools: () => ({ tools: [memoryTool, recallTool] }),
    // 3 check: nothing to refuse — a secret is refused inside her tool, with the reason.
    check: () => null,
    // 4 observe: what happened, into the transcript and the cards; consolidation and the day's end behind it.
    observe: safe('observe', observe, undefined),
    // 5 recall: what goes under a message that is about to reach her.
    recall: safe('recall', recallFor, null),
    experience: safe('experience', view => privateExperience(lines, view,
      { ...cfg, recallBackend: recallEngine.backend() }, related.get(view.event)), undefined),
    recentPrivate: safe('recentPrivate', recentPrivate, ''),
    // 6 moment: her conversation opened (started, resumed, compacted): her block is made again. In the quiet of the
    // night: the things not yet done, as they are now (her block is from when her conversation was opened), for her
    // to go over before her conversation is folded.
    moment: safe('moment', (name, info = {}) => {
      // The night message itself can be the first event after midnight. Join only the work it already started.
      if (name === 'beforeCompact') return endingDay?.then(() => undefined);
      if (name === 'quiet') return memory.open.length ? { text: prompt('quiet', { open: memory.open.map((x) => `- ${renderItem(x)}`).join('\n') }) } : undefined;
      if (name !== 'opened') return;
      if (info.how === 'start' || info.how === 'compact' || !memory.window) newWindow(info.how ?? 'start');
      freeze();
      bg(recallEngine.said());
    }, undefined),
    status: () => {
      const rs = recallEngine.status(), led = memory.ledger?.day === dayLabel(new Date()).slice(0, 10) ? memory.ledger : { calls: 0, in: 0, out: 0 };
      return [
        `记忆（main 的记忆盒子，${data}）：关于他 ${bankUsage(memory.owner, cfg.limits.owner)} · 她自己 ${bankUsage(memory.self, cfg.limits.self)} · 还没了的事 ${memory.open.length} · 卡 ${Object.keys(memory.people).length} · 原话 ${lines.length} 行，上次整理后 ${sinceCursor().length} 行（每 ${cfg.consolidateEveryLines} 行整理一次）· 日记到 ${memory.lastDiary ?? '还没有'}`,
        hasModel() ? `模型：${injected ? '（测试注入）' : `${cfg.llm.model} @ ${(() => { try { return new URL(cfg.llm.url).host; } catch { return cfg.llm.url; } })()}`} · 今天 ${led.calls} 次调用，${led.in} 入 / ${led.out} 出 token${lastChange ? ` · 上次整理 ${ago(lastChange.at)}：${lastChange.lines} 行，还没了的事 +${lastChange.open} / 办完 ${lastChange.done} / 到期 ${lastChange.expired}` : ''}`
          : `模型：没配置（dot.memory.llm 没有 key，环境变量 ${cfg.llm.keyEnv || LLM_DEFAULTS.keyEnv} 也没有）：整理、每天那次（日记和关于他 / 她自己两栏）、事实条都关着；原话、召回、她的 memory / recall 工具、还没了的事到期照常`,
        `召回：${rs.backend}${rs.model ? ` · ${rs.model}` : ''} · ${rs.state} · 索引 ${rs.turns} 轮${rs.lastQuery ? ` · 上次 ${rs.lastQuery.ms} 毫秒 ${rs.lastQuery.hits} 条（${rs.lastQuery.mode}）` : ''}${rs.key ? ` · key ${rs.key === 'none' ? '没有' : '有'}` : ''}`,
        ...(recent.length ? [`最近的警告：${recent.join('；')}`] : []),
      ].join('\n');
    },
    // His commands for this box (/dot memory …): what it holds now, and a consolidation right away. Text back.
    command: async (text = '') => {
      const arg = String(text).trim();
      if (!arg || arg === 'show') return `${renderMarkdown().trim()}\n\n事实条 ${facts.size} 条（${join(data, 'facts.jsonl')}）· 原话 ${lines.length} 行`;
      if (arg === 'consolidate') {
        const left = sinceCursor().length;
        if (!left) return '没有新的话要整理';
        const r = await consolidate({ reason: 'command' });
        return r?.ok ? `整理了（${left} 行里的新话）：${lastChange ? JSON.stringify(lastChange) : '没有改动'}` : `没整理成：${r?.error ?? r?.skipped ?? '不知道为什么'}`;
      }
      return `/dot memory 认得：show（现在记着什么，默认）、consolidate（现在就整理）。“${clip(arg, 40)}”不认得`;
    },
    // For tests and for looking in: the parts, and a promise for the background work to settle.
    consolidate, diary, dayEnd, recallEngine, facts, memory: () => memory, lines: () => lines,
    settled: async () => { while (work.size) await Promise.all([...work]); },
  };
}
