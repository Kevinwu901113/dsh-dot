// Compare adjacent private observations of browser targets. A tab can keep its
// identity while its document changes. No URL, title, or ordinal is an ID.
import { randomUUID } from 'node:crypto';
import { rendererSources } from './browser-cdp.js';

const previous = Symbol('browser targets');
const states = ['responding', 'crashed', 'unknown'];

function sample(counts, last, scoped) {
  const { total, responding, crashed, unknown, targets, epoch } = counts;
  if (![total, responding, crashed, unknown].every(n => Number.isSafeInteger(n) && n >= 0) ||
      responding + crashed + unknown !== total) throw Error();
  const result = { tabs: { total, responding, crashed, unknown } };
  if (!scoped || !epoch || !(targets instanceof Map)) return { result };

  const prior = last?.epoch === epoch ? last : undefined;
  const aliases = new Map();
  const prefix = prior?.prefix ?? randomUUID().slice(0, 8);
  let serial = prior?.serial ?? 0;
  const groups = { responding: [], crashed: [], unknown: [] };
  const changes = prior && { since: prior.at, same: 0, added: [], missing: [],
    crashedToResponding: [], respondingToCrashed: [], uncertain: [] };
  for (const [id, state] of targets) {
    if (!states.includes(state)) throw Error();
    const ref = prior?.aliases.get(id) ?? `${prefix}-${++serial}`;
    aliases.set(id, ref);
    groups[state].push(ref);
    if (!prior) continue;
    const from = prior.targets.get(id);
    if (!from) changes.added.push(ref);
    else if (state === 'unknown' || from === 'unknown') changes.uncertain.push(ref);
    else if (state === from) changes.same++;
    else if (state === 'responding') changes.crashedToResponding.push(ref);
    else changes.respondingToCrashed.push(ref);
  }
  if (states.some(k => groups[k].length !== counts[k])) throw Error();
  if (prior) for (const [id, ref] of prior.aliases) if (!targets.has(id)) changes.missing.push(ref);
  const at = new Date().toISOString();
  return { result: { ...result, at, tabRefs: groups, changes: changes ?? null },
    next: { epoch, at, aliases, targets, prefix, serial } };
}

export async function tabHealth(backend, check, exec) {
  const samples = exec?.dotSamples;
  const last = samples?.get(previous);
  try {
    check();
    const counts = await backend.health(check, exec?.signal);
    check();
    // Never compare across readers or overwrite a newer observation after
    // a concurrent completion. Unscoped callers retain the existing counts.
    const scoped = samples && exec.dotPrivate?.() === true && samples.get(previous) === last;
    const { result, next } = sample(counts, last, scoped);
    if (next) {
      const sources = rendererSources(backend, counts);
      if (sources) result.sources = sources;
    }
    if (scoped) samples.set(previous, next);
    return { text: JSON.stringify(result) };
  } catch {
    return { error: true, text: '本次未能核实标签页响应状态。' };
  }
}
