// A view over real, delivered speech. The transcript owns the evidence.
// Neither the query, a tool argument, nor a rendered recollection is a new event.
import { createBm25, lexTokens, queryLength } from './recall.js';
import { rejectReason } from './store.js';

// One Chinese character on its own is often shared by unrelated sentences.
// Keep the same bigrams and words as the existing lexical search.
const terms = text => lexTokens(text).filter(t => t.length > 1);

function speech(line, self, place) {
  const { chat, at, who, text } = line;
  if (!chat?.id || chat.self !== self || chat.place !== place || !Number.isFinite(at) ||
      (who !== 'owner' && who !== 'her') ||
      (who === 'her' && line.to !== 'owner' && line.to !== place) ||
      typeof text !== 'string' || rejectReason(text) === 'secret') return;
  // An attachment proves delivery. Its private file reference is not speech.
  if (chat.images && (!Number.isInteger(line.caption) || line.caption <= 0 || line.caption > text.length)) return;
  const said = chat.images ? text.slice(0, line.caption) : text;
  if (!said?.trim()) return;
  return { at, who, said, ...(chat.images && { images: chat.images }),
    ...(chat.devices && { devices: chat.devices }) };
}

export function privateExperience(lines, { self, place, words, visible, maxChars }, cfg, related) {
  if (!self || !/^user:\d+$/.test(place) || !words?.length || !visible || !(maxChars > 0) ||
      cfg.recallLexical === false || cfg.recallBackend === 'off') return;
  const query = words.join('\n');
  if (rejectReason(query) === 'secret' || queryLength(query) < cfg.recallMinQueryLength) return;
  const cues = new Set(terms(query));
  if (!cues.size) return;

  // Stay within an uninterrupted run of the same private conversation. An
  // unknown source, a redaction or a new session cannot bridge two exchanges.
  const exchanges = [], seen = new Set();
  let run;
  for (const line of lines) {
    const item = speech(line, self, place);
    if (!item) { run = undefined; continue; }
    const { id } = line.chat;
    if (seen.has(id)) return;
    seen.add(id);
    if (!run || run.session !== line.session || (item.who === 'owner' && run.replied)) {
      const prev = run;
      run = { session: line.session, rows: [] };
      if (prev && prev.session === line.session) prev.next = run;
      exchanges.push(run);
    }
    run.rows.push(item);
    if (visible.has(id)) run.visible = true;
    if (item.who === 'her') run.replied = true;
  }

  // Visible matches compete too. If the best evidence is already in view,
  // looking further back just to return something resurrects stale choices.
  const corpus = exchanges.filter(x => x.replied);
  const bm = createBm25({ tokenize: terms });
  for (const x of corpus) bm.add(x.rows.map(r => r.said).join('\n'));
  const scores = bm.score(query);
  let hit, best = 0;
  for (const [i, exchange] of corpus.entries()) {
    const her = exchange.rows.filter(r => r.who === 'her');
    if (related) {
      // Semantic and lexical evidence must point at the same exchange.
      const match = related.some(c => c.session === exchange.session &&
        her.some(row => row.at >= c.at && row.at <= c.end));
      if (!match) continue;
    } else {
      // Cold index: require independent support from both sides.
      const matches = row => terms(row.said).some(t => cues.has(t));
      if (!her.some(matches) || !exchange.rows.some(r => r.who === 'owner' && matches(r))) continue;
    }
    if (scores[i] > 0 && scores[i] >= best) { hit = exchange; best = scores[i]; }
  }
  if (!hit || hit.visible) return;
  // The original instruction supplied cues, never replay it. Show her own
  // delivered words together with intervening feedback, including reversals
  // several exchanges later. A partial account could invert the meaning.
  const past = hit.rows.filter(r => r.who === 'her');
  for (let next = hit.next; next && !next.visible; next = next.next) {
    past.push(...next.rows);
    if (JSON.stringify({ past }).length > maxChars) return;
  }
  if (JSON.stringify({ past }).length <= maxChars) return { past };
}
