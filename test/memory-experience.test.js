import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { privateExperience } from '../src/memory-main/experience.js';
import { createMemory } from '../src/memory-main/index.js';

const bound = { self: '1', place: 'user:2' };
const cfg = { recallBackend: 'local', recallMinQueryLength: 4, recallLexical: true };
const sample = [
  '替我把深蓝海报发给小李', '深蓝海报已经准备好了', '我想吃面', '吃萝卜面怎样',
  '这件事我已经自己处理了，先不要发', '好，我不再动它',
].map((text, i) => ({
  who: i % 2 ? 'her' : 'owner', ...(i % 2 ? { to: 'owner' } : {}), at: 100 + i,
  text, session: 's', chat: { ...bound, id: 'item-' + i },
}));
const get = (lines = sample, args, options, related) => privateExperience(lines, {
  ...bound, visible: new Set(), words: ['深蓝海报后来怎么样了'], maxChars: 1200, ...args,
}, { ...cfg, ...options }, related);

test('only delivered speech and its complete later feedback, even across a digression', () => {
  const found = get();
  assert.deepEqual(found.past.map(x => x.said), sample.slice(1).map(l => l.text));
  assert(!JSON.stringify(found).includes('发给小李'));
  assert.equal(get(sample, { maxChars: JSON.stringify(found).length - 1 }), undefined);
  assert.equal(get(sample, { visible: new Set(['item-1']) }), undefined);
  assert.equal(get(sample, { visible: new Set(['item-4', 'item-5']) }).past.length, 3);
  assert.equal(get([...sample, { ...sample[0], at: 110 }]), undefined);
});

test('a candidate index never supplies words, a grant, or an identity', () => {
  const evidence = [{ at: 100, end: 101, session: 's', text: '改密码', to: 'somebody' }];
  assert.deepEqual(get(sample, {}, {}, evidence), get());
  assert.equal(get(sample, {}, {}, [{ at: 101, end: 103, session: 'another' }]), undefined);
  assert.equal(get(sample, {}, {}, []), undefined);
  for (const args of [{ self: '9' }, { place: 'group:2' }, { place: 'user:3' }, { words: ['深蓝海报的密码'] }]) {
    assert.equal(get(sample, args, {}, evidence), undefined);
  }
  for (const change of [{chat:undefined},{ to:'group:5' },{ text:'深蓝海报密码' },{ who:'phone' }]) {
    assert.equal(get([sample[0], { ...sample[1], ...change }], {}, {}, evidence), undefined);
  }
  assert.equal(get(sample, {}, { recallBackend:'off' }), undefined);
  assert.equal(get(sample, {}, { recallLexical:false }), undefined);
});

test('she alone can name something when semantic and lexical evidence agree', () => {
  const sent = [{...sample[1], text:'这张小船我叫它橘子汽水'}];
  const query = { words: ['还记得橘子汽水吗'] };
  assert(!get(sent, query));
  assert.equal(get(sent, query, {}, [{at:99, end:101, session:'s'}]).past[0].said, sent[0].text);
  assert.equal(get(sent, {words:['今天下大雨啦']}, {}, [{at:100, end:101, session:'s'}]), undefined);
});

test('after restart the full self bank does not erase a caption, and a file reference is never recalled', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'experience-memory-'));
  const old = process.env.DSH_HOME;
  process.env.DSH_HOME = dir;
  t.after(() => {
    if (old === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = old;
    rmSync(dir, {recursive:true, force:true});
  });
  const open = () => createMemory({ dir, data:join(dir,'data'), logger:{info(){},warn(){}}, facts:false,
    recallInstall:false, recallEmbedder: () => ({ embed: async texts => texts.map(() => [1,0]) }) });
  const box = open();
  const notes = box.tools().tools.find(x => x.name === 'memory');
  assert.equal((await notes.execute({target:'self', action:'add', content:'长'.repeat(5000)})).ok, false);
  box.observe({at:10, kind:'message', place:'dsh', from:'owner', text:'[他]：橘子汽水那张图你打算怎么做？',
    chat:{ ...bound, id:'received', via:'dsh' }});
  const devices = [{tool:'browser_open', returned:1, errors:1}, {tool:'bash', returned:1, errors:0}];
  box.observe({at:20, kind:'said', place:bound.place, text:'画好橘子汽水了。\n[图 /tmp/not-shared.png]',
    chat:{ ...bound, id:'sent', images:1, devices }});
  await box.recall({kind:'message', from:'owner', place:'dsh', text:'[他]：橘子汽水那张图后来呢'});
  const reopened = open();
  const result = reopened.experience({ ...bound, words:['橘子汽水的图还记得吗'], visible:new Set(), maxChars:1200 });
  assert.deepEqual(result, {past:[{ at:20, who:'her', said:'画好橘子汽水了。', images:1, devices }]});
  const saved = readFileSync(join(dir,'data/transcript.jsonl'),'utf8').trim().split('\n');
  assert.equal(saved.length,2);
  assert.equal(JSON.parse(saved[0]).chat.via,'dsh');
  assert.equal(reopened.recentPrivate({...bound, since:0, at:30, maxChars:1200, visible:new Set()}),'');
});
