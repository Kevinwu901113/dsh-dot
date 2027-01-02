import test from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserTools } from '../src/computer/browser.js';

test('tab health reports only renderer evidence, even with an image request or a failed probe', async () => {
  const tabs = { total: 4, responding: 2, crashed: 1, unknown: 1 };
  let reads = 0;
  const tools = createBrowserTools({ backend: {
    async health() { return { ...tabs, url: 'private' }; },
    async read() { reads++; },
    async picture() { reads++; },
  } });
  const args = { view: 'tab_health', image: true, find: 'test' };
  assert.deepEqual(await tools.run('browser_look', args), { text: JSON.stringify({ tabs }) });
  const failure = createBrowserTools({ backend: {
    async health() { throw Error('private endpoint'); },
    async read() { reads++; },
  } });
  for (const instance of [failure, tools]) {
    tabs.total = 3;
    const result = await instance.run('browser_look', args);
    assert.equal(result.error, true);
    assert.doesNotMatch(result.text, /private|total/);
  }
  assert.equal(reads, 0);
});

const url = 'https://example.invalid/notice';
const tabs = [{ pageId: 1, url }, { pageId: 2, url: 'https://other.invalid/' }];
const page = { ...tabs[0], tabs, tab: 0, tree: [{ role: 'button', ref: 'e1', name: '登记' }] };
const unreadable = { ...page, tree: null, unreadable: true };
const unverified = { tabs, unavailableTabs: 1, unverified: true, tree: null };
const empty = { tabs: [], unavailableTabs: 0, empty: true, tree: null };
const secret = 'ws://localhost/?token=private';
const failed = new Error(secret);
const click = { do: 'click', target: 'e1', image: true };

function fixture(...samples) {
  const calls = [], audit = [];
  let clock = 0;
  const backend = {
    async read() {
      calls.push('read');
      const sample = samples.shift();
      if (sample instanceof Error) throw sample;
      return sample ?? page;
    },
    async picture() { calls.push('picture'); },
    async switchTab(i, check, id, address) { check(); calls.push(['switch', i, id, address]); },
    async open() { calls.push('open'); return { newTab: true }; },
    async newTab() { calls.push('newTab'); },
  };
  for (const method of ['click', 'press', 'scroll', 'fill', 'upload', 'dialog', 'back', 'forward', 'reload']) {
    backend[method] = async (...args) => {
      args.at(-1)();
      calls.push(method);
      if (method === 'fill') return args[1];
    };
  }
  const tools = createBrowserTools({ backend, audit: event => audit.push(event),
    now: () => clock, sleep: async ms => { clock += ms; } });
  return { backend, calls, audit, tools,
    look: input => tools.run('browser_look', input),
    act: input => tools.run('browser_act', input),
    open: input => tools.run('browser_open', input) };
}

test('unreadable and unverified reads do not imply a blank page, a search miss or a screenshot', async () => {
  const missing = Object.assign(new Error(secret), { code: 'DOT_BROWSER_UNVERIFIED', tabs, unavailableTabs: 1 });
  for (const state of [failed, missing, unverified, unreadable, { ...page, tree: null }]) {
    const f = fixture(state);
    const result = await f.look({ find: '入口', image: true });
    assert.equal(result.error, true);
    assert.match(result.text, /页面读不出来/);
    assert.doesNotMatch(result.text, /没有打开|没有「|截图|空白页/);
    if (!state.url) assert.doesNotMatch(result.text, /这是第 1 个/);
    assert.doesNotMatch(JSON.stringify([result, f.audit]), /localhost|private/);
    assert.deepEqual(f.calls, ['read']);
    if (state === unreadable) assert.match(result.text, /example\.invalid\/notice.*\n[\s\S]*内容未知/);
    if (state === missing || state === unverified) assert.match(result.text, /标签页 2：other\.invalid[\s\S]*1 个标签页未响应/);
  }
});

test('a known empty browser, a blank document and a held dialog have distinct receipts', async () => {
  const f = fixture(empty, { ...page, tree: [] }, { ...page, tree: null, dialog: { type: 'alert', message: '确认' } });
  assert.deepEqual(await f.look({ image: true }), { text: '页面：（浏览器里没有打开的页面）' });
  const blank = await f.look({ find: '入口' });
  assert.equal(blank.error, undefined);
  assert.match(blank.text, /页面上没有「入口」/);
  const dialog = await f.look();
  assert.equal(dialog.error, undefined);
  assert.match(dialog.text, /对话框开着/);
  assert.deepEqual(f.calls, ['read', 'read', 'read']);
});

test('confirmed crashes and silent tabs are independent of the current page observation', async () => {
  const counts = { crashedTabs: 9, unavailableTabs: 2 };
  const missing = Object.assign(new Error(secret), { code: 'DOT_BROWSER_UNVERIFIED', tabs, ...counts });
  for (const sample of [missing, { ...unverified, ...counts }, { ...unreadable, ...counts }, { ...page, ...counts }]) {
    const f = fixture(sample);
    const result = await f.look();
    assert.match(result.text, /9 个标签页在连接时已崩溃/);
    assert.match(result.text, /2 个标签页未响应/);
    assert.doesNotMatch(result.text, /11 个标签页|private|当前页面已崩溃/);
    assert.equal(Boolean(result.error), !sample.tree);
    if (sample.tree) assert.match(result.text, /登记/);
  }
  const crashed = { ...empty, crashedTabs: 9 };
  const f = fixture(crashed, { ...page, crashedTabs: 9 });
  const result = await f.look({ image: true });
  assert.equal(result.error, true);
  assert.doesNotMatch(result.text, /没有打开的页面|未响应/);
  assert.match((await f.open({ url, new_tab: true })).text, /新标签页/);
  assert.deepEqual(f.calls, ['read', 'newTab', 'read']);
});

test('failed preflight blocks all operations on the current page, including actions without refs', async () => {
  for (const state of [unverified, unreadable, empty, failed]) {
    for (const input of [click, { do: 'press', text: 'Enter' }, { do: 'scroll' },
      { do: 'type', target: 'e1', text: '资料' }, { do: 'upload', files: ['a.txt'] },
      { url: 'back' }, { url: 'forward' }, { url: 'reload' }]) {
      const f = fixture(state);
      const result = await (input.url ? f.open(input) : f.act(input));
      assert.equal(result.error, true);
      assert.deepEqual(f.calls, ['read']);
    }
  }
});

test('a missing snapshot invalidates earlier refs even if the name and number are unchanged', async () => {
  for (const state of [unreadable, unverified, failed]) {
    const f = fixture(page, state, page);
    await f.look();
    await f.look();
    const stale = await f.act(click);
    assert.equal(stale.error, true);
    assert.match(stale.text, /页面已变化，未操作/);
    assert.deepEqual(f.calls, ['read', 'read', 'read']);
    assert.equal((await f.act({ ...click, image: false })).error, undefined);
  }
});

test('post-action failure preserves the actual receipt but cannot confirm the resulting page', async () => {
  for (const state of [unverified, unreadable, failed]) {
    for (const [input, method, receipt] of [
      [click, 'click', /点了 .*登记/], [{ do: 'press', text: 'Enter' }, 'press', /按了 Enter/],
      [{ do: 'scroll' }, 'scroll', /往下翻了一屏/], [{ do: 'type', target: 'e1', text: '材料' }, 'fill', /打了「材料」/],
      [{ url: 'reload' }, 'reload', /刷新了页面/], [{ url }, 'open', /在新标签页里打开了/],
      [{ url, new_tab: true }, 'newTab', /在新标签页里打开了/],
    ]) {
      const f = input.url && input.url !== 'reload' ? fixture(page, state) : fixture(page, page, state);
      await f.look();
      f.calls.length = 0;
      const invoke = input.url ? f.open : f.act;
      const result = await invoke({ ...input, image: true });
      assert.equal(result.error, true);
      assert.match(result.text, receipt);
      assert.match(result.text, /仅需补读页面，无需重复操作/);
      assert.doesNotMatch(JSON.stringify([result, f.audit]), /private|localhost|没有打开的页面|截图/);
      assert.deepEqual(f.calls, method === 'open' || method === 'newTab' ? [method, 'read'] : ['read', method, 'read']);
    }
  }
});

test('switching requires a visible page identity and distinguishes a requested switch from a confirmed one', async () => {
  for (const state of [unreadable, unverified]) {
    const f = fixture(unverified, unverified, state);
    await f.look();
    const result = await f.open({ tab: 1, image: true });
    assert.equal(result.error, true);
    if (state === unreadable) assert.match(result.text, /换到了第 1 个标签页/);
    else assert.doesNotMatch(result.text, /换到了/);
    assert.deepEqual(f.calls, ['read', 'read', ['switch', 0, 1, url], 'read']);
  }
  const f = fixture(unverified, { ...unverified, tabs: [...tabs].reverse() });
  await f.look();
  assert.equal((await f.open({ tab: 1 })).error, true);
  assert.deepEqual(f.calls, ['read', 'read']);
  const missing = { ...unverified, tabs: [{ pageId: 1 }, tabs[1]] };
  const g = fixture(missing, missing, page);
  const list = await g.look();
  assert.doesNotMatch(list.text, /空白页/);
  assert.match(list.text, /标签页 1：身份未知/);
  assert.equal((await g.open({ tab: 1 })).error, true);
  assert.equal((await g.open({ tab: 1 })).error, true);
  assert.deepEqual(g.calls, ['read', 'read', 'read']);
});

test('a changed address or superseded user input cannot authorize a stale tab selection', async () => {
  const first = { ...unverified, crashedTabs: 9 };
  const changed = { ...first, tabs: [{ ...tabs[0], url: 'https://replacement.invalid/' }, tabs[1]] };
  const f = fixture(first, changed, changed, { ...page, ...changed.tabs[0], tabs: changed.tabs });
  await f.look();
  const result = await f.open({ tab: 1 });
  assert.equal(result.error, true);
  assert.deepEqual(f.calls, ['read', 'read']);
  assert.match((await f.open({ tab: 1 })).text, /换到了第 1 个/);
  assert.deepEqual(f.calls, ['read', 'read', 'read', ['switch', 0, 1, changed.tabs[0].url], 'read']);
  const h = fixture(first, first, { ...page, ...changed.tabs[0], tabs: changed.tabs });
  await h.look();
  const unconfirmed = await h.open({ tab: 1, image: true });
  assert.equal(unconfirmed.error, true);
  assert.doesNotMatch(unconfirmed.text, /换到了|登记|replacement.invalid/);
  assert.deepEqual(h.calls, ['read', 'read', ['switch', 0, 1, url], 'read']);

  const g = fixture(first, changed, changed);
  await g.look();
  let current = true;
  const read = g.backend.read;
  g.backend.read = async () => { current = false; return read(); };
  const stale = await g.tools.run('browser_open', { tab: 1 }, {}, { dotCurrent: () => current });
  assert.equal(stale.error, true);
  assert.doesNotMatch(stale.text, /replacement.invalid|换到了/);
  // The old request never published its list. A new request must see the new list first.
  assert.equal((await g.open({ tab: 1 })).error, true);
  assert.deepEqual(g.calls, ['read', 'read', 'read']);
});

test('waiting only proves a condition on a readable sample and never retries a failed read immediately', async () => {
  const f = fixture(unverified, unreadable, { ...page, tree: [] });
  const result = await f.act({ do: 'wait', gone: '登记', seconds: 2 });
  assert.equal(result.error, undefined);
  assert.match(result.text, /消失（2 秒）/);
  assert.deepEqual(f.calls, ['read', 'read', 'read']);
  for (const args of [{ gone: '登记' }, { text: '完成' }, {}]) {
    const g = fixture(unreadable, failed);
    const result = await g.act({ do: 'wait', seconds: 1, image: true, ...args });
    assert.equal(result.error, true);
    assert.doesNotMatch(result.text, /没等到|等到了|截图|private/);
    assert.deepEqual(g.calls, Object.keys(args).length ? ['read', 'read'] : ['read']);
  }
});

test('late identity changes stop execution at the last check, without leaking backend details', async () => {
  for (const input of [click, { do: 'scroll' }, { do: 'press', text: 'Enter' }, { url: 'reload' }]) {
    let stale = false;
    const f = fixture({ ...page, current() {
      if (stale) throw Object.assign(new Error(secret), { code: 'DOT_STALE' });
      stale = true;
    } });
    const result = await (input.url ? f.open(input) : f.act({ ...input, target: input.target && '登记' }));
    assert.equal(result.error, true);
    assert.doesNotMatch(JSON.stringify([result, f.audit]), /private|localhost/);
    assert.deepEqual(f.calls, ['read']);
  }
});

test('a replaced tab or document cannot inherit earlier text targets, keyboard commands or history operations', async () => {
  for (const input of [{ do: 'click', target: '登记' }, { do: 'press', text: 'Enter' }, { do: 'scroll' }, { url: 'reload' }]) {
    for (const replacement of [{ ...page, pageId: 3 }, { ...page, url: 'https://other.invalid/' }, page]) {
      const previous = { ...page, current() { if (replacement === page) throw Error('document replaced'); } };
      const f = fixture(previous, previous, replacement, replacement, replacement);
      const tool = input.url ? 'browser_open' : 'browser_act';
      await f.look();
      await f.tools.lands(tool, input);
      const result = await f.tools.run(tool, input);
      assert.equal(result.error, true);
      assert.match(result.text, /页面已变化，未操作/);
      assert.deepEqual(f.calls, ['read', 'read', 'read']);
      // A new decision can proceed on the explicitly returned replacement.
      assert.equal((await f.tools.run(tool, input)).error, undefined);
    }
  }
});

test('an expired page never receives a new URL, while a current page can be reused', async () => {
  for (const expired of [true, false]) {
    const current = () => { if (expired) throw Error('stale'); };
    const f = fixture({ ...page, current }, page);
    f.backend.open = async (_url, check, _report, _bind, prior) => {
      check();
      assert.equal(prior, current);
      prior();
      f.calls.push('open');
    };
    await f.look();
    const result = await f.open({ url });
    assert.equal(result.error, undefined);
    assert.deepEqual(f.calls, ['read', expired ? 'newTab' : 'open', 'read']);
    assert.equal(result.text.includes('新标签页'), expired);
  }
});

test('a popup returned by the original action can be used in the next explicit decision', async () => {
  const other = { ...page, ...tabs[1], tab: 1 };
  const f = fixture(page, page, other, other, other);
  await f.look();
  const result = await f.act({ do: 'click', target: 'e1' });
  assert.match(result.text, /other\.invalid/);
  assert.equal((await f.act({ do: 'press', text: 'Enter' })).error, undefined);
  assert.deepEqual(f.calls, ['read', 'read', 'click', 'read', 'read', 'press', 'read']);
});
