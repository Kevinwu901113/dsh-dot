// dsh-dot/phone typing: through the input method, a few characters at a time, read back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTyping, chunks, itemsFromXml, itemsFromNodes, KEYBOARD } from '../src/phone/typing.js';

const dump = (text, { password = false } = {}) => `<?xml version='1.0'?><hierarchy><node index="0" text="百度一下" class="android.widget.Button" focused="false" password="false" /><node index="1" text="${text}" class="android.widget.EditText" focused="true" password="${password}" /></hierarchy>UI hierchary dumped to: /dev/tty`;

test('typing: installs the keyboard once, sends the text in pieces through it, and says whether it arrived', async () => {
  assert.deepEqual(chunks('鲸鱼娘 贴吧😀x', 3), ['鲸鱼娘', ' 贴吧', '😀x']);
  assert.deepEqual(itemsFromXml(dump('a &amp; b')).find((i) => i.focused), { words: 'a & b', x: 0, y: 0, focused: true, password: false, type: 'android.widget.EditText' });
  const win = (type, ...nodes) => ({ type, root: { cls: 'android.widget.FrameLayout', flags: 'ev', bounds: [0, 0, 1080, 2400], children: nodes } });
  assert.deepEqual(itemsFromNodes({ windows: [win(2, { cls: 'android.view.View', text: 'q', flags: 'ev', bounds: [0, 2000, 100, 2100] }), win(1, { cls: 'android.widget.EditText', text: '鲸鱼娘', flags: 'Fev', bounds: [100, 300, 500, 400], children: [] }, { cls: 'android.widget.Button', desc: '百度一下', flags: 'ev', bounds: [800, 300, 1000, 400] }, { cls: 'android.widget.TextView', text: '看不见', flags: 'e', bounds: [0, 0, 10, 10] })] }),
    [{ words: '鲸鱼娘', x: 300, y: 350, w: 400, h: 100, focused: true, password: false, type: 'android.widget.EditText' }, { words: '百度一下', x: 900, y: 350, w: 200, h: 100, focused: false, password: false, type: 'android.widget.Button' }], 'the keyboard\'s window and what is not visible are left out');
  const cmds = []; let field = '', installed = 0, hasPkg = false, ime = 'com.google.android.inputmethod.latin/.LatinIME', works = true;
  const shell = async (cmd) => {
    cmds.push(cmd);
    if (cmd.startsWith('pm list packages')) return hasPkg ? `package:${KEYBOARD.pkg}\n` : '';
    if (cmd.startsWith('settings get secure default_input_method')) return ime;
    if (cmd.startsWith('ime set')) { ime = KEYBOARD.ime; return ''; }
    if (cmd.startsWith('am broadcast -a ADB_INPUT_B64')) { if (works) field += Buffer.from(cmd.split(' ').pop(), 'base64').toString('utf8'); return ''; }
    if (cmd.startsWith('uiautomator')) return dump(field);
    return '';
  };
  const audits = [];
  const typing = createTyping({ shell, install: async () => { installed++; hasPkg = true; }, sleep: async () => {}, audit: (e) => audits.push(e) });
  const r = await typing.type('鲸鱼娘 贴吧', { submit: true });
  assert.deepEqual(r, { typed: 6, verified: true, field: '鲸鱼娘 贴吧', submitted: true });
  assert.equal(installed, 1);
  assert.ok(cmds.includes(`ime set ${KEYBOARD.ime}`) && cmds.at(-1) === 'input keyevent 66');
  assert.equal(cmds.filter((c) => c.startsWith('am broadcast')).length, 2, 'two pieces');
  // There is no evidence of a new insertion. Enter is not pressed.
  works = false; cmds.length = 0;
  const bad = await typing.type('再来一句', { submit: true });
  assert.deepEqual([bad.verified, bad.submitted], [false, false]);
  assert.ok(!cmds.includes('input keyevent 66') && !cmds.some((c) => c.startsWith('pm list')), 'the keyboard is checked once');
  assert.deepEqual(audits.map((e) => e.kind), ['keyboard-installed', 'typed', 'typed']);
});

test('typing: a field that cannot be read back (a password) claims nothing', async () => {
  const shell = async (cmd) => (cmd.startsWith('pm list') ? `package:${KEYBOARD.pkg}` : cmd.startsWith('settings get') ? KEYBOARD.ime : cmd.startsWith('uiautomator') ? dump('••••', { password: true }) : '');
  const r = await createTyping({ shell, install: async () => { throw new Error('not needed'); }, sleep: async () => {} }).type('hunter2');
  assert.deepEqual(r, { typed: 7, verified: null });
});

test('typing: clear first empties the field through the input method, then types and reads back; clearing alone types nothing', async () => {
  const cmds = []; let field = '旧的字';
  const shell = async (cmd) => {
    cmds.push(cmd);
    if (cmd.startsWith('pm list')) return `package:${KEYBOARD.pkg}`;
    if (cmd.startsWith('settings get')) return KEYBOARD.ime;
    if (cmd === 'am broadcast -a ADB_CLEAR_TEXT') field = '';
    if (cmd.startsWith('am broadcast -a ADB_INPUT_B64')) field += Buffer.from(cmd.split(' ').pop(), 'base64').toString('utf8');
    return cmd.startsWith('uiautomator') ? `<hierarchy><node text="${field}" class="android.widget.EditText" focused="true" /></hierarchy>` : '';
  };
  const typing = createTyping({ shell, install: async () => {}, sleep: async () => {} });
  assert.deepEqual(await typing.type('新的', { clear: true }), { typed: 2, verified: true, field: '新的' });
  assert.ok(cmds.indexOf('am broadcast -a ADB_CLEAR_TEXT') < cmds.findIndex((c) => c.startsWith('am broadcast -a ADB_INPUT_B64')), 'cleared before typing');
  assert.deepEqual(await typing.type('', { clear: true }), { typed: 0, verified: true, cleared: true });
  assert.equal(field, '');
  // the agent's reader keeps an empty field to type in, and the states that hold
  assert.deepEqual(itemsFromNodes({ windows: [{ type: 1, root: { cls: 'android.widget.LinearLayout', flags: 'ev', bounds: [0, 0, 10, 10], children: [{ cls: 'android.widget.EditText', flags: 'evp', bounds: [0, 0, 10, 10] }, { cls: 'android.widget.Switch', text: '开', flags: 'vK', bounds: [0, 0, 10, 10] }] } }] }),
    [{ words: '', x: 5, y: 5, w: 10, h: 10, focused: false, password: true, type: 'android.widget.EditText' }, { words: '开', x: 5, y: 5, w: 10, h: 10, focused: false, password: false, type: 'android.widget.Switch', checked: true, disabled: true }]);
});

test('typing: stale, partial and unrelated text do not prove a write or justify Enter', async () => {
  const focused = words => ({ focused: true, type: 'EditText', words });
  for (const [before, after, text, clear] of [
    ['abc', [focused('abc')], 'abc', false],
    ['abc', [focused('abcxyz')], 'abc', false],
    ['a', [focused('ab')], 'bc', false],
    ['old', [focused('old')], '', true],
    ['old', [focused('old abc')], 'abc', true],
    ['old', [focused('old'), { words: 'abc' }], 'abc', false],
    ['old', [{ words: 'abc' }], 'abc', false],
    ['old', [{ ...focused('abc'), type: 'Button' }], 'abc', true],
  ]) {
    const calls = [];
    const shell = async cmd => { calls.push(cmd); return cmd.startsWith('pm list') ? KEYBOARD.pkg : KEYBOARD.ime; };
    const read = () => calls.some(c => c.startsWith('am broadcast')) ? after : [focused(before)];
    const result = await createTyping({ shell, read, sleep: async () => {} }).type(text, { clear, submit: true });
    assert.notEqual(result.verified, true);
    assert.ok(!result.cleared && !result.submitted && !calls.includes('input keyevent 66'));
  }
});

test('typing: check the actual insertion at the caret, including spaces and a field with a hint', async () => {
  const node = (text, flags = 'F') => itemsFromNodes({ windows: [{ root: { cls: 'EditText', text, flags: 'ev' + flags } }] });
  for (const [first, next, text] of [
    [node('A'), node('A  '), '  '],
    [itemsFromXml(dump('ab')), itemsFromXml(dump('a  b')), '  '],
    [node('Search', 'Fh'), node('abc'), 'abc'],
    [node('ab'), node('aab'), 'a'],
  ]) {
    const screens = [first, next];
    const shell = async cmd => cmd.startsWith('pm list') ? KEYBOARD.pkg : KEYBOARD.ime;
    const typing = createTyping({ shell, read: () => screens.shift(), sleep: async () => {} });
    const result = await typing.type(text, { submit: true });
    assert.equal(result.verified, true);
    assert.equal(result.submitted, true);
  }
});

test('typing: text appearing elsewhere with no focused field is not a field readback', async () => {
  let page = '<hierarchy><node text="百度一下" focused="false" /><node text="" class="android.widget.EditText" focused="false" /></hierarchy>';
  let lands = true;
  const shell = async (cmd) => {
    if (cmd.startsWith('pm list')) return `package:${KEYBOARD.pkg}`;
    if (cmd.startsWith('settings get')) return KEYBOARD.ime;
    if (cmd.startsWith('am broadcast') && lands) page = page.replace('text="" class', 'text="鲸鱼娘" class');
    return cmd.startsWith('uiautomator') ? page : '';
  };
  const typing = createTyping({ shell, install: async () => {}, sleep: async () => {}, chunkSize: 10 });
  assert.equal((await typing.type('鲸鱼娘')).verified, null);
  lands = false;
  assert.equal((await typing.type('别的字')).verified, null);
});

test('computer gate: > | ; inside quotes are text — a script handed to a tool is not a redirect into a shared folder', async () => {
  const { sharedTouch } = await import('../src/computer/gate.js');
  const o = { shared: ['/Users/k/dot'], cwd: '/Users/k/dot', home: '/home/gem' };
  assert.equal(sharedTouch(`agent-browser eval "(()=>{const t=document.body.innerText;return t.slice(0,9)})()" 2>&1 | tail -40`, o), '');
  assert.equal(sharedTouch('echo hi > notes.txt', o), '/Users/k/dot/notes.txt');
  assert.equal(sharedTouch('echo "a > b" > "my file.txt"', o), '/Users/k/dot/my file.txt');
  assert.equal(sharedTouch("grep 'x;rm -rf her' log.txt", o), '');
});

test('computer gate: the lines of a here-document are what its command reads, not commands — unless a shell reads them', async () => {
  const { sharedTouch } = await import('../src/computer/gate.js');
  const o = { shared: ['/Users/k/.dsh/dsh-dot-hands'], cwd: '/Users/k/.dsh/dsh-dot-hands', home: '/home/gem' };
  // 11-24: a line of python in a here-document was read as a redirect to a file `40]` in the shared working folder
  const fetched = `curl -sL "https://www.esa.int/x" -o /tmp/esa.html; wc -c /tmp/esa.html; python3 - <<'EOF'\nimport re,html\ns=open('/tmp/esa.html').read()\nt=[l for l in s.split('\\n') if len(l)>40]\nprint(t[:5])\nEOF`;
  assert.equal(sharedTouch(fetched, o), '');
  assert.equal(sharedTouch('cat <<-END\n\tx > y\n\tEND\necho ok > z', o), '/Users/k/.dsh/dsh-dot-hands/z', 'the command after the document is read again');
  assert.equal(sharedTouch('cat > notes.txt <<EOF\nhello\nEOF', o), '/Users/k/.dsh/dsh-dot-hands/notes.txt', 'a redirect on the command line itself still counts');
  assert.equal(sharedTouch('bash <<EOF\nrm -rf notes\nEOF', o), '/Users/k/.dsh/dsh-dot-hands/notes', 'given to a shell, the lines are commands');
  assert.equal(sharedTouch('sudo sh -s <<"X"\nrm notes\nX', o), '/Users/k/.dsh/dsh-dot-hands/notes');
  assert.equal(sharedTouch('python3 - <<EOF\nprint(1)\nrm -rf notes', o), '', 'no closing line: the document runs to the end, as in the shell');
  assert.equal(sharedTouch('cat <<< "a>b" > out', o), '/Users/k/.dsh/dsh-dot-hands/out', 'a here-string is not a document');
});
