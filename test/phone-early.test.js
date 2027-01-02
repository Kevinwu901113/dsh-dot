import test from 'node:test';
import assert from 'node:assert/strict';
import { createPhoneTools } from '../src/phone/tools.js';

const app = { pkg: 'org.example.reader', name: '阅读器' };
const size = { width: 540, height: 900, rotation: 0 };
const item = (words, y = 250, extra = {}) => ({ words, x: 140, y, window: 7, ...extra });
const screen = (...items) => ({ app, size, window: 7, items });
const image = { data: Buffer.from('frame'), mediaType: 'image/jpeg' };

function fixture(backend) {
  let now = 0;
  const events = [], session = {};
  const exec = {
    dotCurrent: () => true,
    dotPrivate: () => true,
    dotObserve(text, preview) {
      events.push({ text, preview, initial: preview() });
    },
  };
  const tools = createPhoneTools({ backend, sleep: async ms => { now += ms; }, now: () => now });
  return {
    events, exec,
    run: (name, args, observer = exec) => tools.run(name, args, session, observer),
    lands: (name, args) => tools.lands(name, args, session),
  };
}

test('wait emits distinct foreground readings, with one live reader per call and no extra capture', async () => {
  const control = { group: 1, rid: 'entry' };
  const page = word => screen(item(word), item('typed-private', 350, { editable: true, control }),
    item('editable-child', 360, { control }), item('other-window', 450, { window: 11 }));
  const pages = [page('正在查'), page('正在查'), page('候选 27'), page('完成')];
  let reads = 0, captures = 0;
  const f = fixture({
    read: async () => pages[reads++],
    picture: async () => { captures++; return image; },
  });
  const result = await f.run('phone_wait', { appear: '完成', seconds: 5 });
  assert.equal(reads, 4);
  assert.equal(captures, 0);
  assert.equal(f.events.length, 2);
  assert.match(f.events[0].text, /正在查.*140,250/);
  assert.match(f.events[1].text, /候选 27.*140,250/);
  assert.equal(f.events[0].preview(), f.events[1].text);
  for (const e of f.events) {
    assert.equal(e.text, e.initial);
    assert.doesNotMatch(e.text, /private|editable-child|other-window|\[\d+\]/);
  }
  assert.match(result.text, /等到了.*完成/);
  assert.doesNotMatch(result.text, /候选 27/);
});

test('tap reports the actual relocated target after dispatch, then reuses the already-read tree during screenshot', async () => {
  const target = y => item('展开', y, { control: { rid: 'expand' }, type: 'Button' });
  const snapshots = [screen(target(250)), screen(target(250)), screen(target(510))];
  const touches = [];
  let reads = 0, settles = 0, captures = 0;
  const f = fixture({
    read: async () => snapshots[reads++],
    tap: async (x, y) => { touches.push([x, y]); },
    settle: async () => { settles++; return screen(item('正文 23')); },
    picture: async () => {
      captures++;
      assert.match(f.events.at(-1).text, /正文 23/);
      return image;
    },
  });
  const args = { target: 1, image: true };
  await f.run('phone_look', {});
  await f.lands('phone_tap', args);
  assert.equal(f.events.length, 0);
  const result = await f.run('phone_tap', args);
  assert.deepEqual(touches, [[140, 510]]);
  assert.equal(reads, 3);
  assert.equal(settles, 1);
  assert.equal(captures, 1);
  assert.match(f.events[0].text, /展开.*140,510/);
  assert.match(result.receipt, /展开.*140,510/);
  assert.match(result.text, /正文 23/);
  assert.deepEqual(result.image.data, image.data);
});

test('changed control or unknown delivery never yields a successful tap preview or a retry', async () => {
  for (const changed of [true, false]) {
    let taps = 0;
    const page = row => screen(item('查看', 250, { control: { rid: 'go', row } }));
    let current = page('甲');
    const f = fixture({
      read: async () => current,
      tap: async () => { taps++; throw Object.assign(Error('unknown'), { unknown: true }); },
    });
    const args = { target: 1 };
    await f.run('phone_look', {});
    await f.lands('phone_tap', args);
    if (changed) current = page('乙');
    const result = await f.run('phone_tap', args);
    assert.equal(result.error, true);
    assert.equal(taps, changed ? 0 : 1);
    assert.equal(f.events.length, 0);
    if (!changed) assert.equal(result.receipt, 'unknown');
  }
});

test('launch returns its request acknowledgement first, then an in-flight tree while the window grows', async () => {
  let launches = 0, settles = 0;
  const f = fixture({
    apps: async () => [app],
    launch: async () => { launches++; },
    settle: async () => ++settles === 1
      ? { ...screen(item('加载中')), bounds: [10, 20, 530, 880] }
      : screen(item('正文')),
  });
  const result = await f.run('phone_open', { app: app.name });
  assert.equal(launches, 1);
  assert.equal(settles, 2);
  assert.deepEqual(JSON.parse(f.events[0].text), { launchReturned: app.pkg });
  assert.match(f.events[1].text, /加载中/);
  assert.match(result.text, /正文/);
  assert.doesNotMatch(result.text, /加载中/);
});

test('a revoked preview cannot expose more text or initiate the next swipe', async () => {
  let swipes = 0, current = true;
  const f = fixture({
    read: async () => screen(item('初始')),
    swipe: async () => { swipes++; },
    settle: async () => screen(item('下一页')),
  });
  f.exec.dotCurrent = () => current;
  const observe = f.exec.dotObserve;
  f.exec.dotObserve = (...args) => { observe(...args); current = false; };
  const out = await f.run('phone_swipe', { direction: 'down', until: '底部' });
  assert.equal(swipes, 1);
  assert.equal(f.events.length, 1);
  assert.match(f.events[0].text, /下一页/);
  assert.equal(f.events[0].preview(), '');
  assert.ok(out.error);
  assert.match(out.text, /判断已失效/);
});

test('rotation during a repeated swipe stops before stale coordinates are reused', async () => {
  let swipes = 0;
  const f = fixture({
    read: async () => screen(item('第一屏')),
    swipe: async () => { swipes++; },
    settle: async () => ({ ...screen(item('第二屏')), size: { width: 900, height: 540, rotation: 1 } }),
  });
  const out = await f.run('phone_swipe', { direction: 'down', until: '底部' });
  assert.equal(swipes, 1);
  assert.ok(out.error);
  assert.match(out.text, /第二屏/);
});

test('a password screen, private access loss and a failing observer do not leak or alter the normal result', async () => {
  const page = screen(item('密码明文', 250, { password: true, editable: true }));
  let reads = 0;
  const f = fixture({
    read: async () => ++reads === 1 ? page : screen(item('普通内容')),
    settle: async () => screen(item('已完成')),
    key: async () => {},
  });
  const out = await f.run('phone_wait', { appear: '普通内容' });
  assert.match(out.text, /普通内容/);
  assert.equal(f.events.length, 0);
  f.exec.dotPrivate = () => false;
  await f.run('phone_key', { key: 'back' });
  assert.equal(f.events.length, 0);
  f.exec.dotPrivate = () => true;
  f.exec.dotObserve = () => { throw Error('observer offline'); };
  const result = await f.run('phone_key', { key: 'home' });
  assert.match(result.text, /已完成/);
  assert.equal(result.error, undefined);
});

test('a visual wait still captures only the frames used by the matching logic', async () => {
  let pictures = 0, scans = 0;
  const f = fixture({
    read: async () => screen(),
    picture: async () => ({ ...image, data: Buffer.from(++pictures < 3 ? 'loading' : 'ready') }),
    recognize: async pixels => { scans++; return [[String(pixels)]]; },
  });
  const out = await f.run('phone_wait', { gone: 'loading', appear: 'ready', image: true, seconds: 4 });
  assert.equal(pictures, 3);
  assert.equal(scans, 2);
  assert.equal(String(out.image.data), 'ready');
  assert.match(out.text, /等到了/);
});

test('canvas text recognition and zoom use one current exposure, never the prior overview', async () => {
  let captures = 0, scans = 0;
  const f = fixture({
    read: async () => screen(),
    picture: async () => ({ ...image, data: Buffer.from(++captures === 1 ? 'overview' : 'current') }),
    recognize: async data => {
      scans++;
      assert.equal(String(data), 'current');
      return [['选项', .3, .4, .2, .2]];
    },
    sameRegion: (a, b) => a.equals(b),
    zoom: async (area, _size, source) => {
      assert.equal(String(source.data), 'current');
      return { ...area, ...source, scale: 1 };
    },
  });
  await f.run('phone_look', {});
  const out = await f.run('phone_look', { zoom: '选项' });
  assert.equal(captures, 2);
  assert.equal(scans, 1);
  assert.equal(String(out.image.data), 'current');
});

test('a newly unavailable screen invalidates the old reader exactly once and reveals no hidden text', async () => {
  const unavailable = JSON.stringify({ screenAvailable: false });
  for (const next of [
    screen(item('password-private', 200, { password: true, editable: true })),
    screen(item('editable-private', 200, { editable: true })),
    screen(item('window-private', 200, { window: 8 })),
    screen(),
    { ...screen(), app: { pkg: 'org.example.private', name: 'private-app' } },
  ]) {
    const pages = [screen(item('东门')), next, next, screen(item('北门')), screen(item('完成'))];
    const pauses = [];
    const f = fixture({
      read: async () => pages.shift(),
      picture: async () => image,
    });
    const observe = f.exec.dotObserve;
    f.exec.dotObserve = (text, preview) => {
      observe(text, preview);
      pauses.push(f.events[0].preview());
    };
    const out = await f.run('phone_wait', { appear: '完成', seconds: 6 });
    assert.match(out.text, /完成/);
    assert.equal(f.events[1].text, unavailable);
    assert.equal(pauses[1], unavailable);
    assert.doesNotMatch(JSON.stringify(f.events), /private/);
    if (next.items.length) {
      assert.equal(f.events.length, 3);
      assert.match(f.events[2].text, /北门/);
      assert.equal(f.events[0].preview(), f.events[2].text);
    } else {
      assert.equal(f.events.length, 2);
      assert.equal(f.events[0].preview(), unavailable);
      assert.ok(out.error);
    }
  }
});

test('the old screen is invalidated before a visual wait can block on its first picture', async () => {
  const pages = [screen(item('东门')), screen()];
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  let captures = 0;
  const f = fixture({
    read: async () => pages.shift(),
    picture: async () => { captures++; entered.resolve(); return release.promise; },
    recognize: async () => [['完成']],
  });
  const waiting = f.run('phone_wait', { appear: '完成', image: true });
  await entered.promise;
  assert.deepEqual(JSON.parse(f.events[0].preview()), { screenAvailable: false });
  release.resolve(image);
  const result = await waiting;
  assert.equal(captures, 1);
  assert.match(result.text, /完成/);
  assert.deepEqual(result.image.data, image.data);
});

test('a launch acknowledgement stays valid when the first screen cannot be shared', async () => {
  let settles = 0;
  const f = fixture({
    apps: async () => [app],
    launch: async () => {},
    settle: async () => ++settles === 1
      ? { ...screen(item('password-private', 250, { password: true })), bounds: [10, 20, 530, 880] }
      : screen(item('正文')),
  });
  const result = await f.run('phone_open', { app: app.name });
  assert.equal(f.events.length, 1);
  assert.deepEqual(JSON.parse(f.events[0].preview()), { launchReturned: app.pkg });
  assert.match(result.text, /正文/);
});
