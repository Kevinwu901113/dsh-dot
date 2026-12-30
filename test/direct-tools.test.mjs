import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { Context } from '@deepseek-ai/cordis';
import { ToolsService } from '@deepseek-ai/dsh-tools';
import { createDirectTools } from '../src/trunk/direct-tools.js';
import { deviceTools, registerLands } from '../src/lands.js';
import { picture, registerKeeper } from '../src/pictures.js';
import { apply as computerGate } from '../src/computer/gate.js';
import { createPhoneTools, toolDefs as phoneDefs } from '../src/phone/tools.js';
import { createBrowserTools, toolDefs as browserDefs } from '../src/computer/browser.js';
import { configure } from '../src/prompts.js';
import { createChannel, sendTool } from '../src/trunk/channel.js';

process.env.DSH_HOME = import.meta.dirname;
configure({ home: import.meta.dirname });
const call = (name, args = {}, id = name) => ({ type: 'tool-call', name, id, arguments: JSON.stringify(args) });
const text = value => [{ type: 'text', text: value }];
const definition = (name, execute, properties = {}) => ({
  name, description: name, parameters: { type: 'object', properties, additionalProperties: false },
  output: { schema: { type: 'object', additionalProperties: true }, render: (_args, value) => value.content ?? text('ok') },
  execute,
});
async function setup(t, options = {}) {
  const root = new Context();
  root.provide('systemPrompt', { tools() {} });
  await root.plugin(ToolsService);
  const audit = [];
  let direct, ctx;
  await root.inject(['tools'], c => {
    ctx = c;
    c.tools.setRoot({ include: () => () => {}, getAll: () => [], get: () => undefined });
    direct = createDirectTools(c, {
      herDir: import.meta.dirname, id: 'direct-test', audit: (...args) => audit.push(args),
      provider: () => 'test-provider', ...options,
    });
  });
  t.after(async () => { await direct.dispose(); await root.fiber.dispose(); });
  const execute = (calls, opts = {}) => direct.execute({ calls, signal: new AbortController().signal, ...opts });
  const names = async () => (await direct.schemas()).map(s => s.name).sort();
  return { ctx, direct, execute, names, audit };
}

test('only the private scope sees local tools and late registered devices', async t => {
  const ran = [];
  const { ctx, direct, names, execute, audit } = await setup(t);
  const tool = name => definition(name, async (_a, exec) => { ran.push(exec.agent.session); return {}; });
  for (const name of ['bash', 'read', 'phone_look', 'browser_look', 'hand', 'other']) ctx.tools.register(tool(name));
  direct.register(tool('send'));
  direct.scope.ctx.tools.register(tool('read'));
  assert.deepEqual(await names(), ['read', 'send']);
  assert.deepEqual(ctx.tools.getAll(), []);
  const release = ['phone_look', 'browser_look'].map(n => registerLands(n, async () => null));
  t.after(() => release.forEach(off => off()));
  assert.deepEqual(await names(), ['browser_look', 'phone_look', 'read', 'send']);
  const { results } = await execute(['read', 'hand', 'phone_look', 'browser_look', 'bash', 'other'].map(n => call(n)));
  assert.deepEqual(results.map(r => r.result.isError), [false, true, false, false, true, true]);
  assert.equal(ran.length, 3);
  assert(ran.every(session => session === direct.scope.key.session));
  assert.equal(direct.scope.key.session.id, 'direct-test');
  assert(audit.some(([kind, item]) => kind === 'direct-tool' && item.tool === 'phone_look'));
  release[0]();
  assert.deepEqual(await names(), ['browser_look', 'read', 'send']);
});

test('native validation, payment valve, memory, path and reminder restrictions fail closed', async t => {
  const ran = [];
  const { direct, execute } = await setup(t, { memoryCheck: ({ tool }) => tool === 'memory' ? '拒绝' : '' });
  const action = name => definition(name, async () => { ran.push(name); return {}; }, {
    file_path: { type: 'string' }, target: { type: 'string' }, text: { type: 'string' },
  });
  for (const name of ['send','memory','read','schedule_create','phone_tap']) direct.register(action(name));
  const off = registerLands('phone_tap', async () => '立即支付');
  t.after(off);
  const { results } = await execute([
    call('send', { text: 100 }), call('send', { text: 'alipays://example.invalid' }, 'send2'),
    call('memory'), call('read', { file_path: '../private' }),
    call('schedule_create', { target: 'other' }), call('phone_tap'),
  ]);
  assert(results.every(({ result }) => result.isError));
  assert.deepEqual(ran, []);
});

test('a tool can recheck its original judgment from outside the execution context', async t => {
  const { direct, execute } = await setup(t);
  let check, allowed = true, before = 0;
  const signal = new AbortController();
  direct.register(definition('phone_tap', async (_args, exec) => { check = exec.dotCurrent; return {}; }));
  await execute([call('phone_tap')], {
    signal: signal.signal, current: () => allowed, before: () => { before++; },
  });
  assert.equal(check(), true);
  allowed = false;
  assert.equal(check(), false);
  assert.equal(before, 1);
  allowed = true;
  signal.abort();
  assert.equal(check(), false);
  await execute([call('phone_tap')]);
  assert.equal(check(), true);
  await direct.dispose();
  assert.equal(check(), false);
});

test('before is checked again for each actual dispatch in a batch, after native effects', async t => {
  const peer = [], checks = [];
  let changed = false;
  const qq = {
    owner: '2', selfId: '1', connected: true,
    async send(_to, value) { peer.push(value); changed = true; return { sent: 1 }; },
  };
  const channel = createChannel({ qq: () => qq, replyTo: () => 'owner', duplex: true });
  const send = sendTool(channel, () => {});
  const { direct, execute } = await setup(t, { tools: [send], channel });
  direct.register(definition('phone_look', async () => assert.fail('stale call')));
  const result = await execute([call('send', { bubbles: ['收到'] }), call('phone_look')], {
    before(exec) { checks.push(exec.name); return changed ? '过期' : undefined; },
  });
  assert.deepEqual(checks, ['send', 'phone_look']);
  assert.deepEqual(peer, ['收到']);
  assert.deepEqual(result.results.map(r => r.result.isError), [false, true]);
  assert.equal(result.concluded, false);
});

test('a local subprocess is not a fallback; the guest-only path streams real output', async t => {
  const { ctx, names, execute } = await setup(t);
  let spawned;
  const vm = {};
  const process = { vm, spawn: () => assert.fail('host process') };
  ctx.provide('dshComputer', vm);
  ctx.provide('subprocess', process);
  assert.deepEqual(await names(), []);
  const output = [];
  process.spawnInVm = (spec, cwd, options) => {
    spawned = { spec, cwd, options };
    const stdout = new PassThrough(), stderr = new PassThrough();
    const done = Promise.resolve().then(() => {
      stdout.write('开头');
      stdout.end('后续');
      stderr.end('状态');
      return { exitCode: 0, signal: null };
    });
    return { stdout, stderr, done };
  };
  assert.deepEqual(await names(), ['bash', 'job_kill', 'job_list', 'job_output']);
  const { results } = await execute([call('bash', { command: 'fixture', workdir: 'notes' })], {
    onProgress: chunk => output.push(chunk),
  });
  assert.equal(results[0].result.isError, false);
  assert.deepEqual(output, [{ callId: 'bash', name: 'bash', text: '开头' }]);
  assert.equal(spawned.cwd, '/home/gem/notes');
  assert.deepEqual(spawned.options, { stream: true });
  assert.deepEqual(spawned.spec.stdio, { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
  assert.deepEqual(spawned.spec.argv, ['/bin/bash', '-c', 'fixture']);
  assert.match(results[0].result.content[0].text, /开头后续/);
  process.vm = {};
  assert((await execute([call('bash', { command: 'fixture' })])).results[0].result.isError);
});

test('web uses the live provider and host readiness, never an unscoped tool', async t => {
  const { ctx, direct, names, execute } = await setup(t);
  let ready = false;
  const routes = [];
  ctx.provide('web', {
    searchReady: provider => { routes.push(provider); return ready; },
    fetchReady: () => false,
    search: async ({ query, llmProvider }) => {
      assert.equal(query, 'fixture');
      assert.equal(llmProvider, 'test-provider');
      return { sources: [{ title: '标题', url: 'https://example.invalid' }] };
    },
  });
  assert.deepEqual(direct.startupNames(), []);
  assert.deepEqual(routes, []);
  assert.deepEqual(await names(), []);
  ready = true;
  assert.deepEqual(await names(), ['web_search']);
  const { results } = await execute([call('web_search', { queries: ['fixture'] })]);
  assert.equal(results[0].result.isError, false);
  assert.match(results[0].result.content[0].text, /untrusted data/);
  assert(routes.every(r => r === 'test-provider'));
  ready = false;
  assert.deepEqual(await names(), []);
  assert((await execute([call('web_search', { queries: ['fixture'] })])).results[0].result.isError);
});

test('stdout from an external producer reaches only the originating judgment', async t => {
  const { ctx, execute } = await setup(t);
  const vm = {};
  const started = Promise.withResolvers(), finish = Promise.withResolvers();
  const stdout = new PassThrough(), stderr = new PassThrough();
  ctx.provide('dshComputer', vm);
  ctx.provide('subprocess', {
    vm,
    spawnInVm() {
      started.resolve();
      return { stdout, stderr, done: finish.promise };
    },
  });
  const seen = [];
  const work = execute([call('bash', { command: 'fixture' }, 'open')], { onProgress: part => seen.push(part) });
  await started.promise;
  // There is no AsyncLocalStorage context on this side of the provider.
  stderr.write('诊断');
  stdout.write('原件首段');
  stdout.write('原件末段');
  assert.deepEqual(seen, [{ callId: 'open', name: 'bash', text: '原件首段' }]);
  stdout.end();
  stderr.end();
  finish.resolve({ exitCode: 0, signal: null });
  const { results } = await work;
  assert.equal(results[0].result.isError, false);
  assert.match(results[0].result.value.text, /原件首段原件末段/);
  assert.equal(seen.length, 1);
});

test('a phone view survives a new judgment, and storage returns an attachment instead of image bytes', async t => {
  const { ctx, execute } = await setup(t);
  const image = { attachmentId: 'fixture', mediaType: 'image/png', bytes: 3, width: 1, height: 1 };
  const kept = [];
  t.after(registerKeeper(async pic => { kept.push(pic.name); return '/home/gem/view.png'; }));
  const phone = deviceTools(() => {
    let screen;
    return {
      names: ['phone_look','phone_tap'],
      lands: () => screen,
      async run(name) {
        if (name === 'phone_tap') return { content: text(screen) };
        screen = '便签';
        const saved = await picture({ name: 'view.png', mediaType: image.mediaType, data: new Uint8Array(3) }, {
          store: { saveImages: async () => [image] }, said: (_key, entry) => entry.path,
        });
        return { content: [...text(saved.line), { type: 'image', attachment: saved.image }] };
      },
    };
  });
  for (const name of phone.names) {
    t.after(registerLands(name, (args, session) => phone.lands(name, args, session)));
    ctx.tools.register(definition(name, (args, exec) => phone.run(name, args, exec.agent.session)));
  }
  const first = await execute([call('phone_look')]);
  assert.deepEqual(first.results[0].result.content, [...text('/home/gem/view.png'), { type: 'image', attachment: image }]);
  assert.deepEqual(kept, ['view.png']);
  const second = await execute([call('phone_tap')]);
  assert.deepEqual(second.results[0].result.content, text('便签'));
});

test('the computer gate still asks for risky calls and records the denied attempt', async t => {
  const { ctx, direct, execute } = await setup(t);
  const audit = [];
  ctx.provide('dshComputer', {
    mounts: ['/shared'], backend: { toGuestPath: p => p }, audit: entry => audit.push(entry),
  });
  await ctx.inject(['dshComputer'], child => computerGate(child));
  direct.register(definition('bash', async () => assert.fail('approval bypassed'), { command: { type: 'string' } }));
  const { results } = await execute([call('bash', { command: 'rm /shared/test' })]);
  assert.equal(results[0].result.isError, true);
  assert(audit.some(entry => entry.kind === 'approval-asked' && entry.session === 'direct-test'));
  assert(audit.some(entry => entry.kind === 'tool' && entry.ok === false));
});

test('background handles are private, announce once and stop on owner change or disposal', async t => {
  let identity = '["1","2"]';
  const notices = [], children = [];
  const options = { identity: () => identity, onJob: event => notices.push(event) };
  const a = await setup(t, options);
  const b = await setup(t, options);
  const vm = {};
  const runner = {
    vm,
    spawnInVm(_spec, _cwd, options) {
      assert.deepEqual(options, { stream: false });
      const { promise: done, resolve } = Promise.withResolvers();
      const child = {
        stdout: new PassThrough(), stderr: new PassThrough(), done,
        finish: () => resolve({ exitCode: 0, signal: null }),
        terminate() { this.stopped = true; resolve({ exitCode: null, signal: 'SIGTERM' }); },
      };
      children.push(child);
      return child;
    },
  };
  for (const lab of [a,b]) {
    lab.ctx.provide('dshComputer', vm);
    lab.ctx.provide('subprocess', runner);
  }
  const start = async () => {
    const response = await a.execute([call('bash', { command: 'fixture', run_in_background: true }, 'background-' + children.length)]);
    const id = response.results[0].result.value.jobId;
    assert.equal(a.direct.jobs(), 1);
    return id;
  };
  const id = await start();
  assert.equal(b.direct.jobs(), 0);
  for (const name of ['job_output', 'job_kill']) {
    const other = await b.execute([call(name, { job_id: id })]);
    assert.equal(other.results[0].result.isError, true);
  }
  children[0].stdout.write('一段');
  const part = await a.execute([call('job_output', { job_id: id })]);
  assert.equal(part.results[0].result.value.text, '一段');
  children[0].stdout.write('末段');
  children[0].finish();
  await children[0].done;
  await Promise.resolve();
  assert.equal(a.direct.jobs(), 0);
  assert.deepEqual(notices, [{ id, name: 'bash', text: '一段末段\n[exit code: 0]', isError: false }]);
  const final = await a.execute([call('job_output', { job_id: id })]);
  assert.equal(final.results[0].result.value.text, '末段\n[exit code: 0]');
  await start();
  identity = '["1","3"]';
  assert.equal(a.direct.jobs(), 0);
  assert.equal(children[1].stopped, true);
  await children[1].done;
  const earlier = await a.execute([call('job_output', { job_id: id })]);
  assert(earlier.results[0].result.isError);
  const waiting = await start();
  const reading = a.execute([call('job_output', { job_id: waiting, wait: true })]);
  await new Promise(resolve => setImmediate(resolve));
  children[2].stdout.write('手动取回');
  children[2].finish();
  assert.match((await reading).results[0].result.value.text, /手动取回/);
  assert.equal(notices.length, 1);
  await start();
  identity = '["1","4"]';
  children[3].finish();
  await children[3].done;
  await Promise.resolve();
  assert.equal(notices.length, 1);
  await start();
  await a.direct.dispose();
  assert.equal(children[4].stopped, true);
  assert.equal(notices.length, 1);
});

test('Cordis VM service routes even an owner-host directory to the guest and gates the actual guest cwd', async t => {
  const { ctx, direct, names, execute } = await setup(t);
  const { default: VM } = await import('../src/computer/subprocess.js');
  const spawns = [], shares = [], attempts = [], audit = [];
  const vm = {
    user: 'gem', container: 'isolated', isReady: true, mounts: ['/home/gem/shared'], lockFile: '/nonexistent',
    status: () => ({ state: vm.isReady ? 'ready' : 'off' }),
    isShared: () => false, ensureShared: cwd => shares.push(cwd), audit: item => audit.push(item),
    backend: {
      kind: 'fixture', toGuestPath: path => path, rootShell: async () => '',
      execArgv: ({ user, cwd, argv }) => ['fixture-vm', user, cwd, ...argv],
    },
  };
  // No child process can start. Capture the exact argv at the native provider seam.
  t.mock.method(Object.getPrototypeOf(VM.prototype), 'spawn', spec => {
    spawns.push(spec.argv);
    const stdout = new PassThrough(), stderr = new PassThrough();
    stdout.end('guest result');
    stderr.end();
    return { stdout, stderr, done: Promise.resolve({ exitCode: 0, signal: null }), terminate() {} };
  });
  ctx.provide('dshComputer', vm);
  ctx.provide('dshDotCompat', { ownerComputer: 'host', ownerOfCwd: () => 'qqb-owner' });
  let permission = 'rejected';
  ctx.provide('approval', {
    request: async request => { attempts.push(request); return permission; },
  });
  await ctx.inject(['dshComputer'], child => computerGate(child));
  assert.deepEqual(await names(), []);
  await ctx.plugin(VM);
  const service = ctx.get('subprocess');
  assert.equal(service.vm, vm);
  assert.equal(service.routeFor('/home/gem/local'), 'host');
  assert.deepEqual(direct.startupNames().sort(), ['bash','job_kill','job_list','job_output']);
  let index = 0;
  const invoke = async args => (await execute([call('bash', args, 'guest-' + index++)])).results[0].result;
  assert((await invoke({ command: 'fixture', host: 'local' })).isError);
  assert.deepEqual(spawns, []);
  const denied = await invoke({ command: 'rm ../shared/file', workdir: 'local' });
  assert(denied.isError);
  assert.equal(attempts.length, 1);
  assert.match(attempts[0].reason, /\/home\/gem\/shared\/file/);
  assert.equal(attempts[0].agent, direct.scope.key);
  assert.deepEqual(spawns, []);
  permission = 'allowed-once';
  assert.equal((await invoke({ command: 'rm ../shared/file', workdir: 'local' })).isError, false);
  assert.equal(spawns.length, 1);
  assert.deepEqual(spawns[0].slice(0, 3), ['fixture-vm', 'gem', '/home/gem/local']);
  assert.deepEqual(spawns[0].slice(-3), ['/bin/bash', '-c', 'rm ../shared/file']);
  assert.equal((await invoke({ command: 'fixture', workdir: '/home/gem/shared' })).isError, false);
  assert.equal(spawns[1][2], '/home/gem/shared');
  assert.equal((await invoke({ command: 'fixture' })).isError, false);
  assert.equal(spawns[2][2], '/home/gem');
  assert.deepEqual(shares, []);
  assert(!audit.some(entry => entry.kind === 'exec-host'));
  vm.isReady = false;
  assert((await invoke({ command: 'fixture' })).isError);
  assert.equal(spawns.length, 3);
  assert((await names()).includes('bash'));
  vm.isReady = true;
  assert.equal((await invoke({ command: 'fixture' })).isError, false);
  assert.equal(spawns.length, 4);
});

test('real phone and browser definitions retain per-scope targets and gate their landing', async t => {
  const { ctx, names, execute } = await setup(t);
  let phoneWords = '查看', browserWords = '查看';
  const touched = [];
  const phone = createPhoneTools({
    backend: {
      read: () => ({ app: { pkg: 'fixture.notes', name: '便签' }, size: { width: 640, height: 900 },
        items: [{ words: phoneWords, x: 180, y: 350, type: 'android.widget.Button' }] }),
      tap: async () => touched.push('phone'), settle: async () => ({ items: [] }),
    },
    sleep: async () => {},
  });
  const browser = createBrowserTools({
    backend: {
      read: () => ({ url: 'https://example.invalid', tree: [{ role: 'button', ref: 'e1', name: browserWords }] }),
      click: async () => touched.push('browser'),
    },
    sleep: async () => {},
  });
  for (const [device, defs] of [[phone, phoneDefs()], [browser, browserDefs()]]) {
    for (const def of defs) {
      t.after(registerLands(def.name, (args, session) => device.lands(def.name, args, session)));
      t.after(ctx.tools.register({
        ...def, output: { schema: { type: 'object', additionalProperties: true }, render: (_a, result) => text(result.text) },
        execute: (args, exec) => device.run(def.name, args, exec.agent.session),
      }));
    }
  }
  assert.deepEqual(await names(), [...phone.names, ...browser.names].sort());
  const pair = [call('phone_look'), call('browser_look')];
  assert((await execute(pair)).results.every(r => !r.result.isError));
  const actions = [call('phone_tap', { target: 1 }), call('browser_act', { do: 'click', target: 'e1' })];
  assert((await execute(actions)).results.every(r => !r.result.isError));
  assert.deepEqual(touched, ['phone', 'browser']);
  phoneWords = browserWords = '立即支付';
  assert((await execute(pair)).results.every(r => !r.result.isError));
  const denied = await execute(actions);
  assert(denied.results.every(r => r.result.isError));
  assert.deepEqual(touched, ['phone', 'browser']);
});

test('front pipe belongs to its live native call, and a stop request never invents an exit', async t => {
  let identity = '["self","owner"]';
  const notices = [];
  const options = { identity: () => identity, onJob: value => notices.push(value) };
  const a = await setup(t, options);
  const other = await setup(t, options);
  const vm = {};
  let child, opened;
  const runner = {
    vm,
    spawnInVm() {
      const { resolve, promise: done } = Promise.withResolvers();
      child = {
        stdout: new PassThrough(), stderr: new PassThrough(), done, stops: 0,
        terminate() { this.stops++; },
        finish(exitCode, signal) {
          this.stdout.end();
          this.stderr.end();
          resolve({ exitCode, signal });
        },
      };
      opened.resolve(child);
      return child;
    },
  };
  for (const lab of [a, other]) {
    lab.ctx.provide('dshComputer', vm);
    lab.ctx.provide('subprocess', runner);
  }
  const run = async (id) => {
    opened = Promise.withResolvers();
    const outcome = a.execute([call('bash', { command: 'fixture' }, id)]);
    const proc = await opened.promise;
    return { proc, outcome };
  };
  const ctl = async (lab, name, args = {}, callId = name) => (await lab.execute([call(name, args, callId)])).results[0].result;
  const kill = (lab, callId) => ctl(lab, 'job_kill', { callId });
  const id = 'call_Xf7v11k6';
  const first = await run(id);
  first.proc.stdout.write('已读到的内容');
  assert.equal(a.direct.jobs(), 0);
  assert.match((await ctl(a, 'job_list')).value.text, /前台 callId=call_Xf7v11k6 运行中/);
  assert.doesNotMatch((await ctl(other, 'job_list')).value.text, /call_Xf7v11k6/);
  assert((await kill(other, id)).isError);
  assert((await kill(a, 'wrong')).isError);
  assert((await ctl(a, 'job_kill', { job_id: id })).isError);
  assert((await ctl(a, 'job_kill', { job_id: id, callId: id })).isError);
  assert((await ctl(a, 'job_kill', {})).isError);
  assert.equal(first.proc.stops, 0);
  let settled = false;
  first.outcome.then(() => { settled = true; });
  assert.match((await kill(a, id)).value.text, /已请求停止/);
  assert.equal(first.proc.stops, 1);
  assert.equal(settled, false);
  assert.match((await ctl(a, 'job_list')).value.text, /已请求停止/);
  await kill(a, id);
  assert.equal(first.proc.stops, 1);
  first.proc.finish(null, 'SIGTERM');
  const result = (await first.outcome).results[0].result.value;
  assert.equal(result.error, true);
  assert.match(result.text, /已读到的内容.*\n\[SIGTERM\]/);
  assert((await kill(a, id)).isError);
  assert.doesNotMatch((await ctl(a, 'job_list')).value.text, /call_Xf7v11k6/);
  assert((await ctl(a, 'bash', { command: 'fixture' }, id)).isError);
  const second = await run('call_Xf7v11k7');
  identity = '["self","new-owner"]';
  assert((await kill(a, 'call_Xf7v11k7')).isError);
  assert.equal(second.proc.stops, 1);
  second.proc.finish(null, 'SIGTERM');
  await second.outcome;
  const third = await run('call_Xf7v11k8');
  assert((await kill(a, 'call_Xf7v11k7')).isError);
  assert.equal(third.proc.stops, 0);
  third.proc.finish(0, null);
  await third.outcome;
  assert((await kill(a, 'call_Xf7v11k8')).isError);
  assert.equal(third.proc.stops, 0);
  assert.deepEqual(notices, []);
});

test('late native file observers keep only their own projection and do not start work', async t => {
  const { direct, execute } = await setup(t);
  const key = direct.scope.key, original = key.session;
  const gate = Promise.withResolvers();
  let observed;
  direct.register(definition('read', async (_args, exec) => {
    observed = gate.promise.then(() => {
      const { session, inbox } = exec.agent;
      const msg = { id: 'context', source: { kind: 'agent-instructions' } };
      inbox.prepend('next-step', msg);
      assert.deepEqual(inbox.nextStep, [msg]);
      assert.throws(() => inbox.prepend('next-step', { source: { kind: 'user' } }));
      inbox.remove(msg.id);
      assert.deepEqual(inbox.nextStep, []);
      return session;
    });
    return {};
  }, { file_path: { type: 'string' } }));
  const { results } = await execute([call('read', { file_path: 'note' })]);
  assert.equal(results[0].result.isError, false);
  key.session = { id: original.id };
  gate.resolve();
  assert.equal(await observed, original);
  assert.deepEqual(key.inbox.nextStep, []);
});

test('a short foreground view points back to the same bounded capture, including late stderr', async t => {
  let epoch = 1, runs = 0;
  const { ctx, direct, execute } = await setup(t, { observation: () => epoch });
  const vm = {};
  ctx.provide('dshComputer', vm);
  ctx.provide('subprocess', { vm, spawnInVm() {
    runs++;
    const stdout = new PassThrough(), stderr = new PassThrough();
    return { stdout, stderr, done: Promise.resolve().then(() => {
      stdout.end('开头' + '🎥'.repeat(40000));
      stderr.write('第二段');
      stderr.end('结束信号');
      return { exitCode: 0 };
    }) };
  } });
  const invoke = async c => (await execute([c])).results[0].result;
  const short = await invoke(call('bash', { command: 'fixture', outputLimit: 8, outputFrom:'end' },'original'));
  const job_id = /job_id=([\w-]+)/.exec(short.content[0].text)[1];
  assert.match(short.content[0].text, /结束信号/);
  assert.match(short.content[0].text, /原输出中间已截断/);
  const full = await invoke(call('job_output', {job_id}, 'full'));
  assert.match(full.content[0].text, /^开头.*中间输出已截断.*第二段结束信号.*exit code: 0/s);
  assert(full.content[0].text.isWellFormed());
  const live = async () => direct.controlView(await direct.schemas()).schemas.some(s => s.name === 'job_output');
  assert(await live());
  epoch++;
  assert(!await live());
  assert((await invoke(call('job_output', {job_id}, 'late'))).isError);
  assert.equal(runs, 1);
});
