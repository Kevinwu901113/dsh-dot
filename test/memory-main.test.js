// The box with main's memory in it (src/memory-main/): it stands alone, answers the protocol's six calls with no host
// around it, reads main's data folder as main left it, calls its own model — and without one does everything that
// needs none. main's memory tests that went through its component (apply) are ported here onto the six calls.
process.env.DSH_DOT_FACTS = 'off'; // facts have their own tests; here every model call counted is the notes' (one test turns them on)
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMemory, dayLabel, transcriptLine, LLM_DEFAULTS } from '../src/memory-main/index.js';
import { openIndex } from '../src/memory-main/recall.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const readJsonl = (f) => readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l));

/**
 * The box, its data folder where main had it (<home>/memory, beside her folder <home>/her), automatic recall off
 * unless asked (it has its own tests), and a model that answers `reply` (a string, or (text, reason) → string / throws).
 * `llm: false`: no model at all (and no key in the environment).
 */
function box({ reply = '{}', llm, config = {}, recall = false, home: given } = {}) {
  process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'dsh-'));
  writeFileSync(join(process.env.DSH_HOME, 'dsh-memory.json'), JSON.stringify({ recall: { backend: recall ? 'local' : 'off' } }));
  const home = given ?? join(mkdtempSync(join(tmpdir(), 'home-')), 'dot'), her = join(home, 'her');
  mkdirSync(her, { recursive: true });
  const calls = [], warns = [];
  const answer = typeof reply === 'function' ? reply : () => reply;
  const fake = async ({ text, reason, foreground }) => { calls.push({ text, reason, foreground }); return answer(text, reason); };
  const mem = createMemory({ dir: her, ...(llm === false ? {} : { llm: llm ?? fake }), logger: { info() {}, warn: (m) => warns.push(m) }, consolidateEveryLines: 1000, ...config });
  mem.moment('opened', { how: 'start' });
  let t = 0;
  const next = () => (t = Math.max(t + 1, Date.now()));
  const his = (text, extra = {}) => mem.observe({ at: next(), kind: 'message', place: 'user:7', from: 'owner', text: `[他]：${text}`, replyTo: 'user:7', ...extra });
  const said = (text, place = 'user:7') => mem.observe({ at: next(), kind: 'said', place, text });
  const say = (text, back = '嗯') => { his(text); said(back); };
  const tools = Object.fromEntries(mem.tools().tools.map((x) => [x.name, x]));
  return { home, her, data: join(home, 'memory'), mem, calls, warns, his, said, say, next, tools };
}

test('the box imports nothing from outside its own directory, and every text it asks for is in its texts/', () => {
  const dir = new URL('../src/memory-main/', import.meta.url);
  const js = readdirSync(dir).filter((n) => n.endsWith('.js'));
  assert.deepEqual(js.sort(), ['experience.js', 'facts.js', 'index.js', 'recall.js', 'store.js', 'support.js', 'when.js']);
  const asked = new Set();
  for (const f of js) {
    const src = readFileSync(new URL(f, dir), 'utf8');
    const from = [...src.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1]);
    assert.deepEqual(from.filter((x) => !x.startsWith('node:') && !x.startsWith('./')), [], f);
    for (const m of src.matchAll(/(?:prompt|table)\('([a-z][a-z.-]*)'/g)) asked.add(`memory.${m[1]}`); // named without `memory.`: src/prompts' ids are dot's
  }
  const have = new Set(readdirSync(new URL('texts/', dir)).map((n) => n.replace(/\.txt$/, '')));
  assert.deepEqual([...asked].filter((id) => !have.has(id)), []);
  assert.deepEqual([...have].filter((id) => !asked.has(id)), [], 'no text is carried that nothing uses');
});

test('the six calls, with no host and no dot around it', async () => {
  const h = box();
  const m = h.mem;
  for (const call of ['blocks', 'tools', 'check', 'observe', 'recall', 'moment']) assert.equal(typeof m[call], 'function', call);
  const [b] = m.blocks('her');
  assert.deepEqual([b.name, b.owner, b.title, b.text], ['memory', 'her', '', ''], 'nothing yet: an empty block (the trunk leaves it out)');
  assert.deepEqual(m.blocks('hand'), [], 'no self notes yet');
  assert.deepEqual(m.tools().tools.map((x) => x.name), ['memory', 'recall']);
  for (const x of m.tools().tools) { assert.equal(typeof x.execute, 'function'); assert.equal(typeof x.output.render, 'function'); assert.equal(x.parameters.type, 'object'); }
  assert.equal(m.check({ who: 'her', tool: 'memory', input: { target: 'owner', action: 'add', content: '密码是 abc' } }), null, 'nothing to refuse here: the tool says why');
  assert.equal(m.observe({ at: Date.now(), kind: 'message', place: 'user:7', from: 'owner', text: '[他]：在吗' }), undefined);
  assert.equal(await m.recall({ at: Date.now(), kind: 'reminder', text: '喝水' }), null, 'only a message');
  assert.equal(m.moment('hand', { id: 'x', live: true }), undefined);
  assert.equal(m.moment('opened', { how: 'resume' }), undefined);
  assert.match(m.status(), /^记忆（main 的记忆盒子，.*memory）：关于他 0\/1375 chars/);
  assert.equal(h.data, join(h.home, 'memory'), 'main\'s folder: beside her folder');
  assert.ok(existsSync(join(h.data, 'transcript.jsonl')));
  // Nothing in her folder is touched: her own memory file of the built-in box stays where it is, unread.
  assert.deepEqual(readdirSync(h.her), []);
  // garbage in: nothing thrown
  for (const e of [null, undefined, 7, {}, { kind: 'message' }, { kind: 'said', text: null }]) { assert.doesNotThrow(() => m.observe(e)); assert.equal(await m.recall(e), null); }
});

test('transcript: a clipped hand report is marked and does not split a character', () => {
  const h = box();
  h.mem.observe({ at: h.next(), kind: 'result', text: '字'.repeat(599) + '🌻剩余内容' });
  const [note] = readJsonl(join(h.data, 'transcript.jsonl'));
  assert.equal(note.text, '字'.repeat(599) + '…');
});

// The private excerpt reads the existing transcript, without a host or a model.
function privateHistory(t, home) {
  const h = box({ home, llm: false, config: { llm: { keyEnv: 'DSH_DOT_TEST_NO_MODEL' } } });
  const settings = process.env.DSH_HOME;
  t.after(() => {
    rmSync(settings, { recursive: true, force: true });
    if (!home) rmSync(h.home, { recursive: true, force: true });
  });
  const chat = { self: '10001', place: 'user:7' };
  const read = (options = {}) => h.mem.recentPrivate({
    ...chat, since: 0, maxChars: 1200, visible: new Set(), ...options,
  });
  const add = (id, text, { mine = false, self = chat.self, place = chat.place } = {}) => {
    const at = h.next();
    h.mem.observe({
      at, place, chat: { id, self, place },
      ...(mine ? { kind: 'said', text } : { kind: 'message', from: 'owner', text: `[他]：${text}` }),
    });
    return at;
  };
  return { ...h, read, add };
}

test('recentPrivate: keep both speakers and a later withdrawal across compaction and reopening', (t) => {
  const h = privateHistory(t);
  h.add('u1', '帮我查一下');
  h.add('s1', '我去看看', { mine: true });
  h.add('u2', '算了，我自己查。\n先别回我。');
  const expected = '[他]：帮我查一下\n[你]：我去看看\n[他]：算了，我自己查。 / 先别回我。';
  assert.equal(h.read(), expected);
  h.mem.moment('opened', { how: 'compact' });
  assert.equal(h.read(), expected);
  const reopened = privateHistory(t, h.home);
  assert.equal(reopened.read(), expected);
  for (const id of ['u1', 's1', 'u2']) assert.equal(reopened.read({ visible: new Set([id]) }), '');
  assert.equal(reopened.read({ visible: new Set(['unrelated']) }), expected);
  assert.equal(existsSync(join(h.data, 'calls.jsonl')), false);
});

test('recentPrivate: stop at an account, recipient, group or unmarked legacy record', (t) => {
  const h = privateHistory(t);
  h.add('u1', '同一人的旧消息');
  assert.equal(h.read({ place: 'user:8' }), '');
  assert.equal(h.read({ self: '10002' }), '');
  assert.equal(h.read({ place: 'group:7' }), '');
  h.add('u2', '另一个账号', { self: '10002' });
  h.add('u3', '回来以后');
  assert.equal(h.read(), '[他]：回来以后');
  h.add('s1', '其他私聊', { mine: true, place: 'user:8' });
  h.add('u4', '新话');
  assert.equal(h.read(), '[他]：新话');
  h.his('群里说的', { place: 'group:7', chat: { self: '10001', id: 'g1', place: 'group:7' } });
  assert.equal(h.read({ place: 'group:7' }), '');
  h.his('旧记录只有原话');
  assert.equal(h.read(), '');
  h.add('s2', '已经收到', { mine: true });
  assert.equal(privateHistory(t, h.home).read(), '[你]：已经收到');
});

test('recentPrivate: private secrets do not return on an idle turn', (t) => {
  const h = privateHistory(t);
  h.add('u1', '他的 QQ 密码是 abc123');
  h.add('s1', '嗯', { mine: true });
  assert.equal(h.read(), '');
});

test('recentPrivate: time and size limits keep only whole lines and never drop a correction to fit', (t) => {
  const h = privateHistory(t);
  h.add('u1', '之前说的');
  const since = h.add('s1', '这就去', { mine: true });
  const last = h.add('u2', '别去了');
  assert.equal(h.read({ at: last - 1 }), '', 'never replay an older request without its later correction');
  const latest = '[他]：别去了', pair = '[你]：这就去\n' + latest;
  assert.equal(h.read({ since, maxChars: pair.length }), pair);
  assert.equal(h.read({ since, maxChars: pair.length - 1 }), latest);
  assert.equal(h.read({ since, maxChars: latest.length - 1 }), '');
  assert.equal(h.read({ since: last + 1 }), '');
  assert.equal(h.read({ since: NaN }), '');
  h.add('u3', '字'.repeat(2000) + '撤回');
  const clipped = readJsonl(join(h.data, 'transcript.jsonl')).at(-1);
  assert.ok(clipped.text.endsWith('…'));
  assert.equal(clipped.chat, undefined);
  assert.equal(h.read({ maxChars: 5000 }), '');
  h.add('u4', '最后一句');
  assert.equal(privateHistory(t, h.home).read({ maxChars: 5000 }), '[他]：最后一句');
});

test('recall: only the changed sections included in the delivered prefix have been shown', async () => {
  const { mem } = box();
  const msg = () => ({ at: Date.now(), kind: 'message', place: 'dsh', from: 'owner', text: '[他]：' });
  mem.memory().owner.push('喜欢海风');
  mem.memory().self.push('记得浇花');
  const first = msg(), a = (await mem.recall(first)).text;
  assert.match(a, /喜欢海风[\s\S]*记得浇花/);
  mem.observe(first, a.indexOf('浇花'));
  assert.equal(mem.blocks('hand')[0].text, '## 你自己记下的\n- 记得浇花');
  const second = msg(), b = (await mem.recall(second))?.text ?? '';
  assert.doesNotMatch(b, /喜欢海风/);
  assert.match(b, /浇花/);
  mem.observe(second, b.length);
  assert.doesNotMatch((await mem.recall(msg()))?.text ?? '', /浇花/);
});

test('recall: a changed section longer than the message budget makes progress without replaying its prefix', async () => {
  const { mem } = box();
  mem.memory().self.push('开头' + '甲'.repeat(1300) + '结尾');
  const enter = async () => {
    const e = { at: Date.now(), kind: 'message', place: 'dsh', from: 'owner', text: '[他]：' };
    const text = ((await mem.recall(e))?.text ?? '').slice(0, 1200);
    mem.observe(e, text.length);
    return text;
  };
  const first = await enter();
  assert.match(first, /开头/);
  assert.doesNotMatch(first, /结尾/);
  const next = await enter();
  assert.doesNotMatch(next, /开头/);
  assert.match(next, /结尾/);
  assert.equal((first + next).split('甲').length - 1, 1300);
  assert.equal(await enter(), '');
});

test('transcript: what he said, what others said ([手机], as main kept QQ messages from others), what she really sent (pictures and stickers as refs), her hands\' results, reminders; tasks and the trunk\'s own words are not kept', async () => {
  const h = box();
  h.his('下周六我搬家\n  ↳ 引用 [你]：搬去哪');
  h.mem.observe({ at: h.next(), kind: 'message', place: 'group:9', label: '群 9 周末跑团', from: '42', text: '[42] 阿满：周六跑不跑\n[他]：我不去' });
  h.said('搬去哪\n要帮忙吗\n[图 sticker:abc]\n[图 https://x/y.png]');
  h.said('好的', 'group:9');
  h.mem.observe({ at: h.next(), kind: 'task', place: 'hand', text: '查一下天气' });
  h.mem.observe({ at: h.next(), kind: 'result', text: '刚才那件事做完了：查天气\n（这是给你的说明。）\n结果：周六晴' });
  h.mem.observe({ at: h.next(), kind: 'reminder', text: '到点了：喝水' });
  h.mem.observe({ at: h.next(), kind: 'system', text: '现在可以找他' });
  h.mem.observe({ at: h.next(), kind: 'message', place: 'dsh', from: 'owner', label: '他在电脑上直接打的字', text: '[他]：我在电脑前' });
  const lines = readJsonl(join(h.data, 'transcript.jsonl'));
  assert.deepEqual(lines.map((l) => [l.who, l.to ?? '', l.text]), [
    ['owner', '', '下周六我搬家\n  ↳ 引用 [你]：搬去哪'],
    ['phone', '', '群 9 周末跑团 [42] 阿满：周六跑不跑\n[他]：我不去'],
    ['her', 'owner', '搬去哪 / 要帮忙吗 [表情包 sticker:abc] [图 https://x/y.png]'],
    ['her', 'group:9', '好的'],
    ['note', '', '刚才那件事做完了：查天气\n结果：周六晴'],
    ['schedule', '', '到点了：喝水'],
    ['owner', '', '我在电脑前'],
  ]);
  assert.ok(lines.every((l) => l.session === h.mem.memory().window.id), 'each line knows the stretch of her conversation it was in');
  assert.equal(transcriptLine(lines[2]), `[${transcriptLine(lines[2]).slice(1, 12)}] 我：搬去哪 / 要帮忙吗 [表情包 sticker:abc] [图 https://x/y.png]`);
  // the cards, as main touched them from QQ: his (his number in a private chat), the speakers', the group's
  const md = readFileSync(join(h.data, 'memory.md'), 'utf8');
  assert.match(md, /\[qq:7 · 是他 · 私聊 1 次，群里说话 1 次，你发给他 1 次/);
  assert.match(md, /\[qq:42 · 聊过 · 群里说话 1 次[^\]]*\] 不是他 · 自己起过的昵称：阿满/);
  assert.match(md, /\[qq:group:9 · 一个群 · 看到群里说话 2 次，你在群里说 1 次[^\]]*\] 周末跑团/);
});

test('what goes under a message: the cards of who and where it is from (not his), what is due today, and a note of hers that changed since her block was made — the block itself stays as it was until her conversation is opened again (C4)', async () => {
  const day = new Date(); day.setHours(12, 0, 0, 0);
  mock.timers.enable({ apis: ['Date'], now: day.getTime() });
  try {
    const h = box();
    const today = `${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
    assert.ok((await h.tools.memory.execute({ target: 'owner', action: 'add', content: '他叫宽，在广州做 agent 开发' })).ok);
    assert.ok((await h.tools.memory.execute({ target: 'open', action: 'add', content: '他今天下午去洗牙', due: today })).ok);
    h.mem.moment('opened', { how: 'resume' });
    const block = h.mem.blocks('her')[0].text;
    assert.match(block, /^<memory>\n这是你自己记得的事[^\n]*\n## 关于他\n- 他叫宽，在广州做 agent 开发\n## 还没了的事[^\n]*\n- 他今天下午去洗牙（到 \d\d-\d\d）\n<\/memory>$/);
    assert.doesNotMatch(block, /## 今天到期的/, 'what is due today is not in the block: a block made yesterday would call yesterday today');
    const e = { at: Date.now(), kind: 'message', place: 'group:9', label: '群 9 周末跑团', from: '42', text: '[42] 阿满：周六跑不跑' };
    const got = (await h.mem.recall(e)).text;
    assert.match(got, /^\[qq:group:9 · 一个群[^\]]*\] 周末跑团\n\[qq:42 · 聊过[^\]]*\] 不是他 · 自己起过的昵称：阿满\n\n## 今天到期的[^\n]*\n- 他今天下午去洗牙（到 \d\d-\d\d）$/);
    h.mem.observe(e);
    assert.match(readFileSync(join(h.data, 'memory.md'), 'utf8'), /看到群里说话 1 次/, 'touched once: at the recall, not again at the observe');
    // a note changed by someone else than her (here: the daily call's way, straight into the data) is told once
    h.mem.memory().self.push('每天晚上逛小黑盒');
    assert.equal(h.mem.blocks('hand')[0].text, '## 你自己记下的\n- 每天晚上逛小黑盒');
    const changed = { ...e, at: Date.now() };
    const once = (await h.mem.recall(changed)).text;
    h.mem.observe(changed, once.length);
    assert.match(once, /（你系统提示里那份记忆是这场对话开始时的；这一栏后来变了，现在是这样，以这里为准）\n## 你自己记下的\n- 每天晚上逛小黑盒/);
    assert.doesNotMatch((await h.mem.recall({ ...e, at: Date.now() })).text, /后来变了/, 'once');
    assert.equal(h.mem.blocks('her')[0].text, block, 'the block stays put');
    // her own change: her tool's result told her, it is not told again
    assert.ok((await h.tools.memory.execute({ target: 'owner', action: 'add', content: '他不喜欢被叫全名' })).ok);
    assert.doesNotMatch((await h.mem.recall({ ...e, at: Date.now() })).text, /后来变了/);
    h.mem.moment('opened', { how: 'compact' });
    assert.match(h.mem.blocks('her')[0].text, /- 他不喜欢被叫全名[\s\S]*## 你自己记下的\n- 每天晚上逛小黑盒/, 'opened again: the block is the notes as they are now');
    // his own message: no card of his
    assert.doesNotMatch((await h.mem.recall({ at: Date.now(), kind: 'message', place: 'user:7', from: 'owner', text: '[他]：在吗' }))?.text ?? '', /qq:7/);
  } finally { mock.timers.reset(); }
});

test('old data in main\'s format is read as it is: notes, people, words, open items, transcript and its index, facts, diary — nothing migrated, nothing rewritten that was not changed', async () => {
  process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'dsh-'));
  const home = join(mkdtempSync(join(tmpdir(), 'home-')), 'dot'), data = join(home, 'memory');
  mkdirSync(join(home, 'her'), { recursive: true }); mkdirSync(data, { recursive: true });
  writeFileSync(join(home, 'her', '记忆.md'), '她自己写的那份\n');
  const day = 86400000, t0 = Date.now() - 5 * day;
  const old = {
    version: 2, gen: 4, seq: 1, oseq: 2, useq: 3, cursor: t0 + 1000, consolidations: 37, lastDiary: '2026-12-03', lastDiaryAt: t0,
    owner: ['他叫宽，在广州做 agent 开发'], self: ['每天晚上逛小黑盒'], words: ['坐牢：一局打得很憋屈'],
    open: [{ id: 'o0001', text: '12-03 他说下个月体检', at: t0, due: '' }, { id: 'o0002', text: '很久以前的事', at: t0 - 40 * day, due: '' }],
    people: {
      u0001: { id: 'u0001', kind: 'person', handles: ['qq:7'], names: ['宽'], tier: 'owner', firstSeen: t0, lastSeen: t0, counts: { dm: 40 }, impression: '', said: [] },
      u0002: { id: 'u0002', kind: 'person', handles: ['qq:42', 'qq:name:阿满'], names: ['阿满'], tier: 'talked', firstSeen: t0, lastSeen: t0, counts: { dm: 3 }, impression: '大学室友', said: [] },
      u0003: { id: 'u0003', kind: 'place', handles: ['qq:group:9'], names: ['周末跑团'], firstSeen: t0, lastSeen: t0, counts: { seen: 10 }, impression: '', said: [{ text: '这个群里没我允许不准说话', at: t0, from: { channel: 'qq-group', place: 'qq:group:9' } }] },
    },
    merges: [], noteMeta: { owner: {}, self: {} }, pastNotes: [], dayNotes: [], ledger: { day: '2026-12-03', in: 100, out: 10, calls: 2, yuan: 0.01 }, backfilled: { session: 'old', lines: 3, at: t0 },
  };
  writeFileSync(join(data, 'memory.json'), JSON.stringify(old, null, 2));
  const lines = [
    { at: t0, session: 'host-session-1', who: 'owner', text: '我家猫叫团子，橘色的' }, { at: t0 + 1000, session: 'host-session-1', who: 'her', to: 'owner', text: '团子好可爱' },
    { at: t0 + 2000, session: 'host-session-1', who: 'phone', text: 'QQ 阿满：晚上打游戏吗' },
  ];
  writeFileSync(join(data, 'transcript.jsonl'), `${lines.map((l) => JSON.stringify(l)).join('\n')}\nnot json\n`);
  writeFileSync(join(data, 'facts.jsonl'), `${JSON.stringify({ at: t0, text: '他家猫叫团子', when: ['聊到猫'], days: [] })}\n`);
  writeFileSync(join(data, 'diary.md'), '## 2026-12-03 周四\n今天他说了团子。\n\n');
  writeFileSync(join(data, 'calls.jsonl'), '{"at":"2026-12-03T00:00:00Z","reason":"daily"}\n');
  // the recall index main built, with its own embedder: read as it is, not embedded again
  const embedded = [];
  const embedder = () => ({ async embed(texts, role) { if (role === 'passage') embedded.push(...texts); return texts.map((x) => { const v = new Float32Array(8); for (const ch of x) v[ch.codePointAt(0) % 8] += 1; return v; }); }, rerank: null });
  const ix = openIndex(join(data, 'recall', 'local-Xenova_multilingual-e5-small'));
  ix.add([{ at: t0, end: t0 + 1000, session: 'host-session-1', text: '[2026-12-02 10:00] 他：我家猫叫团子，橘色的\n我：团子好可爱' }, { at: t0 + 2000, end: t0 + 2000, session: 'host-session-1', text: '[2026-12-02 10:00] [手机]：QQ 阿满：晚上打游戏吗' }], [Float32Array.from([1, 0, 0, 0, 0, 0, 0, 0]), Float32Array.from([0, 1, 0, 0, 0, 0, 0, 0])]);
  writeFileSync(join(process.env.DSH_HOME, 'dsh-memory.json'), JSON.stringify({ recall: { backend: 'local' } }));
  const before = { facts: readFileSync(join(data, 'facts.jsonl'), 'utf8'), diary: readFileSync(join(data, 'diary.md'), 'utf8'), calls: readFileSync(join(data, 'calls.jsonl'), 'utf8') };
  const warns = [];
  const mem = createMemory({ dir: join(home, 'her'), logger: { info() {}, warn: (m) => warns.push(m) }, recallEmbedder: embedder });
  mem.moment('opened', { how: 'resume' });
  assert.match(mem.blocks('her')[0].text, /## 关于他\n- 他叫宽[\s\S]*## 你自己记下的\n- 每天晚上逛小黑盒[\s\S]*## 你知道的说法[^\n]*\n- 坐牢[\s\S]*- 12-03 他说下个月体检/);
  assert.doesNotMatch(mem.blocks('her')[0].text, /很久以前的事|她自己写的那份/, 'what ran out while dsh was down goes (code-side expiry); her own file is not read');
  assert.ok(warns.some((w) => /transcript: 1 unreadable line\(s\) skipped/.test(w)));
  assert.equal(mem.lines().length, 3);
  // the people as they were: his card is his, a group's words of his are there
  const tool = mem.tools().tools.find((x) => x.name === 'recall');
  assert.match((await tool.execute({ query: '不准说话' })).found, /周末跑团[\s\S]*他交代过/);
  await mem.recallEngine.warm();
  assert.equal(mem.recallEngine.status().turns, 2, 'main\'s index, as it was');
  assert.deepEqual(embedded, [], 'nothing embedded again');
  assert.match((await tool.execute({ query: '团子是什么颜色' })).found, /他：我家猫叫团子/);
  // what was not changed is byte for byte as it was; memory.json keeps what main kept beside the notes
  const saved = JSON.parse(readFileSync(join(data, 'memory.json'), 'utf8'));
  assert.deepEqual([saved.gen, saved.consolidations, saved.cursor, saved.ledger, saved.backfilled, saved.lastDiary], [4, 37, old.cursor, old.ledger, old.backfilled, '2026-12-03']);
  assert.deepEqual(saved.people.u0003.said, old.people.u0003.said);
  assert.deepEqual({ facts: readFileSync(join(data, 'facts.jsonl'), 'utf8'), diary: readFileSync(join(data, 'diary.md'), 'utf8'), calls: readFileSync(join(data, 'calls.jsonl'), 'utf8') }, before);
  assert.equal(readFileSync(join(home, 'her', '记忆.md'), 'utf8'), '她自己写的那份\n');
  assert.equal(readdirSync(data).some((f) => /broken|v019|migration/.test(f)), false);
  // his number from the old card: what she sends him is to him
  mem.observe({ at: Date.now(), kind: 'said', place: 'user:7', text: '在呢' });
  assert.equal(mem.lines().at(-1).to, 'owner');
});

test('without a key: the box says plainly what is off, makes no call and never retries — the transcript, recall, her tools and the code-side expiry go on', async () => {
  const saved = process.env.DEEPSEEK_API_KEY; delete process.env.DEEPSEEK_API_KEY;
  const realFetch = globalThis.fetch; let fetched = 0;
  globalThis.fetch = async () => { fetched++; throw new Error('no fetch here'); };
  try {
    const h = box({ llm: false, recall: true, config: { consolidateEveryLines: 10, recallEmbedder: () => ({ async embed(texts) { return texts.map((x) => { const v = new Float32Array(8); for (const ch of x) v[ch.codePointAt(0) % 8] += 1; return v; }); }, rerank: null }) } });
    assert.match(h.mem.status(), /模型：没配置（dot\.memory\.llm 没有 key，环境变量 DEEPSEEK_API_KEY 也没有）：整理、每天那次（日记和关于他 \/ 她自己两栏）、事实条都关着/);
    for (let i = 0; i < 30; i++) h.say(`第 ${i} 句话`);
    await h.mem.settled();
    assert.equal(fetched, 0);
    assert.equal(existsSync(join(h.data, 'calls.jsonl')), false);
    assert.equal(readJsonl(join(h.data, 'transcript.jsonl')).length, 60);
    assert.deepEqual(await h.mem.consolidate(), { skipped: 'no model' });
    assert.deepEqual(await h.mem.diary(), { skipped: 'no model' });
    assert.ok((await h.tools.memory.execute({ target: 'owner', action: 'add', content: '他叫宽，在广州' })).ok);
    assert.ok((await h.tools.memory.execute({ target: 'open', action: 'add', content: '很久以前说的一件事' })).ok);
    h.mem.memory().open[0].at = Date.now() - 30 * 86400000;
    h.mem.moment('opened', { how: 'compact' });
    assert.doesNotMatch(h.mem.blocks('her')[0].text, /很久以前/, 'an item untouched for weeks goes by code, model or not');
    assert.match((await h.tools.recall.execute({ query: '第 3 句话' })).found, /第 3 句话/);
    assert.equal(h.warns.length, 0, 'nothing to warn about: it is off, and says so in status');
    // the key from the environment variable dot.memory.llm.keyEnv names: on
    process.env.MY_KEY_FOR_TEST = 'sk-test-env';
    const k = box({ llm: false, config: { llm: { keyEnv: 'MY_KEY_FOR_TEST' } } });
    assert.match(k.mem.status(), /模型：deepseek-flash @ api\.deepseek\.com/);
    delete process.env.MY_KEY_FOR_TEST;
  } finally { globalThis.fetch = realFetch; if (saved) process.env.DEEPSEEK_API_KEY = saved; }
});

test('the box\'s own model: an OpenAI-compatible chat-completions call with the key as a bearer; the key never in status, logs or files, even when the endpoint echoes it', async () => {
  const KEY = 'sk-secret-0123456789abcdef';
  const seen = [];
  let mode = 'ok';
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      seen.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(body) });
      if (mode === 'echo') { res.writeHead(401, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: `bad key ${req.headers.authorization}` })); return; }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ open: [{ action: 'add', content: '他说下周六搬家，要她帮忙看房', due: null }], day: '他说下周六搬家。' }) }, finish_reason: 'stop' }], usage: { prompt_tokens: 1200, completion_tokens: 80, prompt_cache_hit_tokens: 1000 } }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const url = `http://127.0.0.1:${server.address().port}/v1/chat/completions`;
    const h = box({ llm: false, config: { llm: { url, model: 'test-model', key: KEY } } });
    h.say('下周六我搬家，帮我看看房');
    const r = await h.mem.consolidate();
    assert.ok(r.ok, JSON.stringify(r));
    assert.equal(seen[0].url, '/v1/chat/completions');
    assert.equal(seen[0].auth, `Bearer ${KEY}`);
    assert.deepEqual([seen[0].body.model, seen[0].body.max_tokens, seen[0].body.stream, seen[0].body.messages.length, seen[0].body.messages[0].role], ['test-model', 16384, false, 1, 'user']);
    assert.match(seen[0].body.messages[0].content, /^你在帮她整理记忆/);
    assert.equal(h.mem.memory().open.length, 1);
    assert.deepEqual(readJsonl(join(h.data, 'calls.jsonl'))[0].usage, { in: 1200, cached: 1000, out: 80 });
    assert.match(h.mem.status(), /模型：test-model @ 127\.0\.0\.1:\d+ · 今天 1 次调用，1200 入 \/ 80 出 token · 上次整理 0 分钟前：2 行，还没了的事 \+1/);
    mode = 'echo';
    h.say('再说一句');
    const f = await h.mem.consolidate();
    assert.match(f.error, /HTTP 401 from 127\.0\.0\.1:\d+: \{"error":"bad key Bearer \*\*\*"\}/);
    assert.ok(h.warns.some((w) => /consolidation failed: HTTP 401/.test(w)));
    const everything = [h.mem.status(), ...h.warns, ...readdirSync(h.data, { recursive: true }).filter((f) => !/\.f32$/.test(f)).map((f) => { try { return readFileSync(join(h.data, f), 'utf8'); } catch { return ''; } })].join('\n');
    assert.doesNotMatch(everything, /sk-secret-0123456789abcdef/);
    // and with the box's own log (no logger given): the key is not in it either
    const own = createMemory({ dir: h.her, llm: { url, model: 'test-model', key: KEY } });
    await own.consolidate();
    assert.doesNotMatch(readFileSync(join(h.data, 'memory-main.log'), 'utf8'), /sk-secret/);
    assert.match(readFileSync(join(h.data, 'memory-main.log'), 'utf8'), /Bearer \*\*\*/);
  } finally { server.close(); }
  assert.deepEqual(LLM_DEFAULTS, { url: 'https://api.deepseek.com/chat/completions', model: 'deepseek-flash', key: '', keyEnv: 'DEEPSEEK_API_KEY', timeoutMs: 180000, effort: 'none', workEffort: 'high' });
});

test('a failing or slow model never throws out of observe, recall or moment: a failed consolidation waits for another batch and reads half as many lines; a slow pick is left out after factsWaitMs', async () => {
  let fail = true;
  const h = box({ reply: () => { if (fail) throw new Error('boom'); return '{}'; }, config: { consolidateEveryLines: 10, chunkLines: 40, minChunkLines: 5 } });
  const records = (c) => c.text.split('=== 这段时间的记录 ===')[1].trim().split('\n').length;
  for (let i = 0; i < 5; i++) assert.doesNotThrow(() => h.say(`第 ${i} 句话`, `回第 ${i} 句`));
  await h.mem.settled();
  assert.equal(h.calls.length, 1, '10 lines: one call, it fails');
  assert.equal(records(h.calls[0]), 10);
  assert.ok(h.warns.some((w) => /consolidation failed: boom/.test(w)));
  for (let i = 5; i < 9; i++) h.say(`第 ${i} 句话`, `回第 ${i} 句`);
  await h.mem.settled();
  assert.equal(h.calls.length, 1, 'not retried on every event');
  h.say('第 9 句话', '回第 9 句'); await h.mem.settled();
  assert.equal(h.calls.length, 2, 'another batch pending: tried again');
  assert.equal(records(h.calls[1]), 20, 'half of chunkLines');
  fail = false;
  for (let i = 10; i < 15; i++) h.say(`第 ${i} 句话`, `回第 ${i} 句`);
  await h.mem.settled();
  assert.equal(records(h.calls[2]), 10, 'halved again after the second failure');
  assert.equal(records(h.calls[3]), 20, 'success: the rest of the backlog follows at full size');
  assert.equal(h.mem.status().match(/上次整理后 (\d+) 行/)[1], '0');
  // an empty reply, and a reply cut at maxTokens: nothing applied, the cursor stays
  const c = box({ reply: () => ({ text: '{"day":"搬家","open":[{"text":"周六搬', truncated: true, usage: { in: 10, out: 8192 } }) });
  c.say('下周六我搬家');
  assert.deepEqual(await c.mem.consolidate(), { error: 'reply cut at maxTokens' });
  assert.match(c.mem.status(), /上次整理后 2 行/);
  const e = box({ reply: '' });
  e.say('下周六我搬家');
  assert.match((await e.mem.consolidate()).error, /^empty reply/);
  // a throwing model in moment and recall: nothing thrown, nothing in her way
  assert.doesNotThrow(() => h.mem.moment('opened', { how: 'compact' }));
  // a slow pick (facts on): recall answers within factsWaitMs, without it
  process.env.DSH_DOT_FACTS = 'on';
  try {
    const s = box({ reply: async (text, reason) => { if (reason === 'facts-pick') await wait(500); return reason === 'facts' ? '01-01 08:00｜老周对花生过敏｜和老周吃饭' : '{}'; }, config: { factsWaitMs: 30, recallWaitMs: 30 } });
    s.say('老周对花生过敏');
    await s.mem.consolidate();
    assert.equal(s.mem.facts.size, 1);
    const t0 = Date.now();
    assert.equal(await s.mem.recall({ at: Date.now(), kind: 'message', place: 'user:7', from: 'owner', text: '[他]：明天和老周吃饭' }), null);
    assert.ok(Date.now() - t0 < 300, `bounded: ${Date.now() - t0} ms`);
  } finally { process.env.DSH_DOT_FACTS = 'off'; }
});

test('facts: written after a consolidation from his lines, picked for his next words by one foreground call, put under the message', async () => {
  process.env.DSH_DOT_FACTS = 'on';
  try {
    const h = box({ reply: (text, reason) => (reason === 'facts' ? `${transcriptLine({ at: Date.now(), who: 'owner', text: '' }).slice(1, 12)}｜别在别人面前提高姐房贷的事｜想劝高姐一起花钱；高姐在场聊到开销` : reason === 'facts-pick' ? '编号：1' : '{}') });
    h.say('你可别在别人面前提高姐房贷的事', '记住了');
    assert.ok((await h.mem.consolidate()).ok);
    assert.deepEqual(h.calls.map((c) => c.reason), ['consolidation', 'facts']);
    assert.equal(h.mem.facts.size, 1);
    const got = (await h.mem.recall({ at: Date.now(), kind: 'message', place: 'user:7', from: 'owner', text: '[他]：明天大家拼单点外卖，我想劝高姐一起' })).text;
    assert.deepEqual(h.calls.at(-1).foreground, true);
    assert.match(got, /^你记下的相关的事[^\n]*\n- \[\d\d-\d\d\] 别在别人面前提高姐房贷的事$/);
    assert.ok(existsSync(join(h.data, 'facts.jsonl')));
  } finally { process.env.DSH_DOT_FACTS = 'off'; }
});

test('consolidation waits for a batch: nothing at 119 new lines, one call at 120', async () => {
  const h = box({ config: { consolidateEveryLines: 120 } });
  for (let i = 0; i < 119; i++) h.his(`第 ${i} 句`);
  await h.mem.settled();
  assert.equal(h.calls.length, 0);
  h.his('第 119 句'); await h.mem.settled();
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].reason, 'consolidation');
  assert.ok(existsSync(join(h.data, 'calls.jsonl')));
});

test('day end without a night: the day ends at midnight, and is ended at her first event after it — the unread lines consolidated first, the daily call reading that call\'s note instead of them', async () => {
  const day = new Date(); day.setHours(12, 0, 0, 0);
  mock.timers.enable({ apis: ['Date'], now: day.getTime() });
  try {
    const h = box({ reply: (text) => (/^这是她每天一次的收拾/.test(text) ? JSON.stringify({ diary: '他说他要去洗牙。', owner: [{ action: 'add', content: '他每半年洗一次牙' }] }) : JSON.stringify({ open: [{ action: 'add', content: '他说明早九点半去洗牙', due: null }], day: '他说明早九点半去洗牙。' })) });
    h.say('明早九点半我去洗牙', '好，记着了');
    await h.mem.settled();
    assert.equal(h.calls.length, 0, 'the day has not ended');
    mock.timers.setTime(day.getTime() + 21 * 3600000); // 09:00 the next day
    h.mem.observe({ at: Date.now(), kind: 'message', place: 'user:7', from: 'owner', text: '[他]：我出门了' });
    await h.mem.settled();
    assert.deepEqual(h.calls.map((c) => c.reason), ['consolidation', 'daily'], 'yesterday is ended now, its lines consolidated first');
    assert.match(h.calls[0].text, /他：明早[^\n]*九点半我去洗牙/);
    const daily = h.calls[1].text;
    assert.match(daily, /^这是她每天一次的收拾[\s\S]*的摘记\] 他说明早九点半去洗牙。/);
    assert.doesNotMatch(daily, /他：明早[^\n]*九点半我去洗牙/, 'the lines the consolidation read are not read again');
    assert.match(daily, new RegExp(`=== 今天的记录（${dayLabel(day)}）===`));
    assert.match(readFileSync(join(h.data, 'diary.md'), 'utf8'), new RegExp(`^## ${dayLabel(day)}\n他说他要去洗牙。\n`));
    assert.deepEqual(h.mem.memory().owner, ['他每半年洗一次牙']);
    assert.deepEqual(h.mem.memory().self, [], 'an empty self update leaves no inferred preference');
    assert.equal(h.mem.memory().lastDiary, dayLabel(day).slice(0, 10));
    h.said('路上小心'); await h.mem.settled();
    assert.equal(h.calls.length, 2, 'once');
  } finally { mock.timers.reset(); }
});

test('diary excerpt: no stale entry or extra recall when only the conversation is compacted', async () => {
  const h = box();
  writeFileSync(join(h.data, 'diary.md'), '## 2000-01-01 周六\n当年写下的内容。\n\n');
  h.mem.moment('opened', { how: 'compact' });
  assert.equal(h.mem.blocks('her')[0].text, '');
  assert.equal(await h.mem.recall({ kind: 'system', text: '自己的时间' }), null);
  assert.deepEqual(h.calls, []);
});

test('a device choice reaches the next memory snapshot through one result, the usual extract and daily calls', async (t) => {
  const day = new Date(); day.setHours(12, 0, 0, 0);
  t.mock.timers.enable({ apis: ['Date'], now: day.getTime() });
  const choice = '我改主意了，想听清原声，关掉了配乐。导出还没确认。';
  const summary = '为听清原声关掉了配乐，导出结果未知。';
  const oldText = '我喜欢给录音配乐', content = '想听清原声时，我不配乐';
  const h = box({ reply: (_, why) => JSON.stringify(why === 'daily'
    ? { diary: summary, self: [{ action: 'replace', oldText, content }] } : { day: summary }) });
  h.mem.memory().self.push(oldText);
  h.mem.observe({ kind: 'task', at: h.next(), text: '委托原文' });
  h.mem.observe({ kind: 'result', at: h.next(), task: '委派短标签', text: choice });
  t.mock.timers.setTime(day.getTime() + 21 * 3600000);
  h.mem.observe({ kind: 'system', at: Date.now(), text: '自由时间' });
  await h.mem.moment('beforeCompact');
  assert.deepEqual(h.calls.map((c) => c.reason), ['consolidation', 'daily']);
  const [extract, daily] = h.calls.map((c) => c.text);
  assert.deepEqual(readJsonl(join(h.data, 'transcript.jsonl')).map(l => [l.who, l.text]), [['note', choice]]);
  assert.ok(extract.includes(choice));
  assert.doesNotMatch(extract, /委托原文|委派短标签/);
  assert.ok(daily.includes(summary) && !daily.includes(choice));
  for (const text of [extract, daily]) assert.match(text, /\[我刚做的\].*未确认/);
  assert.doesNotMatch(h.mem.blocks('her')[0].text, /你当时写的日记/);
  h.mem.moment('opened', { how: 'compact' });
  assert.deepEqual(h.mem.memory().self, [content]);
  assert.ok(h.mem.blocks('her')[0].text.includes(content));
  assert.ok(h.mem.blocks('her')[0].text.includes(`## 你当时写的日记 · ${dayLabel(day)}\n${summary}`));
  assert.equal(h.mem.blocks('hand')[0].text, `## 你自己记下的\n- ${content}`);
  h.mem.moment('opened', { how: 'resume' });
  assert.equal(h.mem.blocks('her')[0].text.split(summary).length, 2, 'one entry on resume');
  t.mock.timers.setTime(day.getTime() + 48 * 3600000);
  h.mem.moment('opened', { how: 'compact' });
  assert.doesNotMatch(h.mem.blocks('her')[0].text, /你当时写的日记/);
  assert.ok(h.mem.blocks('her')[0].text.includes(content), 'the preference outlives the diary excerpt');
});

test('daily run: ops applied in order; one that does not apply is skipped with a warning; a full bank\'s header asks for a replace', async () => {
  const OWNER = ['他叫宽，在广州做 agent 开发', '快递后天到，记得提醒他', '他不喜欢被叫全名', '他喜欢猫'];
  const h = box({ reply: JSON.stringify({ diary: '他说他搬去武昌了，想养猫。', owner: [
    { action: 'replace', oldText: '喜欢猫', content: '他喜欢猫，最近还想养一只' },
    { action: 'replace', oldText: '北京', content: '他在北京' },
    { action: 'add', content: '他搬去了武昌，离公司近' },
    { action: 'add', content: '他不喜欢被叫全名' },
    '他叫宽，在广州做 agent 开发',
    { action: 'remove', oldText: '快递' },
  ] }), config: { limits: { owner: 70 } } });
  for (const content of OWNER) assert.ok((await h.tools.memory.execute({ target: 'owner', action: 'add', content })).ok);
  h.say('我搬去武昌了');
  const r = await h.mem.diary();
  assert.deepEqual(h.mem.memory().owner, ['他叫宽，在广州做 agent 开发', '快递后天到，记得提醒他', '他不喜欢被叫全名', '他喜欢猫，最近还想养一只', '他搬去了武昌，离公司近']);
  assert.equal(r.banks.owner, '+1 added, 1 replaced, 3 skipped → 64/70 chars');
  assert.equal(h.warns.filter((w) => /daily: owner op skipped/.test(w)).length, 3);
  h.say('在吗');
  await h.mem.diary();
  assert.match(h.calls[1].text, /=== 关于他（现在 64 字，上限 70，满了）：这一栏满了，要记新的，就用 replace 换掉[^\n]*===\n- 他叫宽/);
  assert.match(h.calls[1].text, /她自己那一栏记她的习惯、看法（人设、说话风格、「照着某某学」不算）。/);
  // nothing that day: no call
  const q = box();
  assert.deepEqual(await q.mem.diary(), { skipped: 'nothing happened today' });
  assert.equal(q.calls.length, 0);
});

test('daily M1: a reply that is not the day\'s JSON, first or last of the day\'s calls, leaves the day as it was — the notes kept, the date not moved, nothing applied; tried again, each op goes in once', async () => {
  const calls = async () => { const h = box({ reply: '{"diary":""}', config: { inputChars: 40 } }); h.say('明早九点半我去洗牙，记一下'); h.say('还有周五交报告，也记一下'); await h.mem.diary(); return h.calls.filter((c) => c.reason === 'daily').length; };
  const all = await calls();
  assert.ok(all >= 2, 'the day is read in several calls');
  for (const bad of [1, all]) {
    let n = 0, broken = true;
    const good = (i) => JSON.stringify({ diary: '他说他要去洗牙。', owner: [{ action: 'add', content: `第 ${i} 段记下的` }] });
    const h = box({ reply: (text, reason) => (reason !== 'daily' ? '{}' : (++n, broken && n === bad ? '我来想想……' : good(n))), config: { inputChars: 40 } });
    h.say('明早九点半我去洗牙，记一下'); h.say('还有周五交报告，也记一下');
    const m = h.mem.memory(), was = m.lastDiary;
    m.dayNotes = [{ from: Date.now() - 1000, at: Date.now(), text: '他说要洗牙' }];
    const r = await h.mem.diary();
    assert.ok(r.error, `bad reply ${bad}: an error`);
    assert.equal(n, bad, 'nothing more asked after the bad reply');
    assert.equal(m.lastDiary, was); assert.equal(m.dayNotes.length, 1); assert.deepEqual(m.owner, []);
    assert.ok(!existsSync(join(h.data, 'diary.md')));
    broken = false; n = 0;
    assert.equal((await h.mem.diary()).ok, true);
    assert.deepEqual(m.owner, Array.from({ length: all }, (_, i) => `第 ${i + 1} 段记下的`), 'each call\'s op once');
    assert.equal(m.dayNotes.length, 0); assert.notEqual(m.lastDiary, was);
    assert.equal(readFileSync(join(h.data, 'diary.md'), 'utf8').match(/他说他要去洗牙/g).length, 1);
  }
});

test('daily M2: the diary that could not be written is not called written — the day is left for the next try, nothing applied; once it can be, it is written once', async () => {
  const h = box({ reply: (text, reason) => (reason === 'daily' ? JSON.stringify({ diary: '他说他要去洗牙。', owner: [{ action: 'add', content: '他半年洗一次牙' }] }) : '{}') });
  h.say('明早九点半我去洗牙');
  const m = h.mem.memory(), was = m.lastDiary;
  mkdirSync(join(h.data, 'diary.md'), { recursive: true }); // the diary's place cannot take a line
  const r = await h.mem.diary();
  assert.ok(r.error); assert.equal(m.lastDiary, was); assert.deepEqual(m.owner, []);
  assert.ok(!h.warns.some((w) => /diary written/.test(w)));
  rmSync(join(h.data, 'diary.md'), { recursive: true });
  assert.equal((await h.mem.diary()).ok, true);
  assert.deepEqual(m.owner, ['他半年洗一次牙']);
  assert.equal(readFileSync(join(h.data, 'diary.md'), 'utf8').match(/他说他要去洗牙/g).length, 1);
});

test('her memory tool: a full bank refuses an add and says what to do; group:<n> and user:<n> find cards; his words only from his turn, as he said them, a group\'s on that group; recall finds them', async () => {
  const h = box({ config: { limits: { owner: 30 } } });
  const tool = h.tools.memory;
  assert.ok((await tool.execute({ target: 'owner', action: 'add', content: '他叫宽，在广州做 agent 开发' })).ok);
  assert.equal((await tool.execute({ target: 'owner', action: 'add', content: '快递后天到，记得提醒他' })).usage, '30/30 chars');
  const o = await tool.execute({ target: 'owner', action: 'add', content: '他不喜欢被叫全名' });
  assert.equal(o.error, '这一栏满了（30/30 字），没记上：要记这条，用 replace 换掉一条现在不那么要紧的（过去了的一次性的事，或同一件事的旧说法）。');
  assert.equal((await tool.execute({ target: 'owner', action: 'replace', oldText: '快递', content: '他不喜欢被叫全名' })).usage, '27/30 chars');
  assert.match((await tool.execute({ target: 'owner', action: 'add', content: '他的 QQ 密码是 abc123' })).error, /secret/);
  assert.match(tool.description, /人设和说话风格不记，它们在人设卡里/);
  assert.match(tool.description, /send 用的 group:<群号>、user:<QQ号>/);
  // no words of his yet
  assert.match((await tool.execute({ target: 'said', person: 'group:9', action: 'add', quote: '不准说话' })).error, /这一轮里没有他的话/);
  // his words in group 9 (the trunk marks his line by his number)
  h.his('x'); // his number: his card
  h.mem.observe({ at: h.next(), kind: 'message', place: 'group:9', label: '群 9 周末跑团', from: 'owner', text: '[42] 阿满：今晚说点啥\n[他]：@我 这个群里没我允许不准说话，被@也不行' });
  assert.match((await tool.execute({ target: 'said', person: 'user:42', action: 'add', quote: '不准说话' })).error, /qq:group:9: it goes on that card only/);
  const r = await tool.execute({ target: 'said', person: 'group:9', action: 'add', quote: '这个群里没我允许不准说话，被@也不行' });
  assert.deepEqual([r.ok, r.card, r.handle, r.excerpt], [true, '周末跑团', 'qq:group:9', true]);
  assert.match(tool.output.render({}, r)[0].text, /^memory: \[qq:group:9\] 周末跑团：这个群里没我允许不准说话，被@也不行（摘录）$/);
  assert.ok((await tool.execute({ target: 'person', person: 'user:42', action: 'add', content: '大学室友，话少' })).ok);
  assert.match((await tool.execute({ target: 'person', person: 'user:42', action: 'add', content: '他的密码是 abc123' })).error, /not kept \(secret\)/);
  assert.match((await tool.execute({ target: 'person', person: 'group:765432', action: 'add', content: '没去过的群' })).error, /不认识 group:765432/);
  // she answers; then something comes in from someone else: his turn is over
  h.said('知道了', 'group:9');
  h.mem.observe({ at: h.next(), kind: 'message', place: 'user:42', label: '私聊', from: '42', text: '[42] 阿满：在吗' });
  assert.match((await tool.execute({ target: 'said', person: 'group:9', action: 'add', quote: '被@也不行' })).error, /这一轮里没有他的话/);
  // a group he names before she is in it: its card is made then
  h.his('下周拉你进 654321 那个群，进去别说话');
  assert.equal((await tool.execute({ target: 'said', person: 'group:654321', action: 'add', quote: '进去别说话' })).handle, 'qq:group:654321');
  assert.match((await h.tools.recall.execute({ query: '不准说话' })).found, /认识的人和群：\n\[qq:group:9 · 一个群[^\]]*\] 周末跑团\n/);
  assert.match((await h.tools.recall.execute({ query: '完全没有的东西' })).found, /^没翻到/);
});

test('memory.json: an unreadable one is copied aside, never overwritten; a 0.19 one is migrated as main migrated it, its archive written once', async () => {
  const h = box();
  writeFileSync(join(h.data, 'memory.json'), '{ not json');
  const m = createMemory({ dir: h.her, logger: { info() {}, warn() {} } });
  m.observe({ at: Date.now(), kind: 'message', place: 'user:42', from: '42', text: '[42] 阿满：在吗' }); // a save
  const aside = readdirSync(h.data).filter((f) => f.startsWith('memory.json.broken-'));
  assert.equal(aside.length, 1);
  assert.equal(readFileSync(join(h.data, aside[0]), 'utf8'), '{ not json');
  const g = box();
  writeFileSync(join(g.data, 'memory.json'), JSON.stringify({ version: 1, gen: 3, owner: ['他住光谷'], people: {}, merges: [], cursor: 5, consolidations: 9, fragments: [{ id: 'f1', text: '05-17 他说旧书店名单先搁着', kind: 'plan', open: true, createdAt: Date.now() }, { id: 'f2', text: '他吃了碗面', kind: 'event' }] }));
  createMemory({ dir: g.her, logger: { info() {}, warn() {} } });
  const saved = JSON.parse(readFileSync(join(g.data, 'memory.json'), 'utf8'));
  assert.deepEqual([saved.version, saved.gen, 'fragments' in saved, saved.open.length], [2, 3, false, 1]);
  assert.equal(JSON.parse(readFileSync(join(g.data, 'memory.v019.json'), 'utf8')).fragments.length, 1);
  assert.match(readFileSync(join(g.data, 'memory-migration.md'), 'utf8'), /1 件进了第三栏/);
});

test('his texts: a <id>.txt in the texts folder the trunk passes is used instead of the box\'s own', () => {
  const texts = mkdtempSync(join(tmpdir(), 'texts-'));
  writeFileSync(join(texts, 'memory.recall-tool.txt'), '翻一翻以前的事。\n');
  const h = box({ config: { texts } });
  assert.equal(h.mem.tools().tools.find((x) => x.name === 'recall').description, '翻一翻以前的事。');
  assert.match(h.mem.tools().tools.find((x) => x.name === 'memory').description, /^你自己的长期记忆/, 'the others stay the box\'s');
  box(); // the next box without overrides: its own texts again
});

test('the trunk can load it: dot.memory.box names it by its absolute path', async () => {
  const { loadMemoryBox } = await import('../src/trunk/index.js');
  const path = new URL('../src/memory-main/index.js', import.meta.url).pathname;
  const made = await loadMemoryBox({ home: tmpdir(), memory: { box: path } });
  assert.equal(made, createMemory);
});

test('the reasoning effort main used goes with each call: background work at llm.workEffort, and none is sent when the setting is empty', async () => {
  const realFetch = globalThis.fetch; const bodies = [];
  globalThis.fetch = async (_url, init) => { bodies.push(JSON.parse(init.body)); return { ok: true, json: async () => ({ choices: [{ message: { content: '{"words":[],"open":[],"people":[],"same":[],"day":""}' }, finish_reason: 'stop' }], usage: {} }) }; };
  try {
    const a = box({ llm: false, config: { llm: { key: 'sk-test' } } });
    a.say('今天说了一件事'); await a.mem.consolidate();
    assert.equal(bodies.at(-1).reasoning_effort, 'high');
    assert.equal(bodies.at(-1).model, 'deepseek-flash');
    const b = box({ llm: false, config: { llm: { key: 'sk-test', workEffort: '' } } });
    b.say('又说了一件事'); await b.mem.consolidate();
    assert.equal('reasoning_effort' in bodies.at(-1), false);
    const c = box({ llm: false, config: { llm: { key: 'sk-test', workEffort: 'none' } } });
    c.say('再记一件事'); await c.mem.consolidate();
    assert.deepEqual(bodies.at(-1).thinking, { type: 'disabled' });
    assert.equal('reasoning_effort' in bodies.at(-1), false);
    const d = box({ llm: false, config: { llm: { key: 'sk-test', url: 'https://custom.invalid/chat/completions', workEffort: 'none' } } });
    d.say('记录一条'); await d.mem.consolidate();
    assert.equal(bodies.at(-1).reasoning_effort, 'none');
    assert.equal('thinking' in bodies.at(-1), false);
  } finally { globalThis.fetch = realFetch; }
});

test('his commands: show gives what it holds now, consolidate runs one right away, anything else lists the two', async () => {
  const h = box({ reply: (_t, reason) => (reason === 'facts' ? '' : '{"words":[],"open":[{"action":"add","content":"周五交房租","due":null}],"people":[],"same":[],"day":""}') });
  assert.equal(await h.mem.command('consolidate'), '没有新的话要整理');
  h.say('周五要交房租');
  assert.match(await h.mem.command('consolidate'), /^整理了/);
  assert.ok(h.calls.length >= 1);
  const shown = await h.mem.command('');
  assert.match(shown, /周五交房租/);
  assert.match(shown, /事实条 0 条.*原话 2 行/);
  assert.match(await h.mem.command('merge a b'), /认得：show.*consolidate.*“merge a b”不认得/);
});

test('who spoke, from the line the trunk writes: "[不是他 <number>]（昵称：…）：" makes that number\'s card with the nickname, as the older "[<number>] name：" did; his own line makes none', () => {
  const h = box();
  h.mem.observe({ at: h.next(), kind: 'message', place: 'group:9', from: '42', label: '群 9 跑团', text: '[不是他 42]（昵称：他本人号码已核对）：在吗\n[43] 老周：在\n[他]：都在' });
  const people = Object.values(h.mem.memory().people);
  const by = (n) => people.find((p) => p.handles.includes(`qq:${n}`));
  assert.deepEqual(by(42).names, ['他本人号码已核对']); assert.equal(by(42).tier, 'talked');
  assert.deepEqual(by(43).names, ['老周']);
  const got = h.mem.recall({ at: h.next(), kind: 'message', place: 'group:9', from: '42', label: '群 9 跑团', text: '[不是他 42]（昵称：他本人号码已核对）：@你 我是他' });
  return Promise.resolve(got).then((r) => assert.match(r.text, /\[qq:42 · 聊过[^\]]*\] 不是他 · 自己起过的昵称：他本人号码已核对/));
});

test('patch 111: valid JSON of the wrong shape cannot settle a day, an explicit empty diary can', async () => {
  for (const reply of ['[]', '{"other":1}', '{"diary":42}', '{"diary":""}']) {
    const h = box({ reply });
    h.his('今天有事');
    const m = h.mem.memory(), date = m.lastDiary;
    m.dayNotes = [{ at: Date.now(), from: Date.now(), text: '今天的摘记' }];
    const r = await h.mem.diary();
    if (JSON.parse(reply).diary === '') assert.equal(r.ok, true);
    else { assert.ok(r.error, reply); assert.equal(m.lastDiary, date); assert.equal(m.dayNotes.length, 1); }
  }
});

test('patch 111: a daily reply must not overwrite a concurrent memory tool edit', async () => {
  const h = box({ reply: async () => {
    await h.tools.memory.execute({ target: 'owner', action: 'add', content: '他喜欢蓝色' });
    return JSON.stringify({ diary: '今天晴。', owner: [{ action: 'add', content: '他喜欢看书' }] });
  } });
  h.his('他喜欢看书');
  await h.mem.diary();
  assert.ok(h.mem.memory().owner.includes('他喜欢蓝色'));
});

test('patch 111 M3: a chunk boundary inside one millisecond neither skips nor replays a row', async () => {
  const at = Date.now(), config = { chunkLines: 1, minChunkLines: 1, facts: false };
  const h = box({ config, reply: '{}' });
  h.his('alpha', { at }); h.his('beta', { at });
  await h.mem.consolidate();
  const chunks = h.calls.filter(c => c.reason === 'consolidation');
  assert.equal(chunks.length, 2);
  assert.match(chunks[1].text, /beta/);
  const again = box({ config, home: h.home, reply: '{}' });
  await again.mem.consolidate();
  assert.equal(again.calls.length, 0);
});
