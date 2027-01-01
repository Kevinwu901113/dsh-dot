// The helpers main's memory took from the rest of the old plugin, carried here cut down to what the box uses (a box
// imports nothing of dot's): how a day and a minute are written (clock.js), cutting text without halving a character
// and putting a name after what the code checked (cut.js), reading JSON lines one by one (fsstore.js), where DSH keeps
// its files (settings.js dshHome), and the box's texts (prompts.js: texts/<id>.txt, overridden by <texts>/<id>.txt).
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// ── clock.js ──
export const DAY = 86400000;
export const WEEKDAY = '日一二三四五六';
export const p2 = (n) => String(n).padStart(2, '0');
/** MM-DD this year, YYYY-MM-DD from another. */
export function dayMark(ms, now = Date.now(), fullYear = false) {
  const d = new Date(ms);
  const md = `${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
  return !fullYear && d.getFullYear() === new Date(now).getFullYear() ? md : `${d.getFullYear()}-${md}`;
}
/** "11-04 04:51", or "2025-11-04 04:51" when `ms` is in another year than `now`. */
export function stamp(ms = Date.now(), now = Date.now()) {
  return localStamp(Number.isFinite(ms) ? ms : now, now);
}
// Transcript timestamps retain the original value even for legacy rows.
export function localStamp(ms, now, fullYear = false) {
  const d = new Date(ms);
  return `${dayMark(d.getTime(), now, fullYear)} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
}
export const startOfDay = (ms) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };
/** Midnight of the Monday of `ms`'s week (local time). */
export function mondayMs(ms) {
  const d = new Date(startOfDay(ms));
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d.getTime();
}

// ── hours.js, for a day without her hours (the old trunk's dot.awakeHours): it runs midnight to midnight ──
/** Midnight of the day `date` is in: when her day last started, and (the day before's) when it last ended. */
export const lastMidnight = (date = new Date()) => startOfDay(date.getTime());

// ── cut.js ──
/** The first n units of s, never ending on half a character. */
export const head = (s, n) => { const t = String(s ?? '').slice(0, n); return /[\ud800-\udbff]$/.test(t) ? t.slice(0, -1) : t; };
export const WHO = Object.freeze({ owner: '他', her: '我', phone: '[手机]', note: '[我刚做的]', schedule: '[定时任务]' });
export const clip = (s, n) => (s.length > n ? `${head(s, n)}…` : s);
const BREAKS = /\s*[\r\n\v\f\u0085\u2028\u2029]+\s*/g;
/** Words someone wrote, on one line: each line break becomes " / ". */
export const oneLine = (s) => String(s ?? '').replace(BREAKS, ' / ').trim();
/** A name someone chose, shown after what the code checked: one line, the square brackets made full-width. */
export const nameText = (s) => String(s ?? '').replace(/[\s\u0085\u2028\u2029]+/g, ' ').replace(/\[/g, '［').replace(/\]/g, '］').trim();
/** What the code checked, in square brackets, then the name someone chose. */
export const tagged = (mark, name = '') => [mark ? `[${mark}]` : '', nameText(name)].filter(Boolean).join(' ');
/** A name someone chose for themselves, as plain words: no bracket of any kind survives, so it cannot be shaped like a mark of ours. */
export const nickText = (s) => String(s ?? '').replace(/[\[\]［］【】〔〕〖〗()（）{}｛｝<>＜＞《》〈〉「」『』]/g, '').replace(/[\s\u0085\u2028\u2029]+/g, ' ').trim();

// ── fsstore.js ──
/** Read a JSON-lines file. → { rows, bad } (bad: lines that did not parse, skipped). */
export function readJsonl(file) {
  if (!existsSync(file)) return { rows: [], bad: 0 };
  const rows = []; let bad = 0;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { rows.push(JSON.parse(line)); } catch { bad++; }
  }
  return { rows, bad };
}

// ── settings.js ──
export const dshHome = () => process.env.DSH_HOME || join(homedir(), '.dsh');

// ── prompts.js: the box's texts ──
// Every text is texts/memory.<id>.txt here (main's file names: an id is named without its `memory.`); <over>/<id>.txt, when it exists, is used instead (the trunk passes
// <dot home>/prompts/memory-box as `texts`), file names as here. Files are re-read when they change. `{name}` is a placeholder; a line that
// is only a placeholder whose value is '' disappears. A few files are tables, one `key=value` per line (`table()`).
const BUILTIN = join(dirname(fileURLToPath(import.meta.url)), 'texts');
const PLACEHOLDER = /\{([A-Za-z]\w*)\}/g;
let over = '';
/** Where his overrides of the box's texts are ('' = none). The last box made sets it (main's prompts were one per process too). */
export const configureTexts = (dir) => { over = dir ? String(dir) : ''; };
const cache = new Map();
function readText(path) {
  const st = statSync(path, { throwIfNoEntry: false });
  if (!st?.isFile()) return null;
  const hit = cache.get(path);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.text;
  const text = readFileSync(path, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\n$/, '');
  cache.set(path, { mtimeMs: st.mtimeMs, size: st.size, text });
  return text;
}
const fileOf = (id) => `memory.${id}.txt`;
const builtin = (id) => { const t = readText(join(BUILTIN, fileOf(id))); if (t === null) throw new Error(`unknown text: memory.${id}`); return t; };
/** The text as is (his override first, then the box's own). */
export const raw = (id) => (over ? readText(join(over, fileOf(id))) : null) ?? builtin(id);
/** Fill `{name}` from vars; a missing one stays as written. */
export function fill(text, vars = {}) {
  const lines = text.split('\n').filter((l) => { const m = /^\{([A-Za-z]\w*)\}$/.exec(l); return !(m && vars[m[1]] === ''); });
  return lines.join('\n').replace(PLACEHOLDER, (m, k) => (Object.hasOwn(vars, k) ? String(vars[k]) : m));
}
/** The text `id`, filled with `vars`. */
export const prompt = (id, vars = {}) => fill(raw(id), vars);
/** A `key=value` per line file as an object, each value filled with `vars` (the box's own keys first, his over them). */
export function table(id, vars) {
  const out = {};
  const text = raw(id), own = builtin(id);
  for (const src of text === own ? [text] : [own, text]) {
    for (const line of src.split('\n')) {
      const i = line.indexOf('=');
      if (i > 0) out[line.slice(0, i).trim()] = vars === undefined ? line.slice(i + 1) : fill(line.slice(i + 1), vars);
    }
  }
  return out;
}
