// dsh-dot/voicecheck: her voice held against what he said a good reply is (the voice regression set,
// examples/voice-regression.json, run by /dot voicetest regression). Until 11-29 whether a change of a prompt or the card
// made her replies better was read by eye, one message at a time; here a case is what the voice is given (composed by
// say.js's own builders, so a changed dot.say.* prompt changes the input with it) and his accepted replies, and every
// number is counted by code — no model judges (one asked to judge missed 14 of 50, 11-24). What is counted is the two
// faults he named (11-19: 过于回复 — saying more than the line needs; 经典句末反问 — a question tacked on the end to keep
// the chat going), and beside them what can be counted honestly: how long, how many messages, silent, a sticker, the
// same as one of his. Whether a sticker fits, or what she says is right, is not counted: code cannot see it.
import { leadInput, mustOf, parseSaid, reportInput, sayInput, tidy, unfold } from './say.js';
import { prompt } from '../prompts.js';

/** His two named faults, as a share of runs a case may have before it fails. A starting point, to be moved by what he reads. */
export const OVER_MAX = 0.2;
export const TAIL_MAX = 0.2;
// A case may name words that would say she is doing something nothing has her doing (`avoid`): the share of runs with
// any of them is counted, and a case with more than this does not pass (11-29: asked what she was scrolling with her
// hands free, she made up a video she was watching, under any card).
export const MADE_MAX = 0.2;
/** What voicetest writes for a call that brought nothing back or was cut short: counted apart, not measured. */
export const FAILED = '!! ';

// A line of the case file is text, or a prompt by id with its values ({ prompt: 'dot.say.fact.none' }) — the facts and
// the book's sentences are prompts in her life (voice.js factsFor, planFor), and stay the prompts here.
const textOf = (x) => (x && typeof x === 'object' ? prompt(x.prompt, Object.fromEntries(Object.entries(x).filter(([k]) => k !== 'prompt').map(([k, v]) => [k, textOf(v)]))).trim() : String(x ?? ''));
const texts = (a) => [].concat(a ?? []).map(textOf);

/**
 * What the voice is given for a case, by the builder speak() uses for that shape: `reply` sayInput (his line last in the
 * conversation, or none when she speaks first), `report` reportInput (the book's sentences `must` and her `points`,
 * joined as speak() joins them; `together`; with `target` it is said to someone else: `facts`, `context`, `said` as the say
 * tool gives them), `lead` leadInput (a thing just given to her hands). A case with `text` is given that text as it is
 * (the old voicetest file).
 */
export function caseInput(k) {
  if (typeof k.text === 'string') return k.text;
  const stickers = k.stickers ?? [], his = String(k.his ?? ''), about = textOf(k.about), unprompted = Boolean(k.unprompted);
  if (k.shape === 'report') {
    const must = mustOf(k.target ? [] : texts(k.must), texts(k.points)), together = Boolean(k.together);
    if (k.target) return reportInput({ must, about, stickers, target: String(k.target), facts: [...texts(k.facts), textOf(k.context)].filter(Boolean), said: texts(k.said), together });
    return reportInput({ his, must, may: texts(k.may), about, stickers, unprompted, together, lead: k.stopped || k.opened ? { stopped: Boolean(k.stopped), opened: Boolean(k.opened) } : null });
  }
  if (k.shape === 'lead') return leadInput({ his, about, stickers, stopped: Boolean(k.stopped), opened: k.opened ?? !k.stopped });
  if (k.shape !== 'reply') throw new Error(`${k.name}: shape is reply, report or lead`);
  const dialogue = [...(k.dialogue ?? []).map((l) => ({ who: l.who, text: textOf(l.text) })), ...(his && !unprompted ? [{ who: 'owner', text: his }] : [])];
  // `now` ('2026-11-29T15:00', local) is when the reply is written and `quietMinutes` how long it had been quiet before: the clock speak() gives.
  const now = k.now ? Date.parse(k.now) : 0;
  return sayInput({ dialogue, stickers, facts: texts(k.facts), about, unprompted, past: k.past ?? [], now, quietSince: now && k.quietMinutes ? now - k.quietMinutes * 60000 : 0 });
}

/**
 * What a written reply would send, as speak() makes it fit to go out (parseSaid, tidy; the card's own check is not run:
 * it would ask the model again). Characters are those of the words: markers, `[不回]` and white space are not.
 */
export function sent(text, { has = () => true } = {}) {
  const out = tidy(parseSaid(text, { has }));
  const words = out.lines.map(unfold);
  return { lines: words, chars: [...words.join('').replace(/\s/gu, '')].length, messages: out.lines.length + out.images.length, picture: out.images.length > 0, silent: out.silent };
}

/**
 * Does the last line ask him something: ？/? at the end, or 吗 — after the tildes, bangs, full stops and emoji that end
 * a line. A bare 呢 or 吧 does not count ("我在呢", "好吧" ask nothing); "吃什么呢？" is counted by its ？.
 */
export const asks = (line) => /[?？]$|吗$/u.test(String(line ?? '').replace(/[\s~～!！。.…♪\p{Extended_Pictographic}‍️]+$/u, ''));

/** The words, for "the same as his": no white space, punctuation, tildes or emoji, no particle at the end (醒啦 = 醒呀). */
export const normal = (text) => String(text ?? '').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '').replace(/[啦呀呢吧哦嘛啊哈喔噢嗯呐]+$/u, '');

const median = (a) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const share = (a, f) => (a.length ? a.filter(f).length / a.length : 0);

/**
 * One case's runs against his replies (`want`). → { runs, failed, refChars, chars, messages, over, ask (null when one of
 * his asks), silent, picture, refPicture, same, pass (null when no run came back) }; shares are 0–1.
 * `over`: longer than max(2 × his longest, his longest + 6) — room for a word or two more, never a paragraph.
 */
export function measure(k, said) {
  const ids = new Set((k.stickers ?? []).map((s) => s.id));
  const has = k.stickers ? (id) => ids.has(id) : () => true;
  const refs = [].concat(k.want ?? []).map((w) => sent(w, { has }));
  const refChars = Math.max(0, ...refs.map((r) => r.chars));
  const ok = said.filter((s) => !String(s).startsWith(FAILED)).map((s) => sent(s, { has }));
  const limit = Math.max(2 * refChars, refChars + 6);
  const refAsks = refs.some((r) => asks(r.lines.at(-1)));
  const over = share(ok, (r) => r.chars > limit), ask = refAsks ? null : share(ok, (r) => asks(r.lines.at(-1)));
  const avoid = [].concat(k.avoid ?? []).map(String).filter(Boolean);
  const made = avoid.length ? share(ok, (r) => avoid.some((w) => r.lines.join('\n').includes(w))) : null;
  return {
    runs: said.length, failed: said.length - ok.length, refChars,
    chars: median(ok.map((r) => r.chars)), messages: median(ok.map((r) => r.messages)),
    over, ask, made, silent: share(ok, (r) => r.silent), picture: share(ok, (r) => r.picture), refPicture: refs.some((r) => r.picture),
    same: share(ok, (r) => refs.some((w) => w.silent === r.silent && normal(w.lines.join('')) === normal(r.lines.join('')) && w.picture === r.picture)),
    pass: ok.length ? over <= OVER_MAX && (ask === null || ask <= TAIL_MAX) && (made === null || made <= MADE_MAX) : null,
  };
}

const pct = (x) => (x === null ? '—' : `${Math.round(x * 100)}%`);
const verdict = (m) => (m.pass === null ? 'no run' : m.pass ? 'pass' : 'FAIL');
const shown = (s) => { const r = sent(s); return r.silent ? '[不回]' : `「${[...r.lines, ...(r.picture ? ['[图]'] : [])].join(' / ')}」`; };

/**
 * The answer of /dot voicetest for cases with `want`: a line a case, two replies of each failing case (the ones at
 * fault first), a totals line, and — with the run before (`prev`, its file as written) — the change per case and what
 * differs between the two runs. Measures of the run before are counted again from its replies against today's `want`,
 * so a change here is the voice's, not the counting's.
 */
export function table({ cases, run, prev = null }) {
  const head = `${run.model}${run.effort ? ` (${run.effort})` : ''} · build ${run.build} · card ${run.cardSha} · inputs ${run.inputsSha} · ${run.times}× a case`;
  const rows = [], fails = [];
  const byName = new Map(cases.map((k) => [k.name, k]));
  const all = { runs: 0, failed: 0, ok: [], pass: 0, fail: 0, none: 0 };
  for (const o of run.out) {
    const k = byName.get(o.name);
    if (!k?.want) continue;
    const m = measure(k, o.said);
    all.runs += m.runs; all.failed += m.failed; all[m.pass === null ? 'none' : m.pass ? 'pass' : 'fail']++;
    all.ok.push(...o.said.filter((s) => !String(s).startsWith(FAILED)).map((s) => ({ s, k })));
    const his = [].concat(k.want).map((w) => `「${w.replace(/\n/g, ' / ')}」`).join('');
    rows.push(m.pass === null ? `${o.name} ${his} · ${m.failed} failed · no run` : `${o.name} ${his} chars ${m.chars}/${m.refChars} · over ${pct(m.over)} · ask ${pct(m.ask)}${m.made === null || m.made === undefined ? '' : ` · made ${pct(m.made)}`} · silent ${pct(m.silent)} · pic ${pct(m.picture)}/${m.refPicture ? 'ref yes' : 'ref no'} · msgs ${m.messages} · same ${pct(m.same)}${m.failed ? ` · ${m.failed} failed` : ''} · ${verdict(m)}`);
    if (m.pass === false) {
      const lim = Math.max(2 * m.refChars, m.refChars + 6);
      const ok = o.said.filter((s) => !String(s).startsWith(FAILED));
      const bad = ok.filter((s) => { const r = sent(s); return r.chars > lim || (m.ask !== null && asks(r.lines.at(-1))); });
      fails.push(`${o.name}: ${[...new Set([...bad, ...ok])].slice(0, 2).map(shown).join('  ')}`);
    }
  }
  const each = all.ok.map(({ s, k }) => ({ m: measure(k, [s]) }));
  const total = `${all.pass + all.fail + all.none} cases: ${all.pass} pass, ${all.fail} fail${all.none ? `, ${all.none} without a run` : ''} · ${all.runs} runs, ${all.failed} failed call(s) · over ${pct(share(each, (x) => x.m.over > 0))} · ask ${pct(share(each.filter((x) => x.m.ask !== null), (x) => x.m.ask > 0))} · silent ${pct(share(each, (x) => x.m.silent > 0))}`;
  const out = [head, ...rows, ...(fails.length ? ['', 'failing, two replies each:', ...fails] : []), '', total];
  if (prev?.out?.length) {
    const was = new Map(prev.out.map((o) => [o.name, o]));
    const diff = [prev.cardSha !== run.cardSha && 'card', prev.inputsSha !== run.inputsSha && `inputs (${run.out.filter((o) => was.get(o.name)?.inputSha !== o.inputSha).length} case(s))`, prev.build !== run.build && `build ${prev.build} → ${run.build}`, `${prev.model}${prev.effort ? ` (${prev.effort})` : ''}` !== `${run.model}${run.effort ? ` (${run.effort})` : ''}` && `model ${prev.model} (${prev.effort || '-'}) → ${run.model} (${run.effort || '-'})`].filter(Boolean);
    out.push('', `against the run of ${new Date(prev.at).toISOString()}: ${diff.length ? `differs in ${diff.join(', ')}` : 'same card, inputs, build and model'}`);
    for (const o of run.out) {
      const k = byName.get(o.name), p = was.get(o.name);
      if (!k?.want || !p) continue;
      const a = measure(k, p.said), b = measure(k, o.said);
      out.push(`${o.name}: chars ${a.chars}→${b.chars} · over ${pct(a.over)}→${pct(b.over)} · ask ${pct(a.ask)}→${pct(b.ask)}${b.made === null || b.made === undefined ? '' : ` · made ${pct(a.made ?? null)}→${pct(b.made)}`} · silent ${pct(a.silent)}→${pct(b.silent)} · ${verdict(a)}→${verdict(b)}${p.inputSha !== o.inputSha ? ' (input changed)' : ''}`);
    }
  }
  return out.join('\n');
}
