// dsh-dot/trunk: the new trunk (dot.trunk = "new"; docs/TRUNK.md), after Claude Code: she is one dsh conversation,
// and everything else is a tool. What is here:
//   her conversation — one session the plugin opens in <home>/her with its own preset (cordis.patch.yml
//     preset-dot-chat: her files, tool results cut short, the host's compaction, nothing else). Its whole system
//     prompt is one `complete` section on her agent (text.js systemText: how this works, her card, her memory
//     file), with the host's runtime context suppressed. Where the host does not do either, the old way takes over
//     — the assembly's sections replaced in `system-prompt/assemble` — and that is audited, never silent.
//   the one way in — QQ messages, batched per place (channel.js), go in as one user message: a turn of their own,
//     or, while she is in a turn, into it at its next step (the host's steering).
//   the one way out — her `send` tool. What she writes besides tool calls is hers alone: nothing here reads it.
//     What did not go because QQ was not connected, she is told about when it connects again (channel.js).
//   her tools — send, stickers (her QQ sticker collection, read only), ask (dot/ask.js as it is, when dot.ask is set) and the host's read / write / edit, kept to
//     her own folder: registered on her agent alone (agent.ctx), everything global hidden from it and refused.
//   /dot — status and the probe (probe.js), which says what the host really did, for step 0.
// Not here, on purpose (steps 2–4): her old memory, hands, gates, schedules, reaching out by herself, the panel.
// Nothing of the old trunk (src/dot/*, interlude, memory) is loaded with this one; what the two share is the floor
// under both: the QQ service, cut.js, the prompt files, settings, fsstore, the model gate.
import { mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { createJsonStore } from '../fsstore.js';
import { dshHome } from '../settings.js';
import { configure as configurePrompts, prompt } from '../prompts.js';
import { effortFor } from '../llm-gate.js';
import { buildText } from '../build.js';
import { head } from '../cut.js';
import { askSettings, createAsk } from '../dot/ask.js';
import { imageType } from '../qq/qq.js';
import { MEMORY_FILE, MESSAGE_SOURCE, sentText, stickersBlocks, systemText } from './text.js';
import { createChannel } from './channel.js';
import { createProbe } from './probe.js';

/** Her conversation's agent preset (cordis.patch.yml: preset-dot-chat). Not `dot`, the old trunk's. */
export const TRUNK_PRESET = 'dot-chat';
/** The name of her one complete prompt section. */
export const TRUNK_SECTION = 'dot-trunk:system';
/** The host's file tools she keeps (dsh-tool-fs with applyPatch and readImage off), each kept to her folder. */
export const FS_TOOLS = ['read', 'write', 'edit'];
export const QUIET_MS = 2000, MAX_MS = 8000;
export const PROBE_FILE = 'dsh-dot-trunk-probe.json';
/** Her stickers tool: at most this many in the list, at most this many pictures shown at once. */
export const STICKERS_LISTED = 80, STICKERS_SHOWN = 4;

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

/**
 * @param cfg   dot's settings (core.js defaults + dsh-dot.json "dot")
 * @param deps  for tests: { quietMs, maxMs, sleep }
 */
export function applyTrunk(ctx, cfg, { logger, deps = {} }) {
  const home = cfg.home || join(homedir(), 'dot');
  const herDir = join(home, 'her');
  const memoryFile = join(herDir, MEMORY_FILE);
  mkdirSync(herDir, { recursive: true });
  configurePrompts({ home, logger });
  const audit = (event, data = {}) => (ctx.get('dshComputer')?.audit ?? ctx.get('dshPhone')?.audit)?.({ kind: 'dot', event, ...data });
  const store = createJsonStore(join(dshHome(), 'dsh-dot-trunk.json'), {
    onBroken: (g) => { logger.warn(`dsh-dot-trunk.json could not be read (${g.error})`); audit('trunk-state-broken', { state: g.state }); },
    onWriteError: (err) => logger.warn(`dsh-dot-trunk.json not written: ${err.message}`),
  });
  let sessionId = store.get('session') || '';
  let origin = store.get('origin') || ''; // where the last message she was given came from: where send goes without a `to`
  const ours = (m) => m?.source?.kind === MESSAGE_SOURCE.kind && m?.source?.form === MESSAGE_SOURCE.form;
  const probe = createProbe({ file: join(dshHome(), PROBE_FILE), ours, build: buildText(), logger });

  // Her memory file is read when her agent comes up and again after the host compacts her conversation — not at
  // every step: it sits in the system prompt, and a change there re-sends everything after it. What she writes
  // into it meanwhile is in her conversation already (her own write call).
  const readMemory = () => { try { return readFileSync(memoryFile, 'utf8'); } catch { return ''; } };
  let memory = readMemory();
  const systemNow = () => systemText({ home, memoryFile, memory, ask: Boolean(ask) });

  const day = () => { const d = new Date(); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };
  const asked = () => { const a = store.get('asked'); return a?.day === day() ? a.n : 0; };
  const ask = createAsk({ settings: askSettings(cfg.ask), used: asked, use: () => store.set('asked', { day: day(), n: asked() + 1 }), audit });
  const mine = ['send', 'stickers', ...(ask ? ['ask'] : [])]; // her own tools, besides the host's file tools
  const allowed = new Set([...mine, ...FS_TOOLS]);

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
  /** A batch from `place` goes in: a turn of its own when she is idle, her next step when she is in one. */
  async function into(place, content) {
    const controller = ctx.get('sessionController');
    if (!controller) throw new Error('no sessionController');
    let agent = sessionId ? await live(sessionId) : null;
    if (!agent) { await open(controller); agent = await live(sessionId); }
    if (!agent) throw new Error(`her conversation ${sessionId} could not be reached`);
    setup(agent); // agent/created may have come before this plugin listened (a reload)
    await thinkAt(agent);
    origin = place; store.set('origin', place);
    const message = createUserMessage({ content, source: { ...MESSAGE_SOURCE, place } });
    if (agent.status === 'running' && typeof agent.steer === 'function') agent.steer(message); else agent.followup(message);
  }
  const channel = createChannel({ qq: () => ctx.get('dshQq'), into, origin: () => origin, store: () => ctx.get('attachments'), quietMs: deps.quietMs ?? QUIET_MS, maxMs: deps.maxMs ?? MAX_MS, ...(deps.sleep ? { sleep: deps.sleep } : {}), missed: { get: () => store.get('missed') ?? [], set: (v) => store.set('missed', v) }, audit, logger });

  // ── her tools ──
  const sendTool = {
    name: 'send',
    description: prompt('dot.trunk.send-tool'),
    parameters: { type: 'object', properties: { to: { type: 'string' }, bubbles: { type: 'array', items: { type: 'string' } }, images: { type: 'array', items: { type: 'string' } }, sticker: { type: 'string' } }, additionalProperties: false },
    output: { schema: { type: 'object', properties: { status: { type: 'string' } }, required: ['status'], additionalProperties: true }, render: (_a, v) => [{ type: 'text', text: sentText(v) }] },
    execute: (args) => channel.send(args),
  };
  // Her sticker collection is the QQ component's (qq/stickers.js: stickers sent to her are kept there by themselves);
  // this tool only reads it: the list, and the pictures she asks to see, saved in the attachment store for her to look at.
  async function stickers(args = {}) {
    const q = ctx.get('dshQq');
    if (typeof q?.stickerList !== 'function') return { status: 'failed', why: '这里没有 QQ，也就没有表情包收藏' };
    const want = [...new Set([].concat(args.show ?? []).map((x) => String(x ?? '').trim().toLowerCase().replace(/^sticker:\s*/, '')).filter(Boolean))];
    if (!want.length) {
      const all = q.stickerList(1000) ?? [];
      return { status: 'ok', total: all.length, list: all.slice(0, STICKERS_LISTED).map(({ id, note, from, seen, at }) => ({ id, note, from, seen, at })) };
    }
    const shown = [], missing = [];
    const store = ctx.get('attachments');
    for (const id of want.slice(0, STICKERS_SHOWN)) {
      const buf = q.stickerBytes?.(id);
      if (!buf) { missing.push({ id: `sticker:${id}`, why: '你的收藏里没有这个编号' }); continue; }
      if (typeof store?.saveImages !== 'function') { missing.push({ id: `sticker:${id}`, why: '这里没有地方放图给你看（没有附件库）' }); continue; }
      try {
        const [ref] = await store.saveImages([{ data: new Uint8Array(buf), mediaType: imageType(buf), name: `sticker-${id}` }]);
        shown.push({ id, ref });
      } catch (err) { missing.push({ id: `sticker:${id}`, why: head(String(err?.message ?? err), 120) }); }
    }
    for (const id of want.slice(STICKERS_SHOWN)) missing.push({ id: `sticker:${id}`, why: `一次最多看 ${STICKERS_SHOWN} 张` });
    return { status: 'ok', shown, missing };
  }
  const stickersTool = {
    name: 'stickers',
    description: prompt('dot.trunk.stickers-tool'),
    parameters: { type: 'object', properties: { show: { type: 'array', items: { type: 'string' }, description: `要看的表情包编号（"sticker:编号"），最多 ${STICKERS_SHOWN} 个；不写就列清单` } }, additionalProperties: false },
    output: { schema: { type: 'object', properties: { status: { type: 'string' } }, required: ['status'], additionalProperties: true }, render: (_a, v) => stickersBlocks(v) },
    execute: (args) => stickers(args),
  };
  const left = (v) => (v?.left == null ? '' : `今天还能问 ${v.left} 次。`);
  const askTool = ask && {
    name: 'ask',
    description: prompt('dot.ask-tool', { name: ask.name, limit: ask.perDay > 0 ? `一天最多问 ${ask.perDay} 次。` : '' }),
    parameters: { type: 'object', properties: { question: { type: 'string', description: `要问 ${ask.name} 的话，你自己组织；发出去的只有这一段（前面加一句让它用中文简短回答）` }, ...(ask.images ? { image: { type: 'string', description: prompt('dot.trunk.ask-image', { name: ask.name }).trim() } } : {}) }, required: ['question'], additionalProperties: false },
    output: { schema: { type: 'object', properties: { status: { type: 'string' } }, required: ['status'], additionalProperties: true }, render: (_a, v) => [{ type: 'text', text: v?.status === 'answered' ? prompt('dot.ask.answer', { answer: v.answer ?? '', name: v.name ?? '', left: left(v) }) : prompt('dot.ask.failed', { why: v?.why ?? '', left: left(v) }) }] },
    execute: async (args) => {
      if (!args?.image) return ask.ask(args?.question);
      const got = await pictureFor(args.image);
      return got.why ? { status: 'failed', why: got.why, left: ask.left() } : ask.ask(args.question, got);
    },
  };
  // The picture she means, as bytes: one of her stickers ("sticker:<id>"), or one she was shown in a message (its link),
  // read back from the attachment store. → { data, mediaType } | { why }
  async function pictureFor(ref) {
    const r = String(ref ?? '').trim();
    if (/^(\[表情包\s*)?sticker:/i.test(r)) {
      const id = r.replace(/^\[表情包\s*/, '').replace(/\]$/, '');
      const buf = ctx.get('dshQq')?.stickerBytes?.(id);
      return buf ? { data: new Uint8Array(buf), mediaType: imageType(buf) } : { why: `你的收藏里没有 ${id}` };
    }
    const att = channel.picture(r), store = ctx.get('attachments');
    if (!att) return { why: `找不到这张图（${head(r, 60)}）：只能问你最近在消息里看到的图（写它的链接），或者你收藏里的表情包（"sticker:编号"）` };
    if (typeof store?.readImage !== 'function') return { why: '这里读不回那张图（没有附件库）' };
    try { const got = await store.readImage(att); return { data: got.data, mediaType: got.ref?.mediaType ?? att.mediaType }; }
    catch (err) { return { why: `那张图读不回来了：${head(String(err?.message ?? err), 120)}` }; }
  }
  const insideHer = (path) => {
    const p = realOf(resolve(herDir, String(path ?? '').replace(/^~(?=$|\/)/, homedir()))), mine = realOf(herDir);
    return p === mine || p.startsWith(`${mine}/`);
  };
  /** Why her agent may not run this call ('' when it may): not one of hers, or a file outside her folder. */
  const refusal = (exec) => {
    const name = String(exec?.name ?? '');
    if (!allowed.has(name)) return prompt('dot.trunk.refused.tool', { tool: name, tools: mine.join('、') });
    if (FS_TOOLS.includes(name)) {
      const args = exec.input ?? exec.args ?? exec.arguments ?? {};
      const path = String(args.path ?? args.file_path ?? args.file ?? '');
      if (!insideHer(path)) return prompt('dot.trunk.refused.path', { path, dir: herDir });
    }
    return '';
  };
  const globalNames = () => { try { return (ctx.get('tools')?.schemas?.() ?? []).map((s) => s.name); } catch { return []; } };

  // ── her agent: everything above put on it, and only on it ──
  const ready = new WeakSet();
  let current = null; // { agent, hide, degrade }
  function setup(agent) {
    if (!agent?.ctx || ready.has(agent)) return;
    ready.add(agent);
    const a = agent.ctx;
    memory = readMemory();
    probe.note('preset.sessionHeader', agent.session?.header?.agentPreset ?? null);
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
      const deny = globalNames().filter((n) => !allowed.has(n)), k = deny.join('\n');
      if (k === hidden) return;
      hidden = k;
      try { lift?.(); } catch { /* gone with her agent */ }
      lift = null;
      if (deny.length) { try { lift = a.tools.restrict({ deny }); } catch (err) { logger.warn(`trunk: restrict: ${err.message}`); } }
    };
    if (typeof a.tools?.register === 'function') {
      for (const t of [sendTool, stickersTool, askTool].filter(Boolean)) { try { a.tools.register(t); } catch (err) { degrade(`tool:${t.name}`, err); } }
      if (typeof a.tools.restrict === 'function') hide();
      try { a.tools.guard?.((exec) => refusal(exec) || undefined); } catch (err) { logger.warn(`trunk: guard: ${err.message}`); }
    } else degrade('tools', 'agent.ctx.tools.register is not a function: she has no send and no ask in this session');
    // 3. Whether the host's turn-stopping hook fires at all (nothing depends on it yet).
    if (typeof a.on === 'function') { a.on('agent/turn-stopping', () => { probe.stopping(); }); probe.note('turnStopping.registered', true); }
    else probe.note('turnStopping.registered', false);
    current = { agent, hide, degrade };
    audit('trunk-agent-ready', { session: agent.session?.id, tools: [...allowed] });
  }

  ctx.on('agent/created', ({ agent } = {}) => { if (hers(agent)) setup(agent); });
  ctx.on('agent/disposed', ({ agent } = {}) => { if (current?.agent === agent) current = null; });
  ctx.on('tools/change', () => current?.hide());
  ctx.on('session/event', (session, event) => {
    if (!sessionId || session?.id !== sessionId) return;
    probe.event(event);
    if (/compact/i.test(String(event?.type ?? ''))) memory = readMemory();
    if (event?.type === 'turn/end') probe.write();
  });
  // Her requests as they go to the model: what the probe reports, and the one check that tells whether the complete
  // section really is all of her system prompt (if not, the old way takes over from the next step).
  ctx.on('llm/stream', (options, next) => {
    try {
      if (sessionId && String(options?.sessionId ?? '') === sessionId && !options.purpose && !probe.request(options, systemNow())) current?.degrade('sections', 'the system prompt in her request is not the one the plugin wrote');
    } catch { /* never in the way */ }
    return next();
  }, { global: true });
  { const a = sessionId ? ctx.get('agents')?.get?.(sessionId) : null; if (a) setup(a); }

  ctx.inject(['dshQq'], (c) => {
    c.effect(() => c.dshQq.onMessage?.(channel.heard) ?? (() => {}), 'dsh-dot/trunk: qq messages');
    // QQ back after sends of hers did not go: she is told (channel.status); nothing is sent again by itself.
    c.effect(() => c.dshQq.onStatus?.(channel.status) ?? (() => {}), 'dsh-dot/trunk: qq connected again');
  });
  ctx.effect(() => () => channel.stop(), 'dsh-dot/trunk: batches waiting');
  ctx.provide?.('dshDotTrunk', { home, session: () => sessionId, hers: (id, cwd) => Boolean(id) && (id === sessionId || (making > 0 && cwd === herDir)), send: (args) => channel.send(args) });

  // ── /dot ──
  const status = () => {
    const sys = systemNow(), q = ctx.get('dshQq'), snap = probe.snapshot();
    return [
      `dot · 新主干（dot.trunk = "new"） · ${buildText()}`,
      `会话：${sessionId || '还没有（第一条 QQ 消息来时开）'}`,
      `预设：${snap.preset.sessionHeader ?? snap.preset.answered ?? '还不知道'}（要的是 ${TRUNK_PRESET}${snap.preset.accepted === false ? `，被拒：${snap.preset.why}` : ''}）`,
      `工具：${snap.request.tools ? `${snap.request.tools.join(', ')}（她最近一次请求里列的）` : `${[...allowed].join(', ')}（插件给的；她的请求里实际列了什么，等一次请求后再看）`}`,
      `系统提示：${sys.length} 字（人设卡 ${sys.includes('\n\n') ? '在' : '不在'}，记忆文件 ${memory.trim() ? `${memory.length} 字` : '空'}：${memoryFile}）`,
      `QQ：${q?.connected ? `连着，主人 ${q.owner || '没设'}` : '没连上'} · 来处：${origin || '还没有'} · 等着送进去的：${JSON.stringify(channel.pending())} · 没连上时没发出去、还没告诉她的：${channel.missed().length}`,
      `降级：${snap.degraded.length ? snap.degraded.map((d) => `${d.what}（${d.why}）`).join('；') : '没有'}`,
      `探针：/dot trunk probe（${join(dshHome(), PROBE_FILE)}）`,
    ].join('\n');
  };
  ctx.inject(['commands'], (c) => c.effect(() => c.commands.register({
    name: 'dot',
    description: 'dot (new trunk): status; "trunk probe" writes and shows what the host really did with her conversation',
    input: { hint: '[status | trunk probe]' },
    handler: async ({ rawInput }) => {
      const arg = String(rawInput ?? '').trim();
      if (arg === 'trunk probe') { const s = probe.write(); return { kind: 'success', text: `${join(dshHome(), PROBE_FILE)}\n${JSON.stringify(s, null, 2).slice(0, 8000)}` }; }
      if (!arg || arg === 'status') return { kind: 'success', text: status() };
      return { kind: 'success', text: `新主干下 /dot 只有 status 和 trunk probe（"${arg}" 是旧主干的；dsh-dot.json 里 dot.trunk 改回 "old" 再重启就回去）` };
    },
  }), 'dsh-dot/trunk: /dot command'));

  probe.write();
  logger.info(`dot ready — new trunk — ${buildText()} — her folder ${herDir}${sessionId ? `, conversation ${sessionId}` : ''}`);
  return { channel, probe, status, systemNow, refusal, session: () => sessionId, origin: () => origin };
}
