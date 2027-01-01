// Dot shares one set of QQ, memory, calendar and device boundaries. The direct
// path leaves this module for direct.js before installing any legacy agent hooks.
// The following description covers the original DSH conversation mode.
//   in       — deliver(event): the one way anything goes into her conversation, as one message in the envelope (text.js):
//              a turn of its own when she is idle, her next step when she is in one (the host's steering). QQ's batches
//              (channel.js) and the chance (clock.js) come in this way; what the host puts into her conversation itself
//              (a reminder due, a hand's end, his words typed into dsh) is put in the same envelope at the step it goes in.
//   tools    — send, ask and her memory's, registered on her agent alone (agent.ctx), and the host tools her preset carries (hand,
//              interrupt_agent, schedule_*, read, write, edit); everything global, and the subagent tools that are not
//              hers, is hidden from her and refused.
//   prompt   — her whole system prompt, one `complete` section on her agent with the host's runtime context suppressed:
//              how this works; how hands, reminders and ask are used; his card; her memory. Where the host does not do
//              either, the old way takes over — the assembly's sections replaced in `system-prompt/assemble` — audited.
//   refusals — before a call of hers runs (her agent's guard): not hers; a reminder for another session (clock.js); a
//              path outside her folder (files.js); then her memory's check. Before every call of hers and of her hands
//              (the host's subagents of her conversation), in tools/pre-execute: the one valve, money (gate.js); for a
//              hand's, her memory's check after it.
// Her memory is the one thing behind an interface (docs/MEMORY-PROTOCOL.md): a box, called at the points marked "her
// memory" below; what goes wrong in it is audited and never in her way.
// Also here: /dot (status, the probe — probe.js — and a chance by hand), the dshDotTrunk service compat asks, and the
// component's entry (name, defaults, apply).
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { createJsonStore } from '../fsstore.js';
import { compactionCheck, guestDisks, doctorFor, report as doctorReport } from '../doctor.js';
import { dshHome, sectionOf, setValues } from '../settings.js';
import { runPendingReset, NO_BACKFILL } from '../reset.js';
import { configure as configurePrompts, prompt, table } from '../prompts.js';
import { effortFor } from '../effort.js';
import { buildText } from '../build.js';
import { head, oneLine } from '../cut.js';
import { readCard } from '../persona/card.js';
import { envelope, MESSAGE_SOURCE, withImages, withRecall } from './text.js';
import { createProbe, textOf } from './probe.js';
import { createChannel, placeKey, quietTool, sendTool, typedEvent } from './channel.js';
import { createBench } from './bench.js';
import { createDirect } from './direct.js';
import { hostModel } from './model.js';
import { PHONE_TOOLS } from '../tool-prefixes.js';
import { createSpend, handNote, handsUsage, isModelResponse, phoneChoice, settledEvent, tokensOf, HAND_TOOL, NOT_HERS, STOP_TOOL } from './hands.js';
import { createValve } from './gate.js';
import { hasLands, isHers, registerLands } from '../lands.js';
import { globalToolNames, scopeTools } from '../compat/tools.js';
import { clockUsage, createChance, createNight, scheduleEvent, scheduleRefusal, SCHEDULE_TOOLS } from './clock.js';
import { askTool, askUsage } from './ask.js';
import { pathRefusal, version, FILE_TOOLS } from './files.js';
import { createMemory, MEMORY_FILE } from '../memory-box/index.js';
import { dataDir } from '../memory-main/index.js';

/** Her conversation's agent preset (cordis.patch.yml: preset-dot-chat). */
export const TRUNK_PRESET = 'dot-chat';
/** The name of her one complete prompt section. */
export const TRUNK_SECTION = 'dot-trunk:system';
export const QUIET_MS = 2000, MAX_MS = 8000;
export const PROBE_FILE = 'dsh-dot-trunk-probe.json';
/** What the host puts into her conversation that is left as it is (INTERFACES.md §1.4). */
const AS_IS = ['runtime-context', 'compact-checkpoint'];
const RANK = { us: 0, him: 1, her: 2 };

const argsOf = (exec) => exec?.input ?? exec?.args ?? exec?.arguments ?? {};
/** The answer of a `tools/pre-execute` hook that refuses the call. */
const deny = (reason) => ({ kind: 'deny', reason });
const preview = (s, n) => s.length > n ? `${head(s, n - 1)}…` : s;
const chars = (s) => [...String(s ?? '')].length, thousands = (n) => n.toLocaleString('en-US');
/** How much of a block's limit is used, after its title — for her blocks only (MEMORY-PROTOCOL.md C2). */
const usage = ({ used, limit }) => ` [${Math.round((used / limit) * 100)}% — ${thousands(used)}/${thousands(limit)} 字]`;
/** A block's first line: its title (the block's own), and the use of its limit when it is hers and has one. */
const titleOf = (b) => (b.title ? `# ${b.title}${b.owner === 'her' && b.limit ? usage({ used: b.used ?? chars(b.text), limit: b.limit }) : ''}` : '');
/** Blocks in their fixed order: ours, then his, then hers; within each, as they came. */
const ordered = (blocks) => blocks.map((b, i) => [b, i]).sort(([a, i], [b, j]) => (RANK[a.owner] ?? 0) - (RANK[b.owner] ?? 0) || i - j).map(([b]) => b);
/** Blocks as one system prompt: each block's title line, if any, and its text; a blank line between. */
export const systemFrom = (blocks) => blocks.map((b) => [titleOf(b), String(b.text ?? '').trim()].filter(Boolean).join('\n')).filter(Boolean).join('\n\n');

/**
 * Her system prompt's blocks: how this works (dot.trunk.behavior: how to read what comes in, how to speak, that not
 * every word needs an answer), how hands, reminders and ask (when there is one) are used, his card for her
 * (<home>/persona.md, as it is on disk — read the way the persona component reads it, never through the prompt filler,
 * whose {placeholders} it might happen to contain), then her memory's blocks — in that order.
 */
export const herBlocks = ({ home, ask, memory = [] }) => ordered([
  { name: 'note', owner: 'us', limit: 800, text: prompt('dot.trunk.behavior').trim() }, handsUsage(), clockUsage(), ...(ask ? [askUsage()] : []),
  { name: 'persona', owner: 'him', limit: null, text: readCard(home) }, ...memory,
]);

/** The boxes that come with dot, by the name dot.memory.box may say: main's memory system (the default), the one file. */
export const MEMORY_BOXES = Object.freeze({ main: '../memory-main/index.js', simple: '../memory-box/index.js' });
/**
 * The memory box dot.memory.box names — "main" (the default: main's memory system, src/memory-main), "simple" (the
 * one file she writes herself, src/memory-box), or a module, absolute or from dot's home, that exports createMemory.
 * null for the simple one — also when the named one cannot be loaded, which is warned about.
 */
export async function loadMemoryBox(cfg, logger) {
  const box = cfg.memory?.box || 'main';
  if (box === 'simple') return null;
  try {
    const m = await import(Object.hasOwn(MEMORY_BOXES, box) ? new URL(MEMORY_BOXES[box], import.meta.url).href : pathToFileURL(resolve(cfg.home || join(homedir(), 'dot'), String(box))).href);
    if (typeof m.createMemory !== 'function') throw new Error('no createMemory exported');
    return m.createMemory;
  } catch (err) { logger?.warn?.(`trunk: memory box ${box}: ${err.message}; using the simple one`); return null; }
}

export const name = 'dsh-dot';
export const inject = [];

/** dot's settings (dsh-dot.json "dot"), read at start. */
export const defaults = {
  home: '',             // default ~/dot; her folder is <home>/her
  // The reasoning effort her conversation thinks at ('' or false = whatever dsh's model selector says), set on the
  // session before anything is sent in; an effort the model does not offer is not sent.
  herEffort: 'low',         // how hard her conversation thinks ('' = the model selector's)
  handEffort: 'off',        // a hand starts without reasoning ('' = inherit her conversation's effort)
  // A model outside she can ask (ask.js): { command: [...args, with "{question}" where the text goes], name, timeoutSec,
  // perDay }. Run on this machine, no shell, in an empty temp folder. null (no command): there is no ask tool.
  ask: null,
  // The chance (clock.js, which holds the defaults): { off, quietMin, everyMin, perDay, hours }.
  chance: null,
  // The tidy-up (clock.js, which holds the defaults): { off, after, quietMin, foldOver }.
  night: null,
  // What all her hands may use in a local day, in tokens (hands.js). 0: not held.
  handDayTokens: 30_000_000,
  handTaskTokens: 5_000_000,
  direct: false,       // opt in per installation, keep the old surface intact for rollback
  duplex: true,        // hear new QQ messages up to the last moment a send can still be stopped
  // Her memory (memory-box/): { limit } — her memory file's limit in characters (default 3600); { box } — another memory box's module.
  memory: null,
  // recall below: { timeoutMs, maxChars } — how long a part's recall is waited for (default 400) and how much of what it
  // found goes under a message (default 1200).
  recall: null,
};

export function apply(ctx, config = {}) {
  const logger = ctx.logger('dsh-dot');
  runPendingReset({ logger }); // a reset scheduled on the dot page: before any state is read (src/reset.js)
  const cfg = { ...defaults, ...setValues(config), ...sectionOf('dot', (m) => logger.warn(m)) };
  if (cfg.enabled === false) { logger.info('off (dsh-dot.json: dot.enabled = false)'); return; }
  // Her memory box is loaded first (→ the trunk, once it has started).
  const home = cfg.home || join(homedir(), 'dot');
  const box = cfg.memory?.box || unnamedBox(home, dataDir({ data: cfg.memory?.data, dir: join(home, 'her') }), logger);
  const resolved = { ...cfg, memory: { ...cfg.memory, box } };
  return loadMemoryBox(resolved, logger).then((createMemory) => applyTrunk(ctx, resolved, { logger, deps: createMemory ? { createMemory } : {} }));
}

/**
 * The box when dot.memory.box names none: main's (the default). 1.1.0 ran the simple box in that case by mistake, so
 * one who has only the simple box's file (and nothing of main's) keeps the simple box: what she wrote is not hidden.
 * With both, main's, and he is told the file is not read and how to have it. Nothing is moved, merged or deleted.
 */
function unnamedBox(home, data, logger) {
  // main's is there when its data folder has its memory, or the note a reset of it left (an emptied main is still main).
  const simple = join(home, 'her', MEMORY_FILE), main = existsSync(join(data, 'memory.json')) || existsSync(join(data, NO_BACKFILL));
  let has = false;
  try { has = statSync(simple).size > 0; } catch { /* none */ }
  if (has && !main) { logger.warn(`dot.memory.box is not set and only ${simple} holds her memory: the simple box goes on with it (set dot.memory.box to "main" for main's)`); return 'simple'; }
  if (has) logger.warn(`dot.memory.box is not set: main's memory box (${data}); ${simple} is not read (set dot.memory.box to "simple" for that one)`);
  return 'main';
}

/**
 * @param cfg   dot's settings (defaults + dsh-dot.json "dot")
 * @param deps  for tests: { quietMs, maxMs, sleep, now, tickMs, createMemory }
 */
export function applyTrunk(ctx, cfg, { logger, deps = {} }) {
  const home = cfg.home || join(homedir(), 'dot');
  const herDir = join(home, 'her');
  mkdirSync(herDir, { recursive: true });
  configurePrompts({ home, logger });
  const audit = deps.audit ?? ((event, data = {}) => (ctx.get('dshComputer')?.audit ?? ctx.get('dshPhone')?.audit)?.({ kind: 'dot', event, ...data }));
  const now = deps.now ?? Date.now;
  const store = createJsonStore(join(dshHome(), 'dsh-dot-trunk.json'), {
    onBroken: (g) => { logger.warn(`dsh-dot-trunk.json could not be read (${g.error})`); audit('trunk-state-broken', { state: g.state }); },
    onWriteError: (err) => logger.warn(`dsh-dot-trunk.json not written: ${err.message}`),
  });
  let sessionId = store.get('session') || '';
  // Where a send without `to` goes: the replyTo of the last thing that went into her conversation.
  const direct = cfg.direct === true;
  const duplex = direct || cfg.duplex !== false;
  let current = null, bench, runtime;
  let replyTo = store.get('replyTo') || '', turnScope;
  const ours = (m) => m?.source?.kind === MESSAGE_SOURCE.kind && m?.source?.form === MESSAGE_SOURCE.form;
  const probe = createProbe({ file: join(dshHome(), PROBE_FILE), ours, build: buildText(), logger });
  const qq = () => ctx.get('dshQq');

  // Her memory is a box (docs/MEMORY-PROTOCOL.md): ours unless another was loaded (loadMemoryBox). It gets her folder,
  // where his overrides of its texts are, and whatever dot.memory holds. Every call to it goes through box(): an error
  // of the box is audited and taken as nothing (C12) — her check's alone is audited as a check's (refusal below).
  // A box that calls a model and was given no key of its own (dot.memory.llm.key, or the environment variable it
  // names) gets the host's model as its `llm` (model.js): nothing to fill in for whoever only signed in to dsh.
  const ownKey = cfg.memory?.llm?.key || process.env[cfg.memory?.llm?.keyEnv || 'DEEPSEEK_API_KEY'];
  const memory = (deps.createMemory ?? createMemory)({ ...cfg.memory, ...(ownKey ? {} : { llm: hostModel(ctx, cfg.memory?.llm ?? {}) }), dir: herDir, texts: join(home, 'prompts', 'memory-box') });
  const box = (method, ...args) => {
    const failed = (err) => { audit('trunk-part-error', { part: 'memory', method, why: head(err?.message, 200) }); };
    try { const r = memory[method]?.(...args); return typeof r?.then === 'function' ? r.then(undefined, failed) : r; } catch (err) { failed(err); return undefined; }
  };
  const memoryCheck = (call) => {
    try { return memory.check?.(call)?.refuse || ''; } catch (err) { audit('trunk-check-error', { part: 'memory', tool: call.tool, why: head(err?.message, 200) }); return ''; }
  };
  /** Something happened (went in, was said, was handed over): the chance's quiet, and her memory. Not waited for. */
  const observed = (e, recalled = '') => { chance.heard(e); night.heard(e); box('observe', e, recalled.length); };
  // Bind both ends of the conversation, independently of nicknames or the current owner alias.
  const sameChat = (self, place) => {
    const q = qq();
    return duplex && self && self === q?.selfId && place && place === placeKey('owner', q.owner);
  };
  const privateChat = (self, place, id) => id && sameChat(self, place) ? { self, place, id } : undefined;

  // Her hands now (child session ids): a hand is a subagent of her conversation, by the session header the host writes.
  const hands = new Set();
  let phoneEnd, lastHome; // one shared screen, until the last hand using it finishes
  // A thing she sets going — a hand, a reminder — comes back later as a thing of the host's. Where a send without `to`
  // went when she called is kept by the host's own identity of that thing, never by order or by its words:
  // `asked`: the call itself, from when it runs to its result. A hand: the result names it (value.name), her
  // conversation's subagent/catalog event gives that name its session id (`named`), and `origins` keeps the place by
  // that id until the host's notice of its end (a hand does not outlive this process). A reminder: the result gives its
  // id, which the host says again when it is due (dsh-dot-trunk.json "set": it does outlive this process).
  const asked = new WeakMap(), named = new Map(), waiting = new Map(), origins = new Map();
  const KEPT = 200;
  function origin(id) {
    if (!origins.has(id)) origins.set(id, { to: '', task: '', tokens: 0 });
    return origins.get(id);
  }
  const bind = (name) => {
    const id = named.get(name), from = waiting.get(name);
    if (!id || !from) return;
    named.delete(name); waiting.delete(name);
    Object.assign(origin(id), from);
    audit('trunk-hand-from', { hand: id, to: from.to, task: from.task });
  };
  // Old versions know only "set" (id → destination). Bind the verified speaker alongside it, with
  // the same lifetime. An alias without a known account cannot name a recipient after a restart.
  function reminderTo(id) {
    const set = store.get('set') ?? {};
    if (!Object.hasOwn(set, id)) return;
    const to = set[id];
    if (!duplex) return to;
    const speaker = store.get('reminderOwners')?.[id];
    if (!speaker) return to === 'owner' ? '' : to;
    turnScope?.speakers.add(speaker);
    return speaker === placeKey('owner', qq()?.owner) ? to : '';
  }
  function rememberReminder(id, to, speaker) {
    const place = to === 'owner' && speaker ? speaker : to;
    const set = Object.fromEntries(Object.entries({ ...store.get('set'), [id]: place }).slice(-KEPT));
    const owners = { ...store.get('reminderOwners'), [id]: speaker };
    const reminderOwners = Object.fromEntries(Object.keys(set).filter(k => owners[k]).map(k => [k, owners[k]]));
    if (speaker || store.get('reminderOwners')) store.update({ set, reminderOwners });
    else store.set('set', set);
  }
  const spend = createSpend({ limit: cfg.handDayTokens, store, now, audit });
  const isHand = (h) => !direct && Boolean(sessionId && h?.origin === 'subagent' && h.parentSession === sessionId);
  const valve = createValve({ audit, note: probe.note });

  // ── her conversation ──
  let making = 0, opening;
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
  // Her conversation thinks at dot.herEffort, set on the session before anything is sent in; a hand at dot.handEffort.
  const thought = new WeakSet();
  async function thinkAt(agent, want = cfg.herEffort) {
    if (!want || thought.has(agent)) return;
    thought.add(agent);
    try {
      const m = agent.model;
      if (typeof m?.select !== 'function') return;
      const cur = (typeof m.current === 'function' ? m.current() : null) ?? ctx.get('agentDefaultModel')?.currentSelection?.();
      if (!cur?.provider || !cur?.model) return;
      const { effort } = await effortFor(ctx, cur, want);
      if (effort && effort !== cur.reasoningEffort) m.select({ provider: cur.provider, model: cur.model, reasoningEffort: effort });
    } catch (err) { logger.warn(`trunk: reasoning effort not set: ${err.message}`); }
  }
  // Where a send without `to` goes: where the last thing that went into her conversation came from. Set when a thing
  // goes in (agent/pre-step), not when it is handed to the host: what she is doing in the step before keeps its place.
  // undefined: this thing has no place of its own, the last one stays; '': it has none and says so — a send names its `to`.
  const reply = (to) => { if (to === undefined || to === replyTo) return; replyTo = to; store.set('replyTo', to); };
  /** What her memory recalls for a message, within dot.recall's time and length (MEMORY-PROTOCOL.md C6). */
  async function recall(e) {
    const r = cfg.recall ?? {}, ms = Number(r.timeoutMs) >= 0 ? Number(r.timeoutMs) : 400, max = Number(r.maxChars) > 0 ? Number(r.maxChars) : 1200;
    let timer;
    const late = new Promise((ok) => { timer = setTimeout(ok, ms); timer.unref?.(); });
    const found = await Promise.race([box('recall', e), late]); // her memory: a message is about to go in
    clearTimeout(timer);
    return head(String(found?.text ?? '').trim(), max);
  }
  /**
   * The one way in: one thing ({ at, kind, place, from, text, images, replyTo, label? }) as one message in the
   * envelope — a turn of its own when she is idle, her next step when she is in one.
   */
  async function deliver(event, ticket, idle, before) {
    if (runtime) return runtime.deliver(event, ticket, idle, before);
    const controller = ctx.get('sessionController');
    if (!controller) throw new Error('no sessionController');
    let agent = sessionId ? await live(sessionId) : null;
    if (!agent) {
      opening ??= open(controller).finally(() => { opening = undefined; });
      const id = await opening;
      agent = await live(id);
    }
    if (!agent) throw new Error(`her conversation ${sessionId} could not be reached`);
    setup(agent); // agent/created may have come before this plugin listened (a reload)
    await thinkAt(agent);
    const e = { at: now(), ...event };
    // A phone notification has no QQ recipient, even if her previous chat was a group.
    if (duplex && e.kind === 'notice' && e.replyTo === undefined) e.replyTo = '';
    const recalled = e.kind === 'message' ? await recall(e) : '';
    // Reading the disks and opening a session may take time. Compare the original record
    // by identity so that even two messages received within a millisecond stay distinct.
    if (duplex && idle && (before !== store.get('chance') || channel.hasUnread() ||
        !qq()?.connected || !sameChat(idle.self, idle.place) || agent.status === 'running')) return false;
    const text = withRecall(envelope(e), recalled);
    const message = createUserMessage({ content: e.images?.length ? withImages(text, e.images) : [{ type: 'text', text }],
      source: { ...MESSAGE_SOURCE, place: e.place ?? '', ...(e.replyTo === undefined ? {} : { replyTo: e.replyTo }), ...(duplex && idle ? { idle } : {}) } });
    if (ticket) ticket.id = message.id;
    if (agent.status === 'running' && typeof agent.steer === 'function') agent.steer(message); else agent.followup(message);
    if (ticket?.self && e.from === 'owner') e.chat = privateChat(ticket.self, e.place, message.id);
    observed(e, recalled);
  }

  // ── QQ, and the chance ──
  const channel = createChannel({ qq, deliver, duplex,
    scope: () => runtime?.scope() ?? turnScope, replyTo: () => runtime?.scope()?.to ?? replyTo,
    ...(direct && { onArrival: mark => runtime?.arriving(mark), onDropped: () => runtime?.dropped(), onBubble: e => runtime?.bubble(e) }),
    store: () => ctx.get('attachments'), quietMs: deps.quietMs ?? QUIET_MS, maxMs: deps.maxMs ?? MAX_MS, ...(deps.sleep ? { sleep: deps.sleep } : {}), audit, logger });
  // What QQ itself brought in the last two minutes: the QQ app on her phone, signed in to the same account, shows a
  // notification for each of these too, and that one is not told to her a second time (flushNotices).
  const QQ_APP = 'com.tencent.mobileqq', viaQq = [];
  const heardQq = (m, original) => { const text = String(m?.text ?? '').trim(); if (text) { viaQq.push({ text, at: now() }); if (viaQq.length > 40) viaQq.shift(); } return channel.heard(m, original); };
  ctx.inject(['dshQq'], (c) => c.effect(() => channel.listen(c.dshQq, heardQq), 'dsh-dot/trunk: qq messages'));
  ctx.effect(() => () => channel.stop(), 'dsh-dot/trunk: batches waiting');
  // What her phone shows her (the phone says which apps count): the notifications of a second or two as one message.
  const notices = []; let noticeTimer = null;
  const binding = () => JSON.stringify([qq()?.selfId, qq()?.owner]);
  const flushNotices = () => {
    noticeTimer = null;
    const twice = (n) => n.pkg === QQ_APP && Boolean(n.text) && viaQq.some((q) => now() - q.at < 120_000 && (q.text === n.text || q.text.endsWith(n.text)));
    const identity = binding();
    const kept = notices.splice(0).filter(n => !twice(n) && (!direct || n.binding === identity));
    if (!kept.length) return;
    // A phone notification has no QQ sender. Keep it at the source while
    // a conversation is live. On its own wake it has no default address.
    if (runtime?.foreground) { notices.push(...kept); return; }
    const text = kept.map((n) => `${n.pkg}：${[n.title, n.text].filter(Boolean).join(' — ')}`).join('\n');
    deliver({ kind: 'notice', at: kept[0].at, label: prompt('dot.trunk.notice.label').trim(), text }).catch((err) => logger.warn(`trunk: phone notification not delivered: ${err.message}`));
  };
  const resumeNotices = () => {
    if (notices.length && !noticeTimer) flushNotices();
  };
  ctx.inject(['dshPhone'], (c) => c.effect(() => c.dshPhone.onNotification?.((n) => {
    notices.push({ pkg: String(n.pkg ?? ''), title: preview(String(n.title ?? ''), 80), text: preview(String(n.text ?? ''), 300),
      at: now(), binding: binding() });
    if (!noticeTimer) { noticeTimer = setTimeout(flushNotices, deps.noticeMs ?? 1500); noticeTimer.unref?.(); }
  }) ?? (() => {}), 'dsh-dot/trunk: phone notifications'));
  ctx.effect(() => () => { clearTimeout(noticeTimer); }, 'dsh-dot/trunk: notifications waiting');
  const devices = () => ({ phone: ctx.get('dshPhone'), computer: ctx.get('dshComputer') });
  const diskText = async (warningsOnly = false) => (await guestDisks(devices()))
    .filter(d => !warningsOnly || d.level !== 'ok')
    .map(d => `${d.level === 'warn' ? '⚠️ ' : ''}${d.name}：${d.detail}`).join('\n');
  // Routine readings belong in /dot status. Only warnings enter her quiet turns.
  const withDisks = async (e, idle) => {
    const before = idle && store.get('chance');
    const text = [e.text, await diskText(true)].filter(Boolean).join('\n');
    return deliver({ ...e, text }, undefined, idle, before);
  };
  const busyHands = () => [...hands].filter((id) => ctx.get('agents')?.get?.(id)?.status === 'running').length;
  const chance = createChance({ settings: cfg.chance, store, now, qq, busy: busyHands, inTurn: () => runtime?.busy || current?.agent?.status === 'running' || channel.hasUnread(), over: spend.over, deliver: withDisks, audit });
  // The tidy-up (clock.js): her folder versioned, one message of it, and after her turn the host's own compaction,
  // asked for now instead of at its threshold — when that turn was the tidy-up alone and there is enough to fold.
  const born = now();
  let context = 0; // what went into her last model call, in tokens
  const versioned = async (label) => { const v = await version(herDir, label, deps.git); if (!v.ok) audit('trunk-version-skipped', { label, why: v.why }); return v; };
  async function fold() {
    if (direct) return false; // each direct read already uses a bounded evidence window
    const agent = sessionId ? await live(sessionId) : null;
    const service = agent && (ctx.get('agentPresets')?.serviceFor?.(agent, 'compaction') ?? ctx.get('compaction'));
    if (typeof service?.compactNow !== 'function') throw new Error('the host offers no compactNow for her conversation');
    const r = await service.compactNow(agent, AbortSignal.timeout(deps.foldMs ?? 5 * 60_000));
    audit('trunk-fold', { session: sessionId, folded: r != null });
    return r != null;
  }
  const night = createNight({
    settings: cfg.night, store, now, since: born, has: () => direct ? runtime?.hasHistory : Boolean(sessionId), busy: busyHands, inTurn: () => runtime?.busy || current?.agent?.status === 'running',
    context: () => context, moment: (name) => (name === 'beforeCompact' ? Promise.resolve().then(() => memory.moment?.(name)) : box('moment', name)), deliver: withDisks, fold, version: versioned, audit,
  });
  const clockError = err => logger.warn(`trunk: clock: ${err.message}`);
  const tick = setInterval(() => chance.chance().catch(clockError).then(() => night.start()).catch(clockError), deps.tickMs ?? 60_000);
  tick.unref?.();
  ctx.effect(() => () => clearInterval(tick), 'dsh-dot/trunk: chances and the tidy-up');

  // ── what she may call ──
  // Her own tools (send; ask when dot.ask is set; her memory's), and the host tools her preset carries for her.
  const ask = askTool({ settings: cfg.ask, store, audit });
  const said = (r, id) => {
    const place = placeKey(r.to, qq()?.owner);
    runtime?.confirmed(id);
    const scope = runtime?.scope() ?? turnScope;
    const chat = privateChat(scope?.self, place, id);
    if (chat && r.pictures?.length) chat.images = r.pictures.length;
    if (chat && scope?.experience?.devices.size) chat.devices = [...scope.experience.devices.values()].map(d => ({ ...d }));
    observed({ at: now(), kind: 'said', place, ...(chat ? { chat } : {}), text: [...r.said, ...(r.pictures ?? []).map((p) => `[图 ${p}]`)].join('\n') });
  };
  // Only a wholly paused batch can yield the step. An independent tool's result may still need her.
  function pausedCall() {
    if (!turnScope?.unpaused) return false;
    turnScope.unpaused--;
    return turnScope.unpaused === 0;
  }
  // A paused sibling still belongs to the same batch. Never infer "alone" from the remaining count.
  const alone = (exec, name) => runtime ? runtime.alone(exec, name) : Boolean(exec?.callId && exec.callId === turnScope?.single?.id && turnScope.single.name === name);
  const send = sendTool(channel, said, pausedCall, duplex && !direct ? alone : undefined, duplex ? chance.uncertain : undefined);
  const memoryTools = box('tools')?.tools ?? [];
  const extra = [...memoryTools, ...(duplex ? [quietTool(alone)] : [])];
  const tools = [send, ...(ask ? [ask] : []), ...extra];
  const allowed = new Set([send.name, ...(direct ? [] : [HAND_TOOL, STOP_TOOL]), ...SCHEDULE_TOOLS, ...(ask ? [ask.name] : []), ...FILE_TOOLS, ...extra.map((t) => t.name)]);
  // What her calls land on, for the valve (src/lands.js): a send, where it goes (where a send without `to` goes, as
  // channel.js resolves it); the rest of hers land nowhere a line could say — handing over, stopping a hand, her
  // reminders, asking, her memory, the files in her folder. So the valve's unlanded audit means a tool nobody vouched for.
  const sendLands = async (a) => { const to = String(a.to ?? '').trim() || (runtime?.scope()?.to ?? replyTo); return to ? prompt('dot.trunk.send.lands', { to: placeKey(to, qq()?.owner) || to }) : null; };
  ctx.effect(() => {
    const offs = [registerLands(send.name, sendLands), ...[...allowed].filter((n) => n !== send.name).map((n) => registerLands(n, async () => null))];
    return () => { for (const f of offs) f(); };
  }, 'dsh-dot/trunk: what her calls land on');
  const hersToCall = (name) => allowed.has(name) || isHers(name);
  /** Why her agent may not run this call ('' when it may). */
  const refusal = (exec) => {
    const tool = String(exec?.name ?? ''), input = argsOf(exec);
    if (!hersToCall(tool)) return prompt('dot.trunk.refused.tool', { tool, tools: [...allowed].join('、') });
    return scheduleRefusal(tool, input) || pathRefusal(herDir, tool, input) || (tool === HAND_TOOL ? spend.refusal() : '') || memoryCheck({ who: 'her', tool, input }); // her memory: last
  };
  // Her system prompt. A block of ours past its limit is not cut: it is audited once (the built-in ones are held to theirs by a test).
  const over = new Set();
  const blocksNow = (shared = false) => {
    const blocks = herBlocks({ home, ask, memory: shared ? [] : box('blocks', 'her') ?? [] });
    const visible = shared ? blocks.filter(block => block.owner === 'us') : blocks;
    return direct ? visible.map(b => b.name === 'hands' ? { ...handNote(), name: 'devices' } : b) : visible;
  };
  const systemNow = (shared = false) => {
    const blocks = blocksNow(shared);
    for (const b of blocks) if (b.owner === 'us' && b.limit && chars(b.text) > b.limit && !over.has(b.name)) { over.add(b.name); audit('trunk-block-over', { block: b.name, chars: chars(b.text), limit: b.limit }); }
    return systemFrom(blocks);
  };

  function onRest() {
    probe.write(); spend.keep();
    const mine = night.closing();
    if (!mine) return;
    const t = setTimeout(() => night.ended(mine).catch(clockError), deps.settleMs ?? 1000);
    t.unref?.();
  }
  if (direct) {
    runtime = createDirect(ctx, {
      cfg, home, herDir, store, channel, qq, memory, memoryCheck, memoryTools, tools, valve, observed, recall, box,
      sameChat, privateChat, reply, rememberReminder, spend, systemNow, audit, logger, now, probe, onRest, onQuiet: resumeNotices,
      onContext: u => { context = Number(u.inputTokens ?? 0) + Number(u.cacheReadTokens ?? 0) + Number(u.cacheWriteTokens ?? 0); },
    });
    return mount();
  }

  // ── legacy only. No agent setup, delegation or model hooks on the direct path ──
  const ready = new WeakSet();
  function setup(agent, how = 'resume') {
    if (!agent?.ctx || ready.has(agent)) return;
    ready.add(agent);
    const a = agent.ctx;
    box('moment', 'opened', { how }); // her memory: her conversation is opened
    probe.note('preset.sessionHeader', agent.session?.header?.agentPreset ?? null);
    probe.note('hands.subagents', !direct && typeof ctx.get('subagents')?.startActivation === 'function');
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
      const deny = globalToolNames(ctx.get('tools')).filter((n) => !hersToCall(n)), k = deny.join('\n');
      if (k === hidden) return;
      hidden = k;
      try { lift?.(); } catch { /* gone with her agent */ }
      lift = null;
      if (deny.length) { try { lift = a.tools.restrict({ deny }); } catch (err) { logger.warn(`trunk: restrict: ${err.message}`); } }
    };
    if (typeof a.tools?.register === 'function') {
      for (const t of tools) { try { a.tools.register(t); } catch (err) { degrade(`tool:${t.name}`, err); } }
      if (a.tools.setRoot) scopeTools(a.tools, hersToCall);
      else if (typeof a.tools.restrict === 'function') {
        hide();
        for (const n of NOT_HERS) { try { a.tools.restrict({ deny: [n] }); } catch { /* not in her preset: nothing to hide */ } }
      }
      try { a.tools.guard?.((exec) => refusal(exec) || undefined); } catch (err) { logger.warn(`trunk: guard: ${err.message}`); }
    } else degrade('tools', 'agent.ctx.tools.register is not a function: she has no tools of ours in this session');
    // A message explicitly removed from this agent's inbox cannot enter a later step.
    if (duplex) a.on?.('agent/inbox/discarded', ({ message }) => channel.discarded(message));
    // 3. Whether the host's turn-stopping hook fires at all (nothing depends on it yet).
    if (typeof a.on === 'function') { a.on('agent/turn-stopping', () => { probe.stopping(); }); probe.note('turnStopping.registered', true); }
    else probe.note('turnStopping.registered', false);
    current = { agent, hide: a.tools?.setRoot ? null : hide, degrade };
    audit('trunk-agent-ready', { session: agent.session?.id, tools: [...allowed] });
  }

  // A hand inherits her conversation's folder (on his machine), and the host's runtime context names it as the hand's
  // working directory — required context, which suppressRuntimeContext keeps. A hand has no tool that works there: its
  // shell runs in her computer, where that folder is not. So each runtime context whose text names the folder is
  // shadowed on the hand, by name, with nothing: the hand is told no directory rather than a false one.
  function setupHand(agent, dir) {
    const sp = agent.ctx?.systemPrompt, unsaid = new Set();
    const compat = ctx.get('dshDotCompat');
    const accepts = (name) => compat ? !compat.hiddenFor('hand', [name]).length : hasLands(name);
    if (agent.ctx?.tools?.setRoot) scopeTools(agent.ctx.tools, accepts);
    if (typeof agent.ctx?.on !== 'function' || typeof sp?.context !== 'function') return;
    agent.ctx.on('system-prompt/assemble', async (asm, c, next) => {
      let r = await next();
      // DSH registers host computer instructions independently of its tool declarations.
      if (!accepts('cua_run_code') && !accepts('cua') && r.sections?.some((s) => s.name === 'computer-use:dsh-cua')) {
        r = { ...r, sections: r.sections.filter((s) => s.name !== 'computer-use:dsh-cua') };
      }
      if (!dir) return r;
      const named = (r?.contexts ?? []).filter((x) => String(x?.text ?? '').includes(dir) && !unsaid.has(x.name));
      if (!named.length) return r;
      for (const x of named) {
        unsaid.add(x.name);
        try { sp.context({ name: x.name, order: sp.getContextOrder?.('WORKING_DIRECTORY') ?? 100, required: true, interpolate: false, text: '' }); } catch (err) { audit('trunk-hand-context', { session: agent.id, context: x.name, why: head(err?.message, 200) }); }
      }
      probe.note('hands.unsaid', [...unsaid]);
      return { ...r, contexts: r.contexts.filter((x) => !unsaid.has(x.name)) };
    });
  }
  // The development bench (bench.js): hands with a fixed input, without her. `benched`: what the hand being made now
  // starts with; `watched`: who is listening to a hand's session events.
  let benched = null;
  // The host's subagents service as her conversation has it: asked for each way the host may offer it, the first that answers.
  const subagentsOf = (agent) => {
    const ways = [() => agent.ctx.get('subagents'), () => ctx.get('agentPresets').serviceFor(agent, 'subagents'), () => { let s; agent.ctx.inject(['subagents'], (c) => { s = c.subagents; }); return s; }, () => ctx.get('subagents')];
    for (const way of ways) { try { const s = way(); if (typeof s?.startActivation === 'function') return s; } catch { /* not this way */ } }
    return undefined;
  };
  const watched = new Map();
  bench = createBench({ subagents: subagentsOf, parent: () => (sessionId ? live(sessionId) : null), prepare: (spec) => { benched = spec; }, watch: (id, fn) => { if (fn) watched.set(id, fn); else watched.delete(id); }, shell: (line) => ctx.get('dshPhone')?.shell?.(line), now, audit });
  ctx.on('agent/created', async ({ agent } = {}) => {
    const h = agent?.session?.header;
    if (isHand(h)) {
      hands.add(agent.id); origin(agent.id).bench = Boolean(benched); // a hand of the bench is not counted in her hands' day
      probe.note('hands.created', { n: hands.size, agentPreset: h.agentPreset ?? null, origin: h.origin ?? null, parentSession: h.parentSession ?? null, cwd: h.cwd ?? null });
      // What a hand starts with: its note, and what her memory has for it.
      const asked = benched; // a hand of the development bench (bench.js): its effort, and words frozen into its opening
      try {
        const notes = asked ? [] : box('blocks', 'hand') ?? [];
        const text = [systemFrom(ordered([handNote(), ...notes])), asked?.note].filter(Boolean).join('\n\n');
        agent.ctx?.systemPrompt?.section?.({ name: 'dot-trunk:hand', order: 5, interpolate: false, text: () => text });
      } catch { /* the hand goes without */ }
      setupHand(agent, h.cwd);
      box('moment', 'hand', { id: agent.id, live: true }); // her memory: a hand came
      await thinkAt(agent, asked?.effort ?? cfg.handEffort);
      audit('trunk-hand-started', { session: agent.id });
    } else if (hers(agent)) setup(agent, making > 0 ? 'start' : 'resume');
  });
  ctx.on('agent/disposed', ({ agent } = {}) => {
    if (current?.agent === agent) current = null;
    if (turnScope?.agent === agent) turnScope = undefined;
    if (hands.delete(agent?.id)) {
      box('moment', 'hand', { id: agent.id, live: false }); spend.keep();
      // A result can arrive after disposal. Keep the last KEPT by finish order.
      const finished = origins.get(agent.id);
      if (origins.delete(agent.id)) origins.set(agent.id, finished);
      if (origins.size > hands.size + KEPT) {
        for (const id of origins.keys()) if (!hands.has(id)) { origins.delete(id); break; }
      }
    }
  });
  // Every call of hers and of her hands, first of the hooks: the valve; for a hand's, then her memory's check (who = hand).
  ctx.on('tools/pre-execute', async (exec, next) => {
    const s = exec?.agent?.session, hand = isHand(s?.header);
    if (!hand && !(sessionId && s?.id === sessionId)) return next();
    const tool = String(exec.name ?? ''), input = argsOf(exec);
    exec.dotGated = true; // computer/gate.js leaves these calls to the valve
    // One hand past dot.handTaskTokens: no call of its runs any more, so it ends with what it has (said once in the audit).
    const o = hand ? origins.get(s?.id) : null;
    if (o && Number(cfg.handTaskTokens) > 0 && o.tokens >= Number(cfg.handTaskTokens)) {
      if (!o.over) { o.over = true; audit('trunk-hand-over', { hand: s.id, tokens: o.tokens, limit: Number(cfg.handTaskTokens) }); }
      return deny(prompt('dot.trunk.hand.over', { used: thousands(o.tokens), limit: thousands(Number(cfg.handTaskTokens)) }));
    }
    const why = (await valve(tool, input, s)) || (hand ? memoryCheck({ who: 'hand', tool, input, exec }) : '');
    if (!why && setsGoing(exec) && channel.pauseStart()) {
      pausedCall();
      return deny(prompt('dot.trunk.start.paused').trim());
    }
    return why ? deny(why) : next();
  }, { prepend: true });
  // A call of hers that sets a thing going, as it runs (after every refusal): where a send goes now. And its result:
  // the hand's name or the reminder's id, by which that place is found again; her memory is told of a hand only now.
  // A reminder's words changed (schedule_edit with a prompt) is set going again, from wherever she is now.
  const setsGoing = (exec) => Boolean(sessionId) && exec?.agent?.session?.id === sessionId && (exec.name === HAND_TOOL || (['schedule_create', 'schedule_edit'].includes(exec.name) && typeof argsOf(exec).prompt === 'string'));
  ctx.on('tools/execute', (exec, next) => {
    if (setsGoing(exec)) {
      // An approval or an earlier tool in the same batch can have taken time after pre-execute.
      if (channel.pauseStart()) {
        pausedCall();
        throw new Error(prompt('dot.trunk.start.paused').trim());
      }
      const owner = turnScope?.owner ?? placeKey('owner', qq()?.owner);
      const speaker = duplex && (turnScope?.speakers.size || placeKey(replyTo, qq()?.owner) === owner) ? owner : '';
      asked.set(exec, { to: replyTo, speaker });
    }
    const hand = origins.get(exec.agent?.session?.id);
    if (hand && PHONE_TOOLS.includes(exec.name)) hand.phone = true;
    return next();
  });
  ctx.on('tools/result', (exec, result) => {
    const value = result?.value ?? result?.meta;
    // A device can confirm an input independently of the hand's closing words.
    const hand = origins.get(exec.agent?.session?.id);
    if (hand && PHONE_TOOLS.includes(exec.name)) {
      const action = exec.name !== 'phone_look' && exec.name !== 'phone_wait';
      const failed = result?.isError || value?.error;
      // A later action may have no receipt of its own. Keep the last actual receipt without presenting it
      // as the last action, or treating success on another input as confirmation of an uncertain one.
      if (value?.receipt && !result?.isError) {
        const prior = hand.receipt;
        hand.receipt = { text: value.receipt, uncertain: Boolean(value.error), earlier: prior?.uncertain || prior?.earlier };
      } else if (action && hand.receipt) {
        if (failed || !hand.receipt.after) hand.receipt.after = failed ? 'error' : 'action';
      }
      if (hand.phone && action) {
        if (exec.name === 'phone_key' && argsOf(exec).key === 'home') lastHome = failed ? 'unknown' : 'pressed';
        else if (!failed) lastHome = undefined;
      }
    }
    if (!asked.has(exec)) return;
    const { to, speaker } = asked.get(exec), input = argsOf(exec);
    asked.delete(exec);
    if (!result || result.isError) return;
    if (exec.name === HAND_TOOL) {
      observed({ at: now(), kind: 'task', place: 'hand', text: String(input.prompt ?? '') });
      if (typeof value?.name !== 'string') { audit('trunk-hand-unnamed', {}); return; }
      // The short label is for the audit. The hand may have been given conditions that the label leaves out.
      waiting.set(value.name, { to, speaker, task: preview(oneLine(input.description || input.prompt), 80), request: input.prompt }); bind(value.name);
    } else if (typeof value?.id === 'string' && value.code === undefined) {
      const set = store.get('set') ?? {};
      if (exec.name === 'schedule_create') rememberReminder(value.id, to, speaker);
      // Its words changed from somewhere else than where it was set: which place it now speaks to is not known, so it
      // has none (due, she names `to`) rather than going back where it was set with words meant for here.
      else if (Object.hasOwn(set, value.id) && set[value.id] !== to && !(to === 'owner' && speaker === set[value.id])) {
        store.set('set', { ...set, [value.id]: '' });
        audit('trunk-reminder-unplaced', { id: value.id, was: set[value.id], changedAt: to });
      }
    }
  });
  ctx.on('tools/change', () => current?.hide?.());
  // What the host puts into her conversation itself, by its source.kind, as the thing it is: a reminder due or a task of
  // hers changed (schedule), a hand's end (subagent-settled), his words typed into dsh (user).
  const fromHost = {
    schedule: (m) => scheduleEvent(m, reminderTo, qq()?.owner),
    'subagent-settled': async (m) => {
      const id = String(m?.source?.senderSessionId ?? ''), from = origins.get(id);
      const rebound = from?.speaker && from.speaker !== placeKey('owner', qq()?.owner);
      const e = settledEvent(m, rebound ? '' : from?.to, qq()?.owner);
      const notice = await from?.phoneNotice;
      if (notice) e.text += '\n' + table('dot.trunk.result.phone')[notice];
      if (from && !from.told) { from.told = true; audit('trunk-result', { hand: id, stop: String(m?.source?.stopReason ?? 'completed'), to: e.replyTo, task: from.task, tokens: from.tokens }); }
      return { ...e, speaker: from?.speaker, task: from?.request || from?.task, receipt: from?.receipt?.text,
        ...(duplex && from?.receipt ? { after: from.receipt.after, earlierUnknown: from.receipt.earlier } : {}) };
    },
    user: typedEvent,
  };
  // Reuse the existing opportunity, at admission only. No recall model and no extra wake.
  function atRest(m, agent) {
    const idle = m.source.idle;
    if (!idle || !duplex) return m;
    const c = store.get('chance') ?? {};
    if (!sameChat(idle.self, idle.place) || !qq()?.connected || channel.hasUnread() ||
        Math.max(c.him ?? 0, c.her ?? 0, c.uncertain ?? 0) > idle.at) return null;
    if (typeof memory.recentPrivate !== 'function') return m;
    const live = agent.session.deriveMessages?.();
    if (!Array.isArray(live)) return m;
    const visible = new Set(live.map(x => x.role === 'tool' ? x.toolCallId : x.id));
    const maxChars = Number(cfg.recall?.maxChars) > 0 ? Number(cfg.recall.maxChars) : 1200;
    const found = box('recentPrivate', { ...idle, maxChars, visible });
    if (typeof found !== 'string' || !found || found.length > maxChars) return m;
    return { ...m, content: [{ type: 'text', text: withRecall(textOf(m.content), found) }] };
  }
  // At the step it goes in, it goes in the envelope too. The message keeps its id, role and source.
  const unknown = new Set();
  ctx.on('agent/pre-step', async (payload, next) => {
    if (!sessionId || payload?.agent?.session?.id !== sessionId) {
      const foreign = m => ours(m) && m.source.idle;
      if (!payload?.messages?.some(foreign)) return next();
      const step = await next();
      if (step?.kind !== 'enter' || !Array.isArray(step.messages)) return step;
      const messages = step.messages.filter(m => !foreign(m));
      return messages.length ? { ...step, messages } : { kind: 'reject' };
    }
    const claimed = duplex && Array.isArray(payload.messages) ? payload.messages.filter(ours) : [];
    const decision = await next(); // a thrown hook can return its claims to the inbox
    try {
      if (payload.signal?.aborted || decision?.kind !== 'enter' || !Array.isArray(decision.messages)) return decision;
      // A tool result belongs to the same turn as the decision that requested it. A new room steering the
      // next step must not silently become the recipient of that result. A fresh turn has its own scope.
      if (duplex && (!Number.isSafeInteger(payload.turn) || turnScope?.agent !== payload.agent || turnScope.turn !== payload.turn)) {
        turnScope = { agent: payload.agent, turn: payload.turn, places: new Set(), speakers: new Set(), owner: placeKey('owner', qq()?.owner), self: qq()?.selfId };
      }
      // A denied start cannot conclude a turn. Avoid asking again about the same stale inputs. If anything
      // came in while next() ran (even after the host claimed its batch), let the driver keep draining.
      const inbox = payload.agent.inbox;
      if (turnScope?.unpaused === 0 && payload.messages?.length === 0 && !decision.messages.length &&
          inbox?.nextStep?.length === 0 && inbox?.nextTurn?.length === 0) return { kind: 'reject' };
      const messages = [], places = duplex ? turnScope.places : new Set(), before = places.size;
      let destination;
      const enters = (to) => {
        if (to === undefined) return;
        places.add(duplex ? placeKey(to, qq()?.owner) || to : to);
        destination = to;
      };
      for (const m of decision.messages) {
        const kind = String(m?.source?.kind ?? ''), at = now();
        if (ours(m)) {
          const input = m.source.idle && decision.messages.length > 1 ? null : atRest(m, payload.agent);
          if (!input) continue;
          enters(m.source.replyTo);
          messages.push(input);
          continue;
        }
        if (AS_IS.includes(kind) || m?.role !== 'user') { messages.push(m); continue; }
        if (!Object.hasOwn(fromHost, kind)) {
          if (!unknown.has(kind)) { unknown.add(kind); audit('trunk-unknown-inbound', { kind }); }
          messages.push(m); continue;
        }
        const { speaker, after, earlierUnknown, ...e } = { at, ...await fromHost[kind](m) };
        if (duplex && speaker) turnScope.speakers.add(speaker);
        const recalled = e.kind === 'message' ? await recall(e) : '';
        const text = withRecall(envelope({ ...e, after, earlierUnknown }), recalled);
        messages.push({ ...m, content: [{ type: 'text', text }, ...(Array.isArray(m.content) ? m.content.filter((b) => b?.type === 'image') : [])] });
        enters(e.replyTo); observed(e, recalled);
      }
      // A cancellation while waiting for recall or a hand's return may put the batch back, with its
      // original binding. Commit the destination once, after all waits, for the whole step.
      if (payload.signal?.aborted) return decision;
      if (decision.messages.length && !messages.length) return { kind: 'reject' };
      if (duplex) for (const m of messages) if (ours(m)) channel.entered(m, turnScope);
      reply(places.size > 1 ? '' : destination);
      if (places.size > 1 && before !== places.size) audit('trunk-places-mixed', { places: [...places] });
      return { ...decision, messages };
    } catch (err) { audit('trunk-pre-step-error', { why: head(err?.message, 200) }); return decision; }
    finally {
      // Anything successfully admitted was already retired by entered(). A rejected or replaced claim
      // need not be followed by an inbox/discarded event.
      if (!payload.signal?.aborted) for (const m of claimed) channel.discarded(m);
    }
  }, { prepend: true });
  // Every session's events (her hands' are other sessions): what a hand's model calls cost; in hers, which session a
  // new hand's name is, and how long her conversation is.
  ctx.on('session/event', (session, event) => {
    const hand = origins.get(session?.id);
    watched.get(session?.id)?.(event);
    const usage = hand && isModelResponse(event) && event.data?.usage;
    if (usage) { hand.tokens += tokensOf(usage); if (!hand.bench) spend.spent(usage); }
    // An intermediate message, a denied call or a cancelled turn cannot close the user's screen.
    if (hand && event?.type === 'turn/start') hand.phoneNotice = hand.receipt = undefined;
    if (hand && event?.type === 'tool/call') hand.choice = undefined;
    if (hand?.phone && event?.type === 'assistant/message') hand.choice = phoneChoice(textOf(event.data?.message?.content));
    if (hand?.phone && event?.type === 'turn/end') {
      hand.phone = false;
      const choice = event.data?.reason?.kind === 'completed' && hand.choice;
      // Only an explicit handoff holds a task in front. Without a decision, leave idle return alone.
      if (choice === 'handoff') phoneEnd = choice;
      else if (choice !== 'home' || lastHome === 'unknown') phoneEnd ??= 'unconfirmed';
      const others = [...hands].some((id) => id !== session.id && origins.get(id)?.phone && ctx.get('agents')?.get?.(id)?.status === 'running');
      if (others) hand.phoneNotice = 'shared';
      else {
        const action = phoneEnd ?? 'home';
        const done = { keep: action === 'handoff', homePressed: lastHome === 'pressed' };
        phoneEnd = lastHome = undefined;
        hand.phoneNotice = Promise.resolve().then(async () => {
          if (action !== 'unconfirmed') await ctx.get('dshPhone').handDone(done);
          audit('trunk-phone-' + action, { hand: session.id });
          if (action === 'unconfirmed') return action;
        }).catch(err => {
          audit('trunk-phone-' + action, { hand: session.id, failed: head(err?.message, 160) });
          return 'failed';
        });
      }
    }
    if (!sessionId || session?.id !== sessionId) return;
    if (event?.type === 'subagent/catalog' && event.data?.name && event.data?.childId) { named.set(String(event.data.name), String(event.data.childId)); bind(String(event.data.name)); }
    if (event?.type === 'assistant/message') {
      const u = event.data?.usage, content = event.data?.message?.content;
      context = (u ? Number(u.inputTokens ?? 0) + Number(u.cacheReadTokens ?? 0) + Number(u.cacheWriteTokens ?? 0) : 0) || context;
      // The assistant message precedes the individual tool/call events, including in a parallel batch.
      if (turnScope) {
        const calls = Array.isArray(content) ? content.filter(b => b.type === 'tool-call') : [];
        turnScope.unpaused = calls.length || undefined;
        turnScope.single = calls.length === 1 ? { name: calls[0].name, id: calls[0].id } : undefined;
      }
    }
    probe.event(event);
    if (event?.type === 'user/message' && event.data?.source?.kind === 'subagent-settled') probe.note('hands.notice', head(textOf(event.data.content), 300));
    if (event?.type === 'compaction/end' && event.data?.error === undefined) box('moment', 'opened', { how: 'compact' });
    if (event?.type === 'turn/end') {
      if (duplex) channel.settled(current?.agent?.inbox);
      onRest();
    }
  }, { global: true });
  // Her requests as they go to the model: what the probe reports, and the one check that tells whether the complete
  // section really is all of her system prompt (if not, the old way takes over from the next step).
  ctx.on('llm/stream', (options, next) => {
    try {
      if (sessionId && String(options?.sessionId ?? '') === sessionId && !options.purpose && !probe.request(options, systemNow())) current?.degrade('sections', 'the system prompt in her request is not the one the plugin wrote');
      if (hands.has(String(options?.sessionId ?? '')) && !options.purpose) {
        probe.note('hands.requestEffort', options.reasoningEffort ?? null);
        probe.note('hands.requestTools', (options.tools ?? []).map((t) => t?.name ?? t?.function?.name ?? '?'));
      }
    } catch { /* never in the way */ }
    return next();
  }, { global: true });

  { const a = sessionId ? ctx.get('agents')?.get?.(sessionId) : null; if (a) setup(a); }

  return mount();

  function mount() {
    ctx.provide?.('dshDotTrunk', {
      home, session: () => direct ? '' : sessionId,
      ...(runtime && { directStatus: runtime.snapshot }),
      // The memory box in use, by the name dot.memory.box gives it (the reset page covers its data).
      memoryBox: deps.createMemory ? String(cfg.memory?.box || 'main') : 'simple',
      memoryData: dataDir({ data: cfg.memory?.data, dir: herDir }), // main's data folder (what its reset moves)
      hers: (id, cwd) => Boolean(id) && (runtime ? id === runtime.id : (id === sessionId || (making > 0 && cwd === herDir))),
      // compat (per-session tools): a subagent of her conversation is a hand of hers.
      isHand: (id, cwd, header) => !direct && (hands.has(id) || isHand(header)),
    });

    // ── /dot ──
    const status = () => {
      const blocks = blocksNow(), sys = systemFrom(blocks), snap = probe.snapshot(), q = qq();
      const live = runtime?.snapshot();
      let memoryLine = '';
      try { memoryLine = memory.status?.() ?? ''; } catch { /* a line less */ }
      return [
        `dot · ${buildText()}`,
        ...(live ? [
          `直接行动 · ${live.ready ? '已就绪' : '未就绪'} · ${live.thinking} 次生成中 · ${live.inFlight} 批操作中`,
          `本次启动后判断 ${live.decisions} 次，和工具重叠 ${live.overlap} 次，旧判断失效 ${live.stale} 次，已确认发出 ${live.confirmed} 条`,
          `工具：${live.tools.join(', ')}`, live.error,
        ] : [
        `会话：${sessionId || '还没有（第一条 QQ 消息来时开）'}`,
        `预设：${snap.preset.sessionHeader ?? snap.preset.answered ?? '还不知道'}（要的是 ${TRUNK_PRESET}${snap.preset.accepted === false ? `，被拒：${snap.preset.why}` : ''}）`,
        `工具：${snap.request.tools ? `${snap.request.tools.join(', ')}（她最近一次请求里列的）` : `${[...allowed].join(', ')}（插件给的；她的请求里实际列了什么，等一次请求后再看）`}`,
        ]),
        `系统提示：${sys.length} 字（${blocks.map((b) => `${b.name} ${b.used ?? chars(b.text)}${b.limit ? `/${b.limit}` : ''}`).join('，')}）`,
        `QQ：${q?.connected ? `连着，主人 ${q.owner || '没设'}` : '没连上'} · 来处：${replyTo || '还没有'} · 等着送进去的：${JSON.stringify(channel.pending())}`,
        chance.status(),
        night.status(),
        direct ? spend.directStatus() : spend.status(),
        memoryLine,
        `降级：${snap.degraded.length ? snap.degraded.map((d) => `${d.what}（${d.why}）`).join('；') : '没有'}`,
        `探针：/dot trunk probe（${join(dshHome(), PROBE_FILE)}）`,
      ].filter(Boolean).join('\n');
    };
    ctx.inject(['commands'], (c) => c.effect(() => c.commands.register({
      name: 'dot',
      description: 'dot: status; "trunk probe" writes and shows what the host really did with her conversation',
      input: { hint: '[status | doctor | memory [...] | trunk probe | trunk chance | trunk night]' },
      handler: async ({ rawInput }) => {
        const arg = String(rawInput ?? '').trim();
        if (arg === 'trunk probe') { const s = probe.write(); return { kind: 'success', text: `${join(dshHome(), PROBE_FILE)}\n${JSON.stringify(s, null, 2).slice(0, 8000)}` }; }
        if (!arg || arg === 'status') return { kind: 'success', text: [status(), await diskText()].filter(Boolean).join('\n') };
        if (arg === 'doctor') {
          const items = await doctorFor({ ...devices(), compat: ctx.get('dshDotCompat'), home: dshHome() });
          if (!direct) items.push(compactionCheck(current?.agent, ctx.get('agentPresets')));
          return { kind: 'success', text: doctorReport(items) };
        }
        if (arg === 'memory' || arg.startsWith('memory ')) {
          if (typeof memory.command !== 'function') return { kind: 'success', text: '这个记忆盒子没有命令' };
          try { return { kind: 'success', text: String(await memory.command(arg.slice(6).trim()) ?? '').slice(0, 8000) || '（盒子没有回话）' }; } catch (err) { return { kind: 'success', text: `记忆盒子的命令出错：${err?.message ?? err}` }; }
        }
        if (arg === 'trunk chance') return { kind: 'success', text: `主动机会：${await chance.chance(true)}` };
        if (arg.startsWith('trunk bench ') && direct) return { kind: 'success', text: '直接模式没有可委派的旧手。' };
        if (arg.startsWith('trunk bench ')) return { kind: 'success', text: `bench：${bench.start(arg.slice('trunk bench '.length).trim())}` };
        if (arg === 'trunk night') return { kind: 'success', text: `收拾：${await night.start(true)}` };
        return { kind: 'success', text: `/dot 认得 status、memory、trunk probe，别的命令见 /dot status（"${arg}" 不认得）` };
      },
    }), 'dsh-dot/trunk: /dot command'));

    probe.note('hands.subagents', !direct && typeof ctx.get('subagents')?.startActivation === 'function');
    probe.write();
    logger.info(`dot ready — ${buildText()} — her folder ${herDir}${direct ? ', direct' : sessionId ? `, conversation ${sessionId}` : ''}`);
    return { probe, status, systemNow, refusal, hands, deliver, chance: chance.chance, night, session: () => direct ? '' : sessionId, replyTo: () => replyTo, ...(runtime && { direct: runtime }) };
  }
}
