import test from 'node:test';
import assert from 'node:assert/strict';
import { Context } from '@deepseek-ai/cordis';
import { LlmAdapter, LlmRuntime, createSystemMessage, createToolResultMessage } from '@deepseek-ai/dsh-llm';
import { directModel, prepareDirect } from '../src/trunk/direct-model.js';
import { withImages } from '../src/trunk/text.js';

const messages = [createSystemMessage('persona'), { role: 'user', content: [{ type: 'text', text: '查一下' }] }];
const tools = [{ name: 'read', description: 'read', parameters: { type: 'object' } }];
const usage = { inputTokens: 2, outputTokens: 3, cacheReadTokens: 7, totalTokens: 12 };
const stop = { type: 'finish', reason: { kind: 'stop' } };
const call = { type: 'tool-call', id: 'c1', name: 'read', arguments: '{"path":"通知"}' };
const complete = { type: 'block-end', index: 0, block: call };
const selection = { provider: 'local', model: 'vision', reasoningEffort: 'off' };

// Only the provider is an in-memory stand-in. Both DSH versions use real capability and image projection.
async function host(t, parts) {
  const ctx = new Context();
  const runtime = await ctx.plugin(LlmRuntime);
  t.after(() => runtime.dispose());
  const requests = [];
  const selector = { value: selection, currentSelection() { return this.value; } };
  ctx.provide('agentDefaultModel');
  ctx.set('agentDefaultModel', selector);
  class Adapter extends LlmAdapter {
    async resolveModel(provider, model) {
      const reasoning = { efforts: ['off', 'low'].map(id => ({ id, name: id })), defaultEffort: 'low' };
      return { provider, id: model, name: model, defaultMaxTokens: 256,
        inputModalities: model === 'vision' ? ['text', 'image'] : ['text'],
        ...(model !== 'plain' && { reasoning }) };
    }
    async *stream(options) {
      requests.push(options);
      yield* parts;
    }
  }
  ctx.llm.registerAdapter(['local'], new Adapter());
  return { ctx, requests, selector };
}

test('one request preserves tool order, raw parameters, usage and replay metadata', async t => {
  const second = { ...call, id: 'c2', arguments: '{}' };
  const replayState = { response: { kind: 'test' } };
  const parts = [
    { type: 'block-start', index: 2, blockType: 'tool-call' },
    { type: 'tool-call-delta', index: 2, id: 'c1', name: 'read', argumentsDelta: '{"path":' },
    { type: 'tool-call-delta', index: 3, id: 'c2', name: 'read', argumentsDelta: '{}' },
    { type: 'tool-call-delta', index: 2, id: 'c1', argumentsDelta: '"通知"}' },
    { type: 'block-end', index: 3, block: second },
    { type: 'block-end', index: 2, block: call },
    { type: 'usage', usage }, { type: 'finish', reason: { kind: 'tool-calls' }, replayState },
  ];
  const { ctx, requests } = await host(t, parts);
  const decide = directModel(ctx, { herEffort: 'low', maxTokens: 128 });
  const chunks = [];
  const signal = new AbortController().signal;
  const result = await decide({ messages, tools, signal, onChunk: part => chunks.push(part) });
  assert.deepEqual(chunks, parts);
  assert.deepEqual(result, { blocks: [call, second], calls: [call, second], finish: 'tool-calls',
    usage, selection: { ...selection, reasoningEffort: 'low' }, replayState });
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0], { ...result.selection, messages, tools, maxTokens: 128,
    toolHistory: { tools, updates: [] }, signal });
});

test('startup resolves the actual route and effort without dispatch or credential discovery', async t => {
  const { ctx, requests, selector } = await host(t, [stop]);
  const route = await prepareDirect(ctx, { herEffort: 'low', maxTokens: 128 });
  assert.deepEqual(route, { ...selection, reasoningEffort: 'low' });
  assert.deepEqual(await prepareDirect(ctx, { herEffort: 'high' }), selection);
  selector.value = { provider: 'missing', model: 'other' };
  await assert.rejects(prepareDirect(ctx), { code: 'NO_ADAPTER' });
  await assert.rejects(prepareDirect(ctx, { signal: AbortSignal.abort() }), { code: 'ABORTED' });
  assert.equal(requests.length, 0);
});

test('read the current selection each time and leave image conversion to the host', async t => {
  const { ctx, requests, selector } = await host(t, [{ type: 'text-delta', index: 0, text: '回答' }, stop]);
  const decide = directModel(ctx, { herEffort: 'high' });
  const ref = { attachmentId: 'sha256:' + 'a'.repeat(64), mediaType: 'image/png', width: 10, height: 10, bytes: 50 };
  const content = withImages('看看这张图', [{ text: '图', ref }]);
  const input = { messages: [{ role: 'user', content }], tools };
  const vision = await decide(input);
  assert.deepEqual(vision.selection, selection);
  assert.deepEqual(vision.blocks, [{ type: 'text', text: '回答' }]);
  assert.deepEqual(vision.calls, []);
  assert.equal(vision.finish, 'stop');
  assert.equal(requests[0].maxTokens, 256);
  assert.deepEqual(requests[0].messages[0].content, content);
  selector.value = { provider: 'local', model: 'plain' };
  const plain = await decide(input);
  assert.deepEqual(plain.selection, selector.value);
  assert.equal(requests[1].messages[0].content[1].type, 'text');
  assert.match(requests[1].messages[0].content[1].text, /sha256:aaaaaaaa/);
  assert.equal(content[1].type, 'image');
  selector.value = { provider: 'local', model: 'other' };
  assert.equal((await decide(input)).selection.reasoningEffort, 'low');
  selector.value = undefined;
  await assert.rejects(decide(input), { code: 'UNKNOWN_MODEL' });
  assert.equal(requests.length, 3);
});

test('the fallback host uses resolveCallConfig and keeps the selector on unsupported effort', async () => {
  const ctx = {
    agentDefaultModel: { currentSelection: () => selection },
    llm: {
      async resolveCallConfig() { throw Object.assign(new Error('unsupported'), { code: 'UNSUPPORTED_REASONING_EFFORT' }); },
      async *stream(options) {
        assert.deepEqual(options.messages, messages);
        assert.equal(options.reasoningEffort, 'off');
        yield { type: 'tool-call-delta', index: 0, id: 'c1', name: 'read', argumentsDelta: call.arguments };
        yield stop;
      },
    },
  };
  // DSH dispatches by actual tool blocks, even when a provider labels the finish "stop".
  const result = await directModel(ctx, { herEffort: 'high' })({ messages, tools });
  assert.deepEqual(result.calls, [call]);
  assert.equal(result.finish, 'stop');
  await assert.rejects(directModel({})({ messages }), { code: 'NO_ADAPTER' });
  await assert.rejects(directModel({ get: key => key === 'llm' ? ctx.llm : undefined })({ messages }),
    { code: 'UNKNOWN_MODEL' });
});

test('tool results keep the original call id, and a truncated stream never returns a call', async t => {
  const { ctx, requests } = await host(t, [complete, { type: 'finish', reason: { kind: 'max-tokens' } }]);
  const history = [...messages, { role: 'assistant', content: [call], source: { kind: 'model', ...selection } },
    createToolResultMessage({ callId: call.id, content: [{ type: 'text', text: '东门' }] })];
  const result = await directModel(ctx)({ messages: history, tools });
  assert.equal(requests[0].messages.at(-1).toolCallId, call.id);
  assert.equal(result.finish, 'max-tokens');
  assert.deepEqual(result.blocks, []);
  assert.deepEqual(result.calls, []);
});

test('missing finishes, invalid tool arguments and duplicate ids cannot escape as actions', async () => {
  const ctx = { agentDefaultModel: { currentSelection: () => selection }, llm: {} };
  const decide = directModel(ctx);
  const malformed = { ...complete, block: { ...call, arguments: '{"path":' } };
  for (const [parts, code] of [
    [[complete], 'STREAM_CLOSED'],
    [[complete, stop, stop], 'MALFORMED_RESPONSE'],
    [[complete, { ...complete, index: 1 }, stop], 'MALFORMED_RESPONSE'],
    [[malformed, stop], 'INVALID_TOOL_ARGUMENTS'],
    [[{ type: 'finish', reason: { kind: 'tool-calls' } }], 'MALFORMED_RESPONSE'],
  ]) {
    ctx.llm.stream = async function* () { yield* parts; };
    await assert.rejects(decide({ messages, tools }), { code });
  }
});

test('aborting before dispatch, during generation or at finish prevents submission', async t => {
  const { ctx, requests } = await host(t, [complete, stop]);
  const decide = directModel(ctx);
  for (const moment of ['before', 'block-end', 'finish']) {
    const controller = new AbortController();
    if (moment === 'before') controller.abort();
    await assert.rejects(decide({ messages, tools, signal: controller.signal,
      onChunk: part => { if (part.type === moment) controller.abort(); } }), { name: 'AbortError', code: 'ABORTED' });
  }
  assert.equal(requests.length, 2);
});

test('provider and selector failures keep only bounded public error codes', async t => {
  const { ctx, selector } = await host(t, [complete, { type: 'usage', usage },
    { type: 'finish', reason: { kind: 'error', failure: { code: 'QUOTA', message: 'private' } } }]);
  const decide = directModel(ctx);
  await assert.rejects(decide({ messages, tools }), { message: 'QUOTA', code: 'QUOTA', usage });
  selector.currentSelection = () => { throw Object.assign(new Error('private'), { code: 'PRIVATE' }); };
  await assert.rejects(decide({ messages, tools }), { message: 'UNKNOWN', code: 'UNKNOWN' });
});

test('a canceled generation keeps a reported usage receipt but no executable actions', async t => {
  const { ctx } = await host(t, [complete, { type: 'usage', usage }, stop]);
  const controller = new AbortController();
  const decide = directModel(ctx);
  await assert.rejects(decide({ messages, tools, signal: controller.signal,
    onChunk: part => { if (part.type === 'usage') controller.abort(); } }),
  { code: 'ABORTED', usage });
});
