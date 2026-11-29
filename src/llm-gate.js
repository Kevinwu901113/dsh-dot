// One gate in front of every model request in this dsh, so her life in the background does not use
// up the requests-per-minute budget the owner's conversation needs (users hit
// `429 rate_limit_rpm_exceeded` in a normal chat). Built on dsh-llm's `llm/stream` waterfall, which
// every model call goes through — the agent loop's steps and direct `ctx.llm.stream(...)` alike.
// After LangChain's InMemoryRateLimiter (a bucket in front of model calls), LiteLLM's request
// priorities and cooldowns, promptfoo's scheduler (AIMD per provider, honour retry-after) and the
// OpenAI SDKs' backoff with jitter — at the scale of one person's desktop: no dependency, process memory only.
//
// Which requests are ours in the background (only these are ever paced; anything unknown is foreground):
//
//   request                                        where                         class
//   ─────────────────────────────────────────────  ────────────────────────────  ──────────
//   memory consolidation, diary, fact lines          memory/memory.js complete()   background
//   QQ group scoring (groupPolicy 'score')          qq/qq.js (marked)             background
//   know-how reflection after a thing (howto)       dot/hands-wiring.js reflectOnce()  background
//   the nightly check of her notes (nightcheck)     dot/hands-wiring.js (marked)  background
//   a kept request sent again (/dot replay)         dot/replay.js (marked)        background
//   her hands on her own business (her own time):   dot/core.js backgroundSessions background
//     a thing for him is foreground
//   her conversation: his words, QQ and app         —                             foreground
//     notifications, her own time
//   anything else (other plugins, sessions we do   —                             foreground
//     not know, compaction, titles)
//
// What the gate does, per provider (a limit on one provider never slows another):
//   - counts every request started in the last 60 s (both classes);
//   - a background request starts only when the window holds fewer than `backgroundRpm` requests,
//     at least 60 s / cap after the previous background one (bucket refill: no bursts), one at a
//     time, and not while a foreground request is in flight (one open for 10 min is taken as
//     abandoned) or within `foregroundQuietSeconds` after one ended (the owner's turn has several steps);
//   - a RATE_LIMIT finish (any class) starts a cooldown for background requests — at least the 60 s
//     60 s after the latest refusal, doubling with jitter when a fresh window is refused again
//     (≤ 10 min), or the provider's retry-after — and halves the background cap (≥ 1) once per
//     incident (refusals within 60 s of the counted one, e.g. dsh's retries, are the same incident);
//     after 3 min without a 429 the cap grows back by 1 a minute (AIMD);
//   - a background request never waits longer than `maxBackgroundWaitSeconds` (≤ 270 s, below dot's
//     turnStallMs, so a step of her hands waiting here is never taken for a stalled turn), and stops waiting at once
//     when its signal aborts (the adapter then ends it with dsh's own aborted finish);
//   - `holdRetries`: see holdFor() — the one case a foreground request is touched;
//   - the account run out (quota) or unusable (auth), by any request's finish: background requests are not sent at all
//     (each is ended at once with that failure, `held` on it) until a foreground request on the provider succeeds, or
//     the provider's retry-after has passed (the next one is then let through to try); whoever listens (onAccount)
//     is told when it starts and ends;
//   - nothing in here may break a model call: any error in the bookkeeping lets the request through.
import { createHash } from 'node:crypto';
import { sectionOf } from './settings.js';

export const defaults = {
  backgroundRpm: 20,          // see DEFAULT_RPM_WHY; 0 = no pacing at all (the gate only counts)
  foregroundQuietSeconds: 15, // background waits this long after her conversation's last request ended
  maxBackgroundWaitSeconds: 180, // a background request never waits longer; capped at MAX_WAIT_CAP_SECONDS
  holdRetries: true,          // hold dsh's fast retry of a rate-limited request until the window has room
  retryHoldMaxSeconds: 30,    // …but never longer than this
  workEffort: 'high',         // reasoning effort of her background work (see workEffort() below); '' = whatever dsh's model selector says
};
// Why 20: one background request every 3 s at most. The measured burst (one "like a post" act) was
// dozens of requests in under a minute; 20 leaves most of a typical entry-tier RPM limit (tens per
// minute) to the owner, while her hands on one thing, whose steps already take seconds each (tools,
// the phone), barely slow down. Below that, AIMD halves the cap on the first 429 anyway.

const WINDOW_MS = 60000;
const RETRY_WINDOW_MS = 12000;   // dsh's retry waits ≤ 10 s (+10% jitter) after a failure: a start this soon is a retry
const COOLDOWN_MAX_MS = 600000;
const RECOVER_AFTER_MS = 180000; // no 429 for this long: the cap grows again, repeated-hit count resets
const RAISE_EVERY_MS = 60000;
const FG_STALE_MS = 600000;      // a foreground request "in flight" this long is taken as abandoned (never iterated / dropped)
// dot's turnStallMs is 300 s: a background agent step held longer would make her hands' turn look stalled.
export const MAX_WAIT_CAP_SECONDS = 270;
const JITTER = 0.25;

// Hand-built requests the plugin makes for background work. A WeakSet of the options objects:
// the waterfall hands every listener the very object passed to ctx.llm.stream.
const BACKGROUND = new WeakSet();
/** Mark one hand-built request as background work; returns the same options object. */
export function background(options) {
  try { if (options && typeof options === 'object') BACKGROUND.add(options); } catch { /* never in the way */ }
  return options;
}

const num = (v, d, min = 0) => (Number.isFinite(Number(v)) && Number(v) >= min ? Number(v) : d);
function normalize(c = {}) {
  return {
    backgroundRpm: Math.floor(num(c.backgroundRpm, defaults.backgroundRpm)),
    quietMs: num(c.foregroundQuietSeconds, defaults.foregroundQuietSeconds) * 1000,
    maxWaitMs: Math.min(MAX_WAIT_CAP_SECONDS, num(c.maxBackgroundWaitSeconds, defaults.maxBackgroundWaitSeconds)) * 1000,
    holdRetries: c.holdRetries === undefined ? defaults.holdRetries : c.holdRetries !== false,
    retryHoldMaxMs: num(c.retryHoldMaxSeconds, defaults.retryHoldMaxSeconds) * 1000,
    workEffort: typeof c.workEffort === 'string' ? c.workEffort.trim() : defaults.workEffort,
  };
}

// ── the reasoning effort of her background work ──
// dsh has one model selector: changing the effort in any conversation also becomes the default every
// hand-built request reads (currentSelection). Turning thinking off for a chat that should sound like a
// person therefore turned it off for memory consolidation and the howto reflection as well — the work
// where it matters. So background work has its own setting (`llm.workEffort`), and the selector is left
// to mean what he set it for: the conversation in front of him.
//
//   hand-built requests (memory, howto reflection): the caller asks here;
//   QQ group scoring (one digit out): always 'off';
//   her conversation, her hands, and everything that is not ours: untouched.
//
// An effort the model does not offer is never sent (the host rejects the request before any provider
// I/O): the host is asked once per model, and when it says no — or cannot be asked — the selector's
// own value is used, as before.
const effortOk = new Map(); // provider \0 model \0 effort → true | false
/**
 * The effort for one background request on `route` ({ provider, model, reasoningEffort? }: the selection
 * or request config it would otherwise use). `want` overrides the setting (scoring passes 'off').
 * Returns the effort to send, or undefined for "do not set one".
 */
export async function workEffort(ctx, route, want) { return (await effortFor(ctx, route, want)).effort; }
/**
 * The same, with the reason: { effort, why } — why: 'set' (the setting is used), 'same' (the selector already says
 * it), 'follow' (llm.workEffort is ''), 'unsupported' (the model does not offer it), 'cannot-ask' (no llm service,
 * or it has neither query), 'ask-failed: <code>' (the host could not answer now), 'error: …'. For the activity log.
 */
export async function effortFor(ctx, route, want) {
  const follow = route?.reasoningEffort || undefined;
  try {
    const wanted = want ?? (gateFor(ctx)?.config ?? normalize(sectionOf('llm'))).workEffort;
    if (!wanted || !route?.provider || !route?.model) return { effort: follow, why: 'follow' };
    if (wanted === follow) return { effort: follow, why: 'same' };
    const key = `${route.provider}\0${route.model}\0${wanted}`;
    if (!effortOk.has(key)) {
      // A component that did not inject `llm` (dot) may not read ctx.llm at all: each way is tried on its own.
      let llm;
      try { llm = ctx?.get?.('llm'); } catch { /* next */ }
      if (!llm) { try { llm = ctx?.llm; } catch { /* none */ } }
      const ask = typeof llm?.resolveCallConfig === 'function' ? (c) => llm.resolveCallConfig(c) : typeof llm?.prepareCall === 'function' ? (c) => llm.prepareCall(c) : null;
      if (!ask) return { effort: follow, why: llm ? 'cannot-ask: llm has neither resolveCallConfig nor prepareCall' : 'cannot-ask: no llm service' }; // not cached, it may come later
      try { await ask({ provider: route.provider, model: route.model, reasoningEffort: wanted }); effortOk.set(key, true); } catch (err) {
        if (err?.code !== 'UNSUPPORTED_REASONING_EFFORT') return { effort: follow, why: `ask-failed: ${err?.code ?? err?.message ?? err}` }; // no adapter yet, offline…: ask again next time
        effortOk.set(key, false);
        try { ctx?.logger?.('dsh-dot/llm-gate')?.info?.(`${route.provider}/${route.model} has no reasoning effort "${wanted}" (llm.workEffort); background work follows the model selector`); } catch { /* ignore */ }
      }
    }
    return effortOk.get(key) ? { effort: wanted, why: 'set' } : { effort: follow, why: 'unsupported' };
  } catch (err) { return { effort: follow, why: `error: ${err?.message ?? err}` }; }
}

// ── how a call ended ──
// Every model call ends in one of a few ways. dsh says which in the finish chunk: its kind (stop · tool-calls ·
// max-tokens · aborted · error) and, for aborted and error, an LlmFailure whose `code` is the provider-neutral class
// the adapter routed it to (dsh-llm-deepseek providerError, dsh-llm-deepseek-account, dsh-llm's own). A turn that
// ended with an error carries the same LlmFailure (turn/end reason.error). outcomeOf() turns either into one of:
//
//   kind         from                                                      retry   what we do
//   ───────────  ────────────────────────────────────────────────────────  ──────  ─────────────────────────────────────
//   ok           stop / tool-calls with words or a tool call                 —      —
//   rate-limit   RATE_LIMIT                                                  wait    the gate cools the background down
//   quota        QUOTA, ACCOUNT_QUOTA                                        no      background held, he is told once
//   auth         AUTH, INVALID_CREDENTIAL, MISSING_CREDENTIAL,               no      background held, he is told once
//                ACCOUNT_SIGN_IN_REQUIRED, ACCOUNT_TOKEN_INVALID
//   context      CONTEXT_WINDOW_EXCEEDED                                     no      her conversation is handed over
//   truncated    finish max-tokens                                           no      a JSON call says so; the voice asks once more when no words came
//   empty        EMPTY_RESPONSE, or stop with no words and no tool call      once    the voice asks once more; not her silence
//   aborted      finish aborted, ABORTED                                     no      —
//   transient    SERVER, TIMEOUT, TRANSPORT, STREAM_CLOSED,                  yes     (dsh retries her turns' steps itself)
//                MALFORMED_RESPONSE, HTTP_5xx
//   other        anything else (INVALID_REQUEST, NO_ADAPTER, UNKNOWN …)      no      said as it is
//
// dsh retries a failed step of an agent loop (dsh-llm-retry: EMPTY_RESPONSE, RATE_LIMIT, SERVER, TIMEOUT, TRANSPORT,
// 5 times, 0.5–10 s); a direct ctx.llm.stream() call — every call made here — is tried once.
const BY_CODE = {
  RATE_LIMIT: 'rate-limit',
  QUOTA: 'quota', ACCOUNT_QUOTA: 'quota',
  AUTH: 'auth', INVALID_CREDENTIAL: 'auth', MISSING_CREDENTIAL: 'auth', ACCOUNT_SIGN_IN_REQUIRED: 'auth', ACCOUNT_TOKEN_INVALID: 'auth',
  CONTEXT_WINDOW_EXCEEDED: 'context',
  EMPTY_RESPONSE: 'empty',
  ABORTED: 'aborted',
  SERVER: 'transient', TIMEOUT: 'transient', TRANSPORT: 'transient', STREAM_CLOSED: 'transient', MALFORMED_RESPONSE: 'transient',
};
const RETRYABLE = new Set(['rate-limit', 'empty', 'transient']);
/** The kinds that are the account's, not the call's: every call fails the same way until he does something. */
export const ACCOUNT_KINDS = new Set(['quota', 'auth']);

/**
 * How a model call ended. `reason`: a finish chunk's reason, or a turn/end reason; `reply`: what came back
 * ({ text, calls }), to tell an empty stop from one with something in it.
 * → { kind, code, message, retryable, retryAfterMs?, held? } (held: refused by the gate, never sent)
 */
export function outcomeOf(reason, { text = '', calls = [] } = {}) {
  const failure = reason?.failure ?? reason?.error;
  const k = reason?.kind;
  if (k === 'error' || k === 'aborted') {
    const code = String(failure?.code ?? (k === 'aborted' ? 'ABORTED' : 'UNKNOWN'));
    const kind = k === 'aborted' ? 'aborted' : BY_CODE[code] ?? (/^HTTP_5\d\d$/.test(code) ? 'transient' : 'other');
    const after = Number(failure?.providerRetryAfterMs);
    return { kind, code, message: String(failure?.message ?? reason?.message ?? code), retryable: RETRYABLE.has(kind), ...(after > 0 ? { retryAfterMs: after } : {}), ...(failure?.held ? { held: true } : {}) };
  }
  if (k === 'max-tokens') return { kind: 'truncated', code: 'max-tokens', message: 'output cut at maxTokens', retryable: false };
  if (!String(text ?? '').trim() && !(calls ?? []).some((c) => c?.name || c?.args)) return { kind: 'empty', code: 'empty', message: 'no words and no tool call came back', retryable: true };
  return { kind: 'ok', code: '', message: '', retryable: false };
}

/** A failed outcome as one short line (an audit field, a line for him): "quota (QUOTA): Insufficient Balance". */
export const outcomeText = (o) => (o ? `${o.kind}${o.code && o.code !== o.kind ? ` (${o.code})` : ''}${o.message ? `: ${o.message}` : ''}` : '');

/**
 * The gate's logic, clock-injectable. `config`: the `llm` settings section; `now`/`setTimer`/
 * `clearTimer`/`random` for tests; `logger` ({ info, debug }); `audit(event, data)`.
 */
export function createGate({ config = {}, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout, random = Math.random, logger = {}, audit = () => {} } = {}) {
  const cfg = normalize(config);
  const pacing = cfg.backgroundRpm > 0;
  const providers = new Map();
  const sessionTests = new Map(); // name → (sessionId) => boolean
  const accountListeners = new Set(); // (event: 'held' | 'resumed', info) => void
  const limits = new Map(); // provider \0 session → { at, retryAfterMs, inWindow }: its last RATE_LIMIT
  const debug = (m) => { try { logger.debug?.(m); } catch { /* ignore */ } };
  const info = (m) => { try { logger.info?.(m); } catch { /* ignore */ } };
  const note = (event, data) => { try { audit(event, data); } catch { /* ignore */ } };
  const timer = (fn, ms) => { const h = setTimer(fn, Math.max(0, ms)); h?.unref?.(); return h; };
  const stamp = (t) => new Date(t).toTimeString().slice(0, 8);

  const P = (name) => {
    let p = providers.get(name);
    if (!p) {
      p = { name, starts: [], bgStarts: [], fg: new Map(), fgLastEnd: -Infinity, lastBgStart: -Infinity, cap: cfg.backgroundRpm, raiseAt: Infinity, hits: 0, lastHitAt: -Infinity, lastAnyHitAt: -Infinity, coolingUntil: 0, coolTimer: null, queue: [], timer: null, effort: {}, timerAt: Infinity, delayed: 0, rateLimited: 0, heldRetries: 0, held: null, heldOff: 0 };
      providers.set(name, p);
    }
    return p;
  };

  function refresh(p, t) {
    while (p.starts.length && p.starts[0] <= t - WINDOW_MS) p.starts.shift();
    while (p.bgStarts.length && p.bgStarts[0] <= t - WINDOW_MS) p.bgStarts.shift();
    while (p.cap < cfg.backgroundRpm && t >= p.raiseAt) { p.cap++; p.raiseAt += RAISE_EVERY_MS; } // additive increase
    if (p.cap >= cfg.backgroundRpm) p.raiseAt = Infinity;
    if (p.hits && t - p.lastAnyHitAt >= RECOVER_AFTER_MS) p.hits = 0;
    for (const [rec, at] of p.fg) if (at <= t - FG_STALE_MS) p.fg.delete(rec); // abandoned: never held the background for ever
    for (const [k, l] of limits) if (t - l.at > RETRY_WINDOW_MS) limits.delete(k); // only ever read within RETRY_WINDOW_MS
    if (p.coolingUntil && t >= p.coolingUntil) {
      p.coolingUntil = 0;
      info(`${p.name}: cooldown over, background requests resume (cap ${p.cap}/min)`);
      note('cooldown-end', { provider: p.name, cap: p.cap });
    }
  }

  /** The earliest time the head of the background queue may start (Infinity: wait for an event). */
  function readyAt(p, t) {
    // While his request is in flight: not before it ends (an event pumps then) or is taken as abandoned.
    const fgOpen = p.fg.size ? Math.min(...p.fg.values()) + FG_STALE_MS : -Infinity;
    let at = Math.max(t, fgOpen, p.fgLastEnd + cfg.quietMs, p.coolingUntil, p.lastBgStart + WINDOW_MS / p.cap);
    if (p.starts.length >= p.cap) at = Math.max(at, p.starts[p.starts.length - p.cap] + WINDOW_MS);
    return at;
  }

  /** Count one request as started now. */
  function start(rec, t) {
    const p = rec.p;
    rec.started = true;
    p.starts.push(t);
    if (rec.cls === 'foreground') p.fg.set(rec, t);
    else { p.bgStarts.push(t); p.lastBgStart = t; }
  }

  function admit(p, w, t) {
    p.queue.splice(p.queue.indexOf(w), 1);
    w.off();
    start(w.rec, t);
    if (t > w.since) p.delayed++;
    w.resolve();
  }

  function pump(p) {
    try {
      const t = now();
      refresh(p, t);
      for (const w of [...p.queue]) if (t >= w.deadline) admit(p, w, t); // the bound outranks every rule
      if (p.queue.length && readyAt(p, t) <= t) admit(p, p.queue[0], t); // one at a time
      schedule(p, t);
    } catch (err) {
      debug(`llm gate: pump failed (${err.message}); releasing ${p.queue.length} waiting`);
      for (const w of p.queue.splice(0)) { try { w.off(); } catch { /* ignore */ } w.resolve(); }
    }
  }

  function schedule(p, t) {
    if (!p.queue.length) { if (p.timer) clearTimer(p.timer); p.timer = null; p.timerAt = Infinity; return; }
    const next = Math.min(readyAt(p, t), ...p.queue.map((w) => w.deadline));
    if (next === p.timerAt && p.timer) return;
    if (p.timer) clearTimer(p.timer);
    p.timerAt = next;
    p.timer = Number.isFinite(next) ? timer(() => { p.timer = null; p.timerAt = Infinity; pump(p); }, next - t) : null;
  }

  /** Wait until `until` (or the signal aborts); resolves either way. */
  const sleep = (ms, signal) => new Promise((resolve) => {
    if (signal?.aborted || ms <= 0) { resolve(); return; }
    let h = null;
    const done = () => { if (h) clearTimer(h); signal?.removeEventListener?.('abort', done); resolve(); };
    h = timer(done, ms);
    signal?.addEventListener?.('abort', done, { once: true });
  });

  /**
   * dsh's own retry after a RATE_LIMIT (500 ms, 1 s, 2 s … ≤ 10 s) lands inside the same 60 s window
   * and is refused again. A foreground request of the same session and provider starting within
   * RETRY_WINDOW_MS of that finish is taken for the retry and held until the provider's retry-after,
   * else until enough of the last minute's requests have aged out: the hit came at the L-th request
   * in the window, so the limit is taken as L - 1 and the retry waits for the window to hold fewer.
   * A rough estimate, and always capped at retryHoldMaxSeconds (and the request's own abort).
   */
  function holdFor(p, rec, t) {
    if (!cfg.holdRetries || !rec.session) return 0;
    const l = limits.get(`${p.name}\0${rec.session}`);
    if (!l || t - l.at > RETRY_WINDOW_MS) return 0;
    let until;
    if (l.retryAfterMs > 0) until = l.at + l.retryAfterMs;
    else {
      const allowed = Math.max(1, l.inWindow - 1);
      const i = p.starts.length - allowed;
      until = i >= 0 ? p.starts[i] + WINDOW_MS : 0;
    }
    return Math.max(0, Math.min(until, t + cfg.retryHoldMaxMs) - t);
  }

  function classify(options) {
    if (BACKGROUND.has(options)) return 'background';
    const id = options?.sessionId;
    if (id) {
      for (const test of sessionTests.values()) {
        try { if (test(String(id))) return 'background'; } catch (err) { debug(`llm gate: session test failed (${err.message})`); }
      }
    }
    return 'foreground';
  }

  /** Book one request in: { rec, wait } (wait: a promise, or null when it may start now). */
  function begin(options) {
    const t = now();
    const p = P(String(options?.provider ?? '?'));
    refresh(p, t);
    const rec = { p, cls: classify(options), session: options?.sessionId ? String(options.sessionId) : '', started: false, signal: options?.signal };
    p.effort[rec.cls] = options?.reasoningEffort ? String(options.reasoningEffort) : 'default'; // what was really sent: shown on /dot
    // An already aborted request is not counted: the adapter ends it at once without a provider call.
    if (rec.signal?.aborted) return { rec, wait: null };
    if (rec.cls === 'foreground') {
      const hold = holdFor(p, rec, t);
      if (!hold) { start(rec, t); return { rec, wait: null }; }
      p.heldRetries++;
      debug(`llm gate: holding a retry in ${rec.session} on ${p.name} for ${Math.round(hold / 1000)} s`);
      return { rec, wait: sleep(hold, rec.signal).then(() => { if (!rec.signal?.aborted) { const s = now(); refresh(p, s); start(rec, s); } }) };
    }
    if (!pacing) { start(rec, t); return { rec, wait: null }; }
    const wait = new Promise((resolve) => {
      const w = { rec, since: t, deadline: t + cfg.maxWaitMs, resolve, off: () => {} };
      if (rec.signal?.addEventListener) {
        const onAbort = () => { const i = p.queue.indexOf(w); if (i < 0) return; p.queue.splice(i, 1); resolve(); pump(p); };
        rec.signal.addEventListener('abort', onAbort, { once: true });
        w.off = () => rec.signal.removeEventListener?.('abort', onAbort);
      }
      p.queue.push(w);
    });
    pump(p);
    return { rec, wait };
  }

  function hit(p, rec, failure, t) {
    p.rateLimited++;
    const retryAfterMs = Number(failure?.providerRetryAfterMs) > 0 ? Number(failure.providerRetryAfterMs) : 0;
    if (rec.session) limits.set(`${p.name}\0${rec.session}`, { at: t, retryAfterMs, inWindow: p.starts.length });
    if (!pacing) return;
    // One incident, one hit: refusals within WINDOW_MS of the last counted hit (a burst refused
    // together, dsh's five fast retries) are the same incident. Only a fresh window refused again is a
    // repeat (halves the cap again, doubles the cooldown); every hit still extends the cooldown below.
    const repeat = t - p.lastHitAt >= WINDOW_MS;
    if (repeat) {
      p.hits++; p.lastHitAt = t;
      p.cap = Math.max(1, Math.floor(p.cap / 2)); // multiplicative decrease
    }
    p.lastAnyHitAt = t;
    p.raiseAt = t + RECOVER_AFTER_MS; // recovery counts from the latest refusal
    const backoff = repeat ? Math.min(COOLDOWN_MAX_MS, WINDOW_MS * 2 ** (p.hits - 1) * (1 + JITTER * random())) : WINDOW_MS;
    const until = t + Math.min(COOLDOWN_MAX_MS, Math.max(backoff, retryAfterMs));
    if (until <= p.coolingUntil) return;
    const was = p.coolingUntil;
    p.coolingUntil = until;
    if (p.coolTimer) clearTimer(p.coolTimer);
    p.coolTimer = timer(() => { p.coolTimer = null; pump(p); }, until - t);
    if (!was) {
      info(`${p.name}: rate limited (${rec.cls}${rec.session ? ` in ${rec.session}` : ''}); background requests wait until ${stamp(until)}, cap ${p.cap}/min`);
      note('cooldown-start', { provider: p.name, until: new Date(until).toISOString(), cap: p.cap, hits: p.hits, retryAfterMs: retryAfterMs || undefined, class: rec.cls });
    }
  }

  const tell = (event, info) => { for (const fn of accountListeners) { try { fn(event, info); } catch (err) { debug(`llm gate: account listener failed (${err.message})`); } } };
  /** The account answered quota or auth: every request would fail the same way until he does something. */
  function hold(p, rec, o, t) {
    if (p.held?.kind === o.kind) return;
    p.held = { kind: o.kind, code: o.code, message: o.message, at: t, until: o.retryAfterMs ? t + o.retryAfterMs : 0 };
    info(`${p.name}: ${o.kind} (${o.code}: ${o.message}); background requests are not sent until a request of hers or his goes through`);
    note('account-held', { provider: p.name, kind: o.kind, code: o.code, class: rec.cls, until: p.held.until ? new Date(p.held.until).toISOString() : undefined });
    tell('held', { provider: p.name, ...p.held });
  }
  function resume(p, why, t) {
    const was = p.held;
    if (!was) return;
    p.held = null;
    info(`${p.name}: ${was.kind} over (${why}); background requests resume`);
    note('account-resumed', { provider: p.name, kind: was.kind, why, afterMs: t - was.at, refused: p.heldOff });
    tell('resumed', { provider: p.name, kind: was.kind, why });
  }
  /** A background request while the account is held: ended at once, never sent (null: let it through). */
  function refuse(options) {
    const p = providers.get(String(options?.provider ?? '?'));
    if (!p?.held || classify(options) !== 'background') return null;
    const t = now();
    if (p.held.until && t >= p.held.until) { resume(p, 'retry-after', t); return null; }
    p.heldOff++;
    const failure = { code: p.held.code, message: `not sent: the account is held (${p.held.kind}) since ${stamp(p.held.at)} — ${p.held.message}`, held: true };
    return (async function* refused() { yield { type: 'finish', reason: { kind: 'error', failure } }; })();
  }

  /** The request ended: `reason` is its finish chunk's reason, or null (stopped early, thrown). */
  function finish(rec, reason) {
    const p = rec.p, t = now();
    refresh(p, t);
    if (rec.cls === 'foreground' && rec.started) { p.fg.delete(rec); p.fgLastEnd = t; }
    rec.started = false;
    const o = reason?.kind === 'error' ? outcomeOf(reason) : null;
    if (o?.kind === 'rate-limit') hit(p, rec, reason.failure, t);
    else if (rec.session && reason) limits.delete(`${p.name}\0${rec.session}`);
    if (o && ACCOUNT_KINDS.has(o.kind) && !o.held) hold(p, rec, o, t);
    else if (p.held && rec.cls === 'foreground' && ['stop', 'tool-calls', 'max-tokens'].includes(reason?.kind)) resume(p, 'a request went through', t);
    pump(p);
  }

  /** Pass the chunks through unchanged, noting the terminal finish (or that the stream ended without one). */
  async function* observe(source, rec) {
    let done = false;
    const end = (reason) => { if (done) return; done = true; try { finish(rec, reason); } catch (err) { debug(`llm gate: finish failed (${err.message})`); } };
    try {
      for await (const chunk of source) {
        if (chunk?.type === 'finish') end(chunk.reason ?? null);
        yield chunk;
      }
    } finally { end(null); }
  }

  return {
    config: cfg,
    /** The `llm/stream` listener body: delays (when it must) and observes one request. */
    wrap(options, next) {
      // What reaches the model when dot's voice writes her words (dot/say.js), as this listener sees it: the system's
      // length and fingerprint, how many tools, which roles — to check that nothing is put in front of her card.
      try {
        if (options?.messages?.[0]?.source?.form === 'say') {
          const sys = String(options.system ?? '');
          note('say-request', { systemChars: sys.length, systemSha: createHash('sha256').update(sys).digest('hex').slice(0, 12), tools: Array.isArray(options.tools) ? options.tools.length : 0, roles: options.messages.map((m) => m.role).join(','), userChars: options.messages.reduce((n, m) => n + (Array.isArray(m.content) ? m.content.reduce((k, c) => k + String(c?.text ?? '').length, 0) : String(m.content ?? '').length), 0) });
        }
      } catch { /* never in the way */ }
      try { const refused = refuse(options); if (refused) return refused; } catch (err) { debug(`llm gate: ${err.message}; request let through`); }
      let booked;
      try { booked = begin(options); } catch (err) { debug(`llm gate: ${err.message}; request let through`); return next(); }
      const { rec, wait } = booked;
      if (!wait) {
        let source;
        try { source = next(); } catch (err) { try { finish(rec, null); } catch { /* ignore */ } throw err; }
        return observe(source, rec);
      }
      return (async function* gated() {
        try { await wait; } catch (err) { debug(`llm gate: wait failed (${err.message})`); }
        let source;
        try { source = next(); } catch (err) { try { finish(rec, null); } catch { /* ignore */ } throw err; }
        yield* observe(source, rec);
      })();
    },
    classify,
    /** Be told when an account is held ('held', { provider, kind, code, message, at, until }) and when it is over ('resumed', { provider, kind, why }); returns the remover. */
    onAccount(fn) { accountListeners.add(fn); return () => accountListeners.delete(fn); },
    /** Register which sessions are background (a predicate on the session id); returns the remover. */
    backgroundSessions(name, test) {
      sessionTests.set(name, test);
      return () => { if (sessionTests.get(name) === test) sessionTests.delete(name); };
    },
    /** Per provider: requests in the last minute, background cap, cooldown, waiting, totals. */
    status() {
      const t = now();
      return {
        workEffort: cfg.workEffort, pacing, backgroundRpm: cfg.backgroundRpm, quietSeconds: cfg.quietMs / 1000, maxWaitSeconds: cfg.maxWaitMs / 1000, holdRetries: cfg.holdRetries,
        providers: [...providers.values()].map((p) => {
          try { refresh(p, t); } catch { /* status only */ }
          return { provider: p.name, effort: { ...p.effort }, lastMinute: p.starts.length, backgroundLastMinute: p.bgStarts.length, cap: p.cap, coolingUntil: p.coolingUntil || null, waiting: p.queue.length, foregroundInFlight: p.fg.size, delayed: p.delayed, rateLimited: p.rateLimited, heldRetries: p.heldRetries, held: p.held ? { kind: p.held.kind, code: p.held.code, since: p.held.at, until: p.held.until || null } : null, heldOff: p.heldOff };
        }),
      };
    },
    /** Let everything waiting go and drop the timers (dispose). */
    stop() {
      for (const p of providers.values()) {
        for (const w of p.queue.splice(0)) { try { w.off(); } catch { /* ignore */ } w.resolve(); }
        if (p.timer) clearTimer(p.timer);
        if (p.coolTimer) clearTimer(p.coolTimer);
        p.timer = p.coolTimer = null; p.timerAt = Infinity;
      }
    },
  };
}

/** One line for /dot. */
export function statusLine(st) {
  if (!st) return 'model requests: gate not installed';
  const head = st.pacing ? `background ≤${st.backgroundRpm}/min, waits ${st.quietSeconds} s after yours, ≤${st.maxWaitSeconds} s` : 'pacing off (llm.backgroundRpm 0)';
  const per = st.providers.map((p) => `${p.provider} ${p.lastMinute}/min (bg cap ${p.cap}${p.coolingUntil ? `, cooling until ${new Date(p.coolingUntil).toTimeString().slice(0, 8)}` : ''}${p.waiting ? `, ${p.waiting} waiting` : ''}, ${p.delayed} delayed, ${p.rateLimited}×429${p.heldRetries ? `, ${p.heldRetries} retries held` : ''}${p.held ? `, account ${p.held.kind} since ${new Date(p.held.since).toTimeString().slice(0, 8)}: background not sent (${p.heldOff})` : ''}${p.effort?.foreground || p.effort?.background ? `; thinking: chat ${p.effort.foreground ?? '—'}, background ${p.effort.background ?? '—'}` : ''})`);
  return `model requests: ${per.join(' · ') || 'none yet'} — ${head}`;
}

// One gate per dsh (per Cordis root), whichever components are on. Each component that makes model
// calls installs it; the listener lives on one of their contexts and moves to another if that one is
// disposed, so turning one component off never takes the gate away from the others.
const installs = new WeakMap();
const rootOf = (ctx) => { try { return ctx?.root ?? ctx; } catch { return ctx; } };

/** The gate installed for this dsh, if any (the dot page's status). */
export function gateFor(ctx) { return installs.get(rootOf(ctx))?.gate; }

/**
 * Install the gate once per dsh (idempotent) and, with `backgroundSessions`, register which of this
 * component's sessions are background for as long as the component lives. Returns the gate, or null
 * when it could not be installed (the plugin then works exactly as before).
 */
export function installLlmGate(ctx, { name = 'dsh-dot', backgroundSessions = null, deps = {} } = {}) {
  try {
    const root = rootOf(ctx);
    let inst = installs.get(root);
    if (!inst) {
      const logger = (() => { try { return ctx.logger?.('dsh-dot/llm-gate') ?? {}; } catch { return {}; } })();
      inst = { holders: new Set(), owner: null, off: null, gate: null };
      const audit = (event, data) => {
        const c = inst.owner ?? ctx;
        const a = (() => { try { return c.get?.('dshComputer')?.audit ?? c.get?.('dshPhone')?.audit; } catch { return undefined; } })();
        a?.({ kind: 'llm-gate', event, ...data });
      };
      inst.gate = createGate({ config: deps.config ?? sectionOf('llm', (m) => logger.warn?.(m)), logger, audit, ...deps });
      installs.set(root, inst);
    }
    const { gate } = inst;
    const attach = () => {
      if (inst.owner) return;
      for (const h of inst.holders) {
        try {
          // `global`: dsh-llm dispatches with the LlmRuntime as `this`; never filtered out by scope.
          inst.off = h.on('llm/stream', (options, next) => gate.wrap(options, next), { global: true });
          inst.owner = h;
          return;
        } catch { /* try the next holder */ }
      }
    };
    const setup = () => {
      inst.holders.add(ctx);
      const removeTest = backgroundSessions ? gate.backgroundSessions(name, backgroundSessions) : () => {};
      attach();
      return () => {
        removeTest();
        inst.holders.delete(ctx);
        if (inst.owner === ctx) { try { inst.off?.(); } catch { /* disposed with its fiber anyway */ } inst.owner = null; inst.off = null; attach(); }
        if (!inst.holders.size) { gate.stop(); installs.delete(root); }
      };
    };
    if (typeof ctx.effect === 'function') ctx.effect(setup, `${name}: llm request gate`);
    else setup();
    return gate;
  } catch (err) {
    try { ctx?.logger?.('dsh-dot/llm-gate')?.debug?.(`llm gate not installed: ${err.message}`); } catch { /* ignore */ }
    return null;
  }
}
