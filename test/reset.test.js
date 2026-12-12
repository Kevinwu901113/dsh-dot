import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NO_BACKFILL, RESET_LEVELS, cancelReset, lastReset, pendingReset, resetLevels, resetsDir, runPendingReset as runInProcess, scheduleReset } from '../src/reset.js';

// As the next start of dsh would: a process that began after the request, and (the tests run several) not the same one.
const runPendingReset = (o = {}) => runInProcess({ startedAt: Date.now() + 60_000, again: true, ...o });

function world() {
  const dsh = mkdtempSync(join(tmpdir(), 'dsh-'));
  process.env.DSH_HOME = dsh;
  const home = join(mkdtempSync(join(tmpdir(), 'home-')), 'dot');
  const put = (file, text = 'x') => { mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, text); };
  put(join(home, 'memory', 'transcript.jsonl')); put(join(home, 'memory', 'recall', 'idx', 'meta.jsonl'));
  put(join(home, 'interlude', 'canon.json'), '{"storyDefaults":{"characterName":"她"}}'); put(join(home, 'interlude', 'canon.json.bak-20261117'));
  put(join(home, 'interlude', 'script.md')); put(join(home, 'interlude', 'growth', 'current.md'));
  put(join(home, 'her', 'howto', 'QQ.md')); put(join(home, 'her', '礼物', 'card.md'));
  put(join(dsh, 'dsh-dot-state.json'), JSON.stringify({ lastSession: 's-old', errandSession: 'e-old', pastErrands: ['e-0'], stats: { day: 'd' } }));
  put(join(dsh, 'stickers', 'ab12.img')); put(join(dsh, 'dsh-qq-stickers.json'), '[]');
  for (const f of ['dsh-computer-audit.jsonl', 'dsh-computer-audit.jsonl.1', 'dsh-phone-audit.jsonl', 'dsh-qq-audit.jsonl']) put(join(dsh, f));
  put(join(dsh, 'dsh-dot.json'), '{}');
  return { dsh, home, has: (...p) => existsSync(join(...p)), state: () => JSON.parse(readFileSync(join(dsh, 'dsh-dot-state.json'), 'utf8')) };
}
const now = new Date('2026-11-17T08:30:05Z');

test('nothing scheduled: nothing happens; an unknown level is refused and a broken marker is dropped', () => {
  const w = world();
  assert.equal(runPendingReset({ now }), null);
  assert.ok(w.has(w.home, 'memory', 'transcript.jsonl'));
  assert.throws(() => scheduleReset('everything', w.home), /unknown reset level/);
  writeFileSync(join(w.dsh, 'dsh-dot-reset.json'), '{"level":"nope"}');
  assert.equal(pendingReset(), null);
  assert.equal(runPendingReset({ now }), null);
  assert.ok(!w.has(w.dsh, 'dsh-dot-reset.json'), 'not left to be tried at every start');
});

test('levels: each one includes the ones before it; everything is moved into $DSH_HOME/dsh-dot-resets/<time> (outside her home), never deleted; her persona stays', () => {
  assert.deepEqual(RESET_LEVELS.map((l) => l.id), ['memory', 'all']);
  const T = '20261117-083005';
  // memory
  let w = world(); scheduleReset('memory', w.home);
  assert.equal(pendingReset().level, 'memory');
  let r = runPendingReset({ now });
  const B = join(w.dsh, 'dsh-dot-resets', T);
  assert.equal(r.backup, B); assert.equal(resetsDir(), join(w.dsh, 'dsh-dot-resets'));
  assert.ok(w.has(B, 'memory', 'transcript.jsonl') && w.has(B, 'memory', 'recall', 'idx', 'meta.jsonl'));
  assert.deepEqual(readdirSync(join(w.home, 'memory')), [NO_BACKFILL], 'her memory is empty, with the note that keeps the old conversation from being read back in');
  assert.deepEqual(readdirSync(join(w.home, '..')), ['dot'], 'nothing of the backup is where she can read it');
  assert.ok(w.has(w.dsh, 'stickers', 'ab12.img') && w.has(w.dsh, 'dsh-qq-audit.jsonl'), 'stickers and logs are not part of this level');
  assert.equal(pendingReset(), null); assert.equal(lastReset().level, 'memory');
  assert.equal(runPendingReset({ now }), null, 'the next component to start finds nothing to do');
  // all
  w = world(); scheduleReset('all', w.home); r = runPendingReset({ now });
  assert.ok(w.has(w.home, 'her', 'howto', 'QQ.md') && w.has(w.home, 'her', '礼物', 'card.md'), 'nothing in her folder is touched');
  assert.ok(!w.has(w.dsh, 'stickers') && !w.has(w.dsh, 'dsh-qq-stickers.json') && w.has(r.backup, 'stickers', 'ab12.img'));
  for (const f of ['dsh-computer-audit.jsonl', 'dsh-computer-audit.jsonl.1', 'dsh-phone-audit.jsonl', 'dsh-qq-audit.jsonl']) assert.ok(!w.has(w.dsh, f) && w.has(r.backup, 'logs', f), f);
  assert.equal(w.state().lastSession, 's-old', 'the old trunk\'s state file is left alone'); assert.ok(w.has(w.home, 'interlude', 'script.md'), 'and so is whatever else is in her home');
  assert.ok(w.has(w.dsh, 'dsh-dot.json'), 'settings are never touched');
  assert.equal(r.error, undefined); assert.ok(r.moved.length >= 7);
});

test('only at the next start: the process that scheduled it never carries it out, and a process carries out at most one', () => {
  let w = world(); scheduleReset('all', w.home);
  assert.equal(runInProcess({ now }), null, 'a component re-applied while dsh runs: the others are alive, their state in RAM');
  assert.equal(pendingReset().level, 'all', 'still waiting');
  assert.ok(w.has(w.home, 'memory', 'transcript.jsonl'));
  assert.equal(runInProcess({ now, startedAt: Date.now() + 60_000, again: true }).level, 'all');
  w = world(); scheduleReset('memory', w.home);
  assert.equal(runInProcess({ now, startedAt: Date.now() + 60_000 }), null, 'this process has carried one out already');
  assert.ok(w.has(w.home, 'memory', 'transcript.jsonl'));
});

test('a reset that fails half-way puts everything back, says so, and is not retried at every start', () => {
  const w = world();
  // the backup's logs folder cannot be made (a file where it should be): a step after memory and the stickers fails
  mkdirSync(join(w.dsh, 'dsh-dot-resets', '20261117-083005'), { recursive: true }); writeFileSync(join(w.dsh, 'dsh-dot-resets', '20261117-083005', 'logs'), 'x');
  scheduleReset('all', w.home);
  const r = runPendingReset({ now });
  assert.ok(r.error); assert.equal(r.rolledBack, true);
  assert.ok(w.has(w.home, 'memory', 'transcript.jsonl') && !w.has(w.home, 'memory', NO_BACKFILL), 'her memory is back as it was');
  assert.equal(w.state().lastSession, 's-old'); assert.ok(w.has(w.dsh, 'stickers', 'ab12.img'));
  assert.equal(pendingReset(), null); assert.equal(lastReset().rolledBack, true);
});

test('a scheduled reset can be cancelled before the restart', () => {
  const w = world(); scheduleReset('all', w.home);
  assert.equal(cancelReset(), true); assert.equal(cancelReset(), false);
  assert.equal(runPendingReset({ now }), null);
  assert.ok(w.has(w.home, 'memory', 'transcript.jsonl'));
});

test('D4: 只清记忆 covers the memory box in use, as the page says before it is scheduled — main\'s folder, or the simple box\'s file; a box of his own is named and not touched; moved, never deleted', () => {
  const what = (box) => resetLevels(box)[0].what;
  assert.match(what('main'), /<home>\/memory/); assert.match(what('simple'), /her\/记忆\.md/); assert.doesNotMatch(what('simple'), /<home>\/memory：/);
  assert.match(what('/x/my-box.js'), /my-box\.js/); assert.match(what('/x/my-box.js'), /不动/);
  assert.deepEqual(resetLevels('main'), RESET_LEVELS, 'main: as it was');
  assert.match(resetLevels('main', '/x/her-memory')[0].what, /^\/x\/her-memory：/, 'main\'s data folder where it really is');
  for (const box of ['simple', '/x/my-box.js']) {
    const w = world();
    mkdirSync(join(w.home, 'her'), { recursive: true }); writeFileSync(join(w.home, 'her', '记忆.md'), '- 他喜欢猫\n');
    scheduleReset('memory', w.home, box);
    const r = runPendingReset({ now });
    assert.ok(!r.error);
    assert.equal(r.box, box);
    if (box === 'simple') {
      assert.ok(!w.has(w.home, 'her', '记忆.md'), 'her file moved');
      assert.equal(readFileSync(join(r.backup, 'her', '记忆.md'), 'utf8'), '- 他喜欢猫\n', 'into the backup');
    } else assert.ok(w.has(w.home, 'her', '记忆.md'), 'a box of his own: nothing of hers moved');
    assert.ok(w.has(w.home, 'memory', 'transcript.jsonl'), 'main\'s folder is not the box in use: left');
    assert.ok(w.has(w.home, 'her', 'howto', 'QQ.md'), 'the rest of her folder stays');
  }
  // a marker from before (no box): main's folder, as before
  const w = world(); scheduleReset('memory', w.home);
  assert.ok(runPendingReset({ now }).moved.includes(join(w.home, 'memory')));
});

