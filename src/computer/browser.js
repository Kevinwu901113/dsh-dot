// dsh-dot/computer/browser: the browser in her computer as three tools that are simply good to use (browser_open,
// browser_look, browser_act). Nothing about the browser is said anywhere else: the tools' descriptions
// (src/prompts/computer.*-tool.txt) and what they return are all a hand gets.
//
// One way of seeing a page, in every result: the address and the title, the tabs when there is more than one, a dialog
// or a file chooser that is open, downloads that started or ended, then one element a line, `[ref] kind「words」` — the
// ref is the browser's own (Playwright's accessibility snapshot, as Playwright MCP gives it), the kind word from
// computer.roles. Every action answers with the page after it (its first ACT_MAX elements) and says plainly when
// nothing changed. A ref or a text is looked up in a fresh snapshot just before the action, so what is pressed is what
// was meant, and the line a valve reads (lands) names the same element the action goes to: a ref no longer on the page
// is not guessed at, a text that names more than one element is not chosen between. A failure answers with the page as
// it is and one sentence.
//
// The browser itself is a backend (browser-cdp.js: playwright-core over the VM's CDP); tests give a fake one:
//   ready() → '' | why not
//   read() → { url, title, tabs: [{ url, title }], tab, dialog: { type, message } | null, chooser, downloads: [{ id, name,
//            path, state }], tree: the snapshot, current?() rechecks its identity }
//   unverified: no trusted current page; unreadable: known page, no snapshot. A dialog is a separate observation.
//   crashedTabs and unavailableTabs count distinct targets omitted at attachment, not the current page's status.
//   open(url) · back() · forward() · reload() · newTab(url) · switchTab(i) · settle()
//   click(ref) · fill(ref, text) → the field's value after · select(ref, text) → [chosen] · press(key, ref?) · hover(ref)
//   scrollTo(ref) · scroll('up' | 'down') · upload(ref, paths) → [paths] · dialog(accept) · picture() → { data, mediaType }
import { head } from '../cut.js';
import { pathToFileURL } from 'node:url';
import { deviceTools } from '../lands.js';
import { withPicture } from '../pictures.js';
import { fill, prompt, table } from '../prompts.js';

export const ACT_MAX = 40, LOOK_MAX = 150, FIND_MAX = 30, WAIT_MAX_S = 30, WORDS_MAX = 60;
/** Where her browser saves what it downloads, and where a relative path to upload starts (her computer's home). */
export const DOWNLOADS = '/home/gem/Downloads', HOME = '/home/gem';
export const DOS = ['click', 'type', 'select', 'press', 'hover', 'scroll', 'upload', 'wait'];
/** Roles that are something to act on; anything else with a ref is acted on when the page says it is (cursor: pointer). */
const ACTIONABLE = new Set(['link', 'button', 'textbox', 'searchbox', 'combobox', 'listbox', 'option', 'checkbox', 'radio', 'switch', 'slider', 'spinbutton', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'treeitem']);
const FIELDS = new Set(['textbox', 'searchbox', 'combobox', 'spinbutton']);
const SECRET = /密码|password|passwd|passcode|口令/i;
const REF = /^(?:f\d+)?e\d+$/i;
const squash = (s) => String(s ?? '').replace(/\s+/g, '').toLowerCase();
/** One line of computer.said (key=text), filled. */
export const said = (key, vars = {}) => { const t = table('computer.said')[key]; return t === undefined ? key : fill(t, vars, 'computer.said'); };
const known = (key) => table('computer.said')[key] !== undefined;
const cut = (s, n = WORDS_MAX) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${head(t, n)}…` : t; };

/** The words of a node: its name, else its own text, else the words of what is inside it. */
function wordsOf(n) {
  if (typeof n === 'string') return n;
  if (n?.name) return n.name;
  if (typeof n?.text === 'string' && !FIELDS.has(n.role)) return n.text;
  return (n?.children ?? []).map(wordsOf).filter(Boolean).join(' ');
}

/**
 * A page as she is given it: the snapshot walked in document order. → { lines (an element or a piece of text each, in
 * order), els (the elements to act on, in order), byRef (every node with a ref), sig (what tells two pages apart) }.
 */
export function outline(tree) {
  const lines = [], els = [], byRef = new Map();
  const roles = table('computer.roles');
  // Display limits must not turn a match into a negative observation.
  const prose = (source, max = 200) => ({ text: cut(source, max), source });
  const walk = (n, inEl) => {
    if (typeof n === 'string') { if (!inEl && n.trim()) lines.push(prose(n)); return; }
    if (!n || typeof n !== 'object') return;
    if (n.ref) byRef.set(n.ref, n);
    const acts = !inEl && n.ref && (ACTIONABLE.has(n.role) || n.cursor === 'pointer');
    if (acts) {
      // A field's value is its text; a select's is the option chosen.
      const value = n.role === 'combobox' ? (n.children ?? []).find((c) => c?.selected)?.name ?? (typeof n.text === 'string' ? n.text : '') : FIELDS.has(n.role) && typeof n.text === 'string' ? n.text : '';
      const el = { ref: n.ref, role: n.role, kind: roles[n.role] ?? n.role, words: cut(wordsOf(n)), value: cut(value), secret: SECRET.test(n.name ?? '') || SECRET.test(n.placeholder ?? ''), placeholder: n.placeholder ?? '', states: n };
      els.push(el);
      lines.push({ el });
      n.el = el;
      // What is inside a listbox are its options; inside anything else it is the element's own words.
      for (const c of n.children ?? []) walk(c, n.role !== 'listbox');
      return;
    }
    if (!inEl) {
      if (n.role === 'row') { const cells = (n.children ?? []).map(wordsOf).filter(Boolean); if (cells.length) lines.push({ text: cells.map((w) => cut(w, 40)).join(' | '), source: cells.join(' | ') }); for (const c of n.children ?? []) walk(c, true); return; }
      if (n.role === 'heading' && n.name) lines.push(prose(`# ${n.name}`, 122));
      else if (n.role === 'img' && n.name) lines.push({ text: said('img', { words: cut(n.name) }) });
      else if (typeof n.text === 'string' && n.text.trim()) lines.push(prose(n.text));
    }
    for (const c of n.children ?? []) walk(c, inEl || (n.role === 'heading' && Boolean(n.name)));
  };
  for (const n of [].concat(tree ?? [])) walk(n, false);
  return { lines, els, byRef, sig: lines.map((l) => (l.el ? `${l.el.ref}|${l.el.words}|${l.el.value}` : l.source ?? l.text)).join('\n') };
}

const searchable = (l) => l.el ? `${l.el.words}${l.el.value}` : l.source ?? l.text;

function excerpt(l, want) {
  if (!l.source || squash(l.text).includes(want)) return l.text;
  const text = l.source.replace(/\s+/g, ' ').trim();
  let index = squash(text).indexOf(want);
  let i = 0;
  while (index > 0 && i < text.length) if (text[i++] !== ' ') index--;
  const from = Math.max(0, i - 40);
  return (from ? '…' : '') + cut(text.slice(from), from ? 198 : 199);
}

/** One element as she reads it: [ref] kind「words」, the value in it, and the states that hold. */
export function elLine(el) {
  const st = table('computer.roles');
  const s = el.states ?? {};
  const value = el.value ? ` = ${el.secret ? st.hidden : `「${el.value}」`}` : el.placeholder && FIELDS.has(el.role) ? ` ${fill(st.placeholder, { words: cut(el.placeholder, 30) })}` : '';
  const marks = [s.checked === true && st.checked, s.checked === 'mixed' && st.mixed, s.selected && st.selected, s.pressed === true && st.pressed, s.expanded && st.expanded, s.disabled && st.disabled].filter(Boolean);
  return `[${el.ref}] ${el.kind}「${el.words}」${value}${marks.length ? ` ${marks.join(' ')}` : ''}`;
}

/** An element named in a sentence (what was done, what a call lands on): [ref] kind「words」. */
export const elName = (el) => `[${el.ref}] ${el.kind}「${el.words}」`;

/** Where a page is, in a few words: its host (or file path) and title. */
export function whereOf(r) {
  const url = String(r?.url ?? '');
  if (!url || url === 'about:blank') return said('where.blank');
  let host = url;
  try { const u = new URL(url); host = u.protocol === 'file:' ? u.pathname : u.host || url; } catch { /* as it is */ }
  return r.title ? said('where', { host, title: cut(r.title, 40) }) : host;
}

/** An address as she may open it: http(s) (a bare host gets https://), a file in her computer, a blank page; else ''. */
export function normalUrl(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  if (s === 'about:blank') return s;
  try {
    if (s.startsWith('/')) return pathToFileURL(s, { windows: false }).href;
    const u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(s) ? s : `https://${s}`);
    return ['http:', 'https:', 'file:'].includes(u.protocol) ? u.href : '';
  } catch { return ''; }
}

/**
 * The three tools over a backend. → { names, run(tool, input, session?, exec?) → { text, image?, error? }, lands(tool, input) → line }.
 * `sleep`/`now`: the clock (tests give their own).
 */
export function createBrowserTools(options) {
  return deviceTools(() => browserView(options));
}

function browserView({ backend, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now, audit = () => {}, secret = null }) {
  let shown = null;  // the page last given (its sig: is the next one the same?)
  let shownTabs = [];
  const seen = new Map(); // ref → the control this session was actually shown
  const told = new Map(); // download id → the state she was last told

  function forgetPage() {
    if (shown) shown = { invalid: true };
    seen.clear();
  }
  const unavailable = r => r.unverified || r.unreadable || r.empty;
  const verifiedTab = tab => tab?.pageId != null && tab.url;

  // Recheck the live document even if the caller's reference just passed the gate.
  async function read(check, afterAction = false) {
    let r;
    try { r = await backend.read(check); } catch (err) {
      forgetPage();
      if (err?.code === 'DOT_STALE' || err?.code === 'DOT_BROWSER_CONNECT' && !afterAction) throw err;
      const { tabs, unavailableTabs, crashedTabs } = err?.code === 'DOT_BROWSER_UNVERIFIED' ? err : {};
      r = { unverified: true, tabs, unavailableTabs, crashedTabs };
    }
    check?.();
    const list = { tabs: r?.tabs ?? [], unavailableTabs: r?.unavailableTabs, crashedTabs: r?.crashedTabs,
      downloads: r?.downloads ?? [] };
    if (r?.empty && !r.unverified && !r.unavailableTabs && !r.crashedTabs && !list.tabs.length) {
      forgetPage();
      return { ...list, empty: true };
    }
    if (r?.unverified || !r?.url) {
      forgetPage();
      audit({ kind: 'browser-unread', state: 'unverified' });
      return { ...list, unverified: true };
    }
    if (!r.unreadable && (r.tree || r.dialog)) {
      try { return { ...r, ...list, view: r.tree ? outline(r.tree) : null }; }
      catch { /* An invalid snapshot is not a blank page. */ }
    }
    forgetPage();
    audit({ kind: 'browser-unread', state: 'unreadable' });
    return { ...list, url: r.url, title: r.title, pageId: r.pageId, tab: r.tab, unreadable: true };
  }
  /** After an action: the page once it has loaded what the action started (bounded by the backend). */
  async function settled(check) {
    try { await backend.settle?.(check); } catch (err) {
      if (err?.code === 'DOT_STALE') throw err;
      if (err?.code === 'DOT_BROWSER_CONNECT') {
        forgetPage();
        return { unverified: true, tabs: [], downloads: [] };
      }
    }
    check?.();
    const result = await read(check, true);
    check?.();
    return result;
  }

  const sigOf = (r) => (r?.view ? `${r.url}\n${r.view.sig}` : null);
  // A fresh read must not silently turn an old decision into an operation on
  // a different tab or even a replacement document at the same address.
  function stillCurrent(before, r) {
    if (!before) return true;
    if (before.invalid) return false;
    if (r && before.pageId != null && (before.pageId !== r.pageId || before.url !== r.url)) return false;
    try { before.current?.(); return true; } catch { return false; }
  }
  /** The lines about the page that come before its elements: address, tabs, a dialog, a file chooser, downloads. */
  function top(r) {
    const out = r.unverified ? [] : r.empty ? [said('page.none')] :
      [said('page', { url: r.url, title: r.title ? said('page.title', { title: cut(r.title, 80) }) : '' })];
    shownTabs = r.tabs.map(tab => r.unverified && !verifiedTab(tab) ? undefined : { pageId: tab.pageId, url: tab.url });
    if (r.unverified) {
      r.tabs.forEach((tab, i) => out.push(`标签页 ${i + 1}：${verifiedTab(tab) ? whereOf(tab) : '身份未知，无法切换'}`));
    } else if (r.tabs.length > 1) out.push(said('tabs', { n: r.tabs.length, i: (r.tab ?? 0) + 1 }));
    if (r.crashedTabs > 0) out.push(`另有 ${r.crashedTabs} 个标签页在连接时已崩溃，未列入可见列表。编号只对应可见标签页。`);
    if (r.unavailableTabs > 0) out.push(`另有 ${r.unavailableTabs} 个标签页未响应，未列入可见列表。编号只对应可见标签页。`);
    if (r.dialog) out.push(said('dialog', { type: known(`dialog.${r.dialog.type}`) ? said(`dialog.${r.dialog.type}`) : r.dialog.type, message: cut(r.dialog.message, 200) }));
    if (r.chooser) out.push(said('chooser'));
    // A download is said when it starts and when it ends, once each.
    for (const d of r.downloads) {
      if (told.get(d.id) === d.state) continue;
      told.set(d.id, d.state);
      out.push(said(known(`download.${d.state}`) ? `download.${d.state}` : 'download.inProgress', d));
    }
    return out;
  }
  /** A page given: its sig, and its refs for when one of them is named after it has gone. */
  function remember(r) {
    if (unavailable(r)) return;
    shown = { sig: sigOf(r), pageId: r.pageId, url: r.url, current: r.current };
    if (seen.size > 5000) seen.clear();
  }
  function offer(r, el) {
    const n = el.states;
    seen.set(el.ref, { pageId: r.pageId, url: r.url, tab: r.tab, role: n.role, href: n.url, words: wordsOf(n), label: elName(el) });
    return elLine(el);
  }
  // A short page can include prose without pushing controls out of an action reply.
  function pageLines(r, max, onlyControls = false) {
    const { lines, els } = r.view;
    if (onlyControls && lines.length <= max && lines.some(line => !line.el)) {
      const page = pageLines(r, max);
      if (page.join('\n').length <= max * WORDS_MAX) return page;
    }
    const items = onlyControls ? els : lines;
    if (!items.length) return [said(onlyControls ? 'els.none' : 'empty')];
    const list = items.slice(0, max).map(item => onlyControls ? offer(r, item) : item.el ? offer(r, item.el) : item.text);
    if (onlyControls) list.unshift(said('els', { n: items.length }));
    if (items.length > max) list.push(said(onlyControls ? 'els.more' : 'lines.more', { n: items.length - max }));
    return list;
  }
  /** A page given to her hand: what was done, the page, "nothing changed" when it is the one given last, the elements. */
  function give(r, first, { before = shown, body = 'els' } = {}) {
    const same = before && before.pageId === r.pageId && sigOf(r) !== null && before.sig === sigOf(r) && stillCurrent(before, r);
    remember(r);
    const rest = r.empty ? [] : r.unverified ? ['页面读不出来，无法确认当前页面状态。']
      : r.unreadable ? ['页面读不出来，已确认地址，内容未知。']
      : r.dialog ? [said('dialog.held')] : body === 'page' ? pageLines(r, LOOK_MAX) : pageLines(r, ACT_MAX, true);
    return [...(first ? [first] : []), ...top(r), ...(same ? [said('same')] : []), ...rest].join('\n');
  }
  const done = (r, first, before) => unavailable(r)
    ? { error: true, text: give(r, first, { before }) + '\n仅需补读页面，无需重复操作。' }
    : { text: give(r, first, { before }), picture: r.picture };
  const fail = (r, why, vars) => ({ error: true, text: give(r, said(why, vars), { before: null }) });
  const changed = r => fail(r, '页面已变化，未操作。以下是当前页面。');
  const failOn = (r, t) => {
    const out = fail(r, t.why, t.vars);
    t.choices?.forEach((el) => offer(r, el));
    return out;
  };

  /**
   * What `target` names in the read `r`: { el } or { why, vars } (a line of computer.said). A ref is the element of that
   * ref in this read (a ref no longer on the page is said to be gone, never guessed at); a text is the element whose
   * words are it (else contain it), one only.
   */
  function resolve(target, r) {
    if (!r.view) return { why: r.dialog ? 'dialog.first' : 'unread.target' };
    const t = String(target ?? '').trim().replace(/^\[(.*)\]$/, '$1').trim();
    if (!t) return { why: 'no.target' };
    if (REF.test(t)) {
      const n = r.view.byRef.get(t), last = seen.get(t);
      if (!last) return { why: n ? 'unseen' : 'no.ref', vars: { ref: t } };
      if (!n?.el || r.pageId !== last.pageId || r.tab !== last.tab || r.url !== last.url ||
          n.role !== last.role || n.url !== last.href || wordsOf(n) !== last.words) {
        return { why: 'gone', vars: { ref: t, was: last.label } };
      }
      return { el: n.el };
    }
    const want = squash(t);
    let hits = r.view.els.filter((e) => squash(e.words) === want);
    if (!hits.length) hits = r.view.els.filter((e) => e.words && squash(e.words).includes(want));
    if (hits.length === 1) return { el: hits[0] };
    if (!hits.length) return { why: 'not.found', vars: { text: t } };
    const choices = hits.slice(0, 8);
    return { why: 'many', choices, vars: { text: t, count: hits.length, list: choices.map(elLine).join('、') } };
  }
  const label = (t) => elName(t.el);
  const onPage = (r, check) => () => { check(); r.current?.(); };
  const has = (v) => v !== undefined && v !== null && v !== '';
  const shows = (r, text) => Boolean(r.view?.lines.some((l) => squash(searchable(l)).includes(squash(text))));
  const pathsOf = (files) => [].concat(files ?? []).map((f) => String(f).trim()).filter(Boolean).map((f) => (f.startsWith('/') ? f : `${HOME}/${f.replace(/^~\//, '').replace(/^\.\//, '')}`));

  // Resolve only against the current page. A bare key, scrolling by a
  // viewport and an open file chooser can work without a target.
  async function act(a, r, before, check) {
    const action = String(a.do ?? '');
    if (!DOS.includes(action)) return fail(r, 'bad.do');
    if (unavailable(r)) return fail(r, 'unread.target');
    if (!stillCurrent(before, r)) return changed(r);
    check = onPage(r, check);
    if (r.dialog && action !== 'press') return fail(r, 'dialog.first');
    check();

    const key = action === 'press' ? String(a.text ?? '').trim() : '';
    if (action === 'press' && !key) return fail(r, 'press.what');
    if (r.dialog) {
      if (!/^(enter|escape|esc)$/i.test(key)) return fail(r, 'dialog.keys');
      const accept = /^enter$/i.test(key);
      await backend.dialog(accept, check);
      return done(await settled(), said(accept ? 'dialog.accepted' : 'dialog.dismissed'), before);
    }
    const files = action === 'upload' ? pathsOf(a.files) : null;
    if (files && !files.length) return fail(r, 'upload.what');
    if (files && !has(a.target) && !r.chooser) return fail(r, 'no.target');
    const optional = action === 'press' || action === 'scroll' || (files && r.chooser);
    const t = !optional || has(a.target) ? resolve(a.target, r) : null;
    if (t?.why) return failOn(r, t);
    const ref = t?.el.ref;
    const what = t ? label(t) : '';
    let receipt;
    if (action === 'type') {
      const account = has(a.account);
      if (account && !secret) return fail(r, 'secret.none');
      if (account && !t.el.secret) return fail(r, 'secret.field', { what });
      const text = account ? String(await secret(String(a.account))) : String(a.text ?? '');
      if (account) check();
      const value = await backend.fill(ref, text, check);
      if (a.enter) {
        check();
        await backend.press('Enter', ref, check);
      }
      if (account) audit({ kind: 'account-typed', app: String(a.account).slice(0, 80) });
      const after = await settled();
      // Read back only a visible, readable field. Secrets never enter output.
      if (!t.el.secret && typeof value === 'string' && value !== text) return fail(after, 'typed.not', { what, value });
      const enter = a.enter ? said('typed.enter') : '';
      const line = t.el.secret ? said('typed.secret', { what, enter }) : said('typed', { what, enter, text });
      return done(after, line, before);
    }
    if (action === 'press') {
      await backend.press(key, ref, check);
      receipt = said(t ? 'pressed.on' : 'pressed', { key, what });
    } else if (action === 'select') {
      if (!has(a.text)) return fail(r, 'select.what');
      const chosen = await backend.select(ref, String(a.text), check);
      receipt = said('selected', { what, text: [].concat(chosen ?? a.text).join('、') });
    } else if (action === 'upload') {
      const sent = await backend.upload(ref ?? null, files, check);
      receipt = said('uploaded', { files: [].concat(sent ?? files).join('、'), what: what || said('chooser.it') });
    } else if (action === 'scroll' && !t) {
      const dir = /^up$|上/i.test(String(a.text ?? '')) ? 'up' : 'down';
      await backend.scroll(dir, check);
      receipt = said(`scrolled.${dir}`);
    } else if (action === 'scroll') {
      await backend.scrollTo(ref, check);
      receipt = said('scrolled.to', { what });
    } else if (action === 'hover' || action === 'click') {
      await backend[action](ref, check);
      receipt = said(action === 'hover' ? 'hovered' : 'clicked', { what });
    } else return fail(r, 'bad.do');
    return done(await settled(), receipt, before);
  }

  async function wait(a, before, check) {
    const want = String(a.text ?? '').trim(), gone = String(a.gone ?? '').trim();
    const limit = Math.min(WAIT_MAX_S, Math.max(1, Number(a.seconds) > 0 ? Number(a.seconds) : want || gone ? 10 : 2));
    const start = now();
    const sample = async (ms = 0) => {
      if (ms) await sleep(ms);
      check();
      const page = await read(check, true);
      check();
      return page;
    };
    if (!want && !gone) return done(await sample(limit * 1000), said('waited', { s: limit }), before);
    const met = x => x.view && (!want || shows(x, want)) && (!gone || !shows(x, gone));
    let x = await read(check);
    check();
    // Recheck a usable initial observation at the start of the timed wait.
    if (x.view && !met(x)) x = await sample();
    while (!met(x) && now() - start < limit * 1000) x = await sample(1000);
    if (!x.view) return fail(x, '等待结束，无法确认条件是否成立。');
    const what = want && gone ? said('wait.both', { text: want, gone }) : want ? said('wait.appear', { text: want }) : said('wait.gone', { text: gone });
    return met(x) ? done(x, said('wait.met', { what, s: Math.round((now() - start) / 1000) }), before) : fail(x, 'wait.timeout', { what, s: limit });
  }

  // A number belongs to the last list shown to this session. Preflight reads
  // must not silently reassign it after a tab disappears or reconnects.
  function tabAt(r, index) {
    const tab = r.tabs[index], prior = shownTabs[index];
    if (r.unverified && !verifiedTab(tab)) return;
    return prior && tab && tab.pageId === prior.pageId && tab.url === prior.url ? tab : undefined;
  }

  const tools = {
    async browser_open(a, check, report, signal, bind) {
      const before = shown;
      if (has(a.tab)) {
        const r = await read(check);
        const i = Number(a.tab);
        if (!Number.isInteger(i) || i < 1 || i > r.tabs.length) {
          if (r.unverified) return fail(r, '没切换：无法确认该标签页。');
          return fail(r, 'tab.none', { n: String(a.tab), count: r.tabs.length });
        }
        const tab = tabAt(r, i - 1);
        if (!tab) return { error: true, text: give(r, '没切换：标签页列表已变化，请按当前编号重新选择。', { before: null }) };
        check();
        const current = await backend.switchTab(i - 1, check, tab.pageId, tab.url);
        const after = await settled(typeof current === 'function' ? current : undefined);
        if (signal?.aborted) check();
        if (after.unverified || after.empty) return fail(after, '已发出切换请求，无法确认是否到达所选标签页。');
        if (after.pageId !== tab.pageId || after.tab !== i - 1 || tab.pageId != null && after.url !== tab.url) {
          forgetPage();
          return { error: true, text: '切换期间标签页已变化，无法确认原页面。' };
        }
        return done(after, said('tab.switched', { n: i }), before);
      }
      const raw = String(a.url ?? '').trim();
      if (['back', 'forward', 'reload'].includes(raw)) {
        const r = await read(check);
        if (unavailable(r)) return fail(r, 'unread.target');
        if (!stillCurrent(before, r)) return changed(r);
        const current = onPage(r, check);
        current();
        await backend[raw](current);
        return done(await settled(), said(`went.${raw}`), before);
      }
      const url = normalUrl(raw);
      if (!url) return fail(await read(), raw ? 'open.bad' : 'open.what', { url: raw });
      check();
      const newTab = a.new_tab || !stillCurrent(before);
      const guard = await backend[newTab ? 'newTab' : 'open'](url, check, report, bind, before?.current);
      const after = await settled(guard?.check);
      if (signal?.aborted) check();
      return done(after, said(newTab || guard?.newTab ? 'opened.tab' : 'opened', { url }), before);
    },
    async browser_look(a, check, _report, signal) {
      if (a.view === 'tab_health') {
        // No page fallback, including on failure. This request grants no
        // permission to read content, change focus or renew the last refs.
        try {
          const { total, responding, crashed, unknown } = await backend.health(check, signal);
          check();
          if (![total, responding, crashed, unknown].every(n => Number.isSafeInteger(n) && n >= 0) ||
              responding + crashed + unknown !== total) throw Error();
          return { text: JSON.stringify({ tabs: { total, responding, crashed, unknown } }) };
        } catch {
          return { error: true, text: '本次未能核实标签页响应状态。' };
        }
      }
      const r = await read(check);
      check();
      if (unavailable(r)) return { ...(!r.empty && { error: true }), text: give(r) };
      const finish = async (text) => {
        if (!a.image) return { text };
        const result = await withPicture({ text }, {
          backend: r.picture ? r : backend, name: 'browser-page', said, optional: true,
        });
        check();
        return result;
      };
      if (has(a.find) && r.view) {
        const want = squash(a.find);
        const hits = r.view.lines.filter((l) => squash(searchable(l)).includes(want));
        remember(r);
        const list = hits.slice(0, FIND_MAX).map((l) => (l.el ? offer(r, l.el) : excerpt(l, want)));
        const found = hits.length ? [said('found', { text: String(a.find), n: hits.length }), ...list, ...(hits.length > list.length ? [said('found.more', { n: hits.length - list.length })] : [])] : [said('found.none', { text: String(a.find) })];
        return finish([...top(r), ...found].join('\n'));
      }
      return finish(give(r, '', { body: 'page' }));
    },
    async browser_act(a, check) {
      if (a.do === 'wait') return wait(a, shown, check);
      const r = await read(check);
      check();
      return act(a, r, shown, check);
    },
  };

  /** A backend's error as one sentence she can act on. */
  function explain(err) {
    const m = String(err?.message ?? err);
    // Playwright names what is in the way: `<div class="cookie-banner">…</div> intercepts pointer events`.
    if (/intercepts pointer events/.test(m)) return said('covered', { by: cut(/<([^/>][^>]{0,79})>/.exec(m.split('\n').find((l) => l.includes('intercepts pointer events')) ?? '')?.[1] ?? '', 80) });
    if (/not visible|outside of the viewport/i.test(m)) return said('hidden');
    if (/not enabled|disabled/i.test(m)) return said('disabled');
    if (/not a <select>|not.*select element/i.test(m)) return said('not.select');
    if (/did not find some options|options? not found/i.test(m)) return said('no.option');
    if (/Timeout \d+ms exceeded/i.test(m)) return said('timeout');
    return said('broke', { why: '浏览器未确认操作结果。' });
  }

  /**
   * What a call would land on, as one line of facts (src/lands.js): where — the page's host and title, the element an
   * action resolves to, the address or tab being opened — never what is typed. Looking and waiting land nowhere (null),
   * nor do back and forward say a page (the one they reach is not known before). Reads the page fresh when the call
   * points at something.
   */
  async function lands(tool, a = {}) {
    if (tool === 'browser_look' || (tool === 'browser_act' && String(a.do ?? '') === 'wait')) return null;
    const why = backend.ready?.() || '';
    if (why) return said('lands.off', { why });
    if (tool === 'browser_open') {
      const raw = String(a.url ?? '').trim();
      if (has(a.tab)) {
        const tab = tabAt(await read(), Number(a.tab) - 1);
        return said('lands.tab', { n: String(a.tab), where: tab ? whereOf(tab) : said('lands.tab.none') });
      }
      if (raw === 'back' || raw === 'forward') return said(`lands.${raw}`);
      if (raw === 'reload') {
        const page = await read();
        return said('lands.reload', { where: page.unverified ? '身份未知的页面' : whereOf(page) });
      }
      return said('lands.open', { url: normalUrl(raw) || raw });
    }
    const r = await read();
    const where = r.unverified ? '身份未知的页面' : whereOf(r);
    if (tool !== 'browser_act') return null;
    const at = (target) => { const t = resolve(target, r); return t.why ? said('lands.unresolved', { target: String(target ?? ''), why: said(`lands.why.${t.why}`, t.vars) }) : label(t); };
    const d = String(a.do ?? '');
    let what;
    if (d === 'click') what = said('lands.click', { what: at(a.target) });
    else if (d === 'type') what = said('lands.type', { what: at(a.target), enter: a.enter ? said('typed.enter') : '' });
    else if (d === 'select') what = said('lands.select', { what: at(a.target), text: String(a.text ?? '') });
    else if (d === 'press') what = r.dialog ? said('lands.dialog', { key: String(a.text ?? ''), message: cut(r.dialog.message, 80) }) : said(has(a.target) ? 'lands.press.on' : 'lands.press', { key: String(a.text ?? ''), what: has(a.target) ? at(a.target) : '' });
    else if (d === 'hover') what = said('lands.hover', { what: at(a.target) });
    else if (d === 'scroll') what = has(a.target) ? said('lands.scroll.to', { what: at(a.target) }) : said('lands.scroll');
    else if (d === 'upload') what = said('lands.upload', { files: pathsOf(a.files).join('、'), what: has(a.target) ? at(a.target) : said('chooser.it') });
    else return null;
    return said('lands.in', { where, what });
  }

  return {
    names: Object.keys(tools),
    async run(tool, input = {}, exec) {
      const why = backend.ready?.() || '';
      if (why) return { error: true, text: why };
      const a = input && typeof input === 'object' ? input : {};
      const check = () => {
        if (exec?.dotCurrent?.() !== false && !exec?.signal?.aborted) return;
        throw Object.assign(new Error('判断已失效，暂停旧操作'), { code: 'DOT_STALE' });
      };
      let guard;
      try {
        check();
        const bind = owner => { guard = owner; };
        const { picture, ...out } = await tools[tool](a, check, exec?.dotObserve, exec?.signal, bind);
        return tool !== 'browser_look' && a.image === true && !out.error
          ? await withPicture(out, { backend: picture ? { picture } : backend, name: 'browser-page', said, optional: true }) : out;
      } catch (err) {
        if (err?.code === 'DOT_STALE') {
          forgetPage();
          return { error: true, text: '判断已失效，无法确认原页面。' };
        }
        if (exec?.signal?.aborted) return { error: true, text: '判断已失效，暂停旧操作' };
        if (err?.code === 'DOT_BROWSER_CONNECT') {
          forgetPage();
          const stage = err.stage === 'endpoint' ? 'endpoint' : 'initialize';
          audit({ kind: 'browser-tool-error', tool, error: err.code, stage });
          if (exec?.dotCurrent?.() === false) return { error: true, text: '判断已失效，暂停旧操作' };
          const detail = tool === 'browser_open' ? '尚未开始导航。' : '未能读取页面。';
          const reason = stage === 'endpoint' ? '找不到浏览器连接入口' : '浏览器连接初始化失败';
          return { error: true, text: `${reason}，${detail}` };
        }
        audit({ kind: 'browser-tool-error', tool });
        try {
          guard?.check();
          const page = await read(guard?.check, true);
          guard?.check();
          if (exec?.signal?.aborted) check();
          return { error: true, text: give(page, explain(err), { before: null }) };
        } catch {
          return { error: true, text: '操作已失效，无法确认原页面。' };
        }
      } finally {
        guard?.release();
      }
    },
    lands,
  };
}

/** The tools' descriptions and parameters, as registered (descriptions in src/prompts/computer.<name>-tool.txt). */
export function toolDefs() {
  const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
  const pending = {
    browser_open: ({ tab, url }) => tab ? { tab } : ['back', 'forward', 'reload'].includes(url) && { url },
    browser_act: ({ do: action, target }) => ({
      do: action, ...(typeof target === 'string' && REF.test(target) && { target }),
    }),
  };
  return [
    ['browser_open', 'computer.open-tool', obj({ url: { type: 'string' }, new_tab: { type: 'boolean' }, tab: { type: 'integer', minimum: 1 }, image: { type: 'boolean' } })],
    ['browser_look', 'computer.look-tool', obj({ view: { type: 'string', enum: ['page', 'tab_health'] },
      find: { type: 'string' }, image: { type: 'boolean' } })],
    ['browser_act', 'computer.act-tool', obj({ do: { type: 'string', enum: DOS }, target: { type: 'string' }, text: { type: 'string' }, account: { type: 'string' }, enter: { type: 'boolean' }, gone: { type: 'string' }, files: { type: 'array', items: { type: 'string' } }, seconds: { type: 'number', minimum: 1, maximum: WAIT_MAX_S }, image: { type: 'boolean' } }, ['do'])],
  ].map(([name, id, parameters]) => ({ name, parameters, dotPending: pending[name], description: prompt(id, { act: ACT_MAX, look: LOOK_MAX, find: FIND_MAX, max: WAIT_MAX_S, downloads: DOWNLOADS, home: HOME }) }));
}
