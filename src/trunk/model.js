// dsh-dot/trunk/model: the host's model as one call, for a memory box that was given no endpoint of its own
// (dot.memory.llm has no key): async ({ text, foreground, maxTokens }) → { text, truncated, usage: { in, cached, out } }.
// The model is the one dsh's selector says; the reasoning effort is the box's (`effort` for a call she waits on,
// `workEffort` for the rest) when that model offers it, else the selector's own (effort.js). Throws when there is no
// model to ask or the call fails: the box counts and says that itself.
import { effortFor } from '../effort.js';

const service = (ctx, name) => { try { const s = ctx?.get?.(name); if (s) return s; } catch { /* next */ } try { return ctx?.[name]; } catch { return undefined; } };

export function hostModel(ctx, { effort = 'none', workEffort = 'high' } = {}) {
  return async ({ text, foreground = false, maxTokens } = {}) => {
    const llm = service(ctx, 'llm');
    let sel; try { sel = service(ctx, 'agentDefaultModel')?.currentSelection?.(); } catch { sel = undefined; }
    if (!llm?.stream || !sel?.model) throw new Error('dsh has no model to ask (none selected, or the llm service is not there)');
    const e = (await effortFor(ctx, sel, foreground ? effort : workEffort)).effort;
    let out = '', usage = null, finish = null;
    for await (const chunk of llm.stream({ provider: sel.provider, model: sel.model, ...(e ? { reasoningEffort: e } : {}), ...(Number(maxTokens) > 0 ? { maxTokens: Number(maxTokens) } : {}), messages: [{ role: 'user', content: [{ type: 'text', text: String(text ?? '') }] }] })) {
      if (chunk?.type === 'text-delta') out += chunk.text ?? '';
      else if (chunk?.type === 'usage') usage = chunk.usage ?? null;
      else if (chunk?.type === 'finish') finish = chunk.reason ?? null;
    }
    if (finish?.kind === 'aborted' || finish?.kind === 'error') throw new Error(`the host's model call ended with ${finish.kind}: ${finish.failure?.message ?? finish.failure?.code ?? ''}`);
    return { text: out, truncated: finish?.kind === 'max-tokens', usage: { in: Number(usage?.inputTokens ?? 0) + Number(usage?.cacheReadTokens ?? 0), cached: Number(usage?.cacheReadTokens ?? 0), out: Number(usage?.outputTokens ?? 0) } };
  };
}
