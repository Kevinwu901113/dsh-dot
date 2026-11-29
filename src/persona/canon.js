// dsh-dot/persona/canon: her Canon — <home>/interlude/canon.json, a persona in HDS-Interlude's `storyDefaults` form
// (https://github.com/REcklessNOLOve117/HDS-Interlude), so that personas shared on its preset hub can be imported.
//
// Read here: canon.json (an imported preset), else the storyDefaults of the settings (interlude.canon). Her card
// (<home>/persona.md, card.js) is what she reads when there is one; the Canon rendered (renderCanon) is what a home
// without a card reads instead. Who gets which part of the card is parts.js's. The file and folder keep the name
// "interlude" so that an installed copy's canon.json is read where it always was.
import { readFileSync, writeFileSync } from 'node:fs';
import { readJson } from '../fsstore.js';
import { prompt } from '../prompts.js';
import { readCard } from './card.js';
import { cardFor } from './parts.js';

/** The Canon: an imported preset (canon.json) wins; otherwise the configured storyDefaults; null when neither. AGENTS.md is not involved. */
export function readCanon(file, configured = null) {
  // A file that cannot be read is copied aside before anything is written over it (fsstore.js).
  return readJson(file, null).value ?? (configured ? { storyDefaults: configured, source: { kind: 'config' } } : null);
}

/** storyDefaults → the Canon text the model sees. */
export function renderCanon(canon, { withStyle = false } = {}) {
  const sd = canon?.storyDefaults ?? canon ?? {};
  const name = String(sd.characterName ?? '').trim();
  if (!name && !sd.characterProfile) return '';
  const part = (title, v) => (v && String(v).trim() ? `## ${title}\n${String(v).trim()}` : '');
  return [
    `# 你是 ${name || '主角'}`,
    part('角色设定', sd.characterProfile), part('视角', sd.perspective), part('和用户的关系', sd.relationship),
    part('用户', sd.userProfile), part('配角', sd.supportingCast), part('世界', sd.world), part('主要地点', sd.location),
    part('回复规则', sd.replyRules ?? canon?.replyRules),
    part('不要这样说（出现即失败）', Array.isArray(canon?.blacklist) ? canon.blacklist.map((b) => `- ${b}`).join('\n') : canon?.blacklist),
    part('对话范例（说话的样子）', canon?.examples),
    withStyle ? part('叙事文风', sd.style) : '',
  ].filter(Boolean).join('\n\n');
}

/** Import a preset from the preset hub by share code (public API; the page needs no login for this). */
export async function fetchPreset(hub, code, fetchImpl = globalThis.fetch) {
  const want = String(code).replace(/[^0-9a-z]/gi, '').toUpperCase();
  if (want.length < 6) throw new Error('share code looks wrong');
  const list = await (await fetchImpl(`${hub}/api/presets`)).json();
  const row = (list.rows ?? []).find((r) => String(r.share_code ?? '').replace(/-/g, '').toUpperCase() === want);
  if (!row) throw new Error(`no preset with share code ${code} on ${hub}`);
  const { preset } = await (await fetchImpl(`${hub}/api/presets/${encodeURIComponent(row.slug)}`)).json();
  const sd = preset?.payload?.storyDefaults;
  if (!sd?.characterName) throw new Error('preset has no storyDefaults');
  return {
    storyDefaults: sd,
    source: { hub, shareCode: row.share_code, slug: preset.slug, title: preset.title, author: preset.author, license: preset.license, revision: preset.revision, fetchedAt: new Date().toISOString() },
  };
}

/** The Canon kept as canon.json (an imported preset). */
export const saveCanon = (file, canon) => writeFileSync(file, JSON.stringify(canon, null, 2));

/**
 * Who she is, for her conversation: the parts of her card meant for the one who decides (parts.js) — who she is, not
 * how she talks — or, in a home without a card, the Canon rendered; then the optional extra text file (interlude.identityFile).
 */
export function canonText(home, canon, { identityFile = '' } = {}) {
  let extra = '';
  if (identityFile) { try { extra = readFileSync(identityFile, 'utf8'); } catch (error) { void error; } }
  return [cardFor(home, 'decide', readCard(home)) || renderCanon(canon), extra.trim()].filter(Boolean).join('\n\n');
}

/** Her card as the text she is made of — the parts for the one who speaks, or the Canon rendered when there is no card: the whole system prompt of the call that writes her words (dot/say.js). */
export const cardText = (home, canon) => cardFor(home, 'say', readCard(home)) || renderCanon(canon) || '';

/** The reminder of how she talks: the Canon's own (`voice`) when it has one, else the built-in from her name; '' with no Canon. */
export function voiceOf(canon) {
  const own = String(canon?.voice ?? canon?.storyDefaults?.voice ?? '').trim();
  const name = canon?.storyDefaults?.characterName ?? '';
  if (own) return own;
  return name || canon?.storyDefaults?.characterProfile ? prompt('interlude.voice', { name: name || '你自己' }) : '';
}

/** One line on who she is (for the QQ group scorer): name + the character profile. */
export const whoOf = (canon) => { const sd = canon?.storyDefaults ?? {}; return `${sd.characterName ?? 'dot'}：${String(sd.characterProfile ?? '').replace(/\s+/g, ' ').slice(0, 240)}`; };
