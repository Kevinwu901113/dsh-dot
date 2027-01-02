import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { setImmediate as turn } from 'node:timers/promises';
import { createCdpBrowser } from '../src/computer/browser-cdp.js';
import { createBrowserTools } from '../src/computer/browser.js';

const url = 'https://example.invalid/story?q=private#section';
const address = url.split('#')[0];
const http = { httpStatus: 200, origin: 'https://example.invalid' };
const status = { ...http, invalidated: true };

function fixture(t) {
  const frame = {}, context = new EventEmitter(), started = Promise.withResolvers();
  const complete = Promise.withResolvers(), body = Promise.withResolvers();
  const events = [], previews = [], reads = [], calls = [];
  const page = Object.assign(new EventEmitter(), {
    address: 'about:blank', visible: true, closed: false,
    mainFrame: () => frame, url: () => page.address, isClosed: () => page.closed,
    title: async () => '新闻', bringToFront: async () => calls.push('focus'),
    waitForLoadState: async () => {},
    ariaSnapshotJSON: async () => [{ role: 'button', name: '更多', ref: 'e1' }],
    locator(name) {
      assert.equal(name, 'body');
      return { async evaluate(fn, arg, options) {
        reads.push(options);
        const innerText = await body.promise;
        const bodyElement = { ownerDocument: { visibilityState: page.visible ? 'visible' : 'hidden' },
          isConnected: !page.detached, checkVisibility: () => !page.hidden, innerText };
        bodyElement.ownerDocument.body = page.replaced ? {} : bodyElement;
        return fn(bodyElement);
      } };
    },
    async goto(target, options) {
      calls.push({ target, options });
      started.resolve();
      return complete.promise;
    },
  });
  const pages = [page];
  context.pages = () => pages;
  const browser = Object.assign(new EventEmitter(), {
    isConnected: () => true, contexts: () => [context],
    newBrowserCDPSession: async () => ({ on() {}, send: async () => {} }),
  });
  const backend = createCdpBrowser({
    endpoint: async () => ({ url: 'fixture' }),
    load: async () => ({ chromium: { connectOverCDP: async () => browser } }),
  });
  const tools = createBrowserTools({ backend });
  const controller = new AbortController();
  const exec = { signal: controller.signal, dotObserve(text, preview) {
    events.push(JSON.parse(text));
    previews.push(preview);
  } };
  const request = (where = address, prior = null, owner = frame) => ({
    url: () => where, redirectedFrom: () => prior, isNavigationRequest: () => true, frame: () => owner,
  });
  const response = (req, code = 200) => page.emit('response', {
    request: () => req, status: () => code, url: req.url,
  });
  const commit = (where = url) => {
    page.address = where;
    page.emit('framenavigated', frame);
  };
  function navigate() {
    const req = request();
    page.emit('request', req);
    response(req);
    commit();
  }
  const open = () => tools.run('browser_open', { url }, {}, exec);
  t.after(() => { complete.resolve(); body.resolve(''); });
  return { events, previews, reads, calls, page, context, pages, backend, controller,
    started, complete, body, request, response, commit, navigate, open, exec };
}

test('the requested main document supplies early text while goto is still waiting', async t => {
  const f = fixture(t);
  let finished = false;
  const result = f.open().finally(() => { finished = true; });
  await f.started.promise;
  const req = f.request();
  f.page.emit('request', req);
  f.response(f.request(address, null, {}));
  f.response(f.request()); // Same URL, different request object.
  f.response(req);
  assert.deepEqual(f.events, [http]);
  assert.equal(f.reads.length, 0);
  f.commit();
  f.body.resolve('新正文');
  await turn();
  assert.deepEqual(f.events, [http, { ...http, text: '新正文' }]);
  assert.deepEqual(JSON.parse(f.previews[0]()), f.events.at(-1));
  assert.equal(finished, false);
  assert.deepEqual(f.calls, [{ target: url, options: { waitUntil: 'domcontentloaded', timeout: 30_000 } }]);
  f.complete.resolve();
  const receipt = await result;
  assert.match(receipt.text, /更多/);
  assert.doesNotMatch(JSON.stringify(f.events), /private|section|e1/);
  assert.equal(f.page.listenerCount('response'), 0);
  assert.equal(f.page.listenerCount('request'), 0);
});

test('redirects preserve the original request and reject foreign body previews', async t => {
  for (const origin of ['https://example.invalid', 'https://other.invalid']) {
    const f = fixture(t);
    const task = f.backend.open(url, undefined, f.exec.dotObserve);
    await f.started.promise;
    const first = f.request();
    f.page.emit('request', first);
    f.response(first, 302);
    const next = f.request(origin + '/next', first);
    f.page.emit('request', next);
    f.commit(next.url());
    f.response(next);
    f.body.resolve('正文');
    await turn();
    assert.deepEqual(f.events, origin === http.origin ? [http, { ...http, text: '正文' }]
      : [{ ...http, origin }]);
    f.complete.resolve();
    await task;
  }
});

test('late text cannot cross a revocation, focus change or a second navigation', async t => {
  for (const end of ['revoke', 'focus', 'popup', 'close', 'same-url', 'new-url', 'dialog']) {
    const f = fixture(t);
    const task = f.open();
    await f.started.promise;
    f.navigate();
    assert.equal(f.reads.length, 1);
    if (end === 'revoke') f.controller.abort();
    if (end === 'focus') f.page.visible = false;
    if (end === 'popup') f.context.emit('page', new EventEmitter());
    if (end === 'close') { f.page.closed = true; f.page.emit('close'); }
    if (end === 'same-url') f.page.emit('request', f.request());
    if (end === 'new-url') f.commit('https://other.invalid/');
    if (end === 'dialog') f.page.emit('dialog', {});
    f.body.resolve('过时内容');
    await turn();
    assert.equal(f.events.some(e => e.text), false, end);
    if (end !== 'focus') assert.deepEqual(JSON.parse(f.previews[0]()), status, end);
    f.complete.resolve();
    const result = await task;
    if (end !== 'focus' && end !== 'dialog') assert.equal(result.error, true, end);
  }
});

test('an intervening utterance retires the preview but keeps the original page receipt', async t => {
  const f = fixture(t);
  let current = true;
  f.exec.dotCurrent = () => current;
  f.backend.settle = async () => {};
  const task = f.open();
  await f.started.promise;
  f.navigate();
  current = false;
  f.body.resolve('过时内容');
  await turn();
  assert.deepEqual(f.events, [http]);
  assert.deepEqual(JSON.parse(f.previews[0]()), status);
  f.complete.resolve();
  const receipt = await task;
  assert.equal(receipt.error, undefined);
  assert.match(receipt.text, /更多/);
});

test('a later same-URL open revokes the first preview even if the page has not moved', async t => {
  const f = fixture(t);
  const first = f.open();
  await f.started.promise;
  f.navigate();
  f.body.resolve('第一版');
  await turn();
  assert.equal(f.events.at(-1).text, '第一版');
  const second = f.open();
  await turn();
  assert.deepEqual(JSON.parse(f.previews[0]()), status);
  f.navigate();
  await turn();
  assert.equal(f.calls.length, 2);
  assert.deepEqual(f.events.at(-1), { ...http, text: '第一版' });
  f.complete.resolve();
  assert.equal((await first).error, true);
  assert.equal((await second).error, undefined);
});

test('navigation success and failure never wait for a stalled preview', async t => {
  for (const fail of [false, true]) {
    const f = fixture(t);
    const task = f.backend.open(url, undefined, f.exec.dotObserve);
    await f.started.promise;
    f.navigate();
    if (fail) {
      f.complete.reject(Error('navigation timeout'));
      await assert.rejects(task, /navigation timeout/);
    } else {
      f.complete.resolve();
      await task;
    }
    assert.equal(f.page.listenerCount('response'), 0);
    assert.equal(f.page.listenerCount('framenavigated'), 1);
    f.body.resolve('迟到的正文');
    await turn();
    assert.equal(f.events.some(e => e.text), !fail);
  }
});

test('a short read has a bounded body, does not change focus and does not assign control refs', async t => {
  const f = fixture(t);
  const task = f.backend.open(url, undefined, f.exec.dotObserve);
  await f.started.promise;
  f.navigate();
  f.body.resolve('a'.repeat(1199) + '📰' + 'b'.repeat(3000));
  await turn();
  assert.equal(f.events.at(-1).text.length, 1199);
  assert.equal(f.reads.length, 1);
  assert.equal(f.calls.length, 1);
  f.complete.resolve();
  await task;
});

test('a second document during the final read cannot become the first navigation receipt', async t => {
  const f = fixture(t);
  f.backend.settle = async () => f.commit();
  const task = f.open();
  await f.started.promise;
  f.navigate();
  f.body.resolve('原文');
  await turn();
  f.complete.resolve();
  const result = await task;
  assert.equal(result.error, true);
  assert.doesNotMatch(result.text, /更多/);
  assert.deepEqual(JSON.parse(f.previews[0]()), status);
});

test('a page already returned cannot publish a late result from a stalled body read', async t => {
  const f = fixture(t);
  f.backend.settle = async () => {};
  const task = f.open();
  await f.started.promise;
  f.navigate();
  f.complete.resolve();
  assert.equal((await task).error, undefined);
  f.body.resolve('已过期的正文');
  await turn();
  assert.deepEqual(f.events, [http]);
  assert.equal(f.reads[0].signal.aborted, true);
});

test('a redirect out and back never supplies an early body', async t => {
  const f = fixture(t);
  const task = f.backend.open(url, undefined, f.exec.dotObserve);
  await f.started.promise;
  const first = f.request();
  f.page.emit('request', first);
  f.response(first, 302);
  const other = f.request('https://other.invalid/step', first);
  f.page.emit('request', other);
  f.response(other, 302);
  const back = f.request(address, other);
  f.page.emit('request', back);
  f.response(back);
  f.commit();
  f.body.resolve('跨域内容');
  await turn();
  assert.deepEqual(f.events, [http]);
  assert.equal(f.reads.length, 0);
  f.complete.resolve();
  await task;
});

function otherPage(f) {
  const page = Object.assign(new EventEmitter(), {
    mainFrame: () => page, isClosed: () => false, url: () => 'https://other.invalid/',
    title: async () => '另一个页面', ariaSnapshotJSON: async () => ['其他页面正文'],
    screenshot: async () => Buffer.from('other'), bringToFront: async () => {},
  });
  f.pages.push(page);
  f.context.emit('page', page);
  return page;
}

test('a hidden, disconnected or replaced body cannot expose its fallback text', async t => {
  for (const state of ['hidden', 'detached', 'replaced']) {
    const f = fixture(t);
    const task = f.open();
    await f.started.promise;
    f.navigate();
    f.page[state] = true;
    f.body.resolve('不可见数据');
    await turn();
    assert.deepEqual(f.events, [http], state);
    f.backend.settle = async () => {};
    f.complete.resolve();
    assert.match((await task).text, /更多/);
  }
});

test('dismissing a dialog cannot make the old preview current again', async t => {
  const f = fixture(t);
  const task = f.open();
  await f.started.promise;
  f.navigate();
  f.body.resolve('旧页面内容');
  await turn();
  assert.equal(JSON.parse(f.previews[0]()).text, '旧页面内容');
  f.page.emit('dialog', { dismiss: async () => {} });
  await f.backend.dialog(false);
  assert.deepEqual(JSON.parse(f.previews[0]()), status);
  assert.deepEqual(f.events.at(-1), status);
  f.complete.resolve();
  f.backend.settle = async () => {};
  assert.match((await task).text, /更多/);
});

test('failed navigation can only read back the original, still permitted page', async t => {
  for (const event of ['same', 'abort', 'popup', 'close', 'reload', 'during-read']) {
    const f = fixture(t);
    const task = f.open();
    await f.started.promise;
    f.navigate();
    let created = 0;
    f.context.newPage = async () => { created++; return f.page; };
    if (event === 'abort') f.controller.abort();
    if (event === 'popup') otherPage(f);
    if (event === 'close') { f.page.closed = true; f.page.emit('close'); }
    if (event === 'reload') f.commit();
    if (event === 'during-read') f.page.ariaSnapshotJSON = async () => {
      otherPage(f);
      return ['原页面正文'];
    };
    f.complete.reject(Error('navigation timeout'));
    const result = await task;
    assert.equal(result.error, true);
    assert.equal(created, 0);
    if (event === 'same') assert.match(result.text, /更多/);
    else assert.doesNotMatch(result.text, /更多|正文|private|other.invalid/, event);
  }
});

test('a switch is confirmed only for the selected page after it settles', async t => {
  for (const event of ['rejected', 'popup', 'closed', 'success']) {
    const f = fixture(t);
    const tools = createBrowserTools({ backend: f.backend });
    const session = {};
    await tools.run('browser_look', {}, session, f.exec);
    const other = otherPage(f);
    const unverified = await tools.run('browser_look', {}, session, f.exec);
    assert.equal(unverified.error, true);
    assert.match(unverified.text, /标签页 2：other.invalid/);
    const switched = await tools.run('browser_open', { tab: 2 }, session, f.exec);
    assert.match(switched.text, /换到了第 2 个/);
    let created = 0;
    f.context.newPage = async () => { created++; return other; };
    if (event === 'rejected') f.page.bringToFront = async () => { throw Error('failed'); };
    f.backend.settle = async () => {
      if (event === 'popup') otherPage(f);
      if (event === 'closed') { f.page.closed = true; f.page.emit('close'); }
    };
    const result = await tools.run('browser_open', { tab: 1 }, session, f.exec);
    assert.equal(created, 0);
    if (event === 'success') assert.match(result.text, /换到了第 1 个/);
    else {
      assert.equal(result.error, true, event);
      assert.doesNotMatch(result.text, /换到了|其他页面正文/);
    }
    if (event === 'rejected') assert.equal((await f.backend.read()).url, other.url());
  }
});

test('an opening receipt captures the original page, never a newly active tab or reloaded document', async t => {
  for (const action of ['popup', 'reload']) {
    const f = fixture(t);
    f.backend.settle = async () => {};
    const tools = createBrowserTools({ backend: f.backend });
    const read = f.backend.read;
    f.backend.read = async check => {
      const snapshot = await read(check);
      const picture = snapshot.picture;
      snapshot.picture = () => {
        if (action === 'popup') otherPage(f);
        else f.commit();
        return picture();
      };
      return snapshot;
    };
    f.page.screenshot = async () => Buffer.from('original');
    const task = tools.run('browser_open', { url, image: true }, {}, f.exec);
    await f.started.promise;
    f.navigate();
    f.complete.resolve();
    const result = await task;
    assert.match(result.text, /更多/);
    if (action === 'popup') assert.equal(result.image.data.toString(), 'original');
    else assert.equal(result.image, undefined);
  }
});
