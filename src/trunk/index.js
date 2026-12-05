// dsh-dot/trunk: the new trunk (dot.trunk = "new"; docs/TRUNK.md, docs/INTERFACES.md), after Claude Code: she is one
// dsh conversation, and everything else is a part. This file is the core; it knows no part's insides, only the five
// ways a part and the core deal (INTERFACES.md §0):
//   in       — deliver(event): the one way anything goes into her conversation, as one message in the envelope (text.js):
//              a turn of its own when she is idle, her next step when she is in one (the host's steering).
//   out      — the parts' tools, registered on her agent alone (agent.ctx); the host tools her preset carries are the
//              parts' too (`host`); everything global is hidden from her and refused.
//   standing — the parts' blocks, joined in a fixed order into her whole system prompt: one `complete` section on her
//              agent, with the host's runtime context suppressed. Where the host does not do either, the old way takes
//              over — the assembly's sections replaced in `system-prompt/assemble` — and that is audited, never silent.
//   check    — before a call runs: first the core's own rule (her files stay in the parts' paths), then each part's.
//              Hers through her agent's guard; her hands' (the host's subagents of her conversation) in tools/pre-execute.
//   moments  — observe(event) after something went in, she said something or handed a thing over; moment(name, info)
//              when her conversation is opened (start / resume / compact) and when a hand comes or goes.
// Also here: /dot (status, the probe — probe.js — and what the parts answer), and the dshDotTrunk service compat asks.
// The parts (parts/*.js) and their order — which is the order of her system prompt and of the checks — are at the end.
// Nothing of the old trunk (src/dot/*, interlude, memory) is loaded with this one but dot/ask.js and dot/gates.js;
// what the two share is the floor under both: the QQ service, cut.js, the prompt files, settings, fsstore, the model gate.
import { mkdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { createJsonStore } from '../fsstore.js';
import { dshHome } from '../settings.js';
import { configure as configurePrompts, prompt } from '../prompts.js';
import { effortFor } from '../llm-gate.js';
import { buildText } from '../build.js';
import { head, oneLine } from '../cut.js';
import { handsPlaceOf } from '../tool-prefixes.js';
import { deny } from '../refusals.js';
import { envelope, MESSAGE_SOURCE, withImages, withRecall } from './text.js';
import { createProbe, textOf } from './probe.js';
import { channelPart } from './parts/channel.js';
import { handsPart } from './parts/hands.js';
import { clockPart } from './parts/clock.js';
import { askPart } from './parts/ask.js';
import { memoryPart } from './parts/memory.js';
import { personaPart } from './parts/persona.js';
import { notePart } from './parts/note.js';

/** Her conversation's agent preset (cordis.patch.yml: preset-dot-chat). Not `dot`, the old trunk's. */
export const TRUNK_PRESET = 'dot-chat';
/** The name of her one complete prompt section. */
export const TRUNK_SECTION = 'dot-trunk:system';
/** The host's file tools in her preset (dsh-tool-fs with applyPatch and readImage off): kept to the parts' paths. */
export const FS_TOOLS = ['read', 'write', 'edit'];
/** The tools of her preset's subagent-control package that are no part's: hidden from her. */
export const NOT_HERS = ['send_message', 'wait_agent', 'list_agents', 'list_subagent_models'];
export const QUIET_MS = 2000, MAX_MS = 8000;
export const PROBE_FILE = 'dsh-dot-trunk-probe.json';
/** What the host puts into her conversation that is left as it is (INTERFACES.md §1.4). */
const AS_IS = ['runtime-context', 'compact-checkpoint'];
const RANK = { us: 0, him: 1, her: 2 };

/** Where `p` really is (the longest existing part resolved through its links), so a link out of her folder is seen as out. */
function realOf(p) {
  let at = p, rest = '';
  for (;;) {
    try { return join(realpathSync(at), rest); } catch { /* up one */ }
    const up = dirname(at);
    if (up === at) return p;
    rest = join(at.slice(up.length + 1), rest); at = up;
  }
}
const argsOf = (exec) => exec?.input ?? exec?.args ?? exec?.arguments ?? {};

/** The parts' standing blocks for `who`, in the fixed order: ours, then his, then hers; within each, the parts' order. */
export function blocksOf(parts, who = 'her', onError = () => {}) {
  const out = [];
  for (const p of parts) { try { out.push(...(p.blocks?.(who) ?? [])); } catch (err) { onError(p, err); } }
  return out.map((b, i) => [b, i]).sort(([a, i], [b, j]) => (RANK[a.owner] ?? 0) - (RANK[b.owner] ?? 0) || i - j).map(([b]) => b);
}
const chars = (s) => [...String(s ?? '')].length, thousands = (n) => n.toLocaleString('en-US');
/** Her block's first line, the core's: how much of its limit is used (MEMORY-PROTOCOL.md C2). */
export const herHeader = ({ used, limit }) => `# 你的记忆 [${Math.round((used / limit) * 100)}% — ${thousands(used)}/${thousands(limit)} 字]`;
/** Blocks as one system prompt: each block's text (hers under its header), a blank line between. */
export const systemFrom = (blocks) => blocks.map((b) => (b.owner === 'her' && b.limit ? `${herHeader({ used: b.used ?? chars(b.text), limit: b.limit })}\n${String(b.text ?? '').trim()}` : String(b.text ?? '').trim())).filter(Boolean).join('\n\n');

/**
 * @param cfg   dot's settings (core.js defaults + dsh-dot.json "dot")
 * @param deps  for tests: { quietMs, maxMs, sleep, now, tickMs, parts: (core) → more parts }
 */
export function applyTrunk(ctx, cfg, { logger, deps = {} }) {
  const home = cfg.home || join(homedir(), 'dot');
  const herDir = join(home, 'her');
  mkdirSync(herDir, { recursive: true });
  configurePrompts({ home, logger });
  const audit = (event, data = {}) => (ctx.get('dshComputer')?.audit ?? ctx.get('dshPhone')?.audit)?.({ kind: 'dot', event, ...data });
  const now = deps.now ?? Date.now;
  const store = createJsonStore(join(dshHome(), 'dsh-dot-trunk.json'), {
    onBroken: (g) => { logger.warn(`dsh-dot-trunk.json could not be read (${g.error})`); audit('trunk-state-broken', { state: g.state }); },
    onWriteError: (err) => logger.warn(`dsh-dot-trunk.json not written: ${err.message}`),
  });
  let sessionId = store.get('session') || '';
  // Where a send without `to` goes: the replyTo of the last thing that went into her conversation.
  let replyTo = store.get('replyTo') || store.get('origin') || '';
  const ours = (m) => m?.source?.kind === MESSAGE_SOURCE.kind && m?.source?.form === MESSAGE_SOURCE.form;
  const probe = createProbe({ file: join(dshHome(), PROBE_FILE), ours, build: buildText(), logger });
  let parts = [];
  const each = (method, ...args) => parts.filter((p) => typeof p[method] === 'function').map((p) => {
    try { return Promise.resolve(p[method](...args)).catch((err) => { audit('trunk-part-error', { part: p.name, method, why: head(err?.message, 200) }); }); }
    catch (err) { audit('trunk-part-error', { part: p.name, method, why: head(err?.message, 200) }); return undefined; }
  });
  /** observe: something happened (went in, was said, was handed over). Not waited for; a part's error is only audited. */
  const tell = (event) => { each('observe', event); };

  // Her hands now: child session id → place, from the session header the host writes (origin, parentSession, preset).
  const hands = new Map(), handsEver = new Map();
  const handOf = (h) => (sessionId && h?.origin === 'subagent' && h.parentSession === sessionId ? handsPlaceOf(h.agentPreset) || '?' : '');

  // ── her conversation ──
  let making = 0;
  const hers = (agent) => { const s = agent?.session; return Boolean(s?.id) && (s.id === sessionId || (making > 0 && s.header?.cwd === herDir)); };
  async function open(controller) {
    let made;
    making++;
    try {
      try {
        made = await controller.create({ cwd: herDir, agentPreset: TRUNK_PRESET });
        probe.note('preset.asked', TRUNK_PRESET); probe.note('preset.accepted', true); probe.note('preset.answered', made?.agentPreset ?? null); probe.note('preset.why', '');
      } catch (err) {
        // A host that does not know the preset: her conversation is made all the same, with the host's tools — the
        // guard below still refuses every one of them, but they are listed in her requests. Said, not hidden.
        const why = head(String(err?.message ?? err), 200);
        audit('trunk-preset-refused', { why }); logger.warn(`trunk: preset ${TRUNK_PRESET} refused (${why}); her conversation is made without it`);
        probe.note('preset.asked', TRUNK_PRESET); probe.note('preset.accepted', false); probe.note('preset.why', why); probe.degraded({ what: 'preset', why }); probe.write();
        made = await controller.create({ cwd: herDir });
      }
    } finally { making--; }
    sessionId = made.sessionId; store.set('session', sessionId);
    try { await controller.rename?.({ sessionId, title: 'dot' }); } catch { /* a title is not needed */ }
    audit('trunk-conversation-opened', { session: sessionId });
    return sessionId;
  }
  /** Her live agent (steer / followup), loading her session when it is not live. */
  async function live(id) {
    const a = ctx.get('agents')?.get?.(id);
    if (typeof a?.followup === 'function') return a;
    const found = await ctx.get('sessionController')?.resolveAgent?.(id);
    return found && !('error' in found) ? (ctx.get('agents')?.get?.(id) ?? found.agent) : null;
  }
  // Her conversation thinks at dot.herEffort (as the old one did), set on the session before anything is sent in.
  const thought = new WeakSet();
  async function thinkAt(agent) {
    if (!cfg.herEffort || thought.has(agent)) return;
    thought.add(agent);
    try {
      const m = agent.model;
      if (typeof m?.select !== 'function') return;
      const cur = (typeof m.current === 'function' ? m.current() : null) ?? ctx.get('agentDefaultModel')?.currentSelection?.();
      if (!cur?.provider || !cur?.model) return;
      const { effort } = await effortFor(ctx, cur, cfg.herEffort);
      if (effort && effort !== cur.reasoningEffort) m.select({ provider: cur.provider, model: cur.model, reasoningEffort: effort });
    } catch (err) { logger.warn(`trunk: reasoning effort not set: ${err.message}`); }
  }
  const reply = (to) => { if (to && to !== replyTo) { replyTo = to; store.set('replyTo', to); } };
  /** What the parts' recall found for a message, within dot.recall's time and length (MEMORY-PROTOCOL.md C6). */
  async function recall(e) {
    const r = cfg.recall ?? {}, ms = Number(r.timeoutMs) >= 0 ? Number(r.timeoutMs) : 400, max = Number(r.maxChars) > 0 ? Number(r.maxChars) : 1200;
    let timer;
    const late = new Promise((ok) => { timer = setTimeout(ok, ms); timer.unref?.(); });
    const found = await Promise.all(each('recall', e).map((p) => Promise.race([p, late])));
    clearTimeout(timer);
    return head(found.map((f) => String(f?.text ?? '').trim()).filter(Boolean).join('\n'), max);
  }
  /**
   * The one way in: one thing ({ at, kind, place, from, text, images, replyTo, label? }) as one message in the
   * envelope — a turn of its own when she is idle, her next step when she is in one.
   */
  async function deliver(event) {
    const controller = ctx.get('sessionController');
    if (!controller) throw new Error('no sessionController');
    let agent = sessionId ? await live(sessionId) : null;
    if (!agent) { await open(controller); agent = await live(sessionId); }
    if (!agent) throw new Error(`her conversation ${sessionId} could not be reached`);
    setup(agent); // agent/created may have come before this plugin listened (a reload)
    await thinkAt(agent);
    const e = { at: now(), ...event };
    const text = withRecall(envelope(e), e.kind === 'message' ? await recall(e) : '');
    reply(e.replyTo);
    const message = createUserMessage({ content: e.images?.length ? withImages(text, e.images) : [{ type: 'text', text }], source: { ...MESSAGE_SOURCE, place: e.place ?? '', replyTo: e.replyTo ?? '' } });
    if (agent.status === 'running' && typeof agent.steer === 'function') agent.steer(message); else agent.followup(message);
    tell(e);
  }

  // ── what she may call ──
  const insideOf = (dirs, path) => {
    const p = realOf(resolve(herDir, String(path ?? '').replace(/^~(?=$|\/)/, homedir())));
    return dirs.some((d) => { const mine = realOf(d); return p === mine || p.startsWith(`${mine}/`); });
  };
  let given = { tools: [], allowed: new Set(), listed: [], paths: [] };
  const gather = () => {
    const out = { tools: [], allowed: new Set(FS_TOOLS), listed: [], paths: [] };
    for (const p of parts) {
      let t = {};
      try { t = p.tools?.() ?? {}; } catch (err) { audit('trunk-part-error', { part: p.name, method: 'tools', why: head(err?.message, 200) }); }
      for (const tool of t.tools ?? []) { out.tools.push(tool); out.allowed.add(tool.name); out.listed.push(tool.name); }
      for (const n of t.host ?? []) { out.allowed.add(n); if (!FS_TOOLS.includes(n)) out.listed.push(n); }
      out.paths.push(...(t.paths ?? []));
    }
    return out;
  };
  /** Why her agent may not run this call ('' when it may): not hers, a file outside the parts' paths, or a part says no. */
  const refusal = (exec) => {
    const tool = String(exec?.name ?? ''), input = argsOf(exec);
    if (!given.allowed.has(tool)) return prompt('dot.trunk.refused.tool', { tool, tools: given.listed.join('、') });
    if (FS_TOOLS.includes(tool)) {
      const path = String(input.path ?? input.file_path ?? input.file ?? '');
      if (!insideOf(given.paths, path)) return prompt('dot.trunk.refused.path', { path, dir: given.paths.join('、') });
    }
    for (const p of parts) {
      if (typeof p.check !== 'function') continue;
      try { const r = p.check({ who: 'her', tool, input }); if (r?.refuse) return r.refuse; }
      catch (err) { audit('trunk-check-error', { part: p.name, tool, why: head(err?.message, 200) }); }
    }
    return '';
  };
  const globalNames = () => { try { return (ctx.get('tools')?.schemas?.() ?? []).map((s) => s.name); } catch { return []; } };
  // Her system prompt. A block of ours past its limit is not cut: it is audited once (the built-in ones are held to theirs by a test).
  const over = new Set();
  const systemNow = () => {
    const blocks = blocksOf(parts, 'her', (p, err) => audit('trunk-part-error', { part: p.name, method: 'blocks', why: head(err?.message, 200) }));
    for (const b of blocks) if (b.owner === 'us' && b.limit && chars(b.text) > b.limit && !over.has(b.name)) { over.add(b.name); audit('trunk-block-over', { block: b.name, chars: chars(b.text), limit: b.limit }); }
    return systemFrom(blocks);
  };

  // ── her agent: everything above put on it, and only on it ──
  const ready = new WeakSet();
  let current = null; // { agent, hide, degrade }
  function setup(agent, how = 'resume') {
    if (!agent?.ctx || ready.has(agent)) return;
    ready.add(agent);
    const a = agent.ctx;
    each('moment', 'opened', { how });
    probe.note('preset.sessionHeader', agent.session?.header?.agentPreset ?? null);
    probe.note('hands.subagents', typeof ctx.get('subagents')?.startActivation === 'function');
    probe.note('agentCtx', { tools: typeof a.tools?.register === 'function', systemPrompt: typeof a.systemPrompt?.section === 'function', on: typeof a.on === 'function', why: '' });
    const flags = {};
    const degrade = (what, why) => {
      if (flags[what]) return;
      flags[what] = true;
      const w = head(String(why?.message ?? why), 200);
      audit('trunk-degraded', { session: agent.session?.id, what, why: w }); logger.warn(`trunk: ${what} falls back to the old way (${w})`); probe.degraded({ what, why: w }); probe.write();
    };
    // 1. Her whole system prompt, and none of the host's runtime context.
    try { a.systemPrompt.section({ name: TRUNK_SECTION, order: 0, complete: true, interpolate: false, text: () => systemNow() }); probe.note('completeSection.registered', true); }
    catch (err) { probe.note('completeSection.registered', `failed: ${err.message}`); degrade('sections', err); }
    const canSuppress = typeof a.systemPrompt?.suppressRuntimeContext === 'function';
    probe.note('suppressRuntimeContext.available', canSuppress);
    try {
      if (!canSuppress) throw new Error('agent.ctx.systemPrompt.suppressRuntimeContext is not a function');
      a.systemPrompt.suppressRuntimeContext();
      probe.note('suppressRuntimeContext.registered', true); probe.note('suppressRuntimeContext.why', '');
    } catch (err) { probe.note('suppressRuntimeContext.registered', false); probe.note('suppressRuntimeContext.why', err.message); degrade('contexts', err); }
    // The assembly, watched for the probe; and where the old way is done when either of the two above did not take.
    const onAssemble = async (assembly, c, next) => {
      const r = await next();
      probe.assembly(r);
      if (!flags.sections && !flags.contexts) return r;
      return { ...r, ...(flags.sections ? { sections: [{ name: TRUNK_SECTION, text: systemNow(), interpolate: false }] } : {}), ...(flags.contexts ? { contexts: [] } : {}) };
    };
    if (typeof a.on === 'function') a.on('system-prompt/assemble', onAssemble);
    else ctx.on('system-prompt/assemble', (asm, c, next) => (c?.agent?.session?.id === agent.session?.id ? onAssemble(asm, c, next) : next()));
    // 2. Her tools, on her agent only; what is global is hidden from her and, should it be called by name, refused.
    let lift = null, hidden;
    const hide = () => {
      const deny = globalNames().filter((n) => !given.allowed.has(n)), k = deny.join('\n');
      if (k === hidden) return;
      hidden = k;
      try { lift?.(); } catch { /* gone with her agent */ }
      lift = null;
      if (deny.length) { try { lift = a.tools.restrict({ deny }); } catch (err) { logger.warn(`trunk: restrict: ${err.message}`); } }
    };
    if (typeof a.tools?.register === 'function') {
      for (const t of given.tools) { try { a.tools.register(t); } catch (err) { degrade(`tool:${t.name}`, err); } }
      if (typeof a.tools.restrict === 'function') {
        hide();
        for (const n of NOT_HERS) { try { a.tools.restrict({ deny: [n] }); } catch { /* not in her preset: nothing to hide */ } }
      }
      try { a.tools.guard?.((exec) => refusal(exec) || undefined); } catch (err) { logger.warn(`trunk: guard: ${err.message}`); }
    } else degrade('tools', 'agent.ctx.tools.register is not a function: she has no tools of the parts in this session');
    // 3. Whether the host's turn-stopping hook fires at all (nothing depends on it yet).
    if (typeof a.on === 'function') { a.on('agent/turn-stopping', () => { probe.stopping(); }); probe.note('turnStopping.registered', true); }
    else probe.note('turnStopping.registered', false);
    current = { agent, hide, degrade };
    audit('trunk-agent-ready', { session: agent.session?.id, tools: [...given.allowed] });
  }

  ctx.on('agent/created', ({ agent } = {}) => {
    const h = agent?.session?.header, place = handOf(h);
    if (place) {
      hands.set(agent.id, place); handsEver.set(agent.id, place);
      if (handsEver.size > 200) handsEver.delete(handsEver.keys().next().value);
      probe.note('hands.created', { n: hands.size, agentPreset: h.agentPreset ?? null, origin: h.origin ?? null, parentSession: h.parentSession ?? null, cwd: h.cwd ?? null });
      // What a hand starts with: the parts' blocks for it.
      const who = `hand:${place}`;
      try { agent.ctx?.systemPrompt?.section?.({ name: 'dot-trunk:hand', order: 5, interpolate: false, text: () => systemFrom(blocksOf(parts, who)) }); } catch { /* the hand goes without */ }
      each('moment', 'hand', { id: agent.id, place, live: true });
      audit('trunk-hand-started', { session: agent.id, place });
    } else if (hers(agent)) setup(agent, making > 0 ? 'start' : 'resume');
  });
  ctx.on('agent/disposed', ({ agent } = {}) => {
    if (current?.agent === agent) current = null;
    const place = hands.get(agent?.id);
    if (place) { hands.delete(agent.id); each('moment', 'hand', { id: agent.id, place, live: false }); }
  });
  // Her hands' calls, first of the hooks: the parts' checks, with who = hand:<place>.
  ctx.on('tools/pre-execute', async (exec, next) => {
    const place = handOf(exec?.agent?.session?.header);
    if (!place) return next();
    const call = { who: `hand:${place}`, tool: String(exec.name ?? ''), input: argsOf(exec), exec };
    for (const p of parts) {
      if (typeof p.check !== 'function') continue;
      const r = await p.check(call);
      if (r?.refuse) return deny(r.refuse);
    }
    return next();
  }, { prepend: true });
  ctx.on('tools/change', () => current?.hide());
  // What the host puts into her conversation itself (a reminder due, a hand's end, his words typed into dsh), at the
  // step it goes in: in the envelope too — the part whose host kind it is says what it was (`inbound`), his words are
  // the core's own. The message keeps its id, role and source; only its content changes. Never in her way: any error
  // here leaves the step as it was.
  const unknown = new Set();
  ctx.on('agent/pre-step', async (payload, next) => {
    if (!sessionId || payload?.agent?.session?.id !== sessionId) return next();
    const decision = await next();
    try {
      if (decision?.kind !== 'enter' || !Array.isArray(decision.messages)) return decision;
      const messages = [];
      for (const m of decision.messages) {
        const kind = String(m?.source?.kind ?? ''), at = now();
        if (ours(m)) { reply(m.source.replyTo); messages.push(m); continue; }
        if (AS_IS.includes(kind) || m?.role !== 'user') { messages.push(m); continue; }
        let e = null;
        if (kind === 'user') e = { kind: 'message', place: 'dsh', from: 'owner', text: `[他]：${oneLine(textOf(m.content))}`, replyTo: 'owner' };
        else {
          const part = parts.find((p) => typeof p.inbound?.[kind] === 'function');
          if (part) e = part.inbound[kind](m);
          else if (!unknown.has(kind)) { unknown.add(kind); audit('trunk-unknown-inbound', { kind }); }
        }
        if (!e) { messages.push(m); continue; }
        e = { at, ...e };
        const text = withRecall(envelope(e), e.kind === 'message' ? await recall(e) : '');
        messages.push({ ...m, content: [{ type: 'text', text }, ...(Array.isArray(m.content) ? m.content.filter((b) => b?.type === 'image') : [])] });
        reply(e.replyTo); tell(e);
      }
      return { ...decision, messages };
    } catch (err) { audit('trunk-pre-step-error', { why: head(err?.message, 200) }); return decision; }
  }, { prepend: true });
  ctx.on('session/event', (session, event) => {
    if (!sessionId || session?.id !== sessionId) return;
    probe.event(event);
    if (event?.type === 'user/message' && event.data?.source?.kind === 'subagent-settled') probe.note('hands.notice', head(textOf(event.data.content), 300));
    if (/compact/i.test(String(event?.type ?? ''))) each('moment', 'opened', { how: 'compact' });
    if (event?.type === 'turn/end') probe.write();
  });
  // Her requests as they go to the model: what the probe reports, and the one check that tells whether the complete
  // section really is all of her system prompt (if not, the old way takes over from the next step).
  ctx.on('llm/stream', (options, next) => {
    try {
      if (sessionId && String(options?.sessionId ?? '') === sessionId && !options.purpose && !probe.request(options, systemNow())) current?.degrade('sections', 'the system prompt in her request is not the one the plugin wrote');
      if (hands.has(String(options?.sessionId ?? ''))) probe.note('hands.requestTools', (options.tools ?? []).map((t) => t?.name ?? t?.function?.name ?? '?'));
    } catch { /* never in the way */ }
    return next();
  }, { global: true });

  // ── the parts, in their order: her system prompt's, and the checks' ──
  const core = {
    ctx, cfg, home, herDir, store, now, audit, logger, deliver, tell, probe: { note: probe.note },
    replyTo: () => replyTo, hands: () => hands, handPlace: (id) => handsEver.get(id) ?? '', her: () => current?.agent ?? null,
  };
  const memory = memoryPart({ herDir, settings: cfg.memory });
  const ask = askPart(core);
  const channel = channelPart(core, { quietMs: deps.quietMs ?? QUIET_MS, maxMs: deps.maxMs ?? MAX_MS, sleep: deps.sleep });
  const clock = clockPart(core, { tickMs: deps.tickMs });
  parts = [
    notePart(), channel, handsPart(core), clock, ask, personaPart({ home }), memory, ...(deps.parts?.(core) ?? []),
  ];
  given = gather();
  { const a = sessionId ? ctx.get('agents')?.get?.(sessionId) : null; if (a) setup(a); }

  ctx.provide?.('dshDotTrunk', {
    home, session: () => sessionId, hers: (id, cwd) => Boolean(id) && (id === sessionId || (making > 0 && cwd === herDir)), send: (args) => channel.send(args),
    // compat (per-session tools): a subagent of her conversation is her hands, at the place its preset names.
    isHands: (id, cwd, header) => hands.has(id) || Boolean(handOf(header)),
    handsDevice: (id, cwd, preset, header) => hands.get(id) ?? handsPlaceOf(preset ?? header?.agentPreset),
  });

  // ── /dot ──
  const status = () => {
    const blocks = blocksOf(parts), sys = systemFrom(blocks), snap = probe.snapshot();
    return [
      `dot · 新主干（dot.trunk = "new"） · ${buildText()}`,
      `会话：${sessionId || '还没有（第一条 QQ 消息来时开）'}`,
      `预设：${snap.preset.sessionHeader ?? snap.preset.answered ?? '还不知道'}（要的是 ${TRUNK_PRESET}${snap.preset.accepted === false ? `，被拒：${snap.preset.why}` : ''}）`,
      `工具：${snap.request.tools ? `${snap.request.tools.join(', ')}（她最近一次请求里列的）` : `${[...given.allowed].join(', ')}（插件给的；她的请求里实际列了什么，等一次请求后再看）`}`,
      `系统提示：${sys.length} 字（${blocks.map((b) => `${b.name} ${b.used ?? chars(b.text)}${b.limit ? `/${b.limit}` : ''}`).join('，')}）`,
      ...parts.map((p) => { try { return p.status?.(); } catch { return ''; } }).filter(Boolean),
      `降级：${snap.degraded.length ? snap.degraded.map((d) => `${d.what}（${d.why}）`).join('；') : '没有'}`,
      `探针：/dot trunk probe（${join(dshHome(), PROBE_FILE)}）`,
    ].join('\n');
  };
  ctx.inject(['commands'], (c) => c.effect(() => c.commands.register({
    name: 'dot',
    description: 'dot (new trunk): status; "trunk probe" writes and shows what the host really did with her conversation',
    input: { hint: '[status | trunk probe | trunk chance]' },
    handler: async ({ rawInput }) => {
      const arg = String(rawInput ?? '').trim();
      if (arg === 'trunk probe') { const s = probe.write(); return { kind: 'success', text: `${join(dshHome(), PROBE_FILE)}\n${JSON.stringify(s, null, 2).slice(0, 8000)}` }; }
      if (!arg || arg === 'status') return { kind: 'success', text: status() };
      for (const p of parts) { const r = await p.command?.(arg); if (r !== undefined) return { kind: 'success', text: r }; }
      return { kind: 'success', text: `新主干下 /dot 只有 status、trunk probe 和 trunk chance（"${arg}" 是旧主干的；dsh-dot.json 里 dot.trunk 改回 "old" 再重启就回去）` };
    },
  }), 'dsh-dot/trunk: /dot command'));

  probe.note('hands.subagents', typeof ctx.get('subagents')?.startActivation === 'function');
  probe.write();
  logger.info(`dot ready — new trunk — ${buildText()} — her folder ${herDir}${sessionId ? `, conversation ${sessionId}` : ''}`);
  return { parts, probe, status, systemNow, refusal, hands, chance: clock.chance, deliver, session: () => sessionId, replyTo: () => replyTo };
}
