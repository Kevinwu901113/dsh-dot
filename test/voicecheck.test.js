// dsh-dot/voicecheck: her voice counted against his replies by code, and the regression set run through voicetest.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { asks, caseInput, measure, normal, sent, table, OVER_MAX, TAIL_MAX } from '../src/dot/voicecheck.js';
import { leadInput, reportInput, sayInput } from '../src/dot/say.js';
import { createStatus } from '../src/dot/status.js';
import { prompt } from '../src/prompts.js';

const SET = JSON.parse(readFileSync(new URL('../examples/voice-regression.json', import.meta.url), 'utf8'));

test('voicecheck: what would be sent is counted — CJK by character, markers, [不回] and white space not at all', () => {
  assert.deepEqual(sent('醒啦'), { lines: ['醒啦'], chars: 2, messages: 1, picture: false, silent: false });
  assert.equal(sent('你看看这个\n[表情包 sticker:5f3a9c21d0]').chars, 5, 'a sticker is not words');
  assert.equal(sent('你看看这个\n[表情包 sticker:5f3a9c21d0]').messages, 2, 'it is a message');
  assert.equal(sent('好 [face:178]').chars, 1);
  assert.equal(sent('[表情包 sticker:deadbeef00]', { has: () => false }).silent, true, 'a sticker she does not have does not go');
  assert.deepEqual(sent('[不回]'), { lines: [], chars: 0, messages: 0, picture: false, silent: true });
  assert.deepEqual([sent('醒了\n今天 想干嘛？').chars, sent('醒了\n今天 想干嘛？').messages], [8, 2], 'lines, each a message; punctuation is a character');
  assert.equal(sent('```\n1. a\n2. b\n```').messages, 1, 'a fenced block is one message');
  assert.equal(sent('（探头）醒啦').chars, 2, 'a stage direction is not said');
});

test('voicecheck: a question at the end, and the same as his', () => {
  for (const q of ['吃什么呢？', '怎么啦?', '是吗', '真的吗～', '嗯呐？！', '在吗😂']) assert.equal(asks(q), true, q);
  for (const q of ['我在呢', '好吧', '都三点了！', '收到~', '', undefined]) assert.equal(asks(q), false, String(q));
  assert.equal(normal('醒啦~'), normal('醒呀！'));
  assert.equal(normal('OK～'), 'ok');
  assert.equal(normal('知道啦'), '知道');
});

test('voicecheck: a case passes while over and the tail question each stay at or under their limit', () => {
  assert.deepEqual([OVER_MAX, TAIL_MAX], [0.2, 0.2]);
  const k = { name: '开机', want: ['醒啦'] };
  const m = measure(k, ['醒啦', '醒了~', '醒啦醒啦，今天打算干嘛呀？', '[不回]', '!! empty: no text']);
  assert.deepEqual(m, { runs: 5, failed: 1, refChars: 2, chars: 2.5, messages: 1, over: 0.25, ask: 0.25, made: null, silent: 0.25, picture: 0, refPicture: false, same: 0.25, pass: false });
  assert.equal(measure(k, ['醒啦', '嗯', '醒了', '在', '醒啦~']).pass, true);
  assert.equal(measure(k, ['!! empty']).pass, null, 'no run came back: not a pass, not a fail');
  // words that would say she is doing what nothing has her doing: counted where a case names them, and too many do not pass
  const idle = { want: ['没在刷'], avoid: ['刷到', '视频'] };
  assert.deepEqual([measure(idle, ['没在刷', '没呢', '在刷短视频', '刷到个金毛']).made, measure(idle, ['没在刷', '没呢', '在刷短视频', '刷到个金毛']).pass], [0.5, false]);
  assert.deepEqual([measure(idle, ['没在刷', '没呢', '发呆', '没']).made, measure(idle, ['没在刷', '没呢', '发呆', '没']).pass], [0, true]);
  // his own reply asks: a question at the end is not counted
  assert.equal(measure({ want: ['吃什么呢？'] }, ['吃啥？', '吃什么呢']).ask, null);
  // over: max(2 × his longest, his longest + 6) — by his longest, 「嗯呐？」: nine characters, not ten
  assert.equal(measure({ want: ['？', '嗯呐？'] }, ['怎么啦怎么啦怎么啦', '怎么啦怎么啦怎么啦？']).over, 0.5);
  assert.equal(measure({ want: ['你看看这个呀'] }, ['你看看这个呀你看看这个呀', '你看看这个呀你看看这个呀！']).over, 0.5, 'twice his, not more');
  // a sticker: beside whether his has one; the same only with the same kind of picture
  const s = { want: ['你看看这个\n[表情包 sticker:5f3a9c21d0]'], stickers: [{ id: '5f3a9c21d0' }] };
  assert.deepEqual(['picture', 'refPicture', 'same'].map((x) => measure(s, ['你看看这个！\n[表情包 sticker:5f3a9c21d0]', '你看看这个'])[x]), [0.5, true, 0.5]);
  assert.equal(measure({ want: ['？'] }, ['[不回]']).same, 0, 'saying nothing is not 「？」');
});

test('voicecheck: a case is composed by the builder speak() uses for its shape; a line may be a prompt by id', () => {
  const none = prompt('dot.say.fact.none').trim();
  assert.equal(caseInput({ shape: 'reply', his: '开机', facts: [{ prompt: 'dot.say.fact.none' }] }), sayInput({ dialogue: [{ who: 'owner', text: '开机' }], stickers: [], facts: [none] }));
  assert.match(caseInput({ shape: 'reply', his: '早啊', now: '2026-11-29T15:00', quietMinutes: 840 }), /（现在 2026-11-29 15:00 星期日 下午，在这之前你们 14 小时没说话）/, 'a case names its clock: when, and how long it had been quiet');
  assert.equal(caseInput({ shape: 'lead', his: '去找些表情包' }), leadInput({ his: '去找些表情包', stickers: [] }));
  const must = { prompt: 'dot.plain.stopped', what: 'x', how: { prompt: 'dot.plain.how.stopped.talking' } };
  assert.equal(caseInput({ shape: 'report', his: '停', must: [must] }), reportInput({ his: '停', must: [`「x」停下了：${prompt('dot.plain.how.stopped.talking').trim()}。`], stickers: [] }));
  assert.match(caseInput({ shape: 'reply', unprompted: true, dialogue: [{ who: 'her', text: '好' }], about: '想给他看看' }), /（你和他在 QQ 上最近的对话）\n你：好[\s\S]*想给他看看/);
  assert.equal(caseInput({ name: 'old', text: '原样' }), '原样', 'the old { name, text } case');
  assert.throws(() => caseInput({ name: 'x', shape: 'chat' }), /reply, report or lead/);
  // every case of the set composes, and names what he accepted
  for (const k of SET.cases) { assert.ok(caseInput(k).length > 50, k.name); assert.ok(k.want?.length, k.name); }
});

test('voicetest regression: the set through voicetest with a fake model — inputs from say.js, the stamped file, the table, the change against the run before', async () => {
  const home = mkdtempSync(join(tmpdir(), 'dot-voice-'));
  const was = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  try {
    const sentReq = [], audits = [];
    let card = '# 你是 小点\n话不多。';
    let reply = (text) => (text.includes('他：开机') ? '醒啦\n今天想干嘛呀？' : text.includes('喂喂喂') ? '嗯呐？' : '好');
    const ctx = {
      get: (n) => ({
        dshInterlude: { cardText: () => card },
        agentDefaultModel: { currentSelection: () => ({ provider: 'p', model: 'm', reasoningEffort: 'low' }) },
        llm: { stream: (o) => { sentReq.push(o); const t = reply(o.messages[0].content[0].text); return (async function* () { if (t) yield { type: 'text-delta', text: t }; yield { type: 'finish', reason: { kind: 'stop' } }; })(); } },
      }[n]),
    };
    const status = createStatus({ ctx, cfg: { sayEffort: '', sayMaxTokens: 600 }, audit: (e, d) => audits.push({ e, ...d }), sessions: {}, turns: {} });
    const first = await status.voicetest('regression', '2');
    assert.equal(sentReq.length, SET.cases.length * 2, 'n × cases calls');
    // the input is say.js's, and the system is what speak() writes with: a card that does not say how she talks gets dot.say.style
    const open = sentReq.find((o) => o.messages[0].content[0].text.includes('他：开机'));
    { const now = Date.parse('2026-11-29T09:20'); assert.equal(open.messages[0].content[0].text, sayInput({ dialogue: [{ who: 'owner', text: '开机' }], stickers: [], facts: [prompt('dot.say.fact.none').trim()], now, quietSince: now - 560 * 60000 }), 'with the clock the case names, as speak() gives it'); }
    assert.equal(open.system, `${card}\n\n${prompt('dot.say.style').trim()}`);
    assert.deepEqual([open.maxTokens, open.reasoningEffort], [600, 'low']);
    const file = join(home, 'dot-replay', 'voice-regression.out.json');
    const run = JSON.parse(readFileSync(file, 'utf8'));
    assert.deepEqual(Object.keys(run), ['at', 'file', 'times', 'model', 'effort', 'build', 'cardSha', 'inputsSha', 'out']);
    assert.match(run.cardSha, /^[0-9a-f]{12}$/);
    assert.match(run.inputsSha, /^[0-9a-f]{12}$/);
    assert.deepEqual(run.out[0].said, ['醒啦\n今天想干嘛呀？', '醒啦\n今天想干嘛呀？']);
    assert.equal(run.out[0].check.pass, false);
    const lines = first.split('\n');
    assert.match(lines[0], /^p\/m \(low\) · build \S+ · card [0-9a-f]{12} · inputs [0-9a-f]{12} · 2× a case$/);
    assert.equal(lines[1], '开机 「醒啦」 chars 9/2 · over 100% · ask 100% · silent 0% · pic 0%/ref no · msgs 2 · same 0% · FAIL');
    assert.ok(lines.includes('喂喂喂 「嗯呐？」「？」「怎么啦？」 chars 3/4 · over 0% · ask — · silent 0% · pic 0%/ref no · msgs 1 · same 100% · pass'));
    assert.ok(lines.includes('开机: 「醒啦 / 今天想干嘛呀？」'), 'up to two replies of a failing case, each once');
    assert.match(first, /\n9 cases: 8 pass, 1 fail · 18 runs, 0 failed call\(s\) · over 11% · ask 14% · silent 0%\n→ .*voice-regression\.out\.json$/);
    assert.doesNotMatch(first, /against the run of/, 'nothing before it');
    // the card changes and the voice with it: the run before is compared with, and what differs is said
    card = '# 你是 小点\n## 怎么说话\n短。';
    reply = (text) => (text.includes('他：开机') ? '醒啦' : '');
    const second = await status.voicetest('regression', '2');
    assert.equal(sentReq.at(-1).system, card, 'a card that says how she talks goes alone');
    assert.match(second, /\nagainst the run of \S+: differs in card\n开机: chars 9→2 · over 100%→0% · ask 100%→0% · silent 0%→0% · FAIL→pass\n/);
    assert.match(second, /\n喂喂喂 「嗯呐？」「？」「怎么啦？」 · 2 failed · no run\n/, 'a call that brought nothing back is counted apart');
    assert.ok(audits.some((a) => a.e === 'voicetest' && a.times === 2));
    // the old file: { name, text } cases, no want — written as before
    const old = join(home, 'dot-replay', 'old.json');
    (await import('node:fs')).writeFileSync(old, JSON.stringify({ times: 1, cases: [{ name: 'a', text: '原样' }] }));
    assert.equal(await status.voicetest('old.json'), `1 case(s) → ${old}.out.json`);
    assert.equal(sentReq.at(-1).messages[0].content[0].text, '原样');
  } finally { if (was === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = was; }
});

test('/dot voicetest <file|regression> [n]: the file or the set, and how many times', async () => {
  const { dotCommand } = await import('../src/dot/command.js');
  const got = [];
  const cmd = dotCommand({ stop: () => '', status: async () => '', voicetest: async (f, n) => { got.push([f, n]); return 'ok'; } });
  for (const rawInput of ['voicetest regression', 'voicetest regression 3', 'voicetest kept.json']) await cmd.handler({ rawInput });
  assert.deepEqual(got, [['regression', undefined], ['regression', '3'], ['kept.json', undefined]]);
  assert.match(cmd.input.hint, /voicetest <file\|regression> \[n\]/);
});

test('12-01: a report case may carry her points, together, and someone else to say it to — built as speak() builds it', async () => {
  const { caseInput } = await import('../src/dot/voicecheck.js');
  const { reportInput } = await import('../src/dot/say.js');
  assert.equal(caseInput({ shape: 'report', his: '查到了吗', must: ['「查」做完了。'], points: ['第一天采集', '「查」做完了。'], about: '我觉得靠谱', together: true }), reportInput({ his: '查到了吗', must: ['「查」做完了。', '第一天采集'], about: '我觉得靠谱', stickers: [], together: true }));
  assert.equal(caseInput({ shape: 'report', target: '[群 1] 跑团', context: '有人问几点', said: ['可以回'], points: ['七点'] }), reportInput({ must: ['七点'], stickers: [], target: '[群 1] 跑团', facts: ['有人问几点'], said: ['可以回'] }));
});
