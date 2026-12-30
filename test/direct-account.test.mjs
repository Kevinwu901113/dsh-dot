import test from 'node:test';
import { createAccounts, accountTool } from '../src/phone/accounts.js';
import { registerHers, registerLands } from '../src/lands.js';
import { createDirectHistory } from '../src/trunk/direct-history.js';
import { writeFileSync, existsSync } from 'node:fs';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { setTimeout as wait } from 'node:timers/promises';
import { Context } from '@deepseek-ai/cordis';
import { LlmAdapter, LlmRuntime } from '@deepseek-ai/dsh-llm';
import { ToolsService } from '@deepseek-ai/dsh-tools';
import { applyTrunk, defaults } from '../src/trunk/index.js';

const call = (id, name, args = {}) => ({ type: 'tool-call', id, name, arguments: JSON.stringify(args) });
const send = (id, ...bubbles) => call(id, 'send', { bubbles });
const quiet = id => call(id, 'quiet');
const read = id => call(id, 'bash', { command: 'cat notice.txt' });
const kill = (id, target) => call(id, 'job_kill', { callId: target });
const text = message => message.content.map(b => b.text ?? '').join('');
const visible = request => request.messages.map(text).join('\n');

async function until(check, label) {
  const deadline = Date.now() + 2500;
  while (!check()) {
    assert(Date.now() < deadline, label);
    await wait(2);
  }
}

// Exercise the actual trunk, channel, LLM adapter registration, scoped tool executor and
// on-disk history. Only the provider, QQ endpoint and VM transport are local test doubles.
async function setup(t, steps, { delayed = false, quietMs = 1, reuse } = {}) {
  const home = reuse ?? mkdtempSync(join(tmpdir(), 'dot-direct-'));
  const prev = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  const root = new Context();
  const requests = [], peer = [], attempts = [], observed = [], events = [], device = [];
  const releases = [];
  const hold = () => {
    const gate = Promise.withResolvers();
    releases.push(gate.resolve);
    return gate;
  };
  t.after(async () => {
    for (const release of releases) release();
    await root.fiber.dispose();
    if (prev === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = prev;
    if (!reuse) rmSync(home, { recursive: true, force: true });
  });
  let receive, early, begin, trunk;
  const qq = {
    owner: '2', selfId: '1', connected: true,
    onMessage(fn, arriving) {
      receive = fn;
      early = arriving;
      return () => { receive = early = undefined; };
    },
    async send(to, value, images, allowed) {
      if (!allowed()) return { interrupted: true, sent: 0 };
      attempts.push({ to, value });
      if (qq.onSend) return qq.onSend(to, value);
      peer.push({ to, value });
      return { sent: 1 };
    },
  };
  const vm = {};
  const subprocess = {
    vm,
    spawnInVm(options) {
      const stdout = new PassThrough(), stderr = new PassThrough(), done = hold();
      const job = { options, stdout, stderr, stops: 0, exited: false, finish: (result = { exitCode: 0 }) => {
        stdout.end();
        stderr.end();
        job.exited = true;
        done.resolve(result);
      } };
      device.push(job);
      return { stdout, stderr, done: done.promise, terminate: () => { job.stops++; } };
    },
  };
  const box = { observe: e => observed.push(e), tools: () => ({ tools: [] }) };
  root.provide('systemPrompt', { tools() {} });
  root.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'local', model: 'fake' }) });
  root.provide('dshQq', qq);
  root.provide('dshComputer', vm);
  root.provide('subprocess', subprocess);
  if (delayed) root.provide('appReady', { onReady(fn) { begin = fn; return () => { begin = undefined; }; } });
  await root.plugin(ToolsService);
  await root.plugin(LlmRuntime);
  class Adapter extends LlmAdapter {
    async resolveModel(provider, id) {
      return { provider, id, name: id, defaultMaxTokens: 512, inputModalities: ['text'] };
    }
    async *stream(request) {
      const step = steps[requests.push(request) - 1];
      if (typeof step === 'function') yield* step(request);
      else if (Array.isArray(step)) {
        for (const [index, block] of step.entries()) yield { type: 'block-end', index, block };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
      } else {
        yield { type: 'text-delta', index: 0, text: step ?? '意外的额外判断' };
        yield { type: 'finish', reason: { kind: 'stop' } };
      }
    }
  }
  root.llm.registerAdapter(['local'], new Adapter());
  await root.inject(['tools', 'llm', 'agentDefaultModel'], ctx => {
    ctx.tools.setRoot({ include: () => () => {}, getAll: () => [], get: () => undefined });
    const off = [registerHers('account'), registerLands('account', async () => null)];
    t.after(() => off.forEach(f => f()));
    const vault = createAccounts({ file: join(home, 'fake.json'), number: () => 'SYNTH-MOBILE' });
    ctx.tools.register(accountTool(ctx, vault));
    trunk = applyTrunk(ctx, { ...defaults, home, direct: true, herEffort: 'off' }, {
      logger: { info() {}, warn() {} },
      deps: { createMemory: () => box, quietMs, sleep: async () => {}, audit: (type, data) => events.push({ type, data }) },
    });
  });
  const runtime = trunk.direct;
  const hear = value => {
    const message = { kind: 'private', owner: true, userId: qq.owner, text: value };
    early(message);
    receive(message);
  };
  const idle = async count => {
    await until(() => requests.length >= count && !runtime.busy, 'trunk failed to settle');
    assert.equal(requests.length, count);
    assert.equal(runtime.snapshot().error, null);
  };
  if (!delayed) await runtime.ready;
  return {
    home, root, runtime, qq, peer, attempts, requests, observed, events, device, box, hold, hear, idle,
    start: () => begin(), listening: () => !!receive,
    history: () => JSON.parse(readFileSync(join(home, 'dsh-dot-direct.json'), 'utf8')),
  };
}

const vaultOf = h => createAccounts({file: join(h.home,'fake.json')});
const account = (id, args) => call(id, 'account', args);
const secret='SYNTH-PASS', note='FORBIDDEN-NOTE', login='SYNTH-LOGIN';
const messages = request => JSON.stringify(request.messages);
const allowed = h => {
  const seen = [];
  h.root.provide('approval',{request: async q => { seen.push(q); return 'allowed-once'; }});
  return seen;
};
test('without native approval, a note cannot become a store or history entry', async t => {
  const h=await setup(t, [[account('w',{action:'set',app:'chat',note})], 'done']);
  h.hear('问候');
  await h.idle(2);
  assert.equal(existsSync(join(h.home,'fake.json')),false);
  assert(!JSON.stringify(h.history()).includes(note));
  assert(!messages(h.requests[1]).includes(note));
  assert.equal(h.requests[1].messages.at(-1).isError,true);
});
test('approved get returns its own note, list omits other notes and both expire with the input', async t => {
  const h=await setup(t, [[account('r',{action:'get',app:'chat'})],[account('i',{action:'list'})],'done','done']);
  vaultOf(h).set('chat',{login,note,password:secret});
  const seen=allowed(h);
  h.hear('查看账号');
  await h.idle(3);
  assert.equal(seen.length,2);
  assert.deepEqual(seen.map(r=>r.callId),['r','i']);
  assert(messages(h.requests[1]).includes(login));
  assert(messages(h.requests[2]).includes(login));
  assert(messages(h.requests[1]).includes(note));
  assert(!text(h.requests[2].messages.at(-1)).includes(note));
  assert(!messages(h.requests[2]).includes(secret));
  assert(!JSON.stringify(h.history()).includes(login));
  h.hear('另一件事');
  await h.idle(4);
  assert(!messages(h.requests[3]).includes(login));
  assert(!messages(h.requests[3]).includes(note));
});
test('registration default, authorized set and exact account update',async t=>{
  const h=await setup(t,[[account('g',{action:'get',app:'shop'})],[account('s',{action:'set',app:'shop',login})],
    [account('u',{action:'set',app:'SHOP',note,password:secret})],'done']);
  const seen=allowed(h);
  h.hear('管理自己的账号');
  await h.idle(4);
  assert(messages(h.requests[1]).includes('SYNTH-MOBILE'));
  assert.equal(vaultOf(h).get('shop').login,login);
  assert.equal(vaultOf(h).get('shop').note,note);
  assert.equal(vaultOf(h).secret('shop'),secret);
  assert.equal(seen.length,3);
  assert(!seen.some(a=>a.reason.includes(secret)));
  for (const v of [login,secret,note,'SYNTH-MOBILE']) {
    assert(!JSON.stringify(h.history()).includes(v));
    if (v === login || v === secret) assert(!messages(h.requests.at(-1)).includes(v));
  }
});
test('approval after changed input cannot commit',async t=>{
  const h=await setup(t,[[account('w',{action:'set',app:'shop',login})],'done','done']);
  const gate=h.hold(), entered=Promise.withResolvers();
  h.root.provide('approval',{request:async()=>{entered.resolve();return gate.promise;}});
  h.hear('先看一下');
  await entered.promise;
  h.hear('改口');
  await until(()=>h.requests.length===2,'second input');
  gate.resolve('allowed-once');
  await h.idle(3);
  assert.equal(vaultOf(h).count(),0);
});
test('approved note alone cannot create a fictional account',async t=>{
  const h=await setup(t,[[account('w',{action:'set',app:'chat',note})],'done']);
  allowed(h);
  h.hear('管理');
  await h.idle(2);
  assert.equal(vaultOf(h).count(),0);
  assert(!JSON.stringify(h.history()).includes(note));
});
test('existing raw account history cannot be replayed',async t=>{
  const h=await setup(t,['done']);
  h.hear('早上好');
  await h.idle(1);
  const old=h.history(), rows=old.accounts[old.active];
  rows.push({actions:[account('old',{action:'set',app:'chat',note,password:secret})]},
    {returns:[{role:'tool',toolCallId:'old',source:{kind:'tool',callId:'old'},content:[{type:'text',text:note}],isError:false}],units:[]});
  const path=join(h.home,'legacy.json');
  writeFileSync(path,JSON.stringify(old));
  const log=createDirectHistory(path,{sensitive:n=>n==='account'});
  assert(!JSON.stringify(log.read()).includes(note));
  assert(!JSON.stringify(log.read()).includes(secret));
  log.append({actions:[call('check', 'quiet')]});
  assert.deepEqual(JSON.parse(readFileSync(path,'utf8')).accounts[old.active].slice(0,rows.length),rows);
  assert(!JSON.stringify(log.read()).includes(note));
  assert(!JSON.stringify(createDirectHistory(path).read()).includes(secret));
});
test('a damaged file cannot be silently replaced',async t=>{
  const h=await setup(t,[[account('w',{action:'set',app:'chat',login})],'done']);
  allowed(h);
  const file=join(h.home,'fake.json');
  writeFileSync(file,'{');
  h.hear('管理');
  await h.idle(2);
  assert.equal(readFileSync(file,'utf8'),'{');
});

test('Auto gate cannot bypass a separate native approval',async t=>{
  const h=await setup(t,[[account('w',{action:'set',app:'shop',login})],'done']);
  const seen=[];
  h.root.provide('approval',{request:async q=>{seen.push(q);return 'rejected';}});
  h.root.provide('permissionPresets',{current:()=> 'auto'});
  h.hear('管理');
  await h.idle(2);
  assert.equal(seen.length,1);
  assert.equal(vaultOf(h).count(),0);
});

test('pending native approval permits a new chat, and stale consent cannot commit', async t => {
  const h=await setup(t,[[account('w',{action:'set',app:'shop',login})],[send('s','收到')],'done','done']);
  const gate=h.hold(), entered=Promise.withResolvers();
  h.root.provide('approval',{request:async()=>{entered.resolve();return gate.promise;}});
  h.hear('请处理');
  await entered.promise;
  h.hear('说说别的');
  await until(()=>h.peer.length===1,'chat was blocked by credential approval');
  assert.equal(h.peer[0].value,'收到');
  assert.equal(vaultOf(h).count(),0);
  gate.resolve('allowed-once');
  await h.idle(4);
  assert.equal(vaultOf(h).count(),0);
});
test('an untrusted source cannot read or write even with a permissive answerer', async t => {
  const h=await setup(t,[[account('w',{action:'set',app:'shop',login})],'done']);
  const seen=allowed(h);
  await h.runtime.deliver({kind:'message',place:'group:3',replyTo:'group:3',from:'owner',text:'群里'});
  await h.idle(2);
  assert.equal(seen.length,0);
  assert.equal(vaultOf(h).count(),0);
});
test('an explicit rejection and an unavailable channel cannot authorize writes',async t=>{
  const h=await setup(t,[[account('w',{action:'set',app:'shop',login})],'done',
    [account('r',{action:'get',app:'shop'})],'done']);
  const answers=['rejected','unavailable'];
  h.root.provide('approval',{request:async()=> answers.shift()});
  h.hear('管理');
  await h.idle(2);
  h.hear('再看看');
  await h.idle(4);
  assert.equal(vaultOf(h).count(),0);
  assert(!messages(h.requests.at(-1)).includes('SYNTH-MOBILE'));
  assert.equal(answers.length,0);
});

test('a new input revokes a credential proposal without cancelling a sibling foreground command',async t=>{
  const h=await setup(t,[[read('r'),account('w',{action:'set',app:'shop',login})],
    [send('s','收到')],'done','done']);
  const seen=allowed(h);
  h.hear('打开记录');
  await until(()=>h.device.length===1,'foreground action');
  const job=h.device[0];
  h.hear('换个话题');
  await until(()=>h.peer.length===1,'second input during command');
  assert.equal(job.options.signal.aborted,false);
  assert.equal(job.stops,0);
  job.stdout.write('资料已读');
  job.finish();
  await h.idle(4);
  assert.equal(vaultOf(h).count(),0);
  assert.equal(seen.length,0);
  const row=h.history().accounts[h.history().active].find(r=>r.returns?.some(c=>c.toolCallId==='r'));
  assert.equal(row.returns[0].isError,false);
  assert.equal(row.returns[1].isError,true);
});

test('one native rejection narrows only that operation until the next owner input',async t=>{
  const list=id=>account(id,{action:'list'});
  const h=await setup(t,[[list('a'),list('b')],[list('c')],
    [account('w',{action:'set',app:'chat',login})],'done',[list('d')],'done']);
  const seen=[];
  h.root.provide('approval',{request: async q=>{seen.push(q.callId);return q.callId==='a'?'rejected':'allowed-once';}});
  h.hear('先处理');
  await h.idle(4);
  assert.deepEqual(seen,['a','w']);
  assert.equal(vaultOf(h).count(),1);
  const choices=n=>h.requests[n].tools.find(t=>t.name==='account').parameters.properties.action.enum;
  assert.deepEqual(choices(0),['get','set','list']);
  assert.deepEqual(choices(1),['get','set']);
  assert.deepEqual(choices(2),['get','set']);
  const results=h.requests[1].messages.filter(m=>m.role==='tool');
  assert.deepEqual(JSON.parse(text(results[0])),{retained:false,succeeded:false,operation:'list',approval:'rejected'});
  assert.equal(JSON.parse(text(results[1])).approval, 'rejected');
  assert.equal(JSON.parse(text(h.requests[2].messages.at(-1))).approval, 'rejected');
  const restored=createDirectHistory(join(h.home,'dsh-dot-direct.json'));
  const saved=restored.read().flatMap(r=>r.returns??[]).find(m=>m.toolCallId==='a');
  assert.equal(JSON.parse(text(saved)).approval,'rejected');
  assert(!JSON.stringify(h.history()).includes(login));
  h.hear('重新查');
  await h.idle(6);
  assert.deepEqual(seen,['a','w','d']);
  assert.equal(choices(4).includes('list'),true);
});
test('non-approval failures and unavailable answerers do not revoke a capability',async t=>{
  const list=id=>account(id,{action:'list'});
  const h=await setup(t,[[list('a')],[list('b')],[list('c')],'done']);
  const seen=[];
  h.root.provide('approval',{request: async q=>{
    seen.push(q.callId);
    return q.callId==='a'?'unavailable':q.callId==='b'?'cancelled':'allowed-once';
  }});
  h.hear('查看');
  await h.idle(4);
  assert.deepEqual(seen,['a','b','c']);
  const rows=h.history().accounts[h.history().active].flatMap(r=>r.returns??[]);
  assert.deepEqual(rows.map(r=>JSON.parse(text(r)).approval),['unavailable','cancelled','allowed-once']);
});

test('rejection follows the resource identity and leaves unrelated accounts and operations available',async t=>{
  const get=(id,app)=>account(id,{action:'get',app});
  const h=await setup(t,[[get('a','chat'),get('b',' CHAT '),get('c','album')],
    [get('d','Chat')],[account('e',{action:'set',app:'chat',login})],'done',
    [get('f','chat')],'done']);
  const seen=[];
  h.root.provide('approval',{request:async q=>{
    seen.push(q.callId);return q.callId==='a'?'rejected':'allowed-once';
  }});
  vaultOf(h).set('chat',{login,note});
  vaultOf(h).set('album',{login:'other-login',note:'safe'});
  h.hear('管理');
  await h.idle(4);
  assert.deepEqual(seen,['a','c','e']);
  const results=h.requests[1].messages.filter(m=>m.role==='tool');
  assert.equal(JSON.parse(text(results[0])).approval,'rejected');
  assert.equal(JSON.parse(results[2].content[0].text).approval,'allowed-once');
  assert(text(results[2]).includes('other-login'));
  assert(!messages(h.requests[1]).includes(note));
  assert(!JSON.stringify(h.history()).includes('other-login'));
  h.hear('再确认');
  await h.idle(6);
  assert.deepEqual(seen,['a','c','e','f']);
  assert(messages(h.requests[5]).includes(note));
});

test('an untrusted interruption cannot renew a denied grant',async t=>{
  const list=id=>account(id,{action:'list'});
  const h=await setup(t,[[list('a')],'done',[list('b')],'done',[list('c')],'done']);
  const seen=[];
  h.root.provide('approval',{request:async q=>{seen.push(q.callId);return 'rejected';}});
  h.hear('管理');
  await h.idle(2);
  await h.runtime.deliver({kind:'message',place:'group:3',replyTo:'group:3',from:'owner',text:'群里'});
  await h.idle(4);
  assert.deepEqual(seen,['a']);
  assert(!h.requests[2].tools.some(t=>t.name==='account'));
  assert(!h.requests[3].tools.some(t=>t.name==='account'));
  h.hear('再来');
  await h.idle(6);
  assert.deepEqual(seen,['a','c']);
});

test('a decision that sees a private result can only reply to the owner', async t => {
  const h = await setup(t, [
    [account('details', { action: 'get', app: 'shop' })],
    [call('unrelated', 'send', { to: 'group:3', bubbles: ['unrelated'] })],
    [send('owneronly', '收到')], 'done',
  ]);
  allowed(h);
  vaultOf(h).set('shop', { login, note });
  h.hear('查看');
  await h.idle(4);
  assert(messages(h.requests[1]).includes(note));
  assert.deepEqual(h.attempts.map(item => item.value), ['收到']);
});

test('copies of approved observations are not proposed or written as changes', async t => {
  const update = id => account(id, { action:'set', app:'SHOP', login, note:'新备注' });
  const h = await setup(t, [
    [account('list', {action:'list'})], [update('first')], [account('later', {action:'list'})],
    [update('again')], 'done',
    [update('fresh')], 'done',
  ]);
  const store = vaultOf(h);
  store.set('shop', { login, note });
  const seen = allowed(h);
  h.hear('只改备注');
  await h.idle(5);
  assert.equal(seen.length, 3);
  assert.deepEqual(seen.map(q => q.callId), ['list','first','later']);
  assert(messages(h.requests[2]).includes('新备注'));
  assert(!JSON.stringify(h.history()).includes('新备注'));
  assert.deepEqual(JSON.parse(seen[1].displayReason.zh), {action:'set',app:'SHOP',note:'新备注'});
  assert.equal(store.get('shop').login, login);
  assert.equal(store.get('shop').note, '新备注');
  assert(messages(h.requests[4]).includes('没有写入'));
  h.hear('再来');
  await h.idle(7);
  assert(!messages(h.requests[5]).includes('新备注'));
  assert.equal(JSON.parse(seen[3].displayReason.zh).login, login);
});

test('a concurrent change to the approved source prevents a stale write', async t => {
  const h = await setup(t, [
    [account('get', {action:'get',app:'shop'})],
    [account('set', {action:'set',app:'shop',login,note:'覆盖'})], 'done',
  ]);
  const store = vaultOf(h);
  store.set('shop', { login, note });
  h.root.provide('approval', { request: async q => {
    if (q.callId === 'set') store.set('shop', { note:'后来的修改' });
    return 'allowed-once';
  }});
  h.hear('更新');
  await h.idle(3);
  assert.equal(store.get('shop').note, '后来的修改');
  assert(h.requests[2].messages.at(-1).isError);
});
