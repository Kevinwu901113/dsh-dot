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

// Playwright waits for *all* old tabs before exposing the browser. For a new
// URL we can let go of our own attachment to a stalled old renderer. This
// never closes a tab or supplies a synthetic reply to a protocol command.
export async function connectPages(socket, chromium, { timeout = 15_000, settle = SETTLE_MS } = {}) {
  const initial = new Map(), probes = new Map(), releasing = new Set();
  let batch, timer, sending = 0, unavailableTabs = 0, starting = true;
  function release() {
    if (!starting || socket.readyState !== 1) return;
    for (const [sessionId, checks] of initial) {
      if (checks.size !== 2) continue;
      releasing.add(sessionId);
      socket.send(JSON.stringify({ id: --sending, method: 'Target.detachFromTarget', params: { sessionId } }));
    }
  }
  const transport = {
    send(m) {
      if (socket.readyState !== 1) return;
      if (starting) {
        if (!m.sessionId && m.method === 'Target.setAutoAttach') batch ??= m.id;
        const checks = initial.get(m.sessionId);
        if (checks && (m.method === 'Page.enable' || m.method === 'Page.getFrameTree')) {
          checks.add(m.method);
          probes.set(m.id, m.sessionId);
        }
      }
      socket.send(JSON.stringify(m));
    },
    close() { socket.terminate(); },
  };
  socket.on('close', () => transport.onclose?.());
  socket.on('error', () => socket.terminate());
  socket.on('message', data => {
    let m;
    try { m = JSON.parse(data); } catch { socket.terminate(); return; }
    if (m.id < 0 && m.id >= sending) return; // only our own detach acknowledgements
    if (starting) {
      const p = m.params;
      if (!m.sessionId && m.method === 'Target.attachedToTarget' && batch !== undefined && !timer &&
          p?.targetInfo?.type === 'page' && p.waitingForDebugger === false && p.sessionId) {
        initial.set(p.sessionId, new Set());
      }
      if (m.id !== undefined && m.id === batch && !m.error && !timer) timer = setTimeout(release, settle);
      // A reply (even an error) to either probe proves this renderer answered.
      if (probes.has(m.id)) initial.delete(probes.get(m.id));
      if (!m.sessionId && m.method === 'Target.detachedFromTarget') {
        initial.delete(p.sessionId);
        if (releasing.delete(p.sessionId)) unavailableTabs++;
      }
    }
    transport.onmessage?.(m);
  });
  try {
    const browser = await chromium.connectOverCDP(transport, { noDefaults: true, timeout });
    if (releasing.size) throw connectionError('initialize');
    return { browser, unavailableTabs };
  } catch (err) {
    socket.terminate();
    throw err;
  } finally {
    starting = false;
    clearTimeout(timer);
    initial.clear();
    probes.clear();
  }
}

async function attach({ url, headers }, chromium) {
  const { default: WebSocket } = await import('ws');
  const socket = new WebSocket(url, { headers, handshakeTimeout: 5000, perMessageDeflate: false });
  await new Promise((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
  });
  return connectPages(socket, chromium);
}

/**
 * The backend browser.js drives. `endpoint()` → { url, headers }; `ready()` → '' | why the browser cannot be used now;
 * `downloads`: where the browser saves. `load`: how playwright-core is imported (tests).
 */
export function createCdpBrowser({ endpoint, ready = () => '', downloads = '/home/gem/Downloads', logger = console, load = async () => ({ chromium: (await import('playwright-core')).chromium, attach }) }) {
  let browser = null, context = null, connecting = null, active = null, unavailableTabs = 0;
  const pageIds = new WeakMap();
  const dialogs = new Map(), choosers = new Map(); // page → the dialog / file chooser it holds open
  const saved = new Map(); // download guid → { id, name, path, state }

  function watch(p) {
    pageIds.set(p, Symbol());
    p.on('dialog', (d) => { dialogs.set(p, d); });
    p.on('filechooser', (fc) => { choosers.set(p, fc); });
    p.on('framenavigated', (f) => { if (f === p.mainFrame()) choosers.delete(p); });
    p.on('close', () => { dialogs.delete(p); choosers.delete(p); if (active === p) active = null; });
  }

  async function connect(opening = false) {
    if (browser?.isConnected()) return;
    let stage = 'endpoint';
    connecting ??= (async () => {
      const address = await endpoint();
      stage = 'initialize';
      const { chromium, attach: openConnection } = await load();
      const { browser: b, unavailableTabs: missing = 0 } = opening && openConnection
        ? await openConnection(address, chromium)
        : { browser: await chromium.connectOverCDP(address.url, { headers: address.headers, timeout: 15_000 }) };
      b.on('disconnected', () => { if (browser === b) { browser = null; context = null; active = null; } });
      const ctx = b.contexts()[0] ?? await b.newContext();
      for (const p of ctx.pages()) watch(p);
      // A page an action opens (a link to a new tab, a popup) is where she is now.
      ctx.on('page', (p) => { watch(p); active = p; });
      try {
        const s = await b.newBrowserCDPSession();
        s.on('Browser.downloadWillBegin', (e) => { saved.set(e.guid, { id: e.guid, name: e.suggestedFilename, path: `${downloads}/${e.suggestedFilename}`, state: 'inProgress' }); });
        s.on('Browser.downloadProgress', (e) => { const d = saved.get(e.guid); if (d && e.state !== 'inProgress') d.state = e.state; });
        await s.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads, eventsEnabled: true });
      } catch { logger.warn?.('browser downloads are not watched'); }
      browser = b; context = ctx; unavailableTabs = missing;
    })().catch(() => { throw connectionError(stage); }).finally(() => { connecting = null; });
    await connecting;
  }

  const pages = () => (context?.pages() ?? []).filter((p) => !p.isClosed());
  async function page(check, opening = false) {
    await connect(opening);
    if (active && !active.isClosed()) return active;
    check?.();
    // A reduced tab list cannot identify the previously active page.
    if (unavailableTabs && !opening) throw new Error('当前页面不可用，请打开新页面');
    active = (!unavailableTabs && pages().at(-1)) || await context.newPage();
    return active;
  }
  const loc = async (ref, check) => (await page(check)).locator(`aria-ref=${ref}`);
  async function pictureOf(p, url = p.url()) {
    if (p.url() !== url) throw new Error('page changed');
    const data = await p.screenshot({ type: 'jpeg', quality: 70, timeout: 10_000 });
    if (p.url() !== url) throw new Error('page changed');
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
  /** A title without waiting on a page that is held by a dialog. */
  const titleOf = (p) => (dialogs.has(p) ? Promise.resolve('') : Promise.race([p.title().catch(() => ''), new Promise((r) => setTimeout(() => r(''), 1000))]));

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
  async function navigate(p, url, report) {
    const goto = () => p.goto(url, { waitUntil: 'domcontentloaded', timeout: NAV_MS });
    if (!report || typeof p.off !== 'function') return goto();
    const receive = response => {
      try {
        const request = response.request();
        if (!request.isNavigationRequest() || request.frame() !== p.mainFrame()) return;
        const status = response.status();
        if (status >= 300 && status < 400) return;
        // The user can navigate the same tab. Only follow this request's
        // redirect chain, comparing URLs before the fragment is applied.
        let first = request;
        for (let prior; (prior = first.redirectedFrom());) first = prior;
        const target = new URL(url);
        target.hash = '';
        if (first.url() !== target.href) return;
        const final = new URL(response.url());
        if (final.protocol === 'http:' || final.protocol === 'https:') {
          report(JSON.stringify({ httpStatus: status, origin: final.origin }));
        }
      } catch { /* an unavailable frame cannot supply observation evidence */ }
    };
    p.on('response', receive);
    try { await goto(); } finally { p.off('response', receive); }
  }

  return {
    ready,
    async read(check) {
      const p = await page(check);
      const all = pages();
      const d = dialogs.get(p);
      const tabs = await Promise.all(all.map(async (x) => ({ pageId: pageIds.get(x), url: x.url(), title: await titleOf(x) })));
      const base = { pageId: pageIds.get(p), unavailableTabs, url: p.url(), title: tabs[all.indexOf(p)]?.title ?? '', tabs, tab: Math.max(0, all.indexOf(p)), dialog: d ? { type: d.type(), message: d.message() } : null, chooser: choosers.has(p), downloads: [...saved.values()].map((x) => ({ ...x })) };
      if (d) return { ...base, tree: null };
      // A popup may become active after the read. Capture the page that supplied the text.
      return { ...base, tree: await p.ariaSnapshotJSON({ mode: 'ai', timeout: ACTION_MS }),
        picture: () => pictureOf(p, base.url) };
    },
    async settle() {
      const p = await page();
      await p.waitForLoadState('domcontentloaded', { timeout: SETTLE_MS }).catch(() => {});
      await new Promise((r) => setTimeout(r, 400));
    },
    async open(url, check, report) {
      const p = await page(check, true);
      check?.();
      await navigate(p, url, report);
    },
    async back(check) {
      const p = await page(check);
      check?.();
      await p.goBack({ waitUntil: 'domcontentloaded', timeout: NAV_MS });
    },
    async forward(check) {
      const p = await page(check);
      check?.();
      await p.goForward({ waitUntil: 'domcontentloaded', timeout: NAV_MS });
    },
    async reload(check) {
      const p = await page(check);
      check?.();
      await p.reload({ waitUntil: 'domcontentloaded', timeout: NAV_MS });
    },
    async newTab(url, check, report) {
      await connect(true);
      check?.();
      const p = await context.newPage();
      check?.();
      active = p;
      await navigate(p, url, report);
    },
    async switchTab(i, check, expectedPageId) {
      await connect();
      const p = pages()[i];
      if (expectedPageId !== undefined && pageIds.get(p) !== expectedPageId) throw new Error('标签页已改变');
      if (!p) throw new Error(`no tab ${i + 1}`);
      check?.();
      active = p;
      await p.bringToFront().catch(() => {});
    },
    async click(ref, check) { await act((p) => p.locator(`aria-ref=${ref}`).click({ timeout: ACTION_MS }), check); },
    async fill(ref, text, check) {
      const l = await loc(ref, check);
      check?.();
      await l.fill(text, { timeout: ACTION_MS });
      return l.inputValue({ timeout: 1000 }).catch(() => l.evaluate((el) => el.innerText ?? el.textContent ?? '', null, { timeout: 1000 }).catch(() => null));
    },
    async select(ref, text, check) {
      const l = await loc(ref, check);
      check?.();
      try { await l.selectOption({ label: text }, { timeout: ACTION_MS }); } catch (err) {
        if (/not a <select>/i.test(err.message)) throw err;
        check?.();
        await l.selectOption(text, { timeout: ACTION_MS });
      }
      return l.evaluate((el) => [...(el.selectedOptions ?? [])].map((o) => o.label), null, { timeout: 1000 }).catch(() => [text]);
    },
    async press(key, ref, check) { await act((p) => (ref ? p.locator(`aria-ref=${ref}`).press(key, { timeout: ACTION_MS }) : p.keyboard.press(key)), check); },
    async hover(ref, check) {
      const l = await loc(ref, check);
      check?.();
      await l.hover({ timeout: ACTION_MS });
    },
    async scrollTo(ref, check) {
      const l = await loc(ref, check);
      check?.();
      await l.scrollIntoViewIfNeeded({ timeout: ACTION_MS });
    },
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
    async picture() { return pictureOf(await page()); },
    /** Let go of the browser (it keeps running in her computer, pages and all). */
    async disconnect() { const b = browser; browser = null; context = null; active = null; dialogs.clear(); choosers.clear(); await b?.close().catch(() => {}); },
  };
}
