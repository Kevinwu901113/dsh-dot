import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply, classify, hiddenFor, findRoot, readBridge, botUins, doctor, isDotTool, isDeviceTool, BRIDGE_ID_RE, BRIDGE_TOOL_PREFIXES } from '../src/compat/qq-bridge.js';
import { DOT_TOOLS, DOT_TOOL_PREFIXES, DEVICE_TOOL_PREFIXES, PHONE_ZOOM_TOOL, HANDS_PRESETS, handsPlaceOf } from '../src/tool-prefixes.js';
import DshComputerSubprocess from '../src/computer/subprocess.js';
import Tools from '@deepseek-ai/dsh-tools';

/** A qq-bridge checkout: config.json, state/mode.json, its bundles linked into a fake ~/.dsh. */
function fakeBridge({ mode = 'reserved2', ownerQQ = 20002, groups = [111, 222], uins = ['30003'], sessionCwd = '' } = {}) {
  // findRoot gives the checkout by its real path (on macOS the temp folder is under /var, a link to /private/var).
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'qq-bridge-')));
  mkdirSync(join(root, 'src')); writeFileSync(join(root, 'src', 'bridge.js'), '');
  writeFileSync(join(root, 'package.json'), '{}');
  const sl = join(root, 'snowluma', 'config'); mkdirSync(sl, { recursive: true });
  for (const u of uins) writeFileSync(join(sl, `onebot_${u}.json`), '{}');
  writeFileSync(join(root, 'config.json'), JSON.stringify({ ownerQQ, sessionCwd, allow: { groups, private: [] }, snowluma: { homeDir: join(root, 'snowluma') }, consolePort: 3100 }));
  mkdirSync(join(root, 'state', 'agents'), { recursive: true });
  writeFileSync(join(root, 'state', 'mode.json'), JSON.stringify({ mode, closedAgentPreset: '' }));
  mkdirSync(join(root, 'plugins', 'qq-agent-presets'), { recursive: true });
  const dsh = mkdtempSync(join(tmpdir(), 'dsh-'));
  mkdirSync(join(dsh, 'plugins'));
  symlinkSync(join(root, 'plugins', 'qq-agent-presets'), join(dsh, 'plugins', 'qq-agent-presets'));
  process.env.DSH_HOME = dsh;
  return { root, dsh };
}

const TOOLS = ['bash', 'read', 'memory', 'recall', 'account', 'qq_send', 'qq_sticker_keep', 'phone_zoom',
  'mcp__dot-phone__mobile_take_screenshot', 'mcp__dot-vm__browser_navigate', 'mcp__dot-qq__send_group_msg',
  'mcp__snowluma__send_private_msg', 'mcp__snowluma-host__x', 'mcp__web-search-safe__search', 'todo_write'];

test('tool-prefixes: every tool src/ registers is classified as dot\'s own or a device tool', () => {
  const names = new Set();
  const walk = (dir) => { for (const f of readdirSync(dir, { withFileTypes: true })) { const p = join(dir, f.name); if (f.isDirectory()) walk(p); else if (f.name.endsWith('.js')) for (const m of readFileSync(p, 'utf8').matchAll(/tools\.register\(\{\s*name:\s*(?:'([^']+)'|([A-Z_]+))/g)) names.add(m[1] ?? m[2]); } };
  walk('src');
  names.delete('PHONE_ZOOM_TOOL'); names.add(PHONE_ZOOM_TOOL);
  names.delete('PHONE_TYPE_TOOL'); names.add('phone_type');
  names.delete('HANDS_ASK_TOOL'); names.add('ask_her');
  names.delete('SAY_TOOL'); names.add('say');
  names.delete('HIS_OK_TOOL'); names.add('his_ok');
  names.delete('HANDS_DONE_TOOL'); names.add('done');
  names.delete('HANDS_WAIT_TOOL'); names.add('wait_for');
  assert.ok(names.size >= 8, `found ${[...names]}`);
  for (const n of names) assert.ok(isDotTool(n) || isDeviceTool(n) || n === PHONE_ZOOM_TOOL, `${n} is in neither DOT_TOOLS nor a device prefix (src/tool-prefixes.js)`);
  for (const n of DOT_TOOLS) assert.ok(names.has(n), `DOT_TOOLS lists ${n}, which nothing registers any more`);
  assert.ok(DOT_TOOL_PREFIXES.length && DEVICE_TOOL_PREFIXES.length);
});

test('findRoot / readBridge / botUins: the checkout behind ~/.dsh/plugins/qq-agent-presets, its config, mode and bot accounts', () => {
  const { root, dsh } = fakeBridge({ uins: ['30003', '30004'] });
  assert.equal(findRoot({ home: dsh }), root);
  assert.equal(findRoot({ home: mkdtempSync(join(tmpdir(), 'empty-')) }), '');
  assert.equal(findRoot({ root }), root);
  assert.equal(findRoot({ root: join(root, 'nope') }), '');
  // a checkout without config.json is not a running qq-bridge (its loadConfig() is fail-fast): not found
  const bare = fakeBridge(); rmSync(join(bare.root, 'config.json'));
  assert.equal(findRoot({ home: bare.dsh }), '');
  assert.equal(findRoot({ root: bare.root }), '');
  process.env.DSH_HOME = dsh;
  const b = readBridge(root);
  assert.equal(b.mode, 'reserved2');
  assert.equal(b.ownerQQ, '20002');
  assert.deepEqual(b.groups, ['111', '222']);
  assert.deepEqual(b.botUins, ['30003', '30004']);
  assert.equal(b.sessionCwd, join(root, 'state', 'agents'));
  assert.equal(b.consolePort, 3100);
  assert.deepEqual(botUins({ snowluma: {} }, {}), []);
  // the stamp changes when its files do
  writeFileSync(join(root, 'state', 'mode.json'), JSON.stringify({ mode: 'closed-agent' }));
  const b2 = readBridge(root);
  assert.equal(b2.mode, 'closed-agent');
});

test('classify: hers, qq-bridge sandbox, qq-bridge owner chat, everyone else', () => {
  const { root } = fakeBridge();
  const bridge = readBridge(root);
  const hers = (id, cwd) => String(cwd ?? '').startsWith('/home/me/dot');
  assert.match('qqb-g-123456-' + 'a'.repeat(32), BRIDGE_ID_RE);
  assert.equal(classify({ id: 's1', cwd: '/home/me/dot' }, bridge, hers), 'dot');
  assert.equal(classify({ id: 's2', cwd: '/home/me/code' }, bridge, hers), 'other');
  assert.equal(classify({ id: 'qqb-g-123-' + 'a'.repeat(32), cwd: bridge.sessionCwd }, bridge, hers), 'qqb-sandbox');
  // a private chat in chat/reserved mode: the whitelist preset
  assert.equal(classify({ id: 'qqb-p-20002-' + 'a'.repeat(32), cwd: bridge.sessionCwd, preset: 'qq-chat-v2' }, bridge, hers), 'qqb-sandbox');
  assert.equal(classify({ id: 'qqb-p-20002', cwd: bridge.sessionCwd }, bridge, hers), 'qqb-sandbox'); // no preset known, mode reserved2
  // closed-agent: the owner's full chat
  const closed = { ...bridge, mode: 'closed-agent' };
  assert.equal(classify({ id: 'qqb-p-20002', cwd: bridge.sessionCwd }, closed, hers), 'qqb-owner');
  assert.equal(classify({ id: 'qqb-p-20002', cwd: bridge.sessionCwd, preset: 'standard' }, bridge, hers), 'qqb-owner'); // the recorded preset wins over the mode file
  // the bridge's own preset names (its config: agentPreset / socialV2.agentPreset) are the whitelist, whatever they are called
  assert.deepEqual(bridge.sandboxPresets, ['qq-chat', 'qq-chat-v2']);
  const renamed = { ...bridge, sandboxPresets: ['my-chat', 'qq-chat', 'qq-chat-v2'] };
  assert.equal(classify({ id: 'qqb-p-20002', cwd: bridge.sessionCwd, preset: 'my-chat' }, renamed, hers), 'qqb-sandbox');
  assert.equal(classify({ id: 'qqb-p-20002', cwd: bridge.sessionCwd, preset: 'qq-chat-v3' }, renamed, hers), 'qqb-sandbox', 'qq-chat* by name still counts');
  assert.equal(classify({ id: 'qqb-g-1', cwd: bridge.sessionCwd }, closed, hers), 'qqb-sandbox');
  // its slang learner: a dsh id, cwd under its state/
  assert.equal(classify({ id: 'session-abc', cwd: join(bridge.stateDir, 'slang-agent') }, bridge, hers), 'qqb-sandbox');
  // the same folder reached through a link (on macOS: /var → /private/var) is the same folder, on either side (11-28)
  const alias = join(mkdtempSync(join(tmpdir(), 'alias-')), 'bridge'); symlinkSync(root, alias);
  assert.equal(classify({ id: 'session-x', cwd: join(alias, 'state', 'agents') }, bridge, hers), 'qqb-sandbox', 'a session folder reached through a link');
  assert.equal(classify({ id: 'session-x', cwd: bridge.sessionCwd }, readBridge(alias), hers), 'qqb-sandbox', 'a bridge found through a link');
  assert.equal(findRoot({ root: alias }), root, 'an explicit root is given by its real path too');
  // a qqb id is never hers even when scope would say so; without the bridge it is still not ours
  assert.equal(classify({ id: 'qqb-g-1', cwd: '/home/me/dot' }, bridge, () => true), 'qqb-sandbox');
  assert.equal(classify({ id: 'qqb-g-1', cwd: '/x' }, null, hers), 'qqb-sandbox');
  assert.equal(classify({ id: 'qqb-p-1', cwd: '/x', preset: 'standard' }, null, hers), 'qqb-owner');
  assert.equal(classify({ id: 's3', cwd: '/x' }, null, hers), 'other');
  // her hands: told apart before anything else of hers
  const withHands = Object.assign((id, cwd) => hers(id, cwd), { hands: (id) => id === 'h1' });
  assert.equal(classify({ id: 'h1', cwd: '/x' }, null, withHands), 'hands');
  assert.deepEqual(hiddenFor('hands:phone', ['memory', 'recall', 'account', 'qq_send', 'hands', 'mcp__dot-phone__mobile_type_keys', 'mcp__dot-vm__browser_click', 'mcp__dot-qq__invoke_action', 'bash']), ['memory', 'recall', 'qq_send', 'hands', 'mcp__dot-phone__mobile_type_keys', 'mcp__dot-vm__browser_click', 'mcp__dot-qq__invoke_action', 'bash'], 'her hands type with phone_type: the paste-based typing is not offered');
  assert.deepEqual(hiddenFor('hands:phone', ['mcp__dot-phone__mobile_take_screenshot', 'phone_zoom', 'mcp__dot-phone__mobile_list_elements_on_screen', 'phone_type']), ['mcp__dot-phone__mobile_take_screenshot'], 'the screen comes back as text after each action; a part of it is looked at with phone_zoom, not a whole-screen picture every step');
});

test('hiddenFor: what each kind of session does not see', () => {
  assert.deepEqual(hiddenFor('dot', TOOLS), ['bash', 'qq_send', 'phone_zoom', 'mcp__dot-phone__mobile_take_screenshot', 'mcp__dot-vm__browser_navigate', 'mcp__snowluma__send_private_msg', 'mcp__snowluma-host__x', 'mcp__web-search-safe__search']);
  assert.deepEqual(hiddenFor('dot', TOOLS, { hideBridgeTools: false }), ['bash', 'qq_send', 'phone_zoom', 'mcp__dot-phone__mobile_take_screenshot', 'mcp__dot-vm__browser_navigate'], 'her conversation never has the device tools: her hands do');
  const sandbox = hiddenFor('qqb-sandbox', TOOLS);
  assert.ok(!sandbox.includes('bash') && !sandbox.includes('todo_write') && !sandbox.includes('mcp__snowluma__send_private_msg'), 'only ours are touched');
  for (const n of ['memory', 'recall', 'account', 'qq_send', 'qq_sticker_keep', 'phone_zoom', 'mcp__dot-phone__mobile_take_screenshot', 'mcp__dot-vm__browser_navigate', 'mcp__dot-qq__send_group_msg']) assert.ok(sandbox.includes(n), `${n} hidden from a sandbox session`);
  const owner = hiddenFor('qqb-owner', TOOLS);
  assert.ok(owner.includes('account') && owner.includes('qq_send') && owner.includes('mcp__dot-qq__send_group_msg'), 'her account store and her QQ stay hers');
  assert.ok(!owner.includes('phone_zoom') && !owner.includes('mcp__dot-phone__mobile_take_screenshot') && !owner.includes('mcp__dot-vm__browser_navigate'), 'the owner chat gets her phone and computer');
  assert.ok(hiddenFor('qqb-owner', TOOLS, { ownerDevices: false }).includes('mcp__dot-vm__browser_navigate'));
  const other = hiddenFor('other', TOOLS);
  assert.ok(other.includes('account') && other.includes('memory') && !other.includes('mcp__dot-phone__mobile_take_screenshot'), 'another plugin\'s session: her tools no, her devices as before');
  for (const p of BRIDGE_TOOL_PREFIXES) assert.ok(other.every((n) => !n.startsWith(p)));
});

/** A ctx with a tools registry: agents created through `create()` get restrict/guard captured. */
function harness({ names = TOOLS, bridge = {}, config = {}, list = 'schemas' } = {}) {
  const { root } = fakeBridge(bridge);
  const handlers = {}, effects = [], warns = [];
  const tools = { [list]: () => names.map((name) => ({ name })) };
  const ctx = {
    logger: () => ({ debug() {}, info() {}, warn: (m) => warns.push(String(m)), error() {} }),
    effect: (fn) => effects.push(fn()),
    on: (n, fn) => { handlers[n] = fn; return () => {}; },
    provide: (n, v) => { ctx[n] = v; },
    inject: (deps, fn) => fn({ ...ctx, tools }),
    get: (n) => ({ dshDot: { hers: (id, cwd) => String(cwd ?? '').startsWith('/home/me/dot') }, tools })[n],
  };
  const api = apply(ctx, { refreshMs: 0, ...config });
  const create = (id, cwd, agentPreset) => {
    const agent = { id, session: { header: { cwd, agentPreset } }, restricts: [], guards: [], ctx: { tools: { restrict: (f) => { agent.restricts.push(f); return () => agent.restricts.pop(); }, guard: (g) => { agent.guards.push(g); return () => {}; } } } };
    handlers['agent/created']({ agent });
    return agent;
  };
  return { ctx, api, root, handlers, create, warns, names };
}

test('compat service: finds qq-bridge, restricts each new agent by owner, guards execution, re-applies when tools change', () => {
  const h = harness({ list: 'getAll', bridge: { mode: 'closed-agent', uins: ['30003'] } });
  assert.equal(h.api.bridge().root, h.root);
  assert.deepEqual(h.api.ignoredUins(), ['30003']);
  assert.equal(h.api.owner('qqb-p-20002', h.api.bridge().sessionCwd), 'qqb-owner');
  assert.equal(h.api.ownerOfCwd(h.api.bridge().sessionCwd), 'qqb-owner', 'closed-agent: the one folder is the owner\'s');
  assert.equal(h.api.ownerOfCwd(h.api.bridge().slangCwd), 'qqb-sandbox');
  assert.equal(h.api.ownerOfCwd('/home/me/dot/x'), 'dot');
  const hers = h.create('s1', '/home/me/dot');
  assert.deepEqual(hers.restricts, [{ deny: ['bash', 'qq_send', 'phone_zoom', 'mcp__dot-phone__mobile_take_screenshot', 'mcp__dot-vm__browser_navigate', 'mcp__snowluma__send_private_msg', 'mcp__snowluma-host__x', 'mcp__web-search-safe__search'] }]);
  const group = h.create('qqb-g-111-' + 'b'.repeat(32), h.api.bridge().sessionCwd, 'qq-chat-v2');
  assert.ok(group.restricts[0].deny.includes('mcp__dot-vm__browser_navigate') && group.restricts[0].deny.includes('qq_send'));
  assert.equal(group.guards[0]({ name: 'qq_send' }), 'dsh-dot: qq_send is not available in this session (qqb-sandbox)');
  assert.equal(group.guards[0]({ name: 'mcp__snowluma__send_group_msg' }), undefined);
  const owner = h.create('qqb-p-20002-' + 'c'.repeat(32), h.api.bridge().sessionCwd);
  assert.ok(!owner.restricts[0].deny.includes('mcp__dot-vm__browser_navigate') && owner.restricts[0].deny.includes('account'));
  assert.equal(owner.guards[0]({ name: 'mcp__dot-phone__mobile_take_screenshot' }), undefined);
  assert.equal(owner.guards[0]({ name: 'account' }), 'dsh-dot: account is not available in this session (qqb-owner)');
  // a tool mounted later (her VM booted): the restriction is recomputed
  h.names.push('mcp__dot-vm__desktop_click');
  h.handlers['tools/change']();
  assert.ok(group.restricts[0].deny.includes('mcp__dot-vm__desktop_click'), 'the new tool is hidden from the sandbox');
  assert.equal(group.restricts.length, 1, 'the old restriction was lifted, one stands');
  assert.ok(!owner.restricts[0].deny.includes('mcp__dot-vm__desktop_click'));
  h.handlers['agent/disposed']({ agent: group });
  assert.equal(group.restricts.length, 0);
  // nothing to hide: no restrict call (restrict() rejects an empty filter)
  const plain = harness({ names: ['bash', 'read'], bridge: {} });
  const o = plain.create('s9', '/elsewhere');
  assert.deepEqual(o.restricts, []);
  assert.equal(plain.warns.length, 0, plain.warns.join('\n'));
});

test('dsh 0.3: each Dot preset sees only its own tools, even under run_code and after registration', {
  skip: !Tools.prototype?.setRoot && 'requires the DSH 0.3 native registry',
}, async (t) => {
  const { Context } = await import('@deepseek-ai/cordis');
  const { createScope } = await import('@deepseek-ai/dsh-scope');
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  ctx.provide('systemPrompt', { tools() {} });
  ctx.provide('dshDot', {
    hers: (id) => id === 'her', lean: () => true,
    isHands: (id) => Object.hasOwn(HANDS_PRESETS, id), handsDevice: (id) => id,
  });
  await ctx.plugin(Tools);
  ctx.tools.setRoot({ include: () => () => {}, getAll: () => [{ name: 'run_code' }] });
  await ctx.plugin({ apply }, { qqBridge: false }).await();
  let parent;
  await ctx.inject(['tools'], (scope) => { parent = scope; });
  const create = (id) => {
    const agent = { id, session: { id, header: {} } };
    agent.ctx = createScope(parent, agent).ctx;
    ctx.emit('agent/created', { agent });
    return agent;
  };
  const other = create('other');
  const agents = ['her', ...Object.keys(HANDS_PRESETS)].map(create);
  const definitions = ['memory', 'done', 'account', 'bash', 'web_search', 'phone_type', 'mcp__dot-vm__browser_click', 'mcp__dot-qq__list'].map((name) => ({ name }));
  const source = (defs) => ({ get: (name) => defs.find((d) => d.name === name), getAll: () => defs });
  const off = ctx.tools.include(source(definitions));
  assert.deepEqual(ctx.tools.getAll(other).map((t) => t.name), ['run_code']);
  for (const agent of agents) {
    const tools = agent.ctx.tools;
    tools.include(source([{ name: 'cua_run_code' }]));
    const owner = agent.id === 'her' ? 'dot-lean' : 'hands:' + agent.id;
    const allowed = definitions.filter((d) => !hiddenFor(owner, [d.name]).length);
    assert.deepEqual(tools.getAll(agent).map((d) => d.name).sort(), allowed.map((d) => d.name).sort(), owner);
    for (const name of [...definitions.map((d) => d.name), 'cua_run_code']) {
      assert.equal(tools.get(name, agent), allowed.find((d) => d.name === name), owner + ' ' + name);
    }
  }
  off();
  for (const agent of agents) assert.deepEqual(ctx.tools.getAll(agent), []);
});

test('compat service: compat.qqBridge = false switches it off; a wrong qqBridgeRoot is said once', () => {
  const h = harness({ config: { qqBridge: false } });
  assert.equal(h.api.bridge(), null);
  assert.equal(h.api.owner('qqb-g-1', '/x'), 'qqb-sandbox', 'a qqb id is still never hers');
  const h2 = harness({ config: { qqBridge: true, qqBridgeRoot: '/nonexistent/qq-bridge' } });
  assert.equal(h2.api.bridge(), null);
  assert.equal(h2.warns.filter((w) => /not found/.test(w)).length, 1);
});

test('computer subprocess: a qq-bridge session never shares its folder in; the owner chat can run on the host', () => {
  const h = harness({ bridge: { mode: 'reserved2' } });
  const shared = [];
  const vm = { isReady: true, error: null, lockFile: '/nonexistent/lock', mounts: ['/home/me/code'], isShared: (d) => vm.mounts.some((m) => d.startsWith(m)), ensureShared: (d) => { shared.push(d); vm.mounts.push(d); return null; }, backend: { kind: 'test', toGuestPath: (p) => p } };
  const sp = Object.create(DshComputerSubprocess.prototype);
  sp.vm = vm; sp.backend = vm.backend; sp.compat = () => h.api;
  const bridgeCwd = h.api.bridge().sessionCwd;
  assert.equal(sp.routeFor('/home/me/code/x'), 'vm');
  assert.equal(sp.routeFor('/home/me/dot'), 'vm');
  assert.equal(sp.routeFor(bridgeCwd), 'vm-noshare');
  assert.equal(sp.vmCwd('/home/me/new'), '/home/me/new'); assert.deepEqual(shared, ['/home/me/new']);
  assert.equal(sp.vmCwd(bridgeCwd), '/home/gem'); assert.deepEqual(shared, ['/home/me/new'], 'qq-bridge\'s state/ was not shared');
  // closed-agent mode: that folder is the owner's chat; 'vm' keeps it in her computer (still unshared), 'host' runs on this machine
  const closed = harness({ bridge: { mode: 'closed-agent' } });
  sp.compat = () => closed.api;
  assert.equal(sp.routeFor(closed.api.bridge().sessionCwd), 'vm-noshare');
  assert.equal(sp.vmCwd(closed.api.bridge().sessionCwd), '/home/gem'); assert.deepEqual(shared, ['/home/me/new']);
  const hh = harness({ bridge: { mode: 'closed-agent' }, config: { ownerComputer: 'host' } });
  sp.compat = () => hh.api;
  assert.equal(sp.routeFor(hh.api.bridge().sessionCwd), 'host');
  assert.equal(sp.routeFor('/home/me/code'), 'vm');
  assert.deepEqual(sp.hostArgv(['/no/such/bash', '-lc', 'ls']), ['bash', '-lc', 'ls']);
  assert.deepEqual(sp.hostArgv([process.execPath, '-v']), [process.execPath, '-v']);
});

test('doctor: same account, owner account, shared groups, missing bot number', () => {
  const b = { root: '/r', mode: 'reserved2', botUins: ['30003'], ownerQQ: '20002', groups: ['111', '222'] };
  const ok = doctor({ bridge: b, qq: { selfId: '10001' }, groupsOf: () => ['333'] });
  assert.deepEqual(ok.map((i) => i.level), ['ok']);
  const same = doctor({ bridge: b, qq: { selfId: '30003' } });
  assert.ok(same.some((i) => i.level === 'bad' && /挤下线/.test(i.detail)));
  const owner = doctor({ bridge: b, qq: { qq: '20002' } });
  assert.ok(owner.some((i) => i.level === 'bad' && /ownerQQ/.test(i.detail)));
  const shared = doctor({ bridge: b, qq: { selfId: '10001' }, groupsOf: () => ['222', '333'] });
  assert.ok(shared.some((i) => i.level === 'warn' && i.detail.includes('222') && !i.detail.includes('333')));
  const nobot = doctor({ bridge: { ...b, botUins: [] }, qq: { selfId: '10001' } });
  assert.ok(nobot.some((i) => i.level === 'warn' && /机器人号/.test(i.name)));
  assert.deepEqual(doctor({ bridge: null }), []);
});

test('hiddenFor: a lean conversation of hers sees only her own tools and her QQ actions, whatever else is registered', () => {
  const names = ['hands', 'say', 'qq_send', 'memory', 'recall', 'qq_sticker_keep', 'schedule_create', 'create_goal', 'web_search', 'read', 'write',
    'account', 'bash', 'glob', 'grep', 'subagent', 'workflow', 'todo_write', 'plugin_manager', 'present', 'ask_user_question', 'job_list', 'some_tool_added_later',
    'mcp__dot-qq__invoke_action', 'mcp__dot-phone__mobile_swipe_on_screen', 'mcp__dot-vm__browser_click', 'phone_type', 'mcp__snowluma__x'];
  const hidden = hiddenFor('dot-lean', names);
  assert.deepEqual(names.filter((n) => !hidden.includes(n)), ['hands', 'say', 'memory', 'recall', 'qq_sticker_keep', 'schedule_create', 'create_goal', 'read', 'write', 'mcp__dot-qq__invoke_action']);
  assert.ok(hiddenFor('dot', names).length < hidden.length, 'a conversation begun before keeps what its history was written with');
});

test('hiddenFor: her hands are offered the tools of the device the thing is on, and of her phone only what they use', () => {
  const P = 'mcp__dot-phone__', V = 'mcp__dot-vm__';
  const all = ['account', 'ask_her', 'done', 'web_search', 'web_fetch', 'bash', 'job_output', 'job_kill', 'job_list', 'read', 'read_image', 'write', 'edit', 'phone_type', 'phone_zoom',
    `${P}mobile_click_on_screen_at_coordinates`, `${P}mobile_double_tap_on_screen`, `${P}mobile_batch_commands`, `${P}mobile_list_elements_on_screen`,
    `${P}mobile_take_screenshot`, `${P}mobile_type_keys`, `${P}mobile_clipboard`, `${P}mobile_login_to_cloud_provider`, `${P}mobile_start_screen_recording`, `${P}mobile_get_device_logs`, `${P}get_more_tools`,
    `${V}browser_click`, `${V}sandbox_execute_bash`, 'memory', 'hands', 'say'];
  const seen = (owner) => all.filter((n) => !hiddenFor(owner, all).includes(n));
  assert.deepEqual(seen('hands:phone'), ['account', 'ask_her', 'done', 'web_search', 'web_fetch', 'phone_type', 'phone_zoom', `${P}mobile_click_on_screen_at_coordinates`, `${P}mobile_double_tap_on_screen`, `${P}mobile_batch_commands`, `${P}mobile_list_elements_on_screen`]);
  assert.deepEqual(seen('hands:computer'), ['account', 'ask_her', 'done', 'web_search', 'web_fetch', 'bash', 'job_output', 'job_kill', 'read', 'read_image', `${V}browser_click`, `${V}sandbox_execute_bash`]);
  assert.deepEqual(seen('hands:web'), ['ask_her', 'done', 'web_search', 'web_fetch']);
  // on the machine dsh runs on: the shell and reading, none of her devices and none of her accounts
  assert.deepEqual(seen('hands:host'), ['ask_her', 'done', 'bash', 'job_output', 'job_kill', 'read', 'read_image']);
  // the place not known (a session not made with one of the places' presets): no device, no shell, no accounts — fail closed
  assert.deepEqual(seen('hands'), ['ask_her', 'done']);
  // which place: what the session was made with (dsh keeps the preset on the session), asked of dot
  const hers = Object.assign(() => false, { hands: () => true, handsDevice: (id, cwd, preset) => ({ 'dot-hands-phone': 'phone', 'dot-hands-web': 'web' })[preset] ?? '' });
  assert.equal(classify({ id: 'h1', cwd: '/x', preset: 'dot-hands-phone' }, null, hers), 'hands:phone');
  assert.equal(classify({ id: 'h2', cwd: '/x', preset: 'dot-hands-web' }, null, hers), 'hands:web');
  assert.equal(classify({ id: 'h3', cwd: '/x', preset: 'dot-hands' }, null, hers), 'hands');
  // a thing on this machine is known by its folder alone (all the subprocess provider sees), and runs here
  const byCwd = Object.assign(() => false, { hands: (i, c) => c.startsWith('/h'), handsDevice: (i, c) => (c.startsWith('/h/host') ? 'host' : '') });
  assert.equal(classify({ cwd: '/h/host' }, null, byCwd), 'hands:host');
  assert.equal(classify({ cwd: '/h' }, null, byCwd), 'hands');
  const sp = Object.create(DshComputerSubprocess.prototype);
  sp.compat = () => ({ ownerOfCwd: (cwd) => classify({ cwd }, null, byCwd), ownerComputer: 'vm' });
  assert.equal(sp.routeFor('/h/host'), 'host');
  assert.equal(sp.routeFor('/h'), 'vm');
});

test('her hands\' presets, one a place: the host tools a session lists come with its preset, so only the computer and this machine have a shell and files', () => {
  // 11-24 (things t30, t61): every thing was made with one preset that had the shell, files and jobs; restrict cannot
  // take a preset's own tools out, so a thing given to look something up listed bash/write/edit/read/job_* and ran curl.
  const yml = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8');
  const rowsOf = (preset) => {
    const at = yml.indexOf(`        id: ${preset}\n`);
    assert.ok(at > 0, `${preset} is declared`);
    const next = yml.indexOf('\n    - id: ', at);
    return [...yml.slice(at, next < 0 ? undefined : next).matchAll(/^ {10}- id: ([\w-]+)$/gm)].map((m) => m[1]);
  };
  const shell = ['tool-bash', 'tool-pwsh', 'tool-fs', 'tool-jobs'];
  for (const place of ['phone', 'web']) {
    const rows = rowsOf(HANDS_PRESETS[place]);
    assert.ok(rows.includes('tool-web'), `${place}: looking things up`);
    assert.deepEqual(rows.filter((r) => shell.includes(r)), [], `${place}: no shell, no files, no jobs`);
  }
  for (const place of ['computer', 'host']) assert.deepEqual(rowsOf(HANDS_PRESETS[place]).filter((r) => shell.includes(r)), shell, `${place}: the shell and files`);
  // Their files are read, not written: write and edit are not registered at all (tool-fs config), so they are not in
  // the tool list to be refused when called.
  for (const place of ['computer', 'host']) {
    const at = yml.indexOf(`        id: ${HANDS_PRESETS[place]}\n`), next = yml.indexOf('\n    - id: ', at);
    assert.match(yml.slice(at, next < 0 ? undefined : next), /name: '@deepseek-ai\/dsh-tool-fs'\n {12}config:\n {14}applyPatch: false\n[^\n]*\n {14}write: false\n {14}edit: false\n/, `${place}: files are read only`);
  }
  assert.doesNotMatch(yml, /id: dot-hands\n/, 'no preset for every place at once');
  assert.equal(handsPlaceOf('dot-hands-web'), 'web');
  assert.equal(handsPlaceOf('dot-hands'), '');
  assert.equal(handsPlaceOf(undefined), '');
});
