// dsh-dot/effort: a reasoning effort the model does not offer is never sent (the host rejects the request before any
// provider I/O): the host is asked once per model, and when it says no — or cannot be asked — the selector's own value stays.
const effortOk = new Map(); // provider \0 model \0 effort → true | false
/**
 * The reasoning effort to set for `route` ({ provider, model, reasoningEffort? }) when `want` is asked for:
 * { effort, why } — why: 'set', 'same' (the selector already says it), 'follow' (nothing asked), 'unsupported' (the
 * model does not offer it), 'cannot-ask…', 'ask-failed: <code>', 'error: …'.
 */
export async function effortFor(ctx, route, want) {
  const follow = route?.reasoningEffort || undefined;
  try {
    // Older dot settings and bench plans spell the host's "off" as "none".
    const wanted = want === 'none' ? 'off' : want;
    if (!wanted || !route?.provider || !route?.model) return { effort: follow, why: 'follow' };
    if (wanted === follow) return { effort: follow, why: 'same' };
    const key = `${route.provider}\0${route.model}\0${wanted}`;
    if (!effortOk.has(key)) {
      // A component that did not inject `llm` may not read ctx.llm at all: each way is tried on its own.
      let llm;
      try { llm = ctx?.get?.('llm'); } catch { /* next */ }
      if (!llm) { try { llm = ctx?.llm; } catch { /* none */ } }
      const ask = typeof llm?.resolveCallConfig === 'function' ? (c) => llm.resolveCallConfig(c) : typeof llm?.prepareCall === 'function' ? (c) => llm.prepareCall(c) : null;
      if (!ask) return { effort: follow, why: llm ? 'cannot-ask: llm has neither resolveCallConfig nor prepareCall' : 'cannot-ask: no llm service' }; // not cached, it may come later
      try { await ask({ provider: route.provider, model: route.model, reasoningEffort: wanted }); effortOk.set(key, true); } catch (err) {
        if (err?.code !== 'UNSUPPORTED_REASONING_EFFORT') return { effort: follow, why: `ask-failed: ${err?.code ?? err?.message ?? err}` }; // no adapter yet, offline…: ask again next time
        effortOk.set(key, false);
        try { ctx?.logger?.('dsh-dot/effort')?.info?.(`${route.provider}/${route.model} has no reasoning effort "${wanted}" ; the model selector's is kept`); } catch { /* ignore */ }
      }
    }
    return effortOk.get(key) ? { effort: wanted, why: 'set' } : { effort: follow, why: 'unsupported' };
  } catch (err) { return { effort: follow, why: `error: ${err?.message ?? err}` }; }
}
