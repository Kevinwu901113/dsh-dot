import test from 'node:test';
import assert from 'node:assert/strict';
import { createPhoneTools } from '../src/phone/tools.js';

function device(steps, extra = {}) {
  let ms = 0, i = 0;
  const read = async () => ({ app: { pkg: 'test' }, items: [], window: 1, ...steps[Math.min(i++, steps.length - 1)] });
  return createPhoneTools({
    backend: { read, settle: read, ...extra },
    now: () => ms, sleep: (d) => { ms += d; },
  });
}
const row = (words, y = 120) => ({ words, x: 120, y });
const jpg = (s) => ({ data: Buffer.from(s), mediaType: 'image/jpeg' });

test('phone: an app can consume the input before it is read back', async () => {
  for (const enter of [false, true]) {
    let writes = 0;
    const d = device([{ items: [row('下一页')] }], {
      type: () => { writes++; return { verified: false, field: '', submitted: false }; },
    });
    const out = await d.run('phone_type', { text: 'a', enter });
    assert.equal(writes, 1);
    assert.equal(out.error, undefined);
    assert.equal(out.receipt, undefined);
    assert.match(out.text, /未确认.*不要直接重输/);
    assert.match(out.text, /下一页/);
    assert.equal(out.text.includes('未按回车'), enter);
  }
});

test('phone: an unreadable field and app list cannot confirm typing or a missing installation', async () => {
  const d = device([{}], {
    type: () => ({ verified: null, typed: 1 }), picture: () => jpg('after'),
    apps: () => { throw Error('offline'); },
  });
  const r = await d.run('phone_type', { text: '7' });
  assert.match(r.text, /未确认/);
  assert.ok(r.image);
  const open = await d.run('phone_open', { app: 'test' });
  assert.match(open.text, /应用列表/);
  assert.doesNotMatch(open.text, /没有叫|下载安装/);
});

test('phone: opening waits once for a missing destination window. A ready app or a canvas needs no extra round', async () => {
  const ready = { app: { pkg: 'dst' }, items: [row('Ready')] };
  for (const first of [{ app: null }, { app: { pkg: 'old' }, items: [row('Before')] }, ready, { app: ready.app }]) {
    let opens = 0, reads = 0;
    const d = device([], {
      apps: () => [{ pkg: 'dst' }], launch: () => opens++, picture: async () => jpg('canvas'),
      settle: async () => ({ items: [], ...(++reads === 1 ? first : ready) }),
    });
    const out = await d.run('phone_open', { app: 'dst' });
    assert.equal(opens, 1);
    assert.equal(reads, first.app === ready.app ? 1 : 2);
    if (!out.image) assert.match(out.text, /Ready/);
  }
});

test('phone: opening can settle while the app window is still growing. Recheck once, even if it stays floating', async () => {
  const size = { width: 720, height: 1440 };
  for (const final of [[0, 0, 720, 1440], [40, 80, 680, 1360]]) {
    let reads = 0;
    const d = device([], {
      apps: () => [{ pkg: 'app' }], launch() {},
      settle: async () => ({ app: { pkg: 'app' }, size, bounds: ++reads === 1 ? [40, 80, 680, 1360] : final,
        items: [row(reads === 1 ? 'Opening' : 'Ready')] }),
    });
    assert.match((await d.run('phone_open', { app: 'app' })).text, /Ready/);
    assert.equal(reads, 2);
  }
});

test('phone: the first link can still be showing the old screen when Android first goes quiet', async () => {
  const old = { items: [row('Before')] };
  const d = device([old, old, { items: [row('Destination')], window: 2 }], { openLink() {} });
  assert.match((await d.run('phone_open', { link: 'https://example.org' })).text, /Destination/);
});

test('phone: identical contents after a swipe need different evidence with and without scroll events', async () => {
  const page = { items: [row('A')] };
  for (const scroll of [null, [3, 5, 24, 0, 12]]) {
    const d = device([page, { ...page, scroll }], { swipe() {} });
    const out = await d.run('phone_swipe', { direction: 'up' });
    assert.match(out.text, scroll ? /第 4 至 6 项/ : /未观察到.*滚动/);
    assert.doesNotMatch(out.text, /到顶|到底/);
  }
});

test('phone: gone needs positive evidence on the same surface and a readable result', async () => {
  const first = { items: [row('loading')] }, after = { items: [row('42')] };
  for (const [steps, ok] of [[[{}], false], [[after], false], [[first, {}], false], [[first, { ...after, window: 2 }], false], [[first, after], true]]) {
    const r = await device(steps).run('phone_wait', { gone: 'loading', seconds: 1 });
    assert.equal(!r.error, ok);
    assert.equal(r.text.includes('等到了'), ok);
  }
});

test('phone: a named visual wait reads only changed frames, returns the one it matched', async () => {
  let n = 0;
  const scans = [];
  const d = device([{}], {
    picture: async () => jpg(++n < 3 ? 'pre' : 'post'),
    recognize: async (pixels) => { scans.push(String(pixels)); return [[String(pixels)]]; },
  });
  const r = await d.run('phone_wait', { gone: 'pre', appear: 'post', seconds: 2, image: true });
  assert.ok(!r.error);
  assert.equal(r.image.data.toString(), 'post');
  assert.equal(n, 3);
  assert.deepEqual(scans, ['pre', 'post']);
});

test('phone: count a touch once, retain busy state and do not repeat an unchanged picture', async () => {
  let taps = 0;
  const d = device([{}, {}, { busy: true }], { picture: async () => jpg('frame'), tap: async () => taps++ });
  await d.run('phone_look', { image: true });
  const r = await d.run('phone_tap', { target: [100, 200] });
  assert.equal(taps, 1);
  assert.match(r.text, /1 次.*仍在变化/s);
  assert.match(r.text, /整图和上次相同/);
  assert.ok(!r.image);
});

test('phone: a scroll may reveal the goal beyond the display cap or behind identical rows', async () => {
  let swipes = 0, tap;
  const items = Array.from({ length: 60 }, (_, i) => row('row' + i, 120 + i * 20));
  const last = { items: [...items, row('last', 1400)], scroll: [3, 63, 64, 0, 0] };
  const d = device([{ items }, { items, scroll: [1, 60, 64, 0, 320] }, last], {
    swipe: async () => swipes++, tap: async (x, y) => { tap = [x, y]; },
    size: () => ({ width: 1080, height: 2400 }),
  });
  const r = await d.run('phone_swipe', { direction: 'down', until: 'last' });
  assert.ok(!r.error);
  assert.match(r.text, /\[61\].*last/);
  assert.equal(swipes, 2);
  await d.run('phone_tap', { target: 61 });
  assert.deepEqual(tap, [120, 1400]);
});

test('phone: a smaller view of the same frame must not make a small word disappear', async () => {
  let scans = 0;
  const d = device([{}], {
    picture: async () => jpg('full'), observe: async () => jpg('small'),
    recognize: async (data) => { scans++; return String(data) === 'full' ? [['0012'], ['ready']] : [['ready']]; },
  });
  await d.run('phone_look');
  const out = await d.run('phone_wait', { gone: '0012', seconds: 1 });
  assert.ok(out.error);
  assert.equal(scans, 1);
});

test('phone: a native header alone cannot prove a word is gone from the image', async () => {
  for (const changed of [false, true]) {
    let n = 0;
    const d = device([{}, { items: [row('menu')] }], {
      picture: async () => jpg(++n === 1 || !changed ? 'busy' : 'ready'),
      recognize: async (pixels) => [[String(pixels), 0, 0, 1, 1]],
    });
    await d.run('phone_look');
    const out = await d.run('phone_wait', { gone: 'busy', seconds: 1 });
    assert.equal(!out.error, changed);
  }
});

test('phone: the first action entering an empty tree returns the screen unless declined', async () => {
  for (const image of [undefined, false]) {
    const d = device([{ items: [row('go')] }, {}], { tap() {}, picture: async () => jpg('one') });
    const out = await d.run('phone_tap', { target: 'go', image });
    assert.equal(Boolean(out.image), image !== false);
  }
});

test('phone: an unconfirmed tap on a canvas returns the current evidence without replaying the tap', async () => {
  let taps = 0;
  const d = device([{}], {
    picture: async () => jpg(taps ? 'now' : 'prior'),
    tap() { taps++; throw Object.assign(new Error('unconfirmed'), { unknown: true }); },
  });
  await d.run('phone_look');
  const out = await d.run('phone_tap', { target: [250, 200] });
  assert.ok(out.error);
  assert.equal(out.receipt, 'unconfirmed');
  assert.equal(out.image?.data.toString(), 'now');
  assert.equal(taps, 1);
});
