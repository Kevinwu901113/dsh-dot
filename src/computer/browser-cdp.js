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

/**
 * The browser's endpoint behind the gateway: `ws://127.0.0.1:<port>/cdp/devtools/browser/<id>` and the key headers.
 * Asked from the image's own browser info first (/v1/browser/info → cdp_url), else from /cdp/json/version; whatever
 * host either names (the VM's own view of itself), the socket goes through the gateway's /cdp.
 */
export async function cdpEndpoint({ base, headers, fetch: get = fetch }) {
  const tries = [
    [`${base}/v1/browser/info`, (j) => j?.data?.cdp_url ?? j?.cdp_url],
    [`${base}/cdp/json/version`, (j) => j?.webSocketDebuggerUrl],
  ];
  const errors = [];
  for (const [url, pick] of tries) {
    try {
      const res = await get(url, { headers, signal: AbortSignal.timeout(5000) });
      if (!res.ok) { errors.push(`${url}: ${res.status}`); continue; }
      const raw = pick(await res.json());
      if (!raw) { errors.push(`${url}: no endpoint`); continue; }
      const path = new URL(raw).pathname;
      return { url: `${base.replace(/^http/, 'ws')}${path.startsWith('/cdp/') ? path : `/cdp${path}`}`, headers };
    } catch (err) { errors.push(`${url}: ${err.message}`); }
  }
  throw new Error(`the browser's endpoint was not found (${errors.join('; ')})`);
}

/**
 * The backend browser.js drives. `endpoint()` → { url, headers }; `ready()` → '' | why the browser cannot be used now;
 * `downloads`: where the browser saves. `load`: how playwright-core is imported (tests).
 */
export function createCdpBrowser({ endpoint, ready = () => '', downloads = '/home/gem/Downloads', logger = console, load = () => import('playwright-core') }) {
  let browser = null, context = null, connecting = null, active = null;
  const dialogs = new Map(), choosers = new Map(); // page → the dialog / file chooser it holds open
  const saved = new Map(); // download guid → { id, name, path, state }

  function watch(p) {
    p.on('dialog', (d) => { dialogs.set(p, d); });
    p.on('filechooser', (fc) => { choosers.set(p, fc); });
    p.on('framenavigated', (f) => { if (f === p.mainFrame()) choosers.delete(p); });
    p.on('close', () => { dialogs.delete(p); choosers.delete(p); if (active === p) active = null; });
  }

  async function connect() {
    if (browser?.isConnected()) return;
    connecting ??= (async () => {
      const { chromium } = await load();
      const { url, headers } = await endpoint();
      const b = await chromium.connectOverCDP(url, { headers, timeout: 15_000 });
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
      } catch (err) { logger.warn?.(`browser downloads are not watched: ${err.message}`); }
      browser = b; context = ctx;
    })().finally(() => { connecting = null; });
    await connecting;
  }

  const pages = () => (context?.pages() ?? []).filter((p) => !p.isClosed());
  async function page(check) {
    await connect();
    if (active && !active.isClosed()) return active;
    check?.();
    active = pages().at(-1) ?? await context.newPage();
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

  return {
    ready,
    async read(check) {
      const p = await page(check);
      const all = pages();
      const d = dialogs.get(p);
      const tabs = await Promise.all(all.map(async (x) => ({ url: x.url(), title: await titleOf(x) })));
      const base = { url: p.url(), title: tabs[all.indexOf(p)]?.title ?? '', tabs, tab: Math.max(0, all.indexOf(p)), dialog: d ? { type: d.type(), message: d.message() } : null, chooser: choosers.has(p), downloads: [...saved.values()].map((x) => ({ ...x })) };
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
    async open(url, check) {
      const p = await page(check);
      check?.();
      await p.goto(url, { waitUntil: 'domcontentloaded', timeout: NAV_MS });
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
    async newTab(url, check) {
      await connect();
      check?.();
      const p = await context.newPage();
      check?.();
      active = p;
      await p.goto(url, { waitUntil: 'domcontentloaded', timeout: NAV_MS });
    },
    async switchTab(i, check) {
      await connect();
      const p = pages()[i];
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
