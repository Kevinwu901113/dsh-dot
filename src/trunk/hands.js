// dsh-dot/trunk/hands: her hands are the host's own subagents (preset-dot-chat: `hand`, `interrupt_agent`), one of
// four places a thing. Here only: one thing a place (her `hand` is refused while that place is busy), the note a hand
// starts with, the gates on a hand's calls — on her phone money and nothing else (trunk/gate.js, from what the call's
// package says it lands on: src/lands.js), on her computer still the old trunk's judgement (dot/gates.js), until it is
// redrawn the same way — and the host's notice that a hand ended. Nothing is remembered: a refused step is the hand's
// to bring back.
import { prompt, table } from '../prompts.js';
import { classifyComputer } from '../dot/gates.js';
import { moneyGate } from './gate.js';
import { hasLands, lands } from '../lands.js';
import { handsPlaceOf, VM_TOOL_PREFIX } from '../tool-prefixes.js';
import { PLACE_NAME } from './text.js';

/** The host's subagent tools in her preset: handing a thing over, stopping one; the place she names none of. */
export const HAND_TOOL = 'hand', STOP_TOOL = 'interrupt_agent', HAND_DEFAULT = 'dot-hands-web';
/** The tools her preset's subagent-control package brings that are not hers: hidden from her. */
export const NOT_HERS = ['send_message', 'wait_agent', 'list_agents', 'list_subagent_models'];

/** Her: how to hand a thing over. */
export const handsUsage = () => ({ name: 'hands', owner: 'us', limit: 300, text: prompt('dot.trunk.hands.usage') });
/** A hand: what it starts with — whose device this is and the three things not to do. */
export const handNote = () => ({ name: 'hand', owner: 'us', limit: 300, text: prompt('dot.trunk.hand.note') });

/**
 * The host's notice that a hand of hers ended (dsh-subagent createSettlementMessage) as one thing she reads; the closing
 * words found by the host's sentences — when none of them is there, the notice as it is, said so. `place`: where the hand
 * that ended was ('' when not known).
 */
export function settledEvent(m, place) {
  const blocks = (Array.isArray(m?.content) ? m.content : []).map((b) => (b?.type === 'text' ? String(b.text ?? '') : ''));
  const stop = String(m?.source?.stopReason ?? 'completed'), ended = table('dot.trunk.result.how', { stop });
  const name = PLACE_NAME[place];
  const vars = { how: Object.hasOwn(ended, stop) ? ended[stop] : ended.other, where: name ? `（${name}）` : '' };
  const at = blocks.indexOf('Its closing message:'), none = blocks.indexOf('It left no closing message.');
  const nothing = prompt('dot.trunk.result.none').trim();
  let said;
  if (at >= 0) said = blocks.slice(at + 1).join('').trim() || nothing;
  else if (blocks.includes('It sent you a message just before finishing, so its closing message is omitted.')) said = prompt('dot.trunk.result.omitted').trim();
  else if (none >= 0) { const rest = blocks.slice(none + 1).join(' ').trim(); said = rest ? `${nothing} ${rest}` : nothing; }
  else return { kind: 'result', replyTo: 'owner', text: prompt('dot.trunk.result.raw', { ...vars, raw: blocks.filter(Boolean).join('\n').trim() }) };
  return { kind: 'result', replyTo: 'owner', text: prompt('dot.trunk.result', { ...vars, said }) };
}

/** Her hands' rules. `live()`: the places her hands are at now; `note`: the probe's. */
export function createHands({ ctx, audit, note, live }) {
  const starting = new Map(); // place → when a `hand` for it was let through (until its child shows)
  const gated = { calls: 0, refused: 0, last: null };
  const unlanded = new Set(); // tools judged without a line from their package, said once each

  /**
   * Her `hand`: { refuse } while the place it names is busy — one thing a place; the place is known before the call
   * (agent_preset, or the default), so a second is refused here — else { place }, held for it until its child shows.
   */
  function hand(input) {
    const place = handsPlaceOf(String(input.agent_preset ?? HAND_DEFAULT)) || '?';
    const busy = [...live()].includes(place) || Date.now() - (starting.get(place) ?? -Infinity) < 30_000;
    if (busy) return { refuse: prompt('dot.trunk.hand.busy', { place: PLACE_NAME[place] ?? place }) };
    starting.set(place, Date.now());
    return { place };
  }

  /** A call of one of her hands, at `place`: '' (go on) or why not. */
  async function gate(place, name, input, exec) {
    let g = null, why = '';
    gated.calls++;
    if (name === 'bash' || name.startsWith(VM_TOOL_PREFIX)) {
      const pc = ctx.get('dshComputer'), acts = Boolean(pc?.gate?.acts?.(name));
      if (exec) exec.dotGated = true; // computer/gate.js leaves these calls to the gates here
      g = classifyComputer({ tool: name, input, risk: pc?.gate?.riskOf?.(exec) ?? null, acts, page: acts ? (await pc?.page?.()) ?? null : null });
      if (g) why = prompt({ refuse: 'dot.gates.refuse', forbid: 'dot.trunk.gate.forbid', him: 'dot.trunk.gate.him' }[g.tier] ?? 'dot.trunk.gate.ask', { what: g.what });
    } else if (place === 'phone' || hasLands(name)) {
      // Money, from the tool's name, its input and what its package says it lands on; a tool whose package says
      // nothing is judged on the first two, and that is said once.
      let line = '';
      if (!hasLands(name)) { if (!unlanded.has(name)) { unlanded.add(name); audit('trunk-gate-unlanded', { place, tool: name }); } }
      else { try { line = (await lands(name, input)) ?? ''; } catch (err) { audit('trunk-gate-lands-error', { place, tool: name, error: String(err?.message ?? err).slice(0, 200) }); } }
      g = moneyGate({ tool: name, input, lands: line });
      if (g) why = prompt('dot.trunk.gate.money', { what: g.what });
    }
    if (g) { gated.refused++; gated.last = { tool: name, place, kind: g.kind, why }; }
    note('hands.gate', { ...gated });
    if (!g) return '';
    audit('trunk-gate', { session: exec?.agent?.session?.id, place, tool: name, kind: g.kind, what: g.what });
    return why;
  }

  return { hand, gate, arrived: (place) => { starting.delete(place); } };
}
