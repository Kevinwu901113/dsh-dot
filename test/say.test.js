// dsh-dot/say: what she says is written by a call that is only her card, and leaves by one way.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSay, parseSaid, quietSinceOf, sayInput, sayNow } from '../src/dot/say.js';

test('say: what the call wrote is what goes out — lines, stickers she has, faces, or nothing', () => {
  const has = (id) => id === '31d44003ce';
  assert.deepEqual(parseSaid('醒啦\n\n我在呢'), { lines: ['醒啦', '我在呢'], images: [], silent: false });
  assert.deepEqual(parseSaid('[不回]'), { lines: [], images: [], silent: true });
  assert.deepEqual(parseSaid('好\n[不回]').lines, ['好'], 'beside a line it is nothing');
  assert.deepEqual(parseSaid('你看看这个\n[表情包 sticker:31d44003ce 开心猫]', { has }), { lines: ['你看看这个'], images: ['sticker:31d44003ce'], silent: false });
  assert.deepEqual(parseSaid('[表情包 sticker:deadbeef00]', { has }), { lines: [], images: [], silent: false, unknown: ['deadbeef00'] }, 'a sticker she does not have is not sent (and is named, for the record)');
  assert.deepEqual(parseSaid('停了 [表情包 sticker:31d44003ce]\n[face:178]', { has }), { lines: ['停了'], images: ['sticker:31d44003ce', 'face:178'], silent: false }, 'a marker inside a line is taken out of it');
  assert.deepEqual(parseSaid('[表情包 [sticker:31d44003cece 开心猫]\n都停啦', { has }).lines, ['都停啦'], 'a marker gone wrong is not said');
  assert.deepEqual(parseSaid('住这儿的人路过\n[表情包 sticker:31d44003ce]\n[face:14]', { has, pictures: false }), { lines: ['住这儿的人路过'], images: [], silent: false }, 'a place that takes words only');
});

test('say: the one message the call is given — her stickers first, the conversation as it went, what is in her hands, what she knows', () => {
  const text = sayInput({ dialogue: [{ who: 'owner', text: '开机' }, { who: 'her', text: '醒啦\n我在呢' }, { who: 'owner', text: '在干嘛呀' }], stickers: [{ id: '31d44003ce', note: '开心猫' }], facts: ['你手上没有在做的事，这一轮也没有开始做任何事'], about: '刚把余额提醒脚本写好了' });
  assert.match(text, /^（你的表情包夹里现在有：sticker:31d44003ce 开心猫。要发就单独一行写 \[表情包 sticker:编号\]。QQ 小表情单独一行写 \[face:编号\]：14 微笑[^\n]*）\n\n（你和他在 QQ 上刚才的对话，最后一句是他刚发的）\n他：开机\n你：醒啦 \/ 我在呢\n他：在干嘛呀\n\n（你手上没有在做的事，这一轮也没有开始做任何事）\n（你想表达的意思，不是原话：刚把余额提醒脚本写好了）\n（下面写你这次发给他的消息，照你平时跟他说话的样子。[^\n]*不想回就只写 \[不回\]。）$/);
  assert.match(sayInput({ stickers: [], facts: ['x'] }), /^（你的表情包夹现在是空的。/);
  assert.doesNotMatch(sayInput({ dialogue: [{ who: 'owner', text: '好' }], stickers: [], facts: ['x'] }), /你想表达的意思/, 'nothing to tell: no such line');
  assert.match(sayInput({ dialogue: [{ who: 'owner', text: '好' }], stickers: [], facts: ['x'], unprompted: true }), /（你和他在 QQ 上最近的对话）[\s\S]*（他这会儿没说话，是你有事要告诉他。/);
  const typed = sayInput({ about: '想说自己就住在 DSH 里', where: '小黑盒一条帖子的评论框，所有人都看得到' });
  assert.equal(typed, '（你想表达的意思，不是原话：想说自己就住在 DSH 里）\n（小黑盒一条帖子的评论框，所有人都看得到。这里发不了表情包。下面只写要打上去的原话；不想写就只写 [不回]。）');
});

function harness({ replies = [], unread = () => false, checks = /综上所述/ } = {}) {
  const calls = [], sent = [], audits = [];
  const say = createSay({
    card: () => '# 你是 小点\n话不多。',
    call: async (o) => { calls.push(o); return replies.shift() ?? ''; },
    recent: () => [{ who: 'owner', text: '在吗' }],
    stickers: () => [{ id: '31d44003ce', note: '开心猫' }],
    check: (text) => ({ lines: String(text).split('\n').map((l) => l.replace(/（[^）]*）/g, '').trim()).filter(Boolean), hits: checks.test(text) ? ['综上所述'] : [] }),
    unread, send: async (m) => { sent.push(m); return { said: m.text.split('\n').filter(Boolean), images: m.images }; },
    audit: (event, data) => audits.push({ event, ...data }),
  });
  return { say, calls, sent, audits };
}

test('say: the call is her card and nothing else; what it writes is sent, checked once on the way', async () => {
  const h = harness({ replies: ['在的\n[表情包 sticker:31d44003ce]'] });
  const r = await h.say.speak({ about: '', facts: ['你手上没有在做的事，这一轮也没有开始做任何事'] });
  assert.deepEqual(h.calls.map((c) => c.system), ['# 你是 小点\n话不多。'], 'the system prompt is the card, whole and alone');
  assert.match(h.calls[0].text, /他：在吗\n\n（现在 \d{4}-\d\d-\d\d \d\d:\d\d 星期. \S+）\n（你手上没有在做的事，这一轮也没有开始做任何事）/, 'the clock comes with the facts, as code tells it');
  assert.deepEqual(h.sent, [{ to: 'owner', text: '在的', images: ['sticker:31d44003ce'] }]);
  assert.deepEqual(r, { status: 'said', said: ['在的'], images: ['sticker:31d44003ce'] });
  // a line the check catches is written once more; the second goes as it is, with what the check takes out taken out
  const again = harness({ replies: ['综上所述，在的', '（探头）综上所述 在'] });
  await again.say.speak();
  assert.equal(again.calls.length, 2);
  assert.deepEqual(again.sent[0].text, '综上所述 在');
  assert.ok(again.audits.some((e) => e.event === 'say-rewritten'));
  // pictures her thinking asked for go with her words; [不回] is the whole of it: they do not go alone
  const pic = harness({ replies: ['看这个', '[不回]'] });
  assert.equal((await pic.say.speak({ images: ['phone:screen'] })).status, 'said');
  assert.deepEqual(pic.sent, [{ to: 'owner', text: '看这个', images: ['phone:screen'] }]);
  assert.deepEqual(await pic.say.speak({ to: 'group:1', images: ['phone:screen', 'https://example.com/a.png'] }), { status: 'silent' });
  assert.equal(pic.sent.length, 1, 'nothing went out, the pictures neither');
  assert.deepEqual(pic.audits.find((e) => e.event === 'say-silent'), { event: 'say-silent', to: 'group:1', images: 2 });
});

test('say to someone else: the clock and the stickers as for him, his words about them each a fact, the end says to whom; nothing of the chat with him; again is written anew once his words there changed', async () => {
  const now = new Date(2026, 10, 30, 15, 0).getTime();
  const h = harness({ replies: ['[不回]'] });
  const r = await h.say.speak({ to: 'group:123456', target: '群「周末跑团」（群号 123456）', facts: ['你对周末跑团的印象：跑步的群'], said: ['这个群里没我允许\n不准说话，被@也不行'], context: '有人 @ 你问明天几点集合' });
  assert.deepEqual(r, { status: 'silent' });
  const text = h.calls[0].text;
  assert.match(text, /^（你的表情包夹里现在有：sticker:31d44003ce 开心猫/);
  assert.doesNotMatch(text, /他：在吗|你和他在 QQ 上/, 'nothing of the chat with him');
  assert.match(text, /\n（现在 \d{4}-\d\d-\d\d \d\d:\d\d 星期. \S+）\n（你对周末跑团的印象：跑步的群）\n（有人 @ 你问明天几点集合）\n（他交代过这里：这个群里没我允许 \/ 不准说话，被@也不行）\n（这次是说给群「周末跑团」（群号 123456），不是说给他。[^\n]*不想说就只写 \[不回\]。）$/);
  // for him: as before (no target, no said)
  assert.equal(sayInput({ dialogue: [{ who: 'owner', text: '好' }], stickers: [], facts: ['x'], now }), sayInput({ dialogue: [{ who: 'owner', text: '好' }], stickers: [], facts: ['x'], said: [], target: '', now }));
  // again: as it was written — unless what he said there changed since
  const calls = [];
  let down = true;
  const say = createSay({ card: () => '# 卡', call: async (o) => { calls.push(o); return `好的 ${calls.length}`; }, recent: () => [], stickers: () => [], check: (t) => ({ lines: [t], hits: [] }), audit: () => {},
    send: async (m) => { if (down) throw new Error('网络连接异常'); return { said: [m.text] }; } });
  assert.equal((await say.speak({ to: 'group:9', target: '群 9', said: ['别说话'] })).status, 'failed');
  down = false;
  assert.deepEqual((await say.speak({ to: 'group:9', target: '群 9', said: ['别说话'], again: true })).said, ['好的 1'], 'the same words: sent as they were');
  down = true;
  assert.equal((await say.speak({ to: 'group:9', target: '群 9', said: ['别说话'] })).status, 'failed');
  down = false;
  const re = await say.speak({ to: 'group:9', target: '群 9', said: ['别说话', '有人问可以回'], again: true });
  assert.deepEqual(re.said, ['好的 3'], 'his words there changed: written anew');
  assert.match(calls[2].text, /他交代过这里：有人问可以回/);
});

test('say: silence is hers to choose; his unread words come first — before it is written, and once more after', async () => {
  const quiet = harness({ replies: ['[不回]'] });
  assert.deepEqual(await quiet.say.speak(), { status: 'silent' });
  assert.equal(quiet.sent.length, 0);
  const held = harness({ replies: ['好'], unread: () => true });
  assert.deepEqual(await held.say.speak(), { status: 'held' });
  assert.equal(held.calls.length, 0, 'nothing is written while he has said something she has not read');
  let spoke = false;
  const late = harness({ replies: ['好'], unread: () => spoke });
  late.calls.push = function (o) { spoke = true; return Array.prototype.push.call(this, o); }; // he speaks while it is being written
  assert.deepEqual(await late.say.speak(), { status: 'held' });
  assert.equal(late.sent.length, 0, 'what was written for the moment before is not sent');
  assert.equal((await harness({ replies: ['好'], unread: () => true }).say.speak({ to: 'group:1' })).status, 'held');
  // a failure is said as one, not as silence
  const broken = createSay({ card: () => '', call: async () => '好', recent: () => [], stickers: () => [], check: (t) => ({ lines: [t], hits: [] }), send: async () => ({}) });
  assert.deepEqual(await broken.speak(), { status: 'failed', why: 'no persona card' });
});

test('say: words for her hands to type are written the same way — the card, no pictures, nothing of the chat with him', async () => {
  const h = harness({ replies: ['住这儿的人路过\n[表情包 sticker:31d44003ce]'] });
  assert.equal(await h.say.compose({ about: '想说自己就住在 DSH 里', where: '小黑盒一条帖子的评论框' }), '住这儿的人路过');
  assert.doesNotMatch(h.calls[0].text, /表情包夹|他：在吗|你手上/);
  assert.equal(h.sent.length, 0, 'composed, not sent: her hands type it');
  assert.equal(await harness({ replies: ['[不回]'] }).say.compose({ about: 'x' }), '');
});

test('how much she says is hers: no count cuts it; lines she fences are one message, as written', async () => {
  const { parseSaid, tidy, WITHIN, unfold } = await import('../src/dot/say.js');
  const chat = tidy(parseSaid('一\n二\n三\n四\n五\n六（小声）'));
  assert.deepEqual(chat.lines, ['一', '二', '三', '四', '五', '六'], 'six lines of chat are six bubbles; a stage direction is not said');
  const report = tidy(parseSaid('查好了\n```\n分支  dev\n提交  269dc67 (HEAD)\n      37b8176\n\n      1fe8c5e\n```\n就这些'));
  assert.equal(report.lines.length, 3);
  assert.equal(unfold(report.lines[1]), '分支  dev\n提交  269dc67 (HEAD)\n      37b8176\n\n      1fe8c5e', 'the block keeps its lines, its spacing and its brackets');
  assert.ok(report.lines[1].includes(WITHIN) && !report.lines[1].includes('\n'));
  assert.deepEqual(tidy(parseSaid('```text\na\nb')).lines.map(unfold), ['a\nb'], 'a fence left open: what follows is the block');
});

test('a report from the book is said from its sentences, not from the conversation; a figure nobody gave it is written once more, then the sentences go as they are', async () => {
  const { reportInput, unfounded, createSay } = await import('../src/dot/say.js');
  const input = reportInput({ his: '把最近三条提交列给我', must: ['「看提交」做完了。结果：当前分支 dev'], may: ['460d2c7 The voice\n2d26055 Whether'], stickers: [] });
  assert.match(input, /（他刚说：把最近三条提交列给我）\n（把下面【】里的话[^\n]*\n（〔〕里是这件事的细节[^\n]*\n【「看提交」做完了。结果：当前分支 dev】\n〔460d2c7 The voice\n2d26055 Whether〕$/);
  assert.doesNotMatch(input, /刚才的对话/, 'the conversation is not given');
  assert.match(reportInput({ must: ['x'], unprompted: true }), /^（他这会儿没说话，是你有事要告诉他。）/);
  assert.deepEqual(unfounded(['等了 2 分钟，16:50 发的', '分支 dev，460d2c7'], '460d2c7 分支 dev'), ['2', '16:50']);
  assert.deepEqual(unfounded(['好了，在 dev 上'], '当前分支 dev'), []);
  const mk = (replies) => { const sent = [], audits = []; const say = createSay({ card: () => '# 卡', call: async () => replies.shift() ?? '好', recent: () => [{ who: 'owner', text: '以前的话' }], stickers: () => [], check: (t) => ({ lines: String(t).split('\n').filter(Boolean), hits: [] }), send: async (o) => { sent.push(o.text); return { said: o.text.split('\n') }; }, audit: (e, d) => audits.push([e, d]) }); return { say, sent, audits }; };
  const plan = { his: '发了吗', must: ['「发短信」这件事我去做了，现在还在做，还没有结果，有结果了告诉你。'] };
  const ok = mk(['去弄了\n有结果跟你说']);
  await ok.say.speak({ plan });
  assert.deepEqual(ok.sent, ['去弄了\n有结果跟你说']);
  const twice = mk(['发了，16:50 发的', '发了，等了 3 分钟没回']);
  await twice.say.speak({ plan });
  assert.deepEqual(twice.sent, ['「发短信」这件事我去做了，现在还在做，还没有结果，有结果了告诉你。'], 'what cannot be held to the book is not sent: the book\'s own sentence is');
  assert.deepEqual(twice.audits.filter(([e]) => e === 'say-unfounded' || e === 'say-plain').map(([e]) => e), ['say-unfounded', 'say-unfounded', 'say-plain']);
  // of a thing just begun: her line alone, knowing it is given and nothing has come back — or none at all
  const { leadInput } = await import('../src/dot/say.js');
  assert.match(leadInput({ his: '去看看', stickers: [] }), /（他刚说：去看看）\n（他要的这件事你已经交给自己的手去做了，刚开始，还没有任何东西回来/);
  assert.doesNotMatch(leadInput({ his: 'x', stickers: [] }), /刚才的对话|去弄了/);
  const lead = mk(['好，我这就去逛一圈，回来跟你讲讲']);
  await lead.say.speak({ plan: { ...plan, underway: true } });
  assert.deepEqual(lead.sent, ['好，我这就去逛一圈，回来跟你讲讲'], 'her line, and nothing put after it');
  assert.deepEqual(lead.audits.filter(([e]) => e === 'say-lead').map(([, d]) => d), [{ lines: 1 }]);
  const quiet = mk(['[不回]']);
  assert.equal((await quiet.say.speak({ plan: { ...plan, underway: true } })).status, 'silent');
  assert.deepEqual(quiet.sent, [], 'nothing to say now: nothing is sent — the end is told when it comes');
  const done = mk(['发完了，没回']);
  await done.say.speak({ plan: { his: '发了吗', must: ['「发短信」做完了。结果：发出去了，没回'] } });
  assert.deepEqual(done.sent, ['发完了，没回'], 'of a thing that is over, saying so is the report');
  const once = mk(['发了，16:50 发的', '去弄了']);
  await once.say.speak({ plan });
  assert.deepEqual(once.sent, ['去弄了']);
});

test('say: how she answered him before goes in as a look, found by his last words, from before what she is shown; late or failing, she speaks without it', async () => {
  const text = sayInput({ dialogue: [{ who: 'owner', text: '好困啊' }], stickers: [], facts: ['x'], past: [{ his: '困死了', her: '那就去睡 / 别硬撑' }, { his: '', her: '没他的不算' }] });
  assert.match(text, /（以前聊到差不多的事，你是这么回他的。只看你当时怎么说，不照抄[^\n]*\n他：困死了\n你：那就去睡 \/ 别硬撑）\n\n（你和他在 QQ 上刚才的对话/);
  assert.doesNotMatch(sayInput({ about: 'x', where: '评论框', past: [{ his: 'a', her: 'b' }] }), /以前聊到/, 'not for words typed somewhere else');
  const asked = [];
  const make = (past, extra = {}) => {
    const calls = [];
    const say = createSay({
      card: () => '# 你是 小点', call: async (o) => { calls.push(o); return '嗯'; },
      recent: () => [{ who: 'owner', text: '搬家', at: 100 }, { who: 'her', text: '搬去哪', at: 200 }, { who: 'owner', text: '好累啊今天', at: 300 }],
      stickers: () => [], check: (t) => ({ lines: [t], hits: [] }), send: async (m) => ({ said: [m.text] }), past, ...extra,
    });
    return { say, calls };
  };
  const a = make(async (q, o) => { asked.push([q, o.before]); return [{ his: '累', her: '那歇会儿' }]; });
  await a.say.speak({ facts: ['x'] });
  assert.deepEqual(asked, [['好累啊今天', 100]]);
  assert.match(a.calls[0].text, /他：累\n你：那歇会儿/);
  assert.equal(a.calls[0].system, '# 你是 小点', 'the card stays the whole system');
  const late = make(() => new Promise((r) => setTimeout(() => r([{ his: '累', her: '晚了' }]), 200)), { pastWaitMs: 20 });
  assert.equal((await late.say.speak({ facts: ['x'] })).status, 'said');
  assert.doesNotMatch(late.calls[0].text, /以前聊到/);
  const broken = make(async () => { throw new Error('index gone'); });
  assert.equal((await broken.say.speak({ facts: ['x'] })).status, 'said');
  assert.doesNotMatch(broken.calls[0].text, /以前聊到/);
  // a card that does not say how she talks gets the plugin's lines after it; one that does, nothing
  const styled = make(async () => [], { style: () => '## 怎么说话\n一两句' });
  await styled.say.speak({ facts: ['x'] });
  assert.equal(styled.calls[0].system, '# 你是 小点\n\n## 怎么说话\n一两句');
});

test('say: what did not go out is kept and told to her as it was written; sent again as it was on her word, with no new call', async () => {
  const calls = [];
  let down = true;
  const sent = [];
  const say = createSay({
    card: () => '# 你是 小点', call: async (o) => { calls.push(o); return '10 点了\n该准备简历了'; },
    recent: () => [], stickers: () => [], check: (t) => ({ lines: [t], hits: [] }),
    send: async (m) => { if (down) throw new Error('send private message failed: 网络连接异常!'); sent.push(m.text); return { said: m.text.split('\n') }; },
  });
  const r = await say.speak({ facts: ['x'], unprompted: true });
  assert.equal(r.status, 'failed');
  assert.deepEqual(r.unsent, ['10 点了', '该准备简历了']);
  assert.equal(calls.length, 1);
  down = false;
  const again = await say.speak({ again: true });
  assert.equal(again.status, 'said');
  assert.deepEqual(sent, ['10 点了\n该准备简历了']);
  assert.equal(calls.length, 1, 'no new call: the words as they were');
  assert.equal((await say.speak({ again: true })).status, 'failed', 'once sent, nothing is kept to send again');
});

test('say: the exchanges she looked at go down with the reply that went out', async () => {
  const used = [];
  const say = createSay({
    card: () => '# 你是 小点', call: async () => '嗯', recent: () => [{ who: 'owner', text: '好累啊今天', at: 100 }],
    stickers: () => [], check: (t) => ({ lines: [t], hits: [] }), send: async (m) => ({ said: [m.text] }),
    past: async () => [{ his: '累', her: '那歇会儿', at: 50 }], used: (o) => used.push(o),
  });
  await say.speak({ facts: ['x'] });
  assert.deepEqual(used, [{ said: ['嗯'], past: [{ his: '累', her: '那歇会儿', at: 50 }] }]);
});

test('say: her stickers as the call sees them — her name, what it shows, picked or whose; one not among hers goes on record', async () => {
  const { stickerLine } = await import('../src/dot/say.js');
  assert.equal(stickerLine({ id: 'a1', note: '晚安亲亲', looks: '黄豆脸嘟嘴，配字 kiss kiss kiss', picked: true, from: 'awwaw', seen: 3 }), 'sticker:a1 晚安亲亲 · 画面：黄豆脸嘟嘴，配字 kiss kiss kiss · 你挑的');
  assert.equal(stickerLine({ id: 'b2', note: '', looks: '', from: 'awwaw', seen: 2 }), 'sticker:b2 没起名 · awwaw 发的 ×2');
  const log = [];
  const say = createSay({
    card: () => '# 你是 小点', call: async () => '[表情包 sticker:ffffffffff]', recent: () => [], stickers: () => [{ id: 'a1', note: '' }],
    check: (t) => ({ lines: [t], hits: [] }), send: async (m) => ({ said: [m.text] }), audit: (e, d) => log.push([e, d]),
  });
  await say.speak({ facts: ['x'] });
  assert.deepEqual(log.find(([e]) => e === 'sticker-unknown')?.[1], { ids: ['ffffffffff'] });
});

test('say: the clock — the time and the part of the day as code tells them, and how long it had been quiet; no stamps on the lines, none for words typed elsewhere', async () => {
  const now = new Date(2026, 10, 29, 15, 0).getTime(), h = 3600000;
  assert.equal(sayNow(now, now - 3 * h - 12 * 60000), '（现在 2026-11-29 15:00 星期日 下午，在这之前你们 3 小时 12 分没说话）');
  assert.equal(sayNow(now), '（现在 2026-11-29 15:00 星期日 下午）', 'no line before this, or one under a minute ago: only the time');
  assert.equal(sayNow(now, now - 20000), '（现在 2026-11-29 15:00 星期日 下午）');
  assert.equal(sayNow(0), '', 'no time, no line');
  // what was quiet: before his words that are being answered (several in a row are one coming), or, when she speaks first, since the last line
  const lines = [{ who: 'her', text: '晚安', at: 100 }, { who: 'owner', text: '早啊', at: 200 }, { who: 'owner', text: '在吗', at: 300 }];
  assert.equal(quietSinceOf(lines), 100);
  assert.equal(quietSinceOf(lines, true), 300);
  assert.equal(quietSinceOf([{ who: 'owner', text: '早啊', at: 200 }]), 0, 'nothing before his words: unknown');
  assert.equal(quietSinceOf([]), 0);
  const text = sayInput({ dialogue: [{ who: 'her', text: '晚安', at: now - 9 * h }, { who: 'owner', text: '早啊', at: now }], stickers: [], facts: ['x'], now, quietSince: now - 9 * h });
  assert.match(text, /你：晚安\n他：早啊\n\n（现在 2026-11-29 15:00 星期日 下午，在这之前你们 9 小时没说话）\n（x）\n/, 'one line among the facts; the lines of the conversation as they were said');
  assert.doesNotMatch(sayInput({ about: '路过', where: '一条帖子的评论框', now, quietSince: now - h }), /（现在 \d/, 'words her hands type somewhere are not a line of this conversation');
  assert.doesNotMatch(sayInput({ dialogue: [{ who: 'owner', text: '好' }], stickers: [], facts: ['x'] }), /（现在 \d/, 'a caller that gives no time gets the input as before');
  // speak() gives it: her clock, and the quiet read off the lines she is shown
  const calls = [];
  const say = createSay({
    card: () => '# 你是 小点', call: async (o) => { calls.push(o); return '都三点了！'; },
    recent: () => [{ who: 'her', text: '晚安', at: now - 9 * h }, { who: 'owner', text: '早啊', at: now - 5000 }],
    stickers: () => [], check: (t) => ({ lines: [t], hits: [] }), send: async (m) => ({ said: [m.text], images: [] }), clock: () => now,
  });
  await say.speak({ facts: ['x'] });
  assert.match(calls[0].text, /（现在 2026-11-29 15:00 星期日 下午，在这之前你们 9 小时没说话）/);
  assert.equal(calls[0].system, '# 你是 小点', 'the system prompt is still her card alone');
});

test('say: what he is in is a fact beside a report, never one of its sentences — a thing stopped with him there, a thing just begun', async () => {
  const { reportInput, leadInput } = await import('../src/dot/say.js');
  const text = reportInput({ his: '那个别弄了，去查天气', must: ['「发短信」做完了。结果：发了。'], stickers: [], lead: { stopped: true, opened: true } });
  assert.match(text, /（他刚说：[^\n]*）\n（另外：手上的事你已经停下了；他在场，知道这回事。）\n（另外：他要的另一件事你已经交给自己的手去做了，刚开始，还没有任何东西回来[^\n]*）\n（把下面【】里的话[^\n]*\n【「发短信」做完了。结果：发了。】$/);
  assert.doesNotMatch(reportInput({ his: 'x', must: ['「发短信」做完了。'], stickers: [] }), /另外/, 'nothing beside it: as before');
  // nothing to tell: her line to his words, with the same two facts
  assert.match(leadInput({ his: '别弄了', stickers: [], opened: false, stopped: true }), /（他刚说：别弄了）\n（手上的事你已经停下了；他在场，知道这回事。[^\n]*\[不回\]。）$/);
});

test('say: the marks the book\'s sentences stand between are not hers — written back around a line, they do not go out', () => {
  assert.deepEqual(parseSaid('【「发短信」没做成。】').lines, ['「发短信」没做成。']);
  assert.deepEqual(parseSaid('好\n〔后天转晴〕').lines, ['好', '后天转晴']);
  assert.deepEqual(parseSaid('【重要】明天开会').lines, ['【重要】明天开会'], 'marks inside a line of hers are hers');
});

test('12-01: her points are said the way the book\'s sentences are — the report, the figure check, the plain sentences at last; beside a thing just begun they make a report with that fact; with nothing of hers the chat is as it was', async () => {
  const { reportInput, mustOf, pointsOf, ABOUT_MAX, aboutChars, WITHIN } = await import('../src/dot/say.js');
  assert.equal(ABOUT_MAX, 50);
  assert.equal(aboutChars('  记住了，汇报一整条  '), 9);
  assert.deepEqual(pointsOf([' a ', '', null, 'b']), ['a', 'b']);
  assert.deepEqual(mustOf(['「查」做完了。', 'x'], ['x', ' y ']), ['「查」做完了。', 'x', 'y'], 'the book first, then hers, the same sentence once');
  const mk = (replies, recent = [{ who: 'owner', text: '几点集合' }]) => { const calls = [], sent = [], audits = []; const say = createSay({ card: () => '# 卡', call: async (o) => { calls.push(o); return replies.shift() ?? '好'; }, recent: () => recent, stickers: () => [], check: (t) => ({ lines: String(t).split('\n').filter(Boolean), hits: [] }), send: async (o) => { sent.push(o); return { said: o.text.split('\n') }; }, audit: (e, d) => audits.push([e, d]) }); return { say, calls, sent, audits }; };
  // the figure check holds her points as it holds the book: a time nobody gave is written once more, then the points go as they are
  const plan = { his: '几点集合', must: [], may: [], underway: false, lead: null, things: [] };
  const off = mk(['6 点半', '6:30 见']);
  await off.say.speak({ plan, points: ['集合时间是明早 7:00'] });
  assert.equal(off.calls.length, 2);
  assert.equal(off.calls[0].text, reportInput({ his: '几点集合', must: ['集合时间是明早 7:00'], stickers: [] }));
  assert.deepEqual(off.sent.map((o) => o.text), ['集合时间是明早 7:00']);
  assert.deepEqual(off.audits.filter(([e]) => e.startsWith('say-unfounded') || e === 'say-plain').map(([e]) => e), ['say-unfounded', 'say-unfounded', 'say-plain']);
  const ok = mk(['明早七点，7:00']);
  await ok.say.speak({ plan, points: ['集合时间是明早 7:00'] });
  assert.deepEqual(ok.sent.map((o) => o.text), ['明早七点，7:00']);
  // together: the plain sentences too go as one message
  const plain = mk(['8 点', '9 点']);
  await plain.say.speak({ plan, points: ['集合 7:00', '东门'], together: true });
  assert.deepEqual(plain.sent.map((o) => o.text), [`集合 7:00${WITHIN}东门`]);
  // a thing just begun, and her points: one report with that fact beside it (not her line alone)
  const lead = mk(['在查了\n先说一句：第一天别乱点']);
  await lead.say.speak({ plan: { his: '帮我查查', must: [], may: [], underway: true, lead: { opened: true, stopped: false }, things: [] }, points: ['第一天别乱点'] });
  assert.match(lead.calls[0].text, /（他刚说：帮我查查）\n（另外：他要的另一件事你已经交给自己的手去做了[^\n]*\n（把下面【】里的话[^\n]*\n【第一天别乱点】$/);
  // nothing of hers: what the chat is given does not change (the same as sayInput with the same lines; no points, no together)
  const now = new Date(2026, 11, 1, 15, 0).getTime();
  const chat = createSay({ card: () => '# 卡', call: async (o) => { chat.calls.push(o); return '在'; }, recent: () => [{ who: 'owner', text: '在吗', at: now - 1000 }], stickers: () => [], check: (t) => ({ lines: [t], hits: [] }), send: async (o) => ({ said: [o.text] }), clock: () => now });
  chat.calls = [];
  await chat.speak({ facts: ['x'] });
  await chat.speak({ facts: ['x'], points: [], together: false });
  await chat.speak({ facts: ['x'], points: ['  '] });
  assert.equal(chat.calls.length, 3);
  for (const c of chat.calls) assert.equal(c.text, sayInput({ dialogue: [{ who: 'owner', text: '在吗', at: now - 1000 }], stickers: [], facts: ['x'], now, quietSince: 0 }));
  // together in a chat: the lines she wrote go as one message
  const two = mk(['好\n记住了']);
  const r = await two.say.speak({ facts: ['x'], together: true });
  assert.deepEqual(two.sent.map((o) => o.text), [`好${WITHIN}记住了`]);
  assert.deepEqual(r.said, [`好${WITHIN}记住了`]);
  assert.doesNotMatch(two.calls[0].text, /整段作为一条消息/, 'the chat\'s end is as it was: the voice is told only in a report');
});

test('12-01: what she is shown of what went out — a message of several lines fenced as one', async () => {
  const { shown, WITHIN } = await import('../src/dot/say.js');
  assert.equal(shown('在的'), '在的');
  assert.equal(shown(`一${WITHIN}二`), '```\n一\n二\n```');
  assert.equal(shown('一\n二'), '```\n一\n二\n```');
});
