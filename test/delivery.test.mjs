import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { statusOf } from '../src/page/api.js';
import { pageHtml } from '../src/page/page.js';

const page = pageHtml();
function section(start, end) {
  const from = page.indexOf(start);
  const to = page.indexOf(end, from);
  assert(from !== -1 && to > from);
  return page.slice(from, to);
}
const render = [
  section('const $ = (id)', 'async function api('),
  section('const NAMES =', 'async function loadStatus('),
  section('function renderStatus(', '// ---- setup'),
  'renderStatus({ dot });',
].join('\n');

function view(fields) {
  const runtime = {
    ready: true, error: null, thinking: 0, inFlight: 0, jobs: 0, decisions: 3, overlap: 0,
    confirmed: 1, stale: 0, progress: 0, returned: 2, failures: 1,
    message: 'PRIVATE', owner: 'PRIVATE', ...fields,
  };
  const { dot } = statusOf({ get: k => k === 'dshDotTrunk' ? { directStatus: () => runtime } : undefined });
  const card = {};
  const document = { getElementById: () => card, querySelectorAll: () => [] };
  runInNewContext(render, { dot, document });
  assert(!JSON.stringify(dot).includes('PRIVATE'));
  assert(!card.innerHTML.includes('PRIVATE'));
  return { dot, html: card.innerHTML };
}

test('the last send result never overrides work or error status', () => {
  for (const [delivery, label] of [
    ['refused', '发送被拒'], ['unknown', '发送结果未确认'], ['partial', '发送仅部分确认'],
  ]) {
    const { dot, html } = view({ delivery, thinking: 1, inFlight: 1 });
    assert.equal(dot.delivery, delivery);
    assert(html.includes('边想边做'));
    assert(html.includes('最近一次 QQ ' + label));
    assert(!html.includes('已读') && !html.includes('任务成功'));
    const failed = view({ delivery, error: '存储异常' }).html;
    assert(failed.includes('出错') && failed.includes('存储异常') && failed.includes(label));
  }
});

test('older runtimes and invalid fields preserve the original card without leaking details', () => {
  const original = view({});
  assert(!Object.hasOwn(original.dot, 'delivery'));
  for (const delivery of [undefined, 'PRIVATE', { text: 'PRIVATE' }, null, 'confirmed']) {
    const { dot, html } = view({ delivery });
    assert.equal(html, original.html);
    assert.equal(dot.delivery, delivery === 'confirmed' || delivery === null ? delivery : undefined);
  }
  const legacy = statusOf({ get: key => key === 'dshDotTrunk' ? {} : undefined });
  assert.deepEqual(legacy.dot, { state: 'on' });
});
