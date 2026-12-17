import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { apply } from '../src/computer/vm.js';
import { KEY_HEADER } from '../src/computer/key.js';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dot-revoke-'));
  const old = process.env.DSH_HOME;
  process.env.DSH_HOME = dir;
  t.after(() => {
    if (old === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = old;
    rmSync(dir, { recursive: true, force: true });
  });
  const state = join(dir, 'dsh-computer-state.json');
  const kept = join(dir, 'kept'), revoked = join(dir, 'revoked');
  // Probe only the fake gateway, including on the successful retry.
  const probe = t.mock.method(http, 'get', (_url, { headers }, reply) => {
    reply({ statusCode: headers.host ? 404 : headers[KEY_HEADER] ? 200 : 401, resume() {} });
    return { on() {} };
  });
  async function boot(backend, mounts = [kept]) {
    const ctx = { logger: () => ({}), provide(name, value) { this[name] = value; } };
    apply(ctx, { mounts, apiKey: 'fake' }, { backend: { kind: 'fake', rootShell: async () => '', ...backend } });
    await new Promise((done) => setImmediate(done));
    return ctx.dshComputer;
  }
  return {
    kept, revoked, extra: join(dir, 'extra'), boot, probe,
    record: (mounts) => writeFileSync(state, JSON.stringify({ mounts })),
    recorded: () => JSON.parse(readFileSync(state, 'utf8')).mounts,
  };
}

test('failed unshare blocks use, keeps the old bindings for retry and releases the lock', async (t) => {
  const { kept, revoked, boot, probe, record, recorded } = fixture(t);
  record([kept, revoked]);
  const ensure = async () => ({ fresh: false });
  const vm = await boot({ ensure, remount: async () => { throw new Error('snapshot failed'); } });
  assert.equal(await vm.ready, false);
  assert.equal(vm.status().state, 'error');
  assert.match(vm.status().error, /snapshot failed/);
  assert.equal(vm.isReady, false);
  assert.equal(vm.isShared(revoked), false);
  assert.equal(existsSync(vm.lockFile), false);
  assert.equal(probe.mock.callCount(), 0);
  assert.deepEqual(recorded(), [kept, revoked]);

  const calls = [];
  const retry = await boot({ ensure, remount: async ({ mounts, previous }) => calls.push({ mounts, previous }) });
  assert.equal(await retry.ready, true);
  assert.deepEqual(calls, [{ mounts: [kept], previous: [kept, revoked] }]);
  assert.deepEqual(recorded(), [kept]);
});

test('an unsupported unshare uses the actual backend bindings even when the record is stale', async (t) => {
  const { kept, revoked, boot, probe, record, recorded } = fixture(t);
  record([kept]);
  let mounts = [kept, revoked];
  const vm = await boot({ ensure: async () => ({ fresh: false, mounts }) });
  assert.equal(await vm.ready, false);
  assert.equal(vm.status().state, 'error');
  assert.match(vm.status().error, /\/computer off.*\/computer on/);
  assert.equal(vm.isShared(revoked), false);
  assert.equal(probe.mock.callCount(), 0);
  assert.deepEqual(recorded(), [kept, revoked]);

  await vm.power(false);
  mounts = [kept];
  await vm.power(true);
  await new Promise((done) => setImmediate(done));
  assert.equal(await vm.ready, true);
  assert.equal(vm.status().state, 'ready');
  assert.deepEqual(recorded(), [kept]);
});

test('failure to add a folder alone keeps the existing computer usable', async (t) => {
  const { kept, extra, boot, record, recorded } = fixture(t);
  record([kept]);
  const vm = await boot({
    ensure: async () => ({ fresh: false }),
    remount: async () => { throw new Error('no space'); },
  }, [kept, extra]);
  assert.equal(await vm.ready, true);
  assert.deepEqual(vm.status().mounts, [kept]);
  assert.deepEqual(recorded(), [kept]);
});

test('replacing a share uses the backend list for rollback and the configured list for the new bindings', async (t) => {
  const { kept, revoked, extra, boot, record, recorded } = fixture(t);
  record([kept]);
  const calls = [];
  const vm = await boot({
    ensure: async () => ({ fresh: false, mounts: [kept, revoked] }),
    remount: async ({ mounts, previous }) => calls.push({ mounts, previous }),
  }, [kept, extra]);
  assert.equal(await vm.ready, true);
  assert.deepEqual(calls, [{ mounts: [kept, extra], previous: [kept, revoked] }]);
  assert.deepEqual(recorded(), [kept, extra]);
});
