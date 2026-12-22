// dsh-dot/trunk/bench: for development only — hands started with a fixed input, without her. A plan (a JSON file under
// the dsh home: { name?, runs: [{ label, prompt, effort?, note?, reset?, expect?, steps?, times? }] }) is run one hand after another,
// each through the host's own subagent start with her preset for hands, her conversation as the parent, and the result
// given to the caller, not put into her conversation. Per run, a line in dsh-dot-bench.jsonl: steps, what failed,
// ordinary model receipts (in uncached, cached reads, out, total tokens), summaries separately, time and outcome.
// `effort` and `note` (words frozen into the hand's opening) are what a plan varies; `reset`: shell lines before the run;
// `expect`: patterns its last words must all hold for the run to count as done right (`ok`; without it, not judged);
// `steps`: the most tool calls it may make to count as right;
// `check`: [{ line, expect }] — shell lines for her phone after the run, each output to match: the state it left, not
// what it said (their outputs are kept from before the reset too, `before`: what the phone was set to, and from after
// it, `start`: what the hand found). The plan's
// `after`: shell lines once all runs are done (putting her phone back). Bench hands are not counted in her hands' day.
// Nothing here is hers to use: there is no tool, and the command is not in her conversation's reach.
import { appendFileSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { head, oneLine } from '../cut.js';
import { dshHome } from '../settings.js';
import { HAND_PRESET, isModelResponse, tokensOf } from './hands.js';

export const BENCH_FILE = 'dsh-dot-bench.jsonl';
const counts = () => ({ requests: 0, unmetered: 0, in: 0, cached: 0, out: 0, tokens: 0 });
const textOf = (blocks) => (Array.isArray(blocks) ? blocks : []).map((b) => (b?.type === 'text' ? String(b.text ?? '') : '')).join('').trim();

/**
 * @param o.subagents - (her agent) => the host's subagents service (startActivation), as her conversation has it
 * @param o.parent - () => her live agent
 * @param o.prepare - (spec | null) => void: what the next hand made starts with ({ effort, note }); null: as usual
 * @param o.watch - (childId, fn | null) => void: that hand's session events
 * @param o.shell - (line) => Promise: her phone's shell, when there is a phone
 */
export function createBench({ subagents, parent, prepare, watch, shell, now = Date.now, audit = () => {}, file = join(dshHome(), BENCH_FILE) }) {
  let running = '';
  async function one(plan, run, i) {
    const agent = await parent();
    if (!agent) throw new Error('her conversation is not open');
    const service = subagents(agent);
    if (typeof service?.startActivation !== 'function') throw new Error('the host offers her conversation no subagents.startActivation');
    const sh = async (line) => { try { return String((await shell?.(line)) ?? '').trim(); } catch (err) { return `(${head(String(err?.message ?? err), 120)})`; } };
    const before = []; for (const c of run.check ?? []) before.push(await sh(c.line));
    for (const line of run.reset ?? []) { try { await shell?.(line); } catch (err) { audit('trunk-bench-reset-failed', { line, why: head(String(err?.message ?? err), 160) }); } }
    const start = []; for (const c of run.check ?? []) start.push(await sh(c.line));
    const m = { steps: 0, failed: 0, ...counts(), summary: counts(), tools: [] }, at = now();
    prepare({ effort: run.effort, note: run.note });
    let started;
    try { started = await service.startActivation({ provider: 'spawn', label: head(oneLine(run.label), 60), prompt: [{ type: 'text', text: String(run.prompt) }], parent: agent, agentPreset: HAND_PRESET, signal: AbortSignal.timeout((run.minutes ?? 10) * 60_000), delivery: 'caller' }); } finally { prepare(null); }
    watch(started.childId, (e) => {
      if (e?.type === 'tool/call') { m.steps++; m.tools.push(String(e.data?.name ?? '')); }
      if (e?.type === 'tool/result' && e.data?.message?.isError) m.failed++;
      if (!isModelResponse(e)) return;
      const bucket = e.type === 'compaction/summary' ? m.summary : m;
      const u = e.data?.usage;
      if (!u) { bucket.unmetered++; return; }
      bucket.requests++;
      bucket.in += Number(u.inputTokens ?? 0);
      bucket.cached += Number(u.cacheReadTokens ?? 0);
      bucket.out += Number(u.outputTokens ?? 0);
      bucket.tokens += tokensOf(u);
    });
    let stop = 'error', said = '';
    try { const r = await started.result; stop = String(r?.stopReason ?? 'completed'); said = textOf(r?.output); } catch (err) { said = `(${head(String(err?.message ?? err), 200)})`; } finally { watch(started.childId, null); }
    const checked = []; for (const c of run.check ?? []) checked.push(await sh(c.line));
    const judged = Array.isArray(run.expect) || Array.isArray(run.check) || run.steps > 0;
    const right = stop === 'completed' && (!(run.steps > 0) || m.steps <= run.steps) && (run.expect ?? []).every((p) => new RegExp(p).test(said)) && (run.check ?? []).every((c, k) => new RegExp(c.expect).test(checked[k]));
    const row = { ts: new Date(at).toISOString(), plan: plan.name ?? '', label: run.label, i, effort: run.effort ?? null, note: Boolean(run.note), hand: started.childId, stop, ok: judged ? right : null, ...(run.check ? { before, start, checked } : {}), ...m, ms: now() - at, tools: m.tools.join(' '), said: head(oneLine(said), 400) };
    appendFileSync(file, `${JSON.stringify(row)}\n`);
    return row;
  }
  return {
    /** Run the plan in `path` (under the dsh home unless absolute); → what to say now. The runs go on after this returns. */
    start(path) {
      if (running) return `正在跑 ${running}`;
      let plan;
      try { plan = JSON.parse(readFileSync(isAbsolute(path) ? path : join(dshHome(), path), 'utf8')); } catch (err) { return `读不了这份计划：${err.message}`; }
      const runs = (Array.isArray(plan?.runs) ? plan.runs : []).flatMap((r) => Array.from({ length: Math.max(1, Number(r.times) || 1) }, (_, i) => [r, i]));
      if (!runs.length) return '计划里没有 runs';
      running = plan.name ?? path;
      void (async () => {
        // In the order given, round by round: run 1 of each, then run 2 of each — what drifts over time lands on all alike.
        runs.sort((a, b) => a[1] - b[1]);
        for (const [run, i] of runs) { try { await one(plan, run, i); } catch (err) { audit('trunk-bench-error', { label: run.label, why: head(String(err?.message ?? err), 200) }); } }
        for (const line of plan.after ?? []) { try { await shell?.(line); } catch (err) { audit('trunk-bench-reset-failed', { line, why: head(String(err?.message ?? err), 160) }); } }
        audit('trunk-bench-done', { plan: running, runs: runs.length });
        running = '';
      })();
      return `开始了：${runs.length} 只手，一只接一只；结果一行一行写进 ${file}`;
    },
    running: () => running,
  };
}
