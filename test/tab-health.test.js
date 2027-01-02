import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createBrowserTools, toolDefs } from '../src/computer/browser.js';
import { createCdpBrowser } from '../src/computer/browser-cdp.js';

function snapshot(rows, epoch = 'internal-browser') {
  const targets = new Map(rows);
  const counts = { total: targets.size, responding: 0, crashed: 0, unknown: 0 };
  for (const state of targets.values()) counts[state]++;
  return Object.defineProperties(counts, { targets: { value: targets }, epoch: { value: epoch } });
}

function fixture() {
  const exec = { dotSamples: new Map(), dotPrivate: () => true };
  let reads = 0;
  const backend = {
    read() { reads++; throw Error(); },
    picture() { reads++; throw Error(); },
  };
  const kit = createBrowserTools({ backend });
  async function inspect(data, extra = {}, legacy = false) {
    backend.health = async () => data;
    const result = legacy
      ? await kit.run('browser_look', { view: 'tab_health' }, {}, { ...exec, ...extra })
      : await kit.run('browser_health', {}, {}, { ...exec, ...extra });
    assert.equal(reads, 0);
    assert.equal(result.error, undefined);
    assert.doesNotMatch(result.text, /internal-/);
    return JSON.parse(result.text);
  }
  return { exec, backend, kit, inspect };
}

test('tab health is an independent read with no page, picture or action arguments', async () => {
  const { kit, backend } = fixture();
  const tool = toolDefs().find(t => t.name === 'browser_health');
  assert.ok(kit.names.includes(tool.name));
  assert.deepEqual(tool.parameters.properties, {});
  assert.equal(tool.parameters.additionalProperties, false);
  assert.equal(await kit.lands(tool.name, {}), null);
  backend.health = async () => { throw Error('internal-endpoint'); };
  const failure = await kit.run(tool.name, { image: true });
  assert.equal(failure.error, true);
  assert.doesNotMatch(failure.text, /internal-/);
});

test('same totals can hide opposite transitions, while a new target is never a recovery', async () => {
  const { inspect } = fixture();
  const first = await inspect(snapshot([['internal-a','crashed'], ['internal-b','responding'],
    ['internal-c','unknown'], ['internal-d','crashed'], ['internal-e','responding']]));
  assert.equal(first.changes, null);
  const [a, d] = first.tabRefs.crashed;
  const [b, e] = first.tabRefs.responding;
  const second = await inspect(snapshot([['internal-e','responding'], ['internal-f','crashed'],
    ['internal-c','unknown'], ['internal-b','crashed'], ['internal-a','responding']]), {}, true);
  assert.deepEqual(first.tabs, second.tabs);
  assert.deepEqual(second.tabRefs.responding, [e, a]);
  assert.deepEqual(second.changes, { since: first.at, same: 1, added: [second.tabRefs.crashed[0]],
    missing: [d], uncertain: first.tabRefs.unknown, crashedToResponding: [a], respondingToCrashed: [b] });
  const third = await inspect(snapshot([['internal-d','responding'], ['internal-f','unknown'],
    ['internal-c','responding']]));
  assert.notEqual(third.tabRefs.responding[0], d);
  assert.equal(third.changes.uncertain.length, 2);
  assert.deepEqual(third.changes.crashedToResponding, []);
  assert.equal(third.changes.added.length, 1);
});

test('browser changes, empty inventories and missing browser identity do not invent continuity', async () => {
  const { inspect } = fixture();
  const page = [['internal-tab','crashed']];
  const a = await inspect(snapshot(page));
  const b = await inspect(snapshot(page, 'internal-new'));
  assert.notDeepEqual(b.tabRefs, a.tabRefs);
  assert.equal(b.changes, null);
  assert.deepEqual((await inspect(snapshot([], 'internal-new'))).changes.missing, b.tabRefs.crashed);
  assert.deepEqual(Object.keys(await inspect(snapshot(page, null))), ['tabs']);
  assert.equal((await inspect(snapshot(page, 'internal-new'))).changes, null);
});

test('only the private observer receives the comparison and may advance it', async () => {
  const { inspect, kit, exec } = fixture();
  const a = snapshot([['internal-a','crashed']]);
  const b = snapshot([['internal-a','responding']]);
  const first = await inspect(a);
  assert.deepEqual(Object.keys(await inspect(b, { dotPrivate: () => false })), ['tabs']);
  assert.equal((await inspect(b, { dotSamples: new Map() })).changes, null);
  let current = true;
  const pending = kit.run('browser_health', {}, {}, { ...exec, dotCurrent: () => current });
  current = false;
  assert.equal((await pending).error, true);
  assert.deepEqual((await inspect(b)).changes.crashedToResponding, first.tabRefs.crashed);
});

test('a late probe does not replace evidence that completed while it was in flight', async () => {
  const { inspect, kit, exec, backend } = fixture();
  const page = snapshot([['internal-a','responding']]);
  const crashed = snapshot([['internal-a','crashed']]);
  const deferred = Promise.withResolvers();
  backend.health = () => deferred.promise;
  const pending = kit.run('browser_health', {}, {}, exec);
  const last = await inspect(crashed);
  deferred.resolve(page);
  assert.deepEqual(Object.keys(JSON.parse((await pending).text)), ['tabs']);
  assert.deepEqual((await inspect(page)).changes.crashedToResponding, last.tabRefs.crashed);
});

function protocol(states) {
  const sent = [];
  const socket = new EventEmitter();
  socket.readyState = 1;
  socket.terminate = () => {};
  socket.send = raw => {
    const { method, id, params, sessionId } = JSON.parse(raw);
    sent.push(method);
    const reply = result => socket.emit('message', JSON.stringify({ id, sessionId, result }));
    if (method === 'Target.getTargets') {
      reply({ targetInfos: states.map((_, i) => ({ type: 'page', targetId: `internal-${i}` })) });
    } else if (method === 'Target.attachToTarget') {
      reply({ sessionId: params.targetId });
    } else if (method === 'Inspector.enable') {
      reply({});
    } else if (method === 'Runtime.getIsolateId') {
      const state = states[Number(sessionId.split('-')[1])];
      if (state === 'crashed') socket.emit('message', JSON.stringify({ method: 'Inspector.targetCrashed', sessionId }));
      else reply(state === 'responding' ? { id: 'internal-isolate' } : {});
    }
  };
  const backend = createCdpBrowser({
    endpoint: async () => ({ url: 'ws://localhost/devtools/browser/28986f99-b9aa-4061-b7f7-3e0c67f552a1' }),
    connectSocket: async () => socket,
  });
  return { backend, sent };
}

test('only verified private observations identify the actual CDP methods, without further probes', async () => {
  const states = ['responding', 'crashed', 'unknown'];
  const { backend, sent } = protocol(states);
  const kit = createBrowserTools({ backend });
  const exec = { dotSamples: new Map(), dotPrivate: () => true };
  const inspect = async extra => {
    const result = await kit.run('browser_health', {}, {}, { ...exec, ...extra });
    assert.doesNotMatch(result.text, /internal-|28986f99/);
    return JSON.parse(result.text);
  };
  const first = await inspect();
  assert.deepEqual(first.sources, { responding: 'Runtime.getIsolateId', crashed: 'Inspector.targetCrashed' });
  assert.deepEqual(sent, ['Target.getTargets', ...states.flatMap(() =>
    ['Target.attachToTarget', 'Inspector.enable', 'Runtime.getIsolateId'])]);
  assert.deepEqual(Object.keys(await inspect({ dotPrivate: () => false })), ['tabs']);
  assert.deepEqual(Object.keys(await inspect({ dotSamples: undefined })), ['tabs']);
  states.splice(0, 3, 'unknown', 'unknown', 'unknown');
  const second = await inspect();
  assert.equal(second.sources, undefined);
  assert.equal(second.changes.uncertain.length, 3);
  states[1] = 'responding';
  const third = await inspect();
  assert.deepEqual(third.sources, { responding: 'Runtime.getIsolateId' });
  assert.deepEqual(third.changes.crashedToResponding, []);
});

test('lookalike backends and copied or altered observations cannot introduce source claims', async () => {
  const { inspect } = fixture();
  const fake = snapshot([['internal-a', 'crashed']]);
  fake.sources = { crashed: 'Inspector.targetCrashed' };
  assert.equal((await inspect(fake)).sources, undefined);
  const { backend } = protocol(['crashed']);
  const real = await backend.health();
  assert.equal((await inspect(real)).sources, undefined);
  const copied = Object.defineProperties({}, Object.getOwnPropertyDescriptors(real));
  assert.equal((await inspect(copied)).sources, undefined);
  real.targets.clear();
  real.targets.set('internal-other', 'crashed');
  backend.health = async () => real;
  const result = await createBrowserTools({ backend }).run('browser_health', {}, {}, {
    dotSamples: new Map(), dotPrivate: () => true,
  });
  assert.equal(JSON.parse(result.text).sources, undefined);
});
