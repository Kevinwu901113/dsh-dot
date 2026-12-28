// One decision on the host's current model. No session, agent, endpoint or credential of our own.
import { BlockAssembler, LLM_FAILURE_CODES } from '@deepseek-ai/dsh-llm';
import { effortFor } from '../effort.js';

// Provider error messages can include request text or credentials. Keep only the host's public codes.
function failure(code) {
  const safe = typeof code === 'string' && (Object.hasOwn(LLM_FAILURE_CODES, code) || /^HTTP_[45]\d\d$/.test(code))
    ? code : 'UNKNOWN';
  return Object.assign(new Error(safe), { code: safe, ...(safe === 'ABORTED' && { name: 'AbortError' }) });
}

async function prepare(ctx, herEffort, maxTokens, signal, checkOnly = false) {
  const llm = ctx.get ? ctx.get('llm') : ctx.llm;
  if (!llm?.stream) throw failure('NO_ADAPTER');
  const selector = ctx.get ? ctx.get('agentDefaultModel') : ctx.agentDefaultModel;
  const selected = selector?.currentSelection?.();
  if (!selected?.provider || !selected.model) throw failure('UNKNOWN_MODEL');
  const { provider, model, reasoningEffort } = selected;
  const config = { provider, model, ...(reasoningEffort && { reasoningEffort }), ...(maxTokens && { maxTokens }) };

  // Bind the capability check and dispatch to the same generation of the host adapter.
  // A model without the requested effort keeps the selector's effort or the adapter default.
  if (llm.prepareCall) {
    const wanted = herEffort === 'none' ? 'off' : herEffort;
    return llm.prepareCall(config, signal, (controls, info) =>
      wanted && info.reasoning?.efforts.some(e => e.id === wanted)
        ? { ...controls, reasoningEffort: wanted } : controls);
  }
  const { effort } = await effortFor(ctx, selected, herEffort);
  const resolved = { ...config, ...(effort && { reasoningEffort: effort }) };
  if (checkOnly && !llm.resolveCallConfig) throw failure('UNSUPPORTED_OPTION');
  return {
    config: checkOnly ? await llm.resolveCallConfig(resolved, signal) : resolved,
    stream: options => llm.stream(options),
  };
}

function selectionOf({ provider, model, reasoningEffort }) {
  return { provider, model, ...(reasoningEffort && { reasoningEffort }) };
}

/** Resolve the current host route and effort without opening a stream or querying the credential-backed catalog. */
export async function prepareDirect(ctx, { herEffort, maxTokens, signal } = {}) {
  try {
    signal?.throwIfAborted();
    const request = await prepare(ctx, herEffort, maxTokens, signal, true);
    signal?.throwIfAborted();
    if (typeof request.stream !== 'function') throw failure('NO_ADAPTER');
    return selectionOf(request.config);
  } catch (err) {
    throw failure(signal?.aborted ? 'ABORTED' : err?.code);
  }
}

function toolCalls(blocks) {
  const calls = blocks.filter(b => b.type === 'tool-call');
  const ids = new Set();
  for (const { id, name, arguments: raw } of calls) {
    if (typeof id !== 'string' || !id || typeof name !== 'string' || !name || ids.has(id)) {
      throw failure('MALFORMED_RESPONSE');
    }
    ids.add(id);
    if (typeof raw !== 'string') throw failure('INVALID_TOOL_ARGUMENTS');
    let args;
    try { args = JSON.parse(raw); } catch { throw failure('INVALID_TOOL_ARGUMENTS'); }
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw failure('INVALID_TOOL_ARGUMENTS');
  }
  return calls;
}

/**
 * directModel(ctx, { herEffort, maxTokens }) → decide({ messages, tools, signal, onChunk }).
 * Pass DSH request messages (including image attachment references) and the current tool schemas.
 * The host projects images for the selected route and handles its own credentials and model defaults.
 * onChunk observes native parts as they arrive, excluding provider failure details.
 * Only the resolved calls may be dispatched.
 * Returns { blocks, calls, finish, usage, selection, replayState }. Calls retain their original JSON
 * argument strings. A max-tokens finish has no calls. Cancellation and unsuccessful streams reject,
 * carrying any reported usage on the error so the host can account for a discarded response.
 */
export function directModel(ctx, { herEffort, maxTokens } = {}) {
  return async function decide({ messages, tools = [], signal, onChunk }) {
    let usage;
    try {
      signal?.throwIfAborted();
      const request = await prepare(ctx, herEffort, maxTokens, signal);
      signal?.throwIfAborted();
      const selection = selectionOf(request.config);
      const options = { ...request.config, messages, tools, toolHistory: { tools, updates: [] }, signal };
      const assembler = new BlockAssembler();
      let finish;
      for await (const part of request.stream(options)) {
        if (part.type === 'usage') usage = part.usage;
        signal?.throwIfAborted();
        if (finish) throw failure('MALFORMED_RESPONSE');
        if (part.type === 'finish') {
          finish = part.reason.kind;
          if (finish === 'aborted') throw failure('ABORTED');
          if (finish === 'error') throw failure(part.reason.failure?.code);
          if (!['stop', 'tool-calls', 'max-tokens'].includes(finish)) throw failure('MALFORMED_RESPONSE');
        }
        assembler.push(part);
        onChunk?.(part);
      }
      signal?.throwIfAborted();
      // BlockAssembler defaults to 'stop' on an incomplete stream. Require an actual terminal part.
      if (!finish) throw failure('STREAM_CLOSED');
      const blocks = assembler.blocks();
      const calls = toolCalls(blocks);
      if (finish === 'tool-calls' && !calls.length) throw failure('MALFORMED_RESPONSE');
      return { blocks, calls, finish, usage, selection, replayState: assembler.replayState };
    } catch (err) {
      const error = failure(signal?.aborted ? 'ABORTED' : err?.code);
      if (usage) error.usage = usage;
      throw error;
    }
  };
}
