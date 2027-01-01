import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { Context } from '@deepseek-ai/cordis';
import { createUserMessage, LlmAdapter, LlmRuntime } from '@deepseek-ai/dsh-llm';
import { ToolsService } from '@deepseek-ai/dsh-tools';
import { applyTrunk, defaults } from '../src/trunk/index.js';

const place = 'user:2';
const remembered = { past: [{ at: 123, who: 'her', said: 'test' }] };
const subject = '那个花盆叫什么？';
const text = message => message.content.map(block => block.text ?? '').join('');

// Drive the public QQ batcher and the native inbox boundary. The only
// memory lookup is synchronous and only the test model can see its result.
async function setup(t) {
  const home = mkdtempSync(join(tmpdir(), 'dot-experience-'));
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  const root = new Context();
  const requests = [], observations = [], lookups = [];
  let receive, early, trunk;
  t.after(async () => {
    await root.fiber.dispose();
    if (previous === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  });
  const memory = {
    tools: () => ({ tools: [] }),
    observe: event => observations.push(event),
    experience(query) {
      lookups.push(query);
      if (query.words.includes(subject)) return remembered;
    },
  };
  root.provide('dshQq', {
    owner: '2', selfId: '1', connected: true,
    onMessage(fn, arriving) { receive = fn; early = arriving; return () => {}; },
    send() { assert.fail('a memory must not send a message'); },
  });
  root.provide('systemPrompt', { tools() {} });
  root.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'local', model: 'fake' }) });
  await root.plugin(ToolsService);
  await root.plugin(LlmRuntime);
  class Adapter extends LlmAdapter {
    async resolveModel(provider, id) {
      return { provider, id, name: id, defaultMaxTokens: 512, inputModalities: ['text'] };
    }
    async *stream(request) {
      requests.push(request);
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  }
  root.llm.registerAdapter(['local'], new Adapter());
  await root.inject(['tools', 'llm', 'agentDefaultModel'], ctx => {
    ctx.tools.setRoot({ include: () => () => {}, getAll: () => [], get: () => undefined });
    trunk = applyTrunk(ctx, { ...defaults, home, direct: true, herEffort: 'off', recall: { maxChars: 720 } }, {
      logger: { info() {}, warn() {} },
      deps: { createMemory: () => memory, quietMs: 1 },
    });
  });
  const runtime = trunk.direct;
  await runtime.ready;
  const id = runtime.id;
  const agent = { session: { id, header: { id, cwd: join(home, 'her'), agentPreset: 'dot-chat' } } };
  root.provide('agents', new Map([[id, agent]]));
  const type = async (...words) => {
    const message = createUserMessage({
      source: { kind: 'user' }, content: words.map(text => ({ type: 'text', text })),
    });
    root.emit('agent/inbox/inserted', { agent, message });
    const result = await root.waterfall('agent/pre-step',
      { agent, messages: [message], signal: new AbortController().signal }, () => assert.fail('host took a step'));
    assert.deepEqual(result, { kind: 'reject' });
  };
  const hear = (words, extra = {}) => {
    const message = { kind: 'private', owner: true, userId: '2', text: words, ...extra };
    early(message);
    receive(message);
  };
  const idle = async count => {
    const deadline = Date.now() + 2500;
    while (requests.length < count || runtime.busy) {
      assert(Date.now() < deadline, 'isolated trunk did not settle');
      await wait(2);
    }
    assert.equal(requests.length, count);
    assert.equal(runtime.snapshot().error, null);
  };
  const history = () => {
    const data = JSON.parse(readFileSync(join(home, 'dsh-dot-direct.json'), 'utf8'));
    return data.accounts[data.active];
  };
  return { observations, lookups, requests, history, type, hear, idle };
}

function checkProjection(h, words, origin) {
  const { messages } = h.requests.at(-1);
  const [past, address, current] = messages.slice(-3);
  // The private route is a transport observation and must never become
  // an utterance or change the identity of any recalled input.
  assert.equal(address.role, 'user');
  assert.equal(address.source.kind, 'dsh-dot');
  assert.equal(address.source.form, 'address');
  assert.deepEqual(JSON.parse(text(address)), { replyTo: { tool: 'send', to: 'owner' } });
  assert.equal(messages.filter(m => m.source?.form === 'address').length, 1);
  assert.equal(current.role, 'user');
  assert.equal(current.source.place, origin);
  assert.equal(past.role, 'assistant');
  assert.deepEqual(JSON.parse(text(past)), remembered);
  assert.doesNotMatch(text(current), /"past"|"said":"test"/);
  assert.deepEqual(messages.filter(m => m.role === 'user' && m !== address).map(m => m.id),
    h.observations.map(e => e.chat.id));
  const lookup = h.lookups.at(-1);
  assert.equal(lookup.self, '1');
  assert.equal(lookup.place, place);
  assert.deepEqual(lookup.words, words);
  assert.equal(lookup.maxChars, 720);
  assert.ok(lookup.visible instanceof Set);
  assert.ok(lookup.visible.has(h.observations[0].chat.id));
  const rows = h.history();
  assert.deepEqual(rows.map(row => row.arrival.id), h.observations.map(e => e.chat.id));
  assert.equal(rows.at(-1).arrival.id, current.id);
  assert.doesNotMatch(JSON.stringify(rows), /"past"|"said":"test"/);
}

test('a desktop inbox message brings back a private experience without changing the transcript', async t => {
  const h = await setup(t);
  await h.type('今天想画点什么？');
  await h.idle(1);
  await h.type('那张画我收到了。', subject);
  await h.idle(2);
  checkProjection(h, ['那张画我收到了。', subject], 'dsh');
  const [first, second] = h.observations;
  for (const event of [first, second]) {
    assert.equal(event.place, 'dsh');
    assert.equal(event.chat.self, '1');
    assert.equal(event.chat.place, place);
    assert.equal(event.chat.via, 'dsh');
  }
  assert.notEqual(first.chat.id, second.chat.id);
  assert.equal(h.observations.length, 2);
  await h.type('晚饭想吃什么？');
  await h.idle(3);
  assert.doesNotMatch(JSON.stringify(h.requests[2].messages), /"past"|"said":"test"/);
  assert.equal(h.history().length, 3);
});

test('a private QQ batch uses only the owner’s original words and expires on a new message', async t => {
  const h = await setup(t);
  h.hear('画好了就发我吧。');
  await h.idle(1);
  h.hear('我收到那张图了。');
  h.hear(subject);
  await h.idle(2);
  checkProjection(h, ['我收到那张图了。', subject], place);
  assert.equal(h.observations.at(-1).chat.place, place);
  assert.equal(h.observations.at(-1).chat.self, '1');
  h.hear('去吃晚饭啦。');
  await h.idle(3);
  assert.doesNotMatch(JSON.stringify(h.requests[2].messages), /"past"|"said":"test"/);
});

test('a group, another sender, a quotation and an image cannot trigger a private lookup', async t => {
  const h = await setup(t);
  const inputs = [
    { kind: 'group', groupId: '7' },
    { owner: false, userId: '3' },
    { replyTo: '123' },
    { images: [{ text: '[图]', ref: { bytes: 2 } }] },
  ];
  for (const [i, extra] of inputs.entries()) {
    h.hear(subject, extra);
    await h.idle(i + 1);
    assert.deepEqual(h.lookups, []);
    assert.doesNotMatch(JSON.stringify(h.requests[i].messages), /"past"|"said":"test"/);
  }
});
