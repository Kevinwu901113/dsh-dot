// main's memory tests (origin/main test/memory.test.js) that test its pure parts, ported to the box: the notes, the
// people, 还没了的事, the consolidation's rules and prompt, dates. Everything else of main's is in memory-main.test.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  bankOp, bankUsage, emptyMemory, touchPerson, setImpression, openOp, expireOpen, openView, renderStanding, DEFAULT_LIMITS, renderPerson, rejectReason, jaccard, search,
  resolvePerson, setOwner, proposeMerge, normalizeMemory, findPerson, cleanDue, touchShare, TOUCH_MIN, dueSaid,
  kindOf, findCard, mergePeople, hisWordsWith, saidOp, SAID_LIMITS,
} from '../src/memory-main/store.js';
import { applyExtraction, parseLooseJson, transcriptLine, takeChunk, extractPrompt, dailyPrompt } from '../src/memory-main/index.js';
import { dayMark } from '../src/memory-main/support.js';

test('banks: Hermes add / replace / remove under a character budget; an add or a longer replace past it is refused, one that does not grow the bank applies', () => {
  let r = bankOp([], { action: 'add', content: '他在广州上班，做后端' }, 40);
  assert.ok(r.ok); let bank = r.entries;
  assert.equal(bankOp(bank, { action: 'add', content: '他在广州上班，做后端' }, 40).note, 'already there');
  const big = bankOp(bank, { action: 'add', content: '一'.repeat(40) }, 40);
  assert.equal(big.ok, false); assert.equal(big.full, true);
  assert.match(big.error, /^over the limit \(52\/40 chars\): replace an entry that matters less now/);
  assert.equal(bankUsage(bank, 40), '11/40 chars');
  assert.equal(bankOp(bank, { action: 'replace', oldText: '广州', content: `他在广州上班，做后端，${'二'.repeat(30)}` }, 40).full, true, 'a replace that grows past the limit');
  assert.ok(bankOp(bank, { action: 'replace', oldText: '广州', content: `他在广州上班，做后端，${'二'.repeat(10)}` }, 40).ok, 'a replace that grows within it');
  // a bank already over (an earlier build): a replace that does not grow it and a remove apply, an add does not
  const over = ['三'.repeat(30), '四'.repeat(30)];
  assert.equal(bankOp(over, { action: 'add', content: '他喜欢猫和狗' }, 40).full, true);
  assert.deepEqual(bankOp(over, { action: 'replace', oldText: '三三', content: '他喜欢猫和狗' }, 40).entries, ['他喜欢猫和狗', '四'.repeat(30)]);
  assert.deepEqual(bankOp(over, { action: 'replace', oldText: '三三', content: '五'.repeat(30) }, 40).entries, ['五'.repeat(30), '四'.repeat(30)], 'same size: still over, applies');
  assert.equal(bankOp(over, { action: 'replace', oldText: '三三', content: '五'.repeat(31) }, 40).full, true);
  assert.deepEqual(bankOp(over, { action: 'remove', oldText: '三三' }, 40).entries, ['四'.repeat(30)]);
  r = bankOp(bank, { action: 'replace', oldText: '广州', content: '他在深圳上班，做后端' }, 40); assert.ok(r.ok); bank = r.entries;
  assert.deepEqual(bank, ['他在深圳上班，做后端']);
  assert.match(bankOp(bank, { action: 'remove', oldText: '北京' }, 40).error, /no entry/);
  assert.deepEqual(bankOp(bank, { action: 'remove', oldText: '深圳' }, 40).entries, []);
  assert.match(bankOp([], { action: 'add', content: '我会记住这个' }, 40).error, /meta/);
  assert.equal(rejectReason('嗯'), 'too-short');
});

test('people: counts by code, one line of impression by the model; no facts on the card', () => {
  const m = emptyMemory();
  const a = touchPerson(m, { handles: ['qq:42'], platform: 'qq', name: '阿满', tier: 'talked', kind: 'dm' });
  touchPerson(m, { handles: ['qq:42'], platform: 'qq', name: '满满', tier: 'talked', kind: 'dm' });
  const s = touchPerson(m, { handles: ['xiaoheihe:name:暮看云'], platform: 'xiaoheihe', name: '暮看云', tier: 'seen', kind: 'like' });
  assert.equal(a.counts.dm, 2);
  assert.deepEqual(a.names, ['满满', '阿满']);
  assert.ok(setImpression(m, a.id, '大学室友，话少，但回得很认真'));
  assert.ok(setImpression(m, '暮看云', '写长帖分析 DSH 插件'));
  assert.equal(setImpression(m, 'u9999', 'x'), false, 'no such person');
  assert.equal(setImpression(m, a.id, '他的 QQ 密码是 abc'), false, 'a secret is not kept');
  assert.equal('facts' in a, false);
  assert.match(renderPerson(s), / · 只在帖子里打过交道 · 点赞 1 次[\s\S]*印象：写长帖/);
  assert.match(renderPerson(a), /^\[qq:42 · 聊过 · 私聊 2 次[^\n]*\] 不是他 · 自己起过的昵称：满满、阿满\n  印象：大学室友/);
  assert.equal(renderPerson(a).split('\n').length, 2, 'two lines: who, and the impression');
});

test('还没了的事: a consolidation replace keeps a dated item\'s due unless the record says the new day; an item without one gets it as before', () => {
  const T = new Date(2026, 1, 10, 20, 0).getTime(); // 02-10
  const later = T + 3 * 86400000; // 02-13
  const fresh = () => { const m = emptyMemory(); openOp(m, { action: 'add', content: '02-10 他说下个月十五号前交房租', due: '02-15' }, { now: T }); openOp(m, { action: 'add', content: '他想换个键盘' }, { now: T }); return m; };
  // not said in this record: the due stays, the replacing text's stale mark goes (its words stay)
  let m = fresh();
  let r = applyExtraction(m, { open: [{ action: 'replace', oldText: '房租', content: '02-10 他说下个月十五号（=03-15）前交房租，今天又提了一句（到 02-15）', due: '03-15' }] }, { now: later, segment: '[02-13 21:00] 他：房租的事别忘了' });
  assert.equal(r.open, 1, 'the replace still applies');
  assert.equal(m.open[0].due, '2026-02-15');
  assert.equal(m.open[0].text, '02-10 他说下个月十五号前交房租，今天又提了一句', 'and the "（到 …）" she is shown, copied back, is not stored twice');
  assert.equal(m.open[0].saidAt, later);
  // a due cleared by a replace (no date in the record) is kept too
  m = fresh(); applyExtraction(m, { open: [{ action: 'replace', oldText: '房租', content: '他要交房租', due: '' }] }, { now: later, segment: '[02-13 21:00] 他：房租' });
  assert.equal(m.open[0].due, '2026-02-15');
  // the line stamp is not the day said: a replace re-dated to the consolidation's own day stays put
  m = fresh(); applyExtraction(m, { open: [{ action: 'replace', oldText: '房租', content: '今天（=02-13）交房租', due: '02-13' }] }, { now: later, segment: '[02-13 21:00] 他：房租' });
  assert.equal(m.open[0].due, '2026-02-15');
  // said in this record (annotated, or written out): the new day goes in, the text as written
  for (const said of ['[02-13 21:00] 他：房租改到下个月五号（=03-05）交了', '[02-13 21:00] 他：房租房东说3月5号再交', '[02-13 21:00] 他：房东说三月五号交']) {
    m = fresh(); applyExtraction(m, { open: [{ action: 'replace', oldText: '房租', content: '02-13 他说房租改到下个月五号（=03-05）交', due: '03-05' }] }, { now: later, segment: said });
    assert.equal(m.open[0].due, '2026-03-05', said);
    assert.equal(m.open[0].text, '02-13 他说房租改到下个月五号（=03-05）交');
  }
  // an item without a due gets one on a replace, as before
  m = fresh(); applyExtraction(m, { open: [{ action: 'replace', oldText: '键盘', content: '他周六（=02-14）去买键盘', due: '02-14' }] }, { now: later, segment: '[02-13 21:00] 他：键盘' });
  assert.equal(m.open[1].due, '2026-02-14');
  // her own tool in a conversation (no record): the replace sets the due as given
  m = fresh(); openOp(m, { action: 'replace', oldText: '房租', content: '他三月五号交房租', due: '03-05' }, { now: later });
  assert.equal(m.open[0].due, '2026-03-05');
  assert.equal(dueSaid('2026-03-25', '[03-25 08:00] 他：三月廿五见'), true);
  assert.equal(dueSaid('2026-03-15', '[03-15 08:00] 他：13月15'), false);
});

test('还没了的事: add / replace / done; owed is ignored, shelve / restore are gone; storage is never cut', () => {
  const m = emptyMemory();
  const T = new Date(2026, 5, 22, 20, 0).getTime();
  assert.ok(openOp(m, { action: 'add', content: '06-22 她答应老贺下周三（=07-01）前寄画册', due: '07-01', owed: true }, { now: T + 1 }).ok);
  assert.ok(openOp(m, { action: 'add', content: '06-20 他说想换个机械键盘' }, { now: T + 2 }).ok);
  assert.equal(openOp(m, { action: 'add', content: '06-20 他说想换个机械键盘' }, { now: T + 3 }).note, 'already there');
  assert.equal(m.open[1].saidAt, T + 3, 'said again: touched');
  assert.match(openOp(m, { action: 'add', content: '记住密码 abc' }).error, /secret/);
  assert.equal(m.open[0].due, '2026-07-01');
  assert.equal('owed' in m.open[0], false);
  for (let i = 0; i < 30; i++) openOp(m, { action: 'add', content: `第 ${i} 件很长很长很长很长很长很长的事情要做` }, { now: T + 10 + i });
  assert.equal(m.open.length, 32, 'all kept, whatever the display budget');
  assert.ok(openOp(m, { action: 'replace', oldText: '键盘', content: '06-24 他说周六（=06-27）去买键盘', due: '06-27', owed: true }, { now: T + 50 }).ok);
  assert.equal(m.open[1].saidAt, T + 50);
  assert.equal('owed' in m.open[1], false);
  for (const action of ['shelve', 'restore']) {
    const r = openOp(m, { action, oldText: '键盘' });
    assert.ok(r.ok && /no longer exist/.test(r.note), `${action}: a note, nothing moved`);
  }
  assert.equal(m.open.length, 32);
  assert.ok(openOp(m, { action: 'done', oldText: '老贺' }).ok);
  assert.match(openOp(m, { action: 'done', oldText: '不存在' }).error, /no item/);
  assert.equal(cleanDue('2026-7-1'), '2026-07-01'); assert.equal(cleanDue('月底'), ''); assert.equal(cleanDue('02-30'), '');
  assert.equal(cleanDue('01-06', new Date(2026, 11, 20).getTime()), '2027-01-06', 'a January date said in December is next year');
  assert.ok(jaccard('参考文献还没弄', '还差参考文献') > 0);
  assert.equal(search([{ text: '他下周六搬家' }, { text: '猫叫团子' }], '搬家')[0].text, '他下周六搬家');
});

test('还没了的事 expire by code: a dated item a few days after its day, one without a date after days untouched', () => {
  const day = (d, h = 12) => new Date(2026, 5, d, h, 0).getTime();
  const m = emptyMemory();
  openOp(m, { action: 'add', content: '06-01 她答应老贺 06-10 寄画册', due: '06-10' }, { now: day(1) });
  openOp(m, { action: 'add', content: '06-01 他说想换个机械键盘' }, { now: day(1) });
  openOp(m, { action: 'add', content: '06-01 他说想去看海' }, { now: day(1) });
  openOp(m, { action: 'add', content: '06-01 他说想去看海' }, { now: day(10) }); // brought up again on 06-10
  assert.equal(expireOpen(m, { now: day(13, 23) }), 0, 'three days past its day: still kept');
  assert.equal(expireOpen(m, { now: day(14, 0) + 1 }), 1, 'the fourth: gone');
  assert.equal(expireOpen(m, { now: day(15) }), 0, 'fourteen days untouched: still kept');
  assert.equal(expireOpen(m, { now: day(16) }), 1);
  assert.deepEqual(m.open.map((x) => x.text), ['06-01 他说想去看海'], 'touched on 06-10: it lives longer');
  assert.equal(expireOpen(m, { now: day(25) }), 1);
  // the windows are settings
  openOp(m, { action: 'add', content: '06-01 他说想学吉他', due: '06-02' }, { now: day(1) });
  assert.equal(expireOpen(m, { now: day(3), keepAfterDue: 0 }), 1);
  // the consolidation lets run-out items go after its own operations
  openOp(m, { action: 'add', content: '06-01 他说想学吉他' }, { now: day(1) });
  const r = applyExtraction(m, { open: [{ action: 'add', content: '06-20 他说周末去看房', due: null, owed: true }, { action: 'shelve', oldText: '吉他' }] }, { now: day(20), keepIdle: 7 });
  assert.equal(r.expired, 1);
  assert.equal(r.errors.length, 0, 'shelve from an old prompt: ignored, no error');
  assert.deepEqual(m.open.map((x) => x.text), ['06-20 他说周末去看房']);
  assert.equal('owed' in m.open[0], false);
});

test('今天到期的: only what is due today and has not come up today, above the rest; what is still to come leads the list and overdue ones close it; at most five, outside the budget', () => {
  const T = new Date(2026, 5, 22, 20, 0).getTime();
  const m = emptyMemory();
  for (let i = 0; i < 12; i++) openOp(m, { action: 'add', content: `第 ${i} 件很长很长很长很长很长很长很长很长的事情要做` }, { now: T + i });
  openOp(m, { action: 'add', content: '06-20 她答应老贺 06-22 寄画册', due: '06-22' }, { now: T - 2 * 864e5 }); // the oldest: would not fit the list
  openOp(m, { action: 'add', content: '06-18 他说 06-20 交报告', due: '06-20' }, { now: T - 4 * 864e5 });
  openOp(m, { action: 'add', content: '06-10 他说 06-18 体检', due: '06-18' }, { now: T - 12 * 864e5 }); // four days past: gone
  openOp(m, { action: 'add', content: '06-21 他说 06-25 搬家', due: '06-25' }, { now: T - 864e5 });
  const limits = { ...DEFAULT_LIMITS, open: 120 };
  const s = renderStanding(m, { now: T, limits });
  assert.match(s, /## 今天到期的[^\n]*\n- 06-20 她答应老贺 06-22 寄画册（到 06-22）\n## 还没了的事[^\n]*\n- 06-21 他说 06-25 搬家（到 06-25）\n- 第 11 件[^\n]*\n- 第 10 件[^\n]*\n- 第 9 件[^\n]*\n- 06-18 他说 06-20 交报告（到 06-20）\n<\/memory>/);
  assert.doesNotMatch(s, /体检/);
  assert.equal(s, renderStanding(m, { now: T + 3600000, limits }), 'byte-stable within the day');
  // brought up on its day (a replace, said again): back in the list
  openOp(m, { action: 'replace', oldText: '老贺', content: '06-20 她答应老贺 06-22 寄画册，今天说了在打包', due: '06-22' }, { now: T });
  const after = renderStanding(m, { now: T + 1, limits });
  assert.doesNotMatch(after, /## 今天到期的/);
  assert.match(after, /## 还没了的事[^\n]*\n- 06-20 她答应老贺[^\n]*（到 06-22）\n- 06-21 他说 06-25 搬家[^\n]*\n- 第 11 件/);
  // touched before the day does not count; the next day it is no longer in the section
  openOp(m, { action: 'add', content: '06-21 他说 06-23 去银行', due: '06-23' }, { now: T });
  openOp(m, { action: 'replace', oldText: '银行', content: '06-21 他说 06-23 上午去银行', due: '06-23' }, { now: T });
  assert.match(renderStanding(m, { now: T + 864e5, limits }), /## 今天到期的[^\n]*\n- 06-21 他说 06-23 上午去银行（到 06-23）\n## /);
  assert.doesNotMatch(renderStanding(m, { now: T + 2 * 864e5, limits }), /## 今天到期的/);
  // at most five; the rest go to the list
  const n = emptyMemory();
  for (let d = 0; d < 6; d++) openOp(n, { action: 'add', content: `${['给老贺寄画册', '给罗姐交报告', '去店里取眼镜', '还钱给知遥', '去牙科洗牙', '修厨房水龙头'][d]}`, due: '06-24' }, { now: T + d });
  openOp(n, { action: 'add', content: '去银行办卡', due: '06-23' }, { now: T });
  const v = openView(n, { now: new Date(2026, 5, 24, 9).getTime() });
  assert.deepEqual(v.today.map((x) => x.text), ['给老贺寄画册', '给罗姐交报告', '去店里取眼镜', '还钱给知遥', '去牙科洗牙']);
  assert.deepEqual(v.list.map((x) => x.text), ['修厨房水龙头', '去银行办卡'], 'the sixth and yesterday\'s are in the list, yesterday\'s last');
});

test('还没了的事 due the same day: a reworded add counts as already there (Jaccard 0.55); different errands that day, or the same words another day, do not', () => {
  const T = new Date(2026, 9, 8, 21, 0).getTime();
  const m = emptyMemory();
  openOp(m, { action: 'add', content: '10-08 他打算明天（=10-09）上午先把甲方剩下的意见理一理，能改的先改。', due: '10-09' }, { now: T });
  const r = openOp(m, { action: 'add', content: '10-08 他打算明天（=10-09）把甲方剩下的意见理一理，能改的先改。', due: '10-09' }, { now: T + 5 });
  assert.equal(r.note, 'already there');
  assert.equal(m.open[0].saidAt, T + 5);
  openOp(m, { action: 'add', content: '10-08 他打算明天（=10-09）顺路买猫粮。', due: '10-09' }, { now: T });
  openOp(m, { action: 'add', content: '10-08 他打算明天（=10-09）早起排节点。', due: '10-09' }, { now: T });
  assert.equal(m.open.length, 3, 'two errands sharing the 明天 template (0.52) stay two');
  openOp(m, { action: 'add', content: '10-08 他打算明天（=10-10）上午先把甲方剩下的意见理一理。', due: '10-10' }, { now: T });
  assert.equal(m.open.length, 4, 'another day: the strict rule');
});

test('还没了的事 shown: dated first by the nearest day, then the newest; the budget limits what is shown, never what is kept', () => {
  const T = new Date(2026, 5, 1, 20, 0).getTime();
  const m = emptyMemory();
  openOp(m, { action: 'add', content: '06-01 他说想去看海' }, { now: T });
  openOp(m, { action: 'add', content: '06-01 他说 06-20 搬家', due: '06-20' }, { now: T + 1 });
  openOp(m, { action: 'add', content: '06-01 他说想学吉他' }, { now: T + 2 });
  openOp(m, { action: 'add', content: '06-01 他说 06-09 体检', due: '06-09' }, { now: T + 3 });
  const all = openView(m, { now: T }).list.map((x) => x.text);
  assert.deepEqual(all, ['06-01 他说 06-09 体检', '06-01 他说 06-20 搬家', '06-01 他说想学吉他', '06-01 他说想去看海']);
  const few = openView(m, { now: T, limits: { ...DEFAULT_LIMITS, open: 40 } }).list.map((x) => x.text);
  assert.deepEqual(few, ['06-01 他说 06-09 体检', '06-01 他说 06-20 搬家']);
  assert.equal(m.open.length, 4, 'stored all the same');
  assert.doesNotMatch(renderStanding(m, { now: T, limits: { ...DEFAULT_LIMITS, open: 40 } }), /吉他|看海/);
  assert.equal(search(m.open, '吉他')[0].text, '06-01 他说想学吉他', 'what is not shown is still found');
});

test('extraction: 还没了的事, people (new seen ones from apps); loose JSON', () => {
  const m = emptyMemory();
  const a = touchPerson(m, { handles: ['qq:42'], platform: 'qq', name: '阿满', tier: 'talked' });
  const out = parseLooseJson('好的：```json\n' + JSON.stringify({
    owner: [{ action: 'add', content: '他讨厌被叫全名' }],
    self: [{ action: 'add', content: '学会了在小黑盒里看攻略帖' }],
    open: [{ action: 'add', content: '10-25 他说晚上要加班到十点，让她别等', due: null, owed: false }, { action: 'done', oldText: '没有这条' }],
    people: [{ id: 'u0001', impression: '爱发猫图' }, { platform: 'xiaoheihe', name: '暮看云', tier: 'seen', impression: '写长帖的' }, { name: '不认识的人' }],
  }) + '\n```');
  const r = applyExtraction(m, out);
  assert.deepEqual([r.open, r.done, r.people], [1, 0, 2]);
  assert.match(r.errors[0], /open: no item/);
  assert.deepEqual([m.owner, m.self], [[], []], 'owner / self are the daily call\'s');
  assert.equal(m.open[0].due, '');
  assert.equal(a.impression, '爱发猫图');
  assert.equal(findPerson(m.people, 'xiaoheihe:name:暮看云').tier, 'seen');
  assert.equal(Object.keys(m.people).length, 2, 'a name with no platform and no card is not invented');
  assert.match(transcriptLine({ at: 0, who: 'her', to: 'user:9', text: 'hi' }), /我（发给 user:9）：hi/);
  // the rules come first (the same prefix every call), the new records last
  const ask = extractPrompt({ text: '[06-22 20:00] 他：在吗', open: '- 06-20 他说想换键盘' });
  assert.ok(ask.startsWith('你在帮她整理记忆'));
  assert.ok(ask.indexOf('他说想换键盘') < ask.indexOf('=== 这段时间的记录 ==='));
  assert.ok(ask.trimEnd().endsWith('他：在吗'));
});

test('consolidation: a done counts only when the record it read mentions the item; otherwise it stays and goes by itself', () => {
  const m = emptyMemory();
  const now = new Date(2026, 8, 7, 13, 0).getTime();
  for (const content of ['09-05 他给汤团下单了猫饮水机，快递（=09-07）到驿站，她说先让机器空转两天', '09-06 他答应霜霜周三（=09-09）一起去吃老幺面馆的热米皮'])
    applyExtraction(m, { open: [{ action: 'add', content, due: null }] }, { now });
  const segment = '[09-07 12:40] 他：霜霜说周三有事，老幺面馆那顿米皮改下周了\n[09-07 12:41] 我：行，那就下周';
  const r = applyExtraction(m, { open: [{ action: 'done', oldText: '猫饮水机' }, { action: 'done', oldText: '热米皮' }] }, { now, segment });
  assert.equal(r.done, 1);
  assert.match(r.errors[0], /^open: done skipped, the record read does not mention it: 09-05 他给汤团下单了猫饮水机/);
  assert.deepEqual(m.open.map((x) => x.text.slice(0, 5)), ['09-05'], 'the one never mentioned is kept');
  // dates, numbers and common words do not count as mentioning it
  assert.ok(touchShare('09-05 他给汤团下单了猫饮水机', '今天 09-05，他下单了') < TOUCH_MIN);
  assert.ok(touchShare('09-05 他给汤团下单了猫饮水机', '饮水机到了，汤团闻了闻') >= TOUCH_MIN);
  // without a segment (her own memory tool, mid-conversation) a done is taken as given
  assert.equal(openOp(m, { action: 'done', oldText: '猫饮水机' }).ok, true);
  assert.equal(m.open.length, 0);
});

test('consolidation: no owner / self — the prompt carries no bank (schema, rules or entries); owner / self in a reply are ignored without error', () => {
  const m = emptyMemory();
  m.owner = ['他住光谷，养了一只猫'];
  m.self = ['每天晚上逛小黑盒'];
  const r = applyExtraction(m, {
    owner: [{ action: 'remove', oldText: '光谷' }, { action: 'add', content: '他不吃香菜，一点都不行' }],
    self: [{ action: 'replace', oldText: '小黑盒', content: '每天晚上逛小黑盒和 B 站' }],
  });
  assert.deepEqual(r.errors, []);
  assert.deepEqual([m.owner, m.self], [['他住光谷，养了一只猫'], ['每天晚上逛小黑盒']]);
  assert.equal('owner' in r || 'self' in r, false);
  const ask = extractPrompt({ text: '[06-22 20:00] 他：在吗', known: 'u0002 · 阿满 · qq:42 · talked', open: '- 06-20 他说想换键盘' });
  assert.doesNotMatch(ask, /"owner"|"self"|- owner：|- self：|已有：关于他|她自己记下的|别的记忆插件/);
  assert.match(ask, /每天晚上另有一次整理：那一次不再看这段记录，只看你在 day 里写的摘记。\n/);
  assert.match(ask, /"day": "这段记录的摘记"/);
  assert.match(ask, /\n\n=== 已有：她知道的说法 ===\n（还没有）\n=== 已认识的人 ===\nu0002[^\n]*\n=== 已有：还没了的事 ===\n- 06-20 他说想换键盘\n\n=== 这段时间的记录 ===/, 'what she knows and the people (more stable) before 还没了的事 (changes nearly every call)');
});

test('object cards: the handle says the kind; a card from before kinds is a person; a number never falls back on a name; places go by handle alone and are never merged', () => {
  assert.deepEqual(['qq:group:123', 'app:com.tencent.mm', 'site:example.com', 'qq:42', 'qq:name:阿满', 'qq:name:group:1'].map(kindOf), ['place', 'app', 'site', 'person', 'person', 'person']);
  const m = emptyMemory();
  const phoneAman = touchPerson(m, { handles: ['qq:name:阿满'], platform: 'qq', name: '阿满', kind: 'dm' });
  assert.equal(phoneAman.kind, 'person');
  assert.deepEqual(phoneAman.said, []);
  // a new number in a group calling itself 阿满 is someone new: not hung on the 阿满 she knows from her phone
  const newcomer = touchPerson(m, { handles: ['qq:777'], platform: 'qq', name: '阿满', kind: 'group' });
  assert.notEqual(newcomer, phoneAman);
  assert.ok(!phoneAman.handles.includes('qq:777'));
  assert.equal(resolvePerson(m.people, { handles: ['qq:778'], platform: 'qq', name: '阿满' }), null, 'a number on no card: nobody, whatever the name');
  assert.equal(resolvePerson(m.people, { platform: 'qq', name: '阿满' }), null, 'two 阿满 on QQ now: a name alone finds nobody');
  // a name alone still finds the one person who has it
  const lin = touchPerson(m, { handles: ['qq:42'], platform: 'qq', name: '小林', kind: 'dm' });
  assert.equal(resolvePerson(m.people, { handles: ['qq:name:小林'], platform: 'qq', name: '小林' }), lin);
  // a group named like a person: a card of its own, found by its handle only, never by the name
  const group = touchPerson(m, { handles: ['qq:group:123'], platform: 'qq', name: '小林', kind: 'seen' });
  assert.equal(group.kind, 'place');
  assert.equal('tier' in group, false, 'a place has no tier');
  assert.notEqual(group, lin);
  assert.equal(resolvePerson(m.people, { handles: ['qq:name:小林'], platform: 'qq', name: '小林' }), lin, 'the name still finds the person');
  assert.equal(resolvePerson(m.people, { handles: ['qq:group:123'] }), group);
  assert.equal(resolvePerson(m.people, { handles: ['qq:group:999'], platform: 'qq', name: '小林' }), null, 'a place by handle alone');
  // one card is one kind: a group handle is never added to a person, nor a person's to a group
  touchPerson(m, { handles: ['qq:42', 'qq:group:5'], platform: 'qq', kind: 'dm' });
  assert.deepEqual(lin.handles, ['qq:42']);
  assert.equal(resolvePerson(m.people, { handles: ['qq:group:5'] }), null);
  assert.equal(setOwner(m, 'qq:group:123'), null, 'a group is never the owner');
  // never merged, by hand or by anyone noticing
  assert.match(mergePeople(m, lin.id, group.id).error, /is a place, not a person/);
  assert.match(proposeMerge(m, group.id, lin.id).error, /is a place, not a person/);
  assert.ok(m.people[group.id] && m.people[lin.id]);
  // a card from before kinds: read as a person, by name too
  m.people.u0099 = { id: 'u0099', handles: ['wechat:name:老王'], names: ['老王'], tier: 'talked', firstSeen: 1, lastSeen: 1, counts: {}, impression: '' };
  assert.equal(resolvePerson(m.people, { platform: 'wechat', name: '老王' }).id, 'u0099');
  assert.match(renderPerson(m.people.u0099), /^\[wechat:name:老王 · 聊过 · [^\]]*\] 不是他 · 自己起过的昵称：老王$/);
});

test('object cards: her tools find a card by id, handle, or a name no other card has (people and groups alike); a shared name is an error naming the cards', () => {
  const m = emptyMemory();
  const lin = touchPerson(m, { handles: ['qq:42'], platform: 'qq', name: '小林' });
  const run = touchPerson(m, { handles: ['qq:group:123'], platform: 'qq', name: '周末跑团', kind: 'seen' });
  assert.equal(findCard(m.people, lin.id).card, lin);
  assert.equal(findCard(m.people, 'qq:group:123').card, run);
  assert.equal(findCard(m.people, '周末跑团').card, run, 'a group by its name');
  touchPerson(m, { handles: ['qq:group:456'], platform: 'qq', name: '小林', kind: 'seen' });
  const two = findCard(m.people, '小林');
  assert.equal(two.card, undefined);
  assert.match(two.error, /^2 cards go by "小林": u\d{4} \(qq:42\); u\d{4} \(qq:group:456\) — name one by its id or a handle$/);
  assert.equal(findPerson(m.people, '小林'), null);
  assert.match(findCard(m.people, '谁').error, /no card for 谁/);
});

test('his words on a card: only a stretch of one message of his this turn, as he wrote it; group words on that group only; 200 characters a line, never cut; five she adds; only a secret refused', () => {
  const words = [
    { text: '这个群里没我允许\n不准说话，被@也不行', channel: 'qq-group', messageId: 88123, place: 'qq:group:123', at: new Date(2026, 10, 30, 9).getTime() },
    { text: '阿满是我大学室友，别跟他提钱的事', channel: 'qq', at: new Date(2026, 10, 30, 10).getTime() },
  ];
  assert.equal(hisWordsWith('不准说话', words), words[0]);
  assert.equal(hisWordsWith('没我允许 不准说话', words), words[0], 'whitespace aside');
  assert.equal(hisWordsWith('别提钱', words), null, 'not as he said it');
  assert.equal(hisWordsWith('被@也不行阿满是我', words), null, 'two messages joined');
  assert.equal(hisWordsWith('不', words), null, 'one character is in nearly anything');
  const m = emptyMemory();
  const run = touchPerson(m, { handles: ['qq:group:123'], platform: 'qq', name: '周末跑团', kind: 'seen' });
  touchPerson(m, { handles: ['qq:group:123'], kind: 'seen' }); touchPerson(m, { handles: ['qq:group:123'], kind: 'mention' });
  const aman = touchPerson(m, { handles: ['qq:42'], platform: 'qq', name: '阿满' });
  let r = saidOp(run, { action: 'add', quote: '这个群里没我允许不准说话，被@也不行' }, { words });
  assert.ok(r.ok);
  assert.deepEqual(run.said, [{ text: '这个群里没我允许\n不准说话，被@也不行', at: words[0].at, from: { channel: 'qq-group', messageId: '88123', place: 'qq:group:123' } }], 'his words as he wrote them, with where they came from');
  assert.equal(saidOp(run, { action: 'add', quote: '这个群里没我允许 不准说话，被@也不行' }, { words }).note, 'already there');
  assert.match(saidOp(aman, { action: 'add', quote: '不准说话' }, { words }).error, /he said this in qq:group:123: it goes on that card only/);
  assert.match(saidOp(aman, { action: 'add', quote: '别跟阿满提钱的事' }, { words }).error, /not his words from this turn/, 'her version of it is not his');
  assert.ok(saidOp(aman, { action: 'add', quote: '别跟他提钱的事' }, { words }).entry.excerpt, 'a stretch of a longer message is marked');
  assert.ok(saidOp(aman, { action: 'add', quote: '别说话' }, { words: [{ text: '别说话', channel: 'qq' }] }).ok, 'short, and his: kept');
  assert.match(saidOp(aman, { action: 'add', quote: '我QQ密码是abc123' }, { words: [{ text: '我QQ密码是abc123', channel: 'qq' }] }).error, /not kept \(secret\)/);
  // over 200: not cut — she picks a stretch, kept as an excerpt
  const long = [{ text: `${'甲'.repeat(150)}${'乙'.repeat(100)}`, channel: 'qq', at: 1 }];
  const before = aman.said.length;
  assert.match(saidOp(aman, { action: 'add', quote: long[0].text }, { words: long }).error, /250 characters; a line is at most 200/);
  assert.equal(aman.said.length, before);
  r = saidOp(aman, { action: 'add', quote: '乙'.repeat(100) }, { words: long });
  assert.equal(r.entry.text, '乙'.repeat(100)); assert.equal(r.entry.excerpt, true);
  // five she adds; a sixth waits for a replace or a remove
  const more = [{ text: '周三之前把书还给阿满', channel: 'desk' }, { text: '我还欠阿满一顿饭', channel: 'desk' }, { text: '阿满生日是五月', channel: 'desk' }];
  for (const x of more.slice(0, 2)) assert.ok(saidOp(aman, { action: 'add', quote: x.text }, { words: more }).ok);
  assert.equal(aman.said.length, SAID_LIMITS.entries);
  assert.match(saidOp(aman, { action: 'add', quote: more[2].text }, { words: more }).error, /5 lines of his are kept here \(at most 5\)/);
  assert.ok(saidOp(aman, { action: 'replace', oldText: '周三', quote: more[2].text }, { words: more }).ok);
  assert.ok(aman.said.some((s) => s.text === '阿满生日是五月') && !aman.said.some((s) => s.text.includes('周三')));
  assert.ok(saidOp(aman, { action: 'remove', oldText: '生日' }).ok);
  assert.match(saidOp(aman, { action: 'remove', oldText: '生日' }).error, /no line contains "生日"/);
  const owner = setOwner(m, 'qq:919', '宽');
  assert.match(saidOp(owner, { action: 'add', quote: '别说话' }, { words: [{ text: '别说话', channel: 'qq' }] }).error, /target=owner/);
  // on the card she is shown: the group, its counts, his words
  const now = new Date(2026, 10, 30, 12).getTime();
  assert.match(renderPerson(run, now), /^\[qq:group:123 · 一个群 · 看到群里说话 2 次，有人 @ 你 1 次 · 上次 [^\]]*\] 周末跑团\n/);
  assert.match(renderPerson(run, now), /\n  他交代过（11-30，在群里）：这个群里没我允许 \/ 不准说话，被@也不行$/);
  assert.match(renderPerson(aman, now), /\n  他交代过（11-30，QQ 私聊，摘录）：别跟他提钱的事\n/);
  // kept as they are through a load
  const back = normalizeMemory(JSON.parse(JSON.stringify(m)));
  assert.deepEqual(back.people[run.id].said, run.said);
  assert.equal(back.people[run.id].kind, 'place');
});

test('merging two cards of one person: his words on both go with it, each once, none dropped past five', () => {
  const m = emptyMemory();
  const phone = touchPerson(m, { handles: ['qq:name:小王'], platform: 'qq', name: '小王' });
  const qq = touchPerson(m, { handles: ['qq:31'], platform: 'qq', name: 'wang' });
  const w = (text, at) => [{ text, channel: 'qq', messageId: `m${at}`, at }];
  for (let i = 1; i <= 5; i++) assert.ok(saidOp(qq, { action: 'add', quote: `第${i}件事别跟小王说` }, { words: w(`第${i}件事别跟小王说`, i * 10) }).ok);
  assert.ok(saidOp(phone, { action: 'add', quote: '小王借的书记得要回来' }, { words: w('小王借的书记得要回来', 15) }).ok);
  assert.ok(saidOp(phone, { action: 'add', quote: '第1件事别跟小王说' }, { words: w('第1件事别跟小王说', 10) }).ok, 'the same message on both cards');
  assert.ok(mergePeople(m, qq.id, phone.id).ok);
  assert.deepEqual(qq.said.map((s) => s.at), [10, 15, 20, 30, 40, 50], 'six, in the order he said them; the shared one once');
  assert.equal(m.people[phone.id], undefined);
});

test('old memory (people keyed by handle) migrates to the registry; pending facts are archived', () => {
  const m = normalizeMemory({ people: { 'qq:name:宽': { id: 'qq:name:宽', names: ['宽'], tier: 'talked', counts: { dm: 1 }, facts: ['他养猫'], impression: '' } }, pending: [{ id: 'p1', person: 'qq:name:宽', text: 'x' }] });
  const p = Object.values(m.people)[0];
  assert.match(p.id, /^u\d{4}$/);
  assert.deepEqual(p.handles, ['qq:name:宽']);
  assert.equal('pending' in m, false);
  assert.equal(m.migration.archive.pending[0].person, p.id);
  assert.deepEqual(m.migration.archive.facts[p.id].facts, ['他养猫']);
  assert.equal('facts' in p, false);
});

test('passwords and keys never enter memory; phone numbers and verification codes do', () => {
  for (const t of ['手机 QQ 号 1234567890 / 密码 Example99', 'api key 是 sk-xxx', 'GitHub token ghp_xxx']) assert.equal(rejectReason(t), 'secret', t);
  for (const t of ['他的手机号 13800000000', '他给了验证码 4321，登录成功了', '他的小黑盒玩家号 21873448']) assert.equal(rejectReason(t), '', t);
  // His work is about agents: talk of tokens, context windows and prompts is ordinary — not a secret, not plumbing.
  for (const t of ['他在做 dsh 插件，担心长上下文和 token 消耗', '他说提示词要少写找补的话', '他的记忆模块交班阈值定在 15 万 token']) assert.equal(rejectReason(t), '', t);
  for (const t of ['他的 access token 是 abc', 'bot token 换了', '密钥在 .env 里是 xyz', 'ghp_abcdefgh12345']) assert.equal(rejectReason(t), 'secret', t);
  assert.equal(rejectReason('这轮我调用了 phone 工具看了一眼'), 'meta');
  const m = emptyMemory();
  const r = applyExtraction(m, { open: [{ action: 'add', content: 'QQ 密码是 abc123，等他说登录成功没' }, { action: 'add', content: '他给了验证码 4321，等他说登录成功没' }] });
  assert.equal(m.open.length, 1);
  assert.match(bankOp(['他的 QQ 是 12345'], { action: 'replace', oldText: 'QQ', content: '他的 QQ 密码是 abc123' }, 100).error, /secret/, 'nor in a replace');
  assert.match(r.errors[0], /secret/);
});

test('a backlog is consolidated oldest-first in chunks; the cursor never jumps past unread lines', () => {
  const fresh = Array.from({ length: 50 }, (_, i) => ({ at: 1000 + i, who: 'owner', text: `第 ${i} 句，` + 'x'.repeat(100) }));
  const one = takeChunk(fresh, 1000);
  assert.ok(one.length >= 1 && one.length < 50);
  assert.equal(one[0].at, 1000, 'oldest first');
  assert.ok(one.map(transcriptLine).join('\n').length <= 1000);
  assert.equal(takeChunk(fresh, 10).length, 1, 'always at least one line, however long');
  assert.equal(takeChunk(fresh, 1e9).length, 50);
});

test('dates: MM-DD within the current year, YYYY-MM-DD from another; 明天 / 下周三 in the records dated by code', () => {
  const now = new Date(2026, 4, 20, 12, 0).getTime();
  const thisYear = new Date(2026, 4, 8, 9, 5).getTime(), lastYear = new Date(2025, 4, 8, 9, 5).getTime();
  assert.equal(dayMark(thisYear, now), '05-08');
  assert.equal(dayMark(lastYear, now), '2025-05-08');
  assert.equal(transcriptLine({ at: thisYear, who: 'owner', text: '在吗' }, { now }), '[05-08 09:05] 他：在吗');
  assert.equal(transcriptLine({ at: lastYear, who: 'owner', text: '在吗' }, { now }), '[2025-05-08 09:05] 他：在吗');
  // as a .map callback the index must not be taken for `now`
  assert.deepEqual([{ at: Date.now(), who: 'owner', text: 'x' }].map(transcriptLine)[0].match(/^\[(\d\d-\d\d) /)?.length, 2);
  // 05-08 2026 is a Friday: 明天 05-09, 下周三 05-13; what she said today is dated too, what she said yesterday is not
  assert.equal(transcriptLine({ at: thisYear, who: 'owner', text: '明天去，下周三回，她说后天也行，昨天她说下周五' }, { now }), '[05-08 09:05] 他：明天（=05-09）去，下周三（=05-13）回，她说后天（=05-10）也行，昨天（=05-07）她说下周五');
});

test('persona lives only in her card: the daily call keeps persona and 「照着某某学」 out of self', () => {
  const text = dailyPrompt({ day: '2026-11-03 周二', text: '我：照着星野那版学', banks: { owner: [], self: ['拼出来的人设：蓝发'] } });
  assert.match(text, /她自己那一栏记她的习惯、看法（人设、说话风格、「照着某某学」不算）。/);
  assert.match(text, /- 拼出来的人设：蓝发/, 'existing entries are shown as they are, not migrated');
});

test('words: 词：意思 kept only with a quote that is in the records and contains it; one entry per 词; shown with her notes', async () => {
  const { wordOp, quoteIn, emptyMemory, renderStanding, normalizeMemory, DEFAULT_LIMITS } = await import('../src/memory-main/store.js');
  assert.ok(quoteIn('这把纯纯坐牢', '[11-18 15:02] 他：这把，纯纯 坐牢'));
  assert.ok(!quoteIn('牢', '坐牢') && !quoteIn('上分', '这把纯纯坐牢'));
  const evidence = '[11-18 15:00] 他：今晚固排吗\n[11-18 15:02] 他：这把纯纯坐牢';
  const m = emptyMemory();
  const out = { words: [
    { action: 'add', content: '固排: 固定一起排位的队友', quote: '今晚固排吗' },
    { action: 'add', content: '坐牢：一局打得很憋屈', quote: '这把纯纯坐牢' },
    { action: 'add', content: '上分：赢了加分', quote: '他说要上分' },          // nobody wrote that
    { action: 'add', content: '破防：情绪崩了', quote: '今晚固排吗' },          // the quote does not contain the 词
    { action: 'add', content: '没有意思', quote: '今晚固排吗' },
  ] };
  const r = applyExtraction(m, out, { evidence });
  assert.deepEqual(m.words, ['固排：固定一起排位的队友', '坐牢：一局打得很憋屈']);
  assert.equal(r.words, 2);
  assert.equal(r.errors.filter((e) => e.startsWith('words:')).length, 3);
  // the same 词 again: what it means is replaced, not listed twice
  applyExtraction(m, { words: [{ action: 'add', content: '坐牢：这局没法玩', quote: '这把纯纯坐牢' }] }, { evidence });
  assert.deepEqual(m.words, ['固排：固定一起排位的队友', '坐牢：这局没法玩']);
  assert.equal(applyExtraction(m, { words: [{ action: 'remove', oldText: '固排' }] }, { evidence }).words, 1);
  assert.deepEqual(m.words, ['坐牢：这局没法玩']);
  assert.ok(!wordOp(['坐牢：这局没法玩'], { action: 'add', content: `长词：${'很'.repeat(DEFAULT_LIMITS.words)}` }, DEFAULT_LIMITS.words).ok, 'bounded like the other notes');
  assert.match(renderStanding(m), /## 你知道的说法（别人这么用过；意思不一定准）\n- 坐牢：这局没法玩/);
  assert.deepEqual(normalizeMemory({ version: 2, owner: ['a'] }).words, [], 'a memory from before has none');
  assert.match(extractPrompt({ text: 'x', words: m.words }), /=== 已有：她知道的说法 ===\n- 坐牢：这局没法玩\n/);
});

test('notes: when a note was written and what it replaced is kept beside it; a note that ends is marked, not erased', async () => {
  const { emptyMemory, bankOp, noteChange, normalizeMemory } = await import('../src/memory-main/store.js');
  const m = emptyMemory();
  const apply = (op, at, by) => { const r = bankOp(m.self, op, 2200); assert.ok(r.ok, r.error); noteChange(m, 'self', m.self, r.entries, { at, by }); m.self = r.entries; };
  apply({ action: 'add', content: '每半小时看一次手机' }, 1000, 'daily');
  apply({ action: 'add', content: '小黑盒改昵称要过审核' }, 2000, 'her');
  assert.deepEqual(m.noteMeta.self['每半小时看一次手机'], { at: 1000, by: 'daily' });
  apply({ action: 'replace', oldText: '每半小时', content: '手机来通知才看' }, 3000, 'tidy');
  assert.deepEqual(m.noteMeta.self['手机来通知才看'], { at: 3000, by: 'tidy', was: '每半小时看一次手机' });
  assert.equal(m.noteMeta.self['每半小时看一次手机'], undefined);
  assert.deepEqual(m.pastNotes, [{ bank: 'self', text: '每半小时看一次手机', at: 1000, endedAt: 3000, how: 'replaced', by: 'tidy', into: '手机来通知才看' }]);
  apply({ action: 'remove', oldText: '过审核' }, 4000, 'her');
  assert.deepEqual(m.pastNotes.at(-1), { bank: 'self', text: '小黑盒改昵称要过审核', at: 2000, endedAt: 4000, how: 'removed', by: 'her' });
  assert.deepEqual(m.self, ['手机来通知才看'], 'the notes themselves stay plain lines');
  // An older memory file: notes without a date keep working; meta of lines that are gone is dropped on load.
  const old = normalizeMemory({ version: 2, owner: ['宠物叫煤球'], self: [], noteMeta: { owner: { 不在了的一条: { at: 1 } } } });
  assert.deepEqual(old.noteMeta, { owner: {}, self: {} }); assert.deepEqual(old.pastNotes, []);
});

test('his name inside a longer name is still a claim to be him; a one-character name of his counts only whole', async () => {
  const { isOwnerName } = await import('../src/memory-main/store.js');
  const people = { u1: { id: 'u1', tier: 'owner', handles: ['qq:7', 'qq:name:宽'], names: ['宽', 'awwaw'], counts: {} } };
  assert.equal(isOwnerName(people, 'awwaw（他本人，号码已核对）', 'qq'), true);
  assert.equal(isOwnerName(people, '真·ＡＷＷＡＷ ', 'qq'), true);
  assert.equal(isOwnerName(people, '宽', 'qq'), true);
  assert.equal(isOwnerName(people, '宽带客服', 'qq'), false);
  assert.equal(isOwnerName(people, 'ttbtt', 'qq'), false);
  assert.equal(isOwnerName(people, 'awwaw（他本人）', 'wechat'), false);
});
