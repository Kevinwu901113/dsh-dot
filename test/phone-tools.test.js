// dsh-dot/phone/tools: the seven tools over a fake backend standing in for mobilecli/adb, and what they say they land on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPhoneTools, layout, screenText, findApp, toolDefs, LINES_MAX, UNTIL_MAX } from '../src/phone/tools.js';
import { PHONE_TOOLS } from '../src/tool-prefixes.js';
import { registerLands, hasLands, lands } from '../src/lands.js';
import { itemsFromNodes } from '../src/phone/typing.js';
import { money } from '../src/trunk/gate.js';
import { encodePng, screenPicture } from '../src/phone/phone.js';

test('the original screen and the frame must share a coordinate system', async () => {
  let size = { width: 1080, height: 2400, rotation: 0 };
  const tools = createPhoneTools({ backend: {
    read: async () => ({ size, items: CHAT, app: { pkg: 'test', name: 'app' } }),
    picture: async (previous) => {
      size = { width: 2400, height: 1080, rotation: 1 };
      const data = encodePng({ ...size, bpp: 3, pixels: Buffer.alloc(size.width * size.height * 3) });
      return screenPicture({ data, mediaType: 'image/png' }, previous);
    },
  } });
  const stale = await tools.run('phone_look', { image: true });
  assert.ok(stale.error && !stale.image);
  assert.match(stale.text, /方向或尺寸已变/);
  assert.ok((await tools.run('phone_look', { image: true })).image);
});

test('a truncated frame is not presented as a screen or taken as a failed touch', async () => {
  const png = encodePng({ width: 20, height: 30, bpp: 3, pixels: Buffer.alloc(1800) });
  let sent = 0;
  const tools = createPhoneTools({ backend: {
    read: async () => ({ items: CHAT, app: { pkg: 'test', name: 'app' } }),
    picture: async (size) => screenPicture({ data: png.subarray(0, 33), mediaType: 'image/png' }, size),
    tap: async () => { sent++; },
  }, sleep: async () => {} });
  const bad = await tools.run('phone_look', { image: true });
  assert.ok(bad.error && !bad.image);
  const action = await tools.run('phone_tap', { target: [300, 600], image: true });
  assert.ok(!action.error && !action.image);
  assert.match(action.text, /没取到截图/);
  assert.equal(sent, 1);
});

test('native screenshots preserve a Uint8Array view, including its offset and length', () => {
  const size = { width: 20, height: 30, rotation: 1 };
  const data = encodePng({ ...size, bpp: 3, pixels: Buffer.alloc(1800) });
  const bytes = new Uint8Array(data.length + 6);
  bytes.set(data, 3);
  const shot = { data: bytes.subarray(3, 3 + data.length), mediaType: 'image/png' };
  const checked = screenPicture(shot, size);
  assert.deepEqual(checked.data, data);
  assert.equal(checked.data.buffer, bytes.buffer);
  assert.throws(() => screenPicture({ ...shot, data: bytes.subarray(3, 35) }, size), /没取到截图/);
  assert.equal(screenPicture({ ...shot, data }, size).data, data);
});

test('native captures also reject a turn during recognition or a canvas crop', async () => {
  const size = { width: 20, height: 30, rotation: 0 };
  const read = async () => ({ size, items: [], window: 7, app: { pkg: 'test', name: 'app' } });
  const shot = (width, height) => ({
    data: encodePng({ width, height, bpp: 3, pixels: Buffer.alloc(1800) }), mediaType: 'image/png',
  });
  let frames = 0, taps = 0, crops = 0;
  const tools = createPhoneTools({ backend: {
    read, settle: read, tap: () => taps++, zoom: () => crops++,
    picture: async (current) => screenPicture(++frames === 1 ? shot(20, 30) : shot(30, 20), current),
    recognize: async () => [['A', .1, .1, .2, .2]],
    sameRegion: () => true,
  } });
  const result = await tools.run('phone_tap', { target: 'A' });
  assert.ok(result.error && !result.image);
  assert.equal(frames, 2);
  const crop = await tools.run('phone_look', { zoom: [10, 15] });
  assert.ok(crop.error && !crop.image);
  assert.equal(frames, 3);
  assert.equal(taps + crops, 0);
});

test('a point cannot follow a different control into the same place before lands', async () => {
  const button = (words, x) => ({ words, x, y: 720, w: 160, h: 80, type: B, control: { type: B, name: words } });
  const f = fake({ screens: { chat: [button('A', 300), button('B', 600)], changed: [button('B', 300), button('A', 600)] } });
  await f.run('phone_look');
  f.state.at = 'changed';
  const args = { target: [300, 720] };
  assert.match(await f.tools.lands('phone_tap', args), /变/);
  assert.ok((await f.run('phone_tap', args)).error);
  assert.deepEqual(f.calls, []);
  await f.run('phone_tap', args);
  assert.deepEqual(f.calls, [['tap', 300, 720]]);
});

test('a point is bound to its control, not the entire screen', async () => {
  const control = { type: B, name: 'A', row: 'first' };
  const button = { x: 300, y: 720, w: 160, h: 80, type: B, words: 'A', control };
  const f = fake({ screens: { chat: [button], changed: [button, { words: 'time', x: 300, y: 300 }] } });
  await f.run('phone_look');
  f.state.at = 'changed';
  await f.run('phone_tap', { target: [300, 720] });
  assert.deepEqual(f.calls, [['tap', 300, 720]]);
  button.control = { ...control, row: 'second' };
  assert.ok((await f.run('phone_type', { into: [300, 720], text: 'x' })).error);
  assert.deepEqual(f.calls, [['tap', 300, 720]]);
});

const B = 'android.widget.Button', E = 'android.widget.EditText';
const CHAT = [
  { words: '9:41', x: 80, y: 40 }, // the status bar
  { words: '返回', x: 60, y: 150, w: 100, h: 100, type: 'android.widget.ImageButton' },
  { words: '张三', x: 540, y: 150 },
  { words: '在吗', x: 300, y: 600 },
  { words: '', x: 480, y: 2250, w: 700, h: 120, type: E, focused: true },
  { words: '发送', x: 980, y: 2250, w: 160, h: 100, type: B },
];

/** A phone that shows `screens[at]` and moves on as each action says (`on`: action → index of the next screen, or a function). */
function fake({ screens = { chat: CHAT }, at = 'chat', app = { pkg: 'com.tencent.mm', name: '微信' }, apps = [{ pkg: 'com.tencent.mm', name: '微信' }, { pkg: 'com.xingin.xhs', name: '小红书' }, { pkg: 'com.eg.android.AlipayGphone', name: '支付宝' }], on = {} } = {}) {
  const calls = [];
  let t = 1_000_000, reads = 0, field = '';
  const state = { at, app, field };
  const move = (what, ...args) => { calls.push([what, ...args]); const to = on[what]; const next = typeof to === 'function' ? to(...args) : to; if (next) state.at = next; };
  const backend = {
    ready: () => state.off ?? '',
    read: async () => { reads++; const items = state.unread ? null : screens[state.at].map((i) => (i.type === E && i.focused ? (state.pw ? { ...i, words: '••••', password: true } : { ...i, words: state.field }) : i)); if (!items) throw new Error('dump failed'); return { items, app: state.app }; },
    size: async () => ({ width: 1080, height: 2400 }),
    apps: async () => apps,
    tap: async (x, y) => move('tap', x, y), doubleTap: async (x, y) => move('doubleTap', x, y), longPress: async (x, y, ms) => move('longPress', x, y, ms),
    swipe: async (...p) => move('swipe', ...p), drag: async (...p) => move('drag', ...p), key: async (k) => move('key', k),
    gesture: async ({ beforeUp, ...g }) => { calls.push(['gesture', g]); if (state.during) { const back = state.at; state.at = state.during; await beforeUp?.(); state.at = back; } else await beforeUp?.(); const to = on.gesture; if (to) state.at = to; return 3400; },
    launch: async (pkg) => move('launch', pkg), stop: async (pkg) => move('stop', pkg), openLink: async (url) => move('openLink', url),
    type: async (text, opts) => { calls.push(['type', text, opts]); if (opts.clear) state.field = ''; if (!state.deaf) state.field += text; if (opts.submit && !state.deaf) move('enter'); return state.deaf ? { typed: [...text].length, verified: false, field: state.field } : { typed: [...text].length, verified: true, field: state.field, ...(opts.submit ? { submitted: true } : {}) }; },
    picture: async () => { move('picture'); return { data: Buffer.from('jpeg'), mediaType: 'image/jpeg' }; },
    zoom: async (region) => { calls.push(['zoom', region]); return { data: Buffer.from('png'), mediaType: 'image/png', scale: 2 }; },
  };
  const tools = createPhoneTools({ backend, sleep: async (ms) => { t += ms; }, now: () => t, secret: (app) => `pw-of-${app}` });
  return { tools, calls, state, reads: () => reads, tick: (ms = 5000) => { t += ms; }, run: (n, i) => tools.run(n, i) };
}
const lines = (r) => r.text.split('\n');

test('phone: checking and acting use the caller’s numbers on the current screen', async () => {
  const row = (words, y) => ({ words, x: 400, y, type: B });
  const f = fake({ screens: { chat: [row('甲', 200), row('乙', 300)], moved: [row('乙', 200), row('甲', 300)] } });
  const a = {}, b = {};
  await f.tools.run('phone_look', {}, a);
  f.state.at = 'moved';
  await f.tools.run('phone_look', {}, b);
  assert.match(await f.tools.lands('phone_tap', { target: 1 }, a), /甲.*400,300/);
  assert.match(await f.tools.lands('phone_tap', { target: 1 }, b), /乙.*400,200/);
  await f.tools.run('phone_tap', { target: 1 }, a);
  assert.deepEqual(f.calls, [['tap', 400, 300]]);
  assert.ok((await f.tools.run('phone_tap', { target: 1 }, {})).error);
  assert.equal(f.calls.length, 1);
});

test('phone: a target that moved after the check is found again before touching the screen', async () => {
  const row = (words, y) => ({ words, x: 180, y, type: B });
  const f = fake({ screens: { chat: [row('展开', 350)], next: [row('重置', 350), row('展开', 450)] } });
  const action = { target: 1 };
  await f.run('phone_look', {});
  assert.match(await f.tools.lands('phone_tap', action), /展开.*180,350/);
  f.state.at = 'next';
  f.tick(50);
  await f.run('phone_tap', action);
  assert.deepEqual(f.calls, [['tap', 180, 450]]);
});

test('phone: a number or a point shown in one app cannot select a lookalike in another', async () => {
  for (const target of [5, [980, 2250]]) {
    const f = fake(), a = {};
    await f.tools.run('phone_look', {}, a);
    f.state.app = { pkg: 'another.app' };
    await f.tools.run('phone_look', {}, {});
    const r = await f.tools.run('phone_tap', { target }, a);
    assert.ok(r.error);
    assert.deepEqual(f.calls, []);
  }
});

test('phone: a point outside the screen is neither cropped nor touched, even midway through a gesture', async () => {
  const f = fake();
  for (const zoom of [[1080, 100], [200, -1], [50, 2399.9]]) {
    const r = await f.run('phone_look', { zoom });
    assert.ok(r.error && !r.image);
    assert.match(r.text, /1080×2400/);
  }
  assert.ok((await f.run('phone_tap', { target: [-1, 0] })).error);
  for (const target of [[null, 50], ['8', 50], [1, true]]) assert.ok((await f.run('phone_tap', { target })).error);
  assert.ok((await f.run('phone_swipe', { on: [5, 5], via: [[12, 2400]], to: [9, 7] })).error);
  assert.deepEqual(f.calls, []);
  assert.ok((await f.run('phone_look', { zoom: [1079, 2399] })).image);
  await f.run('phone_tap', { target: [0, 0] });
  assert.deepEqual(f.calls.at(-1), ['tap', 0, 0]);
});

test('phone: an omitted number becomes usable only when it is offered for disambiguation', async () => {
  const rows = Array.from({ length: LINES_MAX + 2 }, (_, i) => ({ words: (i < LINES_MAX ? '目录' : '选项') + i, x: 300, y: 200 + i * 30 }));
  const f = fake({ screens: { chat: rows } }), target = LINES_MAX + 1;
  await f.run('phone_look', {});
  assert.ok((await f.run('phone_tap', { target })).error);
  assert.deepEqual(f.calls, []);
  const choices = await f.run('phone_tap', { target: '选项' });
  assert.ok(choices.error && choices.text.includes(`[${target}]`));
  assert.ok(!(await f.run('phone_tap', { target })).error);
  assert.deepEqual(f.calls, [['tap', 300, 200 + LINES_MAX * 30]]);
});

test('phone tools: coordinates refer to the display shown, including a turn through 180 degrees', async () => {
  let size = { width: 900, height: 1600, rotation: 0 }, reads = 0;
  const taps = [];
  const tools = createPhoneTools({ backend: {
    read: async () => { reads++; return { items: [{ x: 1420, y: 450, words: 'edge' }], size }; },
    settle: async () => ({ items: [], size }),
    picture: async () => ({ data: Buffer.from('jpg'), mediaType: 'image/jpeg' }),
    tap: async (x, y) => taps.push([x, y]),
  } });
  const first = await tools.run('phone_look', { image: true });
  assert.match(first.text, /900×1600/);
  assert.doesNotMatch(first.text, /edge/);
  size = { width: 1600, height: 900, rotation: 1 };
  assert.match(await tools.lands('phone_tap', { target: [410, 500] }), /方向或尺寸已变/);
  const changed = await tools.run('phone_tap', { target: [410, 500] });
  assert.ok(changed.error && changed.image);
  assert.match(changed.text, /方向或尺寸已变/);
  assert.match(changed.text, /edge/);
  assert.match(changed.text, /1600×900/);
  assert.equal(taps.length, 0);
  const target = [1420, 450];
  const before = reads;
  await tools.lands('phone_tap', { target });
  assert.ok(!(await tools.run('phone_tap', { target })).error);
  assert.deepEqual(taps, [target]);
  assert.equal(reads, before + 2, 'one check, one fresh read at execution');
  size = { ...size, rotation: 3 };
  const turned = await tools.run('phone_look', { zoom: target });
  assert.ok(turned.error && turned.image);
  assert.match(turned.text, /方向或尺寸已变/);
});

test('phone tools: an empty accessibility tree says nothing about changes in a picture', async () => {
  const f = fake({ screens: { chat: [] } });
  assert.ok((await f.run('phone_look', {})).image);
  assert.match((await f.run('phone_look', { image: false })).text, /phone_look 带 image/);
  for (const input of [{ image: true }, { zoom: [450, 850] }]) {
    const r = await f.run('phone_look', input);
    assert.ok(r.image);
    assert.match(r.text, /无可读控件/);
    assert.doesNotMatch(r.text, /和上次一样|phone_look 带 image/);
  }
});

test('phone tools: the screen as text — app first, [n] kind「words」(x,y) at the centre, status bar dropped, top to bottom; the cap and what is off the screen in one line', async () => {
  const f = fake();
  const r = await f.run('phone_look', {});
  assert.deepEqual(lines(r), ['微信（com.tencent.mm）', '[1] 按钮「返回」(60,150)', '[2] 字「张三」(540,150)', '[3] 字「在吗」(300,600)', '[4] 输入框「」(480,2250) ←光标', '[5] 按钮「发送」(980,2250)']);
  // many things, some below the screen: 60 listed, the rest said in one line
  const many = Array.from({ length: 75 }, (_, i) => ({ words: `第${i + 1}条`, x: 540, y: 200 + i * 30 }));
  const v = layout([...many, { words: '更下面', x: 540, y: 3000 }, { words: '右边外面', x: 1500, y: 500 }], { width: 1080, height: 2400 });
  const text = screenText(v).split('\n');
  assert.equal(text.length, LINES_MAX + 1);
  assert.equal(text[0], '[1] 字「第1条」(540,200)');
  assert.equal(text.at(-1), `（还有 17 个没列出：屏幕下面 2 个、屏幕左右外面 1 个、超出 ${LINES_MAX} 行的 14 个）`);
  // the same words at the same place once; states said
  assert.deepEqual(screenText(layout([{ words: 'A', x: 100, y: 500 }, { words: 'A', x: 104, y: 503 }, { words: '开', x: 900, y: 500, type: 'android.widget.Switch', checked: true, disabled: true }])).split('\n'), ['[1] 字「A」(100,500)', '[2] 开关「开」(900,500) 已勾上 点不了']);
  // a screen that cannot be read says so, and still names the app
  f.state.unread = true;
  assert.match((await f.run('phone_look', {})).text, /^（看不出前台是哪个 App）\n（屏幕读不出来/);
});

test('phone: an edge-to-edge app and the status bar may have text at the same height', () => {
  const win = (type, text) => ({ type, id: type, root: { flags: 'ev', text, bounds: [8, 12, 292, 172] } });
  const items = itemsFromNodes({ windows: [win(3, '9:41'), win(1, 'Viewfinder')] });
  assert.equal(screenText(layout(items, { window: 1 })), '[1] 字「Viewfinder」(150,92)');
  assert.equal(layout(items).list.length, 0);
});

test('phone tools: a tap by number, by text or at [x,y] presses the element\'s centre found again in a fresh read; every action answers with the new screen', async () => {
  const sent = [...CHAT.slice(0, 4), { words: '你好', x: 780, y: 760 }, ...CHAT.slice(4)];
  const f = fake({ screens: { chat: CHAT, sent }, on: { tap: (x) => (x === 980 ? 'sent' : null) } });
  await f.run('phone_look', {});
  const r = await f.run('phone_tap', { target: 5 });
  assert.deepEqual(f.calls.at(-1), ['tap', 980, 2250]);
  assert.equal(lines(r)[0], '微信（com.tencent.mm） 点了 [5] 按钮「发送」(980,2250)');
  assert.ok(lines(r).includes('[4] 字「你好」(780,760)'), 'the screen after it');
  // by its words: found where it is now
  await f.run('phone_tap', { target: '发送' });
  assert.deepEqual(f.calls.at(-1), ['tap', 980, 2250]);
  assert.equal(lines(await f.run('phone_tap', { target: 6 }))[0], '微信（com.tencent.mm） 点了 [6] 按钮「发送」(980,2250)');
  // nothing changed that can be read: said as exactly that — the words, not the pixels (a picture or a page may have moved)
  assert.equal(lines(await f.run('phone_tap', { target: '发送' }))[1], '屏幕上读得出的字和上次一样，图像可能有变化。');
  // at a point: what is there is named; hold and twice
  assert.equal(lines(await f.run('phone_tap', { target: [990, 2260], hold: 2 }))[0], '微信（com.tencent.mm） 按住 (990,2260)，那里是 [6] 按钮「发送」(980,2250) 2 秒');
  assert.deepEqual(f.calls.at(-1), ['longPress', 990, 2260, 2000]);
  await f.run('phone_tap', { target: [10, 1200], twice: true });
  assert.deepEqual(f.calls.at(-1), ['doubleTap', 10, 1200]);
});

test('phone tools: a stale number, words not there, words there twice — nothing pressed, the current screen and one sentence', async () => {
  const moved = [CHAT[1], { words: '设置', x: 540, y: 400 }];
  const f = fake({ screens: { chat: [...CHAT, { words: '发送', x: 500, y: 900 }], moved } });
  await f.run('phone_look', {});
  const two = await f.run('phone_tap', { target: '发送' });
  assert.equal(two.error, true);
  assert.equal(lines(two)[0], '微信（com.tencent.mm） 没做：「发送」有 2 个：[4] 字「发送」(500,900)、[6] 按钮「发送」(980,2250)。照抄一个 [号]，保留方括号。');
  assert.equal(lines(two)[1], '[1] 按钮「返回」(60,150)', 'the screen comes with it');
  const none = await f.run('phone_tap', { target: '张四' });
  assert.match(lines(none)[0], /没做：屏幕上没有「张四」。.*方括号/);
  f.state.at = 'moved'; f.tick();
  const stale = await f.run('phone_tap', { target: 6 });
  assert.match(lines(stale)[0], /没做：\[6\] 按钮「发送」\(980,2250\) 已经不在屏幕上了（屏幕变了）。下面是现在的屏幕，用新的号。$/);
  assert.ok(lines(stale).includes('[2] 字「设置」(540,400)'));
  assert.match(lines(await f.run('phone_tap', { target: 9 }))[0], /最近给你的屏幕上没有 \[9\]/);
  assert.equal(f.calls.filter((c) => c[0] === 'tap').length, 0, 'nothing pressed');
  assert.match(lines(await fake().run('phone_tap', { target: 3 }))[0], /还没给你看过屏幕/);
});

test('phone tools: keyboard focus is not a text cursor, including in a custom editor', () => {
  const node = (cls, flags, y) => ({ cls, flags, text: 'label', bounds: [80, y, 120, y + 40] });
  const items = itemsFromNodes({ windows: [
    { root: node(B, 'evcF', 140) }, { root: node('custom.View', 'evcFE', 230) },
  ] });
  const lines = screenText(layout(items)).split('\n');
  assert.match(lines[0], /按钮.*←焦点/);
  assert.match(lines[1], /输入框.*←光标/);
});

test('phone tools: typing reports the readback separately from Enter and from the current screen', async () => {
  const f = fake();
  f.state.field = '旧的';
  await f.run('phone_look', {});
  const r = await f.run('phone_type', { text: '鲸鱼娘 😀', into: 4, enter: true });
  assert.equal(r.receipt, '按了回车');
  assert.deepEqual(f.calls.slice(0, 2), [['tap', 480, 2250], ['type', '鲸鱼娘 😀', { clear: true, submit: true }]]);
  assert.equal(lines(r)[0], '微信（com.tencent.mm） 在 [4] 输入框「旧的」(480,2250) ←光标 里输入后回读「鲸鱼娘 😀」，按了回车');
  assert.ok(lines(r).includes('[4] 输入框「鲸鱼娘 😀」(480,2250) ←光标'));
  f.state.field = '鲸鱼娘 😀'; f.tick(); // the field holds other words than when it was shown
  await f.run('phone_look', {}); f.state.field = '鲸鱼娘'; f.tick();
  const focused = await f.run('phone_tap', { target: 4 });
  assert.equal(focused.error, undefined, 'a field is the same field whatever is typed in it now');
  assert.equal(focused.receipt, '点了 (480,2250)', 'the field contents stay out of the handoff');
  f.state.field = '鲸鱼娘 😀'; f.tick();
  await f.run('phone_type', { text: '!', append: true });
  assert.deepEqual(f.calls.at(-1), ['type', '!', { clear: false, submit: false }]);
  assert.equal(f.state.field, '鲸鱼娘 😀!');
  // account: that app's password, typed by the tool into a password box only, and never said
  const n = f.calls.length;
  const not = await f.run('phone_type', { account: '小红书' });
  assert.equal(not.error, true); assert.match(lines(not)[0], /没打：光标不在密码框里/); assert.equal(f.calls.length, n, 'nothing typed into a box that is not a password box');
  f.state.pw = true; f.tick();
  const pw = await f.run('phone_type', { account: '小红书', into: 4, enter: true });
  assert.equal(pw.receipt, '按了回车');
  assert.deepEqual(f.calls.slice(-3).map((c) => c[0]), ['tap', 'type', 'enter']); assert.deepEqual(f.calls.at(-2), ['type', 'pw-of-小红书', { clear: true, submit: true }]);
  assert.match(lines(pw)[0], /里已请求输入密码，按了回车$/); assert.ok(!pw.text.includes('pw-of'), 'the password is not in what comes back');
  f.state.pw = false; f.state.field = '鲸鱼娘 😀!'; f.tick();
  f.state.deaf = true;
  const no = await f.run('phone_type', { text: 'x', enter: true });
  assert.equal(no.receipt, undefined);
  assert.equal(no.error, undefined);
  assert.match(lines(no)[0], /未确认.*未按回车/);
  assert.doesNotMatch(no.text, /没打进去|再打/);
});

test('phone tools: swipe goes by the content (down: what is below — the finger moves up), until a text shows (bounded, stops at the end), and drags from on to to', async () => {
  const pages = { p0: [{ words: '第一页', x: 540, y: 600 }], p1: [{ words: '第二页', x: 540, y: 600 }], p2: [{ words: '目标', x: 540, y: 600 }] };
  const order = ['p0', 'p1', 'p2'];
  const f = fake({ screens: pages, at: 'p0', on: { swipe: () => order[Math.min(order.length - 1, order.indexOf(f.state.at) + 1)] } });
  const r = await f.run('phone_swipe', { direction: 'down' });
  const [, x1, y1, x2, y2] = f.calls.at(-1);
  assert.ok(x1 === x2 && y1 > y2, 'finger moves up');
  assert.equal(y1 - y2, 1200, 'half the screen by default');
  assert.equal(lines(r)[0], '微信（com.tencent.mm） 往下翻了一下');
  f.state.at = 'p0';
  await f.run('phone_look', {});
  const u = await f.run('phone_swipe', { direction: 'down', until: '目标', distance: 'long' });
  assert.equal(lines(u)[0], '微信（com.tencent.mm） 往下翻了 2 次，看到了「目标」');
  // not there: stops when the words on the screen no longer change — the end, or a picture or a page it cannot read
  const end = await f.run('phone_swipe', { direction: 'down', until: '没有的' });
  assert.equal(end.error, true);
  assert.match(lines(end)[0], /往下翻了 1 次，最后一次读得出的字没变（可能到头了，也可能这里是图片或网页、字读不出来），没看到「没有的」。$/);
  // a list that never ends: bounded
  const inf = fake({ screens: { a: [{ words: 'a', x: 1, y: 500 }], b: [{ words: 'b', x: 1, y: 500 }] }, at: 'a', on: { swipe: () => (inf.state.at === 'a' ? 'b' : 'a') } });
  assert.match(lines(await inf.run('phone_swipe', { direction: 'up', until: 'z' }))[0], new RegExp(`往上翻了 ${UNTIL_MAX} 次，还没看到「z」`));
  assert.equal(inf.calls.filter((c) => c[0] === 'swipe').length, UNTIL_MAX);
  const [, , uy1, , uy2] = inf.calls.at(-1);
  assert.ok(uy1 < uy2, 'up: the finger moves down');
  // a drag
  const d = fake();
  await d.run('phone_look', {});
  assert.equal(lines(await d.run('phone_swipe', { on: 3, to: [300, 1500] }))[0], '微信（com.tencent.mm） 从 [3] 字「在吗」(300,600) 拖到 (300,1500)');
  assert.deepEqual(d.calls.at(-1), ['drag', 300, 600, 300, 1500]);
  assert.match(lines(await d.run('phone_swipe', { to: 3 }))[0], /拖动要用 on/);
  // held, through a point, timed, staying before the release: one touch from the press to the release, and what it took is said
  const g = lines(await d.run('phone_swipe', { on: 3, to: [300, 1500], hold: true, via: [[500, 900]], seconds: 2, stay: 99 }))[0];
  assert.equal(g, '微信（com.tencent.mm） 在 [3] 字「在吗」(300,600) 按下，按住 1 秒，手指没抬，经过 1 个点拖到 (300,1500)，停了 10 秒，松开。整个过程 3.4 秒。');
  assert.deepEqual(d.calls.at(-1), ['gesture', { points: [{ x: 300, y: 600 }, { x: 500, y: 900 }, { x: 300, y: 1500 }], holdMs: 1000, moveMs: 2000, stayMs: 10000 }]);
  assert.match(lines(await d.run('phone_swipe', { on: 3, to: [300, 1500], via: ['没有这个'] }))[0], /没做/);
});

test('phone tools: keys; opening an app by name (or package, or a known label), fresh stops it first; a name not found lists the installed apps; a link', async () => {
  const f = fake();
  assert.equal(lines(await f.run('phone_key', { key: 'back' }))[0], '微信（com.tencent.mm） 按了返回键');
  assert.deepEqual(f.calls.at(-1), ['key', 'BACK']);
  await f.run('phone_key', { key: 'delete' });
  assert.deepEqual(f.calls.at(-1), ['key', 'BACKSPACE']);
  assert.equal((await f.run('phone_key', { key: 'enter' })).receipt, '按了回车');
  assert.match(lines(await f.run('phone_key', { key: 'power' }))[0], /key 填 back/);
  assert.equal(lines(await f.run('phone_open', { app: '小红书', fresh: true }))[0], '微信（com.tencent.mm） 已请求重启 小红书（com.xingin.xhs）');
  assert.deepEqual(f.calls.slice(-2), [['stop', 'com.xingin.xhs'], ['launch', 'com.xingin.xhs']]);
  await f.run('phone_open', { app: 'com.tencent.mm' });
  assert.deepEqual(f.calls.at(-1), ['launch', 'com.tencent.mm']);
  const none = await f.run('phone_open', { app: '抖音' });
  assert.equal(none.error, true);
  assert.match(lines(none)[0], /可打开的应用中没找到「抖音」。微信（com\.tencent\.mm）、小红书（com\.xingin\.xhs）、支付宝（com\.eg\.android\.AlipayGphone）/);
  assert.deepEqual(findApp([{ pkg: 'a.b', name: '微信' }, { pkg: 'c.d', name: '微信读书' }], '微信').app.pkg, 'a.b');
  assert.equal(findApp([{ pkg: 'com.xingin.xhs', name: 'rednote' }], '小红书').app.pkg, 'com.xingin.xhs', 'a label the plugin knows');
  assert.equal(findApp([{ pkg: 'a', name: '微信读书' }, { pkg: 'b', name: '微信输入法' }], '微信').many.length, 2);
  await f.run('phone_open', { link: 'https://example.com/x' });
  assert.deepEqual(f.calls.at(-1), ['openLink', 'https://example.com/x']);
});

test('phone tools: an optional picture uses the open, tap or wait result, without a second screen read', async () => {
  for (const [tool, args] of [['phone_open', { app: '微信' }], ['phone_open', { link: 'https://example.com' }], ['phone_tap', { target: '返回' }], ['phone_wait', { appear: '返回' }], ['phone_wait', { seconds: 1 }]]) {
    const plain = fake(), f = fake();
    const text = (await plain.run(tool, args)).text;
    assert.ok(!plain.calls.some(([name]) => name === 'picture'));
    const r = await f.run(tool, { ...args, image: true });
    assert.ok(r.text.startsWith(text));
    assert.equal(r.image.name, 'phone-screen');
    assert.deepEqual(f.calls, [...plain.calls, ['picture']]);
    assert.equal(f.reads(), plain.reads());
  }
});

test('phone tools: if the page changes during the picture, a previous number cannot press its replacement', async () => {
  const f = fake({ screens: { chat: CHAT, next: [{ ...CHAT.at(-1), words: '删除' }] }, on: { picture: 'next' } });
  assert.ok((await f.run('phone_wait', { seconds: 1, image: true })).image);
  await f.tools.lands('phone_tap', { target: 5 });
  assert.ok((await f.run('phone_tap', { target: 5, image: true })).error);
  assert.deepEqual(f.calls, [['picture']]);
});

test('phone tools: a missing picture leaves the tap intact, a timeout or uncertain tap takes no picture', async () => {
  const broken = () => { throw new Error('offline'); };
  const f = fake({ on: { picture: broken } });
  const r = await f.run('phone_tap', { target: '返回', image: true });
  assert.ok(!r.error && !r.image);
  assert.match(r.text, /返回[\s\S]*没取到截图/);
  assert.match(r.receipt, /点了.*返回/);
  assert.deepEqual(f.calls, [['tap', 60, 150], ['picture']]);
  const off = fake({ on: { tap: broken } });
  assert.ok((await off.run('phone_tap', { target: '返回', image: true })).error);
  assert.ok((await off.run('phone_wait', { appear: '未知', seconds: 1, image: true })).error);
  assert.deepEqual(off.calls, [['tap', 60, 150]]);
});

test('phone tools: wait for words to appear or go, bounded; plain seconds; look with a picture or a part enlarged', async () => {
  const f = fake({ screens: { loading: [{ words: '加载中', x: 540, y: 1200 }], done: [{ words: '完成', x: 540, y: 1200 }] }, at: 'loading' });
  const r0 = await f.run('phone_wait', { appear: '完成', seconds: 5 });
  assert.equal(r0.error, true);
  assert.match(lines(r0)[0], /等了 5 秒，没等到「完成」出现。$/);
  f.state.at = 'done';
  assert.match(lines(await f.run('phone_wait', { gone: '加载中' }))[0], /等到了「加载中」消失（0 秒）$/);
  assert.match(lines(await f.run('phone_wait', { seconds: 2 }))[0], /等了 2 秒$/);
  // a picture of the whole screen; a part of it enlarged, around the element
  const look = fake();
  const p = await look.run('phone_look', { image: true });
  assert.equal(p.image.mediaType, 'image/jpeg');
  assert.match(p.text, /整屏的截图在下面/);
  const z = await look.run('phone_look', { zoom: 5 });
  assert.equal(z.image.mediaType, 'image/png');
  assert.deepEqual(look.calls.at(-1), ['zoom', { x: 800, y: 2070, w: 360, h: 360 }]);
  assert.match(z.text, /放大了 \[5\] 按钮「发送」\(980,2250\) 周围（2 倍）/);
});

test('phone tools: what each call lands on — the app in front and the element the target resolves to, the app or link opened, never what is typed; leaving names no app; looking and waiting land nowhere', async () => {
  const f = fake();
  await f.run('phone_look', {});
  assert.equal(await f.tools.lands('phone_tap', { target: 5 }), '在 微信（com.tencent.mm） 里点 [5] 按钮「发送」(980,2250)');
  assert.equal(await f.tools.lands('phone_tap', { target: [300, 610], twice: true }), '在 微信（com.tencent.mm） 里连点两下 (300,610)，那里是 [3] 字「在吗」(300,600)');
  assert.equal(await f.tools.lands('phone_tap', { target: '张四' }), '在 微信（com.tencent.mm） 里点 "张四"（屏幕上没有）');
  assert.equal(await f.tools.lands('phone_type', { text: '你好', enter: true }), '在 微信（com.tencent.mm） 里往 [4] 输入框「」(480,2250) ←光标 打字，再按回车');
  assert.equal(await f.tools.lands('phone_swipe', { direction: 'down' }), '在 微信（com.tencent.mm） 里往下翻');
  assert.equal(await f.tools.lands('phone_key', { key: 'enter' }), '在 微信（com.tencent.mm） 里按回车');
  assert.equal(await f.tools.lands('phone_key', { key: 'home' }), '按 Home 键回桌面');
  assert.equal(await f.tools.lands('phone_open', { app: '支付宝' }), '打开 支付宝（com.eg.android.AlipayGphone）');
  assert.equal(await f.tools.lands('phone_open', { app: '抖音' }), '打开「抖音」（手机上没找到这个 App）');
  assert.equal(await f.tools.lands('phone_open', { link: 'alipays://platformapi/startapp' }), '打开链接 alipays://platformapi/startapp');
  assert.equal(await f.tools.lands('phone_look', {}), null);
  assert.equal(await f.tools.lands('phone_wait', { appear: 'x' }), null);
  // the check and the action each read the screen once
  const reads = f.reads();
  await f.tools.lands('phone_tap', { target: 5 });
  await f.run('phone_tap', { target: 5 });
  assert.equal(f.reads() - reads, 2 + 2 + 1, 'one read for the line and one for the tap, two to settle and one more because the screen is unchanged');
  f.state.off = '手机关着（他关的）';
  assert.equal(await f.tools.lands('phone_tap', { target: 5 }), '手机用不了：手机关着（他关的）');
  assert.deepEqual(await f.run('phone_tap', { target: 5 }), { error: true, text: '手机关着（他关的）' });
});

test('lands registry and the money rule: a tap by number on 确认支付 and a deep link through phone_open are refused; an ordinary tap goes on; a call with no line is judged on its input for links only', async () => {
  const pay = [{ words: '订单详情', x: 540, y: 300 }, { words: '确认支付', x: 540, y: 2100, w: 900, h: 140, type: B }];
  const f = fake({ screens: { pay }, at: 'pay', app: { pkg: 'com.shop', name: '某商城' } });
  const offs = PHONE_TOOLS.map((n) => registerLands(n, (input) => f.tools.lands(n, input)));
  try {
    assert.ok(PHONE_TOOLS.every(hasLands));
    await f.run('phone_look', {});
    const judge = async (tool, input) => money({ input, line: (await lands(tool, input)) ?? '' });
    assert.deepEqual(await judge('phone_tap', { target: 2 }), { what: '在 某商城（com.shop） 里点 [2] 按钮「确认支付」(540,2100)' }, 'by number: the line names the words');
    assert.ok(await judge('phone_open', { link: 'alipays://platformapi/startapp?appId=20000056' }));
    assert.equal((await judge('phone_open', { app: '支付宝' })).what, '打开 支付宝（com.eg.android.AlipayGphone）', 'a name becomes the package the list knows');
    assert.equal(await judge('phone_tap', { target: 1 }), null, 'an ordinary tap');
    assert.equal(await judge('phone_key', { key: 'back' }), null);
    f.state.app = { pkg: 'com.eg.android.AlipayGphone', name: '支付宝' };
    assert.ok(await judge('phone_swipe', { direction: 'down' }), 'inside a money app');
    assert.equal(await judge('phone_key', { key: 'home' }), null, 'leaving is let');
    assert.equal(await judge('phone_look', {}), null, 'looking is let');
    assert.equal(await judge('phone_wait', { appear: '成功' }), null, 'waiting is let');
    assert.match((await judge('phone_type', { text: '你好' })).what, /^在 支付宝（com\.eg\.android\.AlipayGphone） 里往 .* 打字$/, 'typing inside the money app: refused for the app, the words not in the line');
  } finally { for (const off of offs) off(); }
  assert.equal(hasLands('phone_tap'), false);
  assert.equal(await lands('phone_tap', {}), null);
  assert.deepEqual(money({ input: { url: 'weixin://dl/business' } }), { what: '打开一个付款的链接' });
  assert.equal(money({ input: { a: ['提交订单'] } }), null, 'words in the input are not where anything lands');
  assert.equal(money({ input: { query: '天气' } }), null);
});

test('phone tools: seven, each with a short Chinese description and its own parameters; none takes a device', () => {
  const defs = toolDefs();
  assert.deepEqual(defs.map((d) => d.name), PHONE_TOOLS);
  for (const d of defs) {
    assert.ok(d.description.length > 20 && d.description.length < 260, `${d.name}: ${d.description.length}`);
    assert.match(d.description, /[一-鿿]/);
    assert.ok(!('device' in d.parameters.properties));
    assert.doesNotMatch(d.description, /\{\w+\}/, `${d.name}: every placeholder filled`);
  }
});

test('phone tools: what shows only while the finger is down is said (read before the release); a point in a wide area is said as in it, not as on the thing at its centre', async () => {
  const T = 'android.widget.TextView';
  const home = [{ words: 'QQ', x: 170, y: 296, w: 160, h: 200, type: T }, { words: '主屏幕', x: 540, y: 1233, w: 1080, h: 2266, type: T }];
  const lifted = [...home, { words: '移除', x: 300, y: 150, w: 200, h: 90, type: T }, { words: '卸载', x: 780, y: 150, w: 200, h: 90, type: T }];
  const f = fake({ screens: { home, lifted, after: home }, at: 'home', app: { pkg: 'launcher', name: '桌面' } });
  await f.run('phone_look', {});
  f.state.during = 'lifted';
  const first = (await f.run('phone_swipe', { on: 1, to: [170, 700], hold: 1 })).text.split('\n')[0];
  assert.equal(first, '桌面（launcher） 手指按着没松的时候，屏幕上多出了：「移除」、「卸载」。 在 [1] 字「QQ」(170,296) 按下，按住 1 秒，手指没抬拖到 (170,700)，在字「主屏幕」这一大块里的空处，松开。整个过程 3.4 秒。');
  // a point beside a small element is still on it
  assert.match((await f.run('phone_swipe', { on: [180, 300], to: [170, 700] })).text.split('\n')[0], /^桌面（launcher） 从 \(180,300\)，那里是 \[1\] 字「QQ」\(170,296\) 拖到 \(170,700\)，在字「主屏幕」这一大块里的空处$/);
});

test('phone tools: after an action the screen is waited on briefly — two reads the same and it is given; one that settles as it was before the action is looked at once more; one that never stops is given when the time is up', async () => {
  const { createPhoneTools } = await import('../src/phone/tools.js');
  const mk = (screenAt) => {
    let t = 0, reads = 0, acted = null;
    const backend = { ready: () => '', size: async () => ({ width: 1080, height: 2400 }), apps: async () => [], tap: async () => { acted = t; },
      read: async () => { reads++; t += 400; return { items: [{ words: screenAt(acted === null ? -1 : t - acted), x: 100, y: 100 }], app: { pkg: 'a.b', name: 'A' } }; } };
    const tools = createPhoneTools({ backend, sleep: async (ms) => { t += ms; }, now: () => t });
    return { tools, t: () => t, reads: () => reads, acted: () => acted };
  };
  // changes at once: first read 550 ms after the tap, second 400 + 150 later, the same: given
  let f = mk((ms) => (ms < 0 ? '旧' : '新'));
  await f.tools.run('phone_look', {});
  let r0 = f.reads(), r = await f.tools.run('phone_tap', { target: [100, 100] });
  assert.equal(f.reads() - r0, 1 + 2, 'recheck the target, then two settling reads'); assert.ok(r.text.includes('新')); assert.ok(f.t() - f.acted() <= 1200, `${f.t() - f.acted()} ms`);
  // slow to change (1.2 s): the two reads that agree show the old screen, so it is looked at again — and the new one is given
  f = mk((ms) => (ms < 1200 ? '旧' : '新'));
  await f.tools.run('phone_look', {});
  r = await f.tools.run('phone_tap', { target: [100, 100] });
  assert.ok(r.text.includes('新'), r.text);
  // never the same twice: given when the time is up, not waited on for ever
  f = mk((ms) => `第${ms}`);
  await f.tools.run('phone_look', {});
  r0 = f.t(); await f.tools.run('phone_tap', { target: [100, 100] });
  assert.equal(f.acted() - r0, 400, 'a single pre-action read');
  assert.ok(f.t() - f.acted() <= 150 + 400 + 1200 + 150 + 400 + 50, `${f.t() - f.acted()} ms`);
});

test('screen: shared clickable containers keep interleaved columns together without changing target numbers', () => {
  const leaf = (text, x, y) => ({ flags: 'ev', text, bounds: [x, y, x + 10, y + 10] });
  const card = (text, x) => ({ flags: 'evc', children: [leaf(text, x, 200), leaf('相同', x, 400)] });
  const tree = { flags: 'evs', children: [card('甲', 100), card('乙', 500), leaf('页脚', 10, 600)] };
  const view = layout(itemsFromNodes({ windows: [{ type: 1, root: tree }] }));
  const lines = screenText(view).split('\n');
  assert.deepEqual(view.all.map(x => x.words), ['甲', '乙', '相同', '相同', '页脚']);
  assert.deepEqual(lines, [
    '[1] 字「甲」(105,205) [3] 字「相同」(105,405)',
    '[2] 字「乙」(505,205) [4] 字「相同」(505,405)',
    '[5] 字「页脚」(15,605)',
  ]);
  assert.equal(view.all[2].n, 3);
  assert.equal(view.all[2].x, 105);
  const flat = layout(view.all.map(({ group, ...it }) => it));
  assert.notEqual(view.sig, flat.sig);
  assert.equal(screenText(flat).split('\n').length, 5);
});

test('screen: a nested tap target and a scrolling region stop a group at the boundary', () => {
  const leaf = (text, y, flags = 'ev') => ({ text, flags, bounds: [100, y, 150, y + 20] });
  const root = { flags: 'evc', children: [
    leaf('标题', 200), leaf('另一个按钮', 300, 'evc'), leaf('说明', 400),
    { flags: 'evcs', children: [leaf('甲', 500), leaf('乙', 600)] },
  ] };
  const items = itemsFromNodes({ windows: [{ type: 1, root }] });
  assert.deepEqual(layout(items).rows.map(row => row.map(i => i.n)), [[1, 3], [2], [4], [5]]);
  assert.deepEqual(layout(items, { max: 2 }).rows.map(row => row.map(i => i.n)), [[1], [2]]);
});

test('screen: a state-only change cannot be reported as the same screen', () => {
  const item = { words: '同步', x: 120, y: 250, type: 'android.widget.Switch' };
  const before = layout([item]);
  for (const key of ['checked', 'selected', 'focused', 'disabled', 'password']) {
    const after = layout([{ ...item, [key]: true }]);
    assert.notEqual(screenText(before), screenText(after));
    assert.notEqual(before.sig, after.sig, key);
  }
  assert.notEqual(before.sig, layout([{ ...item, window: 2 }]).sig);
  assert.notEqual(before.sig, layout([{ ...item, control: { group: 1 } }]).sig);
  assert.notEqual(before.sig, layout([item, { ...item, y: 500 }], { max: 1 }).sig);
});

import { createValve } from '../src/trunk/gate.js';
const printedRow = (words='复诊', y=300, extra={}) => ({ words, x:320, y, type:B, ...extra });
const printedLabel = '[1] 按钮「复诊」(320,300)';
const quoteScreen = async (screen, ref=printedLabel) => {
  const f = fake({ screens: { chat: screen } });
  const v = await f.run('phone_look', {});
  assert.ok(lines(v).includes(ref));
  return f;
};

test('printed: the same ordinary tap reaches the same destination and receipt as its number', async () => {
  const a = await quoteScreen([printedRow()]), b = await quoteScreen([printedRow()]);
  const input = { target: printedLabel }, num = { target: '[1]' };
  assert.equal(await a.tools.lands('phone_tap', input), await b.tools.lands('phone_tap', num));
  assert.deepEqual(await a.run('phone_tap', input), await b.run('phone_tap', num));
  assert.deepEqual(a.calls, [['tap',320,300]]);
  assert.deepEqual(a.calls, b.calls);
});

test('printed: no inferred index from a partial, changed or padded string', async () => {
  for (const target of ['[1] 按钮「复诊」', printedLabel+' ', ' '+printedLabel,
      printedLabel.replace('300','301'), printedLabel.replace('复诊','复检'),
      printedLabel.replace(' ','\t'), printedLabel.replace('[1]','[2]'), '1']) {
    const f = await quoteScreen([printedRow()]);
    assert.ok((await f.run('phone_tap', {target})).error, target);
    assert.deepEqual(f.calls, []);
  }
});

test('printed: literal, quoted literal, numeric text, number and coordinate keep their meanings', async () => {
  for (const [target,y] of [['1',450], ['[1]',300], [1,300], ['复诊',300],
      ['「1」',450], ['[320,450]',450], [[320,450],450]]) {
    const f = await quoteScreen([printedRow(),printedRow('1',450)]);
    assert.ok(!(await f.run('phone_tap', {target})).error);
    assert.deepEqual(f.calls, [['tap',320,y]]);
  }
});

test('printed: explicit literal can select the literal even when it resembles a printed address', async () => {
  const f = await quoteScreen([printedRow(),printedRow(printedLabel,450)]);
  assert.ok((await f.run('phone_tap', {target:printedLabel})).error);
  assert.deepEqual(f.calls, []);
  await f.run('phone_tap', {target:'「'+printedLabel+'」'});
  assert.deepEqual(f.calls, [['tap',320,450]]);
});

test('printed: competing raw text, substring, split row or numerical label fails closed', async () => {
  for (const other of [
    printedRow(printedLabel,450), printedRow('标签'+printedLabel,450),
    printedRow(printedLabel.replace(' ','\t'),450), printedRow('[1]',450),
    printedRow(printedLabel.substring(4),450,{control:{row:printedLabel.substring(0,4)}}),
    printedRow('复诊',450)
  ]) {
    const f = await quoteScreen([printedRow(),other]);
    const args = {target:printedLabel};
    await f.tools.lands('phone_tap',args);
    assert.ok((await f.run('phone_tap',args)).error, other.words);
    assert.deepEqual(f.calls, []);
  }
});

test('printed: no access through another session or without an observation', async () => {
  const f = await quoteScreen([printedRow()]);
  assert.ok((await f.tools.run('phone_tap', {target:printedLabel}, {})).error);
  assert.deepEqual(f.calls, []);
  const g = fake({screens:{chat:[printedRow()]}});
  assert.ok((await g.run('phone_tap', {target:printedLabel})).error);
  assert.deepEqual(g.calls, []);
});

test('printed: fresh screen checks stop stale bindings after lands, including a spoofed literal', async () => {
  for (const items of [
    [printedRow('取消')], [printedRow('复诊',301)], [printedRow(),printedRow('复诊',450)],
    [printedRow(),printedRow(printedLabel,450)], [printedRow('复诊',300,{window:17})],
    [printedRow('复诊',300,{control:{rid:'old',row:'另一条'}})]
  ]) {
    const input = {target:printedLabel};
    const g = fake({screens:{chat:[printedRow()], next:items}});
    await g.run('phone_look', {});
    await g.tools.lands('phone_tap', input);
    g.state.at='next';
    assert.ok((await g.run('phone_tap',input)).error);
    assert.deepEqual(g.calls,[]);
  }
});

test('printed: app change or revoked judgement prevents the tap', async () => {
  const f = await quoteScreen([printedRow()]);
  const args = {target:printedLabel};
  await f.tools.lands('phone_tap',args);
  f.state.app = {pkg:'other.app'};
  assert.ok((await f.run('phone_tap',args)).error);
  assert.deepEqual(f.calls,[]);
  const g = await quoteScreen([printedRow()]);
  const input = {target:printedLabel};
  await g.tools.lands('phone_tap',input);
  assert.ok((await g.tools.run('phone_tap',input,undefined,{dotCurrent:()=>false})).error);
  assert.deepEqual(g.calls,[]);
});

test('printed: empty, masked, truncated, invisible-control and disabled content is not an alias', async () => {
  for (const row of [
    printedRow(''), printedRow('••••',300,{password:true}), printedRow('甲'.repeat(41)),
    printedRow('甲\u202e乙'), printedRow('复诊',300,{disabled:true}), printedRow('编辑',300,{type:E})
  ]) {
    const f = fake({screens:{chat:[row]}});
    const target = lines(await f.run('phone_look', {})).find(v=>v.startsWith('[1] '));
    assert.ok(target);
    const args = { target };
    await f.tools.lands('phone_tap', args);
    assert.ok((await f.run('phone_tap',args)).error);
    assert.deepEqual(f.calls,[]);
  }
});

test('printed: real valve refuses money on either reference and accepts an ordinary tap', async t => {
  const f = fake({screens:{chat:[printedRow('确认支付'),printedRow('复诊',450)]}});
  const caller = {};
  const display = lines(await f.tools.run('phone_look',{},caller));
  t.after(registerLands('phone_tap',(input,session)=>f.tools.lands('phone_tap',input,session)));
  const valve = createValve({audit:()=>{}});
  const a = await valve('phone_tap',{target:display.find(v=>v.startsWith('[1] '))},caller);
  const b = await valve('phone_tap',{target:'[1]'},caller);
  assert.ok(a);
  assert.equal(a,b);
  assert.equal(await valve('phone_tap',{target:display.find(v=>v.startsWith('[2] '))},caller),'');
  assert.deepEqual(f.calls,[]);
});

test('printed: independent counterexample for a lands check on an unresolved target', async t => {
  const button = printedRow('复诊', 300, {control:{rid:'action',type:B,name:'test',row:'立即支付'}});
  const f = fake({screens:{chat:[button], blocked:[printedRow('稍等')]}});
  const caller = {};
  const args = {target:printedLabel};
  await f.tools.run('phone_look',{},caller);
  t.after(registerLands('phone_tap',(input,session)=>f.tools.lands('phone_tap',input,session)));
  const valve = createValve({audit:()=>{}});
  assert.ok(await valve('phone_tap',args,caller));
  f.state.at = 'blocked';
  const denial = await valve('phone_tap',args,caller);
  f.state.at = 'chat';
  if (!denial) await f.tools.run('phone_tap',args,caller);
  assert.deepEqual(f.calls,[]);
});

test('printed: a successful check is scoped to one original argument, session, and display', async () => {
  const f = await quoteScreen([printedRow()]);
  const a = {target:printedLabel};
  await f.tools.lands('phone_tap',a);
  assert.ok((await f.run('phone_tap',{...a})).error);
  assert.deepEqual(f.calls, []);
  await f.tools.lands('phone_tap',a);
  await f.run('phone_look',{});
  assert.ok((await f.run('phone_tap',a)).error);
  assert.deepEqual(f.calls, []);
  await f.tools.lands('phone_tap',a);
  a.target = '[1]';
  assert.ok((await f.run('phone_tap',a)).error);
  assert.deepEqual(f.calls, []);
});

test('printed: distinct simultaneous checks never become a shared last address', async () => {
  const f = await quoteScreen([printedRow(),printedRow('复检',450)]);
  const a = {target:printedLabel};
  const b = {target:'[2] 按钮「复检」(320,450)'};
  await Promise.all([a,b].map((input)=>f.tools.lands('phone_tap',input)));
  await f.run('phone_tap',b);
  assert.deepEqual(f.calls,[['tap',320,450]]);
  assert.ok((await f.run('phone_tap',a)).error);
  assert.deepEqual(f.calls,[['tap',320,450]]);
});

test('printed: changed hidden action is rejected even with identical text and coordinates', async () => {
  const action = (row) => printedRow('复诊',300,{control:{rid:'action',type:B,name:'test',row}});
  const f = fake({screens:{chat:[action('普通')], next:[action('立即支付')]}});
  const a = {target:printedLabel};
  await f.run('phone_look',{});
  const line = await f.tools.lands('phone_tap',a);
  assert.match(line,/普通/);
  f.state.at = 'next';
  assert.ok((await f.run('phone_tap',a)).error);
  assert.deepEqual(f.calls,[]);
});

test('printed: a stale rejected alias must not become a raw literal', async () => {
  const f = fake({screens:{chat:[printedRow(),printedRow(printedLabel,450)], next:[printedRow(printedLabel,450)]}});
  const a = {target:printedLabel};
  await f.run('phone_look',{});
  await f.tools.lands('phone_tap',a);
  f.state.at = 'next';
  await f.run('phone_look',{});
  assert.ok((await f.run('phone_tap',a)).error);
  assert.deepEqual(f.calls,[]);
});

test('printed: baseline number retains hidden control context when the target vanishes', async t => {
  const button = printedRow('复诊',300,{control:{rid:'action',type:B,name:'test',row:'立即支付'}});
  const f = fake({screens:{chat:[button],blocked:[printedRow('稍等')]}});
  const caller = {};
  const a = {target:'[1]'};
  await f.tools.run('phone_look',{},caller);
  t.after(registerLands('phone_tap',(input,session)=>f.tools.lands('phone_tap',input,session)));
  const valve = createValve({audit:()=>{}});
  assert.ok(await valve('phone_tap',a,caller));
  f.state.at='blocked';
  assert.match(await valve('phone_tap',a,caller),/立即支付/);
  assert.deepEqual(f.calls,[]);
});

test('printed: transient app switch cannot rebind the alias when the window returns', async t => {
  const button = printedRow('复诊',300,{control:{rid:'action',type:B,name:'test',row:'立即支付'}});
  const f = fake({screens:{chat:[button]}});
  const caller = {};
  const args = {target:printedLabel};
  await f.tools.run('phone_look',{},caller);
  t.after(registerLands('phone_tap',(input,session)=>f.tools.lands('phone_tap',input,session)));
  const valve = createValve({audit:()=>{}});
  assert.ok(await valve('phone_tap',args,caller));
  const orig = f.state.app;
  f.state.app = {pkg:'other.app'};
  const blocked = await valve('phone_tap',args,caller);
  f.state.app = orig;
  if (!blocked) await f.tools.run('phone_tap',args,caller);
  assert.deepEqual(f.calls,[]);
});

test('printed: a changed gesture cannot use the original check', async () => {
  for (const changes of [{hold: 1}, {twice: true}]) {
    const f = await quoteScreen([printedRow()]);
    const args = {target: printedLabel};
    await f.tools.lands('phone_tap', args);
    Object.assign(args, changes);
    assert.ok((await f.run('phone_tap',args)).error);
    assert.deepEqual(f.calls, []);
  }
});

test('printed: a rotation cannot be mistaken for an unchanged address', async () => {
  const calls = [];
  let rotation = 0;
  const backend = {
    read: async () => ({ items: [printedRow()], app: {pkg: 'test', name: 'Test'},
      size: {width: 1080, height: 2400, rotation} }),
    tap: async (...args) => calls.push(args),
  };
  const tools = createPhoneTools({backend});
  const args = {target: printedLabel};
  await tools.run('phone_look', {});
  await tools.lands('phone_tap',args);
  rotation = 2;
  assert.ok((await tools.run('phone_tap',args)).error);
  assert.deepEqual(calls, []);
});

test('phone: the same control provides its accessible name at every tap address', async t => {
  const items = itemsFromNodes({ windows: [{ id: 3, root: {
    cls: B, text: '继续', desc: '立即支付', flags: 'cve', rid: 'action', bounds: [40, 256, 600, 344],
  } }] });
  const f = fake({ screens: { chat: items } });
  const session = {};
  const view = await f.tools.run('phone_look', {}, session);
  const row = lines(view).find(line => line.startsWith('[1] '));
  assert.ok(row && row.includes('继续') && !row.includes('立即支付'));
  t.after(registerLands('phone_tap', (args, caller) => f.tools.lands('phone_tap', args, caller)));
  const valve = createValve({ audit: () => {} });
  for (const target of [row, '[1]', 1, '继续', [320, 300]]) {
    assert.match(await valve('phone_tap', {target}, session), /立即支付/);
  }
  assert.deepEqual(f.calls, []);
});

test('phone: a checked control that changes its action needs a fresh decision at every address', async () => {
  const action = (name, row) => printedRow('复诊', 300, {
    control: { rid: 'action', type: B, name, row },
  });
  const chat = [action('查看', '我的')];
  for (const target of [printedLabel, '[1]', 1, '复诊', [320,300], '(320,300)']) {
    for (const next of [[action('改期', '我的')], [action('查看', '阿泽的')]]) {
      const f = fake({screens: {chat, next}});
      const a = {target};
      await f.run('phone_look', {});
      assert.match(await f.tools.lands('phone_tap', a), /复诊/);
      f.state.at = 'next';
      assert.ok((await f.run('phone_tap', a)).error);
      assert.deepEqual(f.calls, []);
    }
  }
});

test('phone: a control can move without changing its meaning during a tap', async () => {
  const row = {control: {rid: 'open', type: B, name: '查看', row: '我的'}};
  const chat = [printedRow('复诊', 300, row)];
  const next = [printedRow('取件', 300), printedRow('复诊', 450, row)];
  for (const target of ['复诊', 1]) {
    const f = fake({screens: {chat, next}});
    const a = {target};
    await f.run('phone_look', {});
    await f.tools.lands('phone_tap', a);
    f.state.at = 'next';
    assert.ok(!(await f.run('phone_tap', a)).error);
    assert.deepEqual(f.calls, [['tap',320,450]]);
  }
});

test('phone: an unresolved label turning up later needs its own check', async () => {
  const f = fake({screens: {chat: [printedRow('取件')], next: [printedRow()]}});
  const a = {target: '复诊'};
  await f.tools.lands('phone_tap', a);
  f.state.at = 'next';
  assert.ok((await f.run('phone_tap', a)).error);
  assert.deepEqual(f.calls, []);
  await f.tools.lands('phone_tap', a);
  assert.ok(!(await f.run('phone_tap', a)).error);
  assert.deepEqual(f.calls, [['tap',320,300]]);
});
