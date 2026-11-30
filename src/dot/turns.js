// dsh-dot/turns: her turns as the session events tell them (taken out of core.js as it was).
// Holds: the open turns (session id → turn), what waits in a session's inbox for its next turn (upcoming), his words
// not yet taken by a turn (owed), the last failed turn, whether the plugin's drift was told, and the parts of the short
// message that goes with whatever has just reached her (turn notes).
// A turn is written here only; what happens in it elsewhere is said through spoke, opened, stopped, startedOver and busyAt.
// Whose it is, is one field, written here from what enters it and read through the predicates below: by.whose 'him'
// (his words opened it, or a thing of his woke it) · 'her' · 'schedule' (a reminder of the host's: it stays the
// schedule's); by.where — where his words in it came from, 'qq' · 'desk' (her window, an IM bot) · '' (QQ wins);
// by.form — the kind of message of ours that woke it; by.thing — the thing of his it is about. hisLines — his messages in
// it, each whole (what his words on a card are checked against), apart from by.where.
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { drift } from '../integrity.js';
import { outcomeOf } from '../llm-gate.js';
import { addSpend, charge, routeFor } from '../price.js';
import { prompt } from '../prompts.js';
import { unstamp } from '../clock.js';
import { ownerSaid } from '../said.js';
import { isImMessage } from './sessions.js';
import { TURN_NOTE_SOURCE, addressed, contentText, nowText, scheduledRule } from './text.js';

/** Tool name without its MCP server prefix (mcp__dot-vm__browser_click → browser_click). */
export const shortTool = (name) => String(name ?? '').replace(/^mcp__.+?__/, '');

/** His words are in this turn (over QQ or at her window): a yes of his can be kept, a stop is his, the voice has words of his to answer. */
/** Between two ticks of her clock (30 s) longer than this, the machine was asleep (or the process held up). */
export const HOST_ASLEEP_MS = 120000;

export const heSpoke = (t) => Boolean(t?.by.where);
/** The turn is on his business — his words are in it, or a thing of his woke it — and is not the schedule's: what comes of it is told to him, what she starts in it is his. */
export const forHim = (t) => Boolean(t) && t.by.whose !== 'schedule' && (t.by.whose === 'him' || heSpoke(t));
/** He wrote to her on QQ in this turn: he waits for her answer there. */
export const overQq = (t) => t?.by.where === 'qq';
/** He is talking to her in her own window: what she writes is on his screen there. */
export const atHisWindow = (t) => t?.by.where === 'desk';

/**
 * @param dot  the plugin's parts (core.js apply): ctx, cfg, audit, logger, im, sessions, turnState; read when used:
 *             sleep (wakeUp), ledger, consent, hands, things (thingsLines), voice (reachLine), arrive (taskTurnEnded, turnEnded), voice (turnEnded)
 * → { get, has, keys, size, onSessionEvent, disposeOwed, turnFailed, taken, owe, account, lastFailure, driftLine, watchDrift,
 *     turnNote, preStep, nowNote, scheduledNote, busyWith, inHome, doingOf, turnInfo, watchTurns, spoke, opened, stopped, startedOver, busyAt }
 */
export function createTurns(dot) {
  const { ctx, cfg, audit, logger, im, sessions, turnState } = dot;
  const turns = new Map(); // session id → { turn, by, startedAt, lastEventAt, doing, said, hisWords, tools, cost, spoke, opened, stopped, startedOver }
  const upcoming = new Map(); // session id → what its inbox holds for its next turn: { schedule (a reminder), form (of a dsh-dot / dsh-interlude message) }
  // What became of his words. Each message of his ends one of three ways: she answered, she chose not to, or it
  // failed — the turn broke, the call that writes her words failed, or no turn ever took his words. The third is told
  // to him by the plugin in its own name (never written as her), shown as failed, and said in /dot; until 11-22 it
  // did not exist: a broken turn looked like her silence on his side and like "done" on the panel.
  let owed = null;        // his words handed to her conversation and not yet taken by a turn: { session, timer }
  let lastFailure = null; // { at, session, error, lost }
  let failureTold = 0, driftTold = false;
  const driftLine = () => { const d = drift(); return d ? prompt('dot.drift', { loaded: d.loaded || '?', disk: d.disk || '?', missing: d.missing.length }).trim() : ''; };
  // The account, not the call (llm-gate.js outcomeOf: quota run out, the key or sign-in unusable): said for what it
  // is, once when it is found — whoever's call found it, his turn or her background — and for his turns after that
  // at most once per failureNoticeMs, like any failure. In the plugin's name; nothing of it goes into her conversation.
  const ACCOUNT = { quota: 'dot.account.quota', auth: 'dot.account.auth' };
  let accountHeld = ''; // the kind of the account's hold he has been told of ('' none, or it is over)
  const accountText = (kind, error, until) => prompt(ACCOUNT[kind], { error, until: until ? prompt('dot.account.until', { time: new Date(until).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }) }).trim() : '' });
  const account = (event, info) => {
    if (event === 'resumed') { accountHeld = ''; return; }
    if (event !== 'held' || !ACCOUNT[info?.kind] || accountHeld === info.kind) return;
    accountHeld = info.kind; failureTold = Date.now();
    void im.send(accountText(info.kind, `${info.message}（${info.code}）`, info.until), 'plain');
  };
  // `overflow`: her conversation no longer fit the model and she was not moved to a new one ('failed': the handoff did
  // not happen; 'again': the conversation an overflow made did not fit either) — he is told what to do about it.
  const turnFailed = (id, why, { lost = false, his = true, outcome = null, overflow = '' } = {}) => {
    const error = String(why ?? '').replace(/\s+/g, ' ').trim().slice(0, 200) || '没有说原因';
    lastFailure = { at: Date.now(), session: id, error, lost };
    audit('turn-failed', { session: id, error, lost, his, ...(outcome?.kind ? { outcome: outcome.kind } : {}), ...(overflow ? { overflow } : {}) });
    if (!his || Date.now() - failureTold < cfg.failureNoticeMs) return;
    failureTold = Date.now();
    if (ACCOUNT[outcome?.kind]) { accountHeld = outcome.kind; void im.send(accountText(outcome.kind, `${outcome.message}（${outcome.code}）`, outcome.retryAfterMs ? Date.now() + outcome.retryAfterMs : 0), 'plain'); return; }
    void im.send(prompt(overflow === 'again' ? 'dot.turn-overflow.again' : overflow ? 'dot.turn-overflow' : lost ? 'dot.turn-lost' : 'dot.turn-failed', { error, hint: driftLine() }), 'plain');
  };
  const taken = (id) => { if (owed?.session === id) { clearTimeout(owed.timer); owed = null; } };
  const owe = (id) => {
    if (!(cfg.ownerLostMs > 0)) return;
    clearTimeout(owed?.timer);
    const mine = { session: id, timer: null };
    const check = () => {
      if (owed !== mine) return;
      // A turn of hers is running: his words are read at its next step, or by the turn after it.
      if (turns.has(id)) { mine.timer = setTimeout(check, cfg.ownerLostMs); mine.timer.unref?.(); return; }
      owed = null;
      turnFailed(id, '她的对话没有接到这句话', { lost: true });
    };
    mine.timer = setTimeout(check, cfg.ownerLostMs); mine.timer.unref?.();
    owed = mine;
  };
  const disposeOwed = () => clearTimeout(owed?.timer);
  // The plugin's files replaced under the running dsh (integrity.js): said once, before he finds out by her going quiet.
  const watchDrift = () => { if (driftTold) return; const line = driftLine(); if (!line) return; driftTold = true; audit('plugin-drift', drift() ?? {}); void im.send(`⚠️ dot：${line}`, 'plain'); };

  const onSessionEvent = (session, event) => {
    const id = session?.id;
    const cwd = session?.header?.cwd;
    if (!id || !event) return;
    if (sessions.wantIm && event.type === 'agent/inbox/spliced' && (event.data?.inserted ?? []).some(isImMessage)) sessions.imSessions.add(id);
    if (sessions.wantIm && event.type === 'user/message' && isImMessage(event.data)) sessions.imSessions.add(id);
    if (!sessions.isDotSession(id, cwd)) return;
    const open = turns.get(id);
    if (open) {
      open.lastEventAt = Date.now();
      if (event.type === 'tool/call') { open.doing = shortTool(event.data?.name); open.tools = (open.tools ?? 0) + 1; }
      // A tool's result is in: what she waits on now is the model's next step (11-27: a stall named "read" was the
      // machine asleep after a read had long finished).
      if (event.type === 'tool/result') open.doing = `等模型的下一步（上一步：${shortTool(event.data?.name) || open.doing || '工具'}）`;
      if (event.type === 'assistant/message' && !event.data?.interrupted) { const said = contentText(event.data?.message?.content).trim(); if (said) open.said = said; }
    }
    if (event.type === 'turn/end' && !sessions.retired(id)) sessions.setLast(id);
    if ((event.type === 'turn/start' || event.type === 'turn/end') && id === sessions.last()) dot.sleep.wakeUp('turn'); // a turn of her conversation: she is up (or stays up)
    // A reminder enters the inbox before its turn starts, and the prompt is assembled at turn
    // start, before the user/message event: note it here so the turn knows from its first step.
    if (event.type === 'agent/inbox/spliced') {
      if ((event.data?.inserted ?? []).some((m) => m?.source?.kind === 'user' && addressed(m.source) === 'qq')) taken(id); // his words are in her inbox's turn
      const next = upcoming.get(id) ?? {}, from = (event.data?.inserted ?? []).find((m) => ['dsh-dot', 'dsh-interlude'].includes(m?.source?.kind));
      upcoming.set(id, { schedule: next.schedule || (event.data?.inserted ?? []).some((m) => m?.source?.kind === 'schedule'), form: from ? from.source.form : next.form });
      return;
    }
    if (event.type === 'turn/start') {
      const next = upcoming.get(id) ?? {};
      upcoming.delete(id);
      const t = { turn: event.data?.turn, by: { whose: next.schedule ? 'schedule' : 'her', where: '', form: next.form, thing: undefined }, startedAt: Date.now(), lastEventAt: Date.now(), spoke: false, opened: [], stopped: [], startedOver: false };
      turns.set(id, t);
      // An end that is back in front of her and he has not heard: this is the turn that has it first — its own turn,
      // whoever opened it (the result, or words of his that came just before). Written at the start, so that a turn
      // that breaks off before she speaks has still been that turn (voice.js planFor: ofThisTurn).
      for (const e of dot.ledger?.owed() ?? []) if (e.state === 'ended' && e.back && !e.met) dot.ledger.note(e.id, { met: t.startedAt });
      dot.arrive.turnStarted(id, t); // what waits in its inbox is this turn's
      return;
    }
    const t = turns.get(id);
    if (!t) return;
    if (event.type === 'user/message' && event.data?.source?.kind === 'schedule') { t.by.whose = 'schedule'; return; }
    // His words: over his QQ, or typed into her conversation's own window, where her answer is on his screen. Only her
    // conversation (or the one being made for her) gets here; words typed into one she has left do not count.
    const at = event.type === 'user/message' ? addressed(event.data?.source) : '';
    if (at === 'qq' || (at === 'desk' && !sessions.retired(id))) {
      if (at === 'qq' || !t.by.where) t.by.where = at;
      const user = event.data?.source?.kind === 'user';
      if (at === 'qq' && user) taken(id);
      const words = user ? ownerSaid(unstamp(contentText(event.data?.content))).trim() : '';
      if (user && t.by.whose === 'her' && !t.by.form && !t.tools) { // a turn his own words opened
        t.by.whose = 'him';
        if (at === 'qq' && words) t.said = [t.said, words].filter(Boolean).join(' ').slice(0, 120);
      }
      // His own words of this turn, as he typed them (t.said goes on to hold what she last wrote): what a yes of his is kept with.
      if (words) t.hisWords = [t.hisWords, words].filter(Boolean).join(' ').slice(-200);
      // …and each message of his whole, apart (hisWords is joined and cut): what she may keep of his words on a card is checked against these.
      if (words) (t.hisLines ??= []).push({ text: words, channel: at, at: Date.now() });
      if (at === 'qq') return;
    }
    const ended = event.type === 'turn/end' && (event.data?.turn === undefined || event.data.turn === t.turn);
    // What woke this turn besides him (a notification, her own time) and what the turn cost: a task of hers that ran
    // in it (dshDot.task) gets its result and its cost back when the turn ends.
    if (event.type === 'user/message' && ['dsh-dot', 'dsh-interlude'].includes(event.data?.source?.kind) && event.data.source.form !== 'turn-note') t.by.form ??= event.data.source.form;
    // Her hands came back on something of his (or an answer it waited for): the turn is on his business (a thing she
    // starts from it is his too), unless it is the schedule's.
    if (event.type === 'user/message' && event.data?.source?.kind === 'dsh-dot' && event.data.source.for === 'him') { if (t.by.whose !== 'schedule') t.by.whose = 'him'; if (event.data.source.thing) t.by.thing = event.data.source.thing; }
    if (event.type === 'assistant/message') {
      const u = event.data?.usage;
      if (u) { t.cost ??= { in: 0, cached: 0, out: 0 }; addSpend(t.cost, u, charge(u, { route: routeFor(ctx, id) })); }
    }
    // The turn broke (the model call failed, a prompt could not be put together): not her silence. Nothing is written
    // in her name about a turn that did not happen; he is told by the plugin when the turn was his.
    const broke = ended && event.data?.reason?.kind === 'error';
    if (broke) {
      const lost = owed?.session === id && !overQq(t);
      taken(id);
      const error = event.data.reason.error?.message ?? event.data.reason.message, outcome = outcomeOf(event.data.reason), his = lost || forHim(t);
      // Her conversation no longer fits the model: dsh-dot/memory hands her over, and what this turn was given arrives
      // again in the new conversation (arrive.js overflowed) — he is told only if that does not come. His words typed
      // at her window did not come by arrive(): told as before.
      if (outcome.kind !== 'context' || atHisWindow(t) || !dot.arrive.overflowed(id, t, { error, lost, his, outcome })) turnFailed(id, error, { lost, his, outcome });
    }
    // A question of hers to him is waiting until his next words have been read: the turn they open either keeps his
    // yes (his_ok) or does not — said no, said something else — and after it the question is not waiting any more
    // (11-23: a yes was matched to yesterday's text message he had called off).
    if (ended && heSpoke(t) && !broke) {
      for (const e of dot.ledger.recent(10)) if (e.outcome === 'stuck' && e.ask?.for === 'him' && !e.askSettled && (e.told ?? e.endedAt ?? 0) < t.startedAt) dot.ledger.note(e.id, { askSettled: Date.now() });
      dot.consent.settle(t.startedAt);
    }
    if (ended) {
      turns.delete(id); // every turn, scheduled or not: `turns` is also "is she busy right now"
      // A thing of her own (her own time) lasts as long as her hands are still on it (arrive.js taskTurnEnded).
      dot.arrive.taskTurnEnded(id, t);
      // What waited for this turn goes in once it has settled, so the followup starts a fresh turn (arrive.js).
      dot.arrive.turnEnded(id, t);
    }
    // A turn on his business that ends is answered by the voice (voice.js turnEnded).
    if (ended && forHim(t)) dot.voice.turnEnded(id, t, event, broke);
  };

  // What goes with whatever has just reached her, said once per arrival: the time, what recall found for these words,
  // how she talks. dsh keeps one "runtime context" snapshot and appends the WHOLE of it again whenever any part of
  // it changes (agent-loop RuntimeContextProjection: older copies stay in the history, so the cached prefix holds).
  // Her clock changed every turn and "N 秒了" every step, so her notes — which had not changed — were appended with
  // them each time: in one conversation of hers 103 copies, 85% of all its text (11-20). The snapshot now holds only
  // what stays the same between consolidations (dot:memory, dot:setup); what belongs to this arrival is a short
  // message of ours after it, the way dsh's own time-context does it (agent/pre-step). Replay, 49 real turns + one
  // line of his: with nothing at the end she went off to operate her phone on "在干嘛" (1/6 answered); with this
  // short tail 5/6, as with the full snapshot (6/6) — the reminder of how she talks is what did the work, and it
  // has to be the last thing she reads.
  const turnNotes = [];
  const turnNote = (note) => { turnNotes.push(note); return () => { const i = turnNotes.indexOf(note); if (i >= 0) turnNotes.splice(i, 1); }; };
  const preStep = async ({ agent, messages, signal }, next) => {
    const decision = await next();
    const s = agent?.session, id = s?.id;
    if (!decision || decision.kind === 'reject' || signal?.aborted || !id || !messages?.length) return decision;
    if (!sessions.isDotSession(id, s.header?.cwd) || sessions.retired(id) || dot.hands?.isHands(id, s.header?.cwd)) return decision;
    const parts = [];
    for (const n of [...turnNotes].sort((a, b) => a.order - b.order)) {
      try { const t = String(await n.text({ agent, messages }) ?? '').trim(); if (t) parts.push(t); } catch (err) { logger.debug?.(`turn note ${n.name}: ${err.message}`); }
    }
    if (!parts.length) return decision;
    return { ...decision, messages: [...decision.messages, createUserMessage({ content: [{ type: 'text', text: `<system-reminder>\n${parts.join('\n\n')}\n</system-reminder>` }], source: TURN_NOTE_SOURCE })] };
  };
  // Her clock: "since the last message" counts from the last line said before this turn began (turn note dot:now).
  const nowNote = ({ agent }) => {
    const id = agent.session.id, started = turns.get(id)?.startedAt ?? Date.now();
    return [nowText(Date.now(), ctx.get('dotMemory')?.lastSaidAt?.(started) ?? 0), id === sessions.last() ? dot.voice.reachLine() : '', id === sessions.last() ? dot.things.thingsLines() : ''].filter(Boolean).join('\n');
  };
  const scheduledNote = ({ agent, messages }) => (turns.get(agent.session.id)?.by.whose === 'schedule' || messages.some((m) => m?.source?.kind === 'schedule') ? scheduledRule() : '');

  /** What she is busy with right now (an interlude task records it when it has to wait). */
  const busyWith = () => (turns.has(sessions.last()) ? prompt('dot.busy.chat') : '');
  // Working rules are a system-prompt section for sessions in <home> (static per session, so the
  // cached prefix holds). The silence rule is additionally put in front of the model on the turn a
  // schedule wakes, as a dynamic context; only those turns get it.
  const inHome = (c) => { const s = c.agent?.session; return sessions.isDotSession(s?.id, s?.header?.cwd) || turns.has(s?.id); };

  // Turn watchdog: a turn of hers with no session event for turnStallMs is stalled (audited once).
  // Her conversation is never cancelled: he is told once per turn.
  const doingOf = (t) => t.doing || (t.said ? t.said.replace(/\s+/g, ' ').slice(0, 60) : '') || '（不清楚）';
  const turnInfo = (id, now = Date.now()) => {
    const t = turns.get(id);
    if (!t) return null;
    return { session: id, retired: sessions.retired(id), conversation: id === sessions.last(), startedAt: t.startedAt, lastEventAt: t.lastEventAt, doing: doingOf(t), ...turnState(t, { now, turnStallMs: cfg.turnStallMs }) };
  };
  // The machine asleep is not a turn stalled (11-27: five of seven "stalls" were the Mac asleep, to the second; on
  // waking the turn was done in seconds). The clock ticks every 30 s: a gap far longer than that between two ticks is
  // time the process did not run, and it is taken off every open turn's quiet — kept as one line of record.
  let lastWatch = 0;
  const watchTurns = (now = Date.now()) => {
    const gap = lastWatch ? now - lastWatch : 0;
    lastWatch = now;
    if (gap > HOST_ASLEEP_MS) {
      audit('host-slept', { ms: gap, turns: turns.size });
      for (const t of turns.values()) t.lastEventAt = Math.min(now, (t.lastEventAt ?? t.startedAt) + gap);
    }
    if (!(cfg.turnStallMs > 0)) return;
    for (const [id, t] of [...turns]) {
      const idle = now - (t.lastEventAt ?? t.startedAt);
      if (idle < cfg.turnStallMs) continue;
      if (!t.stallAudited) { t.stallAudited = true; audit('turn-stalled', { session: id, retired: sessions.retired(id), idleMs: idle, doing: doingOf(t) }); }
      if (id !== sessions.last() || t.ownerTold) continue;
      t.ownerTold = true;
      void im.send(`⏳ dot: 她这一轮 ${Math.round(idle / 60000)} 分钟没动静了（最后在做：${doingOf(t)}）。没替她取消；要停就在 DeepSeek Harness 里点停止。`, 'plain');
    }
  };

  /**
   * His words in the open turn of `id`, each checked to be his: [{ text, channel, messageId?, place?, at }] — what he said
   * to her (QQ, her window) and what he said in a group from his own number (arrive.js). Nothing else counts as his.
   */
  const hisLines = (id) => { const t = turns.get(id); return t ? [...(t.hisLines ?? []), ...(dot.arrive?.hisGroupLines?.(t) ?? [])] : []; };

  return {
    /** The open turn of a session (the object itself, to read), or undefined. */
    get: (id) => turns.get(id),
    has: (id) => turns.has(id),
    keys: () => turns.keys(),
    get size() { return turns.size; },
    onSessionEvent, disposeOwed, turnFailed, taken, owe, account, hisLines,
    lastFailure: () => lastFailure,
    driftLine, watchDrift, turnNote, preStep, nowNote, scheduledNote, busyWith, inHome, doingOf, turnInfo, watchTurns,
    // What happened in a turn, said by the part it happened in (a turn that is not there takes nothing):
    spoke: (t) => { if (t) t.spoke = true; },                   // something of hers reached him in it
    opened: (t, id) => { if (t && id) t.opened.push(id); },     // she gave her hands a thing in it
    stopped: (t, ids) => { if (t) { t.stopped.push(...ids); t.opened = t.opened.filter((id) => !ids.includes(id)); } }, // and no longer one it opened    // she stopped what was in her hands in it
    startedOver: (t) => { if (t) t.startedOver = true; },       // cancelled to start over with his new words: nothing of its own is said
    busyAt: (t, device) => { if (!t) return 0; t.busy ??= {}; return (t.busy[device] = (t.busy[device] ?? 0) + 1); }, // she gave a thing to a place that is held: how often in it, for that place
  };
}
