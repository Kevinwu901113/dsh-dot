// dsh-dot/ask: a model outside she can ask (dot.ask). The command is run here as the real thing is: spawn, no shell,
// an empty temp folder, killed at its time — with `node -e` standing in for agy.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply } from '../src/dot/core.js';
import { askSettings, createAsk, resolveCommand, ANSWER_MAX } from '../src/dot/ask.js';
import { prompt, raw } from '../src/prompts.js';
import { DOT_TOOLS, HER_TOOLS } from '../src/tool-prefixes.js';
import { hookTable } from './hooks.js';

const node = (script, extra = {}) => ({ command: [process.execPath, '-e', script, '{question}'], name: 'Gemini', ...extra });
/** A fake command that writes what it got (argv, cwd, what is in cwd, stdin) to `file` and answers. */
const recorder = (file, answer = '是一个梗。') => node(`const fs=require('fs');let stdin='';try{stdin=fs.readFileSync(0,'utf8')}catch(e){stdin='ERR:'+e.code}fs.writeFileSync(${JSON.stringify(file)},JSON.stringify({argv:process.argv.slice(1),cwd:process.cwd(),files:fs.readdirSync('.'),stdin}));process.stdout.write(${JSON.stringify(answer)})`);
function asker(raw, { used = 0 } = {}) {
  let n = used; const audit = [];
  const a = createAsk({ settings: askSettings(raw), used: () => n, use: () => { n += 1; }, audit: (event, data) => audit.push({ event, ...data }) });
  return { a, audit, count: () => n };
}

test('ask: with no dot.ask.command there is no ask (askSettings null), and the tool names are classified as hers', () => {
  assert.equal(askSettings(undefined), null);
  assert.equal(askSettings({ name: 'Gemini' }), null);
  assert.equal(askSettings({ command: [] }), null);
  assert.equal(createAsk({ settings: null, used: () => 0, use() {} }), null);
  assert.deepEqual(askSettings({ command: ['agy', '-p', '{question}'] }), { command: ['agy', '-p', '{question}'], name: 'agy', timeoutMs: 90000, perDay: 50 });
  assert.ok(DOT_TOOLS.includes('ask') && HER_TOOLS.includes('ask'));
});

test('ask: the question reaches the command as one argument, untouched — quotes, line breaks, $(), backticks, {question} — with only the frame before it; stdin closed; an empty temp folder, removed after', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ask-rec-'));
  const file = join(dir, 'got.json');
  const { a, audit, count } = asker(recorder(file, '\x1b[1m是\x1b[0m一个梗。\r\n'));
  const q = `"哈基米" 是什么意思？\n它'和' $(touch ${join(dir, 'pwned')}) 有关吗 \`id\` {question} $HOME`;
  const r = await a.ask(q);
  assert.deepEqual(r, { status: 'answered', answer: '是一个梗。', name: 'Gemini', left: 49, truncated: false });
  const got = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(got.argv.length, 1);
  assert.equal(got.argv[0], prompt('dot.ask.frame', { question: q }));
  assert.ok(got.argv[0].endsWith(`\n${q}`));
  // Nothing else goes out: the frame (fixed text) and her question are the whole of it.
  assert.equal(got.argv[0].slice(0, -q.length), raw('dot.ask.frame').replace('{question}', ''));
  assert.equal(existsSync(join(dir, 'pwned')), false);
  assert.equal(got.stdin, '');
  assert.deepEqual(got.files, []);
  assert.match(got.cwd, /dot-ask-/);
  assert.equal(existsSync(got.cwd), false);
  assert.equal(count(), 1);
  assert.equal(audit.length, 1);
  assert.equal(audit[0].event, 'ask'); assert.equal(audit[0].ok, true); assert.equal(audit[0].question, q.trim()); assert.equal(audit[0].chars, 5);
  assert.equal(typeof audit[0].ms, 'number'); assert.equal(audit[0].answer, undefined);
});

test('ask: a command that does not answer in time is killed and she is told so; a nonzero exit says its code and the first line of stderr', async () => {
  const { a, audit } = asker(node('setTimeout(()=>{},60000)', { timeoutSec: 0.3 }));
  const t0 = Date.now();
  const r = await a.ask('慢');
  assert.ok(Date.now() - t0 < 5000);
  assert.equal(r.status, 'failed'); assert.match(r.why, /等了 0 秒没回，停掉了|没回，停掉了/); assert.equal(r.left, 49);
  assert.equal(audit[0].ok, false);
  const b = asker(node("process.stderr.write('\\n  auth: not logged in\\nmore\\n');process.exit(3)"));
  const e = await b.a.ask('x');
  assert.equal(e.status, 'failed');
  assert.equal(e.why, 'Gemini 出错退出了（退出码 3）：auth: not logged in');
  assert.equal(b.audit[0].stderr, 'auth: not logged in'); assert.equal(b.audit[0].code, 3);
  const z = await asker(node('')).a.ask('x');
  assert.deepEqual(z, { status: 'failed', why: 'Gemini 什么也没回', left: 49 });
});

test('ask: a command not found says so and counts nothing; ~ and absolute paths, and ~/.local/bin beyond PATH, are looked in', async () => {
  const { a, count } = asker({ command: ['no-such-ask-cmd', '{question}'] });
  const r = await a.ask('x');
  assert.equal(r.status, 'failed'); assert.match(r.why, /^找不到 no-such-ask-cmd（没装，或者不在 PATH 和 .*\.local\/bin、\/opt\/homebrew\/bin、\/usr\/local\/bin 里）$/);
  assert.equal(count(), 0);
  const home = mkdtempSync(join(tmpdir(), 'ask-home-'));
  mkdirSync(join(home, '.local', 'bin'), { recursive: true });
  const bin = join(home, '.local', 'bin', 'agy');
  writeFileSync(bin, '#!/bin/sh\necho hi\n'); chmodSync(bin, 0o755);
  assert.equal(resolveCommand('agy', { env: { PATH: '/usr/bin:/bin' }, home }), bin);
  assert.equal(resolveCommand('~/.local/bin/agy', { env: { PATH: '' }, home }), bin);
  assert.equal(resolveCommand(bin, { env: { PATH: '' }, home }), bin);
  assert.equal(resolveCommand('~/nope', { env: { PATH: '' }, home }), '');
});

test('ask: an answer past the cap is cut and says how much is left out', async () => {
  const { a, audit } = asker(node(`process.stdout.write('字'.repeat(${ANSWER_MAX + 123}))`));
  const r = await a.ask('长');
  assert.equal(r.truncated, true);
  assert.equal(r.answer, `${'字'.repeat(ANSWER_MAX)}\n……（后面还有 123 字没给）`);
  assert.equal(audit[0].chars, ANSWER_MAX + 123); assert.equal(audit[0].truncated, true);
});

test('ask: one at a time — a second question while one is out is told so at once, not queued', async () => {
  const { a, count } = asker(node("setTimeout(()=>process.stdout.write('好'),300)"));
  const first = a.ask('一');
  const second = await a.ask('二');
  assert.deepEqual(second, { status: 'failed', why: '上一个问题还在等 Gemini 回，等它回来再问', left: 49 });
  assert.equal((await first).status, 'answered');
  assert.equal(count(), 1);
  assert.equal((await a.ask('三')).status, 'answered');
});

// The plugin as it is put together: the tool is there only with dot.ask.command, and today's count is in
// dsh-dot-state.json (the day stats), so a restart does not start it again.
function plugin(dsh, cfg) {
  process.env.DSH_HOME = dsh;
  const home = join(dsh, 'dot');
  const { add: addHook } = hookTable();
  const tools = {}, effects = [];
  const services = { tools: { register: (t) => { tools[t.name] = t; return () => {}; } } };
  const ctx = {
    logger: () => ({ info() {}, warn() {}, error() {}, debug() {} }),
    on: (name, fn, opts) => { if (name !== 'session/event') addHook(name, fn, opts); },
    effect(fn) { effects.push(fn()); },
    systemPrompt: { context() {}, section() { return () => {}; }, getSectionOrder: () => 0 },
    inject(deps, fn) { if (deps.every((d) => this.get(d))) fn({ ...this, ...Object.fromEntries(deps.map((d) => [d, this.get(d)])) }); },
    get: (name) => (name === 'systemPrompt' ? ctx.systemPrompt : services[name]),
    provide: (name, v) => { services[name] = v; },
  };
  apply(ctx, { home, budgetPollSeconds: 0, awakeHours: '00:00-24:00', ...cfg });
  return { tools, services, shown: (v) => tools.ask.output.render({}, v)[0].text, stop: () => { for (const d of effects) if (typeof d === 'function') d(); } };
}

test('ask in the plugin: no tool without dot.ask.command; with it, the description says the facts, results read as she sees them, and the day\'s count survives a restart', async () => {
  const dsh = mkdtempSync(join(tmpdir(), 'dsh-ask-'));
  writeFileSync(join(dsh, 'dsh-dot-state.json'), JSON.stringify({ lastSession: 's1' }));
  const off = plugin(dsh, {});
  assert.equal(off.tools.ask, undefined);
  assert.ok(off.tools.hands && off.tools.say);
  off.stop();

  const on = plugin(dsh, { ask: node("process.stdout.write('猫的昵称。')", { perDay: 2 }) });
  assert.equal(on.tools.ask.description, prompt('dot.ask-tool', { name: 'Gemini', limit: '一天最多问 2 次。' }));
  assert.match(on.tools.ask.description, /问 Gemini/);
  assert.match(on.tools.ask.description, /离开这台机器/);
  assert.deepEqual(Object.keys(on.tools.ask.parameters.properties), ['question']);
  const r = await on.tools.ask.execute({ question: '哈基米是什么' });
  assert.equal(on.shown(r), '猫的昵称。\n（以上是 Gemini 说的，没核实。今天还能问 1 次。）');
  assert.equal(on.services.dshDot.stats().asked, 1);
  on.stop();

  const again = plugin(dsh, { ask: node("process.stdout.write('又一个。')", { perDay: 2 }) });
  assert.equal(again.shown(await again.tools.ask.execute({ question: '二' })), '又一个。\n（以上是 Gemini 说的，没核实。今天还能问 0 次。）');
  const refused = await again.tools.ask.execute({ question: '三' });
  assert.equal(again.shown(refused), '没问成：今天的 2 次已经问完了，明天再问。今天还能问 0 次。');
  again.stop();
  assert.equal(JSON.parse(readFileSync(join(dsh, 'dsh-dot-state.json'), 'utf8')).stats.asked, 2);

  const nolimit = plugin(mkdtempSync(join(tmpdir(), 'dsh-ask-')), { ask: { command: ['no-such-ask-cmd'], name: 'Gemini', perDay: 0 } });
  assert.doesNotMatch(nolimit.tools.ask.description, /一天最多/);
  assert.match(nolimit.shown(await nolimit.tools.ask.execute({ question: 'x' })), /^没问成：找不到 no-such-ask-cmd（.*）。$/);
  nolimit.stop();
});
