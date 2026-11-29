// dsh-dot/howto: the know-how book — each thing's steps per place logged with the book's outcome, reflected on when
// worth it, given back the next time her hands are there.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHowto, fileOf, batchLaunch, batchFailures, errorType, isRefusal, placeName } from '../src/dot/howto.js';
import { deny } from '../src/refusals.js';

const P = 'mcp__dot-phone__';
const dirOf = () => mkdtempSync(join(tmpdir(), 'howto-'));

test('howto: steps per place (a batch counts its steps), real errors kept (refusals and batch failures sorted); a thing\'s end logs each place with the book\'s outcome, time and cost', () => {
  const dir = dirOf();
  let t = Date.now();
  const h = createHowto({ dir, minSteps: 4, now: () => t });
  h.step('s1', 'phone', `${P}mobile_list_elements_on_screen`, {});
  h.step('s1', '小黑盒', `${P}mobile_launch_app`, { packageName: 'com.max.xiaoheihe' });
  h.step('s1', '小黑盒', `${P}mobile_click_on_screen_at_coordinates`, { x: 421, y: 428 }, { isError: true, error: 'Error: approval rejected by the user' });
  h.step('s1', '小黑盒', `${P}mobile_batch_commands`, { steps: [{ name: 'mobile_click_on_screen_at_coordinates' }, { name: 'mobile_type_keys' }] }, { error: 'Step 1 (click) ok\nStep 2 (mobile_type_keys) failed: element not found' });
  h.step('s1', '小黑盒', `${P}mobile_click_on_screen_at_coordinates`, { x: 1, y: 1 }, { isError: true, error: 'Error: 这一步要先问过他：装一个 App。' });
  t += 60000;
  const learn = h.end('s1', { thing: 't1', task: '去小黑盒搜 https://x.y 浮游世界', outcome: 'done', ms: 60000, tokens: 50000 });
  assert.deepEqual(learn.map((r) => [r.app, r.steps, r.errors, r.outcome]), [['小黑盒', 5, ['element not found'], 'done']], 'refusals and gates are not mistakes in the app');
  assert.equal(learn[0].task, '去小黑盒搜 （链接） 浮游世界');
  assert.equal(learn[0].tokens, Math.round(50000 * 0.83));
  assert.match(learn[0].calls[2], /^batch_commands\(click_on_screen_at_coordinates\+type_keys\) ✗ element not found/);
  assert.match(learn[0].calls[3], /⊘$/);
  const log = readFileSync(join(dir, '_log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(log.map(({ thing, app, steps, outcome, ms, tokens, share }) => [thing, app, steps, outcome, ms, tokens, share]), [['t1', 'phone', 1, 'done', 60000, 50000, 0.17], ['t1', '小黑盒', 5, 'done', 60000, 50000, 0.83]]);
  assert.deepEqual(h.apps(), ['phone', '小黑盒'], 'the phone itself is a place');
  assert.deepEqual(h.end('s1'), [], 'a session with nothing open: nothing');
  // the same place again within the cooldown: logged, not reflected on; a run that broke off is worth it once the cooldown is over
  for (let i = 0; i < 6; i++) h.step('s2', '小黑盒', `${P}mobile_swipe_on_screen`, {}, { isError: true, error: 'boom' });
  assert.deepEqual(h.end('s2', { outcome: 'done' }), []);
  t += 2 * 3600000;
  for (let i = 0; i < 3; i++) h.step('s3', '小黑盒', `${P}mobile_swipe_on_screen`, {});
  assert.equal(h.end('s3', { outcome: 'timeout' }).length, 1, 'broke off');
  assert.equal(fileOf('a/b c'), 'a_b_c.md');
  assert.equal(placeName('phone'), '这台手机（桌面、设置、通知栏、输入法、系统弹窗）');
  assert.equal(batchLaunch({ steps: [{ name: 'mobile_launch_app', arguments: { packageName: 'com.x' } }] }), 'com.x');
  assert.deepEqual(batchFailures('Step 3 (mobile_click) failed: nope\nStep 4 (x) ok'), ['nope']);
  assert.equal(errorType('Error: no element "这是一大段从屏幕上抄下来的帖子正文内容呢" at https://a.b/c\nmore'), 'Error: no element "…" at （链接）');
  assert.ok(isRefusal('dsh-interlude: 她自己的时间里，在 小黑盒 打字') && isRefusal('这一步要他本人来：验证码') && !isRefusal('element not found'));
});

test('howto: long runs are worth it only when clearly above the usual; notes once a thing, and only once there are some; tasks line up — done how often, in how many steps, at what cost', () => {
  const dir = dirOf();
  let t = Date.now();
  const h = createHowto({ dir, minSteps: 3, maxChars: 40, cooldownMs: 0, now: () => t });
  let n = 0;
  const run = (n_, outcome = 'done', tokens = 10000) => { const sid = `s${++n}`; for (let i = 0; i < n_; i++) h.step(sid, '小黑盒', `${P}mobile_swipe_on_screen`, {}); t += 1000; return h.end(sid, { thing: `t${n}`, outcome, ms: 1000, tokens }); };
  assert.equal(h.take('x', '小黑盒'), null, 'nothing learned yet');
  const [first] = run(10, 'done', 30000);
  assert.ok(first);
  assert.equal(h.keep('小黑盒', { notes: '## 教训\n详情页点图片会跳走 https://x.y/z ，要点标题。'.repeat(3), task: '搜游戏' }, first.id), true);
  assert.equal(h.notes('小黑盒').length, 40);
  assert.doesNotMatch(h.notes('小黑盒'), /https/);
  assert.equal(h.recent('小黑盒').find((r) => r.id === first.id).task, '搜游戏');
  assert.deepEqual(run(12), [], 'with notes, 12 is not above 1.5× the median (10)');
  const [third] = run(20, 'failed');
  h.keep('小黑盒', { notes: '## 教训\n- 搜索框要先点', task: '搜游戏' }, third.id);
  const [fourth] = run(19, 'done', 8000);
  h.keep('小黑盒', { notes: '## 教训\n- 搜索框要先点', task: '搜游戏' }, fourth.id);
  const swipes = Array(10).fill('swipe_on_screen()');
  assert.deepEqual(h.tasks('小黑盒'), [{ task: '搜游戏', runs: 3, done: 2, steps: [10, 19], tokens: [30000, 8000], route: swipes, walked: 1 }]);
  const got = h.take('s9', '小黑盒');
  assert.equal(got.notes, '## 教训\n- 搜索框要先点');
  assert.match(got.recent, /^「搜游戏」做成 2\/3 次，步数 10→19；/);
  assert.equal(h.take('s9', '小黑盒'), null, 'once a thing');
  h.keep('小黑盒', { notes: '新的' }, 'nope');
  assert.equal(h.take('s9', '小黑盒').notes, '新的', 'new notes are given again');
  const input = h.input({ app: '小黑盒', task: '搜浮游世界', outcome: 'done', steps: 3, errors: [], calls: ['a'], tokens: 5 });
  assert.equal(input.notesNow, '新的');
  assert.equal(input.thingWas, '搜浮游世界');
  assert.deepEqual(input.knownTasks, [{ task: '搜游戏', runs: 3, done: 2, steps: [10, 19], route: swipes, walked: 1 }]);
  assert.deepEqual(h.summary().map((p) => [p.app, p.notes, p.tasks.length]), [['小黑盒', true, 1]]);
});

test('howto: a call her own rules refused is marked, not an error; refusals alone are nothing to learn from', () => {
  const h = createHowto({ dir: dirOf(), minSteps: 3, cooldownMs: 0 });
  const { reason } = deny('这是写消息的输入框：在手机 QQ 里不发消息，给人发 QQ 用 qq_send。');
  const run = (n, refuse = false) => {
    if (refuse) h.step('s', 'QQ', `${P}mobile_type_keys`, { text: '在吗' }, { isError: true, error: `Error: ${reason}` });
    for (let i = 0; i < n; i++) h.step('s', 'QQ', `${P}mobile_click_on_screen_at_coordinates`, { x: 1, y: 2 });
    return h.end('s', { outcome: 'done' });
  };
  const [first] = run(9, true);
  assert.deepEqual(first.errors, [], 'the refusal is no error of the app');
  assert.equal(first.calls[0], 'type_keys(在吗) ⊘');
  assert.deepEqual(run(0, true), [], 'refusals alone are nothing to learn from');
});

test('howto: an old log\'s "worked" is read once as the outcome; notes from before refusals were told apart are read over once before they are given again', () => {
  const dir = dirOf();
  writeFileSync(join(dir, '_log.jsonl'), `${JSON.stringify({ id: 'a', at: 1, app: 'QQ', steps: 9, errors: 0, worked: true, task: '登录' })}\n${JSON.stringify({ id: 'b', at: 2, app: 'QQ', steps: 20, errors: 1, worked: false, task: '登录' })}\n${JSON.stringify({ id: 'c', at: 3, app: 'QQ', steps: 4, errors: 0 })}\n`);
  writeFileSync(join(dir, 'QQ.md'), '## 教训\n- 打字只能走 clipboard + 长按粘贴\n');
  const h = createHowto({ dir });
  assert.deepEqual(h.recent('QQ').map((r) => [r.id, r.outcome, 'worked' in r]), [['a', 'done', false], ['b', 'failed', false], ['c', undefined, false]]);
  assert.deepEqual(h.tasks('QQ'), [{ task: '登录', runs: 2, done: 1, steps: [9], tokens: [] }]);
  assert.ok(h.needsReview('QQ') && !h.needsReview('小黑盒'));
  assert.equal(h.take('s', 'QQ'), null, 'not given as they are');
  assert.deepEqual(Object.keys(h.input({ review: true, app: 'QQ' })), ['place', 'notesNow', 'limits']);
  h.keep('QQ', { notes: '## 教训\n\n## 捷径' });
  assert.ok(!h.needsReview('QQ'));
  assert.equal(h.take('s', 'QQ').notes, '## 教训\n\n## 捷径');
  assert.ok(!createHowto({ dir }).needsReview('QQ'), 'remembered (_meta.json)');
  const fresh = dirOf();
  const f = createHowto({ dir: fresh });
  f.keep('QQ', { notes: '新记的' });
  assert.ok(existsSync(join(fresh, '_meta.json')) && !createHowto({ dir: fresh }).needsReview('QQ'), 'a new folder has nothing to read over');
});

test('howto: a done run keeps its way (words typed left out); the shortest way of a task is its shortcut, with how often it was walked; the hands\' name for a thing is kept', () => {
  let t = Date.now();
  const h = createHowto({ dir: dirOf(), minSteps: 99, cooldownMs: 0, now: () => t });
  let n = 0;
  const run = (taps, { outcome = 'done', name = '看消息', fail = false } = {}) => {
    const sid = `r${++n}`;
    h.step(sid, 'QQ', `${P}mobile_launch_app`, { packageName: 'com.tencent.mobileqq' });
    for (const [x, y] of taps) h.step(sid, 'QQ', `${P}mobile_click_on_screen_at_coordinates`, { x, y });
    h.step(sid, 'QQ', `${P}mobile_type_keys`, { text: '验证码 123456' });
    if (fail) h.step(sid, 'QQ', `${P}mobile_click_on_screen_at_coordinates`, { x: 9, y: 9 }, { isError: true, error: 'Error: element not found' });
    t += 1000;
    return h.end(sid, { thing: `t${n}`, name, outcome });
  };
  run([[100, 200], [300, 400], [500, 600]]);
  run([[102, 198], [301, 405]], { fail: true });   // shorter, a failed step is not part of the way
  run([[99, 201], [305, 399]]);
  run([[100, 200]], { outcome: 'failed' });           // not done: no way kept
  const [task] = h.tasks('QQ');
  assert.equal(task.task, '看消息');
  assert.deepEqual(task.route, ['launch_app(com.tencent.mobileqq)', 'click_on_screen_at_coordinates(102,198)', 'click_on_screen_at_coordinates(301,405)', 'type_keys(…)']);
  assert.equal(task.walked, 2, 'taps a little off are the same way');
  assert.equal(task.runs, 4);
  assert.ok(!JSON.stringify(h.recent('QQ', 10)).includes('123456'), 'words typed are not kept');
  const last = h.recent('QQ', 1)[0];
  h.keep('QQ', { notes: '## 教训\n- x', task: '别的名' }, last.id);
  assert.equal(h.recent('QQ', 1)[0].task, '看消息', 'the hands named it: a reflection does not rename it');
  assert.match(h.take('s', 'QQ').recent, /捷径（这样走成过 2 次）：launch_app\(com\.tencent\.mobileqq\) → /);
});

test('nightcheck: a lesson\'s why is a guess and is taken out of it; one is dropped only against a run whose steps are on record; a record that is missing proves nothing; shortcuts are left alone', async () => {
  const { settle, linesOf, checkInput, report } = await import('../src/dot/nightcheck.js');
  const notes = '## 教训\n- 这台是模拟器，短信收不到运营商回信：16:50 发的到 16:53 都没人回\n- 收起通知栏用小的滑动距离会报 Command failed，换成 up,540,2200 就成\n- 搜索框点不开\n- 没人判的一条\n- 多半是网不好\n\n## 捷径\n- 发短信查流量：list_available_devices()';
  const records = [{ id: 'a1', outcome: 'done', steps: 39 }, { id: 'a2', outcome: 'done', steps: 5, calls: ['swipe_on_screen(up,540,600) ✗ Command failed', 'swipe_on_screen(up,540,2200)'] }, { id: 'a3', outcome: 'done', steps: 4, route: ['click(搜索框)'] }];
  assert.deepEqual(checkInput({ place: 'p', notes, records }).lessons.map((l) => l.n), [1, 2, 3, 4, 5]);
  assert.equal(linesOf(notes)[8].kind, 'shortcut');
  const r = settle({ notes, records, judged: [
    { n: 1, is: 'cause', text: '发出短信后三分钟没有回信', why: '是模拟器所以收不到是推测' },
    { n: 2, is: 'ok', runs: ['a2', 'zz'] },
    { n: 3, is: 'stale', runs: ['a1'] },   // a1 has only counts: contradicts nothing, the line stays
    { n: 5, is: 'cause' },                 // nothing but a guess: goes
  ] });
  assert.deepEqual(r.ops.map((o) => [o.n, o.op, o.is]), [[1, 'reword', 'cause'], [5, 'drop', 'cause']]);
  assert.equal(r.notes, '## 教训\n- 发出短信后三分钟没有回信\n- 收起通知栏用小的滑动距离会报 Command failed，换成 up,540,2200 就成\n- 搜索框点不开\n- 没人判的一条\n\n## 捷径\n- 发短信查流量：list_available_devices()');
  assert.equal(r.unsupported, 2, 'kept lines with no run on record behind them are counted, not touched');
  assert.match(report('信息', r), /信息：（另有 2 条背后没有在册的记录，没动）\n  改写（里面有原因的推测）：这台是模拟器[\s\S]*→ 发出短信后三分钟没有回信[\s\S]*去掉（里面有原因的推测）：多半是网不好/);
  // against a run whose way is on record, a stale line goes
  const st = settle({ notes: '- 搜索框点不开', records, judged: [{ n: 0, is: 'stale', runs: ['a3'] }] });
  assert.deepEqual(st.ops.map((o) => [o.op, o.runs]), [['drop', ['a3']]]);
  // nothing judged (the call failed): nothing changes
  const none = settle({ notes, records, judged: [] });
  assert.equal(none.changed, false); assert.equal(none.notes, notes.trim());
});

test('howto: a thing is known where most of it happened; a run the notes are written from keeps its steps, without the words typed', () => {
  const h = createHowto({ dir: dirOf(), minSteps: 3, cooldownMs: 0 });
  h.step('s', 'phone', `${P}mobile_list_available_devices`, {});
  for (let i = 0; i < 5; i++) h.step('s', '信息', `${P}mobile_click_on_screen_at_coordinates`, { x: i, y: 1 });
  h.step('s', '信息', `${P}mobile_type_keys`, { text: '密码 778899' }, { isError: true, error: 'Error: no focus' });
  h.end('s', { thing: 't1', name: '发短信', outcome: 'done' });
  assert.deepEqual(h.tasks('phone'), [], 'one step on the way through is not how it is done there');
  assert.equal(h.tasks('信息')[0].task, '发短信');
  const [rec] = h.records('信息');
  assert.equal(rec.calls.length, 6); assert.match(rec.calls.at(-1), /type_keys\(…\) ✗ Error: no focus/);
  assert.ok(!JSON.stringify(h.records('信息')).includes('778899'));
  h.amend('信息', '## 教训\n- 一条'); assert.equal(h.notes('信息'), '## 教训\n- 一条');
});

test('notes longer than the cap are kept as written, and her hands are given the first maxChars of them', async () => {
  const { createHowto } = await import('../src/dot/howto.js');
  const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = join(mkdtempSync(join(tmpdir(), 'howto-cap-')), 'howto'); mkdirSync(dir, { recursive: true });
  const h = createHowto({ dir, maxChars: 20 });
  writeFileSync(join(dir, 'computer.md'), `${'甲'.repeat(50)}\n`);
  const got = h.take('s1', 'computer');
  assert.ok(got.notes.startsWith('甲'.repeat(20)));
  assert.match(got.notes, /后面还有 30 字没给/);
  assert.equal(h.notes('computer'), '甲'.repeat(50));
});

test('the trial\'s coin is fixed by the thing\'s id and falls about evenly', async () => {
  const { gives } = await import('../src/dot/howto.js');
  const ids = Array.from({ length: 4000 }, (_, i) => `t${i + 1}`);
  assert.ok(ids.every((id) => gives(id) === gives(id)), 'the same thing, the same side');
  const share = ids.filter(gives).length / ids.length;
  assert.ok(share > 0.46 && share < 0.54, `about half given (${share})`);
  // not alternating: runs of neighbours on one side happen as they would by chance
  assert.ok(ids.slice(0, -1).some((id, i) => gives(id) === gives(ids[i + 1])));
});

test('howto trial: a withheld thing gets nothing of a place\'s notes, shortcut or tasks; every line says what its hands were given (trial on or off); while on, the log is not cut', async () => {
  const { gives } = await import('../src/dot/howto.js');
  const ids = Array.from({ length: 40 }, (_, i) => `t${i + 1}`), yes = ids.filter(gives), no = ids.filter((id) => !gives(id));
  const dir = dirOf();
  let t = Date.now();
  const h = createHowto({ dir, minSteps: 99, keepRuns: 2, trial: true, now: () => t });
  writeFileSync(join(dir, 'QQ.md'), '## 教训\n- 搜索框要先点\n'); // after: a new folder has nothing to read over
  const go = (sid, thing, { phone = false } = {}) => {
    const got = [];
    for (let i = 0; i < 3; i++) { h.step(sid, 'QQ', `${P}mobile_click_on_screen_at_coordinates`, { x: i, y: 1 }); for (const p of phone ? ['phone', 'QQ'] : ['QQ']) got.push(h.take(sid, p, { thing })); }
    t += 1000;
    h.end(sid, { thing, name: '看消息', outcome: 'done', ms: 1000, tokens: 9000, yuan: 0.01 });
    return got.filter(Boolean);
  };
  go('a', yes[0]);   // a done run: QQ now has a shortcut
  const withheld = go('b', no[0], { phone: true });
  assert.deepEqual(withheld, [], 'withheld: nothing at all, at any step');
  const given = go('c', yes[1]);
  assert.equal(given.length, 1);
  assert.match(given[0].recent, /捷径/);
  writeFileSync(join(dir, 'phone.md'), '## 教训\n- 通知栏从最上沿拉\n');
  const both = go('d', yes[2], { phone: true });
  assert.deepEqual(both.map((g) => g.app), ['phone', 'QQ']);
  const log = readFileSync(join(dir, '_log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(log.length, 4, 'the trial on: not cut to keepRuns');
  assert.deepEqual(log.map(({ thing, notes, shortcut, beside, trial, yuan }) => [thing, notes, shortcut, beside, trial, yuan]), [
    [yes[0], 'given', 'none', undefined, true, 0.01],
    [no[0], 'withheld', 'withheld', { phone: { notes: 'none', shortcut: 'none' } }, true, 0.01],
    [yes[1], 'given', 'given', undefined, true, 0.01],
    [yes[2], 'given', 'given', { phone: { notes: 'given', shortcut: 'none' } }, true, 0.01],
  ]);
  // the trial off: the same thing that was withheld is given, and the line says so, with no trial mark
  const off = createHowto({ dir: dirOf() });
  writeFileSync(join(off.dir, 'QQ.md'), '- x\n');
  off.step('s', 'QQ', `${P}mobile_swipe_on_screen`, {});
  assert.ok(off.take('s', 'QQ', { thing: no[0] }));
  off.step('s', '微信', `${P}mobile_swipe_on_screen`, {}); off.take('s', '微信', { thing: no[0] });
  off.end('s', { thing: no[0], outcome: 'done' });
  assert.deepEqual(readFileSync(join(off.dir, '_log.jsonl'), 'utf8').trim().split('\n').map((l) => { const { app, notes, shortcut, trial } = JSON.parse(l); return [app, notes, shortcut, trial]; }), [['QQ', 'given', 'none', undefined], ['微信', 'none', 'none', undefined]]);
  // old notes waiting to be read over: not given, and said so
  const rv = dirOf();
  writeFileSync(join(rv, 'QQ.md'), '- old\n');
  const r = createHowto({ dir: rv, trial: true });
  r.step('s', 'QQ', `${P}mobile_swipe_on_screen`, {}); assert.equal(r.take('s', 'QQ', { thing: yes[0] }), null);
  r.end('s', { thing: yes[0], outcome: 'done' });
  assert.equal(JSON.parse(readFileSync(join(rv, '_log.jsonl'), 'utf8')).notes, 'review');
});

test('howto trial: the reading — per arm over things and per place, counts and medians; too few said plainly; old and off-trial lines apart; notes never given listed', async () => {
  const { trialReading, trialText, TRIAL_FEW } = await import('../src/dot/howto.js');
  const at = new Date(2026, 11, 1).getTime();
  const line = (n, app, notes, { outcome = 'done', steps = 10, errors = 0, ms = 60000, tokens = 100000, yuan, share = 1, beside, trial = true } = {}) => ({ id: `r${n}`, at: at + n * 60000, thing: `t${n}`, app, steps, errors, outcome, ms, tokens, ...(yuan !== undefined ? { yuan } : {}), share, notes, shortcut: 'none', ...(beside ? { beside } : {}), ...(trial ? { trial } : {}) });
  const lines = [
    { id: 'old1', at, thing: 't0', app: 'QQ', steps: 30, errors: 2, outcome: 'done', ms: 1, tokens: 1, share: 1 },         // before the arm was written
    line(1000, 'QQ', 'given', { trial: false }),                                                                            // trial off
    ...Array.from({ length: 12 }, (_, i) => line(i + 1, 'QQ', 'given', { steps: 10 + i, errors: i % 2, tokens: 100000 + i * 1000, yuan: 0.1 })),
    ...Array.from({ length: 11 }, (_, i) => line(i + 20, 'QQ', 'withheld', { steps: 20 + i, outcome: i < 3 ? 'failed' : 'done', ms: 120000 })),
    line(40, '设置', 'withheld', { beside: { phone: { notes: 'withheld', shortcut: 'none' } } }),
    { ...line(41, '微信', 'none'), thing: 't40' },                                                                         // the same thing, a place with no notes
    line(42, '计算器', 'review'),
  ];
  const r = trialReading(lines, { noted: ['QQ', '设置', 'phone', '日历'] });
  assert.deepEqual(r.things.given, { n: 12, reached: [12, 12], steps: 16, errors: 1, ms: 60000, tokens: 106000, yuan: 0.1 });
  assert.equal(r.things.withheld.n, 12, 'eleven in QQ, and one in 设置 (its 微信 line is part of it)');
  assert.deepEqual(r.things.withheld.reached, [9, 12]);
  assert.equal(r.things.withheld.yuan, null, 'none known');
  assert.deepEqual(r.places.map((p) => [p.app, p.given.n, p.withheld.n]), [['QQ', 12, 11], ['设置', 0, 1]]);
  assert.deepEqual(r.outside, { old: 1, off: 1, none: 1, review: 1 });
  assert.deepEqual(r.unused, [{ app: 'phone', runs: 1, withheld: 1, review: 0 }, { app: '日历', runs: 0, withheld: 0, review: 0 }, { app: '计算器', runs: 1, withheld: 0, review: 1 }, { app: '设置', runs: 1, withheld: 1, review: 0 }]);
  const text = trialText(r, { on: true });
  assert.match(text, /^手艺簿有\/无对照（dot\.howtoTrial 开着）：记录 12-1 到 12-1；下面是中位数\n按件/);
  assert.match(text, /给了笔记：12 件 · 做到 12\/12 · 步数 16 · 错 1 · 用时 1 分 0 秒 · 花费 106k 折算 token（¥0.10）\n/);
  assert.match(text, /\n  QQ\n    给了笔记：12 次 [^\n]*\n    没给（试验）：11 次 · 做到 8\/11 [^\n]*用时 2 分 0 秒/);
  assert.match(text, /另有 1 处合起来不到 10 次/);
  assert.match(text, /不在对照里：旧记录 1 行（那时没记给没给） · 试验没开时 1 行 · 到的地方还没有笔记 1 行 · 笔记在等重读 1 行/);
  assert.match(text, /无用功的候选）：phone（到过 1 次，试验没给 1 次）、日历（没到过）、计算器（到过 1 次，等重读 1 次）、设置/);
  assert.doesNotMatch(text, /分不出/, 'both arms have enough');
  // too few: said plainly
  const few = trialText(trialReading(lines.slice(0, 2 + TRIAL_FEW - 1).concat(lines.slice(14, 16))));
  assert.match(few, /（给了笔记、没给（试验）不到 10 件：现在这些数还分不出两边有没有差别）/);
  assert.match(few, /（不到 10 件）/);
  assert.match(trialText(trialReading([lines[0]])), /试验开着的时候，还没有哪件事到过有笔记的地方\n不在对照里：旧记录 1 行/);
});

test('howto: old notes are read over at the reflection\'s pace — a place once a cooldown and within the day\'s cap, not again at every step when the reading over failed', () => {
  const dir = dirOf();
  writeFileSync(join(dir, 'QQ.md'), '## 教训\n- 旧的\n');
  writeFileSync(join(dir, '微博.md'), '## 教训\n- 旧的\n');
  writeFileSync(join(dir, '知乎.md'), '## 教训\n- 旧的\n');
  let t = new Date(2026, 10, 29, 10, 0, 0).getTime();
  const h = createHowto({ dir, cooldownMs: 1000, dailyReflections: 2, now: () => t });
  assert.ok(h.needsReview('QQ') && h.needsReview('微博') && h.needsReview('知乎'));
  assert.equal(h.reviewDue('QQ'), true, 'the first step there starts it');
  assert.equal(h.reviewDue('QQ'), false, 'the next step does not: it failed or is still going, either way not asked again yet');
  t += 1000;
  assert.equal(h.reviewDue('QQ'), true, 'after the cooldown, once more');
  assert.equal(h.reviewDue('微博'), false, 'the day\'s cap is the reflections\' and is used up');
  t += 24 * 3600000;
  assert.equal(h.reviewDue('微博'), true, 'a new day');
  h.keep('知乎', { notes: '## 教训\n\n## 捷径' });
  assert.equal(h.reviewDue('知乎'), false, 'read over: nothing to start');
  assert.equal(h.reviewDue('小黑盒'), false, 'no old notes there');
});
