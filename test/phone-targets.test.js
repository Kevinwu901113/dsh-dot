import test from 'node:test';
import assert from 'node:assert/strict';
import { createPhoneTools } from '../src/phone/tools.js';
import { itemsFromNodes } from '../src/phone/typing.js';
import { decodePng, encodePng, sameRegion, zoomPng } from '../src/phone/phone.js';

const size = { width: 600, height: 1000, rotation: 0 };
const row = (text, y) => ({ flags: 'ev', children: [
  { flags: 'ev', text, bounds: [30, y, 300, y + 80] },
  { flags: 'evc', text: '查看', cls: 'Button', rid: 'detail', bounds: [400, y, 500, y + 80] },
] });
function list(labels, id) {
  const root = { flags: 'evs', children: labels.map((k, i) => row(k, 180 + i * 155)) };
  return { size, window: id, items: itemsFromNodes({ windows: [{ type: 1, id, root }] }) };
}
test('phone: identical labels use their row even after a reorder. Duplicates or changed windows stop', async () => {
  let page = list(['乙', '甲'], 2);
  const hits = [];
  const p = createPhoneTools({ backend: { read: async () => page, settle: async () => page, tap: (x, y) => hits.push([x, y]) }, sleep: async () => {} });
  const s = await p.run('phone_look');
  assert.match(s.text, /乙.*查看/);
  page = list(['甲', '乙'], 2);
  assert.match(await p.lands('phone_tap', { target: 2 }), /乙.*查看.*450,375/);
  await p.run('phone_tap', { target: 2 });
  page = list(['乙', '乙'], 2);
  assert.ok((await p.run('phone_tap', { target: 4 })).error);
  page = list(['甲', '乙'], 3);
  assert.ok((await p.run('phone_tap', { target: 2 })).error);
  assert.deepEqual(hits, [[450, 375]]);
});

test('phone: flat siblings can identify a repeated button after a reorder, only with one action on the line', async () => {
  const flat = (...labels) => labels.flatMap((k, i) => row(k, 180 + i * 155).children);
  let children = flat('North', 'South');
  const read = async () => ({ size, items: itemsFromNodes({ windows: [{ id: 4, root: { flags: 'ev', children } }] }) });
  const hits = [];
  const p = createPhoneTools({ backend: { read, settle: read, tap: (x, y) => hits.push([x, y]) }, sleep: async () => {} });
  const { text } = await p.run('phone_look');
  assert.match(text, /North.*查看/);
  children = flat('South', 'North');
  assert.match(await p.lands('phone_tap', { target: '[2]' }), /North.*450,375/);
  await p.run('phone_tap', { target: '[2]' });
  children = flat('South', 'North').concat({ flags: 'evc', text: 'More', bounds: [510, 335, 580, 415] });
  assert.ok((await p.run('phone_tap', { target: 4 })).error);
  assert.deepEqual(hits, [[450, 375]]);
});

test('phone: do not pair flat labels across scroll regions, missing nodes or separate containers', () => {
  const [label, button] = row('Detached', 100).children;
  for (const root of [
    { flags: 'evs', children: [label, button] },
    { flags: 'ev', children: [label, button, null, button] },
    { flags: 'ev', children: [{ flags: 'evs', children: [label] }, button] },
    { flags: 'ev', children: [{ children: [label, label] }, { children: [button, button] }] },
  ]) {
    const items = itemsFromNodes({ windows: [{ root }] });
    assert.ok(items.every(i => !i.control?.row));
  }
});

test('phone: a numeric label stays literal even when it vanishes between the gate and touch', async () => {
  const hits = [];
  let page = list(['甲', '2'], 2);
  const read = async () => page;
  const p = createPhoneTools({ backend: { read, settle: read, tap: (x, y) => hits.push([x, y]) }, sleep: async () => {} });
  await p.run('phone_look');
  await p.run('phone_tap', { target: '2' });
  assert.match(await p.lands('phone_tap', { target: '2' }), /165,375/);
  page = list(['甲', '002'], 2);
  for (const target of ['2', '02', '4']) {
    assert.ok((await p.run('phone_tap', { target })).error);
    assert.match(await p.lands('phone_tap', { target }), /屏幕上没有/);
  }
  await p.run('phone_tap', { target: '002' });
  await p.run('phone_tap', { target: 2 });
  assert.deepEqual(hits, [[165, 375], [165, 375], [450, 220]]);
});

test('phone: recognize only a requested literal, keep zeros, share it with lands, stop on ambiguity', async () => {
  let calls = 0, pixels = 'one';
  const hits = [], entry = ['0012', .15, .1, .2, .2];
  const read = async () => ({ size, items: [] });
  const p = createPhoneTools({ backend: {
    read, settle: read, tap: (x, y) => hits.push([x, y]), sameRegion,
    picture: async () => ({ data: Buffer.from(pixels), mediaType: 'image/png' }),
    recognize: async () => { calls++; return pixels === 'one' ? [entry] : [entry, entry]; },
  } });
  await p.run('phone_look');
  assert.equal(calls, 0);
  assert.match(await p.lands('phone_tap', { target: '0012' }), /0012.*150,200/);
  const one = await p.run('phone_tap', { target: '0012' });
  assert.ok(!one.error);
  assert.equal(calls, 1);
  pixels = 'two';
  const many = await p.run('phone_tap', { target: '0012' });
  assert.ok(many.error && many.image);
  assert.deepEqual(hits, [[150, 200]]);
});

test('phone: an image tap checks the row, even when the exact pixels of the button did not change', async () => {
  let frame = Buffer.alloc(120 * 200 * 3), taps = 0;
  const read = async () => ({ size, items: [] });
  const p = createPhoneTools({ backend: {
    read, settle: read, sameRegion, tap: () => taps++,
    picture: async () => ({ data: encodePng({ pixels: frame, bpp: 3, width: 120, height: 200 }), mediaType: 'image/png' }),
  } });
  const target = [540, 500];
  await p.run('phone_look');
  frame[120 * 100 * 3] = 255;
  assert.match(await p.lands('phone_tap', { target }), /附近已变/);
  const out = await p.run('phone_tap', { target });
  assert.ok(out.error && out.image);
  frame[5] = 255;
  await p.run('phone_tap', { target });
  assert.equal(taps, 1);
});

test('phone: changing a heading does not rename a button on a different line', async () => {
  const page = (text) => itemsFromNodes({ windows: [{ id: 1, root: { flags: 'ev', children: [
    { flags: 'ev', text, bounds: [0, 120, 500, 190] },
    { flags: 'evc', cls: 'Button', text: '刷新', bounds: [50, 220, 550, 300] },
  ] } }] });
  let items = page('检查中'), taps = 0;
  const read = async () => ({ items, size });
  const p = createPhoneTools({ backend: { read, settle: read, tap: () => taps++ }, sleep: async () => {} });
  assert.match((await p.run('phone_look')).text, /检查中.*\n.*刷新/);
  items = page('完成');
  await p.run('phone_tap', { target: 2 });
  assert.equal(taps, 1);
});

test('phone: when focus moves before writing, neither an explicit nor an implied input follows it', async () => {
  const fields = (focus) => itemsFromNodes({ windows: [{ id: 2, root: { children: ['原名', '新名'].map((desc, i) => ({
    cls: 'android.widget.EditText', flags: 'evc' + (i === focus ? 'F' : ''), desc, bounds: [10, 150 + i * 100, 500, 230 + i * 100],
  })) } }] });
  for (const into of [undefined, 1, [150, 200]]) {
    let items = fields(into ? 1 : 0), writes = 0;
    const p = createPhoneTools({ backend: {
      read: async () => ({ items, size }), tap: () => { items = fields(1); }, type: () => { writes++; },
    }, sleep: async () => {} });
    await p.run('phone_look');
    if (!into) items = fields(1);
    const result = await p.run('phone_type', { into, text: '归档' });
    assert.match(result.text, /没输入/);
    assert.equal(writes, 0);
  }
});

test('phone: the same printed point works for inspection, preflight and action, within the original screen', async () => {
  const crops = [], taps = [];
  const read = async () => ({ size, items: [] });
  const p = createPhoneTools({ backend: {
    read, settle: read, picture: async () => ({ data: Buffer.from('visual') }),
    zoom: async (rect) => { crops.push(rect); return { data: Buffer.from('crop'), mediaType: 'image/png' }; },
    tap: (x, y) => taps.push([x, y]),
  } });
  const zoom = '[215, 315]';
  const out = await p.run('phone_look', { zoom });
  assert.ok(out.image);
  assert.deepEqual(crops, [{ x: 35, y: 135, w: 360, h: 360 }]);
  for (const target of [zoom, '(215,315)', [215, 315]]) {
    assert.match(await p.lands('phone_tap', { target }), /点 \(215,315\)/);
    assert.ok(!(await p.run('phone_tap', { target })).error);
  }
  for (const target of ['(215,315]', '[215,315,8]', '215,315', '[215,1300]', '(-1,120)', 'x(215,315)']) {
    assert.ok((await p.run('phone_tap', { target })).error);
  }
  assert.deepEqual(taps, Array(3).fill([215, 315]));
  assert.match((await p.run('phone_look', { zoom: '[215, 1300]' })).text, /之外/);
  assert.equal(crops.length, 1);
});

test('phone: the printed number tracks the original control. Quoted labels are literal, even if they look like references', async () => {
  let page = list(['[2]', '(200,400)'], 8);
  const read = async () => page, taps = [];
  const p = createPhoneTools({ backend: { read, settle: read, tap: (x, y) => taps.push([x, y]) }, sleep: async () => {} });
  await p.run('phone_look');
  for (const target of ['[2]', '(200,400)']) {
    assert.match(await p.lands('phone_tap', { target }), /同名文字/);
    assert.ok((await p.run('phone_tap', { target })).error);
  }
  for (const target of ['「[2]」', '「(200,400)」']) await p.run('phone_tap', { target });
  assert.match(await p.lands('phone_tap', { target: '[4]' }), /450,375/);
  page = list(['(200,400)', '[2]'], 8);
  await p.run('phone_tap', { target: '[4]' });
  page = list(['(200,400)', '[2]'], 9);
  assert.ok((await p.run('phone_tap', { target: '[4]' })).error);
  assert.deepEqual(taps, [[165, 220], [165, 375], [450, 220]]);
});

test('phone: one clickable control can name itself twice. Two controls with the same label still need a choice', async () => {
  const button = (y) => ({ flags: 'evc', desc: 'Go', bounds: [10, y, 230, y + 110],
    children: [{ flags: 'ev', text: 'Go', bounds: [20, y + 60, 220, y + 108] }] });
  let children = [button(200)];
  const read = async () => ({ window: 1, size, items: itemsFromNodes({ windows: [{ id: 1, root: { children } }] }) });
  const taps = [];
  const p = createPhoneTools({ backend: { read, settle: read, tap: (x, y) => taps.push([x, y]) }, sleep: async () => {} });
  const out = await p.run('phone_look');
  assert.equal(out.text.match(/「Go」/g).length, 1);
  for (const target of ['Go', '[1]', 1]) await p.run('phone_tap', { target });
  children = [button(200), button(450)];
  assert.ok((await p.run('phone_tap', { target: 1 })).error);
  assert.match((await p.run('phone_tap', { target: 'Go' })).text, /有 2 个/);
  assert.deepEqual(taps, Array(3).fill([120, 255]));
});

test('phone: only addresses are interpreted for input and gestures', async () => {
  const calls = [];
  const read = async () => ({ size, items: [{ type: 'EditText', words: 'Name', x: 120, y: 330 }] });
  const p = createPhoneTools({ backend: {
    read, settle: read, tap: (...xy) => calls.push(xy), type: (s) => { calls.push(s); return { verified: true }; },
    gesture: ({ points }) => { calls.push(points); return 300; },
  }, sleep: async () => {} });
  await p.run('phone_look');
  await p.run('phone_type', { into: '[1]', text: '[23,42]' });
  await p.run('phone_swipe', { on: '(35,220)', via: ['[60,330]'], to: '[1]' });
  assert.deepEqual(calls, [[120, 330], '[23,42]', [{ x: 35, y: 220 }, { x: 60, y: 330 }, { x: 120, y: 330 }]]);
});

test('phone: replacing a focused field skips the extra touch. An explicit caret or append still taps', async () => {
  const item = { words: 'title', type: 'EditText', x: 200, y: 170, w: 400, h: 90, focused: true, control: { rid: 'title' } };
  const read = async () => ({ size, items: [item] });
  for (const [into, append, taps] of [[1, false, 0], ['title', false, 0], [1, true, 1], [[200, 170], false, 1]]) {
    const log = [];
    const p = createPhoneTools({ backend: {
      read, settle: read, tap: () => log.push('tap'), type: () => { log.push('write'); return { verified: true }; },
    }, sleep: async () => {} });
    await p.run('phone_look');
    await p.run('phone_type', { into, append, text: 'wind' });
    assert.deepEqual(log, taps ? ['tap', 'write'] : ['write']);
  }
});

test('phone: the most recent detail is the evidence for the point inside it', async () => {
  const size = { width: 600, height: 1000, rotation: 0 };
  for (const after of ['old', 'current']) {
    let mark = 'old', taps = 0;
    const read = async () => ({ size, items: [] });
    const picture = async () => ({ data: Buffer.from(mark), mediaType: 'image/png' });
    const p = createPhoneTools({ backend: {
      read, settle: read, picture, sameRegion, tap: () => taps++,
      zoom: async (area) => ({ ...area, scale: 3, ...await picture() }),
    } });
    await p.run('phone_look');
    const target = [210, 530];
    mark = 'current';
    await p.run('phone_look', { zoom: target });
    mark = after;
    const result = await p.run('phone_tap', { target });
    assert.equal(taps, after === 'current' ? 1 : 0);
    if (!taps) assert.ok(result.error && result.image);
  }
});

test('phone: inspecting a long label can read the original beyond the list preview', async () => {
  const title = '组'.repeat(44) + '00152';
  const p = createPhoneTools({ backend: {
    read: async () => ({ size, items: [{ type: 'TextView', x: 200, y: 340, words: title }] }),
    zoom: async () => ({ data: Buffer.from('crop'), mediaType: 'image/png' }),
  } });
  assert.ok(!(await p.run('phone_look')).text.includes(title));
  assert.ok((await p.run('phone_look', { zoom: 1 })).text.includes(title));
});

test('phone: zoom keeps the context of the chosen point, including a small change outside the crop', async () => {
  const pixels = Buffer.alloc(size.width * size.height * 3);
  const mark = (x, y, n) => { pixels[(y * size.width + x) * 3] = n; };
  const read = async () => ({ size, items: [], window: 4 });
  const picture = async () => ({ data: encodePng({ ...size, pixels, bpp: 3 }), mediaType: 'image/png' });
  const hits = [];
  const p = createPhoneTools({ backend: {
    read, settle: read, picture, sameRegion, tap: (...point) => hits.push(point),
    zoom: async (area, expected, source) => {
      const z = zoomPng((source ?? await picture()).data, area, expected);
      return { ...z, data: z.png, mediaType: 'image/png' };
    },
  } });
  const target = [410, 510];
  await p.run('phone_look');
  await p.run('phone_look', { zoom: target });
  mark(42, 510, 33);
  assert.match(await p.lands('phone_tap', { target }), /附近已变/);
  assert.ok((await p.run('phone_tap', { target })).error);
  assert.equal(hits.length, 0);
  // The name changes before the next detail. Include it, using the same pixels as the tap check.
  for (const x of [42, 43]) for (const y of [510, 511]) mark(x, y, 100);
  const detail = await p.run('phone_look', { zoom: target });
  assert.ok(decodePng(detail.image.data).pixels.includes(100));
  assert.ok(!(await p.run('phone_tap', { target })).error);
  await p.run('phone_look', { zoom: target });
  mark(42, 510, 33);
  assert.ok((await p.run('phone_tap', { target })).error);
  await p.run('phone_look', { zoom: target });
  mark(42, 945, 110);
  assert.ok(!(await p.run('phone_tap', { target })).error);
  assert.deepEqual(hits, [target, target]);
  // No overview yet in this session. A direct detail also has a row.
  const session = {};
  await p.run('phone_look', { zoom: target }, session);
  mark(42, 510, 150);
  assert.ok((await p.run('phone_tap', { target }, session)).error);
  assert.equal(hits.length, 2);
});
