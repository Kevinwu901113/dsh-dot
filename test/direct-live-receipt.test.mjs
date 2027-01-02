import test from 'node:test';
import assert from 'node:assert/strict';
import { createChannel, sendTool } from '../src/trunk/channel.js';
import { deliveryEvidence } from '../src/trunk/direct-history.js';

for (const stop of [0, 1, 2, 3]) {
  test('live evidence expires at the socket after ' + stop + ' confirmed writes', async t => {
    const args = { bubbles: ['原来那家停诊', '改到东门', '九点截止'], end_turn: true };
    const peer = [], logged = [], spoken = [];
    let current = true;
    const source = { self: '1', owner: 'user:2', places: new Set(['user:2']),
      speakers: new Set(['user:2']), sendCurrent: () => current };
    const qq = { owner: '2', selfId: '1', connected: true,
      async send(to, value, _, allowed) {
        assert.equal(to, 'user:2');
        if (peer.length === stop) current = false;
        if (!allowed()) return { interrupted: true, sent: 0 };
        peer.push(value);
        return { sent: 1 };
      } };
    const channel = createChannel({ qq: () => qq, replyTo: () => 'owner', scope: () => source,
      onBubble: ({ text }) => logged.push(text), duplex: true, sleep: async () => {} });
    t.after(() => channel.stop());
    let concluded = false;
    const tool = sendTool(channel, (value, id) => spoken.push([value.sent, id]), undefined, () => true);
    const value = await tool.execute(args, { callId: 's', concludeTurn() { concluded = true; } });
    const first = args.bubbles.slice(0, stop);
    assert.deepEqual(peer, first);
    assert.deepEqual(logged, first);
    assert.equal(value.sent, stop);
    assert.deepEqual(spoken, stop ? [[stop, stop === 3 ? 's' : undefined]] : []);
    assert.equal(concluded, stop === 3);
    if (!stop) return assert.equal(value.status, 'refused');
    assert.deepEqual(value.said, first);
    assert.deepEqual(value.unsent, args.bubbles.slice(stop));
    assert.equal(value.cancelled, 3 - stop);
    const evidence = deliveryEvidence({ name: 'send', arguments: JSON.stringify(args) }, { value });
    assert.deepEqual(evidence, stop === 3 ? undefined : {
      to: 'user:2', bubbles: args.bubbles.map((_, i) => i < stop ? 'confirmed' : 'unsent'),
    });
  });
}
