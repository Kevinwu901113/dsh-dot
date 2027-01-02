import test from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserTools, toolDefs } from '../src/computer/browser.js';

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
