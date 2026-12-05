// dsh-dot/trunk/parts/hands: her hands are the host's own subagents (preset-dot-chat: `hand`, `interrupt_agent`), one
// of four places a thing. Here only: one thing a place (her `hand` is refused while that place is busy), the note a hand
// starts with, and the gates on a hand's calls — on her phone money and nothing else (trunk/gate.js), on her computer
// still the old trunk's judgement (dot/gates.js), until it is redrawn the same way. Nothing is remembered: a refused
// step is the hand's to bring back.
import { prompt, table } from '../../prompts.js';
import { classifyComputer } from '../../dot/gates.js';
import { phoneGate } from '../gate.js';
import { handsPlaceOf, PHONE_TOOL_PREFIX, PHONE_TYPE_TOOL, VM_TOOL_PREFIX } from '../../tool-prefixes.js';
import { PLACE_NAME } from '../text.js';

/** The host's subagent tools in her preset: handing a thing over, stopping one; the place she names none of. */
export const HAND_TOOL = 'hand', STOP_TOOL = 'interrupt_agent', HAND_DEFAULT = 'dot-hands-web';
/** The tools her preset's subagent-control package brings that are not hers: hidden from her. */
export const NOT_HERS = ['send_message', 'wait_agent', 'list_agents', 'list_subagent_models'];

/** Her: how to hand a thing over. A hand: what it starts with — whose device this is and the three things not to do. */
export const handsBlocks = (who = 'her') => [who.startsWith('hand:') ? { name: 'hand', owner: 'us', limit: 300, text: prompt('dot.trunk.hand.note') } : { name: 'hands', owner: 'us', limit: 300, text: prompt('dot.trunk.hands.usage') }];

export function handsPart(core) {
  const { ctx, audit, probe } = core;
  const starting = new Map(); // place → when a `hand` for it was let through (until its child shows)
  const gated = { calls: 0, refused: 0, last: null };

  /** A call of one of her hands, at `place`: null (go on) or { refuse }. */
  async function gate({ who, tool: name, input, exec }) {
    const place = who.slice(5);
    let g = null, why = '';
    gated.calls++;
    if (name.startsWith(PHONE_TOOL_PREFIX) || name === PHONE_TYPE_TOOL) {
      const ph = ctx.get('dshPhone');
      let fg = '', seen = ph?.lastScreen ?? null;
      try { fg = String((await ph?.foreground?.()) ?? ''); } catch { /* not known: only the words under the press are left to go by */ }
      if (/click|tap|press|batch/.test(name) && (!seen || Date.now() - (seen.at ?? 0) > 5000)) { try { await ph?.screenItems?.(); seen = ph?.lastScreen ?? null; } catch { seen = null; } }
      g = phoneGate({ tool: name, input, fg, items: seen?.items ?? [] });
      if (g) why = prompt(g.kind === 'money' ? 'dot.trunk.gate.money' : 'dot.trunk.gate.redo', { what: g.what });
    } else if (name === 'bash' || name.startsWith(VM_TOOL_PREFIX)) {
      const pc = ctx.get('dshComputer'), acts = Boolean(pc?.gate?.acts?.(name));
      if (exec) exec.dotGated = true; // computer/gate.js leaves these calls to the gates here
      g = classifyComputer({ tool: name, input, risk: pc?.gate?.riskOf?.(exec) ?? null, acts, page: acts ? (await pc?.page?.()) ?? null : null });
      if (g) why = prompt({ refuse: 'dot.gates.refuse', forbid: 'dot.trunk.gate.forbid', him: 'dot.trunk.gate.him' }[g.tier] ?? 'dot.trunk.gate.ask', { what: g.what });
    }
    if (g) { gated.refused++; gated.last = { tool: name, place, kind: g.kind, why }; }
    probe.note('hands.gate', { ...gated });
    if (!g) return null;
    audit('trunk-gate', { session: exec?.agent?.session?.id, place, tool: name, kind: g.kind, what: g.what });
    return { refuse: why };
  }

  /**
   * The host's notice that a hand of hers ended (dsh-subagent createSettlementMessage) as one thing she reads; the
   * closing words found by the host's sentences — when none of them is there, the notice as it is, said so.
   */
  function settled(m) {
    const blocks = (Array.isArray(m?.content) ? m.content : []).map((b) => (b?.type === 'text' ? String(b.text ?? '') : ''));
    const stop = String(m?.source?.stopReason ?? 'completed'), ended = table('dot.trunk.result.how', { stop });
    const place = PLACE_NAME[core.handPlace(String(m?.source?.senderSessionId ?? ''))];
    const vars = { how: Object.hasOwn(ended, stop) ? ended[stop] : ended.other, where: place ? `（${place}）` : '' };
    const at = blocks.indexOf('Its closing message:'), none = blocks.indexOf('It left no closing message.');
    const nothing = prompt('dot.trunk.result.none').trim();
    let said;
    if (at >= 0) said = blocks.slice(at + 1).join('').trim() || nothing;
    else if (blocks.includes('It sent you a message just before finishing, so its closing message is omitted.')) said = prompt('dot.trunk.result.omitted').trim();
    else if (none >= 0) { const rest = blocks.slice(none + 1).join(' ').trim(); said = rest ? `${nothing} ${rest}` : nothing; }
    else return { kind: 'result', replyTo: 'owner', text: prompt('dot.trunk.result.raw', { ...vars, raw: blocks.filter(Boolean).join('\n').trim() }) };
    return { kind: 'result', replyTo: 'owner', text: prompt('dot.trunk.result', { ...vars, said }) };
  }

  return {
    name: 'hands',
    inbound: { 'subagent-settled': settled },
    blocks: handsBlocks,
    tools: () => ({ host: [HAND_TOOL, STOP_TOOL], hidden: NOT_HERS }),
    check(call) {
      if (call.who.startsWith('hand:')) return gate(call);
      if (call.tool !== HAND_TOOL) return null;
      // One thing a place: the place is known before the call (agent_preset, or the default), so a second is refused here.
      const place = handsPlaceOf(String(call.input.agent_preset ?? HAND_DEFAULT)) || '?';
      const busy = [...core.hands().values()].includes(place) || Date.now() - (starting.get(place) ?? -Infinity) < 30_000;
      if (busy) return { refuse: prompt('dot.trunk.hand.busy', { place: PLACE_NAME[place] ?? place }) };
      starting.set(place, Date.now());
      core.tell({ at: core.now(), kind: 'task', place: `hand:${place}`, text: String(call.input.prompt ?? '') });
      return null;
    },
    moment(name, info) { if (name === 'hand' && info?.live) starting.delete(info.place); },
  };
}
