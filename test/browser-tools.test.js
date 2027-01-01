// dsh-dot/computer/browser: the three tools over a fake backend standing in for playwright-core over CDP, what they say
// they land on, and the valve's money rule reading that line.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserTools, outline, elLine, normalUrl, toolDefs, ACT_MAX, LOOK_MAX, DOWNLOADS } from '../src/computer/browser.js';
import { cdpEndpoint, createCdpBrowser } from '../src/computer/browser-cdp.js';
import { bashLands } from '../src/computer/vm.js';
import { COMPUTER_TOOLS } from '../src/tool-prefixes.js';
import { registerLands, lands } from '../src/lands.js';
import { money } from '../src/trunk/gate.js';

const SHOP = {
  url: 'https://shop.example.com/item/1', title: '猫抓板',
  tree: [{ role: 'generic', ref: 'e1', children: [
    { role: 'heading', name: '猫抓板', level: 1, ref: 'e2' },
    { role: 'paragraph', ref: 'e3', text: '瓦楞纸，耐抓。' },
    { role: 'searchbox', name: '搜索', ref: 'e4', placeholder: '搜商品' },
    { role: 'textbox', name: '登录密码', ref: 'e5' },
    { role: 'combobox', name: '颜色', ref: 'e6', children: [{ role: 'option', name: '红', selected: true }, { role: 'option', name: '蓝' }] },
    { role: 'checkbox', name: '记住我', ref: 'e7', checked: true },
    { role: 'button', name: '加入购物车', ref: 'e8' },
    { role: 'button', name: '立即支付', ref: 'e9' },
    { role: 'link', name: '评价 12', ref: 'e10', url: '/r' },
    { role: 'table', ref: 'e11', children: [{ role: 'row', ref: 'e12', children: [{ role: 'cell', name: '价格', ref: 'e13' }, { role: 'cell', name: '25 元', ref: 'e14' }] }] },
    { role: 'button', name: '附件', ref: 'e15' },
    { role: 'button', name: '不能点', ref: 'e16', disabled: true },
  ] }],
};
const CART = { url: 'https://shop.example.com/cart', title: '购物车', tree: [{ role: 'generic', ref: 'f2e1', children: [{ role: 'button', name: '去结算', ref: 'f2e2' }, { role: 'button', name: '删除', ref: 'f2e3' }] }] };

/** A browser that shows `pages[at]` and moves on as each action says (`on`: action → the next page's key, or a function). */
function fake({ pages = { shop: SHOP, cart: CART }, at = 'shop', on = {} } = {}) {
  const calls = [];
  let t = 1_000_000;
  const state = { at, values: {}, dialog: null, chooser: false, downloads: [], tabs: null };
  const move = (what, ...args) => { calls.push([what, ...args]); const to = on[what]; const next = typeof to === 'function' ? to(...args) : to; if (next) state.at = next; };
  const withValues = (n) => (Array.isArray(n) ? n.map(withValues) : n && typeof n === 'object' ? { ...n, ...(state.values[n.ref] !== undefined ? { text: state.values[n.ref] } : {}), ...(n.children ? { children: withValues(n.children) } : {}) } : n);
  const backend = {
    ready: () => state.off ?? '',
    read: async () => {
      if (state.unread) throw new Error('snapshot failed');
      if (state.turn && --state.turn.in <= 0) { state.at = state.turn.to; state.turn = null; }
      const p = pages[state.at];
      const tabs = state.tabs ?? [{ url: p.url, title: p.title }];
      return { url: p.url, title: p.title, tabs, tab: state.tab ?? 0, dialog: state.dialog, chooser: state.chooser, downloads: state.downloads.map((d) => ({ ...d })), tree: state.dialog ? null : withValues(p.tree) };
    },
    settle: async () => { calls.push(['settle']); },
    open: async (url) => move('open', url), back: async () => move('back'), forward: async () => move('forward'), reload: async () => move('reload'),
    newTab: async (url) => move('newTab', url), switchTab: async (i) => { move('switchTab', i); state.tab = i; },
    click: async (ref) => { if (state.covered) throw new Error('locator.click: Timeout 5000ms exceeded.\n  - <div class="cookie-banner">…</div> intercepts pointer events'); move('click', ref); },
    fill: async (ref, text) => { move('fill', ref, text); state.values[ref] = state.deaf ? '' : text; return state.values[ref]; },
    select: async (ref, text) => { move('select', ref, text); return [text]; },
    press: async (key, ref) => move('press', key, ref),
    hover: async (ref) => move('hover', ref), scrollTo: async (ref) => move('scrollTo', ref), scroll: async (dir) => move('scroll', dir),
    upload: async (ref, paths) => { move('upload', ref, paths); state.chooser = false; return paths; },
    dialog: async (accept) => { move('dialog', accept); state.dialog = null; },
    picture: async () => { move('picture'); return { data: Buffer.from('jpeg'), mediaType: 'image/jpeg' }; },
  };
  const tools = createBrowserTools({ backend, sleep: async (ms) => { t += ms; }, now: () => t, secret: (app) => `pw-of-${app}` });
  return { tools, calls, state, backend, run: (n, i) => tools.run(n, i), tick: (ms = 5000) => { t += ms; } };
}
const lines = (r) => r.text.split('\n');

test('browser: recheck ownership and signal after reading, resolving the password and filling before Enter', async () => {
  const f = fake();
  const session = {};
  let current = true;
  const exec = { dotCurrent: () => current };
  const read = f.backend.read;
  f.backend.read = async () => {
    const result = await read();
    current = false;
    return result;
  };
  for (const [tool, input] of [
    ['browser_act', { do: 'click', target: '加入购物车' }],
    ['browser_open', { tab: 1 }],
  ]) {
    current = true;
    assert.ok((await f.tools.run(tool, input, session, exec)).error);
  }
  assert.deepEqual(f.calls, []);
  f.backend.read = read;
  current = true;
  const tools = createBrowserTools({ backend: f.backend, secret: async () => {
    current = false;
    return 'synthetic';
  } });
  const password = { do: 'type', target: '登录密码', account: 'test', enter: true };
  assert.ok((await tools.run('browser_act', password, session, exec)).error);
  assert.deepEqual(f.calls, []);
  const controller = new AbortController();
  const fillField = f.backend.fill;
  f.backend.fill = async (...args) => {
    const value = await fillField(...args);
    controller.abort();
    return value;
  };
  const reply = await tools.run('browser_act', { do: 'type', target: '搜索', text: '猫', enter: true }, session, { signal: controller.signal });
  assert.ok(reply.error);
  assert.deepEqual(f.calls, [['fill', 'e4', '猫']]);
  assert.ok((await tools.run('browser_open', { url: 'reload' }, session, { signal: controller.signal })).error);
  assert.deepEqual(f.calls, [['fill', 'e4', '猫']]);
});

test('browser: the CDP adapter checks again after connecting, creating a tab, retrying a select and resolving the upload field', async () => {
  let current = true;
  const check = () => { if (!current) throw new Error('stale'); };
  const calls = [];
  const locator = {
    click: async () => calls.push('click'),
    fill: async () => calls.push('fill'),
    selectOption: async () => { calls.push('select'); current = false; throw new Error('label unavailable'); },
    evaluate: async () => true,
  };
  const session = {
    async send(method) {
      calls.push(method);
      if (method === 'DOM.getDocument') return { root: { nodeId: 1 } };
      if (method === 'DOM.querySelector') { current = false; return { nodeId: 2 }; }
    },
    detach: async () => {},
  };
  const page = {
    on() {}, isClosed: () => false, locator: () => locator,
    goto: async () => calls.push('goto'),
    context: () => ({ newCDPSession: async () => session }),
  };
  const context = {
    pages: () => [page], on() {},
    newPage: async () => { calls.push('newPage'); current = false; return page; },
  };
  const connection = {
    isConnected: () => true, contexts: () => [context], on() {},
    newBrowserCDPSession: async () => ({ on() {}, send: async () => {} }),
  };
  const backend = createCdpBrowser({
    endpoint: async () => ({ url: 'fixture' }),
    load: async () => ({ chromium: { connectOverCDP: async () => { current = false; return connection; } } }),
  });
  await assert.rejects(backend.open('about:blank', check), /stale/);
  await assert.rejects(backend.click('e8', check), /stale/);
  await assert.rejects(backend.fill('e4', '猫', check), /stale/);
  assert.deepEqual(calls, []);
  current = true;
  await assert.rejects(backend.newTab('about:blank', check), /stale/);
  current = true;
  await assert.rejects(backend.select('e6', '蓝', check), /stale/);
  current = true;
  await assert.rejects(backend.upload('e15', ['/home/gem/test'], check), /stale/);
  assert.deepEqual(calls, ['newPage', 'select', 'DOM.getDocument', 'DOM.querySelector', 'DOM.removeAttribute']);
});

test('browser: a second caller cannot reassign a reference the first caller saw', async () => {
  const page = (name) => ({ url: 'https://x.example/', tree: [{ ref: 'e1', role: 'button', name }] });
  const f = fake({ pages: { shop: page('展开'), next: page('移除') } });
  const a = {}, b = {}, action = { do: 'click', target: 'e1' };
  await f.tools.run('browser_look', {}, a);
  f.state.at = 'next';
  await f.tools.run('browser_look', {}, b);
  assert.match(await f.tools.lands('browser_act', action, a), /展开/);
  assert.match(await f.tools.lands('browser_act', action, b), /移除/);
  assert.ok((await f.tools.run('browser_act', action, a)).error);
  assert.deepEqual(f.calls, []);
  assert.ok((await f.tools.run('browser_act', action, {})).error);
  assert.deepEqual(f.calls, []);
  assert.ok(!(await f.tools.run('browser_act', action, b)).error);
});

test('browser: the same ref and label in a different tab do not identify the original control', async () => {
  const f = fake();
  await f.run('browser_look', {});
  const action = { do: 'click', target: 'e8' };
  await f.tools.lands('browser_act', action);
  f.state.tab = 1;
  assert.ok((await f.run('browser_act', action)).error);
  assert.deepEqual(f.calls, []);
});

test('browser: identical URL, number and controls on a replacement page require a fresh observation', async () => {
  const f = fake();
  const read = f.backend.read;
  let pageId = Symbol('page');
  f.backend.read = async () => ({ ...await read(), pageId });
  await f.run('browser_look', {});
  const action = { do: 'click', target: 'e8' };
  pageId = Symbol('page');
  assert.doesNotMatch(await f.tools.lands('browser_act', action), /点 \[e8\]/);
  const stale = await f.run('browser_act', action);
  assert.equal(stale.error, true);
  assert.deepEqual(f.calls, []);
  assert.equal((await f.run('browser_act', action)).error, undefined);
  assert.deepEqual(f.calls[0], ['click', 'e8']);
});

test('browser: only responsive tabs are numbered, and a stale number never switches to a replacement', async () => {
  const f = fake();
  const read = f.backend.read;
  const first = { url: SHOP.url, title: SHOP.title, pageId: Symbol('page') };
  const second = { url: SHOP.url, title: SHOP.title, pageId: Symbol('page') };
  f.state.tabs = [first, second];
  f.backend.read = async () => ({ ...await read(), pageId: f.state.tabs[f.state.tab ?? 0].pageId, unavailableTabs: 9 });
  const shown = await f.run('browser_look', { find: '评价' });
  assert.match(shown.text, /共 2 个[\s\S]*9 个标签页未响应[\s\S]*编号只对应可见标签页/);
  assert.equal((await f.run('browser_open', { tab: 3 })).error, true);
  f.state.tabs = [second, first];
  const input = { tab: 2 };
  assert.match(await f.tools.lands('browser_open', input), /没有这个标签页/);
  const stale = await f.run('browser_open', input);
  assert.equal(stale.error, true);
  assert.match(stale.text, /标签页列表已变化/);
  assert.deepEqual(f.calls, []);
  const switchTab = f.backend.switchTab;
  f.backend.switchTab = async (index, check, expected) => {
    assert.equal(expected, first.pageId);
    return switchTab(index);
  };
  assert.equal((await f.run('browser_open', input)).error, undefined);
  assert.deepEqual(f.calls[0], ['switchTab', 1]);
});

test('browser: the CDP adapter rechecks page identity at the instant of switching', async () => {
  const calls = [];
  const page = () => ({
    on() {}, isClosed: () => false, url: () => SHOP.url, title: async () => SHOP.title,
    ariaSnapshotJSON: async () => SHOP.tree, bringToFront: async () => calls.push('switch'),
  });
  const pages = [page(), page()];
  const context = { pages: () => pages, on() {} };
  const connection = { isConnected: () => true, contexts: () => [context], on() {},
    newBrowserCDPSession: async () => ({ on() {}, send: async () => {} }) };
  const backend = createCdpBrowser({ endpoint: async () => ({ url: 'fixture' }),
    load: async () => ({ chromium: { connectOverCDP: async () => connection } }) });
  await backend.switchTab(0);
  const observed = await backend.read();
  assert.equal(typeof observed.pageId, 'symbol');
  assert.equal(observed.pageId, observed.tabs[0].pageId);
  assert.notEqual(observed.pageId, observed.tabs[1].pageId);
  pages.reverse();
  await assert.rejects(backend.switchTab(1, () => {}, observed.tabs[1].pageId), /标签页已改变/);
  assert.deepEqual(calls, ['switch']);
  assert.equal((await backend.read()).pageId, observed.pageId);
});

test('browser: a search does not reassign an unseen ref, and choices it does show are usable', async () => {
  const page = (label) => ({ url: 'https://docs.example/', tree: [
    { role: 'button', ref: 'e1', name: label }, { role: 'button', ref: 'e2', name: '下一页' },
  ] });
  const f = fake({ pages: { shop: page('展开'), next: page('移除') } });
  await f.run('browser_look', {});
  f.state.at = 'next';
  const found = await f.run('browser_look', { find: '下一页' });
  assert.doesNotMatch(found.text, /e1/);
  assert.ok((await f.run('browser_act', { do: 'click', target: 'e1' })).error);
  assert.deepEqual(f.calls, []);
  assert.ok(!(await f.run('browser_act', { do: 'click', target: 'e2' })).error);
});

test('browser: opening a short page includes its words, longer text never displaces a control', async () => {
  const button = { role: 'button', name: '下一步', ref: 'e1' };
  const page = (text) => ({ url: 'https://x.example/', tree: [...text, button] });
  const f = fake({ pages: { shop: page(['一份短正文']), long: page(Array(32).fill('行'.repeat(170))) } });
  const open = () => f.run('browser_open', { url: 'https://x.example/' });
  const brief = await open();
  assert.match(brief.text, /一份短正文/);
  assert.match(brief.text, /下一步/);
  f.state.at = 'long';
  const long = await open();
  assert.doesNotMatch(long.text, /行行行/);
  assert.match(long.text, /下一步/);
});

test('browser tools: the page as text — address and title, then the elements one a line [ref] kind「words」 with values and states; a password is never shown', async () => {
  const f = fake();
  f.state.values.e5 = 'hunter2';
  const r = await f.run('browser_open', { url: 'shop.example.com/item/1' });
  assert.deepEqual(f.calls[0], ['open', 'https://shop.example.com/item/1'], 'a bare host is opened as https');
  assert.deepEqual(lines(r), [
    '打开了 https://shop.example.com/item/1',
    '页面：https://shop.example.com/item/1 —「猫抓板」',
    '# 猫抓板',
    '瓦楞纸，耐抓。',
    '[e4] 搜索框「搜索」 （空，提示「搜商品」）',
    '[e5] 输入框「登录密码」 = （密码，不显示）',
    '[e6] 下拉框「颜色」 = 「红」',
    '[e7] 勾选框「记住我」 已勾上',
    '[e8] 按钮「加入购物车」',
    '[e9] 按钮「立即支付」',
    '[e10] 链接「评价 12」',
    '价格 | 25 元',
    '[e15] 按钮「附件」',
    '[e16] 按钮「不能点」 点不了',
  ]);
  assert.doesNotMatch(r.text, /hunter2/);
  // browser_look: the whole page in document order, words and elements; rows as one line
  const look = lines(await f.run('browser_look', {}));
  assert.deepEqual(look.slice(0, 5), ['页面：https://shop.example.com/item/1 —「猫抓板」', '页面上读得出的字和上次一样（图片和滚到哪里不在其中；没附图时可用 browser_look 带 image）。', '# 猫抓板', '瓦楞纸，耐抓。', '[e4] 搜索框「搜索」 （空，提示「搜商品」）']);
  assert.ok(look.includes('价格 | 25 元'));
});

test('browser tools: the cap — an action lists the first ACT_MAX elements, a look the first LOOK_MAX lines, and says how many more', async () => {
  const many = { url: 'https://x.example/', title: '长', tree: [{ role: 'generic', ref: 'e1', children: Array.from({ length: 200 }, (_, i) => ({ role: 'link', name: `第${i + 1}条`, ref: `e${i + 2}` })) }] };
  const f = fake({ pages: { many }, at: 'many' });
  const r = lines(await f.run('browser_act', { do: 'scroll' }));
  assert.equal(r[2], '能操作的（共 200 个）：');
  assert.equal(r.length, 3 + ACT_MAX + 1);
  assert.equal(r.at(-1), `（还有 ${200 - ACT_MAX} 个没列出：用 browser_look 看整页，或 find 找）`);
  assert.ok((await f.run('browser_act', { do: 'click', target: 'e200' })).error);
  const l = lines(await f.run('browser_look', {}));
  assert.equal(l.at(-1), `（还有 ${200 - LOOK_MAX} 行没列出：用 find 找）`);
  // find: only the lines that have it
  const found = lines(await f.run('browser_look', { find: '第19' }));
  assert.deepEqual(found.slice(0, 4), ['页面：https://x.example/ —「长」', '页面上有「第19」的行（11 行）：', '[e20] 链接「第19条」', '[e191] 链接「第190条」']);
  assert.deepEqual(lines(await f.run('browser_look', { find: '第 199 条' })).slice(1), ['页面上有「第 199 条」的行（1 行）：', '[e200] 链接「第199条」'], 'spaces do not count');
  assert.equal(lines(await f.run('browser_look', { find: '没有的字' })).at(-1), '页面上没有「没有的字」。');
  assert.ok(!(await f.run('browser_act', { do: 'click', target: 'e200' })).error);
});

test('browser tools: a target by ref or by text is found in a fresh read; a ref gone from the page and a text that names two are not guessed at', async () => {
  const f = fake({ on: { click: (ref) => (ref === 'e8' ? 'cart' : null) } });
  await f.run('browser_look', {});
  // by text: exact, else the one that contains it
  assert.equal(lines(await f.run('browser_act', { do: 'hover', target: '评价' }))[0], '把鼠标移到了 [e10] 链接「评价 12」 上');
  assert.deepEqual(f.calls.at(-2), ['hover', 'e10']);
  // by ref, brackets and all
  const r = await f.run('browser_act', { do: 'click', target: '[e8]' });
  assert.equal(lines(r)[0], '点了 [e8] 按钮「加入购物车」');
  assert.deepEqual(lines(r).slice(1, 3), ['页面：https://shop.example.com/cart —「购物车」', '能操作的（共 2 个）：'], 'the page after it');
  // a ref of the page before: gone, said with what it was, and the page now
  const stale = await f.run('browser_act', { do: 'click', target: 'e9' });
  assert.equal(stale.error, true);
  assert.equal(lines(stale)[0], 'e9 已经不在页面上了（页面变了；它原来是 [e9] 按钮「立即支付」），没做。下面是现在的页面，用这里的 ref。');
  assert.ok(lines(stale).includes('[f2e2] 按钮「去结算」'));
  assert.equal(f.calls.filter((c) => c[0] === 'click').length, 1, 'nothing was pressed');
  // a ref never seen
  assert.match(lines(await f.run('browser_act', { do: 'click', target: 'e999' }))[0], /^没做：页面上没有 e999。/);
  // a text that is not there; one that names two
  assert.match(lines(await f.run('browser_act', { do: 'click', target: '立即支付' }))[0], /^没做：页面上能操作的东西里没有「立即支付」/);
  const two = { url: 'https://x.example/', title: 'x', tree: [{ role: 'button', name: '确定', ref: 'e1' }, { role: 'button', name: '确定', ref: 'e2' }] };
  const g = fake({ pages: { two }, at: 'two' });
  const many = await g.run('browser_act', { do: 'click', target: '确定' });
  assert.equal(many.error, true);
  assert.equal(lines(many)[0], '没做：「确定」有 2 个：[e1] 按钮「确定」、[e2] 按钮「确定」。用 ref 再说一次。');
  assert.equal(g.calls.filter((c) => c[0] === 'click').length, 0);
});

test('browser tools: a ref that names something else now (another document numbered the same way) is gone, not pressed', async () => {
  const a = { url: 'https://x.example/a', title: 'a', tree: [{ role: 'button', name: '关注', ref: 'e2' }, { role: 'link', name: '下一页', ref: 'e3' }] };
  const b = { url: 'https://x.example/b', title: 'b', tree: [{ role: 'button', name: '删除账号', ref: 'e2' }] };
  const f = fake({ pages: { a, b }, at: 'a' });
  await f.run('browser_look', {});
  f.state.at = 'b';
  const r = await f.run('browser_act', { do: 'click', target: 'e2' });
  assert.equal(r.error, true);
  assert.match(lines(r)[0], /^e2 已经不在页面上了（页面变了；它原来是 \[e2\] 按钮「关注」）/);
  assert.equal(f.calls.filter((c) => c[0] === 'click').length, 0);
  // the page it answered with is the one the ref counts on now
  assert.equal(lines(await f.run('browser_act', { do: 'click', target: 'e2' }))[0], '点了 [e2] 按钮「删除账号」');
});

test('browser tools: each do — type (read back), select, press, scroll, upload, wait — and a failure answers with the page and one sentence', async () => {
  const f = fake();
  await f.run('browser_look', {});
  // type: cleared and typed, then Enter; read back
  let r = await f.run('browser_act', { do: 'type', target: '搜索', text: '猫', enter: true });
  assert.equal(lines(r)[0], '在 [e4] 搜索框「搜索」 里打了「猫」，按了回车');
  assert.deepEqual(f.calls.filter((c) => c[0] === 'fill' || c[0] === 'press'), [['fill', 'e4', '猫'], ['press', 'Enter', 'e4']]);
  assert.ok(lines(r).includes('[e4] 搜索框「搜索」 = 「猫」'));
  // a password is typed and not said back
  assert.equal(lines(await f.run('browser_act', { do: 'type', target: 'e5', text: 'hunter2' }))[0], '在 [e5] 输入框「登录密码」 里打了密码');
  // account: that site's password typed by the tool, into a password field only, never said
  const pw = await f.run('browser_act', { do: 'type', target: 'e5', account: 'shop' });
  assert.equal(lines(pw)[0], '在 [e5] 输入框「登录密码」 里打了密码'); assert.deepEqual(f.calls.filter((c) => c[0] === 'fill').at(-1), ['fill', 'e5', 'pw-of-shop']); assert.ok(!pw.text.includes('pw-of'));
  const not = await f.run('browser_act', { do: 'type', target: 'e4', account: 'shop' });
  assert.equal(not.error, true); assert.match(lines(not)[0], /^没打：.*不是密码框/); assert.deepEqual(f.calls.filter((c) => c[0] === 'fill').at(-1), ['fill', 'e5', 'pw-of-shop']);
  // what is in the field is not what was typed: said, as an error
  f.state.deaf = true;
  r = await f.run('browser_act', { do: 'type', target: 'e4', text: '狗' });
  assert.equal(r.error, true);
  assert.equal(lines(r)[0], '没打对：[e4] 搜索框「搜索」 里现在是「」。看一下下面的页面，再打一次。');
  f.state.deaf = false;
  // select
  assert.equal(lines(await f.run('browser_act', { do: 'select', target: '颜色', text: '蓝' }))[0], '在 [e6] 下拉框「颜色」 里选了「蓝」');
  assert.match(lines(await f.run('browser_act', { do: 'select', target: '颜色' }))[0], /^没做：text 填要选的那一项上的字/);
  // press: a key on the page, or on an element
  assert.equal(lines(await f.run('browser_act', { do: 'press', text: 'Escape' }))[0], '按了 Escape');
  assert.deepEqual(f.calls.filter((c) => c[0] === 'press').at(-1), ['press', 'Escape', undefined]);
  assert.equal(lines(await f.run('browser_act', { do: 'press', text: 'ArrowDown', target: 'e6' }))[0], '在 [e6] 下拉框「颜色」 上按了 ArrowDown');
  // scroll: to an element, a screen down, a screen up
  assert.equal(lines(await f.run('browser_act', { do: 'scroll', target: '不能点' }))[0], '滚到了 [e16] 按钮「不能点」');
  await f.run('browser_act', { do: 'scroll' });
  await f.run('browser_act', { do: 'scroll', text: 'up' });
  assert.deepEqual(f.calls.filter((c) => c[0].startsWith('scroll')).map((c) => c.join(' ')), ['scrollTo e16', 'scroll down', 'scroll up']);
  // upload: paths in her computer, a relative one from her home
  r = await f.run('browser_act', { do: 'upload', target: '附件', files: ['Downloads/a.png', '/tmp/b.txt'] });
  assert.equal(lines(r)[0], '把 /home/gem/Downloads/a.png、/tmp/b.txt 传给了 [e15] 按钮「附件」');
  assert.match(lines(await f.run('browser_act', { do: 'upload', target: '附件' }))[0], /^没做：files 填要传的文件/);
  // a file chooser the page opened: upload without a target goes to it
  f.state.chooser = true;
  assert.match((await f.run('browser_look', {})).text, /页面在等你选文件/);
  assert.equal(lines(await f.run('browser_act', { do: 'upload', files: ['/home/gem/c.pdf'] }))[0], '把 /home/gem/c.pdf 传给了 页面要的文件框');
  assert.deepEqual(f.calls.filter((c) => c[0] === 'upload').at(-1), ['upload', null, ['/home/gem/c.pdf']]);
  // a backend failure: one sentence and the page
  f.state.covered = true;
  r = await f.run('browser_act', { do: 'click', target: 'e8' });
  assert.equal(r.error, true);
  assert.equal(lines(r)[0], '没点到：它被别的东西挡住了（div class="cookie-banner"），先把挡着的关掉。下面是现在的页面。');
  assert.equal(lines(r)[1], '页面：https://shop.example.com/item/1 —「猫抓板」');
  assert.match(lines(await f.run('browser_act', { do: 'jump' }))[0], /^没做：do 填 click、type/);
});

test('browser tools: wait for words to appear or go, bounded; plain waiting', async () => {
  const later = { url: 'https://x.example/', title: 'x', tree: [{ role: 'paragraph', ref: 'e1', text: '加载中' }] };
  const ready = { url: 'https://x.example/', title: 'x', tree: [{ role: 'button', name: '下载完成，打开', ref: 'e2' }] };
  const f = fake({ pages: { later, ready }, at: 'later' });
  const r0 = await f.run('browser_act', { do: 'wait', text: '下载完成', seconds: 1 });
  assert.equal(r0.error, true);
  assert.equal(lines(r0)[0], '等了 1 秒，没等到「下载完成」出现。');
  f.state.turn = { in: 3, to: 'ready' }; // the page is ready at the third read from now
  const r = await f.run('browser_act', { do: 'wait', text: '下载完成', gone: '加载中' });
  assert.equal(lines(r)[0], '等到了「下载完成」出现、「加载中」消失（1 秒）');
  assert.equal(lines(await f.run('browser_act', { do: 'wait' }))[0], '等了 2 秒');
});

test('browser tools: tabs, a dialog that holds the page, downloads said when they start and end', async () => {
  const f = fake();
  f.state.tabs = [{ url: 'https://a.example/', title: 'A' }, { url: SHOP.url, title: SHOP.title }];
  f.state.tab = 1;
  let r = await f.run('browser_look', {});
  assert.equal(lines(r)[1], '标签页：共 2 个，这是第 2 个（browser_open 的 tab 换）');
  assert.equal(lines(await f.run('browser_open', { tab: 1 }))[0], '换到了第 1 个标签页');
  assert.deepEqual(f.calls.find((c) => c[0] === 'switchTab'), ['switchTab', 0]);
  assert.match(lines(await f.run('browser_open', { tab: 5 }))[0], /^没做：没有第 5 个标签页（现在有 2 个）/);
  f.state.tabs = null; f.state.tab = 0;
  // a dialog: the page cannot be read; only Enter / Escape answer it
  f.state.dialog = { type: 'confirm', message: '确定删除？' };
  r = await f.run('browser_act', { do: 'click', target: 'e8' });
  assert.equal(r.error, true);
  assert.deepEqual(lines(r), ['没做：页面上开着一个对话框，先处理它。', '页面：https://shop.example.com/item/1 —「猫抓板」', '对话框：确认「确定删除？」。先处理它：browser_act do=press，text 填 Enter 确定、Escape 取消。', '（对话框开着，页面读不了。）']);
  assert.match(lines(await f.run('browser_act', { do: 'press', text: 'Tab' }))[0], /^没做：开着对话框时只能按 Enter/);
  assert.equal(lines(await f.run('browser_act', { do: 'press', text: 'Escape' }))[0], '按了取消，对话框关了');
  assert.deepEqual(f.calls.filter((c) => c[0] === 'dialog'), [['dialog', false]]);
  // downloads: once when it starts, once when it ends
  f.state.downloads = [{ id: 'g1', name: 'a.pdf', path: `${DOWNLOADS}/a.pdf`, state: 'inProgress' }];
  assert.ok(lines(await f.run('browser_look', {})).includes(`下载开始：a.pdf → ${DOWNLOADS}/a.pdf`));
  assert.ok(!lines(await f.run('browser_look', {})).some((l) => l.startsWith('下载')), 'said once');
  f.state.downloads[0].state = 'completed';
  assert.ok(lines(await f.run('browser_look', {})).includes(`下载完了：${DOWNLOADS}/a.pdf`));
});

test('browser tools: open with a picture reads once, then rechecks a target on a changed page', async () => {
  const f = fake(), url = SHOP.url;
  f.state.turn = { in: 2, to: 'cart' };
  const r = await f.run('browser_open', { url, image: true });
  assert.equal(r.image.name, 'browser-page');
  assert.match(r.text, /猫抓板/);
  assert.equal(f.state.at, 'shop');
  assert.ok((await f.run('browser_act', { do: 'click', target: 'e4' })).error);
  assert.equal(f.state.at, 'cart');
  assert.deepEqual(f.calls, [['open', url], ['settle'], ['picture']]);
});

test('browser tools: an action can return a picture of its result without repeating it', async () => {
  const f = fake({ on: { click: 'cart' } });
  const r = await f.run('browser_act', { do: 'click', target: '加入购物车', image: true });
  assert.match(r.text, /购物车/);
  assert.equal(r.image.name, 'browser-page');
  assert.deepEqual(f.calls, [['click', 'e8'], ['settle'], ['picture']]);
});

test('browser tools: no picture by default or on failure, and a missing picture never reopens the page', async () => {
  const f = fake({ on: { picture: () => { throw new Error('offline'); } } });
  await f.run('browser_open', { url: SHOP.url });
  assert.ok((await f.run('browser_open', { tab: 99, image: true })).error);
  const r = await f.run('browser_open', { url: 'reload', image: true });
  assert.ok(!r.error && !r.image);
  assert.match(r.text, /猫抓板[\s\S]*没取到截图/);
  assert.deepEqual(f.calls, [['open', SHOP.url], ['settle'], ['reload'], ['settle'], ['picture']]);
});

test('browser tools: opening — back, forward, reload, a new tab; addresses that are not pages are refused; a picture when asked', async () => {
  const f = fake();
  for (const u of ['back', 'forward', 'reload']) await f.run('browser_open', { url: u });
  await f.run('browser_open', { url: 'https://b.example/x', new_tab: true });
  assert.deepEqual(f.calls.filter((c) => c[0] !== 'settle'), [['back'], ['forward'], ['reload'], ['newTab', 'https://b.example/x']]);
  for (const u of ['javascript:alert(1)', 'data:text/html,hi', 'chrome://settings']) assert.match(lines(await f.run('browser_open', { url: u }))[0], /不是能打开的网址/, u);
  assert.equal(normalUrl('/home/gem/a.html'), 'file:///home/gem/a.html');
  assert.equal(normalUrl('about:blank'), 'about:blank');
  const pic = await f.run('browser_look', { image: true });
  assert.equal(pic.image.mediaType, 'image/jpeg');
  assert.equal(lines(pic).at(-1), '页面的截图在下面。');
  // the computer not up: said, nothing done
  f.state.off = '电脑关着';
  assert.deepEqual(await f.run('browser_act', { do: 'click', target: 'e8' }), { error: true, text: '电脑关着' });
  // a page that cannot be read: said, and an action on it is not done
  f.state.off = undefined; f.state.unread = true;
  assert.match((await f.run('browser_look', {})).text, /页面读不出来/);
  assert.match(lines(await f.run('browser_act', { do: 'click', target: '加入购物车' }))[0], /^没做：页面读不出来/);
});

test('browser tools: what each call lands on — the address opened, the page\'s host and title and the element resolved now, never what is typed; looking and waiting land nowhere; registered in lands', async () => {
  const f = fake();
  await f.run('browser_look', {});
  const L = (tool, input) => f.tools.lands(tool, input);
  assert.equal(await L('browser_open', { url: 'www.binance.com' }), '打开 https://www.binance.com/');
  assert.equal(await L('browser_open', { url: 'back' }), '后退一页', 'the page it reaches is not known before');
  assert.equal(await L('browser_open', { url: 'reload' }), '刷新 shop.example.com「猫抓板」');
  assert.equal(await L('browser_open', { tab: 1 }), '换到第 1 个标签页：shop.example.com「猫抓板」');
  assert.equal(await L('browser_look', { find: 'x' }), null);
  assert.equal(await L('browser_act', { do: 'click', target: '立即支付' }), '在 shop.example.com「猫抓板」 点 [e9] 按钮「立即支付」');
  assert.equal(await L('browser_act', { do: 'click', target: 'e9' }), '在 shop.example.com「猫抓板」 点 [e9] 按钮「立即支付」', 'a ref says the element, not the ref alone');
  assert.equal(await L('browser_act', { do: 'type', target: 'e4', text: 'wallet', enter: true }), '在 shop.example.com「猫抓板」 往 [e4] 搜索框「搜索」 里打字，按了回车');
  assert.equal(await L('browser_act', { do: 'select', target: '颜色', text: '蓝' }), '在 shop.example.com「猫抓板」 在 [e6] 下拉框「颜色」 里选「蓝」');
  assert.equal(await L('browser_act', { do: 'press', text: 'Enter' }), '在 shop.example.com「猫抓板」 按 Enter');
  assert.equal(await L('browser_act', { do: 'hover', target: 'e10' }), '在 shop.example.com「猫抓板」 把鼠标移到 [e10] 链接「评价 12」 上');
  assert.equal(await L('browser_act', { do: 'scroll' }), '在 shop.example.com「猫抓板」 翻页');
  assert.equal(await L('browser_act', { do: 'upload', target: '附件', files: ['a.png'] }), '在 shop.example.com「猫抓板」 把 /home/gem/a.png 传给 [e15] 按钮「附件」');
  assert.equal(await L('browser_act', { do: 'wait', text: 'x' }), null);
  assert.equal(await L('browser_act', { do: 'click', target: '确定' }), '在 shop.example.com「猫抓板」 点 确定（页面上没有）');
  f.state.dialog = { type: 'confirm', message: '确定付款 25 元？' };
  assert.equal(await L('browser_act', { do: 'press', text: 'Enter' }), '在 shop.example.com「猫抓板」 对着对话框「确定付款 25 元？」按 Enter');
  f.state.dialog = null;
  f.state.off = '电脑关着';
  assert.equal(await L('browser_act', { do: 'click', target: 'e9' }), '电脑的浏览器用不了：电脑关着');
  f.state.off = undefined;
  // registered by tool name, as the computer component does
  const offs = COMPUTER_TOOLS.map((n) => registerLands(n, (i) => f.tools.lands(n, i)));
  try { assert.equal(await lands('browser_act', { do: 'click', target: 'e8' }), '在 shop.example.com「猫抓板」 点 [e8] 按钮「加入购物车」'); } finally { for (const o of offs) o(); }
  // the shell says its command
  assert.equal(bashLands({ command: 'ls -la', workdir: '/home/gem/work' }), '运行命令（在 /home/gem/work）：ls -la');
  assert.equal(bashLands({ command: 'pwd' }), '运行命令：pwd');
});

test('valve money rule: app ids and hosts in the line are looked at for money apps, words only in the line, links anywhere; what is typed, searched or fetched is not', async () => {
  // typing, searching or fetching the word passes: it is in the input, not in where the call lands
  for (const w of ['wallet', 'bank', 'stock', 'my wallet is empty', 'Bank of China 营业时间', '转账', '提交订单']) {
    assert.equal(money({ input: { text: w }, line: '在 微信（com.tencent.mm） 里往 [4] 输入框「」(480,2250) 打字' }), null, w);
    assert.equal(money({ input: { queries: [w] }, line: '' }), null, w);
    assert.equal(money({ input: { do: 'type', target: 'e4', text: w }, line: '在 shop.example.com「猫抓板」 往 [e4] 搜索框「搜索」 里打字' }), null, w);
  }
  assert.equal(money({ input: { url: 'https://www.binance.com/zh-CN' }, line: '' }), null, 'a page fetched to read lands nowhere');
  assert.equal(money({ input: { do: 'upload', files: ['/home/gem/stock.csv', 'wallet.png'] }, line: '在 x.example「x」 把 /home/gem/stock.csv、/home/gem/wallet.png 传给 [e3] 按钮「附件」' }), null, 'a file name is not an app');
  // tapping in an app whose package matches is refused
  const tap = money({ input: { target: 3 }, line: '在 支付宝（com.eg.android.AlipayGphone） 里点 [3] 按钮「我的」(980,2250)' });
  assert.match(tap.what, /AlipayGphone/);
  assert.ok(money({ input: { target: 1 }, line: '在 招商银行（cmb.pb） 里点 [1] 字「首页」(100,200)' }));
  // a browser click on 「立即支付」 is refused — the line comes from the tool's own read of the page
  const f = fake();
  await f.run('browser_look', {});
  const line = await f.tools.lands('browser_act', { do: 'click', target: 'e9' });
  assert.deepEqual(money({ input: { do: 'click', target: 'e9' }, line }), { what: line });
  assert.equal(money({ input: { do: 'click', target: 'e8' }, line: await f.tools.lands('browser_act', { do: 'click', target: 'e8' }) }), null, 'another button on the same page passes');
  // opening a page whose host matches is refused; any action on such a page too
  assert.ok(money({ input: { url: 'www.binance.com' }, line: await f.tools.lands('browser_open', { url: 'www.binance.com' }) }));
  assert.ok(money({ input: { do: 'scroll' }, line: '在 personalbank.cmbchina.com「招商银行」 翻页' }));
  assert.equal(money({ input: {}, line: '打开 https://news.example.com/stock-market' }), null, 'a word in a path is not a host');
  // a link counts wherever it is: the input or the line
  assert.deepEqual(money({ input: { link: 'alipays://platformapi/startapp' }, line: '' }), { what: '打开一个付款的链接' });
  assert.ok(money({ input: {}, line: '打开链接 weixin://dl/pay' }));
  assert.ok(money({ input: { bubbles: ['点这个：alipays://x'] } }));
});

test('browser tools: descriptions in prompt files, parameters as registered; the outline helpers', () => {
  const defs = toolDefs();
  assert.deepEqual(defs.map((d) => d.name), COMPUTER_TOOLS);
  for (const d of defs) assert.ok(d.description.length > 40 && !/\{\w+\}/.test(d.description), d.name);
  assert.deepEqual(defs[2].parameters.properties.do.enum, ['click', 'type', 'select', 'press', 'hover', 'scroll', 'upload', 'wait']);
  const o = outline(SHOP.tree);
  assert.equal(o.els.length, 9);
  assert.equal(elLine(o.els[0]), '[e4] 搜索框「搜索」 （空，提示「搜商品」）');
  // something with cursor: pointer and a ref is something to act on; what is inside an element is its words
  const p = outline([{ role: 'generic', ref: 'e1', cursor: 'pointer', children: ['可点的块', { role: 'generic', ref: 'e2', cursor: 'pointer', text: '里面' }] }]);
  assert.deepEqual(p.els.map(elLine), ['[e1] 可点的块「可点的块 里面」']);
});

test('cdpEndpoint: prefer the gateway DevTools version, falling back to browser info', async () => {
  const base = 'http://127.0.0.1:18080', headers = { 'x-k': '1' };
  const seen = [];
  const get = (answers) => async (url, opts) => { seen.push([url, opts.headers]); const a = answers[url.slice(base.length)]; return a ? { ok: true, json: async () => a } : { ok: false, status: 404 }; };
  const info = { '/v1/browser/info': { data: { cdp_url: 'ws://localhost:8080/cdp/devtools/browser/abc' } } };
  assert.deepEqual(await cdpEndpoint({ base, headers, fetch: get({ ...info, '/cdp/json/version': { webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/browser/xyz' } }) }), { url: 'ws://127.0.0.1:18080/cdp/devtools/browser/xyz', headers });
  assert.deepEqual(seen, [[`${base}/cdp/json/version`, headers]]);
  seen.length = 0;
  assert.deepEqual(await cdpEndpoint({ base, headers, fetch: get(info) }), { url: 'ws://127.0.0.1:18080/cdp/devtools/browser/abc', headers });
  assert.deepEqual(seen, [[`${base}/cdp/json/version`, headers], [`${base}/v1/browser/info`, headers]]);
  assert.deepEqual(await cdpEndpoint({ base, headers, fetch: get({ '/cdp/json/version': { webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/browser/xyz' } }) }), { url: 'ws://127.0.0.1:18080/cdp/devtools/browser/xyz', headers });
  await assert.rejects(cdpEndpoint({ base, headers, fetch: get({}) }), { code: 'DOT_BROWSER_CONNECT', stage: 'endpoint' });
});

test('browser: failed discovery or CDP initialization ends the call without a second read, and the next call can recover', async () => {
  for (const stage of ['endpoint', 'initialize']) {
    const calls = [], audit = [];
    const failure = new Error('Timeout 15000ms exceeded ws://fake/cdp?token=private');
    const page = {
      on() {}, isClosed: () => false, url: () => SHOP.url, title: async () => SHOP.title,
      ariaSnapshotJSON: async () => SHOP.tree, goto: async () => calls.push('goto'),
      waitForLoadState: async () => {},
    };
    const context = { pages: () => [page], on() {}, newPage: async () => { calls.push('newPage'); return page; } };
    const connection = { isConnected: () => true, contexts: () => [context], on() {},
      newBrowserCDPSession: async () => ({ on() {}, send: async () => {} }) };
    let failing = true;
    const backend = createCdpBrowser({
      endpoint: async () => {
        calls.push('endpoint');
        if (failing && stage === 'endpoint') throw failure;
        return { url: 'ws://fake/cdp' };
      },
      load: async () => ({ chromium: { connectOverCDP: async () => {
        calls.push('connect');
        if (failing) throw failure;
        return connection;
      } } }),
    });
    const tools = createBrowserTools({ backend, audit: event => audit.push(event) });
    const input = { url: SHOP.url, new_tab: true, image: true };
    const result = await tools.run('browser_open', input);
    assert.equal(result.error, true);
    assert.match(result.text, /尚未开始导航/);
    assert.doesNotMatch(JSON.stringify([result, audit]), /private|ws:\/\/|没有页面|打开了/);
    assert.deepEqual(calls, stage === 'endpoint' ? ['endpoint'] : ['endpoint', 'connect']);
    assert.deepEqual(audit, [{ kind: 'browser-tool-error', tool: 'browser_open', error: 'DOT_BROWSER_CONNECT', stage }]);
    calls.length = 0;
    const look = await tools.run('browser_look', { image: true });
    assert.equal(look.error, true);
    assert.equal(look.image, undefined);
    assert.deepEqual(calls, stage === 'endpoint' ? ['endpoint'] : ['endpoint', 'connect']);
    calls.length = 0;
    failing = false;
    const recovered = await tools.run('browser_open', { url: SHOP.url, new_tab: true });
    assert.equal(recovered.error, undefined);
    assert.match(recovered.text, /猫抓板/);
    assert.deepEqual(calls, ['endpoint', 'connect', 'newPage', 'goto']);
  }
});

test('browser: cancellation during connection failure stops the call without opening a tab', async () => {
  const controller = new AbortController();
  let attempts = 0;
  const backend = createCdpBrowser({ endpoint: async () => {
    attempts++;
    controller.abort();
    throw new Error('private');
  } });
  const result = await createBrowserTools({ backend }).run('browser_open', { url: SHOP.url }, {}, { signal: controller.signal });
  assert.equal(result.error, true);
  assert.match(result.text, /判断已失效/);
  assert.equal(attempts, 1);
});

test('browser: a failed navigation still reads the current page, and a lost connection after an action preserves the receipt', async () => {
  const f = fake();
  f.backend.open = async () => { throw new Error('Timeout 30000ms exceeded'); };
  const timedOut = await f.run('browser_open', { url: CART.url });
  assert.equal(timedOut.error, true);
  assert.match(timedOut.text, /猫抓板/);
  assert.doesNotMatch(timedOut.text, /尚未开始导航/);
  const backend = createCdpBrowser({ endpoint: async () => { throw new Error('private'); } });
  f.backend.settle = backend.settle;
  const clicked = await f.run('browser_act', { do: 'click', target: '加入购物车' });
  assert.equal(clicked.error, true);
  assert.match(clicked.text, /加入购物车[\s\S]*无法确认当前页面状态/);
  assert.doesNotMatch(clicked.text, /尚未开始导航|private/);
  assert.deepEqual(f.calls, [['click', 'e8']]);
});

test('browser: text clipped from display is searchable, and still counts as present while waiting', async () => {
  const sentence = '阿 '.repeat(210) + '定位 记录' + '乙'.repeat(200);
  const tree = [{ role: 'paragraph', text: sentence }];
  const f = fake({ pages: { shop: { ...SHOP, tree } } });
  let count = 0;
  const read = f.backend.read;
  f.backend.read = async () => { count++; return read(); };
  const r = await f.run('browser_look', { find: '定位记录' });
  assert.match(r.text, /定位 记录/);
  assert.ok(lines(r).at(-1).length <= 200);
  count = 0;
  const yes = await f.run('browser_act', { do: 'wait', text: '定位记录' });
  assert.equal(yes.error, undefined);
  assert.equal(count, 1);
  const no = await f.run('browser_act', { do: 'wait', gone: '定位记录', seconds: 1 });
  assert.equal(no.error, true);
  assert.match(no.text, /没等到/);
});

test('browser look combines a document search with a single viewport shot, even on a miss', async () => {
  const f = fake();
  for (const find of ['评价', '缺席']) {
    const r = await f.run('browser_look', { find, image: true });
    assert.match(r.text, new RegExp(find));
    assert.doesNotMatch(r.text, /加入购物车/);
    assert.equal(r.image.name, 'browser-page');
  }
  assert.deepEqual(f.calls, [['picture'], ['picture']]);
  f.backend.picture = async () => { throw Error('no viewport'); };
  const result = await f.run('browser_look', { find: '评价', image: true });
  assert.match(result.text, /评价[\s\S]*没取到截图/);
  assert.equal(result.image, undefined);
});

test('browser look captures its own page after a popup, and drops a shot after navigation', async () => {
  const calls = [];
  let notify, url = SHOP.url;
  const popup = { on() {}, isClosed: () => false, url: () => CART.url, title: async () => CART.title,
    screenshot: async () => calls.push('popup') };
  const page = {
    on() {}, isClosed: () => false, url: () => url, title: async () => SHOP.title,
    bringToFront: async () => {},
    async ariaSnapshotJSON() { notify(popup); return SHOP.tree; },
    async screenshot(options) { calls.push(options); return Buffer.from('view'); },
  };
  const context = { pages: () => [page], on(event, cb) { if (event === 'page') notify = cb; } };
  const connection = { isConnected: () => true, contexts: () => [context], on() {},
    newBrowserCDPSession: async () => ({ on() {}, send: async () => {} }) };
  const backend = createCdpBrowser({ endpoint: async () => ({ url: 'fixture' }),
    load: async () => ({ chromium: { connectOverCDP: async () => connection } }) });
  const { run } = createBrowserTools({ backend });
  const result = await run('browser_look', { find: '评价', image: true });
  assert.equal(result.image.data.toString(), 'view');
  assert.deepEqual(calls, [{ type: 'jpeg', quality: 70, timeout: 10000 }]);
  await backend.switchTab(0);
  page.screenshot = async () => { url = CART.url; return Buffer.from('other'); };
  const changed = await run('browser_look', { find: '评价', image: true });
  assert.equal(changed.image, undefined);
  assert.match(changed.text, /没取到截图/);
});

test('browser: bare guest paths preserve literal URL delimiters', () => {
  const path = '/home/gem/画面 #1%25?.html';
  assert.equal(decodeURIComponent(new URL(normalUrl(path)).pathname), path);
  assert.equal(normalUrl('file:///home/gem/a.html?q=1#页'), 'file:///home/gem/a.html?q=1#%E9%A1%B5');
});

test('browser: empty waits still sleep, and both nonempty conditions must hold on one read', async () => {
  const f = fake();
  const clock = [];
  const tools = createBrowserTools({ backend: f.backend, sleep: async ms => clock.push(ms),
    now: () => clock.reduce((sum, ms) => sum + ms, 0) });
  const wait = a => tools.run('browser_act', { do: 'wait', ...a });
  for (const a of [{}, { text: '', gone: '' }, { text: '  ', gone: '\n' }]) {
    const r = await wait(a);
    assert.match(r.text, /^等了 2 秒/);
  }
  assert.deepEqual(clock, [2000, 2000, 2000]);
  for (const a of [{ text: '缺席', gone: '缺席' }, { text: '评价', gone: '评价' }]) {
    const r = await wait({ ...a, seconds: 1 });
    assert.equal(r.error, true);
  }
  f.state.unread = true;
  assert.equal((await wait({ gone: '缺席', seconds: 1 })).error, true);
  assert.deepEqual(clock.slice(3), [1000, 1000, 1000]);
});

test('browser look stops stale captures and drops late images before attachment storage', async () => {
  for (const phase of ['read', 'picture']) {
    for (const reason of ['current', 'abort']) {
      const f = fake();
      const controller = new AbortController();
      let current = true;
      const exec = { dotCurrent: () => current, signal: controller.signal };
      const step = f.backend[phase];
      f.backend[phase] = async (...args) => {
        const result = await step(...args);
        if (reason === 'current') current = false;
        else controller.abort();
        return result;
      };
      const result = await f.tools.run('browser_look', { find: '评价', image: true }, {}, exec);
      assert.equal(result.error, true);
      assert.equal(result.image, undefined);
      assert.doesNotMatch(result.text, /评价/);
      assert.deepEqual(f.calls, phase === 'read' ? [] : [['picture']]);
    }
  }
});

test('browser: a completed click retains its receipt if a later screenshot loses current', async () => {
  const f = fake();
  let current = true;
  const capture = f.backend.picture;
  f.backend.picture = async () => { current = false; return capture(); };
  const result = await f.tools.run('browser_act', { do: 'click', target: '加入购物车', image: true },
    {}, { dotCurrent: () => current });
  assert.equal(result.error, undefined);
  assert.match(result.text, /点了.*加入购物车/);
  assert.equal(f.calls.filter(([name]) => name === 'click').length, 1);
});
