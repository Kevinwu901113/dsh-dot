// dsh-dot/phone resident apps: kept on a display of the agent's, moved back when the phone is left alone or a hand is
// done, brought to the front when opened; what newly shows there, an app's lines of a while as one notice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createResident, tasksOf } from '../src/phone/resident.js';

const DUMP = (where) => `ACTIVITY MANAGER ACTIVITIES (dumpsys activity activities)
Display #${where.maya ?? 0} (activities from top to bottom):
  * Task{a1b2 #41 type=standard A=10123:my.maya.android U=0 visible=true mode=fullscreen translucent=false sz=1}
    topResumedActivity=ActivityRecord{c3 u0 ${where.home ? 'launcher/.Home t7' : 'my.maya.android/.MainActivity t41'}}
Display #${where.maya === 0 ? 2 : 0} (activities from top to bottom):
  * Task{d4e5 #7 type=home A=10045:com.google.android.apps.nexuslauncher U=0 visible=true}
  * Task{f6a7 #39 type=standard A=10150:com.tencent.mobileqq U=0 visible=false}
  ResumedActivity: ActivityRecord{c3 u0 my.maya.android/.MainActivity t41}
`;

test('tasksOf: each display\'s standard tasks, from the top', () => {
  assert.deepEqual(tasksOf(DUMP({ maya: 2 })), [{ display: 2, task: 41, pkg: 'my.maya.android', foreground: true }, { display: 0, task: 39, pkg: 'com.tencent.mobileqq', foreground: false }]);
});

function phone({ maya = 0, installed = true } = {}) {
  const p = { cmds: [], notices: [], audits: [], t: 100_000, where: { maya }, running: installed, listened: [] };
  p.shell = async (cmd) => {
    p.cmds.push(cmd);
    if (cmd === 'dumpsys activity activities') return p.running ? DUMP(p.where) : DUMP(p.where).replace(/  \* Task\{a1b2[^\n]*\n[^\n]*\n/, '');
    if (cmd.startsWith('cmd package resolve-activity')) return installed ? 'priority=0 preferredOrder=0\nmy.maya.android/.MainActivity\n' : 'No activity found\n';
    const m = /^am display move-stack 41 (\d+)$/.exec(cmd); if (m) p.where.maya = Number(m[1]);
    if (cmd.startsWith('am start --display')) { p.running = true; p.where.maya = 2; }
    return '';
  };
  p.agent = {
    json: async (cmd) => { p.cmds.push(cmd); if (cmd === 'displays') return [{ id: 0, owned: false }, ...(p.made ? [{ id: 2, owned: true }] : [])]; if (cmd.startsWith('display_create')) { p.made = true; return { id: 2 }; } throw new Error(cmd); },
    listen: async (cmd, onFrame, onClose) => { p.listened.push(cmd); p.send = (o) => onFrame(Buffer.from(JSON.stringify(o))); p.drop = onClose; return () => {}; },
  };
  p.r = createResident({ pkgs: () => ['my.maya.android'], shell: p.shell, agent: p.agent, notice: (n) => p.notices.push(n), audit: (e) => p.audits.push(e), now: () => p.t, mergeMs: 20, checkMs: 1e9 });
  return p;
}

test('resident: the display made once, the app started on it, watched; moved back only when the phone was left alone or a hand is done', async () => {
  const p = phone(); p.running = false;
  await p.r.putBack();
  assert.ok(p.cmds.includes('display_create name=dsh-dot-resident w=720 h=1600 dpi=280'));
  assert.ok(p.cmds.includes('am start --display 2 -n my.maya.android/.MainActivity'));
  assert.deepEqual(p.listened, ['watch display=2 quiet_ms=1500']);
  // opened by her: to the main display, in front
  assert.equal(await p.r.front('my.maya.android'), true);
  assert.equal(p.where.maya, 0);
  assert.equal(await p.r.front('com.tencent.mobileqq'), false, 'not one of hers: opened as any app');
  // the check within a minute of use leaves it; a minute after, it goes back
  p.t += 30_000; await p.r.check();
  assert.equal(p.where.maya, 0, 'in use');
  p.t += 30_000; await p.r.check();
  assert.equal(p.where.maya, 2, 'left alone a minute');
  // a hand is done: back at once, whatever the clock says
  await p.r.front('my.maya.android'); p.cmds.length = 0;
  await p.r.putBack();
  assert.equal(p.where.maya, 2);
  assert.ok(!p.cmds.some((c) => c.startsWith('display_create')), 'made already: not made again');
  assert.deepEqual(p.audits.map((e) => e.kind), ['resident-display', 'resident-start', 'resident-front', 'resident-back', 'resident-front', 'resident-back']);
});

test('resident: a handoff holds just the foreground task until the user leaves it', async () => {
  const p = phone();
  await p.r.putBack({ keep: true });
  p.t += 10 * 60_000;
  await p.r.check();
  assert.equal(p.where.maya, 0);
  assert.ok(!p.cmds.some(c => c.startsWith('am display move-stack')));
  p.where.home = true;
  await p.r.check();
  assert.equal(p.where.maya, 2, 'normal idle return resumes when the page leaves the foreground');
  p.where.home = false;
  await p.r.front('my.maya.android');
  await p.r.putBack({ keep: true });
  await p.r.putBack();
  assert.equal(p.where.maya, 2, 'an ordinary finish can still return the app');
});

test('resident: what shows on its display, an app\'s lines of a while as one notice; the agent gone, the display and the watch made again', async () => {
  const p = phone({ maya: 2 });
  await p.r.putBack();
  p.send({ display: 2, pkg: 'my.maya.android', added: ['小林', '在吗'] });
  p.send({ display: 2, pkg: 'my.maya.android', added: ['  '] });
  p.send({ display: 2, pkg: 'my.maya.android', added: ['晚上吃什么'] });
  p.send({ display: 2, pkg: 'com.android.systemui', added: ['不是她的'] });
  assert.deepEqual(p.notices, []);
  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual(p.notices, [{ pkg: 'my.maya.android', title: '副屏文字变化', text: '小林\n在吗\n晚上吃什么' }]);
  // Consecutive identical lines may belong to different people. Keep each occurrence in order.
  p.send({ display: 2, pkg: 'my.maya.android', added: ['收到'] });
  p.send({ display: 2, pkg: 'my.maya.android', added: ['收到', '晚点见'] });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(p.notices.at(-1).text, '收到\n收到\n晚点见');
  // the agent restarted: its display is gone, the watch closed
  p.made = false; p.drop();
  await p.r.putBack();
  assert.equal(p.cmds.filter((c) => c.startsWith('display_create')).length, 2);
  assert.equal(p.listened.length, 2);
  // stopped with lines waiting: they are told
  p.send({ display: 2, pkg: 'my.maya.android', added: ['还在'] });
  p.r.stop();
  assert.equal(p.notices.at(-1).text, '还在');
});

test('resident: an app that is not installed is not started; no apps, nothing made', async () => {
  const p = phone({ installed: false }); p.running = false;
  await p.r.putBack();
  assert.ok(!p.cmds.some((c) => c.startsWith('am start')));
  const cmds = [];
  const none = createResident({ pkgs: () => [], shell: async (c) => { cmds.push(c); return ''; }, agent: { json: async (c) => { cmds.push(c); return []; } }, notice: () => {} });
  await none.putBack(); none.start();
  assert.deepEqual(cmds, []);
});

test('patch 111 P4: a failed explicit return is visible, the next inspection can still run', async () => {
  const p = phone();
  const r = createResident({ pkgs: () => ['my.maya.android'], agent: p.agent, shell: async cmd => {
    if (cmd.startsWith('am display move-stack') && !p.retry) throw Error('move failed');
    return p.shell(cmd);
  } });
  await assert.rejects(r.putBack(), /move failed/);
  p.retry = true;
  await r.putBack();
  assert.equal(p.where.maya, 2);
  r.stop();
});

test('patch 111 P5: stop during display creation leaves no listener or migration', async () => {
  const p = phone();
  let finish;
  p.agent.json = () => new Promise(resolve => { finish = resolve; });
  const pending = p.r.check();
  await new Promise(resolve => setImmediate(resolve));
  p.r.stop();
  finish({ id: 2 });
  await pending;
  assert.equal(p.listened.length, 0);
  assert.equal(p.where.maya, 0);
});
