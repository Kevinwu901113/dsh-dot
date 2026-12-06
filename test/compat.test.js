import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply, classify, hiddenFor, findRoot, readBridge, botUins, doctor, isDotTool, isDeviceTool, BRIDGE_ID_RE, BRIDGE_TOOL_PREFIXES } from '../src/compat/qq-bridge.js';
import { DOT_TOOLS, DOT_TOOL_PREFIXES, COMPUTER_TOOLS, PHONE_TOOLS, HANDS_PRESETS, handsPlaceOf } from '../src/tool-prefixes.js';
import { toolDefs } from '../src/phone/tools.js';
import { toolDefs as browserDefs } from '../src/computer/browser.js';
import DshComputerSubprocess from '../src/computer/subprocess.js';
import { registerLands } from '../src/lands.js';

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

const TOOLS = ['bash', 'read', 'memory', 'recall', 'account', 'qq_send', 'qq_sticker_keep', 'phone_tap',
  'phone_look', 'browser_act', 'mcp__dot-qq__send_group_msg',
  'mcp__snowluma__send_private_msg', 'mcp__snowluma-host__x', 'mcp__web-search-safe__search', 'todo_write'];

test('tool-prefixes: every tool src/ registers is classified as dot\'s own or a device tool', () => {
  const names = new Set();
  const walk = (dir) => { for (const f of readdirSync(dir, { withFileTypes: true })) { const p = join(dir, f.name); if (f.isDirectory()) walk(p); else if (f.name.endsWith('.js')) for (const m of readFileSync(p, 'utf8').matchAll(/tools\.register\(\{\s*name:\s*(?:'([^']+)'|([A-Z_]+))/g)) names.add(m[1] ?? m[2]); } };
  walk('src');
  for (const d of [...toolDefs(), ...browserDefs()]) names.add(d.name); // the phone's seven and the browser's three, registered from their definitions (phone.js, vm.js)
  names.delete('HANDS_ASK_TOOL'); names.add('ask_her');
  names.delete('SAY_TOOL'); names.add('say');
  names.delete('HIS_OK_TOOL'); names.add('his_ok');
  names.delete('HANDS_DONE_TOOL'); names.add('done');
  names.delete('HANDS_WAIT_TOOL'); names.add('wait_for');
  assert.ok(names.size >= 8, `found ${[...names]}`);
  assert.deepEqual(toolDefs().map((d) => d.name), PHONE_TOOLS);
  for (const n of names) assert.ok(isDotTool(n) || isDeviceTool(n), `${n} is in neither DOT_TOOLS nor a device prefix (src/tool-prefixes.js)`);
  for (const n of DOT_TOOLS) assert.ok(names.has(n), `DOT_TOOLS lists ${n}, which nothing registers any more`);
  assert.ok(DOT_TOOL_PREFIXES.length);
  assert.deepEqual(browserDefs().map((d) => d.name), COMPUTER_TOOLS);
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
  assert.deepEqual(hiddenFor('hands:phone', ['memory', 'recall', 'account', 'qq_send', 'hands', 'mcp__dot-phone__mobile_type_keys', 'mcp__dot-vm__browser_click', 'mcp__dot-qq__invoke_action', 'bash']), ['memory', 'recall', 'qq_send', 'hands', 'mcp__dot-phone__mobile_type_keys', 'mcp__dot-vm__browser_click', 'mcp__dot-qq__invoke_action', 'bash'], 'a tool of the old phone server, were one mounted, is not theirs');
  assert.deepEqual(hiddenFor('hands:phone', PHONE_TOOLS), [], 'her phone is its seven tools');
});

test('hiddenFor: what each kind of session does not see', () => {
  assert.deepEqual(hiddenFor('dot', TOOLS), ['bash', 'qq_send', 'phone_tap', 'phone_look', 'browser_act', 'mcp__snowluma__send_private_msg', 'mcp__snowluma-host__x', 'mcp__web-search-safe__search']);
  assert.deepEqual(hiddenFor('dot', TOOLS, { hideBridgeTools: false }), ['bash', 'qq_send', 'phone_tap', 'phone_look', 'browser_act'], 'her conversation never has the device tools: her hands do');
  const sandbox = hiddenFor('qqb-sandbox', TOOLS);
  assert.ok(!sandbox.includes('bash') && !sandbox.includes('todo_write') && !sandbox.includes('mcp__snowluma__send_private_msg'), 'only ours are touched');
  for (const n of ['memory', 'recall', 'account', 'qq_send', 'qq_sticker_keep', 'phone_tap', 'phone_look', 'browser_act', 'mcp__dot-qq__send_group_msg']) assert.ok(sandbox.includes(n), `${n} hidden from a sandbox session`);
  const owner = hiddenFor('qqb-owner', TOOLS);
  assert.ok(owner.includes('account') && owner.includes('qq_send') && owner.includes('mcp__dot-qq__send_group_msg'), 'her account store and her QQ stay hers');
  assert.ok(!owner.includes('phone_tap') && !owner.includes('phone_look') && !owner.includes('browser_act'), 'the owner chat gets her phone and computer');
  assert.ok(hiddenFor('qqb-owner', TOOLS, { ownerDevices: false }).includes('browser_act'));
  const other = hiddenFor('other', TOOLS);
  assert.ok(other.includes('account') && other.includes('memory') && !other.includes('phone_look'), 'another plugin\'s session: her tools no, her devices as before');
  for (const p of BRIDGE_TOOL_PREFIXES) assert.ok(other.every((n) => !n.startsWith(p)));
});

/** A ctx with a tools registry: schemas() lists `names`, agents created through `create()` get restrict/guard captured. */
function harness({ names = TOOLS, bridge = {}, config = {} } = {}) {
  const { root } = fakeBridge(bridge);
  const handlers = {}, effects = [], warns = [];
  const tools = { schemas: () => names.map((name) => ({ name })) };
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
  const h = harness({ bridge: { mode: 'closed-agent', uins: ['30003'] } });
  assert.equal(h.api.bridge().root, h.root);
  assert.deepEqual(h.api.ignoredUins(), ['30003']);
  assert.equal(h.api.owner('qqb-p-20002', h.api.bridge().sessionCwd), 'qqb-owner');
  assert.equal(h.api.ownerOfCwd(h.api.bridge().sessionCwd), 'qqb-owner', 'closed-agent: the one folder is the owner\'s');
  assert.equal(h.api.ownerOfCwd(h.api.bridge().slangCwd), 'qqb-sandbox');
  assert.equal(h.api.ownerOfCwd('/home/me/dot/x'), 'dot');
  const hers = h.create('s1', '/home/me/dot');
  assert.deepEqual(hers.restricts, [{ deny: ['bash', 'qq_send', 'phone_tap', 'phone_look', 'browser_act', 'mcp__snowluma__send_private_msg', 'mcp__snowluma-host__x', 'mcp__web-search-safe__search'] }]);
  const group = h.create('qqb-g-111-' + 'b'.repeat(32), h.api.bridge().sessionCwd, 'qq-chat-v2');
  assert.ok(group.restricts[0].deny.includes('browser_act') && group.restricts[0].deny.includes('qq_send'));
  assert.equal(group.guards[0]({ name: 'qq_send' }), 'dsh-dot: qq_send is not available in this session (qqb-sandbox)');
  assert.equal(group.guards[0]({ name: 'mcp__snowluma__send_group_msg' }), undefined);
  const owner = h.create('qqb-p-20002-' + 'c'.repeat(32), h.api.bridge().sessionCwd);
  assert.ok(!owner.restricts[0].deny.includes('browser_act') && owner.restricts[0].deny.includes('account'));
  assert.equal(owner.guards[0]({ name: 'phone_look' }), undefined);
  assert.equal(owner.guards[0]({ name: 'account' }), 'dsh-dot: account is not available in this session (qqb-owner)');
  // a tool registered later: the restriction is recomputed
  h.names.push('browser_look');
  h.handlers['tools/change']();
  assert.ok(group.restricts[0].deny.includes('browser_look'), 'the new tool is hidden from the sandbox');
  assert.equal(group.restricts.length, 1, 'the old restriction was lifted, one stands');
  assert.ok(!owner.restricts[0].deny.includes('browser_look'));
  h.handlers['agent/disposed']({ agent: group });
  assert.equal(group.restricts.length, 0);
  // nothing to hide: no restrict call (restrict() rejects an empty filter)
  const plain = harness({ names: ['bash', 'read'], bridge: {} });
  const o = plain.create('s9', '/elsewhere');
  assert.deepEqual(o.restricts, []);
  assert.equal(plain.warns.length, 0, plain.warns.join('\n'));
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
    'mcp__dot-qq__invoke_action', 'phone_swipe', 'mcp__dot-vm__browser_click', 'phone_type', 'mcp__snowluma__x'];
  const hidden = hiddenFor('dot-lean', names);
  assert.deepEqual(names.filter((n) => !hidden.includes(n)), ['hands', 'say', 'memory', 'recall', 'qq_sticker_keep', 'schedule_create', 'create_goal', 'read', 'write', 'mcp__dot-qq__invoke_action']);
  assert.ok(hiddenFor('dot', names).length < hidden.length, 'a conversation begun before keeps what its history was written with');
});

test('hiddenFor: her hands are offered the tools of the device the thing is on: of her phone its seven tools, of her computer the shell and the browser\'s three', () => {
  const V = 'mcp__dot-vm__';
  const all = ['account', 'ask_her', 'done', 'web_search', 'web_fetch', 'bash', 'job_output', 'job_kill', 'job_list', 'read', 'read_image', 'write', 'edit', ...PHONE_TOOLS,
    'mcp__dot-phone__mobile_click_on_screen_at_coordinates', 'phone_zoom', `${V}browser_click`, `${V}sandbox_execute_bash`, ...COMPUTER_TOOLS, 'memory', 'hands', 'say'];
  const seen = (owner) => all.filter((n) => !hiddenFor(owner, all).includes(n));
  assert.deepEqual(seen('hands:phone'), ['account', 'ask_her', 'done', 'web_search', 'web_fetch', ...PHONE_TOOLS]);
  assert.deepEqual(seen('hands:computer'), ['account', 'ask_her', 'done', 'web_search', 'web_fetch', 'bash', 'job_output', 'job_kill', 'read', 'read_image', ...COMPUTER_TOOLS], 'her computer is the shell and the browser\'s three tools; a tool of the old VM server, were one mounted, is not theirs');
  assert.deepEqual(seen('hands:web'), ['ask_her', 'done', 'web_search', 'web_fetch']);
  // on the machine dsh runs on: the shell and reading, none of her devices and none of her accounts
  assert.deepEqual(seen('hands:host'), ['ask_her', 'done', 'bash', 'job_output', 'job_kill', 'read', 'read_image']);
  // the place not known (a session not made with one of the places' presets): no device, no shell, no accounts — fail closed
  assert.deepEqual(seen('hands'), ['ask_her', 'done']);
  assert.equal(classify({ id: 'h9', cwd: '/x', preset: 'dot-hands' }, null, Object.assign(() => false, { hand: () => true, hands: () => true })), 'hand', 'the new trunk\'s hand before the old trunk\'s hands');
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

test('her hands\' one preset: every tool package installed — the shell, its jobs, the web; no host file tools (they read any path on his machine); no place presets', () => {
  const yml = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8');
  const at = yml.indexOf('        id: dot-hands\n');
  assert.ok(at > 0, 'dot-hands is declared');
  const block = yml.slice(at, yml.indexOf('\n- insert:', at));
  assert.deepEqual([...block.matchAll(/^ {10}- id: ([\w-]+)$/gm)].map((m) => m[1]), ['persona', 'time-context', 'tool-bash', 'tool-pwsh', 'tool-jobs', 'tool-web', 'compaction']);
  assert.doesNotMatch(block, /dsh-tool-fs/, 'a hand reads files with the shell, inside her computer');
  for (const p of Object.values(HANDS_PRESETS)) assert.equal(yml.includes(`id: ${p}\n`), false, `${p}: the old trunk's, no longer declared`);
  assert.equal(handsPlaceOf('dot-hands-web'), 'web', 'the old trunk still reads its names');
  assert.equal(handsPlaceOf('dot-hands'), '');
});

test('a hand of the new trunk gets a tool only if a package said what its calls land on: the dot-hands preset\'s host rows (her computer\'s package and the web package register them), her phone\'s and her browser\'s; a global tool of the host or of another plugin is hidden and refused, and so is a tool whose package is gone', async () => {
  const { apply: applyVm } = await import('../src/computer/vm.js');
  const { apply: applyWeb } = await import('../src/web/web.js');
  const old = process.env.DSH_HOME;
  process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'dot-hand-tools-'));
  // the host rows of the preset are exactly these packages
  const preset = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8').split('- id: preset-dot-hands')[1].split('\n\n')[0];
  assert.deepEqual([...preset.matchAll(/name: '@deepseek-ai\/(dsh-tool-[\w-]+)'/g)].map((m) => m[1]), ['dsh-tool-bash', 'dsh-tool-pwsh', 'dsh-tool-jobs', 'dsh-tool-web']);
  const ROWS = ['bash', 'job_output', 'job_list', 'job_kill', 'web_search', 'web_fetch'];
  // her computer's package (switched off: nothing boots), the web package, and her phone's (its own tests show it registers the seven)
  const offs = [];
  const vmCtx = { logger: () => ({ debug() {}, info() {}, warn() {}, error() {} }), provide(n, v) { vmCtx[n] = v; }, effect: (fn) => offs.push(fn()), inject() {} };
  applyVm(vmCtx, { power: false, apiKey: 'secret', mcp: false, mounts: [tmpdir()] }, { backend: { kind: 'fake', bin: 'fake', rootShell: async () => '', ensure: async () => ({ fresh: true }), stop: async () => {} } });
  applyWeb({ effect: (fn) => offs.push(fn()) });
  const phoneOffs = PHONE_TOOLS.map((n) => registerLands(n, async () => null));
  const FOREIGN = ['dsh_im_group_file', 'dsh_im_group_history', 'dsh_im_return_file', 'list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource', 'load_workspace_dependencies', 'working_directory'];
  const names = [...ROWS, ...PHONE_TOOLS, ...COMPUTER_TOOLS, ...FOREIGN, 'account', 'memory', 'read', 'read_image'];
  try {
    // (her computer is also where pictures are kept: switched off, a picture is not kept, and that is said)
    const { keepPicture } = await import('../src/pictures.js');
    assert.deepEqual(await keepPicture({ data: Buffer.from('x'), mediaType: 'image/png', name: 'phone-screen' }), { why: '电脑关着' });
    assert.deepEqual(names.filter((n) => !hiddenFor('hand', names).includes(n)), [...ROWS, ...PHONE_TOOLS, ...COMPUTER_TOOLS]);
    // through the service: the global ones that are not a hand's are restricted away, and refused should one be called by name
    const h = harness({ names, bridge: {} });
    h.ctx.get = ((get) => (n) => (n === 'dshDotTrunk' ? { isHand: (id) => id === 'c1' } : get(n)))(h.ctx.get);
    const hand = h.create('c1', '/home/me/dot/her', 'dot-hands');
    assert.deepEqual(hand.restricts[0].deny, [...FOREIGN, 'account', 'memory', 'read', 'read_image']);
    assert.equal(hand.guards[0]({ name: 'dsh_im_return_file' }), 'dsh-dot: dsh_im_return_file is not available in this session (hand)');
    assert.equal(hand.guards[0]({ name: 'phone_look' }), undefined);
    assert.equal(hand.guards[0]({ name: 'job_kill' }), undefined);
    // a package removed takes its tools from the hands
    for (const off of phoneOffs) off();
    assert.equal(hand.guards[0]({ name: 'phone_look' }), 'dsh-dot: phone_look is not available in this session (hand)');
    for (const off of offs) if (typeof off === 'function') off();
    assert.ok(['bash', 'job_kill', 'web_fetch', 'browser_act'].every((n) => hiddenFor('hand', [n]).length === 1));
  } finally { for (const off of [...phoneOffs, ...offs]) if (typeof off === 'function') off(); process.env.DSH_HOME = old; if (old === undefined) delete process.env.DSH_HOME; }
});
