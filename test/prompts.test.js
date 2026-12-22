import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configure, prompt, table, list, raw, fill, overridePath, stamp } from '../src/prompts.js';
import { chanceText } from '../src/trunk/clock.js';

const HOME = mkdtempSync(join(tmpdir(), 'dot-prompts-test-'));
configure({ home: HOME });
const SRC = new URL('../src/', import.meta.url);
const files = readdirSync(new URL('prompts/', SRC)).filter((f) => f.endsWith('.txt')).map((f) => f.slice(0, -4)).sort();
const code = (dir = SRC) => readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? (d.name === 'prompts' ? [] : code(new URL(`${d.name}/`, dir))) : d.name.endsWith('.js') ? [readFileSync(new URL(d.name, dir), 'utf8')] : []));
const NOT_PROMPTS = new Set(['dot.scenes', 'memory.json', 'memory.md', 'memory.v019.json']); // look like ids, are not

test('prompts: every file in src/prompts is used by the code, and every id the code names has a file', () => {
  const src = code().join('\n');
  const named = new Set([...src.matchAll(/'((?:dot|phone|computer|web|qq|memory|interlude)\.[a-z][a-z0-9-]*(?:\.[a-z0-9-]+)*)'/g)].map((m) => m[1]).filter((id) => !NOT_PROMPTS.has(id)));
  for (const id of files) assert.ok(named.has(id), `${id}.txt is not used`);
  for (const id of named) assert.ok(files.includes(id), `code names ${id}, no such file`);
  assert.deepEqual(list().map((x) => x.id), files);
});

test('hands: only selected actions and the two looks offer optional pictures', async () => {
  const phone = await import('../src/phone/tools.js'), browser = await import('../src/computer/browser.js');
  const defs = [...phone.toolDefs(), ...browser.toolDefs()].filter((t) => t.parameters.properties.image);
  assert.deepEqual(defs.map((t) => t.name), ['phone_look', 'phone_tap', 'phone_open', 'phone_wait', 'browser_open', 'browser_look', 'browser_act']);
  for (const t of defs) {
    assert.equal(t.parameters.properties.image.type, 'boolean');
    assert.ok(!t.parameters.required.includes('image'));
    assert.match(t.description, /image/);
  }
});

test('prompts page: lists every file exactly once, and every entry renders', async () => {
  const { entries, renderEntry, full } = await import('../scripts/prompts.mjs');
  configure({ home: HOME });
  assert.deepEqual(entries.flatMap((e) => e.files).sort(), files);
  for (const e of entries) {
    const r = await renderEntry(e);
    assert.ok(r && !r.startsWith('（没拼出来'), `${e.id}: ${r.slice(0, 200)}`);
    assert.doesNotMatch(r, /\{(?:silent|phonePrefix|vmPrefix|rules|apps|canon|length|phase|contactRule|agency|browsing|herLife|play|playRules|playApps|playActions|collect|style|seed|playIntents|contact)\}/, e.id);
  }
  assert.match(await full(), /[\s\S]*# 你是 小点[\s\S]*# 你的记忆[\s\S]*粉店关门了$/);
});

test('prompts loader: an override in <home>/prompts wins, edits show without a restart, removing it brings the built-in back', () => {
  const builtin = raw('dot.trunk.sent.nothing');
  assert.equal(builtin, 'QQ 没把它发出去，也没说为什么。');
  mkdirSync(join(HOME, 'prompts'), { recursive: true });
  writeFileSync(overridePath('dot.trunk.sent.nothing'), '你忙的时候来的。\n');
  assert.equal(prompt('dot.trunk.sent.nothing'), '你忙的时候来的。');
  assert.equal(list().find((x) => x.id === 'dot.trunk.sent.nothing').override, overridePath('dot.trunk.sent.nothing'));
  writeFileSync(overridePath('dot.trunk.sent.nothing'), '刚才来的。\r\n');
  utimesSync(overridePath('dot.trunk.sent.nothing'), new Date(), new Date(Date.now() + 5000));
  assert.equal(prompt('dot.trunk.sent.nothing'), '刚才来的。');
  rmSync(overridePath('dot.trunk.sent.nothing'));
  assert.equal(prompt('dot.trunk.sent.nothing'), builtin);
  assert.throws(() => prompt('dot.nope'), /unknown prompt/);
  assert.throws(() => prompt('../package'), /unknown prompt/);
});

test('prompts overrides: a `# base:` line is not part of the text; a changed built-in shows as stale, a missing base as unbased', () => {
  const id = 'dot.trunk.sent.nothing', at = () => list().find((x) => x.id === id);
  mkdirSync(join(HOME, 'prompts'), { recursive: true });
  const touch = () => utimesSync(overridePath(id), new Date(), new Date(Date.now() + Math.random() * 1e6));
  writeFileSync(overridePath(id), stamp(id, '你忙的时候来的。'));
  assert.match(readFileSync(overridePath(id), 'utf8'), /^# base: [0-9a-f]{12}\n你忙的时候来的。\n$/);
  assert.equal(raw(id), '你忙的时候来的。');
  assert.equal(at().stale, undefined); assert.equal(at().unbased, undefined);
  writeFileSync(overridePath(id), '# base: 000000000000\n你忙的时候来的。\n'); touch();
  assert.equal(raw(id), '你忙的时候来的。');
  assert.equal(at().stale, true);
  writeFileSync(overridePath(id), '你忙的时候来的。\n'); touch();
  assert.equal(at().unbased, true);
  rmSync(overridePath(id));
  assert.equal(at().override, null);
});

test('prompts loader: placeholders, a missing one left as written and warned once, empty placeholder lines dropped, tables', () => {
  const warns = [];
  configure({ logger: { warn: (m) => warns.push(m) } });
  assert.equal(fill('a {x} {y}', { x: 1 }, 't'), 'a 1 {y}');
  assert.equal(fill('{y}', {}, 't'), '{y}');
  assert.equal(warns.length, 1);
  assert.equal(fill('a\n{x}\nb\n{y}', { x: '', y: '' }), 'a\nb');
  assert.equal(fill('{v}', { v: '{w}' }), '{w}', 'values are not filled again');
});

test('chance: missing times stay unknown and custom templates can show both times and busy hands', (t) => {
  configure({ home: HOME });
  assert.match(chanceText({ now: Date.now() }), /他上次说话：还没有记录。你上次跟他说话：还没有记录。/);
  mkdirSync(join(HOME, 'prompts'), { recursive: true });
  const file = overridePath('dot.trunk.chance');
  t.after(() => rmSync(file));
  writeFileSync(file, '{him} / {her} / {hands}');
  const now = new Date(2026, 11, 5, 12, 0).getTime();
  assert.equal(chanceText({ now, him: now - 60_000, her: now - 120_000, hands: 2 }),
    '12-05 11:59，1 分钟前 / 12-05 11:58，2 分钟前 / 手正在办事（2 件）。');
});

test('a table someone overrode before a key was added still has that key: the built-in under the override', () => {
  configure({ home: HOME });
  mkdirSync(join(HOME, 'prompts'), { recursive: true });
  writeFileSync(overridePath('dot.trunk.chance.hands'), '# base: 000000000000\nbusy=手在忙（{n} 件）。\n');
  const t = table('dot.trunk.chance.hands', { n: 2 });
  assert.equal(t.busy, '手在忙（2 件）。');
  assert.equal(t.idle, '手上没有在办的事。', 'in the built-in, not in the override: not undefined');
  rmSync(overridePath('dot.trunk.chance.hands'));
  assert.equal(table('dot.trunk.chance.hands', { n: 1 }).busy, '手正在办事（1 件）。');
});

test('integrity: the prompt files on disk when dsh started are remembered; an unknown id is said as that', async () => {
  const { LOADED } = await import('../src/integrity.js');
  assert.ok(LOADED.prompts.has('dot.trunk.notice.label'));
  assert.throws(() => prompt('no.such.prompt'), /unknown prompt: no\.such\.prompt/);
});
