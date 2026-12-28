// dsh-dot/phone typing: text goes into the focused field through an input method, and is checked.
//
// mobile-mcp's own typing puts non-ASCII text on the clipboard and sends a paste key, and says "typed" whether or
// not anything arrived (11-18: three "Typed text: 鲸鱼娘" in a row with nothing in the box; she and her hands had
// long since taken to clipboard + long-press + 粘贴 by hand). ADB Keyboard (github.com/senzhk/ADBKeyBoard, the
// input method Open-AutoGLM and others install) commits text through the input connection, like a keyboard does:
// no clipboard, any script. It is installed on her phone once and stays her phone's input method.
//   type(text)  a few characters at a time (it appears as typing, not all at once), then the focused field is
//               read back (uiautomator) and compared. A mismatch alone cannot tell whether the app consumed it.
export const KEYBOARD = Object.freeze({
  pkg: 'com.android.adbkeyboard',
  ime: 'com.android.adbkeyboard/.AdbIME',
  urls: ['https://github.com/senzhk/ADBKeyBoard/releases/download/v2.4-dev/keyboardservice-debug.apk', 'https://raw.githubusercontent.com/senzhk/ADBKeyBoard/master/ADBKeyboard.apk'],
});

/** `text` in pieces of `size` characters (code points, so an emoji is never cut in two). */
export const chunks = (text, size = 3) => { const cp = [...String(text ?? '')], out = []; for (let i = 0; i < cp.length; i += size) out.push(cp.slice(i, i + size).join('')); return out; };

// What is on the screen, as a list of things with words on them, and the fields to type in even while empty:
// [{ words, x, y, w?, h?, focused, password, type?, selected?, checked?, disabled? }] (x, y: the centre, where to tap
// it; w, h: how big it is, when the reader says; type: the class the reader names; the states only when they hold).
// Two ways to get it, the same shape from both: the agent's `dump` (agent.js) and, where that is not up,
// uiautomator's XML.
const FIELD = /EditText|TextField|TextInput|SearchView|AutoComplete/i;
export const isField = (it) => it.editable || FIELD.test(it.type);
export const hasCursor = (it) => it.focused && isField(it);
const states = (type, { selected, checked, enabled }) => ({ ...(type ? { type } : {}), ...(selected ? { selected: true } : {}), ...(checked ? { checked: true } : {}), ...(enabled ? {} : { disabled: true }) });
const attr = (tag, name) => { const m = new RegExp(`\\b${name}="([^"]*)"`).exec(tag); return m ? m[1].replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#10;/g, '\n').replace(/&amp;/g, '&') : undefined; };
// Use the original field value for typing. Screen labels collapse whitespace and may show a hint.
const rawField = (value, words, visible) => visible && value !== words ? { value } : {};

/** From a `uiautomator dump`. */
export function itemsFromXml(xml) {
  const out = [];
  for (const m of String(xml ?? '').matchAll(/<node\b[^>]*>/g)) {
    const b = /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(m[0]);
    const focused = attr(m[0], 'focused') === 'true', type = attr(m[0], 'class') ?? '';
    const text = attr(m[0], 'text') ?? '', password = attr(m[0], 'password') === 'true';
    const words = (text || attr(m[0], 'content-desc') || '').replace(/\s+/g, ' ').trim();
    if (!words && !focused && !FIELD.test(type)) continue;
    out.push({ words, ...rawField(text, words, focused && !password), x: b ? Math.round((Number(b[1]) + Number(b[3])) / 2) : 0, y: b ? Math.round((Number(b[2]) + Number(b[4])) / 2) : 0, ...(b ? { w: Number(b[3]) - Number(b[1]), h: Number(b[4]) - Number(b[2]) } : {}), focused, password, ...states(type, { selected: attr(m[0], 'selected') === 'true', checked: attr(m[0], 'checked') === 'true', enabled: attr(m[0], 'enabled') !== 'false' }) });
  }
  return out;
}
/**
 * From the phone agent's `dump` (src/phone/agent.js): the windows of a display, topmost first, each with a tree of
 * nodes ({ cls, text, desc, bounds:[l,t,r,b], flags, children }; flags: F focused, E editable, h showing hint, p password, S selected, K checked,
 * e enabled, v visible, c clickable, s scrollable). The keyboard's window is left out (its keys are not on the screen she looks at); the app's
 * and the system's (status bar, the pulled-down shade, a permission dialog) are kept.
 */
const IME_WINDOW = 2;
export function itemsFromNodes(dump) {
  const out = [];
  let nextGroup = 0;
  const walk = (n, win, parent) => {
    if (!n || typeof n !== 'object') return null;
    const f = String(n.flags ?? ''), start = out.length;
    const scrolling = f.includes('s'), own = f.includes('c') && f.includes('v') && !scrolling;
    const control = own ? { group: ++nextGroup, rid: n.rid, type: n.cls, name: n.desc || n.hint } : scrolling ? null : parent;
    if (f.includes('v')) {
      const words = String(n.text || n.desc || '').replace(/\s+/g, ' ').trim();
      const focused = f.includes('F'), type = String(n.cls ?? '');
      const [l, t, r, b] = Array.isArray(n.bounds) ? n.bounds.map(Number) : [0, 0, 0, 0];
      if (words || focused || f.includes('E') || FIELD.test(type) || f.includes('k') || (own && !n.children?.length && n.rid)) {
        out.push({ words, ...rawField(f.includes('h') ? '' : n.text ?? '', words, focused && !f.includes('p')),
          ...(f.includes('E') && { editable: true }), ...(control && { control, group: control.group }), ...(win.id != null && { window: win.id }),
          ...(f.includes('k') && !f.includes('K') && { unchecked: true }),
          x: Math.round((l + r) / 2), y: Math.round((t + b) / 2), w: r - l, h: b - t,
          focused, password: f.includes('p'), ...states(type, { selected: f.includes('S'), checked: f.includes('K'), enabled: f.includes('e') }) });
      }
    }
    const children = Array.isArray(n.children) ? n.children : [], first = out.length;
    const nested = children.map((child) => walk(child, win, control));
    if (own && !control.name) control.name = out.slice(start).filter((i) => i.control === control && !i.password && !isField(i)).map((i) => i.words).join(' ');
    // A scroll boundary or a missing node ends the scope for inferring a row.
    if (scrolling || nested.includes(null)) return null;
    const actions = nested.flat();
    if (own) actions.unshift(control);
    // A row can have its own container or share a flat parent with other rows.
    // Only a single action in the label's vertical span can take its name.
    if (!control && children.length > 1 && actions.length && (actions.length === 1 || children.every((c) => !c.children?.length))) {
      const peers = out.slice(first);
      const buttons = actions.map((a) => peers.find((i) => i.control === a));
      if (buttons.some((b) => !b || b.control.row)) return actions;
      for (const label of peers) {
        if (label.control || !label.words || label.password) continue;
        const [button, other] = buttons.filter((b) => Math.abs(b.y - label.y) * 2 < b.h + label.h);
        if (!button || other) continue;
        label.group = button.group;
        const c = button.control;
        c.row = c.row ? c.row + ' ' + label.words : label.words;
      }
    }
    return actions;
  };
  for (const w of Array.isArray(dump?.windows) ? dump.windows : []) if (w?.type !== IME_WINDOW) walk(w.root, w);
  return out;
}
/** The uiautomator way of reading the screen: written to a file on the phone and read back (`adb shell` has no terminal for /dev/tty). */
const UI_DUMP = 'uiautomator dump /data/local/tmp/dot-ui.xml >/dev/null 2>&1; cat /data/local/tmp/dot-ui.xml 2>/dev/null; rm -f /data/local/tmp/dot-ui.xml';
export async function dumpUi(shell) { try { const xml = String(await shell(UI_DUMP)); return xml.includes('<hierarchy') ? itemsFromXml(xml) : []; } catch { return []; } }

// The cursor may be anywhere, including inside another copy of the same text.
function inserted(before, text, after) {
  if (after.length !== before.length + text.length) return false;
  for (let i = after.indexOf(text); i >= 0; i = after.indexOf(text, i + 1)) {
    if (after.slice(0, i) + after.slice(i + text.length) === before) return true;
  }
  return false;
}

/**
 * @param deps.shell     async (cmd) => stdout of `adb shell cmd`
 * @param deps.install   async () => void — gets the keyboard's apk onto the phone (download + adb install)
 * @param deps.read      async () => the screen's items ([] when it cannot be read)
 */
export function createTyping({ shell, install, read = () => dumpUi(shell), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), audit = () => {}, msPerChunk = 110, chunkSize = 3 }) {
  let ready = false;
  async function ensure() {
    if (ready) return;
    if (!String(await shell(`pm list packages ${KEYBOARD.pkg}`)).includes(KEYBOARD.pkg)) { await install(); audit({ kind: 'keyboard-installed' }); }
    await shell(`ime enable ${KEYBOARD.ime}`);
    if (!String(await shell('settings get secure default_input_method')).includes(KEYBOARD.ime)) { await shell(`ime set ${KEYBOARD.ime}`); await sleep(600); }
    ready = true;
  }
  const focused = async () => { try { return (await read()).find(hasCursor); } catch { return null; } };
  return {
    ensure,
    /**
     * verified describes the field readback (match, mismatch, unreadable), not the app's response.
     */
    async type(text, { submit = false, clear = false, check } = {}) {
      const t = String(text ?? '');
      if (!t && !clear) return { typed: 0, verified: null };
      await ensure();
      const was = await focused();
      // Clearing is the input method's own (ADB Keyboard's ADB_CLEAR_TEXT): what was in the field goes, whatever script.
      if (clear) { check?.(); await shell('am broadcast -a ADB_CLEAR_TEXT'); await sleep(150); }
      for (const part of chunks(t, chunkSize)) {
        check?.();
        await shell(`am broadcast -a ADB_INPUT_B64 --es msg ${Buffer.from(part, 'utf8').toString('base64')}`);
        await sleep(msPerChunk);
      }
      if (t) await sleep(250);
      const field = await focused();
      // Old text (including a previous copy of t) and matches elsewhere on screen aren't evidence of this edit.
      const same = was && field && was.window === field.window && was.control?.rid === field.control?.rid;
      const visible = same && !was.password && !field.password;
      const value = visible ? field.value ?? field.words : null;
      const verified = value == null ? null : clear ? value === t : inserted(was.value ?? was.words, t, value);
      const submitted = Boolean(submit && (verified || (same && was.password && field.password)));
      if (submitted) { check?.(); await shell('input keyevent 66'); }
      const typed = [...t].length;
      audit({ kind: 'typed', chars: typed, verified, submit: submitted });
      return { typed, verified, ...(value ? { field: value.slice(0, 200) } : {}),
        ...(verified && !t ? { cleared: true } : {}), ...(submit ? { submitted } : {}) };
    },
  };
}
