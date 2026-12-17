// dsh-dot/phone typing: text goes into the focused field through an input method, and is checked.
//
// mobile-mcp's own typing puts non-ASCII text on the clipboard and sends a paste key, and says "typed" whether or
// not anything arrived (11-18: three "Typed text: 鲸鱼娘" in a row with nothing in the box; she and her hands had
// long since taken to clipboard + long-press + 粘贴 by hand). ADB Keyboard (github.com/senzhk/ADBKeyBoard, the
// input method Open-AutoGLM and others install) commits text through the input connection, like a keyboard does:
// no clipboard, any script. It is installed on her phone once and stays her phone's input method.
//   type(text)  a few characters at a time (it appears as typing, not all at once), then the focused field is
//               read back (uiautomator) and compared — so "typed" means it is there.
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
const FIELD = /EditText|TextField|TextInput|AutoComplete/i;
const states = (type, { selected, checked, enabled }) => ({ ...(type ? { type } : {}), ...(selected ? { selected: true } : {}), ...(checked ? { checked: true } : {}), ...(enabled ? {} : { disabled: true }) });
const attr = (tag, name) => { const m = new RegExp(`\\b${name}="([^"]*)"`).exec(tag); return m ? m[1].replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#10;/g, '\n').replace(/&amp;/g, '&') : undefined; };
/** From a `uiautomator dump`. */
export function itemsFromXml(xml) {
  const out = [];
  for (const m of String(xml ?? '').matchAll(/<node\b[^>]*>/g)) {
    const b = /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(m[0]);
    const focused = attr(m[0], 'focused') === 'true', type = attr(m[0], 'class') ?? '';
    const words = (attr(m[0], 'text') || attr(m[0], 'content-desc') || '').replace(/\s+/g, ' ').trim();
    if (!words && !focused && !FIELD.test(type)) continue;
    out.push({ words, x: b ? Math.round((Number(b[1]) + Number(b[3])) / 2) : 0, y: b ? Math.round((Number(b[2]) + Number(b[4])) / 2) : 0, ...(b ? { w: Number(b[3]) - Number(b[1]), h: Number(b[4]) - Number(b[2]) } : {}), focused, password: attr(m[0], 'password') === 'true', ...states(type, { selected: attr(m[0], 'selected') === 'true', checked: attr(m[0], 'checked') === 'true', enabled: attr(m[0], 'enabled') !== 'false' }) });
  }
  return out;
}
/**
 * From the phone agent's `dump` (src/phone/agent.js): the windows of a display, topmost first, each with a tree of
 * nodes ({ cls, text, desc, bounds:[l,t,r,b], flags, children }; flags: F focused, p password, S selected, K checked,
 * e enabled, v visible, c clickable, s scrollable). The keyboard's window is left out (its keys are not on the screen she looks at); the app's
 * and the system's (status bar, the pulled-down shade, a permission dialog) are kept.
 */
const IME_WINDOW = 2;
export function itemsFromNodes(dump) {
  const out = [];
  let nextGroup = 0;
  const walk = (n, group) => {
    if (!n || typeof n !== 'object') return;
    const f = String(n.flags ?? '');
    // Only a shared tap target relates these labels. A nested target or scrolling region ends that relationship.
    if (f.includes('s')) group = undefined;
    else if (f.includes('c')) group = f.includes('v') && n.children?.length ? ++nextGroup : undefined;
    if (f.includes('v')) {
      const words = String(n.text || n.desc || '').replace(/\s+/g, ' ').trim();
      const focused = f.includes('F'), type = String(n.cls ?? '');
      const [l, t, r, b] = Array.isArray(n.bounds) ? n.bounds.map(Number) : [0, 0, 0, 0];
      if (words || focused || FIELD.test(type)) out.push({ words, ...(group && { group }), x: Math.round((l + r) / 2), y: Math.round((t + b) / 2), w: r - l, h: b - t, focused, password: f.includes('p'), ...states(type, { selected: f.includes('S'), checked: f.includes('K'), enabled: f.includes('e') }) });
    }
    for (const c of Array.isArray(n.children) ? n.children : []) walk(c, group);
  };
  for (const w of Array.isArray(dump?.windows) ? dump.windows : []) if (w?.type !== IME_WINDOW) walk(w.root);
  return out;
}
/** The uiautomator way of reading the screen: written to a file on the phone and read back (`adb shell` has no terminal for /dev/tty). */
const UI_DUMP = 'uiautomator dump /data/local/tmp/dot-ui.xml >/dev/null 2>&1; cat /data/local/tmp/dot-ui.xml 2>/dev/null; rm -f /data/local/tmp/dot-ui.xml';
export async function dumpUi(shell) { try { const xml = String(await shell(UI_DUMP)); return xml.includes('<hierarchy') ? itemsFromXml(xml) : []; } catch { return []; } }

const squash = (s) => String(s ?? '').replace(/\s+/g, '');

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
  const safeRead = async () => { try { return (await read()) ?? []; } catch { return []; } };
  return {
    ensure,
    /**
     * Type `text` into the focused field (`clear`: emptied first). → { typed, verified: true | false | null, field? } — verified: the field
     * (the focused thing on the screen, when the reader sees one) holds the text, or, with no focused thing, the text
     * is on the screen where it was not before. null: nothing could be told (a password box, a screen that cannot be
     * read), so nothing is claimed.
     */
    async type(text, { submit = false, clear = false } = {}) {
      const t = String(text ?? '');
      if (!t && !clear) return { typed: 0, verified: null };
      await ensure();
      // Clearing is the input method's own (ADB Keyboard's ADB_CLEAR_TEXT): what was in the field goes, whatever script.
      if (clear) { await shell('am broadcast -a ADB_CLEAR_TEXT'); await sleep(150); }
      if (!t) { if (submit) await shell('input keyevent 66'); return { typed: 0, verified: null, cleared: true, ...(submit ? { submitted: true } : {}) }; }
      const before = await safeRead();
      for (const part of chunks(t, chunkSize)) {
        await shell(`am broadcast -a ADB_INPUT_B64 --es msg ${Buffer.from(part, 'utf8').toString('base64')}`);
        await sleep(msPerChunk);
      }
      await sleep(250);
      const after = await safeRead();
      const field = after.find((i) => i.focused), was = before.find((i) => i.focused);
      const times = (items) => items.reduce((n, i) => n + (squash(i.words).split(squash(t)).length - 1), 0);
      let verified = null;
      if (field?.password) verified = null;
      else if (field && squash(field.words).includes(squash(t))) verified = true;
      else if (times(after) > times(before)) verified = true;
      else if (field && was && squash(field.words) === squash(was.words)) verified = false;
      if (submit && verified !== false) await shell('input keyevent 66');
      audit({ kind: 'typed', chars: [...t].length, verified, submit: Boolean(submit && verified !== false), read: after.length });
      return { typed: [...t].length, verified, ...(field && !field.password && field.words ? { field: field.words.slice(0, 200) } : {}), ...(submit ? { submitted: verified !== false } : {}) };
    },
  };
}
