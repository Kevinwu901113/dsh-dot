// dsh-dot/status: what /dot reports and runs again (taken out of core.js as it was): the status lines and her
// liveness, the voice run again on kept inputs (voicetest), her deciding run again on kept requests (replay), and the
// prompts page (scripts/prompts.mjs in a child process). Holds no state of its own beyond the replay recorder.
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { get as httpGet } from 'node:http';
import { homedir } from 'node:os';
import { join, isAbsolute, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { effortFor, outcomeText, statusLine as llmGateLine } from '../llm-gate.js';
import { callModel, modelOf } from '../llm-call.js';
import { drift } from '../integrity.js';
import { KINDS } from './gates.js';
import { createRecorder, replay as replayKept, sha } from './replay.js';
import { sayingSystem } from './say.js';
import { styleFor } from './voice.js';
import { FAILED, caseInput, measure, table } from './voicecheck.js';
import { buildText } from '../build.js';
import { priceLine, routeFor, unitsYuan, yuanText } from '../price.js';

const dshHome = () => process.env.DSH_HOME || join(homedir(), '.dsh');
const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const answers = (url) => new Promise((r) => {
  const q = httpGet(url, { agent: false, timeout: 1000 }, (res) => { res.resume(); r(res.statusCode === 200); });
  q.on('error', () => r(false)).on('timeout', () => q.destroy());
});
/**
 * /dot prompts: scripts/prompts.mjs in a child process (it rewrites process.env.DSH_HOME and the
 * prompt home when imported, which must not happen inside the dsh host). Same <home> as hers.
 */
export function promptsPage({ home, port, timeoutMs = 20000 }) {
  const url = `http://127.0.0.1:${port}/`;
  const log = join(dshHome(), 'dsh-dot-prompts.log');
  let child = null, starting = null;
  async function start() {
    if (child && child.exitCode === null) return url;
    mkdirSync(dshHome(), { recursive: true });
    try { if (statSync(log).size > 1_000_000) rmSync(log, { force: true }); } catch {}
    const fd = openSync(log, 'a');
    let failed = '';
    try {
      // dsh may be Electron: ELECTRON_RUN_AS_NODE makes its executable a plain Node.
      child = spawn(process.execPath, [join(PACKAGE_ROOT, 'scripts', 'prompts.mjs')], {
        cwd: PACKAGE_ROOT, stdio: ['ignore', fd, fd, 'ipc'], windowsHide: true,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', DSH_DOT_HOME: home, PORT: String(port) },
      });
    } finally { closeSync(fd); }
    const c = child;
    c.unref(); c.channel?.unref(); // the channel only lets the page know when dsh is gone (see prompts.mjs)
    c.on('error', (err) => { failed = err.message; });
    c.on('exit', (code, sig) => { failed ||= `exited (${sig ?? code})`; if (child === c) child = null; });
    for (const until = Date.now() + timeoutMs; Date.now() < until && !failed;) {
      if (await answers(url)) return url;
      await new Promise((r) => setTimeout(r, 200));
    }
    stop();
    throw new Error(`${failed || `no answer within ${timeoutMs / 1000} s`} — log: ${log}`);
  }
  function stop() {
    const c = child; child = null;
    if (!c || c.exitCode !== null) return Promise.resolve(false);
    return new Promise((r) => { c.once('exit', () => r(true)); c.kill(); });
  }
  return {
    url,
    start: () => (starting ??= start().finally(() => { starting = null; })),
    stop,
  };
}

/**
 * @param dot  the plugin's parts (core.js apply): ctx, cfg, audit, logger, im, home, phone, computer, sessions, turns,
 *             arrive; read when used: hands, consent, checkup, budget, llmGate
 * → { voicetest, replayObserver, replay, statusLiveness, statusText }
 */
export function createStatus(dot) {
  const { ctx, cfg, audit, logger, im, home, phone, computer, sessions, turns, arrive } = dot;
  const { retired, isDotSession, imSessions } = sessions;
  const { turnInfo } = turns;
  // The voice, run again on inputs kept in a file: what it says of the same facts, several times over — how often it
  // says more than the facts do is measured this way, not guessed from one message (11-24: "发了" of a thing just
  // begun). The file: { times, cases }; a case is { name, text } (the input as it is), or what speak() is given —
  // { name, shape, his, dialogue, facts, about, stickers, must, may, unprompted, past } — composed by say.js's own
  // builders (voicecheck.js caseInput). The system is the one speak() writes with: the card, and dot.say.style after a
  // card that does not say how she talks. A case with `want` (his accepted replies) is counted against them
  // (voicecheck.js) and the answer is the table. `regression`: the set in examples/voice-regression.json. What came back
  // is written beside the file (.out.json; the set's under <dsh home>/dot-replay), stamped with what made it — model,
  // effort, build, the card's sha (as the voice reads it) and the inputs' — and the run before it is compared with.
  // Nothing is sent, and nothing goes into her conversation, her memory or the book.
  async function voicetest(file, times) {
    const set = file === 'regression';
    const f = set ? join(PACKAGE_ROOT, 'examples', 'voice-regression.json') : isAbsolute(file) ? file : join(dshHome(), 'dot-replay', file);
    const to = set ? join(dshHome(), 'dot-replay', 'voice-regression.out.json') : `${f}.out.json`;
    const spec = JSON.parse(readFileSync(f, 'utf8'));
    const card = String(ctx.get('dshInterlude')?.cardText?.() ?? '').trim();
    const { sel, llm } = modelOf(ctx);
    if (!card || !sel || !llm) return 'no card or no model';
    const system = sayingSystem(card, styleFor(card)); // its sha is the card's here: the say-call audit's systemSha
    const effort = cfg.sayEffort ? (await effortFor(ctx, sel, cfg.sayEffort)).effort : sel.reasoningEffort;
    const n = Math.max(1, Math.min(20, Number.parseInt(times, 10) || spec.times || 5));
    const cases = spec.cases ?? [], out = [];
    for (const k of cases) {
      const text = caseInput(k);
      const said = await Promise.all(Array.from({ length: n }, async () => {
        const r = await callModel(ctx, { effort: k.effort || cfg.sayEffort || undefined, system: k.system || system, maxTokens: k.effort ? 4000 : cfg.sayMaxTokens, messages: [createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'dsh-dot', form: 'say-test' } })] });
        return r.ok ? r.text : `${FAILED}${outcomeText(r.outcome)}${r.text ? `｜${r.text}` : ''}`; // cut short or nothing back is counted as that
      }));
      out.push({ name: k.name, inputSha: sha(k.system ? `${k.system}\n${text}` : text), said, ...(k.want ? { check: measure(k, said) } : {}) });
    }
    let prev = null;
    try { prev = JSON.parse(readFileSync(to, 'utf8')); } catch { /* the first run */ }
    const run = { at: Date.now(), file: f, times: n, model: `${sel.provider}/${sel.model}`, effort: effort ?? '', build: buildText(), cardSha: sha(system), inputsSha: sha(JSON.stringify(out.map((o) => o.inputSha))), out };
    mkdirSync(dirname(to), { recursive: true });
    writeFileSync(to, `${JSON.stringify(run, null, 1)}\n`);
    audit('voicetest', { file: f, cases: out.length, times: n, cardSha: run.cardSha, inputsSha: run.inputsSha });
    if (!cases.some((k) => k.want)) return `${out.length} case(s) → ${to}`;
    return `${table({ cases, run, prev: prev?.out ? prev : null })}\n→ ${to}`;
  }
  const replayDir = join(dshHome(), 'dot-replay', 'decide');
  /** The llm/stream observer that keeps her conversation's requests (only made with replayKeep > 0). */
  const replayObserver = () => {
    const herStep = (id) => { const s = ctx.get('agents')?.get?.(id)?.session; return !retired(id) && !dot.hands?.isHands(id, s?.header?.cwd) && (id === sessions.last() || isDotSession(id, s?.header?.cwd)); };
    const recorder = createRecorder({ dir: replayDir, keep: cfg.replayKeep, hers: herStep, audit, logger });
    return (options, next) => { recorder.observe(options); return next(); };
  };
  const replay = (file, times) => replayKept({ dir: replayDir, base: join(dshHome(), 'dot-replay'), file, times, llm: ctx.get('llm'), sel: ctx.get('agentDefaultModel')?.currentSelection?.(), audit });

  // /dot: what is waiting and what is stuck, one line each.
  const mins = (ms) => `${Math.floor(ms / 60000)} min`;
  const statusLiveness = (now = Date.now()) => {
    const who = (id) => `${retired(id) ? 'retired' : id === sessions.last() ? 'her conversation' : 'session'} ${id.slice(0, 16)}`;
    const out = [...dot.consent.asking().map((a) => `waiting for his yes: ${a.what} · ${mins(now - a.at)}`), ...dot.consent.standing().map((g) => `his standing yes: ${KINDS[g.kind] ?? g.kind}${g.subject ? ` (${g.subject})` : ''} · 「${g.words}」`)];
    for (const id of turns.keys()) {
      const t = turnInfo(id, now);
      if (t && t.state === 'stalled') out.push(`stalled turn: ${who(id)} · no event for ${mins(t.idleMs)} · last: ${t.doing} · not cancelled`);
    }
    const d = drift();
    if (d) out.push(`plugin files changed on disk since dsh started: running ${d.loaded || '?'}, on disk ${d.disk || '?'}, ${d.missing.length} prompt file(s) gone · quit dsh and open it again`);
    if (turns.lastFailure() && now - turns.lastFailure().at < 3600000) out.push(`last failed turn: ${who(turns.lastFailure().session)} · ${mins(now - turns.lastFailure().at)} ago · ${turns.lastFailure().lost ? 'his words were not taken · ' : ''}${turns.lastFailure().error}`);
    return out.length ? out : [`liveness: nothing waits for his yes, no stalled or failed turn (stalled after ${mins(cfg.turnStallMs)})`];
  };

  // What a call costs and what a thing may cost (src/price.js): the price in use — or that the model has none, said
  // here as long as it lasts — and thingCostCap in yuan.
  const costLine = () => {
    const route = routeFor(ctx, sessions.last()), cap = Number(cfg.thingCostCap) || 0, y = unitsYuan(cap, route);
    const capText = cap > 0 ? `a thing stops at ${cap} 折算 token${y ? ` (≈ ${yuanText(y.idle)}${y.peak !== y.idle ? ` idle, ${yuanText(y.peak)} peak` : ''})` : ''}` : 'a thing has no cost cap';
    return `${priceLine(route)} · ${capText}`;
  };

  // /dot (command.js): the command's surface; what it reports of her state is said here.
  const statusText = async (arg) => {
    const t = await im.target();
    let test = '';
    if (arg === 'test') test = `\ntest message: ${(await im.send('👋 dot 测试消息：IM 通道正常。', 'plain')) ? 'sent' : 'FAILED'}`;
    const vm = computer()?.status?.();
    const ph = phone()?.status?.();
    const lines = [
      `computer: ${vm ? `${vm.state}${vm.publicLiveViewUrl ? ` · ${vm.publicLiveViewUrl}` : ''}` : 'not installed (optional)'} · phone: ${ph ? `${ph.state}${ph.error ? ` (${ph.error})` : ''}` : 'not installed (optional)'}`,
      `IM: ${t.error ? `not ready (${t.error})` : `${t.name ?? t.target} via ${t.bot}`}`,
      ...(dot.checkup.last() && (dot.checkup.last().bad || dot.checkup.last().warn) ? [`doctor: ${dot.checkup.last().bad} problem(s), ${dot.checkup.last().warn} warning(s) — /dot doctor`] : []),
      `scope: ${cfg.scope} · home: ${home} · im sessions seen: ${imSessions.size}`,
      // Where his next message goes: when she "does not answer", look here first.
      `her conversation: ${sessions.last() ? `${sessions.last()}${turns.has(sessions.last()) ? ' (in a turn)' : ''}` : '(none yet: his first words or her own time open one)'}`,
      `his messages: wait ${cfg.ownerQuietMs} ms of quiet, at most ${cfg.ownerMaxWaitMs} ms (${cfg.ownerTypingMaxMs} ms while typing) · mid-turn: steered · her words give way to his unread ones ≤${cfg.ownerPreemptMax}× in a row${arrive.ownerPending() ? ` · ${arrive.ownerPending()} waiting` : ''}`,
      ...statusLiveness(),
      `budget: ${ctx.get('budget') ? (dot.budget.blocked().length ? `BLOCKED (${dot.budget.blocked().join(', ')})` : 'ok') : 'not installed (optional)'}`,
      costLine(),
      (() => { try { return llmGateLine(dot.llmGate?.status()); } catch (err) { return `model requests: ${err.message}`; } })(),
      `schedule: ${ctx.get('schedule') ? 'ok' : 'not installed'}`,
    ];
    return lines.join('\n') + test;
  };
  return { voicetest, replayObserver, replay, statusLiveness, statusText };
}
