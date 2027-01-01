import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createUserMessage, createToolResultMessage } from '@deepseek-ai/dsh-llm';
import { createDirectHistory, projectHistory } from '../src/trunk/direct-history.js';
import { Context } from '@deepseek-ai/cordis';
import { ToolsService, validateJsonSchemaValue } from '@deepseek-ai/dsh-tools';
import { toolDefs as phoneDefs } from '../src/phone/tools.js';
import { toolDefs as browserDefs } from '../src/computer/browser.js';
import { createDirectTools } from '../src/trunk/direct-tools.js';
import { configure } from '../src/prompts.js';

configure({ home: import.meta.dirname });
const definitions = [...phoneDefs(), ...browserDefs()];

const peer = { self: '1', owner: 'user:2' };
const input = (source = {}) => ({ arrival: createUserMessage({
  source: { kind: 'dsh-dot', form: 'trunk-message', self: peer.self, place: peer.owner, replyTo: peer.owner, ...source },
  content: [{ type: 'text', text: '等一下' }],
}) });
const call = (id, name, args) => ({ type: 'tool-call', id, name, arguments: JSON.stringify(args) });
const finish = (action, isError = false) => createToolResultMessage({
  callId: action.id, content: [{ type: 'text', text: '实际返回' }], isError,
});
const project = (rows, stages = new Map()) => projectHistory(rows, undefined, new Map(), stages, peer);
const pending = messages => messages.flatMap(m => m.role === 'assistant' && m.content[0].type === 'text'
  ? JSON.parse(m.content[0].text).pending ?? [] : []);
const running = action => {
  const def = definitions.find(d => d.name === action.name);
  const args = JSON.parse(action.arguments);
  const valid = def && !validateJsonSchemaValue(def.parameters, args, '').length;
  const pending = valid && def.dotPending?.(args);
  return new Map([[action.id, { phase: 'executing', pending }]]);
};
const interrupted = (action, stages = running(action)) =>
  pending(project([input(), { actions: [action] }, input()], stages))[0];

test('a private interruption preserves the actual address of a running phone or browser action', () => {
  for (const [name, args] of [
    ['phone_tap', { target: '[2]' }], ['phone_tap', { target: 2, twice: true }],
    ['phone_tap', { target: [100, 200], hold: 1 }], ['phone_look', { zoom: '(100,200)' }],
    ['phone_swipe', { direction: 'up', on: '[3]' }],
    ['phone_key', { key: 'home' }], ['browser_act', { do: 'click', target: 'e12' }],
    ['browser_act', { do: 'hover', target: 'f2e3' }], ['browser_open', { tab: 2 }],
    ['browser_open', { url: 'reload' }],
  ]) {
    const action = call('a', name, args);
    assert.deepEqual(interrupted(action), { id: 'a', name, arguments: action.arguments, phase: 'executing' });
  }
});

test('only typed device identifiers are projected, including when an argument contains other data', () => {
  const secret = 'private-body';
  for (const [name, args] of [
    ['phone_tap', { target: '2' }], ['phone_tap', { target: '「[2]」' }],
    ['phone_tap', { target: '[2]' + secret }], ['phone_tap', { target: [1, secret] }],
    ['phone_type', { into: 2, text: secret }], ['phone_wait', { appear: secret }],
    ['phone_open', { app: secret }], ['phone_open', { link: 'https://example.test/' + secret }],
    ['phone_swipe', { direction: 'down', until: secret }],
    ['browser_open', { url: 'https://example.test/?key=' + secret }],
    ['browser_look', { find: secret }], ['browser_act', { do: 'click', target: 'e12' + secret }],
    ['browser_act', { do: 'type', target: 'e5', text: secret, account: secret }],
    ['browser_act', { do: 'upload', target: 'f2e3', files: [secret] }],
    ['browser_act', { do: 'press', text: secret }], ['browser_act', { do: secret, target: 'e7' }],
    ['phone_key', { key: ['home'] }], ['phone_tap', { target: 2, text: secret }],
    ['send', { bubbles: [secret] }], ['write', { content: secret }],
  ]) {
    const detail = interrupted(call('a', name, args));
    assert(!JSON.stringify(detail).includes(secret));
    if (args.target === '2' || args.target === '「[2]」' || name === 'phone_key') {
      assert.deepEqual(detail, ['a', name, 'executing']);
    }
  }
  for (const raw of ['{', 'null', JSON.stringify({ target: 2, text: secret.repeat(60) })]) {
    const action = { ...call('a', 'phone_tap', {}), arguments: raw };
    assert.deepEqual(interrupted(action, new Map([['a', { phase: 'executing' }]])), ['a', 'phone_tap', 'executing']);
  }
});

test('a crossed private action is scoped to one uninterrupted owner exchange and an actual execution stage', () => {
  const a = call('a', 'phone_tap', { target: '[2]' });
  for (const other of [
    input({ self: '3' }), input({ place: 'user:3' }), input({ replyTo: 'user:3' }),
    input({ place: 'group:3', replyTo: 'group:3' }), input({ idle: { at: 1 } }),
  ]) {
    for (const rows of [
      [other, { actions: [a] }, input()], [input(), { actions: [a] }, other, input()],
      [input(), { actions: [a] }, input(), other, input()],
    ]) assert.deepEqual(pending(project(rows, running(a))), [['a', 'phone_tap', 'executing']]);
  }
  for (const phase of ['admitted', 'revoked']) {
    assert.deepEqual(interrupted(a, new Map([[a.id, { phase }]])), ['a', 'phone_tap', phase]);
  }
  assert.deepEqual(interrupted(a, new Map()), ['a', 'phone_tap']);
  assert.deepEqual(pending(project([input(), { actions: [a] }], running(a))), [['a', 'phone_tap', 'executing']]);
});

test('overlapping actions retain their own references, even when the browser returns first and the phone fails', () => {
  const a = call('a', 'phone_tap', { target: '[2]' });
  const b = call('b', 'browser_act', { do: 'click', target: 'e12' });
  const rows = [input(), { actions: [a] }, { actions: [b] }, input(), input()];
  const stages = new Map([...running(a), ...running(b)]);
  const active = project(rows, stages);
  assert.deepEqual(pending(active).map(p => p.arguments), [a.arguments, b.arguments]);
  assert.equal(active.some(m => m.role === 'tool'), false);
  rows.push({ returns: [finish(b)], units: [] });
  const first = project(rows, running(a));
  assert.deepEqual(pending(first).map(p => p.arguments), [a.arguments, undefined]);
  assert.deepEqual(first.filter(m => m.role === 'tool').map(m => m.toolCallId), ['b']);
  rows.push({ returns: [finish(a, true)], units: [] });
  const done = project(rows);
  assert.deepEqual(pending(done)[0], ['a', 'phone_tap']);
  assert.deepEqual(pending(done)[1], ['b', 'browser_act']);
  assert.deepEqual(done.filter(m => m.role === 'tool').map(m => [m.toolCallId, m.isError]),
    [['b', false], ['a', true]]);
});

test('a single pending reference cannot be inferred for a batch or an unstarted sibling', () => {
  const a = call('a', 'phone_tap', { target: '[2]' });
  const b = call('b', 'browser_act', { do: 'click', target: 'e12' });
  const draft = call('c', 'send', { bubbles: ['private-body'] });
  const rows = [input(), { actions: [a, b, draft] }, input()];
  const stages = new Map([...running(a), ['b', { phase: 'revoked' }], ['c', { phase: 'admitted' }]]);
  const before = project(rows, stages);
  assert.deepEqual(pending(before)[0], ['a', 'phone_tap', 'executing']);
  assert.deepEqual(pending(before).slice(1), [['b', 'browser_act', 'revoked'], ['c', 'send', 'admitted']]);
  stages.set('b', { phase: 'settled', result: finish(b, true) });
  const partial = project(rows, stages);
  assert.equal(partial[1].content[0].arguments, '{}');
  assert.equal(partial[1].content[2].arguments, '{}');
  assert(!JSON.stringify(partial).includes('private-body'));
  rows.push({ returns: [finish(a), finish(b, true), finish(draft, true)], units: [] });
  assert.deepEqual(pending(project(rows)), [['a', 'phone_tap'], ['b', 'browser_act'], ['c', 'send']]);
});

test('reopening the actual history cannot present an interrupted device as live', t => {
  const dir = mkdtempSync(join(tmpdir(), 'dot-device-history-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'history.json');
  const history = createDirectHistory(file);
  history.isolate(peer.self, peer.owner);
  const a = call('a', 'browser_act', { do: 'click', target: 'e123456789012' });
  for (const row of [input(), { actions: [a] }, input()]) history.append(row);
  assert.equal(pending(project(history.read(), running(a)))[0].arguments, a.arguments);
  const reopened = createDirectHistory(file);
  const view = project(reopened.read());
  assert.deepEqual(pending(view), [['a', 'browser_act']]);
  assert(!JSON.stringify(view).includes('e123456789012'));
});

test('the real tool pipeline passes an address only while the action is executing', async t => {
  const root = new Context();
  root.provide('systemPrompt', { tools() {} });
  await root.plugin(ToolsService);
  let direct;
  await root.inject(['tools'], ctx => {
    ctx.tools.setRoot({ include: () => () => {}, getAll: () => [], get: () => undefined });
    direct = createDirectTools(ctx, { herDir: import.meta.dirname, id: 'private-device-test', audit() {}, provider: () => 'test' });
  });
  t.after(async () => { await direct.dispose(); await root.fiber.dispose(); });
  const stages = new Map();
  const seen = [];
  const execute = action => direct.execute({
    calls: [action], signal: new AbortController().signal,
    onStage: (id, phase, result, pending) => stages.set(id, { phase, result, pending }),
  });
  for (const [name, args, expected] of [
    ['phone_tap', { target: '[2]' }, { target: '[2]' }],
    ['browser_act', { do: 'click', target: 'e12' }, { do: 'click', target: 'e12' }],
    ['browser_act', { do: 'type', target: 'e5', text: 'private-body' }, { do: 'type', target: 'e5' }],
    ['browser_open', { url: 'https://example.test/?key=private-body' }, undefined],
    ['phone_type', { text: 'private-body', into: 2 }, undefined],
  ]) {
    const action = call('run-' + seen.length, name, args);
    const def = definitions.find(d => d.name === name);
    const off = direct.register({
      ...def,
      output: { schema: { type: 'object', additionalProperties: true }, render: () => [{ type: 'text', text: '实际返回' }] },
      async execute() {
        seen.push(interrupted(action, stages));
        return {};
      },
    });
    const { results } = await execute(action);
    assert.equal(results[0].result.isError, false);
    assert.deepEqual(seen.at(-1), expected
      ? { id: action.id, name, arguments: JSON.stringify(expected), phase: 'executing' }
      : [action.id, name, 'executing']);
    assert.equal(stages.get(action.id).pending, undefined);
    const after = project([input(), { actions: [action] }, input()], stages);
    assert.deepEqual(pending(after), []);
    assert.deepEqual(JSON.parse(after[2].content[0].text), { state: 'returned', text: '实际返回' });
    assert(!JSON.stringify(seen).includes('private-body'));
    off();
  }
  assert.equal(seen.length, 5);
});

test('private phone and browser addresses cannot displace a pending terminal', () => {
  const shell = call('t', 'bash', { command: 'cat notice' });
  const phone = call('p', 'phone_tap', { target: 2 });
  const web = call('b', 'browser_act', { do: 'click', target: 'e12' });
  const rows = [input(), ...[shell, phone, web].map(a => ({ actions: [a] })), input()];
  const stages = new Map([[shell.id, { phase: 'executing' }], ...running(phone), ...running(web)]);
  assert.deepEqual(pending(project(rows, stages)).map(p => p.arguments), [shell, phone, web].map(a => a.arguments));
  const withoutPeer = projectHistory(rows, undefined, new Map(), stages);
  assert(pending(withoutPeer).every(item => Array.isArray(item)));
});

test('a desktop interruption preserves the same verified device reference as a private QQ input', () => {
  const desk = () => input({ place: 'dsh', replyTo: 'owner' });
  const a = call('a', 'phone_tap', { target: '[2]' });
  const b = call('b', 'browser_act', { do: 'click', target: 'e12' });
  for (const [first, second] of [[desk(), desk()], [desk(), input()], [input(), desk()]]) {
    for (const device of [a, b]) {
      const view = project([first, { actions: [device] }, second], running(device));
      assert.deepEqual(pending(view)[0], { id: device.id, name: device.name, arguments: device.arguments, phase: 'executing' });
      assert.equal(view.filter(m => m.role === 'tool').length, 0);
    }
  }
  for (const other of [input({ place: 'dsh', replyTo: 'user:3' }), input({ place: 'dsh', self: '8', replyTo: 'owner' })]) {
    const view = project([desk(), { actions: [a] }, other], running(a));
    assert.deepEqual(pending(view)[0], ['a', 'phone_tap', 'executing']);
  }
});

test('an interrupted desktop command cannot expose credential material in a pending summary', () => {
  const desk = () => input({ place: 'dsh', replyTo: 'owner' });
  const action = call('a', 'bash', { command: 'printf password=private-body' });
  const stages = new Map([['a', { phase: 'executing' }]]);
  const view = project([desk(), { actions: [action] }, desk()], stages);
  assert.deepEqual(pending(view)[0], ['a', 'bash', 'executing']);
  assert.doesNotMatch(JSON.stringify(view), /private-body/);
});

test('only the current private foreground window can project an uncompleted shell call', () => {
  const user = input();
  const owner = { ...peer, privateAccess: true, material: { id: user.arrival.id } };
  const action = call('fg', 'bash', { command: 'bash check.sh' });
  const rows = [user, { actions: [action] }];
  const live = new Map([[action.id, { phase: 'executing' }]]);
  const view = (records, scope, stages, foreground) =>
    projectHistory(records, undefined, new Map(), stages, scope, foreground);
  const long = call('fg', 'bash', { command: 'echo ok # ' + 'safe '.repeat(130) });
  const longer = view([user, { actions: [long] }], owner, live, { ...long });
  assert.deepEqual(longer.at(-2).content, [long]);
  assert.equal(longer.at(-1).toolCallId, long.id);
  const projected = view(rows, owner, live, { ...action });
  assert.deepEqual(projected.at(-2).content, [action]);
  assert.equal(projected.at(-1).toolCallId, action.id);
  assert.deepEqual(JSON.parse(projected.at(-1).content[0].text), { state: 'pending' });
  for (const messages of [
    view(rows, owner, live),
    view(rows, owner, new Map(), action),
    view(rows, owner, new Map([[action.id, { phase: 'admitted' }]]), action),
    view(rows, owner, live, { ...action, id: 'other' }),
    view(rows, owner, live, call('fg', 'bash', { command: 'bash other.sh' })),
    view(rows, { ...owner, privateAccess: false }, live, action),
    view(rows, { ...owner, shared: { place: 'group:3' } }, live, action),
    view(rows, { ...owner, owner: 'user:3' }, live, action),
    view(rows, { ...owner, self: '7' }, live, action),
    view(rows, { ...owner, material: { id: 'changed' } }, live, action),
    view([user, { actions: [action], sensitive: [action.id] }], owner, live, action),
  ]) {
    assert.equal(messages.some(m => m.toolCallId === action.id), false);
    assert.doesNotMatch(JSON.stringify(messages), /check\.sh/);
  }
  for (const args of [
    { command: 'printf password=private-body' },
    { command: 'cat .ssh/private-body' },
    { command: 'bash check.sh', workdir: 'private-body/api-key' },
    { command: 'bash check.sh', run_in_background: true },
  ]) {
    const callWithArgs = call('fg', 'bash', args);
    const messages = view([user, { actions: [callWithArgs] }], owner, live, callWithArgs);
    assert.equal(messages.some(m => m.toolCallId === action.id), false);
    assert.doesNotMatch(JSON.stringify(messages), /private-body|check\.sh/);
  }
});
