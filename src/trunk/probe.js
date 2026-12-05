// dsh-dot/trunk/probe: what the host really did with the new trunk, measured on the machine it runs on — the
// checklist step 0 is accepted by. Four host interfaces the trunk rests on were never used before (a `complete`
// prompt section, suppressRuntimeContext(), registering on agent.ctx, agent/turn-stopping), and the package copies
// this repository was written against (0.2.0-rc.2) are not the ones his dsh runs (0.2.2-rc.5). So nothing here is
// assumed: every item starts as "not seen yet, and why", and is filled from what the host hands over — the request
// as it goes to the model (`llm/stream`), the assembly (`system-prompt/assemble`), session events, the hooks firing.
// Written to <dsh home>/dsh-dot-trunk-probe.json at the end of each of her turns and on /dot trunk probe.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeJson } from '../fsstore.js';
import { head } from '../cut.js';

const PACKAGES = ['dsh-agent', 'dsh-agent-loop', 'dsh-agent-preset', 'dsh-tools', 'dsh-system-prompt', 'dsh-session', 'dsh-llm', 'dsh-user-approval'];
/** The first line of a batch the trunk puts in (text.js messageText). */
const OUR_FIRST_LINE = /^\[\d{2}-\d{2} \d{2}:\d{2}\] (私聊|群 )/;
const NOT_YET = '还没有她的请求：给她发一条消息，等她这一轮结束再看';

/** The text of message content (string or blocks). */
export const textOf = (content) => (typeof content === 'string' ? content : Array.isArray(content) ? content.map((c) => (c?.type === 'text' ? c.text ?? '' : '')).join('') : '');
/**
 * The system text a request now runs under: its last system-role message — for a conversation that already has one,
 * the host appends the new version rather than replacing the old (INTERFACES.md §3.2) — else its `system`.
 */
export function systemOf(req) {
  const last = (Array.isArray(req?.messages) ? req.messages : []).filter((m) => m?.role === 'system').at(-1);
  return last ? textOf(last.content) : typeof req?.system === 'string' ? req.system : '';
}

/** The host package versions as this plugin can resolve them — which may not be the copies dsh itself runs. */
export function hostVersions() {
  const out = {};
  for (const name of PACKAGES) {
    const pkg = `@deepseek-ai/${name}`;
    try {
      let dir = dirname(fileURLToPath(import.meta.resolve(pkg)));
      for (let i = 0; i < 8; i++, dir = dirname(dir)) {
        try { const j = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')); if (j.name === pkg) { out[name] = { version: j.version, at: dir }; break; } } catch { /* up one */ }
      }
      out[name] ??= { version: null, why: 'resolved, but no package.json of its own above it' };
    } catch (err) { out[name] = { version: null, why: `not resolvable from the plugin: ${head(err.message, 120)}` }; }
  }
  return out;
}

/**
 * @param o.file    where the JSON goes
 * @param o.ours    (message) → is this a message the trunk put in (its source)
 * → { note(path, value), request(options, expected), assembly(a), event(e), stopping(), snapshot(), write() }
 */
export function createProbe({ file, ours, build = '', logger = {} }) {
  const p = {
    at: null, build, trunk: 'new',
    hostVersions: { value: null, why: 'read when the file is written' },
    preset: { asked: null, accepted: null, sessionHeader: null, why: '还没开她的会话' },
    agentCtx: { tools: null, systemPrompt: null, on: null, why: '她的 agent 还没建起来（agent/created 还没来）' },
    completeSection: { registered: null, effective: null, why: NOT_YET },
    suppressRuntimeContext: { available: null, registered: null, why: '她的 agent 还没建起来' },
    assembleWaterfall: { seen: 0, why: 'system-prompt/assemble 在她这个 agent 上还没触发过' },
    request: { seen: 0, why: NOT_YET },
    hostMessages: { value: [], why: NOT_YET },
    turnStopping: { registered: null, fired: 0 },
    hands: { subagents: null, schema: null, why: '她还没交过事：让她交一件，等通知回来再看' },
    sessionEvents: { types: [] },
    degraded: [],
  };
  const hostMessages = [];
  const types = new Set();
  const note = (path, value) => { const [a, b] = path.split('.'); if (b === undefined) p[a] = value; else p[a] = { ...p[a], [b]: value }; };
  /** One model request of her conversation, as it goes out; `expected`: the system text the trunk means her to have. */
  const request = (options, expected) => {
    const system = systemOf(options);
    const tools = (Array.isArray(options?.tools) ? options.tools : []).map((t) => t?.name ?? t?.function?.name ?? '?');
    for (const m of Array.isArray(options?.messages) ? options.messages : []) {
      if (m?.role === 'system' || m?.role === 'assistant' || m?.role === 'tool' || ours(m)) continue;
      const kind = String(m?.source?.kind ?? 'none'), text = head(textOf(m.content), 200);
      // A request may carry messages without their source: one of ours is still known by its first line; a tool
      // result sent as a user message has no text of its own.
      if (!text || OUR_FIRST_LINE.test(text)) continue;
      const k = `${m.role}|${kind}|${text}`;
      if (!hostMessages.some((x) => x.key === k)) hostMessages.push({ key: k, from: 'request', role: m.role, kind, form: m?.source?.form ?? '', text });
    }
    const effective = system === expected;
    const hand = (Array.isArray(options?.tools) ? options.tools : []).find((t) => (t?.name ?? t?.function?.name) === 'hand');
    // `hand`'s schema as the model gets it, and whether the host's delegation guidance (section tool:hand) got past her complete section.
    p.hands = { ...p.hands, schema: hand ? hand.parameters ?? hand.function?.parameters ?? hand.input_schema ?? hand : null, sectionInRequest: system.includes('Start independent delegations') };
    p.request = { seen: (p.request.seen ?? 0) + 1, model: `${options?.provider ?? '?'}/${options?.model ?? '?'}`, reasoningEffort: options?.reasoningEffort ?? null, tools, systemChars: system.length, systemText: system, roles: (options?.messages ?? []).map((m) => m?.role).join(',') };
    p.completeSection = { ...p.completeSection, effective, why: effective ? '这次请求的系统提示和插件拼的一字不差' : `请求里的系统提示（${system.length} 字）和插件拼的（${String(expected).length} 字）不一样` };
    p.hostMessages = { value: hostMessages.map(({ key, ...x }) => x), why: hostMessages.length ? '' : '这些请求里没有不是插件送的 user 消息' };
    return effective;
  };
  const assembly = (a) => { p.hands = { ...p.hands, sectionInAssembly: (a?.sections ?? []).some((s) => s?.name === 'tool:hand') }; p.assembleWaterfall = { seen: (p.assembleWaterfall.seen ?? 0) + 1, sections: (a?.sections ?? []).map((s) => `${s.name} (${String(s.text ?? '').length})`), contexts: (a?.contexts ?? []).map((c) => `${c.name} (${String(c.text ?? '').length})`), tools: (a?.tools ?? []).map((t) => t?.name) }; };
  const event = (e) => {
    types.add(String(e?.type ?? '?'));
    p.sessionEvents = { types: [...types].sort() };
    if (e?.type === 'user/message' && !ours(e.data)) {
      const kind = String(e.data?.source?.kind ?? 'none'), text = head(textOf(e.data?.content), 200);
      const k = `user|${kind}|${text}`;
      if (!hostMessages.some((x) => x.key === k)) hostMessages.push({ key: k, from: 'session-event', role: 'user', kind, form: e.data?.source?.form ?? '', text });
      p.hostMessages = { value: hostMessages.map(({ key, ...x }) => x), why: '' };
    }
  };
  const stopping = () => { p.turnStopping = { ...p.turnStopping, fired: (p.turnStopping.fired ?? 0) + 1 }; };
  const snapshot = () => ({ ...p, at: new Date().toISOString() });
  const write = () => {
    try { p.hostVersions = { value: hostVersions(), why: 'resolved from the plugin\'s own folder: the copies dsh runs may be others (the app bundle)' }; } catch (err) { p.hostVersions = { value: null, why: err.message }; }
    const s = snapshot();
    try { writeJson(file, s); } catch (err) { logger.warn?.(`trunk probe not written: ${err.message}`); }
    return s;
  };
  return { note, request, assembly, event, stopping, snapshot, write, degraded: (d) => { p.degraded.push({ at: new Date().toISOString(), ...d }); } };
}
