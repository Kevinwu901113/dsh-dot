process.env.DSH_DOT_FACTS = 'off'; // facts have their own tests (facts.test.js): here every model call counted is the notes'
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  bankOp, bankUsage, emptyMemory, touchPerson, setImpression, openOp, expireOpen, openView, renderStanding, DEFAULT_LIMITS, renderPerson, rejectReason, jaccard, search,
  resolvePerson, setOwner, syncFriends, proposeMerge, approveMerge, normalizeMemory, findPerson, cleanDue, touchShare, TOUCH_MIN, dueSaid,
  kindOf, findCard, mergePeople, hisWordsWith, saidOp, SAID_LIMITS,
} from '../src/memory/store.js';
import { apply, applyExtraction, parseLooseJson, renderHandoff, transcriptLine, takeChunk, extractPrompt, dailyPrompt, dayLabel, thingsSection } from '../src/memory/memory.js';
import { dayMark } from '../src/clock.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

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
  assert.match(renderPerson(a), /^\[qq:42 · 聊过 · 私聊 2 次[^\n]*\] 满满，也叫 阿满\n  印象：大学室友/);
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

test('the consolidation sees 还没了的事 as she is shown them (today first, then the list within the budget), not every stored one; a done that matches nothing fails softly', async () => {
  const h = harness({ llmReply: JSON.stringify({ open: [{ action: 'done', oldText: '没有这一条' }, { action: 'replace', oldText: '也没有', content: '随便写点什么东西' }] }) });
  const { mkdirSync } = await import('node:fs');
  const dir = join(h.home, 'memory'); mkdirSync(dir, { recursive: true });
  const now = Date.now();
  const due = (d) => { const t = new Date(now + d * 864e5); return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`; };
  const open = [
    ...Array.from({ length: 30 }, (_, i) => ({ id: `o${String(i + 1).padStart(4, '0')}`, text: `第 ${i} 件很长很长很长很长很长的事情要做`, at: now - (30 - i) * 60000, due: '' })),
    { id: 'o0031', text: '他说今天交报告', at: now - 5 * 864e5, due: due(0) },
    { id: 'o0032', text: '他说过几天搬家', at: now - 5 * 864e5, due: due(5) },
  ];
  writeFileSync(join(dir, 'memory.json'), JSON.stringify({ ...emptyMemory(), open, oseq: 32 }));
  apply(h.ctx, { home: h.home, consolidateEveryLines: 1000, limits: { open: 100 } });
  h.emit('s1', 'user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: '在吗' }] }, { surfaceOp: 'append' });
  const r = await h.services.dotMemory.consolidate({ reason: 'manual' });
  assert.ok(r.ok);
  assert.equal(r.report.errors.length, 2, 'unmatched done / replace: errors in the report, nothing thrown');
  const ask = h.calls[0].messages[0].content[0].text;
  const part = ask.split('=== 已有：还没了的事 ===\n')[1].split('\n=== ')[0].split('\n');
  assert.equal(part[0], '- 他说今天交报告（到 ' + dayMark(new Date(`${due(0)}T00:00:00`).getTime()) + '）', 'due today first');
  assert.match(part[1], /^- 他说过几天搬家/, 'then the dated ones');
  assert.match(part[2], /^- 第 29 件/, 'then the newest');
  assert.ok(part.length < 8, 'within the budget');
  assert.doesNotMatch(ask, /第 0 件/);
  assert.equal(JSON.parse(readFileSync(join(dir, 'memory.json'), 'utf8')).open.length, 32, 'all still stored');
});

test('0.23 memory.json: the shelf is folded into 还没了的事 (and runs out like the rest), owed is dropped; the tool notes shelve / restore are gone', async () => {
  const now = Date.now();
  const legacy = { version: 2, gen: 4, owner: [], self: [], people: {}, merges: [], oseq: 3,
    open: [{ id: 'o0001', text: '她答应陪他看新番', at: now - 864e5, due: '', owed: true }],
    shelved: [{ id: 'o0002', text: '他说想换个机械键盘', at: now - 2 * 864e5, due: '', owed: false, shelvedAt: now }, { id: 'o0003', text: '很久以前的一件事', at: now - 60 * 864e5, due: '', owed: true, shelvedAt: now - 30 * 864e5 }] };
  const m = normalizeMemory(legacy);
  assert.equal('shelved' in m, false);
  assert.deepEqual(m.open.map((x) => x.id), ['o0001', 'o0002', 'o0003']);
  assert.ok(m.open.every((x) => !('owed' in x) && !('shelvedAt' in x)));
  const h = harness();
  const { mkdirSync } = await import('node:fs');
  const dir = join(h.home, 'memory'); mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'memory.json'), JSON.stringify(legacy));
  apply(h.ctx, { home: h.home });
  const saved = JSON.parse(readFileSync(join(dir, 'memory.json'), 'utf8'));
  assert.deepEqual(saved.open.map((x) => x.id), ['o0001', 'o0002'], 'the long-untouched one ran out on load');
  assert.equal('shelved' in saved, false);
  assert.doesNotMatch(readFileSync(join(dir, 'memory.md'), 'utf8'), /搁着的（|答应过/);
  assert.equal('shelved' in h.services.dotMemory.status(), false);
  assert.doesNotMatch(await h.services.dotMemory.command('memory'), /shelved/);
  const tool = h.tools.memory;
  assert.deepEqual(tool.parameters.properties.action.enum, ['add', 'replace', 'remove', 'done']);
  assert.equal('owed' in tool.parameters.properties, false);
  for (const action of ['shelve', 'restore']) {
    const r = await tool.execute({ target: 'open', action, oldText: '键盘' });
    assert.ok(r.ok && /没有了/.test(r.note));
  }
  const r = await tool.execute({ target: 'open', action: 'add', content: '06-22 她答应老贺寄画册', owed: true });
  assert.ok(r.ok);
  const added = JSON.parse(readFileSync(join(dir, 'memory.json'), 'utf8')).open.at(-1);
  assert.equal(added.text, '06-22 她答应老贺寄画册'); assert.equal('owed' in added, false);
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
  assert.match(renderHandoff([{ at: 0, who: 'owner', text: '在吗' }, { at: 0, who: 'her', to: 'owner', text: '在' }], 2), /第 2 段[\s\S]*最后几句[\s\S]*他：在吗[\s\S]*我：在/);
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

// A stand-in embedder for the harness: character counts, so overlapping words are near.
export const charEmbedder = () => Promise.resolve({
  embed: async (texts) => texts.map((t) => { const v = new Float32Array(64); for (const ch of t) v[ch.codePointAt(0) % 64] += 1; return v; }),
  rerank: null,
});
// What she knows about him, as saved.
const aboutHim = (h) => { try { return JSON.parse(readFileSync(join(h.home, 'memory', 'memory.json'), 'utf8')).owner; } catch { return []; } };
function harness({ llmReply = '{}', recall = false } = {}) {
  const reply = typeof llmReply === 'function' ? llmReply : () => llmReply;
  process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'dsh-'));
  // Automatic recall has its own tests (recall.test.js); here it must not install anything.
  writeFileSync(join(process.env.DSH_HOME, 'dsh-memory.json'), JSON.stringify({ recall: { backend: recall ? 'local' : 'off' } }));
  const home = join(mkdtempSync(join(tmpdir(), 'home-')), 'dot');
  const listeners = [], contexts = [], tools = {}, effects = [], injected = [], archived = [], audit = [];
  const qqSent = new Set(), groupSeen = new Set(), pendingSends = new Map(), turn = new Map(); // stand-ins for dsh-dot/qq and dsh-dot/dot, who say what went out
  let session = 's1'; let tokens = 1000; let frozen = 0, released = 0;
  const agents = new Map();
  const agentFor = (id) => agents.get(id) ?? agents.set(id, { session: { id }, inject: (m) => injected.push({ id, m }) }).get(id);
  const services = {
    dshDot: { session: () => session, setSession: (id) => { session = id; }, retired: (id) => id === 'errand', isIm: () => false, freeze: () => { frozen++; return () => { released++; }; } },
    sessionController: { create: async () => ({ sessionId: 's2' }), rename: async () => ({}), resolveAgent: async (id) => ({ agent: agentFor(id) }) },
    workspaceRegistry: { archiveSession: async (id) => { archived.push(id); } },
    agents: { get: (id) => agentFor(id) },
    tokenMeter: { measure: () => ({ totalTokens: tokens }) },
    dshQq: { owner: '7', onSent: (fn) => { qqSent.add(fn); return () => qqSent.delete(fn); }, onGroupSeen: (fn) => { groupSeen.add(fn); return () => groupSeen.delete(fn); } },
    dshComputer: { audit: (e) => audit.push(e) },
  };
  const calls = [], warns = [];
  const ctx = {
    logger: () => ({ info() {}, warn: (m) => warns.push(m), error() {} }),
    on: (name, fn) => { if (name === 'session/event') listeners.push(fn); },
    effect(fn) { effects.push(fn()); },
    get: (n) => services[n],
    provide(n, v) { services[n] = v; },
    inject(deps, fn) { fn({ systemPrompt: { context: (c) => contexts.push(c) }, tools: { register: (t) => { tools[t.name] = t; return () => {}; } }, effect: (f) => { effects.push(f()); }, on: (...a) => ctx.on(...a) }); },
    llm: { stream: (opts) => { calls.push(opts); return (async function* () { yield { type: 'text-delta', text: reply(opts) }; yield { type: 'finish', reason: { kind: 'stop' } }; })(); } },
    agentDefaultModel: { currentSelection: () => ({ provider: 'p', model: 'deepseek-v4-flash' }) },
  };
  const emit = (id, type, data, extra = {}) => {
    listeners.forEach((fn) => fn({ id, header: { cwd: home } }, { type, data, ...extra }));
    // What the other components do in the product: dsh-dot/qq tells what a qq_send put out; dsh-dot/dot reports the
    // answer of a turn he opened on the desktop (a QQ turn's answer goes out through QQ, and is told there).
    const st = turn.get(id) ?? {};
    if (type === 'turn/start') turn.set(id, {});
    if (type === 'user/message' && data?.source?.kind === 'user') turn.set(id, { ...st, desktop: !String(data.source.rpcId ?? '').startsWith('qq-') });
    if (type === 'user/message' && data?.source?.kind === 'schedule') turn.set(id, { ...st, scheduled: true });
    if (type === 'tool/call' && data?.name === 'qq_send') pendingSends.set(data.callId, { ...JSON.parse(data.arguments ?? '{}'), __at: Date.now() });
    if (type === 'tool/result' && pendingSends.has(data?.message?.toolCallId)) {
      const args = pendingSends.get(data.message.toolCallId); pendingSends.delete(data.message.toolCallId);
      const failed = data.isError || data.message?.isError;
      const said = Array.isArray(data.meta?.said) ? data.meta.said : String(args.text ?? '').split(/<sep\s*\/>|\n/i).map((x) => x.trim()).filter(Boolean).slice(0, Number(/^sent (\d+)/.exec(data.message?.content?.[0]?.text ?? '')?.[1] ?? 99));
      const images = Array.isArray(data.meta?.images) ? data.meta.images : [].concat(args.images ?? []).slice(0, Number(data.meta?.imagesSent ?? 99));
      if (!failed && (said.length || images.length)) { turn.set(id, { ...st, sent: true }); qqSent.forEach((fn) => fn({ to: args.to === 'owner' ? 'user:7' : String(args.to), toOwner: args.to === 'owner', said, images, at: args.__at })); }
    }
    if (type === 'assistant/message') turn.set(id, { ...st, last: data?.message?.content?.[0]?.text ?? '' });
    if (type === 'turn/end') { turn.delete(id); if (st.desktop && !st.sent && st.last && !/^DOT_SILENT/.test(st.last) && id !== 'errand') services.dotMemory?.herSaid?.({ session: id, text: st.last }); }
  };
  return { ctx, home, services, contexts, tools, injected, archived, audit, calls, warns, emit, effects, groupSeen: (e) => groupSeen.forEach((fn) => fn(e)), qqSent: (m) => qqSent.forEach((fn) => fn(m)), recallEmbedder: charEmbedder, get session() { return session; }, set tokens(n) { tokens = n; }, get frozen() { return [frozen, released]; } };
}
const msg = (text) => ({ message: { content: [{ type: 'text', text }] } });
const say = (h, text) => { h.emit('s1', 'turn/start', {}); h.emit('s1', 'user/message', { source: { kind: 'user' }, content: [{ type: 'text', text }] }, { surfaceOp: 'append' }); h.emit('s1', 'assistant/message', msg('嗯')); h.emit('s1', 'turn/end', {}); };

test('transcript: what he said, what she really sent over QQ, phone and errand notes; the errand is not her conversation', async () => {
  const h = harness({ recall: true });
  apply(h.ctx, { home: h.home, consolidateEveryLines: 1000, recallEmbedder: h.recallEmbedder, recallMinQueryLength: 0 });
  h.emit('s1', 'turn/start', {});
  h.emit('s1', 'user/message', { source: { kind: 'user', rpcId: 'qq-1' }, content: [{ type: 'text', text: '下周六我搬家' }] }, { surfaceOp: 'append' });
  h.emit('s1', 'tool/call', { callId: 'c1', name: 'qq_send', arguments: JSON.stringify({ to: 'owner', text: '搬去哪<sep/>要帮忙吗' }) });
  h.emit('s1', 'tool/result', { message: { toolCallId: 'c1', content: [{ type: 'text', text: 'sent 2 message(s)' }] }, meta: { sent: 2, said: ['搬去哪', '要帮忙吗'], imagesSent: 0 } });
  h.emit('s1', 'assistant/message', msg('回了'));
  h.emit('s1', 'turn/end', {});
  h.emit('s1', 'user/message', { source: { kind: 'dsh-dot', form: 'errand-note' }, content: [{ type: 'text', text: '[刚才拿起手机看了一眼] 小黑盒有人回复我\n（这是你自己刚做过的事…）' }] }, { surfaceOp: 'append' });
  h.emit('errand', 'user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: '不该记' }] }, { surfaceOp: 'append' });
  await wait(10);
  const lines = readFileSync(join(h.home, 'memory', 'transcript.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(lines.map((l) => [l.who, l.text]), [['owner', '下周六我搬家'], ['her', '搬去哪 / 要帮忙吗'], ['note', '[刚才拿起手机看了一眼] 小黑盒有人回复我']]);
  const mem = h.services.dotMemory;
  assert.equal(mem.status().people, 1, 'sending to the owner touched his card');
  // standing context: empty until there is something
  assert.equal(h.contexts[0].text({ agent: { session: { id: 's1', header: { cwd: h.home } } } }), '');
  const found = await h.tools.recall.execute({ query: '下周六搬家' });
  assert.match(found.found, /相关原话[\s\S]*— \d\d-\d\d 周. · 今天\n\d\d:\d\d 他：下周六（=\d\d-\d\d）我搬家\n我：搬去哪 \/ 要帮忙吗/);
});

test('consolidation and handoff: notes written first (nothing held meanwhile), the new conversation made whole before the old one is archived, its last lines carried over, deliveries frozen for the move', async () => {
  const reply = JSON.stringify({ open: [{ action: 'add', content: '他问她搬家那天能不能帮忙，还没定时间', owed: false }] });
  const h = harness({ llmReply: reply });
  apply(h.ctx, { home: h.home, handoffTokens: 100000, minTokensBetweenHandoffs: 1000, consolidateEveryLines: 1000 });
  h.emit('s1', 'turn/start', {});
  h.emit('s1', 'user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: '下周六我搬家' }] }, { surfaceOp: 'append' });
  h.emit('s1', 'assistant/message', msg('搬去哪'));
  h.tokens = 150000;
  h.emit('s1', 'turn/end', {});
  await wait(50);
  assert.deepEqual(h.archived, ['s1']);
  assert.equal(h.session, 's2');
  assert.deepEqual(h.frozen, [1, 1]);
  assert.equal(h.injected.length, 1);
  assert.equal(h.injected[0].id, 's2');
  assert.match(h.injected[0].m.content[0].text, /第 2 段[\s\S]*最后几句[\s\S]*他：下周六（=\d\d-\d\d）我搬家\n  \[[^\]]+\] 我：搬去哪$/);
  assert.equal(h.calls.length, 1, 'one consolidation call, no handoff text to write');
  assert.match(h.calls[0].messages[0].content[0].text, /=== 这段时间的记录 ===\n[^\n]*他：下周六（=\d\d-\d\d）我搬家/);
  const ctxText = h.contexts[0].text({ agent: { session: { id: 's2', header: { cwd: h.home } } } });
  assert.match(ctxText, /还没了的事[^\n]*\n- 他问她搬家那天/);
  assert.equal(h.contexts[0].text({ agent: { session: { id: 'errand', header: { cwd: h.home } } } }), '', 'errands do not get her notes');
  assert.ok(existsSync(join(h.home, 'memory', 'memory.md')));
  assert.match(await h.services.dotMemory.command('memory'), /第 2 段/);
});

test('a handover that cannot finish leaves her where she was: no new conversation, or one that cannot be reached, and the old one stays current and is not archived', async () => {
  for (const broken of ['create', 'resolve']) {
    const h = harness({ llmReply: '{}' });
    const svc = h.ctx.get('sessionController');
    if (broken === 'create') svc.create = async () => { throw new Error('quota'); };
    else svc.resolveAgent = async () => ({ error: 'gone' });
    let frozenDuringCall = -1;
    const stream = h.ctx.llm.stream;
    h.ctx.llm.stream = (o) => { frozenDuringCall = h.frozen[0]; return stream(o); };
    apply(h.ctx, { home: h.home, handoffTokens: 100000, minTokensBetweenHandoffs: 1000, consolidateEveryLines: 1000 });
    h.emit('s1', 'turn/start', {});
    h.emit('s1', 'user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: '在吗' }] }, { surfaceOp: 'append' });
    h.tokens = 150000;
    h.emit('s1', 'turn/end', {});
    await wait(50);
    assert.equal(h.session, 's1', broken);
    assert.deepEqual(h.archived, broken === 'resolve' ? ['s2'] : [], `${broken}: the old one is not archived; a new one she never moved into is`);
    assert.equal(h.services.dotMemory.status().gen, 1, `${broken}: the generation does not count`);
    assert.equal(frozenDuringCall, 0, 'the consolidation ran before anything was held');
    assert.deepEqual(h.frozen, [1, 1], 'held for the move, and let go');
  }
});

test('which session is her conversation is dot\'s to say: what is said in a session opened by hand in her home is not hers to remember, and it is never handed over', async () => {
  const h = harness({ llmReply: '{}' });
  h.services.dshDot.hers = (id) => id === 's1';
  apply(h.ctx, { home: h.home, handoffTokens: 100000, minTokensBetweenHandoffs: 1000, consolidateEveryLines: 1000 });
  h.tokens = 150000;
  h.emit('m1', 'turn/start', {});
  h.emit('m1', 'user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: '在吗，测试一下' }] }, { surfaceOp: 'append' });
  h.emit('m1', 'turn/end', {});
  await wait(50);
  assert.equal(h.services.dotMemory.status().sinceCursor, 0, 'nothing of it is on her record');
  assert.deepEqual(h.archived, [], 'nor handed over');
  assert.equal(h.contexts[0].text({ agent: { session: { id: 'm1', header: { cwd: h.home } } } }), '', 'nor given her notes');
  h.emit('s1', 'user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: '在吗' }] }, { surfaceOp: 'append' });
  assert.equal(h.services.dotMemory.status().sinceCursor, 1);
});

test('consolidation waits for a batch: nothing at 119 new lines, one call at 120', async () => {
  const h = harness({ llmReply: '{}' });
  apply(h.ctx, { home: h.home });
  const turn = (i) => { h.emit('s1', 'turn/start', {}); h.emit('s1', 'user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: `第 ${i} 句话` }] }, { surfaceOp: 'append' }); h.emit('s1', 'assistant/message', msg(`回第 ${i} 句`)); h.emit('s1', 'turn/end', {}); };
  for (let i = 0; i < 59; i++) turn(i);
  h.emit('s1', 'turn/start', {}); h.emit('s1', 'user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: '再一句' }] }, { surfaceOp: 'append' }); h.emit('s1', 'turn/end', {});
  await wait(400);
  assert.equal(h.calls.length, 0, '119 lines: not yet');
  turn(99);
  await wait(400);
  assert.equal(h.calls.length, 1);
  assert.equal(h.services.dotMemory.status().sinceCursor, 0);
});

test('people cards for the people who wake her; owner excluded', () => {
  const h = harness();
  apply(h.ctx, { home: h.home });
  const mem = h.services.dotMemory;
  mem.touch({ handles: ['qq:42'], platform: 'qq', name: '阿满', tier: 'talked', kind: 'group' });
  mem.setOwner('qq:7', '宽');
  assert.match(mem.cardsFor([{ handles: ['qq:42'] }, { handles: ['qq:42'] }, { handles: ['qq:7'] }]), /^\[qq:42 · 聊过 · 群里说话 1 次 · [^\]]*\] 阿满$/);
  assert.ok(!mem.cardsFor([{ handles: ['qq:7'] }]));
  // where it was said comes first, then who said it; his card never; a group named like a person stays a group
  mem.touch({ handles: ['qq:group:9'], platform: 'qq', name: '阿满', kind: null });
  const cards = mem.cardsFor([{ by: 'qq:42', places: ['qq:group:9'], handles: ['qq:42'] }, { by: 'qq:7', places: ['qq:group:9'] }]).split('\n');
  assert.match(cards[0], /^\[qq:group:9 · 一个群[^\]]*\] 阿满$/);
  assert.match(cards[1], /^\[qq:42 · 聊过[^\]]*\] 阿满$/);
  assert.equal(cards.length, 2);
  assert.deepEqual(mem.ownerNames(), ['宽']);
});

test('a group as she sees it: every message counted (and the ones that @ her), written down at most once a minute; what she sent there counted by the messages that arrived; the group list names them', async () => {
  const h = harness();
  apply(h.ctx, { home: h.home });
  const mem = h.services.dotMemory;
  const file = join(h.home, 'memory', 'memory.json');
  const onDisk = () => Object.values(JSON.parse(readFileSync(file, 'utf8')).people).find((p) => p.handles.includes('qq:group:9'));
  const t0 = Date.now();
  for (let i = 0; i < 5; i++) h.groupSeen({ groupId: '9', userId: String(40 + i), mentioned: i === 3, at: t0 + i });
  assert.match(mem.card('qq:group:9'), /^\[qq:group:9 · 一个群 · 看到群里说话 5 次，有人 @ 你 1 次 · 上次 刚才\]$/);
  assert.equal(existsSync(file) ? onDisk() : undefined, undefined, 'not written for each line');
  assert.equal(mem.resolve({ handles: ['qq:40'] }), null, 'no card for the people who only talked there');
  // what she sent: her qq_send (each bubble and picture a message there), and another way out (herSaid)
  h.qqSent({ to: 'group:9', said: ['好', '我看看'], images: ['face:14'], at: t0 + 10 });
  mem.herSaid({ session: 's1', text: '来了', to: 'group:9' });
  assert.match(mem.card('qq:group:9'), /你在群里说 4 次/);
  assert.equal(onDisk().counts.seen, 5, 'written with the next save');
  // the group list: a card for each, the name as it is now first, the old one kept
  mem.syncGroups('qq', [{ gid: '9', name: '周末跑团' }, { gid: '10', name: '公司群' }]);
  mem.syncGroups('qq', [{ gid: '9', name: '周末跑团（新）' }]);
  mem.syncGroups('qq', [{ gid: '9', name: '周末跑团' }]);
  assert.deepEqual(mem.resolve({ handles: ['qq:group:9'] }).names, ['周末跑团', '周末跑团（新）']);
  assert.equal(mem.resolve({ handles: ['qq:group:10'] }).counts.seen, undefined, 'being listed is not seen');
  for (const d of h.effects) if (typeof d === 'function') d();
});

test('what she sees in her groups goes to disk a minute after the first count, and when the counting ends (the disposer) — not line by line', () => {
  const h = harness();
  apply(h.ctx, { home: h.home });
  const file = join(h.home, 'memory', 'memory.json');
  const seenOnDisk = () => (existsSync(file) ? Object.values(JSON.parse(readFileSync(file, 'utf8')).people).find((p) => p.handles.includes('qq:group:9'))?.counts.seen : undefined);
  mock.timers.enable({ apis: ['setTimeout'] }); // only the timer the counting sets from here on: the clock is the test's
  try {
    h.groupSeen({ groupId: '9', userId: '40', at: 1 });
    h.groupSeen({ groupId: '9', userId: '41', at: 2 });
    mock.timers.tick(59_999);
    assert.equal(seenOnDisk(), undefined, 'not yet');
    mock.timers.tick(1);
    assert.equal(seenOnDisk(), 2, 'a minute after the first: on disk');
    h.groupSeen({ groupId: '9', userId: '42', at: 3 });
    mock.timers.tick(30_000);
    assert.equal(seenOnDisk(), 2, 'the next minute has its own timer');
    // the counting ends (dsh disposes the plugin's effects): what is counted is written then, without waiting
    for (const d of h.effects) if (typeof d === 'function') d();
    assert.equal(seenOnDisk(), 3);
    mock.timers.tick(60_000);
    h.groupSeen({ groupId: '9', userId: '43', at: 4 });
    assert.equal(h.services.dotMemory.resolve({ handles: ['qq:group:9'] }).counts.seen, 3, 'and no longer listening');
  } finally { mock.timers.reset(); }
});

test('her memory tool takes the target say takes: group:<n> and user:<n> find the card by its handle, and a group with no card yet gets one for his words', async () => {
  const h = harness();
  apply(h.ctx, { home: h.home });
  const mem = h.services.dotMemory, tool = h.tools.memory;
  mem.setOwner('qq:7', '宽');
  mem.touch({ handles: ['qq:12345'], platform: 'qq', name: '阿满', tier: 'talked', kind: 'dm' });
  mem.touch({ handles: ['qq:group:123456'], platform: 'qq', name: '周末跑团', kind: null });
  let lines = [{ text: '@我 这个群里没我允许不准说话', channel: 'qq-group', messageId: '501', place: 'qq:group:123456', at: 1 }];
  h.services.dshDot.hisLines = () => lines;
  const r = await tool.execute({ target: 'said', person: 'group:123456', action: 'add', quote: '这个群里没我允许不准说话' });
  assert.deepEqual([r.ok, r.card, r.handle], [true, '周末跑团', 'qq:group:123456']);
  assert.ok((await tool.execute({ target: 'person', person: 'group:123456', action: 'add', content: '跑步的群，周末约跑' })).ok);
  assert.ok((await tool.execute({ target: 'person', person: 'user:12345', action: 'add', content: '大学室友，话少' })).ok);
  assert.match(mem.card('qq:12345'), /印象：大学室友，话少/);
  assert.match(mem.card('qq:group:123456'), /印象：跑步的群[\s\S]*他交代过/);
  // a group he names before she is in it, the way say names it: its card is made then, as for qq:group:<n>
  lines = [{ text: '下周拉你进 654321 那个群，进去别说话', channel: 'qq', at: 2 }];
  const made = await tool.execute({ target: 'said', person: 'group:654321', action: 'add', quote: '进去别说话' });
  assert.deepEqual([made.ok, made.handle], [true, 'qq:group:654321']);
  assert.equal(mem.resolve({ handles: ['qq:group:654321'] }).kind, 'place');
  assert.equal((await tool.execute({ target: 'said', person: 'group:765432', action: 'add', quote: '不在他话里' })).ok, false);
  assert.equal(mem.resolve({ handles: ['qq:group:765432'] }), null, 'a refusal leaves no card');
  // an impression is for a card that exists: none is made for one
  assert.match((await tool.execute({ target: 'person', person: 'group:765432', action: 'add', content: '没去过的群' })).error, /不认识 group:765432/);
  // a name that is only digits is still found by name
  mem.touch({ handles: ['qq:99'], platform: 'qq', name: '20202020', tier: 'talked', kind: 'dm' });
  assert.ok((await tool.execute({ target: 'person', person: '20202020', action: 'add', content: '名字是一串数字的人' })).ok);
});

test('his words on a card, by her memory tool: only in a turn he spoke in, as he said them, group words on that group; a group he told her about before she is in it gets its card; a receipt and an audit line with the words; recall finds them', async () => {
  const h = harness();
  apply(h.ctx, { home: h.home });
  const mem = h.services.dotMemory, tool = h.tools.memory;
  mem.setOwner('qq:7', '宽');
  mem.touch({ handles: ['qq:42'], platform: 'qq', name: '阿满', tier: 'talked', kind: 'dm' });
  mem.touch({ handles: ['qq:group:9'], platform: 'qq', name: '周末跑团', kind: null });
  let lines = [];
  h.services.dshDot.hisLines = () => lines;
  // not a turn of his: nothing to keep
  assert.match((await tool.execute({ target: 'said', person: '周末跑团', action: 'add', quote: '不准说话' })).error, /这一轮里没有他的话/);
  // his words in group 9: on group 9 only
  lines = [{ text: '@我 这个群里没我允许不准说话，被@也不行', channel: 'qq-group', messageId: '501', place: 'qq:group:9', at: 1 }];
  assert.match((await tool.execute({ target: 'said', person: '阿满', action: 'add', quote: '不准说话' })).error, /他这一轮的话是在 qq:group:9 里说的/);
  assert.match((await tool.execute({ target: 'said', person: '阿满', action: 'remove', oldText: '钱' })).error, /只能记在那张卡上/, 'a remove too');
  assert.match((await tool.execute({ target: 'said', person: '周末跑团', action: 'add', quote: '没我允许不准乱说话' })).error, /not his words from this turn/);
  const r = await tool.execute({ target: 'said', person: '周末跑团', action: 'add', quote: '这个群里没我允许不准说话，被@也不行' });
  assert.deepEqual([r.ok, r.card, r.handle, r.kept, r.excerpt], [true, '周末跑团', 'qq:group:9', '这个群里没我允许不准说话，被@也不行', true]);
  assert.match(tool.output.render({}, r)[0].text, /^memory: \[qq:group:9\] 周末跑团：这个群里没我允许不准说话，被@也不行（摘录）$/);
  const line = h.audit.find((e) => e.event === 'memory-said');
  assert.deepEqual([line.handle, line.action, line.text, line.excerpt, line.from], ['qq:group:9', 'add', '这个群里没我允许不准说话，被@也不行', true, { channel: 'qq-group', messageId: '501', place: 'qq:group:9' }], 'the audit line has his words and where they came from');
  assert.match(mem.card('qq:group:9'), /他交代过（.*在群里，摘录）：这个群里没我允许不准说话，被@也不行/);
  // a group he talks about before she is in it: its card is made then; a refusal makes none
  lines = [{ text: '下周拉你进 123456 那个群，进去别说话', channel: 'qq', at: 2 }];
  assert.ok((await tool.execute({ target: 'said', person: 'qq:group:123456', action: 'add', quote: '进去别说话' })).ok);
  assert.equal(mem.resolve({ handles: ['qq:group:123456'] }).kind, 'place');
  assert.equal((await tool.execute({ target: 'said', person: 'qq:group:777', action: 'add', quote: '不在他话里' })).ok, false);
  assert.equal(mem.resolve({ handles: ['qq:group:777'] }), null);
  assert.match((await tool.execute({ target: 'said', person: '宽', action: 'add', quote: '进去别说话' })).error, /target=owner/);
  // a name two cards share: which ones, for her to pick
  mem.touch({ handles: ['qq:group:10'], platform: 'qq', name: '阿满', kind: null });
  assert.match((await tool.execute({ target: 'person', person: '阿满', action: 'add', content: '大学室友，人很好' })).error, /2 cards go by "阿满": u\d+ \(qq:42\); u\d+ \(qq:group:10\)/);
  // an impression on a group, by her; on record
  assert.ok((await tool.execute({ target: 'person', person: 'qq:group:9', action: 'add', content: '跑步的群，周末约跑' })).ok);
  assert.deepEqual(h.audit.filter((e) => e.event === 'memory-tool' && e.target === 'person').map((e) => e.text), ['跑步的群，周末约跑']);
  // recall finds his words
  assert.match((await h.tools.recall.execute({ query: '不准说话' })).found, /认识的人和群：\n\[qq:group:9 · 一个群[^\]]*\] 周末跑团\n/);
});

test('people and groups counted apart: the panel, /dot people, the consolidation\'s list and what it may write', async () => {
  const h = harness();
  apply(h.ctx, { home: h.home });
  const mem = h.services.dotMemory;
  mem.touch({ handles: ['qq:42'], platform: 'qq', name: '阿满', tier: 'talked', kind: 'group' });
  mem.touch({ handles: ['qq:group:9'], platform: 'qq', name: '周末跑团', kind: null });
  mem.syncFriends('qq', [{ uid: '5', nickname: '老同学' }]);
  const p = await mem.panel();
  assert.deepEqual([p.people, p.contacts, p.places], [1, 1, 1]);
  const out = await mem.command('people');
  assert.match(out, /^people: 1 \(\+1 friends never talked to\) · groups: 1 ·/);
  assert.match(out, /\ngroups:\n\[qq:group:9 · 一个群 · 上次 刚才\] 周末跑团$/);
  // the consolidation reads people only, and does not write on a group even when it names one
  const m = emptyMemory();
  const run = touchPerson(m, { handles: ['qq:group:9'], platform: 'qq', name: '周末跑团', kind: null });
  const r = applyExtraction(m, { people: [{ id: run.id, impression: '很吵的群' }, { platform: 'qq', name: '周末跑团', impression: '群里有个人也叫这个名字，爱聊跑步' }] });
  assert.equal(run.impression, '');
  assert.equal(r.people, 1, 'the second is someone new by that name, a person');
  assert.equal(Object.values(m.people).filter((x) => x.kind === 'place').length, 1);
  assert.deepEqual(run.said, []);
});

test('one registry across apps: a phone name and a QQ number become one person through the friend list; the owner is recognised on any channel', () => {
  const m = emptyMemory();
  setOwner(m, 'qq:919', '');
  // her phone shows "宽" before anything ties it to the number: a second card
  const phoneKuan = touchPerson(m, { handles: ['qq:name:宽'], platform: 'qq', name: '宽', kind: 'dm' });
  assert.notEqual(phoneKuan.tier, 'owner');
  const amanQq = touchPerson(m, { handles: ['qq:42'], platform: 'qq', name: '阿满', kind: 'group' });
  touchPerson(m, { handles: ['xiaoheihe:name:阿满'], platform: 'xiaoheihe', name: '阿满', tier: 'seen', kind: 'like' });
  // the friend list: remark 宽 is 919; two friends share the remark 小王 (no name handle for them)
  const r = syncFriends(m, 'qq', [{ uid: '919', nickname: 'awwaw', remark: '宽' }, { uid: '42', nickname: '阿满', remark: '' }, { uid: '1', nickname: 'a', remark: '小王' }, { uid: '2', nickname: 'b', remark: '小王' }]);
  assert.equal(r.merged, 1);
  const owner = resolvePerson(m.people, { handles: ['qq:name:宽'] });
  assert.equal(owner.tier, 'owner', 'the phone name now resolves to the owner');
  assert.deepEqual(owner.handles.sort(), ['qq:919', 'qq:name:awwaw', 'qq:name:宽'].sort());
  assert.equal(owner.counts.dm, 1, 'the phone card\'s counts moved over');
  assert.equal(resolvePerson(m.people, { platform: 'qq', name: '小王' }), null, 'ambiguous name: nobody');
  assert.equal(resolvePerson(m.people, { handles: ['qq:name:阿满'] }), amanQq);
  // the same name on another app is a different card until something says otherwise
  const hb = resolvePerson(m.people, { handles: ['xiaoheihe:name:阿满'] });
  assert.notEqual(hb, amanQq);
  // the model notices: not the owner → merged at once
  assert.ok(proposeMerge(m, amanQq.id, hb.id, { why: '他在 QQ 里说小黑盒那个号是他' }).ok);
  assert.deepEqual(resolvePerson(m.people, { handles: ['xiaoheihe:name:阿满'] }).id, amanQq.id);
  // a merge into the owner waits for approval
  const stranger = touchPerson(m, { handles: ['wechat:name:K'], platform: 'wechat', name: 'K' });
  const pend = proposeMerge(m, owner.id, stranger.id, { why: '猜的' });
  assert.match(pend.pending, /^m\d+$/);
  assert.notEqual(resolvePerson(m.people, { handles: ['wechat:name:K'] }).tier, 'owner');
  assert.ok(approveMerge(m, pend.pending).ok);
  assert.equal(resolvePerson(m.people, { handles: ['wechat:name:K'] }).tier, 'owner');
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
  assert.match(renderPerson(m.people.u0099), /^\[wechat:name:老王 · 聊过 · [^\]]*\] 老王$/);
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

test('friend list: a remark two numbers share ties neither; a card that already has another number is never merged into or given this one', () => {
  const m = emptyMemory();
  syncFriends(m, 'qq', [{ uid: '1', nickname: 'a', remark: '小王' }]);
  const first = resolvePerson(m.people, { handles: ['qq:1'] });
  assert.ok(first.handles.includes('qq:name:小王'));
  // another friend remarked 小王 (the first one is off the list this time): a card of its own, not a second number on the first
  syncFriends(m, 'qq', [{ uid: '2', nickname: 'b', remark: '小王' }]);
  const second = resolvePerson(m.people, { handles: ['qq:2'] });
  assert.notEqual(second, first);
  assert.deepEqual(first.handles.filter((h) => /^qq:\d+$/.test(h)), ['qq:1']);
  // a number met in a group first, then on the list under a remark another card's name handle holds: no merge
  const third = touchPerson(m, { handles: ['qq:3'], platform: 'qq', name: 'c', kind: 'group' });
  const r = syncFriends(m, 'qq', [{ uid: '3', nickname: 'c', remark: '小王' }]);
  assert.equal(r.merged, 0);
  assert.ok(m.people[third.id] && m.people[first.id]);
  // both on the list under one remark: still two cards
  assert.equal(syncFriends(m, 'qq', [{ uid: '1', remark: '小王' }, { uid: '2', remark: '小王' }]).merged, 0);
  assert.equal(Object.values(m.people).filter((p) => p.handles.some((h) => /^qq:[12]$/.test(h))).length, 2);
  // a card from a phone name alone still gets its number
  const phone = touchPerson(m, { handles: ['qq:name:阿满'], platform: 'qq', name: '阿满' });
  syncFriends(m, 'qq', [{ uid: '42', nickname: '阿满', remark: '' }]);
  assert.ok(phone.handles.includes('qq:42'));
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

test('backfill: the conversation from before memory was installed is read once from the session log', async () => {
  const { transcriptFromEvents } = await import('../src/memory/memory.js');
  const events = [
    { type: 'user/message', time: 1, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '我下周搬家' }] } },
    { type: 'tool/call', time: 2, data: { callId: 'c1', name: 'qq_send', arguments: JSON.stringify({ to: 'owner', text: '搬哪' }) } },
    { type: 'tool/result', time: 3, data: { message: { toolCallId: 'c1', content: [{ type: 'text', text: 'sent 1 message(s)' }] } } },
    { type: 'assistant/message', time: 3, data: { message: { content: [{ type: 'text', text: 'DOT_SILENT' }] } } },
    { type: 'user/message', time: 4, data: { source: { kind: 'dsh-dot', form: 'phone-check' }, content: [{ type: 'text', text: '[拿起手机]' }] } },
  ];
  assert.deepEqual(transcriptFromEvents(events, 's1').map((l) => [l.who, l.text]), [['owner', '我下周搬家'], ['her', '搬哪']]);
  const h = harness({ llmReply: JSON.stringify({ open: [{ action: 'add', content: '他说下周搬家，还没说搬哪' }] }) });
  h.services.sessionQuery = { readSession: async () => ({ events }) };
  apply(h.ctx, { home: h.home });
  const r = await h.services.dotMemory.consolidate({ reason: 'manual' });
  assert.ok(r.ok);
  assert.match(h.calls[0].messages[0].content[0].text, /他：我下周搬家[\s\S]*我：搬哪/);
  assert.equal(h.services.dotMemory.status().open, 1);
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

test('daily diary: its own call about today, only when anything happened; headed by the day; herLife is the self bank', async () => {
  const h = harness({ llmReply: JSON.stringify({ diary: '今天没什么事。晚上在小黑盒看了几个角色卡帖，有一个写记忆的挺细，记下了。他没来。' }) });
  apply(h.ctx, { home: h.home, consolidateEveryLines: 1000 });
  assert.match(await h.services.dotMemory.command('memory diary'), /not run: nothing happened today/);
  assert.equal(h.calls.length, 0, 'no call for an empty day');
  h.emit('s1', 'turn/start', {});
  h.emit('s1', 'user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: '在吗' }] }, { surfaceOp: 'append' });
  h.emit('s1', 'assistant/message', msg('在'));
  h.emit('s1', 'turn/end', {});
  await wait(20);
  const r = await h.services.dotMemory.command('memory diary');
  assert.match(r, /diary →[\s\S]*今天没什么事/);
  assert.match(h.calls[0].messages[0].content[0].text, /^这是她每天一次的收拾[\s\S]*=== 今天的记录（\d{4}-\d{2}-\d{2} 周.）===\n[^\n]*他：在吗/);
  assert.equal(h.services.dotMemory.status().sinceCursor, 2, 'the diary is not a consolidation');
  const diary = readFileSync(join(h.home, 'memory', 'diary.md'), 'utf8');
  assert.match(diary, /^## \d{4}-\d{2}-\d{2} 周.\n今天没什么事。/);
  h.services.dotMemory.consolidate = undefined;
  const m = emptyMemory(); m.self.push('每天晚上刷一会儿小黑盒');
  const status = await h.services.dotMemory.command('memory');
  assert.match(status, /diary \d{4}-\d{2}-\d{2} \(the day ends when she falls asleep; awake always, days end at midnight\)/);
  assert.deepEqual(aboutHim(h), [], 'nothing about him yet');
});

test('day end: on the night dot offers (dshDot.onSleep), once a day; nothing ends the day by the minute', async () => {
  const day = new Date(); day.setHours(12, 0, 0, 0);
  mock.timers.enable({ apis: ['Date'], now: day.getTime() });
  try {
    const h = harness({ llmReply: JSON.stringify({ day: '他说明早九点半去洗牙。', diary: '他明天要去洗牙。' }) });
    let night = null, asleepSince = 0;
    h.services.dshDot = { ...h.services.dshDot, awakeHours: '08:00-23:00', sleeps: true, get asleepSince() { return asleepSince; }, onSleep: (fn) => { night = fn; return () => { night = null; }; } };
    const realSetInterval = globalThis.setInterval;
    let intervals = 0;
    globalThis.setInterval = (...a) => { intervals++; return realSetInterval(...a); };
    try { apply(h.ctx, { home: h.home }); } finally { globalThis.setInterval = realSetInterval; }
    assert.ok(night, 'the day\'s end listens for the night');
    mock.timers.setTime(day.getTime() + 8 * 3600000); // 20:00
    say(h, '明早九点半我去洗牙');
    await wait(20);
    assert.equal(h.calls.length, 0);
    mock.timers.setTime(day.getTime() + 11.7 * 3600000); asleepSince = Date.now(); // she fell asleep at 23:42
    night(asleepSince);
    await wait(50);
    assert.equal(h.calls.length, 2, 'the unread lines, then the day');
    assert.match(h.calls[1].messages[0].content[0].text, /^这是她每天一次的收拾/);
    night(asleepSince); await wait(20);
    assert.equal(h.calls.length, 2, 'once a day');
    assert.equal(intervals, 1, 'no timer for the day\'s end (the one left is the qq identities\')');
  } finally { mock.timers.reset(); }
});

test('day end without dot\'s night: the day ends at midnight, and is ended at her first turn after it', async () => {
  const day = new Date(); day.setHours(12, 0, 0, 0);
  mock.timers.enable({ apis: ['Date'], now: day.getTime() });
  try {
    const h = harness({ llmReply: JSON.stringify({ day: '他说明早去洗牙。', diary: '他说他要去洗牙。' }) });
    apply(h.ctx, { home: h.home, consolidateEveryLines: 1000 });
    say(h, '明早九点半我去洗牙'); await wait(20);
    assert.equal(h.calls.length, 0, 'the day has not ended');
    mock.timers.setTime(day.getTime() + 21 * 3600000); // 09:00 the next day
    say(h, '我出门了'); await wait(50);
    assert.ok(h.calls.some((c) => /^这是她每天一次的收拾/.test(c.messages[0].content[0].text)), 'yesterday is ended now');
    const n = h.calls.length;
    say(h, '到了'); await wait(20);
    assert.equal(h.calls.length, n, 'once');
  } finally { mock.timers.reset(); }
});

test('day end: the unread lines are consolidated first, then the diary reads that call\'s note instead of the lines', async () => {
  const h = harness({ llmReply: JSON.stringify({ open: [{ action: 'add', content: '他说明早九点半去洗牙', due: null }], day: '他说明早九点半去洗牙。', diary: '他明天要去洗牙。' }) });
  apply(h.ctx, { home: h.home });
  h.emit('s1', 'turn/start', {});
  h.emit('s1', 'user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: '明早九点半我去洗牙' }] }, { surfaceOp: 'append' });
  h.emit('s1', 'assistant/message', msg('好，记着了'));
  h.emit('s1', 'turn/end', {});
  await wait(20);
  assert.equal(h.calls.length, 0, 'two lines are far from a batch');
  const r = await h.services.dotMemory.dayEnd();
  assert.equal(r.ok, true);
  assert.equal(h.calls.length, 2);
  assert.match(h.calls[0].messages[0].content[0].text, /^你在帮她整理记忆[\s\S]*他：明早[^\n]*九点半我去洗牙/);
  const daily = h.calls[1].messages[0].content[0].text;
  assert.match(daily, /^这是她每天一次的收拾[\s\S]*的摘记\] 他说明早九点半去洗牙。/);
  assert.doesNotMatch(daily, /他：明早[^\n]*九点半我去洗牙/, 'the lines the consolidation read are not read again');
  assert.equal(h.services.dotMemory.status().sinceCursor, 0);
  assert.equal(h.services.dotMemory.status().open, 1, 'tomorrow\'s item is in before the day ends');
});

test('coexist auto: another memory service present → owner/self notes not in the prompt; people and 还没了的事 kept', async () => {
  const reply = JSON.stringify({ owner: [{ action: 'add', content: '他下周六搬家' }], self: [{ action: 'add', content: '我喜欢猫' }], open: [{ action: 'add', content: '他问她要不要帮忙搬家' }] });
  const h = harness({ llmReply: reply });
  h.services.hermesMemory = {};
  apply(h.ctx, { home: h.home, handoffTokens: 100000, minTokensBetweenHandoffs: 1000, consolidateEveryLines: 1000 });
  h.emit('s1', 'turn/start', {});
  h.emit('s1', 'user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: '下周六我搬家' }] }, { surfaceOp: 'append' });
  h.emit('s1', 'assistant/message', msg('搬去哪'));
  h.tokens = 150000;
  h.emit('s1', 'turn/end', {});
  await wait(50);
  const md = readFileSync(join(h.home, 'memory', 'memory.md'), 'utf8');
  assert.doesNotMatch(md, /他下周六搬家|我喜欢猫/);
  const ctxText = h.contexts[0].text({ agent: { session: { id: 's2', header: { cwd: h.home } } } });
  assert.match(ctxText, /还没了的事[\s\S]*帮忙搬家/);
  assert.doesNotMatch(ctxText, /关于他|你自己记下的/);
  // full forces the banks back on even with the other service there
  const m = emptyMemory(); m.owner.push('他住光谷');
  assert.match(renderStanding(m), /关于他/);
  assert.doesNotMatch(renderStanding(m, { banks: false }), /关于他/);
});

test('coexist full: banks on even next to another memory service', async () => {
  const h = harness({ llmReply: JSON.stringify({ diary: '他说下周六搬家，我问他搬去哪。', owner: [{ action: 'add', content: '他下周六搬家，搬去光谷' }] }) });
  h.services.hermesMemory = {};
  apply(h.ctx, { home: h.home, coexist: 'full', consolidateEveryLines: 1000 });
  say(h, '下周六我搬家');
  await wait(20);
  await h.services.dotMemory.diary();
  assert.match(h.calls[0].messages[0].content[0].text, /=== 关于他（现在 0 字/);
  assert.match(h.contexts[0].text({ agent: { session: { id: 's1', header: { cwd: h.home } } } }), /关于他\n- 他下周六搬家，搬去光谷/);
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

test('stamps: wake messages are stamped, the transcript is not stamped twice; lastSaidAt is the last line before a moment', async () => {
  const h = harness();
  apply(h.ctx, { home: h.home, consolidateEveryLines: 1000 });
  h.emit('s1', 'turn/start', {});
  h.emit('s1', 'user/message', { source: { kind: 'user', rpcId: 'qq-dot-1' }, content: [{ type: 'text', text: '[11-04 04:51] 在吗\n睡了没' }] }, { surfaceOp: 'append' }); await wait(3); // apart in time: lastSaidAt is judged by the millisecond
  h.emit('s1', 'user/message', { source: { kind: 'dsh-dot', form: 'phone-notification' }, content: [{ type: 'text', text: '[2025-11-04 04:52 手机通知] 小黑盒 · 阿满：回复了你\n（不想理就只回 DOT_SILENT。）' }] }, { surfaceOp: 'append' }); await wait(3); // apart in time: lastSaidAt is judged by the millisecond
  h.emit('s1', 'user/message', { source: { kind: 'dsh-dot', form: 'errand-note' }, content: [{ type: 'text', text: '[11-04 04:53 刚才拿起手机看了一眼] 没什么\n（这是你自己刚做过的事…）' }] }, { surfaceOp: 'append' }); await wait(3); // apart in time: lastSaidAt is judged by the millisecond
  h.emit('s1', 'user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: '[不是时间] 原样' }] }, { surfaceOp: 'append' });
  await wait(10);
  const lines = readFileSync(join(h.home, 'memory', 'transcript.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(lines.map((l) => [l.who, l.text]), [['owner', '在吗\n睡了没'], ['phone', '[手机通知] 小黑盒 · 阿满：回复了你'], ['note', '[刚才拿起手机看了一眼] 没什么'], ['owner', '[不是时间] 原样']]);
  assert.doesNotMatch(transcriptLine(lines[0]), /\].*\[11-04/, 'one time per line');
  const mem = h.services.dotMemory;
  assert.equal(mem.lastSaidAt(lines[1].at + 1), lines[0].at, 'phone and notes do not count, his words do');
  assert.equal(mem.lastSaidAt(lines[0].at), 0, 'only lines before the moment');
  const { transcriptFromEvents } = await import('../src/memory/memory.js');
  assert.deepEqual(transcriptFromEvents([{ type: 'user/message', time: 1, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '[11-04 04:51] 我下周搬家' }] } }], 's1').map((l) => l.text), ['我下周搬家']);
});

test('pictures in what woke her: memory records the words for them only, never the image blocks', async () => {
  const img = { type: 'image', attachment: { attachmentId: 'sha256:1', mediaType: 'image/gif', bytes: 6, width: 1, height: 1 } };
  const content = [{ type: 'text', text: '[11-04 10:00] 你看[表情包 sticker:aa11bb22cc]' }, img, { type: 'text', text: '\n[图片 https://x.qq.com/a]' }, img, { type: 'text', text: '哈哈' }];
  const h = harness();
  apply(h.ctx, { home: h.home, consolidateEveryLines: 1000 });
  h.emit('s1', 'turn/start', {});
  h.emit('s1', 'user/message', { source: { kind: 'user', rpcId: 'qq-dot-1' }, content }, { surfaceOp: 'append' });
  h.emit('s1', 'user/message', { source: { kind: 'dsh-dot', form: 'phone-notification' }, content: [{ type: 'text', text: '[11-04 10:01 手机通知] QQ · 路人（30003）：[图片 https://x.qq.com/b]' }, img, { type: 'text', text: '\n（不想理就只回 DOT_SILENT。）' }] }, { surfaceOp: 'append' });
  await wait(10);
  const lines = readFileSync(join(h.home, 'memory', 'transcript.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(lines.map((l) => [l.who, l.text]), [['owner', '你看[表情包 sticker:aa11bb22cc]\n[图片 https://x.qq.com/a]哈哈'], ['phone', '[手机通知] QQ · 路人（30003）：[图片 https://x.qq.com/b]']]);
  assert.ok(lines.every((l) => typeof l.text === 'string' && !/sha256|attachment/.test(JSON.stringify(l))), 'no image block, no attachment id');
  const { transcriptFromEvents } = await import('../src/memory/memory.js');
  assert.deepEqual(transcriptFromEvents([{ type: 'user/message', time: 1, data: { source: { kind: 'user' }, content } }], 's1').map((l) => l.text), ['你看[表情包 sticker:aa11bb22cc]\n[图片 https://x.qq.com/a]哈哈']);
  for (const d of h.effects) if (typeof d === 'function') d();
});

test('his words steered into a running turn are recorded without the line dot adds', async () => {
  const { ownerSaid, transcriptFromEvents } = await import('../src/memory/memory.js');
  const { ownerWords } = await import('../src/dot/core.js');
  const { unstamp } = await import('../src/clock.js');
  const busy = unstamp(ownerWords([{ text: '先别弄了' }, { text: '（括号也是他打的）' }], Date.now(), { whileBusy: true }));
  assert.equal(ownerSaid(busy), '先别弄了\n（括号也是他打的）');
  assert.equal(ownerSaid('就这一句'), '就这一句');
  const ev = { type: 'user/message', time: 1, data: { source: { kind: 'user' }, content: [{ type: 'text', text: ownerWords([{ text: '在吗' }], Date.now(), { whileBusy: true }) }] } };
  assert.equal(transcriptFromEvents([ev], 's')[0].text, '在吗');
});

test('qq_send in the transcript is what went out: a denied send nothing, an interrupted one its sent bubbles, a failed image only the text; at the call\'s time', async () => {
  const { qqSentText, transcriptFromEvents } = await import('../src/memory/memory.js');
  const args = { to: 'owner', text: '那家店我去过\n还挺好吃的\n下次带你去', images: ['face:14'] };
  const result = (meta, text = `sent ${meta?.sent ?? 0} message(s)`, isError = false) => ({ message: { toolCallId: 'c', isError, content: [{ type: 'text', text }] }, ...(meta ? { meta } : {}) });
  const denied = result(null, '他刚又发了消息，这条没发出去。', true);
  const cut = result({ sent: 1, said: ['那家店我去过'], imagesSent: 0, interrupted: true });
  const imageFailed = result({ sent: 3, said: ['那家店我去过', '还挺好吃的', '下次带你去'], imagesSent: 0 });
  assert.equal(qqSentText(args, denied), '');
  assert.equal(qqSentText(args, cut), '那家店我去过');
  assert.equal(qqSentText(args, imageFailed), '那家店我去过 / 还挺好吃的 / 下次带你去');
  // images as the refs that went out — sendable as they read (qq's markerOf takes them back)
  assert.equal(qqSentText(args, result({ sent: 4, said: ['a', 'b', 'c'], imagesSent: 1, images: ['face:14'] })), 'a / b / c [图 face:14]');
  assert.equal(qqSentText({ to: 'owner', images: ['sticker:9384f5360b', 'phone:screen', 'https://example.com/a.png'] }, result({ sent: 3, said: [], imagesSent: 3, images: ['sticker:9384f5360b', 'phone:screen', 'https://example.com/a.png'] })), '[表情包 sticker:9384f5360b] [图 phone:screen] [图 https://example.com/a.png]');
  assert.equal(qqSentText({ to: 'owner', images: ['phone:latest', 'https://example.com/bad.png'] }, result({ sent: 2, said: ['看'], imagesSent: 1, images: ['phone:latest'] })), '看 [图 phone:latest]', 'a refused image is not recorded');
  // 0.17.0 meta (a count, no refs): the first that many of the call's images
  assert.equal(qqSentText(args, result({ sent: 4, said: ['a', 'b', 'c'], imagesSent: 1 })), 'a / b / c [图 face:14]');
  // no meta (an older qq_send): the first `sent` lines
  assert.equal(qqSentText(args, result(null, 'sent 2 message(s)\n发了 2 条，他插了话…')), '那家店我去过 / 还挺好吃的');
  assert.equal(qqSentText(args, result(null, 'sent 4 message(s)')), '那家店我去过 / 还挺好吃的 / 下次带你去 [图 face:14]');
  // backfill from the session log
  const ev = (type, time, data) => ({ type, time, data });
  const call = (id, time) => ev('tool/call', time, { callId: id, name: 'qq_send', arguments: JSON.stringify(args) });
  const res = (id, time, r) => ev('tool/result', time, { ...r, message: { ...r.message, toolCallId: id } });
  const said = transcriptFromEvents([call('a', 1), res('a', 2, denied), call('b', 3), ev('user/message', 5, { source: { kind: 'user' }, content: [{ type: 'text', text: '等下' }] }), res('b', 6, cut), call('c', 7), res('c', 8, imageFailed)], 's');
  assert.deepEqual(said.map((l) => [l.at, l.who, l.text]), [[3, 'her', '那家店我去过'], [5, 'owner', '等下'], [7, 'her', '那家店我去过 / 还挺好吃的 / 下次带你去']]);
  // live: recorded at the result, placed at the call's time; the handoff tail and recall read the same lines
  const h = harness({ recall: true });
  apply(h.ctx, { home: h.home, consolidateEveryLines: 1000, recallEmbedder: h.recallEmbedder, recallMinQueryLength: 0 });
  h.emit('s1', 'turn/start', {});
  h.emit('s1', 'tool/call', { callId: 'a', name: 'qq_send', arguments: JSON.stringify(args) });
  h.emit('s1', 'tool/result', denied.message ? { ...denied, message: { ...denied.message, toolCallId: 'a' } } : denied);
  h.emit('s1', 'tool/call', { callId: 'b', name: 'qq_send', arguments: JSON.stringify(args) });
  await wait(5);
  h.emit('s1', 'user/message', { source: { kind: 'user', rpcId: 'qq-dot-1' }, content: [{ type: 'text', text: '等下' }] }, { surfaceOp: 'append' });
  h.emit('s1', 'tool/result', { ...cut, message: { ...cut.message, toolCallId: 'b' } });
  h.emit('s1', 'tool/call', { callId: 'c', name: 'qq_send', arguments: JSON.stringify(args) });
  h.emit('s1', 'tool/result', { ...imageFailed, message: { ...imageFailed.message, toolCallId: 'c' } });
  h.emit('s1', 'turn/end', {});
  await wait(10);
  const lines = readFileSync(join(h.home, 'memory', 'transcript.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(lines.filter((l) => l.who === 'her').map((l) => l.text), ['那家店我去过', '那家店我去过 / 还挺好吃的 / 下次带你去']);
  assert.ok(!lines.some((l) => l.text.includes('[图')), 'the face never went out');
  assert.deepEqual(lines.sort((a, b) => a.at - b.at).map((l) => [l.who, l.text]), [['her', '那家店我去过'], ['owner', '等下'], ['her', '那家店我去过 / 还挺好吃的 / 下次带你去']], 'in time order: the cut send came before his interruption');
  const found = await h.tools.recall.execute({ query: '那家店好吃吗' });
  assert.match(found.found, /我：那家店我去过 \/ 还挺好吃的 \/ 下次带你去/);
  for (const d of h.effects) if (typeof d === 'function') d();
});

test('persona lives only in the Canon: the daily call keeps persona and 「照着某某学」 out of self', () => {
  const text = dailyPrompt({ day: '2026-11-03 周二', text: '我：照着星野那版学', banks: { owner: [], self: ['拼出来的人设：蓝发'] } });
  assert.match(text, /她自己那一栏记她的习惯、看法（人设、说话风格、「照着某某学」不算；怎么用手机、电脑和 App 另有手艺簿记，不记这里）/);
  assert.match(text, /- 拼出来的人设：蓝发/, 'existing entries are shown as they are, not migrated');
});

test('0.19 memory migrates: open fragments become 还没了的事 (all of them), pinned ones join the owner bank, the rest archived', async () => {
  const frag = (id, text, extra = {}) => ({ id, text, hash: id, kind: 'event', importance: 1, refs: 1, pinned: false, createdAt: Number(id.slice(1)), ...extra });
  const old = {
    version: 1, gen: 3, owner: ['他住光谷'], self: [], people: {}, merges: [], pending: [{ id: 'p1', person: 'u0001', text: '阿满下个月搬家' }], cursor: 5, consolidations: 9,
    fragments: [
      frag('f0001', '05-17 他说旧书店名单先搁着回头再说', { kind: 'plan', open: true }),
      frag('f0002', '06-22 他答应下周三前把画册寄给老贺', { kind: 'promise', open: true }),
      frag('f0003', '他的生日是 3 月 14 日', { pinned: true }),
      frag('f0004', '05-20 他吃了碗面'),
      ...Array.from({ length: 60 }, (_, i) => frag(`f1${String(i).padStart(3, '0')}`, `${i} 号要做的一件挺长挺长挺长的事情，还没有结果`, { kind: 'plan', open: true })),
    ],
  };
  const m = normalizeMemory(old);
  assert.equal(m.version, 2);
  assert.deepEqual(m.owner, ['他住光谷', '他的生日是 3 月 14 日']);
  assert.equal(m.open.length, 62, 'none cut, none shelved');
  assert.equal('shelved' in m, false);
  const { report, archive } = m.migration;
  assert.equal(report.open.length, 62);
  assert.deepEqual(archive.fragments.map((f) => f.id), ['f0004']);
  assert.equal(archive.pending.length, 1);
  assert.equal(m.gen, 3); assert.equal(m.cursor, 5);
  // apply() writes the archive and the report, once
  const h = harness();
  const dir = join(h.home, 'memory');
  const { mkdirSync } = await import('node:fs');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'memory.json'), JSON.stringify(old));
  apply(h.ctx, { home: h.home });
  const saved = JSON.parse(readFileSync(join(dir, 'memory.json'), 'utf8'));
  assert.equal(saved.version, 2); assert.equal('migration' in saved, false); assert.equal('fragments' in saved, false);
  assert.equal(JSON.parse(readFileSync(join(dir, 'memory.v019.json'), 'utf8')).fragments.length, 1);
  assert.match(readFileSync(join(dir, 'memory-migration.md'), 'utf8'), /62 件进了第三栏/);
  assert.ok(h.audit.some((e) => e.event === 'migrated'));
});

test('review fixes: an unreadable or unmigratable memory.json is copied aside, never overwritten', async () => {
  // an old file the migration cannot read: kept aside, the rest of memory starts empty
  const { mkdirSync, readdirSync } = await import('node:fs');
  for (const bad of ['{ not json', JSON.stringify({ version: 1, fragments: [{ id: 'f1' }, null], people: 7 })]) {
    const h = harness();
    const dir = join(h.home, 'memory'); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'memory.json'), bad);
    apply(h.ctx, { home: h.home });
    h.services.dotMemory.touch({ handles: ['qq:42'], platform: 'qq', name: '阿满', kind: 'dm' }); // a save
    const aside = readdirSync(dir).filter((f) => f.startsWith('memory.json.broken-'));
    if (bad.startsWith('{ not')) { assert.equal(aside.length, 1); assert.equal(readFileSync(join(dir, aside[0]), 'utf8'), bad); }
    else assert.equal(JSON.parse(readFileSync(join(dir, 'memory.json'), 'utf8')).version, 2, 'a fragment without text is skipped, not fatal');
  }
  // a second migration never overwrites the first archive
  const h = harness();
  const dir = join(h.home, 'memory'); mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'memory.v019.json'), '{"first":true}');
  writeFileSync(join(dir, 'memory.json'), JSON.stringify({ version: 1, fragments: [{ id: 'f1', text: '他吃了碗面', kind: 'event' }] }));
  apply(h.ctx, { home: h.home });
  assert.equal(readFileSync(join(dir, 'memory.v019.json'), 'utf8'), '{"first":true}');
  assert.equal(readdirSync(dir).filter((f) => /^memory\.v019-\d+\.json$/.test(f)).length, 1);
});

test('a failed consolidation (empty reply) is not retried every turn: the next waits for another batch and reads half as many lines', async () => {
  let fail = true;
  const h = harness({ llmReply: () => (fail ? '' : '{}') });
  apply(h.ctx, { home: h.home, consolidateEveryLines: 10, chunkLines: 40, minChunkLines: 5 });
  const turn = (i) => { h.emit('s1', 'turn/start', {}); h.emit('s1', 'user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: `第 ${i} 句话` }] }, { surfaceOp: 'append' }); h.emit('s1', 'assistant/message', msg(`回第 ${i} 句`)); h.emit('s1', 'turn/end', {}); };
  const records = (c) => c.messages[0].content[0].text.split('=== 这段时间的记录 ===')[1].trim().split('\n').length;
  for (let i = 0; i < 5; i++) turn(i);
  await wait(30);
  assert.equal(h.calls.length, 1, '10 lines: one call, it fails');
  assert.equal(records(h.calls[0]), 10);
  for (let i = 5; i < 9; i++) turn(i);
  await wait(30);
  assert.equal(h.calls.length, 1, 'not retried on every turn');
  turn(9); await wait(30);
  assert.equal(h.calls.length, 2, 'another batch pending: tried again');
  assert.equal(records(h.calls[1]), 20, 'half of chunkLines');
  fail = false;
  for (let i = 10; i < 15; i++) turn(i);
  await wait(30);
  assert.equal(records(h.calls[2]), 10, 'halved again after the second failure');
  assert.equal(records(h.calls[3]), 20, 'success: the rest of the backlog follows at full size');
  assert.equal(h.services.dotMemory.status().sinceCursor, 0);
});

test('after a reset her memory stays empty: the note it left keeps the old conversation from being read back in', async () => {
  const { NO_BACKFILL } = await import('../src/reset.js');
  const events = [{ type: 'user/message', time: 1, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '我下周搬家' }] } }, { type: 'assistant/message', time: 2, data: { message: { content: [{ type: 'text', text: '搬哪' }] } } }];
  const h = harness({ llmReply: '{}' });
  h.services.sessionQuery = { readSession: async () => ({ events }) };
  mkdirSync(join(h.home, 'memory'), { recursive: true }); writeFileSync(join(h.home, 'memory', NO_BACKFILL), 'reset\n');
  apply(h.ctx, { home: h.home });
  await h.services.dotMemory.consolidate({ reason: 'manual' });
  await wait(20);
  assert.ok(!existsSync(join(h.home, 'memory', 'transcript.jsonl')) || !readFileSync(join(h.home, 'memory', 'transcript.jsonl'), 'utf8').includes('搬家'), 'nothing of the old conversation');
  assert.equal(h.calls.length, 0, 'and nothing to consolidate');
});

test('a QQ turn\'s answer is recorded by what reached him (dot reports it), not at turn end; the unsent note is not his words', async () => {
  const { ownerSaid } = await import('../src/memory/memory.js');
  const { ownerWords } = await import('../src/dot/core.js');
  const { unstamp } = await import('../src/clock.js');
  assert.equal(ownerSaid(unstamp(ownerWords([{ text: '你中午吃什么' }], Date.now(), { unsent: ['回放的事我自己想办法'] }))), '你中午吃什么');
  assert.equal(ownerSaid(unstamp(ownerWords([{ text: '算了' }], Date.now(), { whileBusy: true, unsent: ['在的'] }))), '算了');
  const h = harness();
  h.services.dshDot.reportsSaid = true;
  apply(h.ctx, { home: h.home, consolidateEveryLines: 1000 });
  h.emit('s1', 'turn/start', {});
  h.emit('s1', 'user/message', { source: { kind: 'user', rpcId: 'qq-dot-1' }, content: [{ type: 'text', text: '困' }] }, { surfaceOp: 'append' });
  h.emit('s1', 'assistant/message', msg('那就去睡一会\n你昨天六点才睡'));
  h.emit('s1', 'turn/end', {});
  h.services.dotMemory.herSaid({ session: 's1', text: '那就去睡一会' });
  // a turn typed in the dsh window is still recorded at its end
  h.emit('s1', 'turn/start', {});
  h.emit('s1', 'user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: '在吗' }] }, { surfaceOp: 'append' });
  h.emit('s1', 'assistant/message', msg('在'));
  h.emit('s1', 'turn/end', {});
  await wait(10);
  const got = readFileSync(join(h.home, 'memory', 'transcript.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).map((l) => `${l.who}:${l.text}`);
  assert.deepEqual(got, ['owner:困', 'her:那就去睡一会', 'owner:在吗', 'her:在']);
});

test('words: 词：意思 kept only with a quote that is in the records and contains it; one entry per 词; shown with her notes', async () => {
  const { wordOp, quoteIn, emptyMemory, renderStanding, normalizeMemory, DEFAULT_LIMITS } = await import('../src/memory/store.js');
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

// ── the daily call: the diary and the banks ──
const fill = async (h, bank, lines) => { for (const content of lines) assert.ok((await h.tools.memory.execute({ target: bank, action: 'add', content })).ok); };
const OWNER = ['他叫宽，在广州做 agent 开发', '快递后天到，记得提醒他', '他不喜欢被叫全名', '他喜欢猫'];
const readJsonl = (f) => readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l));

test('her memory tool: a full bank refuses an add and tells her to replace an entry that matters less; a replace still goes in', async () => {
  const h = harness();
  apply(h.ctx, { home: h.home, consolidateEveryLines: 1000, limits: { owner: 30 } });
  await fill(h, 'owner', OWNER.slice(0, 1));
  const r = await h.tools.memory.execute({ target: 'owner', action: 'add', content: OWNER[1] });
  assert.equal(r.ok, true);
  assert.equal(r.usage, '30/30 chars');
  const o = await h.tools.memory.execute({ target: 'owner', action: 'add', content: OWNER[2] });
  assert.equal(o.ok, false);
  assert.equal(o.error, '这一栏满了（30/30 字），没记上：要记这条，用 replace 换掉一条现在不那么要紧的（过去了的一次性的事，或同一件事的旧说法）。');
  assert.equal(o.entries.length, 2);
  const x = await h.tools.memory.execute({ target: 'owner', action: 'replace', oldText: '快递', content: OWNER[2] });
  assert.equal(x.ok, true); assert.equal(x.usage, '27/30 chars');
  assert.match(h.tools.memory.description, /满了加不进去：要记新的，先用 replace 换掉一条现在不那么要紧的。/);
  assert.doesNotMatch(h.tools.memory.description, /整理|照样记下/);
  const ctxText = h.contexts[0].text({ agent: { session: { id: 's1', header: { cwd: h.home } } } });
  assert.match(ctxText, /关于他\n- 他叫宽[^\n]*\n- 他不喜欢被叫全名\n/);
  assert.match(readFileSync(join(h.home, 'memory', 'memory.md'), 'utf8'), /## 关于你（27\/30 chars）/);
  assert.match(await h.services.dotMemory.command('memory'), /owner 27\/30 chars ·/);
  assert.ok(!h.audit.some((e) => e.event === 'memory-tool' && 'over' in e));
  const p = await h.services.dotMemory.panel();
  assert.deepEqual([p.owner.chars, p.owner.limit], [27, 30]);
});

const banksOf = (h) => { const m = JSON.parse(readFileSync(join(h.home, 'memory', 'memory.json'), 'utf8')); return JSON.stringify([m.owner, m.self]); };

test('daily run, nothing lasting: both banks shown, no ops in the reply → byte-identical, the diary written; nothing that day → no call', async () => {
  for (const reply of [{}, { owner: [], self: [] }]) {
    const h = harness({ llmReply: JSON.stringify({ diary: '今天他问了一句在吗，我说在。别的没什么。', ...reply }) });
    apply(h.ctx, { home: h.home, consolidateEveryLines: 1000, limits: { owner: 1000 } });
    await fill(h, 'owner', OWNER);
    assert.match(await h.services.dotMemory.command('memory diary'), /not run: nothing happened today/);
    assert.equal(h.calls.length, 0);
    say(h, '在吗');
    await wait(20);
    const before = banksOf(h);
    const out = await h.services.dotMemory.command('memory diary');
    assert.equal(h.calls.length, 1);
    const lines = readJsonl(join(h.home, 'memory', 'transcript.jsonl'));
    const ask = h.calls[0].messages[0].content[0].text;
    assert.ok(ask.startsWith('这是她每天一次的收拾'));
    assert.match(ask, /多数日子今天没有要一直记着的新东西，两栏都是 \[\]/);
    assert.doesNotMatch(ask, /一字不改|一整栏|"rewrite"/);
    assert.ok(ask.endsWith(`=== 关于他（现在 44 字，上限 1000）===\n${OWNER.map((e) => `- ${e}`).join('\n')}\n=== 她自己记下的（现在 0 字，上限 2200）===\n（空）\n=== 今天的记录（${dayLabel(new Date())}）===\n${lines.map((l) => transcriptLine(l)).join('\n')}`), ask.slice(-600));
    assert.equal(banksOf(h), before, 'banks byte-identical');
    assert.match(readFileSync(join(h.home, 'memory', 'diary.md'), 'utf8'), /\n今天他问了一句在吗，我说在。别的没什么。\n/);
    assert.doesNotMatch(out, /owner:|self:/);
  }
});

test('daily run: the reply carries ops — adds and replaces applied in order; one that does not apply is skipped with a warning, the rest go in', async () => {
  const h = harness({ llmReply: JSON.stringify({ diary: '他说他搬去武昌了，想养猫。', owner: [
    { action: 'replace', oldText: '喜欢猫', content: '他喜欢猫，最近还想养一只' },
    { action: 'replace', oldText: '北京', content: '他在北京' }, // matches nothing
    { action: 'add', content: '他搬去了武昌，离公司近' },
    { action: 'add', content: '他不喜欢被叫全名' }, // already there
    '他叫宽，在广州做 agent 开发', // a bare line (the old full-bank shape): not an op
    { action: 'remove', oldText: '快递' }, // not the daily call's
  ] }) });
  apply(h.ctx, { home: h.home, consolidateEveryLines: 1000, limits: { owner: 70 } });
  await fill(h, 'owner', OWNER);
  await fill(h, 'self', ['每天晚上逛小黑盒']);
  say(h, '我搬去武昌了');
  await wait(20);
  const self = JSON.stringify(JSON.parse(readFileSync(join(h.home, 'memory', 'memory.json'), 'utf8')).self);
  const r = await h.services.dotMemory.diary();
  assert.deepEqual(aboutHim(h), ['他叫宽，在广州做 agent 开发', '快递后天到，记得提醒他', '他不喜欢被叫全名', '他喜欢猫，最近还想养一只', '他搬去了武昌，离公司近']);
  assert.equal(JSON.stringify(JSON.parse(readFileSync(join(h.home, 'memory', 'memory.json'), 'utf8')).self), self, 'self untouched');
  assert.equal(r.banks.owner, '+1 added, 1 replaced, 3 skipped → 64/70 chars');
  assert.equal(r.banks.self, undefined);
  assert.equal(h.warns.filter((w) => /daily: owner op skipped/.test(w)).length, 3);
  assert.ok(h.warns.some((w) => /op skipped \(no entry contains "北京"\)/.test(w)));
  assert.ok(h.audit.some((e) => e.event === 'daily-op-skipped' && e.bank === 'owner' && e.errors.length === 3));
  // the next day it has 6 characters of room: its header says it is full and asks for a replace
  say(h, '在吗');
  await wait(20);
  await h.services.dotMemory.diary();
  const next = h.calls[1].messages[0].content[0].text;
  assert.match(next, /=== 关于他（现在 64 字，上限 70，满了）：这一栏满了，要记新的，就用 replace 换掉[^\n]*===\n- 他叫宽/);
  assert.match(next, /=== 她自己记下的（现在 9 字，上限 2200）===\n/);
  assert.doesNotMatch(next, /重写|"rewrite"/);
});

test('daily run, a full bank: an add that does not fit is skipped with a warning and an audit event; a replace in the same reply still goes in', async () => {
  const h = harness({ llmReply: JSON.stringify({ diary: '他说他换了工作。', owner: [
    { action: 'add', content: '他换到了深圳的一家公司' },
    { action: 'replace', oldText: '快递', content: '他在深圳上班' },
  ], self: [{ action: 'add', content: '我学会了看天气预报' }] }) });
  apply(h.ctx, { home: h.home, consolidateEveryLines: 1000, limits: { owner: 44 } });
  await fill(h, 'owner', OWNER);
  say(h, '我换工作了');
  await wait(20);
  const r = await h.services.dotMemory.diary();
  assert.match(h.calls[0].messages[0].content[0].text, /=== 关于他（现在 44 字，上限 44，满了）：/);
  assert.equal(r.banks.owner, '+0 added, 1 replaced, 1 skipped → 39/44 chars');
  assert.equal(r.banks.self, '+1 added, 0 replaced → 10/2200 chars', 'the other bank as usual');
  assert.ok(h.warns.some((w) => /daily: owner op skipped \(over the limit \(56\/44 chars\)/.test(w)));
  assert.ok(h.audit.some((e) => e.event === 'daily-op-skipped' && e.bank === 'owner' && e.errors.length === 1 && /^over the limit/.test(e.errors[0])));
  assert.deepEqual(aboutHim(h), ['他叫宽，在广州做 agent 开发', '他在深圳上班', '他不喜欢被叫全名', '他喜欢猫']);
});

test('daily run after a consolidation: it reads that call\'s note instead of the lines it read, and the lines no consolidation has read; notes go once the day is written', async () => {
  const h = harness({ llmReply: (req) => (/这是她每天一次的收拾/.test(req.messages[0].content[0].text)
    ? JSON.stringify({ diary: '他说搬去武昌了，晚上又说想养猫。', owner: [{ action: 'add', content: '他搬去武昌了' }] })
    : JSON.stringify({ open: [], people: [], day: '他说上周搬去武昌了，离公司近。' })) });
  apply(h.ctx, { home: h.home, consolidateEveryLines: 1000 });
  say(h, '我上周搬去武昌了，离公司近');
  await wait(20);
  assert.match(await h.services.dotMemory.command('memory now'), /^consolidated/);
  assert.deepEqual(JSON.parse(readFileSync(join(h.home, 'memory', 'memory.json'), 'utf8')).dayNotes.map((n) => n.text), ['他说上周搬去武昌了，离公司近。']);
  say(h, '想养只猫');
  await wait(20);
  const r = await h.services.dotMemory.diary();
  assert.equal(r.ok, true);
  const ask = h.calls.at(-1).messages[0].content[0].text;
  const records = ask.slice(ask.indexOf('=== 今天的记录'));
  assert.match(records, /\n\[[^\]]+ 到 [^\]]+ 的摘记\] 他说上周搬去武昌了，离公司近。\n\[[^\]]+\] 他：想养只猫/, 'the note, then the unread lines');
  assert.doesNotMatch(records, /我上周搬去武昌了/, 'the lines the consolidation read are not read again');
  const m = JSON.parse(readFileSync(join(h.home, 'memory', 'memory.json'), 'utf8'));
  assert.deepEqual(m.dayNotes, []);
  assert.ok(m.owner.includes('他搬去武昌了'));
  // Everything consolidated and nothing noted: no call.
  const q = harness({ llmReply: JSON.stringify({ open: [], people: [], day: '' }) });
  apply(q.ctx, { home: q.home, consolidateEveryLines: 1000 });
  say(q, '在吗');
  await wait(20);
  await q.services.dotMemory.command('memory now');
  assert.match(await q.services.dotMemory.command('memory diary'), /not run: nothing happened today/);
  assert.equal(q.calls.length, 1);
});

test('daily run: a reply that is not JSON leaves the banks as they are and writes no diary; the day is done', async () => {
  const h = harness({ llmReply: '今天他来问了一句在吗，就这些。' });
  apply(h.ctx, { home: h.home, consolidateEveryLines: 1000, limits: { owner: 44 } });
  await fill(h, 'owner', OWNER);
  say(h, '在吗');
  await wait(20);
  const r = await h.services.dotMemory.diary();
  assert.deepEqual(r.banks, {});
  assert.equal(r.diary, '', 'no JSON, no diary to take from it');
  assert.equal(aboutHim(h).length, 4);
  assert.match(await h.services.dotMemory.command('memory'), /diary \d{4}-\d{2}-\d{2}/);
});

test('daily run, a day longer than inputChars: one call per part, oldest first, each seeing the banks as the last left them; nothing skipped; the diary from the last', async () => {
  let n = 0;
  const h = harness({ llmReply: () => { n++; return JSON.stringify({ diary: `第 ${n} 段的日记，他说了不少话。`, owner: [{ action: 'add', content: `他第 ${n} 段里说了一件长久的事` }] }); } });
  apply(h.ctx, { home: h.home, consolidateEveryLines: 1000, inputChars: 200 });
  for (let i = 0; i < 8; i++) say(h, `第 ${i} 句话，${'他说了很多很多的话'.repeat(2)}`);
  await wait(20);
  const r = await h.services.dotMemory.diary();
  const lines = readJsonl(join(h.home, 'memory', 'transcript.jsonl'));
  assert.ok(h.calls.length >= 3, `${h.calls.length} calls`);
  const parts = h.calls.map((c) => c.messages[0].content[0].text.split(/=== 今天的记录（[^\n]*）===\n/)[1]);
  for (const p of parts) assert.ok(p.length <= 200, 'each part within inputChars');
  assert.equal(parts.join('\n'), lines.map((l) => transcriptLine(l)).join('\n'), 'every line read once, in order');
  for (let k = 1; k < h.calls.length; k++) assert.match(h.calls[k].messages[0].content[0].text, new RegExp(`- 他第 ${k} 段里说了一件长久的事\n=== 她自己记下的`), 'the banks as the call before left them');
  assert.equal(aboutHim(h).length, h.calls.length);
  assert.equal(r.diary, `第 ${h.calls.length} 段的日记，他说了不少话。`);
  assert.equal((readFileSync(join(h.home, 'memory', 'diary.md'), 'utf8').match(/^## /gm) ?? []).length, 1, 'one diary for the day');
  assert.match(r.banks.owner, new RegExp(`^(\\+1 added, 0 replaced → \\d+/1375 chars; ){${h.calls.length - 1}}\\+1 added`));
});

test('daily run, people-only (another memory plugin owns the banks): diary only — no banks shown, owner / self in the reply ignored', async () => {
  const h = harness({ llmReply: JSON.stringify({ diary: '他说下周六搬家。', owner: [{ action: 'add', content: '他下周六搬家' }], self: [{ action: 'add', content: '我喜欢猫' }] }) });
  h.services.hermesMemory = {};
  apply(h.ctx, { home: h.home, consolidateEveryLines: 1000 });
  say(h, '下周六我搬家');
  await wait(20);
  const r = await h.services.dotMemory.diary();
  const ask = h.calls[0].messages[0].content[0].text;
  assert.match(ask, /\n=== 关于他 \/ 她自己记下的：由别的记忆插件负责，这次只写 diary，owner 和 self 都给 \[\] ===\n=== 今天的记录（[^\n]*）===\n[^\n]*他：下周六/);
  assert.doesNotMatch(ask, /（现在 \d+ 字/);
  assert.equal(r.diary, '他说下周六搬家。');
  assert.deepEqual(r.banks, {});
  assert.deepEqual([aboutHim(h), h.services.dotMemory.herLife()], [[], []]);
});

test('daily run: a bank over its limit and nothing that day → no call, nothing dropped; a tidy.jsonl and an override of the old rewrite prompt left from before change nothing', async () => {
  const h = harness({ llmReply: () => JSON.stringify({ diary: '今天他问了一句在吗。', rewrite: { owner: ['他叫宽'] } }) });
  const stale = `${JSON.stringify({ at: '0', bank: 'owner', before: [], after: [] })}\n`;
  mkdirSync(join(h.home, 'memory'), { recursive: true });
  mkdirSync(join(h.home, 'prompts'), { recursive: true });
  writeFileSync(join(h.home, 'memory', 'tidy.jsonl'), stale);
  writeFileSync(join(h.home, 'prompts', 'memory.daily.rewrite.txt'), '整栏重写到 {target} 字');
  writeFileSync(join(h.home, 'memory', 'memory.json'), JSON.stringify({ ...emptyMemory(), owner: OWNER }));
  apply(h.ctx, { home: h.home, consolidateEveryLines: 1000, limits: { owner: 40 } });
  assert.deepEqual(await h.services.dotMemory.diary({ reason: 'daily' }), { skipped: 'nothing happened today' });
  assert.equal(h.calls.length, 0);
  say(h, '在吗');
  await wait(20);
  const r = await h.services.dotMemory.diary();
  assert.equal(h.calls.length, 1);
  assert.doesNotMatch(h.calls[0].messages[0].content[0].text, /整栏重写|\{target\}/);
  assert.equal(r.diary, '今天他问了一句在吗。');
  assert.deepEqual(aboutHim(h), OWNER, 'a "rewrite" in the reply is ignored');
  assert.equal(readFileSync(join(h.home, 'memory', 'tidy.jsonl'), 'utf8'), stale, 'the old undo trail is neither read nor written');
  assert.doesNotMatch(await h.services.dotMemory.command('memory'), /tidy/);
});

test('a home whose bank an earlier build left over its limit: shown in full, nothing dropped; adds refused until replaces and removes bring it under', async () => {
  const h = harness();
  const old = Array.from({ length: 6 }, (_, i) => `他第 ${i} 件一直为真的事，写得比较长一些`);
  mkdirSync(join(h.home, 'memory'), { recursive: true });
  writeFileSync(join(h.home, 'memory', 'memory.json'), JSON.stringify({ ...emptyMemory(), owner: old }));
  apply(h.ctx, { home: h.home, consolidateEveryLines: 1000, limits: { owner: 50 } });
  const at = { agent: { session: { id: 's1', header: { cwd: h.home } } } };
  assert.match(h.contexts[0].text(at), new RegExp(`关于他\n${old.map((e) => `- ${e}`).join('\n')}\n`), 'all of it in front of her');
  assert.doesNotMatch(h.warns.join('\n'), /limit/);
  assert.match(await h.services.dotMemory.command('memory'), /owner 126\/50 chars ·/);
  const add = await h.tools.memory.execute({ target: 'owner', action: 'add', content: '他喜欢猫' });
  assert.equal(add.ok, false); assert.match(add.error, /^这一栏满了（126\/50 字），没记上/);
  assert.equal((await h.tools.memory.execute({ target: 'owner', action: 'replace', oldText: '第 0 件', content: '他喜欢猫' })).ok, true, 'a shorter replace');
  for (const i of [1, 2, 3, 4]) assert.equal((await h.tools.memory.execute({ target: 'owner', action: 'remove', oldText: `第 ${i} 件` })).ok, true);
  assert.equal(aboutHim(h).length, 2);
  assert.equal((await h.tools.memory.execute({ target: 'owner', action: 'add', content: '他不喜欢被叫全名' })).ok, true, 'under the limit again: adds go in');
});

test('notes: when a note was written and what it replaced is kept beside it; a note that ends is marked, not erased', async () => {
  const { emptyMemory, bankOp, noteChange, normalizeMemory } = await import('../src/memory/store.js');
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

test('consolidation is shown the book of things: what her hands are on or ended in these records is not written down again as 还没了的事', () => {
  const things = [
    { id: 't3', state: 'running', task: '（在手机上）订周五去杭州的票。要靠窗', openedAt: 3000 },
    { id: 't2', state: 'ended', outcome: 'done', task: '（查资料）查明天天气', endedAt: 2000 },
    { id: 't1', state: 'ended', outcome: 'failed', task: '（在手机上）昨天的事', endedAt: 500 },
  ];
  const sec = thingsSection(things, 1000);
  assert.match(sec, /^=== 事情簿：[^\n]+ ===\n- \[做完了\] （查资料）查明天天气\n- \[在做\] （在手机上）订周五去杭州的票$/);
  assert.equal(thingsSection([], 0), '');
  assert.equal(thingsSection([things[2]], 1000), '', 'ended before these records: not theirs');
  const ask = extractPrompt({ text: '[06-22 20:00] 他：订票', open: '- x', things: sec });
  assert.match(ask, /=== 已有：还没了的事 ===\n- x\n=== 事情簿：[^\n]+\n- \[做完了\][^\n]+\n- \[在做\][^\n]+\n\n=== 这段时间的记录 ===/);
  assert.doesNotMatch(extractPrompt({ text: 'x', open: '- x' }), /事情簿：|\{things\}/, 'no book, no section');
  assert.match(extractPrompt({ text: 'x' }), /事情簿上有的事[^\n]*不记进这里/);
});

test('consolidation cut short at maxTokens is said as that: nothing applied, the cursor stays', async () => {
  const h = harness();
  let finish = 'max-tokens', text = '{"day":"搬家","open":[{"text":"周六搬';
  h.ctx.llm.stream = (opts) => { h.calls.push(opts); return (async function* () { yield { type: 'text-delta', text }; yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 16384 } }; yield { type: 'finish', reason: { kind: finish } }; })(); };
  apply(h.ctx, { home: h.home, consolidateEveryLines: 1000 });
  say(h, '下周六我搬家');
  const r = await h.services.dotMemory.consolidate();
  assert.deepEqual(r, { error: 'reply cut at maxTokens' });
  assert.deepEqual(h.audit.filter((e) => e.event === 'consolidate-failed').map((e) => e.error), ['output cut at maxTokens (16384 output tokens)']);
  assert.equal(h.audit.filter((e) => e.event === 'consolidate-unparsed').length, 0, 'not a JSON that could not be read');
  assert.ok(h.services.dotMemory.status().sinceCursor > 0, 'what it did not read is still to be read');
  // nothing came back at all: a failure of its own, not an "empty reply" guess
  finish = 'stop'; text = '';
  assert.match((await h.services.dotMemory.consolidate()).error, /^empty: no words/);
});

test('consolidation while the account is held: not a failure of its own — no warning, nothing halved — and it goes on once the hold is over', async () => {
  const h = harness();
  let held = true;
  const stream = h.ctx.llm.stream;
  h.ctx.llm.stream = (opts) => (held ? (async function* () { h.calls.push(opts); yield { type: 'finish', reason: { kind: 'error', failure: { code: 'QUOTA', message: 'not sent: the account is held (quota)', held: true } } }; })() : stream(opts));
  apply(h.ctx, { home: h.home, consolidateEveryLines: 1000 });
  say(h, '下周六我搬家');
  for (let i = 0; i < 3; i++) assert.deepEqual(await h.services.dotMemory.consolidate(), { skipped: 'account held: quota', held: true });
  assert.equal(h.audit.filter((e) => e.event === 'consolidate-failed').length, 0);
  assert.equal(h.warns.filter((w) => /consolidation failed/.test(w)).length, 0);
  held = false;
  assert.equal((await h.services.dotMemory.consolidate()).ok, true);
  assert.equal(h.services.dotMemory.status().sinceCursor, 0);
});

test('her conversation no longer fits the model: handed over at once, whatever its size — and only once; a turn that broke otherwise is not', async () => {
  const h = harness({ llmReply: '{}' });
  apply(h.ctx, { home: h.home, handoffTokens: 100000, minTokensBetweenHandoffs: 1000, consolidateEveryLines: 1000 });
  const broke = (id, code) => { h.emit(id, 'turn/start', {}); h.emit(id, 'user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: '在吗' }] }, { surfaceOp: 'append' }); h.emit(id, 'turn/end', { reason: { kind: 'error', error: { code, message: 'x' } } }); };
  broke('s1', 'SERVER');
  await wait(50);
  assert.deepEqual(h.archived, [], 'a server error is not the conversation\'s size');
  broke('s1', 'CONTEXT_WINDOW_EXCEEDED');
  await wait(50);
  assert.deepEqual(h.archived, ['s1']);
  assert.equal(h.session, 's2');
  assert.equal(h.audit.findLast((e) => e.event === 'handoff').why, 'overflow');
  broke('s2', 'CONTEXT_WINDOW_EXCEEDED');
  await wait(50);
  assert.deepEqual(h.archived, ['s1'], 'the one it made is not handed over again');
  assert.ok(h.audit.some((e) => e.event === 'handoff-skipped' && e.why === 'overflowed again'));
});

test('sayings: how she answered him before on the same kind of thing — only exchanges he went on from, older than what she is shown', async () => {
  const h = harness({ recall: true });
  apply(h.ctx, { home: h.home, consolidateEveryLines: 1000, recallEmbedder: h.recallEmbedder, recallMinQueryLength: 0 });
  const mem = h.services.dotMemory;
  const his = (text) => h.emit('s0', 'user/message', { source: { kind: 'user', rpcId: 'qq-1' }, content: [{ type: 'text', text }] }, { surfaceOp: 'append' });
  const ats = [];
  for (const [a, b] of [['下周六我搬家', '搬去哪'], ['搬到天河那边', '那挺近的 / 要帮忙吗'], ['搬家好累', '辛苦啦']]) {
    ats.push(Date.now()); his(a); await wait(3); mem.herSaid({ session: 's0', text: b }); await wait(1001);
  }
  await wait(10);
  const got = await mem.sayings('搬家', { n: 4 });
  assert.deepEqual(got.map((x) => [x.his, x.her]).sort(), [['下周六我搬家', '搬去哪'], ['搬到天河那边', '那挺近的 / 要帮忙吗']], 'the last one he did not go on from');
  const older = await mem.sayings('搬家', { n: 4, before: ats[1] });
  assert.deepEqual(older.map((x) => x.her), ['搬去哪'], 'what she is shown already is left out');
  assert.deepEqual(await mem.sayings('搬家', { n: 0 }), []);
  assert.deepEqual(await mem.sayings('', { n: 4 }), []);
  // hers: one she dropped never comes; one she keeps comes first, whatever the words (and even with none)
  const { stampOf } = await import('../src/dot/sayings.js');
  const dropped = await mem.sayings('搬家', { n: 4, choices: { drop: [{ quote: '搬去哪' }], keep: [] } });
  assert.deepEqual(dropped.map((x) => x.her), ['那挺近的 / 要帮忙吗']);
  const kept = await mem.sayings('完全无关的话', { n: 4, choices: { drop: [], keep: [{ stamp: stampOf(ats[2]) }] } });
  assert.deepEqual([kept[0].his, kept[0].her], ['搬家好累', '辛苦啦'], 'kept first');
  assert.equal(new Set(kept.map((x) => x.at)).size, kept.length, 'each once');
  assert.deepEqual((await mem.sayings('', { n: 4, choices: { drop: [], keep: [{ quote: '辛苦啦' }] } })).map((x) => x.her), ['辛苦啦']);
  for (const d of h.effects) if (typeof d === 'function') d();
});

test('his name inside a longer name is still a claim to be him; a one-character name of his counts only whole', async () => {
  const { isOwnerName } = await import('../src/memory/store.js');
  const people = { u1: { id: 'u1', tier: 'owner', handles: ['qq:7', 'qq:name:宽'], names: ['宽', 'awwaw'], counts: {} } };
  assert.equal(isOwnerName(people, 'awwaw（他本人，号码已核对）', 'qq'), true);
  assert.equal(isOwnerName(people, '真·ＡＷＷＡＷ ', 'qq'), true);
  assert.equal(isOwnerName(people, '宽', 'qq'), true);
  assert.equal(isOwnerName(people, '宽带客服', 'qq'), false);
  assert.equal(isOwnerName(people, 'ttbtt', 'qq'), false);
  assert.equal(isOwnerName(people, 'awwaw（他本人）', 'wechat'), false);
});
