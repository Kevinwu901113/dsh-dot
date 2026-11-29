import { test } from 'node:test';
import { PHONE_TOOL_PREFIX, VM_TOOL_PREFIX } from '../src/tool-prefixes.js';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync, writeFileSync, mkdirSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply, describeNow } from '../src/interlude/core.js';
import { inHours, msLeftInHours, msUntilHours, lastStart, lastEnd, validHours } from '../src/hours.js';

function fakeStream(text) {
  // A reply starting with "TOOL:" is streamed as an `interval` tool call (arguments in deltas), as dsh-llm does.
  const tool = text.startsWith('TOOL:') ? text.slice(5) : null;
  return (async function* () {
    if (tool !== null) {
      yield { type: 'block-start', index: 0, blockType: 'tool-call' };
      for (const part of tool.match(/[\s\S]{1,7}/g) ?? []) yield { type: 'tool-call-delta', index: 0, id: 'c1', name: 'interval', argumentsDelta: part };
      yield { type: 'usage', usage: { inputTokens: 1000, outputTokens: 50, cacheReadTokens: 200 } };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
      return;
    }
    yield { type: 'block-start', index: 0, blockType: 'text' };
    for (const part of text.match(/[\s\S]{1,7}/g) ?? []) yield { type: 'text-delta', index: 0, text: part };
    yield { type: 'usage', usage: { inputTokens: 500, outputTokens: 20 } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  })();
}

const CANON = { characterName: 'dot', characterProfile: '用户的常驻助手，话少，不打句号。' };

// Most tests are not about the device account: a JSON reply that says nothing of it is given the empty one
// (`onDevices: []` — "she did nothing on her devices"), as a careful narrator would. Tests of the check itself
// write the field, or pass `rawReplies: true`.
let rawReplies = false;
const accounted = (text) => {
  if (rawReplies) return text;
  const i = text.indexOf('{'), j = text.lastIndexOf('}');
  if (i < 0 || j <= i) return text; // prose
  try {
    const o = JSON.parse(text.slice(i, j + 1));
    if (o && typeof o === 'object' && !('onDevices' in o) && ('script' in o || 'continuity' in o || 'state' in o)) return `${text.slice(0, i)}${JSON.stringify({ ...o, onDevices: [] })}${text.slice(j + 1)}`;
  } catch { /* cut off, or not JSON */ }
  return text;
};

// What dot says is her own time's work (dsh-dot arrive.js ownTime), for the stand-in dots below: the session a
// stretch started in, while it runs.
const own = { id: '' };
const ownFake = { ownTime: (id) => Boolean(own.id) && id === own.id, ownTimeSession: () => own.id };
const tracked = (t) => ({ ...t, onStart: (id) => { own.id = id; t.onStart(id); }, onDone: (r) => { own.id = ''; t.onDone(r); } });

function harness({ reply, canon = CANON, config = {}, targets = [{ targetId: 'me' }], web = null, vm = null, memory = undefined, wire = null } = {}) {
  const home = join(mkdtempSync(join(tmpdir(), 'home-')), 'dot');
  mkdirSync(home, { recursive: true });
  const calls = [], sent = [], listeners = [], prompts = [], sections = [], assemblers = [], effects = [], gates = [], followups = [], audits = [];
  let cmd; const tools = {};
  const ctx = {
    logger: () => ({ info() {}, warn() {}, error() {} }),
    on: (name, fn) => { if (name === 'session/event') listeners.push(fn); if (name === 'system-prompt/assemble') assemblers.push(fn); if (name === 'tools/pre-execute') gates.push(fn); return () => {}; },
    effect(fn) { effects.push(fn()); },
    inject(deps, fn) { if (deps.every((d) => this.get(d))) fn({ ...this, ...Object.fromEntries(deps.map((d) => [d, this.get(d)])) }); },
    get: (n) => ({
      systemPrompt: { context: (c) => prompts.push(c), section: (c) => { sections.push(c); return () => {}; }, getSectionOrder: () => 0 },
      commands: { register: (c) => { cmd = c; return () => {}; } },
      tools: { register: (t) => { tools[t.name] = t; return () => {}; } },
      dshIm: { listBots: async () => [{ botId: 'b1' }], listTargets: async () => targets, send: async (b, t, text) => { sent.push({ b, t, text }); return { sent: true }; } },
      dshComputer: { audit(e) { audits.push(e); } },
      dotMemory: memory,
      web,
      sessionController: vm ? { resolveAgent: async (id) => ({ agent: { session: { id }, followup: (m) => { followups.push({ id, m }); vm.onFollowup?.(id, m); } } }) } : undefined,
      sessions: vm ? { flush: async () => {} } : undefined,
    }[n]),
    llm: { stream: (o) => { calls.push(o); return fakeStream(accounted(typeof reply === 'function' ? reply(o) : reply)); } },
    agentDefaultModel: { currentSelection: () => ({ provider: 'p', model: 'm' }) },
  };
  wire?.(ctx); // a test's own services, before the plugin starts
  const ticks = [];
  const realSetInterval = globalThis.setInterval;
  globalThis.setInterval = (fn) => { ticks.push(fn); const h = realSetInterval(() => {}, 1e9); h.unref(); return h; };
  try { apply(ctx, { home, canon, idleMinutes: 0, ...config }); } finally { globalThis.setInterval = realSetInterval; }
  const emitAs = (sid, cwd, type, data, extra = {}) => listeners.forEach((fn) => fn({ id: sid, header: { cwd } }, { type, data, ...extra }));
  const emit = (sid, type, data, extra = {}) => emitAs(sid, home, type, data, extra);
  const act = (sid, user, assistant, origin = 'user') => {
    emit(sid, 'turn/start', { turn: 1 });
    emit(sid, 'user/message', { content: [{ type: 'text', text: user }], source: { kind: origin } }, { surfaceOp: 'append' });
    emit(sid, 'assistant/message', { message: { content: [{ type: 'text', text: assistant }] } });
    emit(sid, 'turn/end', { turn: 1 });
  };
  const ctxText = (sid = 's1', cwd = home) => prompts.find((p) => p.name === 'interlude').text({ agent: { session: { id: sid, header: { cwd } } } });
  const canonText = (sid = 's1', cwd = home) => sections.find((p) => p.name === 'interlude:canon').text({ agent: { session: { id: sid, header: { cwd } } } });
  const assemble = async (sid, cwd, names) => { const a = { sections: names.map((name) => ({ name, text: name })), contexts: [], tools: [] }; let out = a; for (const fn of assemblers) out = await fn(a, { agent: { session: { id: sid, header: { cwd } } } }, async () => out); return out.sections.map((x) => x.name); };
  const assembleTools = async (sid, cwd, toolNames) => { const a = { sections: [{ name: 'interlude:canon', text: 'x' }], contexts: [], tools: toolNames.map((name) => ({ name })) }; let out = a; for (const fn of assemblers) out = await fn(a, { agent: { session: { id: sid, header: { cwd } } } }, async () => out); return out.tools.map((x) => x.name); };
  const gate = async (sid, name) => { let out = { kind: 'allow', via: 'next' }; for (const fn of gates) out = await fn({ name, agent: { session: { id: sid } } }, async () => out); return out; };
  return { ctx, home, calls, sent, sections, prompts, audits, emit, emitAs, act, ctxText, canonText, assemble, assembleTools, gate, followups, tick: () => ticks.forEach((f) => f()), cmd: () => cmd, tool: (n = 'doings') => tools[n], stop: () => effects.forEach((d) => typeof d === 'function' && d()) };
}

const soon = new Date(Date.now() + 3600000).toISOString();
const GOOD = `\`\`\`json
{"script":"他让我看了两次提交，第二次没变化，我按静默规则没出声。之后我把 dsh-computer 那个锁的问题记在了便签上。","continuity":{"current":"整理便签","recent":["晚点看看锁的修复有没有合进去"],"salient":["盯 dsh-dot 的提交"]},"overlay":[],"intents":[{"at":"${soon}","kind":"reminder","text":"看看锁的修复合进去没有","willingness":0.7}],"contact":null}
\`\`\``;

test('inHours and describeNow', () => {
  assert.ok(inHours('', new Date()));
  assert.ok(inHours('08:00-23:00', new Date(2026, 9, 22, 14, 0)));
  assert.ok(!inHours('08:00-23:00', new Date(2026, 9, 22, 2, 0)));
  assert.ok(inHours('22:00-06:00', new Date(2026, 9, 22, 2, 0)));
  // one rhythm (src/hours.js): how long she is still up, how long until she wakes, when her day began and ended
  const at = (h, m = 0, d = 22) => new Date(2026, 9, d, h, m);
  assert.ok(validHours('09:00-01:00') && validHours('00:00-24:00') && !validHours('') && !validHours('08:00-08:00') && !validHours('8-23'));
  assert.ok(inHours('00:00-24:00', at(3)));
  assert.equal(msLeftInHours('08:00-23:00', at(22)), 3600000); assert.equal(msLeftInHours('09:00-01:00', at(23)), 2 * 3600000); assert.equal(msLeftInHours('08:00-23:00', at(3)), 0);
  assert.equal(msUntilHours('08:00-23:00', at(23, 30)), 8.5 * 3600000); assert.equal(msUntilHours('08:00-23:00', at(3)), 5 * 3600000); assert.equal(msUntilHours('08:00-23:00', at(12)), 0);
  assert.equal(lastStart('08:00-23:00', at(3)), +at(8, 0, 21)); assert.equal(lastStart('08:00-23:00', at(12)), +at(8)); assert.equal(lastStart('09:00-01:00', at(0, 30)), +at(9, 0, 21));
  assert.equal(lastEnd('08:00-23:00', at(23, 5)), +at(23)); assert.equal(lastEnd('08:00-23:00', at(12)), +at(23, 0, 21)); assert.equal(lastEnd('09:00-01:00', at(1, 5)), +at(1)); assert.equal(lastEnd('00:00-24:00', at(12)), +at(0));
  assert.match(describeNow(new Date(2026, 9, 22, 14, 5)), /2026-10-22 14:05 星期四 下午/);
});

test('renderCanon and fetchPreset: HDSI storyDefaults become the Canon; share codes resolve via the hub API', async () => {
  const { renderCanon, fetchPreset } = await import('../src/interlude/core.js');
  assert.equal(renderCanon(null), '');
  const text = renderCanon({ storyDefaults: { characterName: '水濑', characterProfile: '话少', perspective: '清楚自己是被创造的', supportingCast: '希绘' }, examples: '在干嘛\n  › 吃烧烤' });
  assert.match(text, /^# 你是 水濑\n\n## 角色设定\n话少\n\n## 视角/);
  assert.match(text, /## 配角\n希绘/);
  assert.match(text, /## 对话范例[\s\S]*吃烧烤/);
  const fakeFetch = async (url) => ({ json: async () => (url.endsWith('/api/presets')
    ? { rows: [{ slug: '水濑-82c7', share_code: '6QA01PD6', title: '水濑（Minase V0）' }] }
    : { preset: { slug: '水濑-82c7', title: '水濑（Minase V0）', author: 'MomoiCore', license: 'CC-BY-NC', revision: 4, payload: { storyDefaults: { characterName: 'Minase V0', characterProfile: 'x' } } } }) });
  const c = await fetchPreset('https://hub', '6qa0-1pd6', fakeFetch);
  assert.equal(c.storyDefaults.characterName, 'Minase V0');
  assert.equal(c.source.author, 'MomoiCore');
  await assert.rejects(fetchPreset('https://hub', 'ZZZZ-ZZZZ', fakeFetch), /no preset/);
});

test('/interlude preset <code> imports the Canon into <home>/interlude/canon.json and the prompt section follows', async () => {
  const h = harness({ reply: GOOD, canon: null });
  assert.equal(h.canonText(), '', 'no canon yet');
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => ({ json: async () => (url.endsWith('/api/presets')
    ? { rows: [{ slug: 's', share_code: 'ABCD-1234', title: 'T' }] }
    : { preset: { slug: 's', title: 'T', author: 'a', license: 'CC-BY-NC', payload: { storyDefaults: { characterName: '肥皂', characterProfile: '贪吃' } } } }) });
  try {
    const r = await h.cmd().handler({ rawInput: 'preset abcd1234' });
    assert.match(r.text, /imported: T by @a/);
  } finally { globalThis.fetch = realFetch; }
  assert.match(h.canonText(), /^# 你是 肥皂/);
  assert.equal(JSON.parse(readFileSync(join(h.home, 'interlude', 'canon.json'), 'utf8')).source.shareCode, 'ABCD-1234');
  const r2 = await h.cmd().handler({ rawInput: 'canon' });
  assert.match(r2.text, /贪吃/);
  h.stop();
});

test('scope: an IM-opened session outside home is an act too (canon + context); other sessions are not', async () => {
  const h = harness({ reply: GOOD });
  const im = { id: 'wx', header: { cwd: '/Users/x/.dsh/im' } };
  h.emitAs('wx', im.header.cwd, 'agent/inbox/spliced', { inserted: [{ role: 'user', source: { kind: 'user', rpcId: 'qq-1234abcd-0000' } }] });
  assert.match(h.canonText('wx', im.header.cwd), /^# 你是 dot/);
  assert.equal(h.canonText('ui', '/Users/x/code'), '');
  h.stop();
});

test('scope: his QQ words relayed by dot (rpcId qq-dot-…) do not make a session outside home an IM bot\'s — one isImMessage for dot and the interlude', async () => {
  const { isImMessage } = await import('../src/interlude/core.js');
  const { isImMessage: dots } = await import('../src/dot/core.js');
  assert.equal(isImMessage, dots);
  const h = harness({ reply: GOOD });
  h.emitAs('qd', '/Users/x/elsewhere', 'user/message', { content: [], source: { kind: 'user', rpcId: 'qq-dot-abc' } });
  assert.equal(h.canonText('qd', '/Users/x/elsewhere'), '');
  h.emitAs('qb', '/Users/x/elsewhere', 'user/message', { content: [], source: { kind: 'user', rpcId: 'qq-1234abcd-0000' } });
  assert.match(h.canonText('qb', '/Users/x/elsewhere'), /^# 你是 dot/);
  h.stop();
});

test('prompt trim: dsh openers are dropped for the character\'s sessions only; canonOnly keeps canon, rules and MCP', async () => {
  const all = ['harness:identity', 'deployment:persona-prefix', 'interlude:canon', 'dot:rules', 'context:file-reference', 'tool:bash', 'mcp:vm'];
  const h = harness({ reply: GOOD });
  assert.deepEqual(await h.assemble('s1', h.home, all), ['interlude:canon', 'dot:rules', 'tool:bash', 'mcp:vm']);
  assert.deepEqual(await h.assemble('ui', '/Users/x/code', all), all, 'untouched elsewhere');
  h.stop();
  const only = harness({ reply: GOOD, config: { canonOnly: true } });
  assert.deepEqual(await only.assemble('s1', only.home, all), ['interlude:canon', 'dot:rules', 'mcp:vm']);
  only.stop();
});

test('prompt trim: a lean conversation of hers reads only what this plugin wrote for her', async () => {
  const all = ['harness:identity', 'interlude:canon', 'dot:rules', 'phone:device', 'qq:channel', 'tool:bash', 'tool:glob', 'subagents', 'mcp:vm', 'mcp:resources'];
  const h = harness({ reply: GOOD });
  h.ctx.get = ((get) => (n) => (n === 'dshDot' ? { ...(get(n) ?? {}), lean: (id) => id === 's1' } : get(n)))(h.ctx.get);
  assert.deepEqual(await h.assemble('s1', h.home, all), ['interlude:canon', 'dot:rules', 'phone:device', 'qq:channel']);
  assert.deepEqual(await h.assemble('s0', h.home, all), ['interlude:canon', 'dot:rules', 'phone:device', 'qq:channel', 'tool:bash', 'tool:glob', 'subagents', 'mcp:vm', 'mcp:resources'], 'a conversation begun before keeps the host sections');
  h.stop();
});

test('which sessions are hers is dot\'s to say: a session opened by hand in her home gets neither her card nor the trim', async () => {
  const all = ['harness:identity', 'deployment:persona-prefix', 'interlude:canon', 'dot:rules', 'tool:bash', 'mcp:vm'];
  const h = harness({ reply: GOOD });
  h.ctx.get = ((get) => (n) => (n === 'dshDot' ? { ...(get(n) ?? {}), hers: (id) => id === 's1' } : get(n)))(h.ctx.get);
  assert.deepEqual(await h.assemble('s1', h.home, all), ['interlude:canon', 'dot:rules', 'tool:bash', 'mcp:vm']);
  assert.deepEqual(await h.assemble('m1', h.home, all), all, 'in her home, not hers: untouched');
  assert.equal(h.canonText('m1', h.home), '');
  assert.notEqual(h.canonText('s1', h.home), '');
  h.stop();
});

test('doings: grouped by what she did, costed, with his reactions; feedback finds the latest, an id or a bit of text', async () => {
  const { createDoings, tokensOf, yuanOf, labelOf } = await import('../src/interlude/doings.js');
  const dir = mkdtempSync(join(tmpdir(), 'doings-'));
  let t = Date.now();
  const d = createDoings(join(dir, 'doings.json'), { now: () => t });
  const a = d.add({ kind: 'play', app: '小黑盒', action: 'like', what: '耳机测评' });
  d.settle(a, { status: 'done', result: '点了', usage: { inputTokens: 3000, cacheReadTokens: 2000, outputTokens: 100 } });
  t += 1000;
  const b = d.add({ kind: 'play', app: '小黑盒', action: 'like', what: '黑猴更新' });
  d.settle(b, { status: 'done', usage: { in: 1000, cached: 0, out: 50 } });
  t += 1000;
  const c = d.add({ kind: 'try', what: '用画图给自己画个头像', device: 'computer' });
  d.settle(c, { status: 'done', result: '画了一只猫', usage: { inputTokens: 20000, outputTokens: 900 } });
  assert.equal(labelOf({ kind: 'look', device: 'phone' }), '去看（手机）');
  assert.equal(d.feedback('', '画得不错', 'owner').id, c, 'latest done');
  assert.equal(d.feedback(`#${a}`, '别老点赞了', 'owner').id, a);
  assert.equal(d.feedback('黑猴', '这条点得好', 'owner').id, b);
  assert.equal(d.feedback('没有这件', 'x'), null);
  const v = d.view({ rounds: { in: 10000, cached: 0, out: 2000 }, apps: ['小黑盒', 'B站'], price: { in: 1, cached: 0.1, out: 2 } });
  assert.deepEqual(v.last7Days.map((g) => [g.what, g.times, g.tokens, g.reactions]), [['小黑盒 点赞', 2, 6150, 2], ['试点新的', 1, 20900, 1]]);
  assert.deepEqual(v.leftAloneThisWeek, ['B站']);
  assert.equal(v.today.tokens, 6150 + 20900 + 12000);
  assert.equal(v.today.livingTokens, 12000);
  assert.ok(v.today.yuan > 0);
  assert.deepEqual(v.recent.at(-1).feedback, ['他：画得不错']);
  assert.equal(tokensOf(null), 0);
  assert.equal(yuanOf({ in: 1e6, cached: 0, out: 0 }, null), null);
  // persisted
  assert.equal(createDoings(join(dir, 'doings.json')).all().length, 3);
});

test('doings: what was still queued when dsh went down is lost, not queued forever; msLeftInHours', async () => {
  const { createDoings } = await import('../src/interlude/doings.js');
  const file = join(mkdtempSync(join(tmpdir(), 'doings-')), 'doings.json');
  let t = Date.now();
  const d = createDoings(file, { now: () => t });
  d.add({ kind: 'try', what: 'x' });
  t += 3 * 3600000;
  assert.equal(createDoings(file, { now: () => t }).all()[0].status, 'lost');
  assert.equal(msLeftInHours('08:00-23:00', new Date(2026, 10, 7, 22, 30)), 30 * 60000);
  assert.equal(msLeftInHours('22:00-02:00', new Date(2026, 10, 7, 23, 0)), 3 * 3600000);
  assert.equal(msLeftInHours('08:00-23:00', new Date(2026, 10, 7, 23, 30)), 0);
  assert.equal(msLeftInHours(''), Infinity);
});

test('free time: her own time comes to her with a budget; QQ is hers as always, typing in a social app asks; past the budget the turn is stopped', async () => {
  const { FREE_SOURCE } = await import('../src/interlude/core.js');
  const h = harness({ reply: GOOD, vm: {}, config: { freeTokenCap: 10000, freeDailyTokens: 30000 } });
  const tasks = [], cancelled = [];
  let fg = 'com.max.xiaoheihe/.MainActivity';
  h.ctx.get = ((get) => (n) => (n === 'dshDot' ? { ...ownFake, task: (t) => { tasks.push(tracked(t)); return 'queued'; }, retired: (id) => id === 'e1', session: () => 's1' }
    : n === 'dshPhone' ? { isReady: true, apps: async () => [], foreground: async () => fg }
      : n === 'agents' ? { get: (id) => ({ cancel: () => cancelled.push(id) }) } : get(n)))(h.ctx.get);
  writeFileSync(join(h.home, 'her', '想学的.md'), '画画');
  const r = await h.cmd().handler({ rawInput: 'free' });
  assert.match(r.text, /queued \(budget 10000 tokens\)/);
  assert.equal(tasks[0].kind, 'free'); assert.deepEqual(tasks[0].source, FREE_SOURCE);
  assert.match(tasks[0].text, /自己的时间\] 接下来这段时间是你自己的，没有人要你做什么。/);
  assert.match(tasks[0].text, /想学的\.md · \d+ B/);
  assert.doesNotMatch(tasks[0].text, /点赞|评论|关注/, 'no list of what to do');
  // before it starts, nothing is a free session
  assert.equal((await h.gate('e1', 'qq_send')).via, 'next');
  tasks[0].onStart('e1');
  assert.equal((await h.gate('e1', 'qq_send')).via, 'next', 'her own time: she may still write to anyone');
  assert.equal((await h.gate('e1', `${PHONE_TOOL_PREFIX}mobile_type_keys`)).kind, 'ask');
  fg = 'com.android.chrome/.Main';
  assert.equal((await h.gate('e1', `${PHONE_TOOL_PREFIX}mobile_type_keys`)).via, 'next', 'typing elsewhere passes to the phone gate');
  // the budget: 9000 tokens → warned; 11000 → stopped
  h.emit('e1', 'assistant/message', { message: { content: [] }, usage: { inputTokens: 8000, outputTokens: 1000 } });
  assert.deepEqual(cancelled, []);
  h.emit('e1', 'assistant/message', { message: { content: [] }, usage: { inputTokens: 2000, outputTokens: 0 } });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(cancelled, ['e1']);
  tasks[0].onDone({ status: 'done', queuedAt: Date.now(), startedAt: Date.now(), doneAt: Date.now(), busyWith: '', report: '画了一只猫，存在 her/画/猫.png', cost: { in: 10000, cached: 0, out: 1000 } });
  assert.equal((await h.gate('e1', 'qq_send')).via, 'next', 'over');
  const list = JSON.parse(readFileSync(join(h.home, 'interlude', 'doings.json'), 'utf8'));
  assert.deepEqual(list.map((d) => [d.kind, d.status]), [['free', 'stopped']], 'stopped by the budget, said so');
  assert.match((await h.cmd().handler({ rawInput: '' })).text, /free time: 1\/2 today, 11000\/30000 tokens/);
  // the daily budget: 11000 of 30000 used; one more would be capped at what is left
  assert.match((await h.cmd().handler({ rawInput: 'free' })).text, /budget 10000 tokens/);
  assert.match((await h.cmd().handler({ rawInput: 'free' })).text, /not queued: already running/, 'one at a time, from queued on');
  h.stop();
});

test('free time: one step past the whole budget stops it without a wake-up message; with no cancel, every tool is refused', async () => {
  const h = harness({ reply: GOOD, vm: {}, config: { freeTokenCap: 10000 } });
  const tasks = [], steered = [];
  h.ctx.get = ((get) => (n) => (n === 'dshDot' ? { ...ownFake, task: (t) => { tasks.push(tracked(t)); return 'queued'; }, retired: () => true }
    : n === 'agents' ? { get: () => ({ steer: (m) => steered.push(m) }) }
      : n === 'agentDefaultModel' ? { currentSelection: () => ({ provider: 'deepseek-account', model: 'deepseek-flash' }) } : get(n)))(h.ctx.get); // no cancel on this host
  await h.cmd().handler({ rawInput: 'free' });
  tasks[0].onStart('e1');
  // at deepseek-flash's price a cache hit weighs 0.02 and an output token 4 (src/price.js): 4000 fresh + 50000 cached
  // (1000) + 800 out (3200) = 8200 → warned, not stopped
  h.emit('e1', 'assistant/message', { message: { content: [] }, usage: { inputTokens: 4000, cacheReadTokens: 50000, outputTokens: 800 } });
  await new Promise((r) => setImmediate(r));
  assert.equal(steered.length, 1);
  h.emit('e1', 'assistant/message', { message: { content: [] }, usage: { inputTokens: 20000 } });
  await new Promise((r) => setImmediate(r));
  assert.equal(steered.length, 1, 'no second message');
  assert.equal((await h.gate('e1', `${VM_TOOL_PREFIX}browser_navigate`)).kind, 'deny', 'stopped: every tool refused');
  tasks[0].onDone({ status: 'done', queuedAt: Date.now(), startedAt: Date.now(), doneAt: Date.now(), busyWith: '', report: '', cost: null });
  assert.equal(JSON.parse(readFileSync(join(h.home, 'interlude', 'doings.json'), 'utf8')).at(-1).status, 'stopped');
  // one step over both thresholds at once: stopped, no warning steered into an idle agent
  await h.cmd().handler({ rawInput: 'free' });
  tasks[1].onStart('e2');
  h.emit('e2', 'assistant/message', { message: { content: [] }, usage: { inputTokens: 30000 } });
  await new Promise((r) => setImmediate(r));
  assert.equal(steered.length, 1);
  h.stop();
});

test('voice: how she talks is the last thing she reads with what has just reached her, from the Canon or the built-in; not in retired sessions', async () => {
  const voiceOf = (opts) => {
    const notes = [];
    const h = harness({ ...opts, wire: (ctx) => { ctx.get = ((get) => (n) => (n === 'dshDot' ? { ...ownFake, task: () => 'queued', retired: (id) => id === 'e1', turnNote: (x) => { notes.push(x); return () => {}; } } : get(n)))(ctx.get); } });
    return { h, note: notes.find((p) => p.name === 'interlude:voice') };
  };
  const c = (id, cwd) => ({ agent: { session: { id, header: { cwd } } }, messages: [] });
  const { h, note } = voiceOf({ config: { voice: true }, reply: GOOD, vm: {} });
  assert.equal(h.prompts.find((p) => p.name === 'interlude:voice'), undefined, 'not in the snapshot dsh keeps');
  assert.ok(note.order > 906, 'after her clock, what recall found and the fact strips (899 / 905 / 906)');
  assert.match(note.text(c('s1', h.home)), /接下来是dot在 IM 里回他/);
  assert.equal(note.text(c('e1', h.home)), '', 'a session that is not hers any more');
  assert.equal(note.text(c('x', '/elsewhere')), '', 'only her sessions');
  h.stop();
  const own = voiceOf({ config: { voice: true }, reply: GOOD, canon: { ...CANON, voice: '（你是小点：短句，一句一行。）' } });
  assert.equal(own.note.text(c('s1', own.h.home)), '（你是小点：短句，一句一行。）');
  own.h.stop();
  const off = voiceOf({ config: { voice: true }, reply: GOOD, config: { voice: false } });
  assert.equal(off.note.text(c('s1', off.h.home)), '');
  off.h.stop();
});

test('her card: a home with a canon gets persona.md and persona.checks.txt once; the card is what her prompt opens with; a card she (the user) wrote is never replaced', () => {
  const canon = { characterName: '林夏', characterProfile: '22岁的女大学生。', replyRules: '一条一行。' };
  const h = harness({ canon });
  const card = readFileSync(join(h.home, 'persona.md'), 'utf8');
  assert.match(card, /^# 你是 林夏\n\n## 你是谁\n22岁的女大学生。\n\n## 怎么说话\n一条一行。\n$/);
  assert.equal(h.canonText(), '# 你是 林夏\n\n## 你是谁\n22岁的女大学生。', 'in her conversation: who she is; how she talks is the voice\'s to read (persona/parts.js)');
  assert.ok(!existsSync(join(h.home, 'persona.checks.txt')), 'no blacklist in the canon: no checks file');
  assert.ok(h.audits.some((e) => e.event === 'card-synced' && e.card === 'written'));
  writeFileSync(join(h.home, 'persona.md'), '# 你是 小夏\n自己写的卡\n');
  { const later = new Date(Date.now() + 5000); utimesSync(join(h.home, 'persona.md'), later, later); }
  assert.equal(h.canonText(), '# 你是 小夏\n自己写的卡');
  // the next start does not write it again, and a deleted card falls back to the canon as rendered before
  const again = harness({ canon });
  writeFileSync(join(again.home, 'persona.md'), '');
  assert.match(again.canonText(), /## 角色设定\n22岁的女大学生。/);
});

test('doings: what each cost at the official price is kept on the record and shown on the panel, never in what she reads', async () => {
  const { createDoings } = await import('../src/interlude/doings.js');
  const d = createDoings(join(mkdtempSync(join(tmpdir(), 'doings-')), 'doings.json'));
  const a = d.add({ kind: 'free', what: '自己的时间' });
  d.settle(a, { status: 'done', usage: { in: 4000, cached: 50000, out: 800, units: 8200, yuan: 0.0082 } });
  const b = d.add({ kind: 'free', what: '自己的时间' });
  d.settle(b, { status: 'done', usage: { in: 100, cached: 0, out: 0 } }); // from before costs were kept
  const hers = d.view({ recent: 5 }), panel = d.view({ recent: 5, spent: true });
  assert.ok(!JSON.stringify(hers).includes('yuanSpent') && !JSON.stringify(hers).includes('units'), 'what she reads is as it was');
  assert.equal(hers.recent[0].tokens, 54800);
  assert.equal(panel.recent[0].yuanSpent, 0.0082);
  assert.equal('yuanSpent' in panel.recent[1], false);
  assert.equal(panel.today.yuanSpent, 0.0082);
});

test('free time: what it cost today is counted in 折算 token and in yuan at the hour\'s price, and both are shown', async () => {
  const { costOf, resetPrices } = await import('../src/price.js');
  resetPrices();
  const provided = {};
  const h = harness({ reply: GOOD, vm: {}, config: { freeTokenCap: 100000, freeDailyTokens: 200000 }, wire: (ctx) => { ctx.provide = (n, v) => { provided[n] = v; }; } });
  const tasks = [];
  h.ctx.get = ((get) => (n) => (n === 'dshDot' ? { ...ownFake, task: (t) => { tasks.push(tracked(t)); return 'queued'; }, retired: () => true }
    : n === 'agentDefaultModel' ? { currentSelection: () => ({ provider: 'deepseek-account', model: 'deepseek-flash' }) } : get(n)))(h.ctx.get);
  await h.cmd().handler({ rawInput: 'free' });
  tasks[0].onStart('e1');
  const u = { inputTokens: 1500, cacheReadTokens: 100000, outputTokens: 500 }; // 1500 + 2000 + 2000
  const before = Date.now();
  h.emit('e1', 'assistant/message', { message: { content: [] }, usage: u });
  const s = provided.dshInterlude.status();
  assert.equal(s.free.tokens, 5500);
  assert.ok([costOf(u, before, { provider: 'deepseek-account', model: 'deepseek-flash' }), costOf(u, Date.now(), { provider: 'deepseek-account', model: 'deepseek-flash' })].some((y) => Math.abs(y - s.free.yuan) < 1e-12));
  assert.match((await h.cmd().handler({ rawInput: '' })).text, /free time: 1\/2 today, 5500\/200000 tokens \(≈ ¥0\.0(055|11) at the official price\)/);
  h.stop();
  resetPrices();
});

test('settings from before: interlude.price is his own price for every count, the caps keep their names and are read as 折算 token as they are', async () => {
  const { priceOf, unitsOf, resetPrices } = await import('../src/price.js');
  const was = process.env.DSH_HOME;
  const dsh = mkdtempSync(join(tmpdir(), 'dsh-'));
  writeFileSync(join(dsh, 'dsh-dot.json'), JSON.stringify({ interlude: { price: { in: 2, cached: 0.5, out: 3 }, freeTokenCap: 150000, freeDailyTokens: 300000 } }));
  process.env.DSH_HOME = dsh;
  try {
    resetPrices();
    const tasks = [];
    const h = harness({ reply: GOOD, vm: {} });
    h.ctx.get = ((get) => (n) => (n === 'dshDot' ? { ...ownFake, task: (t) => { tasks.push(tracked(t)); return 'queued'; }, retired: () => true } : get(n)))(h.ctx.get);
    const flash = { provider: 'deepseek-account', model: 'deepseek-flash' };
    assert.equal(priceOf(flash).source, 'own', 'his price, in place of the table');
    assert.equal(unitsOf({ cacheReadTokens: 1000, outputTokens: 100 }, flash), 250 + 150);
    assert.match((await h.cmd().handler({ rawInput: 'free' })).text, /budget 150000 tokens/, 'his cap as he wrote it, not converted');
    h.stop();
  } finally { if (was === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = was; resetPrices(); }
});
