import test from 'node:test';
import assert from 'node:assert/strict';
import { effortFor } from '../src/effort.js';
import { validatePatch } from '../src/settings-schema.js';

test('effortFor: the effort asked for when the model offers it; otherwise, or when nothing is asked, the model selector\'s', async () => {
  const asked = [];
  const llm = { resolveCallConfig: async (c) => { asked.push(`${c.model}:${c.reasoningEffort}`); if (c.model === 'plain' || c.reasoningEffort === 'medium') throw Object.assign(new Error('unsupported'), { code: 'UNSUPPORTED_REASONING_EFFORT' }); if (c.model === 'flaky') throw Object.assign(new Error('no adapter'), { code: 'NO_ADAPTER' }); return c; } };
  const ctx = { llm };
  const effort = async (...a) => (await effortFor(...a)).effort;
  // the selector says off: what is asked for still goes
  assert.equal(await effort(ctx, { provider: 'we', model: 'm', reasoningEffort: 'off' }, 'high'), 'high');
  assert.equal(await effort(ctx, { provider: 'we', model: 'm' }, 'high'), 'high');
  assert.deepEqual(asked, ['m:high'], 'the host is asked once per model and effort');
  // not offered: what the selector says (or nothing), never a request the host would reject
  assert.equal(await effort(ctx, { provider: 'we', model: 'plain' }, 'high'), undefined);
  assert.equal(await effort(ctx, { provider: 'we', model: 'm', reasoningEffort: 'low' }, 'medium'), 'low');
  // the host could not answer (no adapter yet): follow now, ask again next time
  assert.equal(await effort(ctx, { provider: 'we', model: 'flaky', reasoningEffort: 'off' }, 'high'), 'off');
  assert.equal(await effort(ctx, { provider: 'we', model: 'flaky', reasoningEffort: 'off' }, 'high'), 'off');
  assert.equal(asked.filter((a) => a === 'flaky:high').length, 2, 'not cached');
  // a host without the query, '' or nothing asked (no setting behind it any more): the selector
  assert.equal(await effort({ llm: {} }, { provider: 'we', model: 'm2', reasoningEffort: 'off' }, 'high'), 'off');
  assert.deepEqual(await effortFor(ctx, { provider: 'we', model: 'm', reasoningEffort: 'low' }, ''), { effort: 'low', why: 'follow' });
  assert.deepEqual(await effortFor(ctx, { provider: 'we', model: 'm', reasoningEffort: 'low' }, undefined), { effort: 'low', why: 'follow' });
  // a component that did not inject llm: reading ctx.llm throws there, the service is taken with ctx.get; and the reason is told
  const strict = { get llm() { throw new Error('property llm is not injected'); }, get: (n) => (n === 'llm' ? llm : undefined) };
  assert.deepEqual(await effortFor(strict, { provider: 'we', model: 'm3', reasoningEffort: 'off' }, 'high'), { effort: 'high', why: 'set' });
  assert.deepEqual(await effortFor({ get: () => undefined }, { provider: 'we', model: 'm4', reasoningEffort: 'off' }, 'high'), { effort: 'off', why: 'cannot-ask: no llm service' });
  assert.deepEqual(await effortFor(ctx, { provider: 'we', model: 'plain', reasoningEffort: 'off' }, 'high'), { effort: 'off', why: 'unsupported' });
  assert.deepEqual(await effortFor(ctx, { provider: 'we', model: 'flaky', reasoningEffort: 'off' }, 'high'), { effort: 'off', why: 'ask-failed: NO_ADAPTER' });
  assert.equal((await effortFor(ctx, { provider: 'we', model: 'm', reasoningEffort: 'high' }, 'high')).why, 'same');
});

test('settings: there is no llm group any more', () => {
  assert.throws(() => validatePatch({ llm: { workEffort: 'low' } }));
});
