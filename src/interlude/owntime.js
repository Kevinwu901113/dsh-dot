// dsh-interlude/owntime: 自己的时间 — time of her own, in her conversation, inside a token budget.
//
// When it comes: on her clock (dshDot.onTick → tick), once a quiet of idleMinutes has followed something new — his
// last word or the start of her day — or when she said she wanted the next one (`later`). What it is: one turn of hers
// with nothing to do (freePrompt: her own folder listed, her notes, what she did on her own), posted as a thing of
// hers (dshDot.task). What it may spend: freeTokenCap a stretch and freeDailyTokens a day, in 折算 token (src/price.js)
// — told to wrap up past 80%, stopped at 100%; typing in a social app asks him first. What it did goes on the ledger
// of her own doings (doings.js).
// Its state is <home>/interlude/meta.json (when he last spoke, what was used of the day, a `later` she left), kept
// across a restart. createOwnTime returns what core.js wires in, in the order it always was.
import { mkdirSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { readJson, writeJson } from '../fsstore.js';
import { deny } from '../refusals.js';
import { PHONE_TOOL_PREFIX, PHONE_TYPE_TOOL } from '../tool-prefixes.js';
import { typesText } from '../phone/phone.js';
import { KNOWN_APPS, SOCIAL_PACKAGES } from '../phone/apps.js';
import { prompt } from '../prompts.js';
import { describeNow, stamp } from '../clock.js';
import { inHours, lastStart, msLeftInHours } from '../hours.js';
import { addYuan, charge, routeFor } from '../price.js';
import { tokensOf } from './doings.js';

/** Source of the message that opens her own time. */
export const FREE_SOURCE = Object.freeze({ kind: 'dsh-interlude', form: 'free' });
const dayOf = (d = new Date()) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;

/** Her own folder as a short listing (relative paths, size, day), at most `max` entries. */
export function listPlace(root, { max = 60, depth = 3 } = {}) {
  const out = [];
  const walk = (dir, rel, d) => {
    let names = [];
    try { names = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)); } catch (error) { void error; return; }
    for (const e of names) {
      if (out.length >= max) return;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) { out.push(`${r}/`); if (d < depth) walk(join(dir, e.name), r, d + 1); continue; }
      try { const st = statSync(join(dir, e.name)); const t = new Date(st.mtimeMs); out.push(`${r} · ${st.size} B · ${t.getMonth() + 1}-${t.getDate()}`); } catch (error) { void error; }
    }
  };
  walk(root, '', 1);
  return out;
}

/** The message that opens her own time. */
export function freePrompt({ budget, left, place, listing = [], context = {} }, now = Date.now()) {
  return prompt('interlude.free', {
    stamp: stamp(now, now), budget, left, place,
    listing: listing.length ? listing.map((l) => `- ${l}`).join('\n') : '（空的）',
    context: JSON.stringify(context, null, 1),
  });
}

/**
 * @param deps { ctx, cfg, home, file (meta.json), doings, audit, dshDot() (the dshDot service or undefined), hours() (her usual hours) }
 * → { meta, rollDay, roundCost, heSpoke, freeTime, nextFree, onUsage (session/event), typing (tools/pre-execute), tick, registerLater(tools) }
 */
export function createOwnTime({ ctx, cfg, home, file, doings, audit, dshDot, hours }) {
  const herPlace = join(home, 'her');
  mkdirSync(herPlace, { recursive: true });
  // Today's model calls of this component as a cost record (dayTokensIn counts the cached reads too). Nothing has counted
  // into these since its own calls went in 0.24: they read 0, in the view of her doings and on /interlude.
  const roundCost = () => ({ in: Math.max(0, (meta.dayTokensIn ?? 0) - (meta.dayTokensCached ?? 0)), cached: meta.dayTokensCached ?? 0, out: meta.dayTokensOut ?? 0 });
  // A file that cannot be read is copied aside before anything is written over it (fsstore.js).
  const meta = { day: dayOf(), ...readJson(file, {}).value };
  const rollDay = () => { if (meta.day !== dayOf()) { meta.day = dayOf(); meta.dayTokensIn = 0; meta.dayTokensCached = 0; meta.dayTokensOut = 0; meta.dayFreeTokens = 0; meta.dayFreeYuan = 0; meta.dayFrees = 0; } };
  const saveMeta = () => { try { writeJson(file, meta); } catch (error) { void error; } };
  /** He spoke (over QQ or at her window): the quiet her own time waits for starts from here. */
  const heSpoke = () => { meta.hisAt = Date.now(); saveMeta(); };

  /** A task queued now expires when her active hours end (or at dot's own TTL, whichever is first). */
  const ttlInHours = () => { const left = msLeftInHours(hours()); return Number.isFinite(left) ? Math.max(60000, Math.min(left, dshDot()?.taskTtlMs ?? 1800000)) : undefined; };
  /** A task of her own came back: settled in the ledger. */
  const remember = (kind, r, doing = '') => {
    if (doing) doings.settle(doing, { status: r.status, result: r.report, usage: r.cost, doneAt: r.doneAt });
    audit('task-returned', { kind, status: r.status });
  };

  // When it comes is her clock's (dshDot.onTick, tick below); what it is, is here.
  // The stretch of her own time going on ({ cost, budget, warned, stopped, origin }), or null. Which turns and which of
  // her hands' sessions are its work is dot's to say (dshDot.ownTime): not the session id — his words come into the
  // same conversation while her own time waits on her hands, and are not her own time's to count or to stop.
  let current = null;
  let freeQueued = false; // one free time at a time, from queued to done
  const freeLeft = () => Math.max(0, cfg.freeDailyTokens - (meta.dayFreeTokens ?? 0));
  // phase: what brought it — 'quiet' (he went quiet, or her day began), 'later' (she said so), 'command' (/interlude free).
  async function freeTime(phase = 'free') {
    rollDay();
    const held = (why) => { audit('free-held', { phase, why }); return { skipped: why }; };
    if (!dshDot()?.task) return held('needs dot (dsh-dot)');
    if (current || freeQueued) return held('already running');
    if (freeLeft() < Math.min(cfg.freeTokenCap, 20000)) return held('daily budget used');
    if (phase !== 'command' && (meta.dayFrees ?? 0) >= cfg.freeTimesPerDay) return held('daily count used');
    const budget = Math.min(cfg.freeTokenCap, freeLeft());
    const mem = ctx.get('dotMemory');
    const context = {
      now: describeNow(new Date()),
      yourNotes: mem?.herLife?.() ?? [],
      yourDoings: doings.view({ rounds: roundCost(), price: cfg.price, recent: 10 }),
    };
    let doing = '', f = null;
    const text = freePrompt({ budget, left: freeLeft(), place: herPlace, listing: listPlace(herPlace), context });
    const r = dshDot().task({
      kind: 'free', key: `free|${dayOf()}|${meta.dayFrees ?? 0}`, text, source: FREE_SOURCE, ttlMs: ttlInHours(),
      // Counted when it begins: a stretch that lapses in the queue or is dropped for room is not one of the day's.
      onStart: () => { f = { cost: 0, budget, warned: false, stopped: false, origin: phase }; current = f; meta.dayFrees = (meta.dayFrees ?? 0) + 1; saveMeta(); },
      onDone: (res) => {
        freeQueued = false;
        if (current === f) current = null;
        const status = f?.stopped ? 'stopped' : res.status;
        remember('free', { ...res, status }, doing);
        audit('free-done', { status, tokens: res.cost ? tokensOf(res.cost) : 0 });
      },
    });
    if (r === 'refreshed') return held('already queued');
    freeQueued = true;
    doing = doings.add({ kind: 'free', what: '自己的时间' });
    audit('free-queued', { phase, budget });
    return { ok: true, budget };
  }
  // What her own time costs, step by step: told to wrap up past 80% of its budget, stopped at 100%.
  // Counted in 折算 token (src/price.js, the same count as a thing's cost on the book): a cached re-read of the context
  // weighs what it costs (0.02 of a new input token on deepseek-flash, an output token 4), or every step would spend
  // the whole context again and the budget would buy three steps. The yuan, at the hour's price, is kept beside it.
  const freeCharge = (session, u) => charge(u, { route: routeFor(ctx, session?.id) });
  const agentOf = async (id) => {
    const a = ctx.get('agents')?.get?.(id);
    if (a) return a;
    try { const found = await ctx.get('sessionController')?.resolveAgent(id); return found && !('error' in found) ? found.agent : null; } catch (error) { void error; return null; }
  };
  // What her own time's work is: its turns in her conversation and her hands' steps on the things it gave (dshDot.ownTime).
  const freeOf = (id, cwd) => (current && id && dshDot()?.ownTime?.(id, cwd) ? current : null);
  // Her conversation, when the turn running in it is her own time's: what is stopped or told when the budget runs out.
  const ownConversation = () => { const id = dshDot()?.ownTimeSession?.() || ''; return id && dshDot()?.ownTime?.(id) ? id : ''; };
  /** session/event: a step of its work, charged; past the budget the turn is stopped, past 80% she is told. */
  const onUsage = (session, event) => {
    if (event?.type !== 'assistant/message' || !event.data?.usage) return;
    const f = freeOf(session?.id, session?.header?.cwd);
    if (!f) return;
    const spent = freeCharge(session, event.data.usage), step = Math.round(spent.units);
    f.cost += step; meta.dayFreeTokens = (meta.dayFreeTokens ?? 0) + step; meta.dayFreeYuan = addYuan(meta.dayFreeYuan, spent.yuan); saveMeta();
    if (!f.stopped && f.cost >= f.budget) {
      f.stopped = true; // from here the gate refuses every tool of its work, whether or not the cancel lands
      void (async () => {
        const id = ownConversation(); // not a turn of his that came in meanwhile: that one is left alone
        if (!id) { audit('free-stopped', { cost: f.cost, cancelled: false }); return; }
        const agent = await agentOf(id);
        try { if (typeof agent?.cancel === 'function') { agent.cancel({ kind: 'hook', reason: 'dsh-interlude: free time budget' }, { keepInbox: true }); audit('free-stopped', { session: id, cost: f.cost }); return; } } catch (error) { void error; }
        audit('free-stop-refused-tools', { session: id, cost: f.cost });
      })();
      return;
    }
    if (!f.warned && f.cost >= 0.8 * f.budget) {
      f.warned = true;
      void (async () => {
        const id = ownConversation();
        if (!id || current !== f || f.stopped) return; // over by now, or a turn of his is running: no message to it
        const agent = await agentOf(id);
        const m = createUserMessage({ content: [{ type: 'text', text: prompt('interlude.free.budget', { stamp: stamp(), used: f.cost, budget: f.budget }) }], source: FREE_SOURCE });
        try {
          if (typeof agent?.steer === 'function') agent.steer(m);
          else if (typeof agent?.send === 'function') agent.send(m, 'next-step', true);
          else { audit('free-warn-unavailable', { session: id }); return; }
          audit('free-warned', { session: id, cost: f.cost });
        } catch (error) { void error; }
      })();
    }
  };
  /** tools/pre-execute: in her own time, typing in a social app asks him first; past the budget every tool is refused. */
  const typing = async (exec, next) => {
    const sessionId = exec.agent?.session?.id;
    // Her own time runs in her conversation; her hands (dsh-dot/hands) do the typing, so the rule about typing looks at them too.
    const f = freeOf(sessionId, exec.agent?.session?.header?.cwd);
    if (!f) return next();
    if (f.stopped) return deny(prompt('interlude.free.over'));
    const tool = exec.name === PHONE_TYPE_TOOL ? exec.name : exec.name.startsWith(PHONE_TOOL_PREFIX) ? exec.name.slice(PHONE_TOOL_PREFIX.length) : '';
    const input = exec.input ?? exec.args ?? exec.arguments;
    if (tool && typesText(tool, input)) {
      const phone = ctx.get('dshPhone');
      // Which app is in front (who may drive the phone at all is dsh-dot's lock, before this).
      let pkg = '';
      try { pkg = String((await phone?.foreground?.()) ?? '').split('/')[0]; } catch (error) { void error; }
      // A batch that opens an app and types: the app it opens is where the typing lands.
      const opened = tool === 'mobile_batch_commands' ? /launch_app[\s\S]*?"(?:packageName|package|appId)"\s*:\s*"([\w.]+)"/.exec(JSON.stringify(input ?? ''))?.[1] : '';
      if (opened) pkg = opened;
      if (SOCIAL_PACKAGES.includes(pkg) || (tool === 'mobile_batch_commands' && /launch_app/.test(JSON.stringify(input ?? '')) && !opened)) {
        const r = await next();
        if (r?.kind === 'deny' || r?.kind === 'ask') return r;
        const label = Object.keys(KNOWN_APPS.labels).find((k) => KNOWN_APPS.labels[k] === pkg) ?? (pkg || '一个刚打开的 App');
        audit('free-typing-asked', { session: sessionId, app: pkg });
        return { kind: 'ask', reason: prompt('interlude.free.typing', { app: label }) };
      }
    }
    return next();
  };

  // When her own time comes, on her clock (dshDot.onTick): a quiet after something new, used once.
  // The something new is his last word or the start of her day, whichever is later (`from`); once it has been quiet
  // idleMinutes since then — with her awake, in her usual hours, nothing else going on — her own time comes, and that
  // `from` is used up (meta.ownFrom). Until he speaks again or a new day begins, the quiet brings nothing more: no
  // looking, no running on. What she does herself (a turn, a notification answered, her own time) does not put it off —
  // her sleep counts the other way (dot/sleep.js: anything of hers starts that quiet over). Besides, she may have
  // said when she wants the next one (`later`, kept in meta.later); whatever comes next uses it up. Kept across a
  // restart: neither the quiet nor what was used of it starts over.
  const fromOf = (now) => Math.max(meta.hisAt ?? 0, lastStart(hours(), new Date(now)));
  const nextFree = (now = Date.now()) => {
    if (!(cfg.freeTimesPerDay > 0)) return null;
    const quiet = fromOf(now) > (meta.ownFrom ?? 0) ? fromOf(now) + cfg.idleMinutes * 60000 : Infinity;
    const at = Math.min(quiet, meta.later?.at ?? Infinity);
    return Number.isFinite(at) ? at : null;
  };
  function tick(now = Date.now()) {
    const d = dshDot();
    if (!(cfg.freeTimesPerDay > 0) || !d?.task) return;
    // A later left on a day that has ended is gone with it.
    if (meta.later && meta.later.at < lastStart(hours(), new Date(now))) { audit('free-later-lapsed', { at: meta.later.at }); meta.later = null; saveMeta(); }
    if (!inHours(hours(), new Date(now)) || d.awake?.() === false || d.quiet?.() === false) return;
    const from = fromOf(now);
    const origin = from > (meta.ownFrom ?? 0) && now - from >= cfg.idleMinutes * 60000 ? 'quiet' : meta.later && now >= meta.later.at ? 'later' : '';
    if (!origin) return;
    if (origin === 'quiet') meta.ownFrom = from;
    meta.later = null; saveMeta();
    void freeTime(origin);
  }
  // When the next one comes is hers to say, in her own time (`later`): one a stretch (a second replaces the first), not
  // from a stretch that a later brought — so what she leaves cannot keep her going on her own; only his coming back or
  // a new day starts it again. Not past her usual hours (it would only lapse), and never sooner than idleMinutes.
  const leaveLater = (sessionId, minutes, now = Date.now()) => {
    const f = freeOf(sessionId);
    if (!f) return { status: 'not-own' };
    if (f.origin === 'later') return { status: 'used' };
    const ms = Math.max(cfg.idleMinutes, 1, Math.round(Number(minutes) || 0)) * 60000;
    if (ms > msLeftInHours(hours(), new Date(now))) return { status: 'night' };
    meta.later = { at: now + ms, left: now }; saveMeta();
    audit('free-later', { session: sessionId, minutes: Math.round(ms / 60000), replaced: Boolean(f.later) });
    f.later = meta.later.at;
    return { status: 'ok', at: meta.later.at };
  };
  /** The `later` tool, registered on `tools` (its description read when it is); → its disposer. */
  const registerLater = (tools) => tools.register({
    name: 'later',
    description: prompt('interlude.later-tool'),
    parameters: { type: 'object', properties: { minutes: { type: 'integer', description: '多少分钟以后' } }, required: ['minutes'], additionalProperties: false },
    output: { schema: { type: 'object', properties: { status: { type: 'string' } }, required: ['status'], additionalProperties: true }, render: (_a, v) => [{ type: 'text', text: v?.status === 'ok' ? prompt('interlude.later.ok', { at: stamp(v.at).slice(-5) }) : prompt(v?.status === 'used' ? 'interlude.later.used' : v?.status === 'night' ? 'interlude.later.night' : 'interlude.later.not-own') }] },
    async execute(args, exec) { return leaveLater(exec?.agent?.session?.id, args?.minutes); },
  });

  return { meta, rollDay, roundCost, heSpoke, freeTime, nextFree, onUsage, typing, tick, registerLater };
}
