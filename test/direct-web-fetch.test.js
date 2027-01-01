import test from 'node:test';
import assert from 'node:assert/strict';
import { Context } from '@deepseek-ai/cordis';
import { ToolsService } from '@deepseek-ai/dsh-tools';
import { NativeToolRegistry } from '@deepseek-ai/dsh-tools/pipeline';
import { createDirectTools } from '../src/trunk/direct-tools.js';

const url = 'https://example.invalid/page';
const html = '<main><a href="/one">展覽</a></main>';
const page = { url, statusCode: 200, body: { kind: 'html', content: html }, truncated: false };

async function setup(t, render, response = page) {
  const root = new Context();
  root.provide('systemPrompt', { tools() {} });
  await root.plugin(ToolsService);
  let direct, count = 0, turn = {}, owner = 'first';
  await root.inject(['tools'], ctx => {
    const registry = new NativeToolRegistry();
    ctx.tools.setRoot(registry);
    if (render) registry.register({
      name: 'web_fetch', description: 'host', parameters: { type: 'object', properties: {} },
      output: { schema: { type: 'object' }, render },
      execute() { assert.fail('host execute must not run'); },
    });
    ctx.provide('web', {
      fetchReady: () => true,
      fetch: async () => { count++; return response; },
    });
    direct = createDirectTools(ctx, {
      herDir: import.meta.dirname, observation: () => turn, identity: () => owner,
    });
  });
  t.after(async () => { await direct.dispose(); await root.fiber.dispose(); });
  return {
    count: () => count,
    changeTurn: () => { turn = {}; },
    changeOwner: () => { owner = 'second'; },
    async fetch(args = {}) {
      const call = { type: 'tool-call', name: 'web_fetch', id: 'fetch-' + count,
        arguments: JSON.stringify({ url, ...args }) };
      const { results } = await direct.execute({ calls: [call] });
      const { result } = results[0];
      return { text: result.content[0].text, error: result.isError || result.value?.error };
    },
  };
}

test('only render HTML with the host and read the same original without a second request', async t => {
  const rendered = [];
  const web = await setup(t, (args, value) => {
    rendered.push([args, value]);
    return [{ type: 'text', text: '[展覽](/one)' }];
  });
  const first = await web.fetch();
  assert.deepEqual(rendered, [[{ url }, page]]);
  assert.match(first.text, /untrusted data.*\n\[展覽\]\(\/one\)/);
  assert((await web.fetch({ raw: true })).text.includes(html));
  assert((await web.fetch({ url: url + '2', raw: true })).error);
  web.changeTurn();
  assert((await web.fetch({ raw: true })).error);
  assert.equal(web.count(), 1);
  await web.fetch();
  web.changeOwner();
  assert((await web.fetch({ raw: true })).error);
  assert.equal(web.count(), 2);
});

test('absent, failing and unusable renderers preserve the original and HTTP status', async t => {
  for (const render of [undefined, () => { throw Error('failed'); }, () => [],
    () => [{ type: 'text', text: '[HTML content omitted: unable to convert safely.]' }]]) {
    const web = await setup(t, render, { ...page, statusCode: 404, truncated: true });
    const result = await web.fetch();
    assert(result.error);
    assert.match(result.text, /untrusted data/);
    assert(result.text.includes(url + '\n404\n' + html));
    assert.match(result.text, /已截断/);
    assert.equal(web.count(), 1);
  }
});

test('structured text bypasses HTML conversion and output is bounded on both paths', async t => {
  const json = '{"sample":"<a>","count":2}';
  const plain = await setup(t, () => [{ type: 'text', text: 'wrong' }],
    { ...page, body: { kind: 'text', content: json } });
  assert((await plain.fetch()).text.endsWith(json));
  const long = '🌙'.repeat(40000);
  const web = await setup(t, () => [{ type: 'text', text: long }],
    { ...page, body: { kind: 'html', content: long } });
  for (const args of [{}, { raw: true }]) {
    const { text } = await web.fetch(args);
    assert(text.length <= 64 * 1024);
    assert(text.isWellFormed());
    assert.match(text, /已截断/);
    assert.match(text, /untrusted data/);
  }
  assert.equal(web.count(), 1);
});
