import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { setImmediate as turn } from 'node:timers/promises';
import { connectPages, createCdpBrowser } from '../src/computer/browser-cdp.js';
import { createBrowserTools } from '../src/computer/browser.js';

const url = 'https://new.invalid/';
const stalled = () => new Promise(() => {});

// Inject the real adapter's attachment seam. No network or browser is used.
function fixture(names, missing = 0) {
  const ctx = new EventEmitter(), log = [];
  const page = name => {
    const p = Object.assign(new EventEmitter(), {
      address: 'https://' + name + '.invalid/', name, focused: false, closed: false,
      url: () => p.address, isClosed: () => p.closed, title: async () => name,
      evaluate: async fn => fn.toString().includes('hasFocus') ? p.focused : true,
      ariaSnapshotJSON: async () => [{ role: 'button', name: '查看' + name, ref: 'e1' }],
      waitForLoadState: async () => {},
      bringToFront: async () => log.push('switch ' + name),
      screenshot: async () => { log.push('picture ' + name); return Buffer.from('shot'); },
      locator: () => ({ click: async () => { log.push('click ' + name); p.onClick?.(); } }),
      keyboard: { press: async () => log.push('press ' + name) },
      reload: async () => log.push('reload ' + name),
      goto: async next => { log.push('goto ' + name); p.address = next; },
    });
    return p;
  };
  const pages = names.map(page);
  ctx.pages = () => pages;
  ctx.newPage = async () => {
    log.push('new');
    const p = page('fresh');
    pages.push(p);
    ctx.emit('page', p);
    return p;
  };
  const browser = Object.assign(new EventEmitter(), {
    isConnected: () => true, contexts: () => [ctx],
    newBrowserCDPSession: async () => ({ on() {}, send: async method => log.push(method) }),
  });
  const backend = createCdpBrowser({
    endpoint: async () => ({ url: 'fixture' }),
    load: async () => ({
      chromium: { connectOverCDP: () => assert.fail('unisolated connection') },
      attach: async () => { log.push('attach'); return { browser, unavailableTabs: missing }; },
    }),
  });
  const { run } = createBrowserTools({ backend });
  return { backend, pages, log, ctx, browser, page,
    look: input => run('browser_look', input),
    act: input => run('browser_act', input),
    open: input => run('browser_open', input) };
}

test('partial cold connection exposes survivors for explicit selection only', async () => {
  const f = fixture(['one', 'two'], 2);
  const result = await f.look({ image: true });
  assert.equal(result.error, true);
  assert.match(result.text, /标签页 1：one.invalid[\s\S]*标签页 2：two.invalid[\s\S]*另有 2 个/);
  assert.doesNotMatch(result.text, /没有打开的页面|查看one|查看two/);
  assert.equal((await f.act({ do: 'press', text: 'Enter' })).error, true);
  assert.equal((await f.open({ url: 'reload' })).error, true);
  assert.deepEqual(f.log, ['attach']);
  assert.match((await f.open({ tab: 1 })).text, /查看one/);
  assert.equal((await f.act({ do: 'click', target: 'e1' })).error, undefined);
  assert.deepEqual(f.log, ['attach', 'switch one', 'Browser.setDownloadBehavior', 'click one']);
  f.pages[0].closed = true;
  f.pages[0].emit('close');
  assert.equal((await f.look()).error, true);
  assert.equal((await f.act({ do: 'press', text: 'End' })).error, true);
  assert.doesNotMatch(f.log.join(' '), /press|click two|new/);
});

test('an all-silent connection differs from an empty browser, neither creates a page on look', async () => {
  for (const missing of [0, 5]) {
    const f = fixture([], missing);
    const r = await f.look({ image: true });
    if (missing) {
      assert.equal(r.error, true);
      assert.match(r.text, /另有 5 个/);
      assert.doesNotMatch(r.text, /没有打开的页面/);
    } else assert.match(r.text, /没有打开的页面/);
    assert.equal((await f.act({ do: 'scroll' })).error, true);
    assert.deepEqual(f.log, ['attach']);
    assert.match((await f.open({ url })).text, /新标签页.*new.invalid/);
    assert.deepEqual(f.log, ['attach', 'Browser.setDownloadBehavior', 'new', 'goto fresh']);
  }
});

test('URL navigation does not overwrite a survivor or duplicate a fresh page', async () => {
  for (const new_tab of [false, true]) {
    const f = fixture(['old'], 1);
    assert.match((await f.open({ url, new_tab })).text, /新标签页/);
    assert.equal(f.pages[0].address, 'https://old.invalid/');
    assert.equal(f.pages[1].address, url);
    assert.match((await f.look()).text, /查看fresh/);
    assert.deepEqual(f.log, ['attach', 'Browser.setDownloadBehavior', 'new', 'goto fresh']);
  }
});

test('complete lists select a single proved foreground page, never the last by position', async () => {
  const f = fixture(['first', 'second']);
  f.pages[0].focused = true;
  assert.match((await f.look()).text, /查看first/);
  assert.deepEqual(f.log, ['attach']);
  for (const count of [0, 2]) {
    const uncertain = fixture(['one', 'two']);
    for (const p of uncertain.pages.slice(0, count)) p.focused = true;
    assert.equal((await uncertain.look()).error, true);
    assert.deepEqual(uncertain.log, ['attach']);
  }
});

test('stalled off-screen title cannot hide a usable page or select a different one', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(['visible', 'old']);
  f.pages[0].focused = true;
  f.pages[1].title = stalled;
  const reading = f.backend.read();
  await turn();
  t.mock.timers.tick(1000);
  const result = await reading;
  assert.equal(result.url, 'https://visible.invalid/');
  assert.equal(result.pageId, result.tabs[0].pageId);
  assert.equal(result.tabs[1].title, '');
  assert.equal(result.tree[0].name, '查看visible');
  assert.deepEqual(f.log, ['attach']);
});

test('a fully stalled renderer preserves page identity and can recover in place', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(['known']);
  const first = await f.backend.read();
  const p = f.pages[0], snapshot = p.ariaSnapshotJSON;
  p.title = p.ariaSnapshotJSON = stalled;
  const reading = f.backend.read();
  await turn();
  t.mock.timers.tick(1000);
  await turn();
  t.mock.timers.tick(5000);
  const result = await reading;
  assert.equal(result.unreadable, true);
  assert.equal(result.picture, undefined);
  assert.equal(result.pageId, first.pageId);
  assert.equal(result.url, first.url);
  assert.throws(first.current, /变化/);
  await assert.rejects(f.backend.press('Enter'), /不可用/);
  p.title = async () => '已恢复';
  p.ariaSnapshotJSON = snapshot;
  assert.equal((await f.backend.read()).pageId, first.pageId);
  assert.deepEqual(f.log, ['attach']);
});

test('after an action the unreadable receipt is an error, not a retry or a screenshot', async () => {
  const f = fixture(['known']);
  const p = f.pages[0];
  p.onClick = () => { p.ariaSnapshotJSON = async () => { throw Error('private'); }; };
  await f.look();
  const result = await f.act({ do: 'click', target: 'e1', image: true });
  assert.equal(result.error, true);
  assert.match(result.text, /查看known[\s\S]*known.invalid[\s\S]*内容未知/);
  assert.doesNotMatch(result.text, /没有打开的页面|private/);
  assert.equal((await f.act({ do: 'press', text: 'Enter' })).error, true);
  assert.deepEqual(f.log, ['attach', 'Browser.setDownloadBehavior', 'click known']);
  assert.match((await f.open({ url })).text, /新标签页/);
  assert.deepEqual(f.log.slice(-2), ['new', 'goto fresh']);
});

test('a stalled current page before goto is bypassed without replaying a failed navigation', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(['old']);
  await f.look();
  f.pages[0].evaluate = stalled;
  const opening = f.backend.open(url);
  await turn();
  t.mock.timers.tick(1000);
  await opening;
  assert.deepEqual(f.log, ['attach', 'Browser.setDownloadBehavior', 'new', 'goto fresh']);
  f.pages[1].goto = async () => { f.log.push('attempt'); throw Error('timeout'); };
  await assert.rejects(f.backend.open(url), /timeout/);
  assert.deepEqual(f.log.slice(-2), ['goto fresh', 'attempt']);
});

test('a changed page invalidates a previously valid operation before any key is sent', async () => {
  const f = fixture(['old']);
  const r = await f.backend.read();
  const popup = f.page('popup');
  f.pages.push(popup);
  f.ctx.emit('page', popup);
  await assert.rejects(f.backend.press('Enter', null, r.current), /变化/);
  assert.deepEqual(f.log, ['attach']);
});

for (const source of ['unrelated page', 'uncalled popup', 'reconnection']) {
  test('the same control on a replacement page is not a target after ' + source, async () => {
    const f = fixture(['old']);
    const old = f.pages[0], other = f.page('other');
    other.ariaSnapshotJSON = old.ariaSnapshotJSON;
    assert.match((await f.look()).text, /查看old/);
    if (source === 'reconnection') {
      f.pages.splice(0, 1, other);
      f.browser.emit('disconnected');
    } else {
      f.pages.push(other);
      f.ctx.emit('page', other);
      if (source === 'uncalled popup') old.emit('popup', other);
    }
    assert.equal((await f.act({ do: 'click', target: '查看old' })).error, true);
    assert.equal((await f.act({ do: 'press', text: 'Enter' })).error, true);
    assert.equal((await f.look({ image: true })).error, true);
    assert.match((await f.open({ url })).text, /新标签页/);
    assert.equal(other.address, 'https://other.invalid/');
    assert.deepEqual(f.log.filter(x => x !== 'attach'), ['Browser.setDownloadBehavior', 'new', 'goto fresh']);
  });
}

test('a popup from the executing opener is eligible and can receive the next action', async () => {
  const f = fixture(['old']);
  const source = f.pages[0], popup = f.page('child');
  source.onClick = () => {
    f.pages.push(popup);
    f.ctx.emit('page', popup);
    source.emit('popup', popup);
  };
  await f.look();
  assert.match((await f.act({ do: 'click', target: '查看old' })).text, /查看child/);
  assert.equal((await f.act({ do: 'press', text: 'Enter' })).error, undefined);
  assert.deepEqual(f.log, ['attach', 'Browser.setDownloadBehavior', 'click old', 'press child']);
});

test('unrelated pages and revoked clicks cannot create an active popup', async () => {
  for (const kind of ['different opener', 'revoked']) {
    const f = fixture(['old', 'background']);
    const [old, background] = f.pages;
    old.focused = true;
    let permitted = true;
    old.onClick = () => {
      const popup = f.page('child');
      f.pages.push(popup);
      if (kind === 'revoked') permitted = false;
      f.ctx.emit('page', popup);
      (kind === 'revoked' ? old : background).emit('popup', popup);
    };
    const r = await f.backend.read();
    await f.backend.click('e1', () => { if (!permitted) throw Error('revoked'); r.current(); });
    assert.equal((await f.backend.read()).unverified, true);
    await assert.rejects(f.backend.press('Enter'), /不可用/);
    assert.deepEqual(f.log, ['attach', 'Browser.setDownloadBehavior', 'click old']);
  }
});

test('a navigation checks the shown document before reusing the page but not when opening a new page', async () => {
  const f = fixture(['old']);
  const before = await f.backend.read();
  f.pages[0].evaluate = async () => { f.pages[0].address = 'https://other.invalid/'; return true; };
  await assert.rejects(f.backend.open(url, undefined, undefined, undefined, before.current), /变化/);
  assert.equal(f.pages[0].address, 'https://other.invalid/');
  await f.backend.newTab(url);
  assert.deepEqual(f.log, ['attach', 'Browser.setDownloadBehavior', 'new', 'goto fresh']);
});

test('an old tab that hangs during focus cannot leave the previous page authorized', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(['first', 'old']);
  f.pages[0].focused = true;
  const old = f.pages[1], previous = await f.backend.read();
  const target = previous.tabs[1];
  old.address = 'https://changed.invalid/';
  await assert.rejects(f.backend.switchTab(1, undefined, target.pageId, target.url), /标签页已改变/);
  const late = Promise.withResolvers();
  old.bringToFront = () => { f.log.push('switch old'); return late.promise; };
  const switching = f.backend.switchTab(1, undefined, target.pageId, old.address);
  await turn();
  t.mock.timers.tick(5000);
  await assert.rejects(switching, /无法确认标签页已切换/);
  late.resolve();
  assert.throws(previous.current, /变化/);
  assert.equal((await f.backend.read()).unverified, true);
  await assert.rejects(f.backend.press('Enter'), /不可用/);
  assert.deepEqual(f.log, ['attach', 'switch old']);
});

function transport(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const sent = [], received = [], socket = new EventEmitter(), done = Promise.withResolvers();
  socket.readyState = 1;
  socket.send = raw => sent.push(JSON.parse(raw));
  socket.terminate = () => { socket.readyState = 3; };
  let connection, next = 0;
  const chromium = { connectOverCDP(wire) {
    connection = wire;
    wire.onmessage = msg => received.push(msg);
    return done.promise;
  } };
  const result = connectPages(socket, chromium, { settle: 50 });
  const emit = msg => socket.emit('message', JSON.stringify(msg));
  const send = (method, sessionId) => {
    const cmd = { id: ++next, method, sessionId };
    connection.send(cmd);
    return cmd;
  };
  const auto = send('Target.setAutoAttach');
  const attach = (sessionId, props = {}) => {
    emit({ method: 'Target.attachedToTarget', params: {
      sessionId, targetInfo: { type: 'page' }, waitingForDebugger: false, ...props,
    } });
    return [send('Page.enable', sessionId), send('Page.getFrameTree', sessionId)];
  };
  const reply = (cmd, error) => emit({ id: cmd.id, sessionId: cmd.sessionId, ...(error ? { error } : { result: {} }) });
  const crash = sessionId => emit({ method: 'Inspector.targetCrashed', sessionId });
  const detach = sessionId => emit({ method: 'Target.detachedFromTarget', params: { sessionId } });
  const requests = method => sent.filter(m => m.method === method);
  return { attach, reply, auto, crash, detach, result, done, received, requests, emit, socket, send };
}

test('the 15 responsive and 9 crashed sessions separate before the silence timer', async t => {
  const c = transport(t);
  for (let i = 0; i < 24; i++) {
    const [enable] = c.attach('p' + i);
    if (i < 15) c.reply(enable);
    else if (i < 20) c.crash('p' + i);
  }
  const probes = c.requests('Inspector.enable');
  assert.equal(probes.length, 24);
  probes.forEach(cmd => c.reply(cmd));
  const detachments = () => c.requests('Target.detachFromTarget');
  assert.equal(detachments().length, 0);
  c.reply(c.auto);
  assert.equal(detachments().length, 5);
  for (let i = 20; i < 24; i++) c.crash('p' + i);
  c.crash('p20');
  const detach = detachments();
  assert.deepEqual(detach.map(m => m.params.sessionId), Array.from({ length: 9 }, (_, i) => 'p' + (i + 15)));
  for (const cmd of detach) { c.reply(cmd); c.detach(cmd.params.sessionId); }
  t.mock.timers.tick(50);
  assert.equal(detachments().length, 9);
  c.done.resolve({});
  assert.deepEqual(await c.result, { browser: {}, crashedTabs: 9, unavailableTabs: 0 });
  assert.equal(c.received.some(msg => msg.id < 0), false);
  assert.equal(c.socket.readyState, 1);
  assert.equal(c.received.some(msg => msg.method === 'Inspector.targetCrashed'), false);
  c.crash('p0');
  assert.equal(c.received.at(-1).method, 'Inspector.targetCrashed');
  assert.equal(detachments().length, 9);
});

test('a crash, an unresponsive page and a recovered renderer are counted separately', async t => {
  const c = transport(t);
  c.attach('crashed');
  c.attach('silent');
  const [healthy] = c.attach('recovered');
  c.attach('paused', { waitingForDebugger: true });
  c.crash('recovered');
  c.emit({ method: 'Inspector.targetReloadedAfterCrash', sessionId: 'recovered' });
  c.reply(healthy);
  c.crash('crashed');
  c.crash('paused');
  c.reply(c.auto);
  c.attach('late');
  c.crash('late');
  assert.equal(c.requests('Inspector.enable').length, 3);
  assert.deepEqual(c.requests('Target.detachFromTarget').map(m => m.params.sessionId), ['crashed']);
  t.mock.timers.tick(50);
  assert.deepEqual(c.requests('Target.detachFromTarget').map(m => m.params.sessionId), ['crashed', 'silent']);
  c.detach('silent');
  c.detach('crashed');
  c.done.resolve({});
  assert.deepEqual(await c.result, { browser: {}, crashedTabs: 1, unavailableTabs: 1 });
});

test('failed auto-attach and a native detach before the batch reply never detach another session', async t => {
  const c = transport(t);
  c.attach('gone');
  c.crash('gone');
  c.detach('gone');
  c.attach('crashed');
  c.crash('crashed');
  c.reply(c.auto, { code: -32000, message: 'failed' });
  t.mock.timers.tick(100);
  assert.deepEqual(c.requests('Target.detachFromTarget'), []);
  c.done.reject(new Error('failed'));
  await assert.rejects(c.result, /failed/);
});

test('a live crash retires only its pending replies, including after a reload', async t => {
  const c = transport(t);
  c.attach('open');
  c.attach('other');
  c.reply(c.auto);
  c.done.resolve({});
  await c.result;
  const old = c.send('Page.bringToFront', 'open');
  const stable = c.send('Page.enable', 'other');
  c.crash('open');
  c.emit({ method: 'Inspector.targetReloadedAfterCrash', sessionId: 'open' });
  const next = c.send('Page.getFrameTree', 'open');
  c.reply(old);
  c.reply(stable);
  c.reply(next);
  assert.deepEqual(c.received.slice(-4).map(m => m.id ?? m.method),
    ['Inspector.targetCrashed', 'Inspector.targetReloadedAfterCrash', stable.id, next.id]);
  assert.deepEqual(c.requests('Target.detachFromTarget'), []);
});

test('a superseded connection cannot publish over a newer connection', async () => {
  const first = Promise.withResolvers(), reports = [];
  const browser = () => Object.assign(new EventEmitter(), {
    isConnected: () => true, contexts: () => [Object.assign(new EventEmitter(), { pages: () => [] })],
    close: async () => {},
  });
  const stale = browser(), current = browser();
  let n = 0;
  const backend = createCdpBrowser({
    endpoint: async () => ({ url: 'fixture' }),
    onConnection() {
      const ticket = ++n;
      return value => reports.push([ticket, value]);
    },
    load: async () => ({ attach: async () => {
      if (n === 1) return first.promise;
      if (n === 2) throw Error('lost');
      return { browser: current };
    } }),
  });
  const old = backend.read();
  await turn();
  await backend.disconnect();
  await assert.rejects(backend.read(), /初始化失败/);
  assert.equal((await backend.read()).empty, true);
  first.resolve({ browser: stale });
  await assert.rejects(old, /初始化失败/);
  stale.emit('disconnected');
  assert.deepEqual(reports, [[2, false], [3, true]]);
  current.emit('disconnected');
  assert.deepEqual(reports.at(-1), [3, false]);
});

test('a real Playwright protocol client accepts late replies after a private crash probe', async t => {
  const { chromium } = await import('playwright-core');
  const socket = new EventEmitter();
  const emit = msg => socket.emit('message', JSON.stringify(msg));
  const sent = [];
  socket.readyState = 1;
  socket.terminate = () => { socket.readyState = 3; socket.emit('close'); };
  // Only the in-memory CDP transport is exercised. The crashed session
  // never answers either page probe but other pending commands do settle.
  socket.send = raw => {
    const { method, id, sessionId, params } = JSON.parse(raw);
    sent.push(method);
    if (sessionId === 'crashed' && ['Page.enable', 'Page.getFrameTree'].includes(method)) return;
    setImmediate(() => {
      const result = {};
      if (method === 'Browser.getVersion') Object.assign(result, { product: 'Chrome/142.0.0', userAgent: 'Chrome/142.0.0' });
      if (method === 'Page.getFrameTree') result.frameTree = { frame: {
        id: 'H', loaderId: 'L', url: 'https://healthy.invalid', mimeType: 'text/html', securityOrigin: 'https://healthy.invalid',
      } };
      if (method === 'Target.setAutoAttach' && !sessionId) {
        for (const [name, targetId] of [['healthy', 'H'], ['crashed', 'C']]) emit({
          method: 'Target.attachedToTarget', params: { sessionId: name, waitingForDebugger: false,
            targetInfo: { type: 'page', targetId, browserContextId: 'ctx', url: 'https://' + name + '.invalid' } },
        });
      }
      if (method === 'Inspector.enable' && sessionId === 'crashed')
        emit({ method: 'Inspector.targetCrashed', sessionId, params: {} });
      if (method === 'Target.detachFromTarget') {
        assert.equal(params.sessionId, 'crashed');
        emit({ method: 'Target.detachedFromTarget', params: { sessionId: 'crashed', targetId: 'C' } });
      }
      emit({ id, sessionId, result });
    });
  };
  const result = await connectPages(socket, chromium, { timeout: 3000 });
  t.after(() => result.browser.close());
  assert.equal(result.crashedTabs, 1);
  assert.equal(result.unavailableTabs, 0);
  assert.deepEqual(result.browser.contexts()[0].pages().map(p => p.url()), ['https://healthy.invalid']);
  assert.equal(sent.filter(method => method === 'Target.detachFromTarget').length, 1);
  assert.equal(sent.some(method => ['Target.closeTarget', 'Page.reload', 'Page.navigate'].includes(method)), false);
});
