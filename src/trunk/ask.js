// dsh-dot/trunk/ask: her one way of asking a model outside — dot/ask.js as it is, when dot.ask is set; without it there
// is no `ask` at all. Today's count is kept in dsh-dot-trunk.json "asked".
import { prompt } from '../prompts.js';
import { askSettings, createAsk } from '../dot/ask.js';

/** One sentence: she can ask a model outside (only when dot.ask is set). */
export const askUsage = () => ({ name: 'ask', owner: 'us', limit: 300, text: prompt('dot.trunk.ask.usage') });

/** Her `ask` tool, or null when dot.ask is not set. `settings`: dot.ask; `store`: dsh-dot-trunk.json. */
export function askTool({ settings, store, audit }) {
  const day = () => { const d = new Date(); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };
  const asked = () => { const a = store.get('asked'); return a?.day === day() ? a.n : 0; };
  const ask = createAsk({ settings: askSettings(settings), used: asked, use: () => store.set('asked', { day: day(), n: asked() + 1 }), audit });
  if (!ask) return null;
  const left = (v) => (v?.left == null ? '' : prompt('dot.trunk.ask.left', { n: v.left }).trim());
  return {
    name: 'ask',
    description: prompt('dot.ask-tool', { name: ask.name, limit: ask.perDay > 0 ? prompt('dot.trunk.ask.limit', { n: ask.perDay }).trim() : '' }),
    parameters: { type: 'object', properties: { question: { type: 'string', description: prompt('dot.trunk.ask.question', { name: ask.name }).trim() } }, required: ['question'], additionalProperties: false },
    output: { schema: { type: 'object', properties: { status: { type: 'string' } }, required: ['status'], additionalProperties: true }, render: (_a, v) => [{ type: 'text', text: v?.status === 'answered' ? prompt('dot.ask.answer', { answer: v.answer ?? '', name: v.name ?? '', left: left(v) }) : prompt('dot.ask.failed', { why: v?.why ?? '', left: left(v) }) }] },
    execute: (args) => ask.ask(args?.question),
  };
}
