// Observations belong only to this request. Neither a memory nor an address
// becomes user speech, a persisted history row, or authority to open a file.
import { createAssistantMessage, createUserMessage } from '@deepseek-ai/dsh-llm';
import { QQ_TOOL_PREFIX } from '../tool-prefixes.js';

export const recallLimit = cfg => Number(cfg.recall?.maxChars) > 0 ? Number(cfg.recall.maxChars) : 1200;
export const observation = (form, data) => createUserMessage({
  source: { kind: 'dsh-dot', form }, content: [{ type: 'text', text: JSON.stringify(data) }],
});
const inputAt = (messages, id) => messages.findIndex(m => m.role === 'user' && m.id === id);

export function addExperience(messages, base, records, { maxChars, box, audit, version }) {
  const view = base.experience;
  if (!view.checked && messages.some(m => m.id === view.input)) {
    view.checked = true;
    const visible = new Set(records.flatMap(r => r.arrival ?
      [r.arrival.id, r.arrival.source?.callId, r.legacyReceipt] : r.returns?.map(m => m.toolCallId) ?? []));
    const found = box('experience', {
      self: base.self, place: base.owner, words: base.material.words, visible, maxChars, event: view.event,
    });
    const text = Array.isArray(found?.past) && found.past.length && JSON.stringify({ past: found.past });
    if (text && text.length <= maxChars) {
      // Keep the first association when the same finding is retrieved again.
      if (!view.prior.has(text)) view.prior.set(text, view.input);
      audit('direct-experience', { version, rows: found.past.length, chars: text.length });
    }
  }
  let remaining = maxChars;
  for (const [text, id] of [...view.prior].reverse()) {
    const at = inputAt(messages, id);
    if (at < 0) {
      view.prior.delete(text);
      continue;
    }
    if (text.length > remaining) continue;
    remaining -= text.length;
    messages.splice(at, 0, createAssistantMessage({
      source: { provider: 'dsh-dot', model: 'direct-history' }, content: [{ type: 'text', text }],
    }));
  }
}

// Bind both ends to the same private input. A previous send may settle
// asynchronously, so check both the decision and its recorded delivery.
export function bindMaterial(messages, base, records, files, canReply) {
  const at = inputAt(messages, base.material.id);
  if (at < 0) return;
  const origin = records.findLastIndex(r => r.arrival?.id === base.material.id);
  const since = canReply && origin >= 0 ? records.slice(origin + 1) : undefined;
  const fresh = since && !since.some(r => r.arrival?.source?.form === 'sent' ||
    r.actions?.some(c => c.name === 'send' || c.name.startsWith(QQ_TOOL_PREFIX)));
  if (files || base.vault.size || fresh) {
    const replyTo = canReply ? { tool: 'send', to: 'owner' } : undefined;
    messages.splice(at, 0, observation(files ? 'files' : 'address', { files, replyTo }));
  }
  if (base.experience) return since;
}
