// dsh-interlude/core: the interlude component — her persona and her own time, wired into dsh.
//
// This component used to write her a life between conversations (a narrator model, one call per round:
// script, continuity, intents — the "interlude"). That is gone (0.24): what a narrator writes about her
// phone, her accounts and the things he asked for cannot be told from what happened, and it went back
// into her conversation as fact. Her life is what she really did. What the component holds is in its parts:
//   - the Canon, her persona (src/persona/canon.js; her card and its checks: persona/card.js, parts.js);
//   - 自己的时间, time of her own in her conversation inside a token budget (owntime.js);
//   - the ledger of what she did on her own, what it cost and what he said about it (doings.js).
// What is here is the wiring: which sessions are hers when dot is not there to say, the Canon as the first section of
// her prompt with dsh's own openers trimmed, her voice as the last thing before she answers, the hooks of her own
// time, the /interlude command and the dshInterlude service. The component, service, settings section, folder and
// prompt ids keep the name "interlude" so that nothing an installed copy has (canon.json, dsh-dot.json, prompt
// overrides) stops working; the names this entry exported before its parts moved are exported from it still.
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative, isAbsolute } from 'node:path';
import { newTrunk, sectionOf, setValues } from '../settings.js';
import { installLlmGate } from '../llm-gate.js';
import { runPendingReset } from '../reset.js';
import { describeNow } from '../clock.js';
import { createDoings, tokensOf } from './doings.js';
import { createOwnTime } from './owntime.js';
import { readCard, readChecks, syncCard } from '../persona/card.js';
import { canonText as canonFor, cardText, fetchPreset, readCanon, saveCanon, voiceOf, whoOf } from '../persona/canon.js';
import { isImMessage } from '../dot/sessions.js';
import { head } from '../cut.js';
import { configure as configurePrice, noteRoute, yuanText } from '../price.js';

// What this entry exported before its parts moved, from where each is defined now.
export { describeNow };
export { KNOWN_APPS, SOCIAL_PACKAGES } from '../phone/apps.js';
export { renderCanon, fetchPreset } from '../persona/canon.js';
export { FREE_SOURCE, listPlace, freePrompt } from './owntime.js';
// Moved to llm-call.js (it reads any model call's reply, not the interlude's).
export { collectReply } from '../llm-call.js';
// Defined once, where dot reads messages (dot/sessions.js, dot/text.js).
export { IM_RPC, isImMessage } from '../dot/sessions.js';
export { contentText } from '../dot/text.js';

export const name = 'dot-interlude';
export const inject = ['llm', 'agentDefaultModel'];

export const defaults = {
  home: '',                   // default ~/dot; the interlude files live in <home>/interlude
  scope: 'home+im',           // which sessions are acts: 'home' (cwd inside home), 'im' (opened from an IM bot), 'home+im', 'all'
  canon: null,                // a storyDefaults object used until a preset is imported ({ characterName, characterProfile, ... })
  presetHub: 'https://typ0.space', // community preset hub (HDS-Interlude's persona format); `/interlude preset <share code>` imports from here
  // System-prompt sections dropped for the character's sessions so the Canon opens the prompt. dsh's
  // "You are an AI agent powered by DeepSeek Harness" + the agent preset's "You are a coding agent"
  // are what the community calls the root of the AI flavour. [] keeps everything.
  trimSections: ['harness:identity', 'deployment:persona-prefix', 'context:file-reference'],
  canonOnly: false,           // true: keep only the Canon, dot's rules and MCP (VM) sections
  // A line or two on how she talks, after everything else in her conversation's prompt (the Canon's
  // `voice` field, or interlude.voice from her name). false: none.
  voice: false,
  identityFile: '',           // optional extra Canon text file; not read unless set
  idleMinutes: 30,            // her own time comes this long after his last word, or after her day began; what she does herself does not put it off
  // His own price, yuan per million tokens ({ in, cached, out }), in place of the built-in table (src/price.js) for every
  // model and hour — and then her account (yourDoings) shows it in money too. null: the table (DeepSeek's official
  // price for deepseek-flash); her account shows tokens only.
  price: null,
  // 自己的时间: she is woken with nothing to do but her own time — all her tools, her own folder (<home>/her), no
  // list of what to do. Limits live in the gates (approvals, QQ refused, typing in social apps asks) and in the token
  // budget, which ends the turn when it runs out; what her hands do for her in it counts against the same budget.
  freeTimesPerDay: 2,         // at most this many a day; 0 = off; needs dsh-dot
  // In 折算 token (src/price.js: a million is ¥1 at idle prices, ¥2 at DeepSeek's peak hours); 150k / 300k under the
  // old weights were about ¥0.05–0.12 / ¥0.10–0.23 at idle prices (docs/DESIGN.md, 11-26 补「按实际花费计」).
  freeTokenCap: 100000,       // per free time; past 80% she is told to wrap up, at 100% the turn is stopped
  freeDailyTokens: 200000,    // all free time in a day
};

const inside = (root, p) => { const r = relative(root, p); return r === '' || (!r.startsWith('..') && !isAbsolute(r)); };
const clip = (s, n) => (s.length > n ? `${head(s, n)}…` : s);

export function apply(ctx, config = {}) {
  const logger = ctx.logger('dsh-interlude');
  runPendingReset({ logger }); // a reset scheduled on the dot page: before any state is read (src/reset.js)
  // The new trunk reads her card itself and has no time of her own yet (src/trunk/): this component is the old trunk's.
  if (newTrunk()) { logger.info('not loaded: dot.trunk = "new"'); return; }
  const cfg = { ...defaults, ...setValues(config), ...sectionOf('interlude', (m) => logger.warn(m)) };
  if (cfg.enabled === false) { logger.info('off (dsh-dot.json: interlude.enabled = false)'); return; }
  configurePrice({ price: cfg.price ?? null, warn: (m) => logger.warn(m) }); // his own price, for every count (src/price.js)
  const home = cfg.home || join(homedir(), 'dot');
  const dir = join(home, 'interlude');
  const files = {
    meta: join(dir, 'meta.json'),
    canon: join(dir, 'canon.json'), doings: join(dir, 'doings.json'),
  };
  mkdirSync(dir, { recursive: true });
  let canon = readCanon(files.canon, cfg.canon); // persona/canon.js
  const canonText = () => canonFor(home, canon, { identityFile: cfg.identityFile });
  const audit = (event, data = {}) => ctx.get('dshComputer')?.audit?.({ kind: 'interlude', event, ...data });
  /** A persona imported on purpose replaces her card and checks; what was there is kept beside them (.bak-<time>). */
  const writeCard = () => { audit('card-synced', syncCard(home, canon, { force: true })); };
  /** A preset from the hub by share code becomes her Canon (/interlude preset and the page's setup alike). */
  const takePreset = async (code) => {
    canon = await fetchPreset(cfg.presetHub, code);
    saveCanon(files.canon, canon);
    writeCard();
    audit('canon-imported', { title: canon.source.title, shareCode: canon.source.shareCode });
    return canon;
  };
  const doings = createDoings(files.doings);
  const dshDot = () => ctx.get('dshDot');
  const hours = () => dshDot()?.awakeHours ?? ''; // her day is dsh-dot's to say (dot.awakeHours)
  // Her own time (owntime.js): its state, when it comes, what it may spend; its hooks are registered below, in order.
  const own = createOwnTime({ ctx, cfg, home, file: files.meta, doings, audit, dshDot, hours });
  const { meta, rollDay, roundCost, nextFree } = own;
  // Her card and checks file follow the canon (src/persona/card.js): written when there are none, written again when
  // another canon.json took its place — never over a file the user edited.
  if (canon) {
    try { const w = syncCard(home, canon); if (Object.values(w).some((v) => v === 'written' || v === 'rewritten')) { logger.info(`persona: card ${w.card}, checks ${w.checks} (from canon.json)`); audit('card-synced', w); } else if (w.card === 'kept') logger.info('persona: persona.md was edited by hand or is not from this canon.json; left as it is'); }
    catch (error) { logger.warn(`persona card not written: ${error.message}`); }
  }

  // 1. Her sessions: which ones are hers, and when he last spoke in one.
  const homeSessions = new Set(); // sessions that are acts: cwd inside home, or opened from an IM bot
  const wantHome = cfg.scope === 'all' || String(cfg.scope).includes('home');
  const wantIm = cfg.scope === 'all' || String(cfg.scope).includes('im');
  // Which sessions are hers is dot's to say when it is here (dshDot.hers: her conversation, made by the plugin, and the
  // ones she has left) — a session opened by hand in her home is not hers. null: dot is not here, her home decides.
  const hersBy = (id, cwd) => { const d = dshDot(); if (typeof d?.hers !== 'function') return null; try { return Boolean(d.hers(id, cwd)); } catch { return false; } };
  ctx.on('session/event', (session, event) => {
    const id = session?.id;
    const cwd = session?.header?.cwd;
    if (!id || !event) return;
    noteRoute(id, event); // which model a session's calls go to (src/price.js)
    const d = hersBy(id, cwd);
    if (d === false) return;
    if (d === null) {
      if (cfg.scope === 'all' || (wantHome && cwd && inside(home, cwd))) homeSessions.add(id);
      if (wantIm && event.type === 'agent/inbox/spliced' && (event.data?.inserted ?? []).some(isImMessage)) homeSessions.add(id);
      if (wantIm && event.type === 'user/message' && isImMessage(event.data)) homeSessions.add(id);
      if (!homeSessions.has(id)) return;
    }
    // What her own time needs to know: when he last spoke (over QQ or at her window). Nothing of hers counts.
    if (event.type === 'user/message' && event.data?.source?.kind === 'user' && (!event.surfaceOp || event.surfaceOp === 'append')) own.heSpoke();
  });

  // 2. 自己的时间, in her conversation (owntime.js): what it costs, step by step; typing in a social app asks him first.
  ctx.on('session/event', own.onUsage);
  ctx.on('tools/pre-execute', own.typing, { prepend: true });
  // 3. When her own time comes, on her clock (dshDot.onTick), and when she says the next one comes (`later`).
  ctx.inject?.(['dshDot'], (c) => c.effect(() => (c.dshDot ?? dshDot())?.onTick?.(() => own.tick()) ?? (() => {}), 'dsh-interlude: her own time, on her clock'));
  ctx.inject?.(['tools'], (scope) => scope.effect(() => own.registerLater(scope.tools), 'dsh-interlude: later'));
  // Model requests (src/llm-gate.js): her own time runs in her conversation and her hands' session (dot registers those).
  installLlmGate(ctx, { name: 'dot-interlude' });

  // 4. 幕前: the Canon is a system-prompt section (right after the deployment persona, static per
  // session so the cached prefix holds).
  const inHome = (c) => { const s = c.agent?.session; const d = hersBy(s?.id, s?.header?.cwd); if (d !== null) return d; return cfg.scope === 'all' || Boolean((wantHome && s?.header?.cwd && inside(home, s.header.cwd)) || homeSessions.has(s?.id)); };
  ctx.inject(['systemPrompt'], (scope) => {
    scope.effect(() => scope.systemPrompt.section({
      name: 'interlude:canon',
      order: scope.systemPrompt.getSectionOrder?.('DEPLOYMENT_PERSONA_PREFIX') + 1 || 1,
      text: (c) => (inHome(c) ? canonText() : ''),
    }), 'dsh-interlude: canon section');
    // Drop dsh's own openers for the character's sessions so the Canon is the first thing the model
    // reads; other sessions are untouched. (A `complete` section cannot do this per session.)
    const OURS = /^(interlude|dot|phone|qq|computer|memory):/;
    const keep = (name) => name === 'interlude:canon' || name === 'dot:rules' || name.startsWith('mcp:');
    scope.effect(() => scope.on('system-prompt/assemble', async (_assembly, c, next) => {
      const assembly = await next();
      if (!inHome(c)) return assembly;
      // A lean conversation of hers (dot.lean) sees only her own tools, so the host's sections about the others — the
      // shell, jobs, file search, subagents, workflows, MCP resources — are not hers to read either: what is left is
      // what this plugin wrote for her (her card, her rules, her phone, her QQ).
      const sess = c.agent?.session;
      let lean = false;
      try { lean = Boolean(ctx.get('dshDot')?.lean?.(sess?.id, sess?.header?.agentPreset)); } catch { lean = false; }
      const sections = assembly.sections.filter((sec) => (lean ? OURS.test(sec.name) : cfg.canonOnly ? keep(sec.name) : !cfg.trimSections.includes(sec.name)));
      // The tool list of the request is part of the assembly, and what this returns is what is sent (dsh-system-prompt):
      // a lean conversation is offered her own tools only — also the ones her agent's preset brought, which a
      // tools.restrict() does not reach. The host's two transport names stay (PTC's run_code, structured output).
      return sections.length === assembly.sections.length ? assembly : { ...assembly, sections };
    }), 'dsh-interlude: prompt trim');
    // How she talks, as the very last thing before she answers (after the history, the memory and the
    // interlude): what is read last weighs most (cf. SillyTavern's Author's Note at depth 0, Character
    // Card V2 post_history_instructions). Her conversation only: her hands do not chat.
    // It goes with whatever has just reached her (dshDot.turnNote, the last part of it), not into dsh's snapshot.
  });
  ctx.inject?.(['dshDot'], (c) => c.effect(() => (c.dshDot ?? ctx.get('dshDot'))?.turnNote?.({
    name: 'interlude:voice', order: 990,
    text: ({ agent }) => (!cfg.voice || !inHome({ agent }) || dshDot()?.retired?.(agent?.session?.id) ? '' : voiceOf(canon)),
  }) ?? (() => {}), 'dsh-interlude: how she talks, last'));

  // 4b. Her own hands on the ledger: in her conversation, when he reacts to something she did on her own.
  const doingsLine = (d) => `#${d.id} ${new Date(d.at).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })} ${d.kind} ${d.app ? `${d.app} ${d.action} ` : ''}${d.what} → ${d.status}${d.result ? `：${clip(d.result, 80)}` : ''}${d.cost ? ` · ${tokensOf(d.cost)} token${yuanText(d.cost.yuan) ? ` ≈ ${yuanText(d.cost.yuan)}` : ''}` : ''}${(d.feedback ?? []).map((f) => ` ｜${f.from === 'owner' ? '他' : '我'}：${f.text}`).join('')}`;

  // 5. /interlude
  ctx.inject(['commands'], (scope) => {
    scope.effect(() => scope.commands.register({
      name: 'interlude',
      description: 'Her persona and her own doings: status; "preset <share code>" imports a Canon from the preset hub, "canon" shows it, "doings" lists what she did on her own and what it cost, "feedback [#id] <text>" tells her what you think of one, "free" gives her some time of her own now',
      input: { hint: '[preset <code> | canon | doings | feedback [#id] <text> | free]' },
      handler: async ({ rawInput }) => {
        const arg = String(rawInput ?? '').trim();
        let result = '';
        if (/^preset\s+\S+/.test(arg)) {
          try {
            await takePreset(arg.split(/\s+/)[1]);
            result = `\nimported: ${canon.source.title} by @${canon.source.author} (${canon.source.license}) → ${files.canon}`;
          } catch (error) { result = `\nimport failed: ${error.message}`; }
        } else if (arg === 'free') {
          const r = await own.freeTime('command');
          result = r.ok ? `\nher own time is queued (budget ${r.budget} tokens)` : `\nnot queued: ${r.skipped}`;
        } else if (arg === 'doings') {
          result = `\n${doings.all().slice(-15).map(doingsLine).join('\n') || '(nothing yet)'}`;
        } else if (/^feedback\s+\S/.test(arg)) {
          const m = /^feedback\s+(?:#(\S+)(?:\s+|$))?([\s\S]*)$/.exec(arg);
          const d = m && m[2].trim() ? doings.feedback(m[1] ?? '', m[2], 'owner') : null;
          if (d) audit('feedback', { id: d.id, from: 'owner', via: 'command' });
          result = d ? `\nnoted on #${d.id}: ${d.what}` : m && !m[2].trim() ? '\nwhat should she hear? /interlude feedback [#id] <text>' : `\nno such doing${m?.[1] ? ` #${m[1]}` : ''}`;
        } else if (arg === 'canon') {
          result = `\n${canonText() || '(no canon: /interlude preset <share code>, or set config.canon)'}`;
        }
        rollDay();
        const lines = [
          `home: ${home} · scope: ${cfg.scope}`,
          `canon: ${canon ? `${canon.storyDefaults.characterName}${canon.source?.title ? ` ← ${canon.source.title} (@${canon.source.author}, ${canon.source.shareCode})` : ` (${canon.source?.kind ?? 'canon.json'})`}` : '(none) — /interlude preset <share code>'}`,
          `free time: ${cfg.freeTimesPerDay > 0 ? `${meta.dayFrees ?? 0}/${cfg.freeTimesPerDay} today, ${meta.dayFreeTokens ?? 0}/${cfg.freeDailyTokens} tokens${yuanText(meta.dayFreeYuan) ? ` (≈ ${yuanText(meta.dayFreeYuan)} at the official price)` : ''}, next ${nextFree() ? describeNow(new Date(nextFree())) : '- (after he speaks, or tomorrow)'}${meta.later ? ' (hers)' : ''}${dshDot()?.task ? '' : ' (needs dsh-dot)'}` : 'off'} · he spoke ${meta.hisAt ? Math.round((Date.now() - meta.hisAt) / 60000) : '-'} min ago · awake ${hours() || 'always'}`,
          `doings: ${doings.all().length} on the ledger`, `today ${meta.dayTokensIn ?? 0} in / ${meta.dayTokensOut ?? 0} out tokens`,
        ];
        return { kind: 'success', text: lines.join('\n') + result };
      },
    }), 'dsh-interlude: /interlude command');
  });

  // For the panel (dsh-dot/dot) and the page: her persona, what she did on her own, her portrait — as data.
  ctx.provide?.('dshInterlude', {
    /** Import her persona from the preset hub by share code (the dot page's setup; /interlude preset does the same). */
    async importPreset(code) {
      await takePreset(code);
      return { name: canon.storyDefaults.characterName, title: canon.source.title, author: canon.source.author, license: canon.source.license };
    },
    /** What code checks in what she says to him: the phrases of <home>/persona.checks.txt, as patterns. */
    checks() { return readChecks(home); },
    /** Her card as she reads it ('' when the home has none and the canon is rendered instead). */
    card() { return readCard(home); },
    /** Her card as the text she is made of — <home>/persona.md, or the canon rendered when there is none: what the call that writes her words gets as its whole system prompt (dot/say.js). */
    cardText() { return cardText(home, canon); },
    /** The imported persona, or null while she runs on the built-in one. */
    canon() { return canon?.source ? { name: canon.storyDefaults?.characterName, title: canon.source.title, author: canon.source.author } : null; },
    /** One line on who she is (for the QQ group scorer): name + the character profile. */
    who() { return whoOf(canon); },
    status() {
      rollDay();
      return {
        name: canon?.storyDefaults?.characterName ?? 'dot',
        today: { tokensIn: meta.dayTokensIn ?? 0, tokensOut: meta.dayTokensOut ?? 0 },
        doings: doings.view({ rounds: roundCost(), price: cfg.price, recent: 8, spent: true }),
        // tokens / dailyTokens: 折算 token, as the budget counts them; yuan: what today's own time cost at each call's price (null: not known)
        free: { today: meta.dayFrees ?? 0, perDay: cfg.freeTimesPerDay, tokens: meta.dayFreeTokens ?? 0, dailyTokens: cfg.freeDailyTokens, yuan: meta.dayFreeYuan ?? null, next: nextFree() },
        awakeHours: hours(),
      };
    },
  });

  logger.info(`interlude ready — ${dir}`);
}
