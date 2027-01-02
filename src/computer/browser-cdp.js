// dsh-dot/computer/browser-cdp: the backend of her browser's tools (browser.js) — the Chromium already running in her
// VM, driven from here with playwright-core over its DevTools endpoint behind the gateway key. Nothing is installed in
// the VM for it. The page is read as Playwright's accessibility snapshot for AI (`ariaSnapshotJSON({ mode: 'ai' })`,
// the one Playwright MCP gives, with refs), and an element is reached by its ref (`aria-ref=…`). playwright-core is a
// dependency of its own.
//
// Downloads go to her computer's Downloads folder (the browser saves them; Browser.downloadWillBegin/Progress say what
// and when). A file to upload is a path in her computer: it is handed to the page's file field by the browser itself
// (DOM.setFileInputFiles), never read here. A dialog the page opens is held open until she answers it; a file chooser
// is caught instead of opening on the desktop.

import { head } from '../cut.js';

const ACTION_MS = 5_000, NAV_MS = 30_000, SETTLE_MS = 3_000;

// Transport errors can include the debugger URL, request headers and call log.
// Only a fixed stage and message may cross into the tool result or audit.
function connectionError(stage) {
  const message = stage === 'endpoint' ? '找不到浏览器连接入口' : '浏览器连接初始化失败';
  return Object.assign(new Error(message), { code: 'DOT_BROWSER_CONNECT', stage });
}

/**
 * The browser's endpoint behind the gateway: `ws://127.0.0.1:<port>/cdp/devtools/browser/<id>` and the key headers.
 * Prefer the version endpoint already checked at startup, falling back to the image's browser info; whatever
 * host either names (the VM's own view of itself), the socket goes through the gateway's /cdp.
 */
export async function cdpEndpoint({ base, headers, fetch: get = fetch }) {
  const tries = [
    [`${base}/cdp/json/version`, (j) => j?.webSocketDebuggerUrl],
    [`${base}/v1/browser/info`, (j) => j?.data?.cdp_url ?? j?.cdp_url],
  ];
  for (const [url, pick] of tries) {
    try {
      const res = await get(url, { headers, signal: AbortSignal.timeout(5000) });
      if (!res.ok) continue;
      const raw = pick(await res.json());
      if (!raw) continue;
      const path = new URL(raw).pathname;
      return { url: `${base.replace(/^http/, 'ws')}${path.startsWith('/cdp/') ? path : `/cdp${path}`}`, headers };
    } catch { /* Try the other discovery route on the same gateway. */ }
  }
  throw connectionError('endpoint');
}

// Playwright waits for *all* old tabs before exposing the browser. We can let
// go of our own attachment to a stalled old renderer. This
// never closes a tab or supplies a synthetic reply to a protocol command.
export async function connectPages(socket, chromium, { timeout = 15_000, settle = SETTLE_MS } = {}) {
  const initial = new Map(), pending = new Map(), releasing = new Map();
  let batch, timer, sending = 0, unavailableTabs = 0, crashedTabs = 0, starting = true;
  function detach(sessionId, crashed) {
    if (!starting || socket.readyState !== 1 || releasing.has(sessionId)) return;
    releasing.set(sessionId, crashed);
    socket.send(JSON.stringify({ id: --sending, method: 'Target.detachFromTarget', params: { sessionId } }));
  }
  function release() {
    for (const [sessionId, page] of initial)
      if (!page.answered && page.checks.size === 2) detach(sessionId, page.crashed);
  }
  const transport = {
    send(m) {
      if (socket.readyState !== 1) return;
      const call = { sessionId: m.sessionId };
      if (m.sessionId) pending.set(m.id, call);
      if (starting) {
        if (!m.sessionId && m.method === 'Target.setAutoAttach') batch ??= m.id;
        const page = initial.get(m.sessionId);
        if (page && (m.method === 'Page.enable' || m.method === 'Page.getFrameTree')) {
          page.checks.add(m.method);
          call.probe = page;
        }
      }
      socket.send(JSON.stringify(m));
    },
    close() { socket.terminate(); },
  };
  socket.on('close', () => { pending.clear(); transport.onclose?.(); });
  socket.on('error', () => socket.terminate());
  socket.on('message', data => {
    let m;
    try { m = JSON.parse(data); } catch { socket.terminate(); return; }
    if (m.id < 0 && m.id >= sending) return; // our Inspector and detach acknowledgements
    if (starting) {
      const p = m.params;
      if (!m.sessionId && m.method === 'Target.attachedToTarget' && batch !== undefined && !timer &&
          p?.targetInfo?.type === 'page' && p.waitingForDebugger === false && p.sessionId) {
        initial.set(p.sessionId, { checks: new Set() });
        socket.send(JSON.stringify({ id: --sending, sessionId: p.sessionId, method: 'Inspector.enable' }));
      }
      const page = initial.get(m.sessionId);
      if (page && m.method === 'Inspector.targetCrashed') {
        page.crashed = true;
        if (timer) detach(m.sessionId, true);
        // This is our own startup probe. Playwright clears the session's
        // pending command IDs on a crash, before their late replies arrive.
        // Let the native detached event dispose of this session instead.
        return;
      }
      if (page && m.method === 'Inspector.targetReloadedAfterCrash' && page.crashed) {
        page.crashed = false;
        return;
      }
      if (m.id !== undefined && m.id === batch && !m.error && !timer) {
        timer = setTimeout(release, settle);
        for (const [sessionId, page] of initial) if (page.crashed) detach(sessionId, true);
      }
      if (!m.sessionId && m.method === 'Target.detachedFromTarget') {
        initial.delete(p.sessionId);
        if (releasing.get(p.sessionId)) crashedTabs++;
        else if (releasing.has(p.sessionId)) unavailableTabs++;
        releasing.delete(p.sessionId);
      }
    }
    const call = pending.get(m.id);
    if (call && call.sessionId === m.sessionId) {
      pending.delete(m.id);
      if (call.crashed) return;
      // Even an error response proves a renderer answered.
      if (call.probe) call.probe.answered = true;
    }
    // Forward live crashes normally. Playwright rejects the pending calls in
    // that session, so only their late replies must stay on this side.
    if (m.method === 'Inspector.targetCrashed' || m.method === 'Target.detachedFromTarget') {
      const crashed = m.method === 'Inspector.targetCrashed';
      const sessionId = crashed ? m.sessionId : m.params?.sessionId;
      for (const [id, item] of pending) if (item.sessionId === sessionId) {
        if (crashed) item.crashed = true;
        else pending.delete(id);
      }
    }
    transport.onmessage?.(m);
  });
  try {
    const browser = await chromium.connectOverCDP(transport, { noDefaults: true, timeout });
    if (releasing.size) throw connectionError('initialize');
    return { browser, unavailableTabs, ...(crashedTabs && { crashedTabs }) };
  } catch (err) {
    socket.terminate();
    throw err;
  } finally {
    starting = false;
    clearTimeout(timer);
    initial.clear();
  }
}

async function openSocket({ url, headers }, signal) {
  const { default: WebSocket } = await import('ws');
  signal?.throwIfAborted();
  const socket = new WebSocket(url, { headers, handshakeTimeout: 5000, perMessageDeflate: false, signal });
  await new Promise((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
    socket.once('close', () => reject(connectionError('initialize')));
  });
  return socket;
}

async function attach(address, chromium) {
  return connectPages(await openSocket(address), chromium);
}

// Only the browser UUID can establish continuity across diagnostic sockets.
// A gateway address, a page endpoint or an opaque token cannot do so.
function browserEpoch(address) {
  if (typeof address !== 'string') return;
  const match = /^wss?:\/\/[^/?#@]+\/(?:cdp\/)?devtools\/browser\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i.exec(address);
  if (!match || !URL.canParse(address) || !/[1-9a-f]/i.test(match[1])) return;
  return match[1].toLowerCase();
}

// One point-in-time inventory on a disposable browser connection. A target
// address or a successful attachment alone says nothing about its renderer.
const observations = new WeakMap();

// Only the originating backend and its unaltered target states carry evidence.
export function rendererSources(backend, counts) {
  const observed = observations.get(counts);
  if (observed?.backend !== backend || observed.targets.size !== counts.targets.size) return;
  for (const [id, state] of observed.targets) if (counts.targets.get(id) !== state) return;
  const sources = {};
  if (counts.responding) sources.responding = 'Runtime.getIsolateId';
  if (counts.crashed) sources.crashed = 'Inspector.targetCrashed';
  if (counts.responding || counts.crashed) return sources;
}

async function rendererHealth(socket, check, signal, epoch) {
  const { promise, resolve, reject } = Promise.withResolvers();
  const pending = new Map(), sessions = new Map();
  let pages, id = 0, finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    if (!pages) return reject(connectionError('initialize'));
    const counts = { total: pages.size, responding: 0, crashed: 0, unknown: 0 };
    const targets = new Map();
    for (const [targetId, page] of pages) {
      counts[page.state]++;
      targets.set(targetId, page.state);
    }
    // Keep the evidence available to the local caller only. Object spread
    // and serialization must retain the four public counters exclusively.
    Object.defineProperties(counts, { targets: { value: targets }, epoch: { value: epoch } });
    resolve(counts);
  };
  const send = (method, params, page) => {
    check?.();
    signal?.throwIfAborted();
    if (finished || socket.readyState !== 1) return finish();
    pending.set(++id, { method, page });
    socket.send(JSON.stringify({ id, method, params, sessionId: page?.sessionId }));
  };
  const retire = (page, state) => {
    page.state = state;
    page.retired = true;
    for (const [key, call] of pending) if (call.page === page) pending.delete(key);
  };
  const receive = data => {
    if (finished) return;
    let m;
    try { m = JSON.parse(data); } catch { return finish(); }
    try {
      const session = sessions.get(m?.sessionId);
      if (session && !session.retired && m.method === 'Inspector.targetCrashed') retire(session, 'crashed');
      if (session && m.method === 'Inspector.targetReloadedAfterCrash') retire(session, 'unknown');
      if (m?.method === 'Target.detachedFromTarget') {
        const page = sessions.get(m.params?.sessionId);
        if (page) retire(page, 'unknown');
      }
      if (m?.method === 'Target.targetDestroyed') {
        const page = pages?.get(m.params?.targetId);
        if (page) retire(page, 'unknown');
      }
      const call = pending.get(m?.id);
      if (call && call.page?.sessionId === m.sessionId) {
        pending.delete(m.id);
        const { method, page } = call;
        if (method === 'Target.getTargets') {
          const targets = m.result?.targetInfos;
          if (m.error || !Array.isArray(targets) || targets.some(t =>
            typeof t?.type !== 'string' || !t.type.trim() || typeof t.targetId !== 'string' ||
            !t.targetId || t.targetId.trim() !== t.targetId) ||
            new Set(targets.map(t => t.targetId)).size !== targets.length) return finish();
          pages = new Map(targets.filter(t => t.type === 'page').map(t => [t.targetId, { state: 'unknown' }]));
          for (const [targetId, page] of pages) send('Target.attachToTarget', { targetId, flatten: true }, page);
        } else if (method === 'Target.attachToTarget') {
          const sid = m.result?.sessionId;
          if (!m.error && typeof sid === 'string' && sid && sessions.has(sid)) {
            retire(sessions.get(sid), 'unknown');
          } else if (!m.error && typeof sid === 'string' && sid) {
            sessions.set(sid, page);
            page.sessionId = sid;
            send('Inspector.enable', {}, page);
            if (!page.retired) send('Runtime.getIsolateId', {}, page);
          }
        } else if (method === 'Runtime.getIsolateId' && !m.error && typeof m.result?.id === 'string' && m.result.id.trim()) {
          page.state = 'responding';
        }
      }
      if (!pending.size) queueMicrotask(() => { if (!pending.size) finish(); });
    } catch (err) { reject(err); }
  };
  const abort = () => reject(signal.reason);
  const timer = setTimeout(finish, SETTLE_MS);
  socket.on('message', receive);
  socket.once('error', finish);
  socket.once('close', finish);
  signal?.addEventListener('abort', abort, { once: true });
  try {
    send('Target.getTargets', {});
    return await promise;
  } finally {
    finished = true;
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    socket.off('message', receive);
    socket.off('close', finish);
    socket.off('error', finish);
  }
}

/**
 * The backend browser.js drives. `endpoint()` → { url, headers }; `ready()` → '' | why the browser cannot be used now;
 * `downloads`: where the browser saves. `load`: how playwright-core is imported (tests).
 */
export function createCdpBrowser({ endpoint, ready = () => '', onConnection, connectSocket = openSocket, downloads = '/home/gem/Downloads', logger = console, load = async () => ({ chromium: (await import('playwright-core')).chromium, attach }) }) {
  let browser = null, context = null, connecting = null, active = null, unavailableTabs = 0, crashedTabs = 0;
  let navigation, watchingDownloads, generation = 0;
  let hadConnection = false, popupSource, newest;
  const unreadable = new WeakSet();
  function select(p) {
    if (active !== p) navigation?.invalidate();
    active = p;
  }
  const pageIds = new WeakMap(), documents = new WeakMap();
  const dialogs = new Map(), choosers = new Map(); // page → the dialog / file chooser it holds open
  const saved = new Map(); // download guid → { id, name, path, state }

  function watch(p) {
    if (pageIds.has(p)) return;
    pageIds.set(p, Symbol());
    documents.set(p, Symbol());
    p.on('popup', popup => {
      // Playwright emits context.page first, then the opener's popup.
      // Only a popup from the action in progress can inherit its focus.
      if (popupSource?.page === p && newest === popup && !popup.isClosed()) {
        popupSource = undefined;
        select(popup);
      }
    });
    p.on('dialog', (d) => {
      dialogs.set(p, d);
      if (active === p) navigation?.retire();
    });
    p.on('filechooser', (fc) => { choosers.set(p, fc); });
    p.on('crash', () => {
      unreadable.add(p);
      documents.set(p, Symbol());
      if (active === p) navigation?.invalidate();
    });
    p.on('framenavigated', (f) => {
      if (f !== p.mainFrame()) return;
      documents.set(p, Symbol());
      if (active === p) navigation?.commit();
      choosers.delete(p);
    });
    p.on('close', () => { dialogs.delete(p); choosers.delete(p); if (active === p) select(null); });
  }

  async function connect() {
    if (connecting) return connecting;
    if (browser?.isConnected()) return;
    const ticket = ++generation;
    const report = onConnection?.();
    select(null);
    popupSource = newest = undefined;
    let stage = 'endpoint';
    connecting = (async () => {
      const address = await endpoint();
      stage = 'initialize';
      const { chromium, attach: openConnection } = await load();
      const { browser: b, unavailableTabs: missing = 0, crashedTabs: crashed = 0 } = openConnection
        ? await openConnection(address, chromium)
        : { browser: await chromium.connectOverCDP(address.url, { headers: address.headers, noDefaults: true, timeout: 15_000 }) };
      if (ticket !== generation || !b.isConnected()) {
        await b.close?.();
        throw connectionError(stage);
      }
      b.on('disconnected', () => {
        if (browser !== b) return;
        select(null);
        browser = context = watchingDownloads = null;
        report?.(false);
      });
      const ctx = b.contexts()[0];
      if (!ctx) throw connectionError('initialize');
      const initial = ctx.pages().filter(p => !p.isClosed());
      for (const p of initial) watch(p);
      ctx.on('page', p => {
        if (context !== ctx) return;
        watch(p);
        newest = p;
        if (popupSource?.page !== active) popupSource = undefined;
        try { popupSource?.check?.(); } catch { popupSource = undefined; }
        select(null);
      });
      browser = b; context = ctx; unavailableTabs = missing; crashedTabs = crashed;
      // No tab order encodes focus. Even a lone survivor may be the wrong
      // page when a renderer could not join this connection.
      const cold = !hadConnection && !missing && !crashed;
      hadConnection = true;
      if (cold && initial.length === 1) select(initial[0]);
      else if (cold && initial.length > 1) {
        const foreground = await Promise.all(initial.map(p =>
          bounded(() => p.evaluate(() => document.visibilityState === 'visible' && document.hasFocus()), 1000)));
        const i = foreground.indexOf(true);
        if (context === ctx && !newest && i >= 0 && foreground.lastIndexOf(true) === i && !initial[i].isClosed()) select(initial[i]);
      }
      if (context !== ctx || !b.isConnected()) throw connectionError(stage);
      report?.(true);
    })().catch(() => {
      if (ticket === generation) report?.(false);
      throw connectionError(stage);
    }).finally(() => { if (ticket === generation) connecting = null; });
    await connecting;
  }

  // Looking at an existing browser must not change its download policy.
  async function watchDownloads() {
    const b = browser;
    watchingDownloads ??= (async () => {
      try {
        const s = await b.newBrowserCDPSession();
        if (browser !== b) return;
        s.on('Browser.downloadWillBegin', (e) => { saved.set(e.guid, { id: e.guid, name: e.suggestedFilename, path: `${downloads}/${e.suggestedFilename}`, state: 'inProgress' }); });
        s.on('Browser.downloadProgress', (e) => { const d = saved.get(e.guid); if (d && e.state !== 'inProgress') d.state = e.state; });
        await s.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads, eventsEnabled: true });
      } catch { logger.warn?.('browser downloads are not watched'); }
    })();
    await bounded(() => watchingDownloads, SETTLE_MS);
  }

  async function history(method, check) {
    const p = await page(check);
    check?.();
    navigation?.invalidate();
    await p[method]({ waitUntil: 'domcontentloaded', timeout: NAV_MS });
  }

  const pages = () => (context?.pages() ?? []).filter((p) => !p.isClosed());
  const current = () => active && !active.isClosed() && !unreadable.has(active) ? active : null;
  async function page(check) {
    await connect();
    check?.();
    const p = current();
    if (!p) throw new Error('当前页面不可用，请切换或打开新页面');
    await watchDownloads();
    check?.();
    if (current() !== p) throw Object.assign(new Error('当前页面已变化'), { code: 'DOT_STALE' });
    popupSource = { page: p, check };
    return p;
  }
  async function openPage(url, check, report, bind, newTab, prior) {
    await connect();
    check?.();
    popupSource = undefined;
    const ctx = context;
    const before = active;
    let p = newTab ? null : current();
    // A renderer may stall after a successful connection. Decide where to
    // navigate before issuing goto, never by replaying a failed navigation.
    if (p && p.evaluate && !await bounded(() => p.evaluate(() => true), 1000)) p = null;
    await watchDownloads();
    check?.();
    if (context !== ctx || active !== before || p && p !== current())
      throw Object.assign(new Error('当前页面已变化'), { code: 'DOT_STALE' });
    if (!p) {
      p = await ctx.newPage();
      check?.();
      if (context !== ctx || p.isClosed() || (active !== before && newest !== p))
        throw Object.assign(new Error('新建标签页期间页面已变化'), { code: 'DOT_STALE' });
      if (!pageIds.has(p)) watch(p);
      select(p);
      newTab = true;
    } else prior?.();
    return navigate(p, url, check, report, bind, newTab);
  }
  // A locator can outlive the caller's authority during page acquisition.
  // Keep the last check and the first action in the same synchronous step.
  async function onControl(ref, check, action) {
    const control = (await page(check)).locator(`aria-ref=${ref}`);
    check?.();
    return action(control);
  }
  async function pictureOf(p, url = p.url(), document = documents.get(p)) {
    const matches = () => !p.isClosed() && p.url() === url && documents.get(p) === document;
    if (!matches()) throw new Error('page changed');
    const data = await p.screenshot({ type: 'jpeg', quality: 70, timeout: 10_000 });
    if (!matches()) throw new Error('page changed');
    return { data, mediaType: 'image/jpeg' };
  }
  /**
   * An action on the page, done when it is done or when it opened a dialog (which holds the page: the action cannot
   * finish until the dialog is answered, and she answers it with the next call).
   */
  async function act(fn, check) {
    const p = await page(check);
    if (dialogs.has(p)) throw new Error('a dialog is open');
    check?.();
    let tick;
    const held = new Promise((r) => { tick = setInterval(() => { if (dialogs.has(p)) r(); }, 100); });
    const doing = fn(p);
    doing.catch(() => {}); // when the dialog won, its failure later is nobody's
    try { return await Promise.race([doing, held]); } finally { clearInterval(tick); }
  }
  /** Optional metadata cannot hold an observation hostage to a stalled tab. */
  async function bounded(run, ms) {
    let timer;
    try { return await Promise.race([run(), new Promise(resolve => { timer = setTimeout(resolve, ms); })]); }
    catch { return undefined; }
    finally { clearTimeout(timer); }
  }
  const titleOf = async p => dialogs.has(p) ? '' : (await bounded(() => p.title(), 1000)) ?? '';

  /** The element a file is handed to: the file field itself, else the one inside it or the page's only one; marked for the browser to find. */
  async function fileField(p, ref, check) {
    const mark = `dot-${Date.now().toString(36)}`;
    const target = ref ? p.locator(`aria-ref=${ref}`) : await choosers.get(p)?.element();
    if (!target) throw new Error('no file field');
    check?.();
    const ok = await target.evaluate((el, m) => {
      const input = el instanceof HTMLInputElement && el.type === 'file' ? el : el.querySelector?.('input[type=file]')
        ?? (el.control instanceof HTMLInputElement && el.control.type === 'file' ? el.control : null)
        ?? (document.querySelectorAll('input[type=file]').length === 1 ? document.querySelector('input[type=file]') : null);
      if (!input) return false;
      input.setAttribute('data-dot-upload', m);
      return true;
    }, mark, { timeout: ACTION_MS });
    if (!ok) throw new Error('no file field: this is not a file field and the page has more than one (or none)');
    return mark;
  }

  // The main document's HTTP response precedes DOM readiness. Listen only
  // during this navigation and let the original goto own the final outcome.
  async function navigate(p, url, check, report, bind, newTab) {
    navigation?.invalidate();
    const goto = () => p.goto(url, { waitUntil: 'domcontentloaded', timeout: NAV_MS });
    if (!bind && (!report || typeof p.off !== 'function')) return goto();
    const target = new URL(url);
    target.hash = '';
    const lifetime = new AbortController();
    let firstRequest, responseUrl, info, latest;
    let committed = false, reading = false, loaded = false, sameOrigin = true, retired = false;
    const bound = () => !lifetime.signal.aborted && active === p && !p.isClosed();
    const live = () => {
      if (retired || !bound() || dialogs.has(p)) return false;
      try { check?.(); return true; } catch { return false; }
    };
    const preview = () => live() ? latest : JSON.stringify({ ...info, invalidated: true });
    const publish = fields => {
      latest = JSON.stringify(fields);
      report(latest, preview, fields.text ? verify : undefined);
    };
    const release = () => {
      if (navigation === owner) navigation = undefined;
      lifetime.abort();
    };
    const retire = () => {
      if (retired) return;
      retired = true;
      if (info) publish({ ...info, invalidated: true });
    };
    const revoke = () => {
      if (lifetime.signal.aborted) return;
      release();
      retire();
    };
    const main = request => request.isNavigationRequest() && request.frame() === p.mainFrame();
    const start = request => {
      try {
        if (!main(request) || request.redirectedFrom()) return;
        if (firstRequest || request.url() !== target.href) return revoke();
        firstRequest = request;
      } catch { revoke(); }
    };
    const matchingPage = () => {
      if (!live() || !committed || !responseUrl) return false;
      try {
        const current = new URL(p.url());
        current.hash = '';
        return current.href === responseUrl;
      } catch { return false; }
    };
    // Read only the visible main document, without collecting form values,
    // iframe contents or granting any of the regular snapshot's control refs.
    const readBody = signal => p.locator('body').evaluate(body => {
      const doc = body.ownerDocument;
      if (doc.visibilityState !== 'visible' || !body.isConnected || doc.body !== body) return '';
      if (!body.checkVisibility?.({ visibilityProperty: true, opacityProperty: true })) return '';
      return body.innerText.slice(0, 1200).trim();
    }, undefined, { timeout: 250, signal });

    // A changing page may invalidate one provisional answer. If it changes
    // again, retire the preview and leave the original navigation in charge.
    let corrected = false;
    async function verify(signal) {
      if (signal.aborted || !matchingPage()) return false;
      const before = latest;
      const stop = AbortSignal.any([lifetime.signal, signal, AbortSignal.timeout(250)]);
      let text;
      try {
        const timeout = new Promise(resolve => stop.addEventListener('abort', () => resolve(''), { once: true }));
        text = await Promise.race([readBody(stop), timeout]);
      } catch { /* No fresh observation. */ }
      if (signal.aborted || !live() || latest !== before) return false;
      if (stop.aborted || !matchingPage() || typeof text !== 'string' || !text.trim()) {
        retire();
        return false;
      }
      const fresh = { ...info, text: head(text, 1200) };
      if (JSON.stringify(fresh) === before) return true;
      if (corrected) retire();
      else {
        corrected = true;
        publish(fresh);
      }
      return false;
    }
    async function observe() {
      if (reading || !firstRequest || !info || !sameOrigin ||
          typeof p.locator !== 'function' || !matchingPage()) return;
      reading = true;
      const beforeLoad = !loaded;
      try {
        const text = await readBody(lifetime.signal);
        if (!matchingPage()) return;
        if (typeof text === 'string' && text.trim()) {
          publish({ ...info, text: head(text, 1200) });
          return;
        }
      } catch { /* A missing or stalled document cannot delay the navigation. */ }
      reading = false;
      if (beforeLoad && loaded) void observe();
    }
    const owner = {
      invalidate: revoke, release, retire, newTab,
      // A new utterance retires a preview without changing the page that
      // produced the already admitted navigation's final receipt.
      check() {
        if (!bound()) throw Object.assign(new Error('导航期间页面已变化，无法确认原页面'), { code: 'DOT_STALE' });
      },
      commit() {
        if (committed) return revoke();
        committed = true;
        void observe();
      },
    };
    const ready = () => { loaded = true; void observe(); };
    const receive = response => {
      try {
        const request = response.request();
        if (!live() || !main(request)) return;
        const status = response.status();
        if (status >= 300 && status < 400) return;
        // The user can navigate the same tab. Only follow this request's
        // redirect chain, comparing URLs before the fragment is applied.
        let first = request;
        let trusted = true;
        for (let prior; (prior = first.redirectedFrom());) {
          first = prior;
          if (new URL(first.url()).origin !== target.origin) trusted = false;
        }
        if (first.url() !== target.href || (firstRequest && firstRequest !== first)) return;
        if (info) return revoke();
        const final = new URL(response.url());
        if (final.protocol === 'http:' || final.protocol === 'https:') {
          final.hash = '';
          sameOrigin = trusted && final.origin === target.origin;
          responseUrl = final.href;
          info = { httpStatus: status, origin: final.origin };
          publish(info);
          void observe();
        }
      } catch { /* an unavailable frame cannot supply observation evidence */ }
    };
    const events = report && typeof p.off === 'function' ? { request: start, response: receive, domcontentloaded: ready } : {};
    navigation = owner;
    bind?.(owner);
    for (const [event, handler] of Object.entries(events)) p.on(event, handler);
    try {
      await goto();
      return owner;
    } catch (err) {
      if (!bind) release();
      throw err;
    } finally {
      for (const [event, handler] of Object.entries(events)) p.off(event, handler);
    }
  }

  const backend = {
    ready,
    async health(check, signal) {
      check?.();
      signal?.throwIfAborted();
      if (ready()) throw connectionError('endpoint');
      const cancelled = Promise.withResolvers();
      const abort = () => cancelled.reject(signal.reason);
      signal?.addEventListener('abort', abort, { once: true });
      let socket, stage = 'endpoint';
      try {
        const address = await Promise.race([endpoint(), cancelled.promise]);
        check?.();
        signal?.throwIfAborted();
        stage = 'initialize';
        const connecting = connectSocket(address, signal).then(s => {
          if (signal?.aborted) s.terminate();
          return s;
        });
        socket = await Promise.race([connecting, cancelled.promise]);
        const epoch = browserEpoch(address.url);
        const counts = await rendererHealth(socket, check, signal,
          socket.url === undefined || browserEpoch(socket.url) === epoch ? epoch : undefined);
        check?.();
        signal?.throwIfAborted();
        observations.set(counts, { backend, targets: new Map(counts.targets) });
        return counts;
      } catch (err) {
        signal?.throwIfAborted();
        check?.();
        if (err?.code === 'DOT_STALE') throw err;
        throw connectionError(stage);
      } finally {
        signal?.removeEventListener('abort', abort);
        socket?.terminate();
      }
    },
    async read(check) {
      await connect();
      check?.();
      popupSource = undefined;
      const p = active;
      const document = documents.get(p);
      const all = pages();
      const d = dialogs.get(p);
      const tabs = await Promise.all(all.map(async x => ({ pageId: pageIds.get(x), url: x.url?.(), title: await titleOf(x) })));
      check?.();
      const list = { tabs, unavailableTabs, crashedTabs, tree: null, downloads: [...saved.values()].map(x => ({ ...x })) };
      if (!all.length && !unavailableTabs && !crashedTabs) return { ...list, empty: true };
      if (tabs.some(tab => !tab.url || !tab.pageId))
        throw Object.assign(new Error('当前页面不可用'), { code: 'DOT_BROWSER_UNVERIFIED', tabs, unavailableTabs, crashedTabs });
      const tab = all.indexOf(p);
      if (tab < 0 || p.isClosed()) return { ...list, unverified: true };
      const { url } = tabs[tab];
      const same = () => !p.isClosed() && documents.get(p) === document && p.url() === url;
      const current = () => {
        if (active !== p || !same() || unreadable.has(p)) throw Object.assign(new Error('当前页面已变化'), { code: 'DOT_STALE' });
      };
      const base = { ...list, ...tabs[tab], tab, current, chooser: choosers.has(p),
        dialog: d ? { type: d.type(), message: d.message() } : null };
      const tree = d ? null : await bounded(() => p.ariaSnapshotJSON({ mode: 'ai', timeout: ACTION_MS }), ACTION_MS);
      check?.();
      if (!same() || dialogs.get(p) !== d) return { ...list, unverified: true };
      if (!d && !Array.isArray(tree)) {
        unreadable.add(p);
        return { ...base, unreadable: true };
      }
      unreadable.delete(p);
      // A popup may become active after the read. Capture the page that supplied the text.
      return { ...base, tree, picture: () => pictureOf(p, url, document) };
    },
    async settle(check) {
      check?.();
      await connect();
      check?.();
      const p = active;
      if (!p || p.isClosed()) return;
      await bounded(() => p.waitForLoadState('domcontentloaded', { timeout: SETTLE_MS }), SETTLE_MS);
      await new Promise((r) => setTimeout(r, 400));
    },
    open: (url, check, report, bind, prior) => openPage(url, check, report, bind, false, prior),
    back: check => history('goBack', check),
    forward: check => history('goForward', check),
    reload: check => history('reload', check),
    newTab: (url, check, report, bind) => openPage(url, check, report, bind, true),
    async switchTab(i, check, expectedPageId, expectedUrl) {
      await connect();
      popupSource = undefined;
      const p = pages()[i];
      if (expectedPageId !== undefined && pageIds.get(p) !== expectedPageId) throw new Error('标签页已改变');
      if (!p) throw new Error(`no tab ${i + 1}`);
      check?.();
      if (expectedUrl !== undefined && expectedUrl !== p.url()) throw new Error('标签页已改变');
      const before = active;
      // Playwright's bringToFront has no built-in deadline. A late focus
      // change cannot make a previously selected page safe to act on.
      const focused = await bounded(() => p.bringToFront().then(() => true, () => false), ACTION_MS);
      if (!focused) {
        if (focused === undefined) select(null);
        throw Object.assign(new Error('无法确认标签页已切换'), { code: 'DOT_STALE' });
      }
      check?.();
      if (p.isClosed() || (active !== before && active !== p)) {
        throw Object.assign(new Error('切换期间标签页已变化'), { code: 'DOT_STALE' });
      }
      select(p);
      return () => {
        if (active !== p || p.isClosed()) {
          throw Object.assign(new Error('切换期间标签页已变化'), { code: 'DOT_STALE' });
        }
      };
    },
    async click(ref, check) { await act((p) => p.locator(`aria-ref=${ref}`).click({ timeout: ACTION_MS }), check); },
    fill: (ref, text, check) => onControl(ref, check, async l => {
      await l.fill(text, { timeout: ACTION_MS });
      return l.inputValue({ timeout: 1000 }).catch(() => l.evaluate((el) => el.innerText ?? el.textContent ?? '', null, { timeout: 1000 }).catch(() => null));
    }),
    select: (ref, text, check) => onControl(ref, check, async l => {
      try { await l.selectOption({ label: text }, { timeout: ACTION_MS }); } catch (err) {
        if (/not a <select>/i.test(err.message)) throw err;
        check?.();
        await l.selectOption(text, { timeout: ACTION_MS });
      }
      return l.evaluate((el) => [...(el.selectedOptions ?? [])].map((o) => o.label), null, { timeout: 1000 }).catch(() => [text]);
    }),
    async press(key, ref, check) { await act((p) => (ref ? p.locator(`aria-ref=${ref}`).press(key, { timeout: ACTION_MS }) : p.keyboard.press(key)), check); },
    hover: (ref, check) => onControl(ref, check, l => l.hover({ timeout: ACTION_MS })),
    scrollTo: (ref, check) => onControl(ref, check, l => l.scrollIntoViewIfNeeded({ timeout: ACTION_MS })),
    async scroll(dir, check) {
      const p = await page(check);
      const h = (await p.evaluate(() => window.innerHeight).catch(() => 800)) || 800;
      check?.();
      await p.mouse.wheel(0, (dir === 'up' ? -1 : 1) * Math.round(h * 0.8));
    },
    async upload(ref, paths, check) {
      const p = await page(check);
      const mark = await fileField(p, ref, check);
      const s = await p.context().newCDPSession(p);
      try {
        const { root } = await s.send('DOM.getDocument', { depth: 0 });
        const { nodeId } = await s.send('DOM.querySelector', { nodeId: root.nodeId, selector: `[data-dot-upload="${mark}"]` });
        if (!nodeId) throw new Error('no file field');
        try {
          check?.();
          await s.send('DOM.setFileInputFiles', { nodeId, files: paths });
        } finally {
          await s.send('DOM.removeAttribute', { nodeId, name: 'data-dot-upload' }).catch(() => {});
        }
      } finally { await s.detach().catch(() => {}); }
      choosers.delete(p);
      return paths;
    },
    async dialog(accept, check) {
      const p = await page(check);
      const d = dialogs.get(p);
      if (!d) return;
      check?.();
      dialogs.delete(p);
      await (accept ? d.accept() : d.dismiss());
    },
    async picture() {
      await connect();
      if (!current()) throw Error('无法确认当前页面');
      return pictureOf(current());
    },
    /** Let go of the browser (it keeps running in her computer, pages and all). */
    async disconnect() {
      const b = browser;
      generation++;
      select(null);
      browser = context = watchingDownloads = connecting = null;
      dialogs.clear();
      choosers.clear();
      await b?.close().catch(() => {});
    },
  };
  return backend;
}
