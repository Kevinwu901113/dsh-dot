// dsh-computer/gate: risk gate in front of the shell and the browser of the VM, for sessions that are neither hers nor
// her hands' (theirs meet only the new trunk's valve, trunk/gate.js; the old trunk's, its own gates). Risky calls become `ask`, so dsh routes them
// through `ctx.approval` to whatever answerer is connected (web UI, an IM plugin, …). The reason carries the live-view
// link, so the person can watch or take over first.
//
// A shell command is judged as text, with the protected locations in the VM (keys, browser profile, credentials) watched
// in all of it. A browser call is judged by money (trunk/gate.js money) on what the browser tool says it lands on
// (src/lands.js: the page's host and title, the element an action resolves to); mode `browser` asks for every action.
//
// The shell is gated by territory: the VM is her computer, so using it (scripts, `python -c`, cron,
// services, `rm -rf` in her own folders) runs. What asks is leaving the machine or fetching code to
// run (curl|sh, ssh/scp, git push), wrecking the disk (dd, mkfs, shred, > /dev/sd*), the protected
// locations, and destructive operations (rm, mv, truncate, chmod/chown, `>`) on a folder shared with
// the host — those are his files — or on her whole home.

import { posix } from 'node:path';
import { isComputerTool } from '../tool-prefixes.js';
import { clip } from './audit.js';
import { sectionOf } from '../settings.js';
import { lands } from '../lands.js';
import { money } from '../trunk/gate.js';

export const name = 'dot-gate';
export const inject = ['tools', 'dshComputer'];

export const defaults = {
  // off: never ask · risky: ask for risky shell commands and browser actions that touch money · browser: ask for
  // every browser action (opening a page, acting on one) as well
  mode: 'risky',
  // Tools whose arguments reach a shell in the VM: dsh's own `bash`, routed into the VM (subprocess.js).
  shellTools: ['bash'],
  // Leaving the machine, fetching code to run, wrecking the disk. Destructive operations on shared
  // folders are judged separately (sharedTouch), with the real mount paths at call time.
  shellPatterns: [
    String.raw`\bsudo\b`, String.raw`\b(curl|wget)\b[^|]*\|\s*(ba|z|da)?sh\b`,
    String.raw`\b(curl|wget)\b[^|]*\|\s*(python|node|perl)`, String.raw`\bbase64\s+(-d|--decode)\b[^|]*\|`,
    String.raw`\bssh\b`, String.raw`\bscp\b`, String.raw`\bgit\s+push\b`, String.raw`\bdd\s+if=`, String.raw`\bmkfs`,
    String.raw`\b(shred|wipe)\b`, String.raw`>\s*/dev/sd`,
  ],
  // Her home in the VM: wiping all of it (her QQ login, browser profile, everything installed) asks.
  vmHome: '/home/gem',
  // Locations in the VM whose mention in a shell command asks: her keys, logins and the
  // browser profile (cookies, saved passwords), system credentials.
  protectedPaths: [
    String.raw`(^|[\s"'=:/])~?/?\.ssh\b`, String.raw`\.gnupg\b`, String.raw`\.aws\b`, String.raw`\.config/browser\b`, String.raw`\.config/(google-chrome|chromium)\b`,
    String.raw`\b(Login Data|Cookies|Web Data)\b`, String.raw`\.git-credentials\b`, String.raw`\.npmrc\b`, String.raw`\.netrc\b`, String.raw`\.docker/config\.json`,
    String.raw`(^|[\s"'=:/])\.env(\.|\b)`, String.raw`/etc/(passwd|shadow|sudoers|ssh/)`, String.raw`\.napcat\b|napcat/config\b`,
  ],
};

const DESTRUCTIVE = new Set(['rm', 'rmdir', 'unlink', 'mv', 'truncate', 'chmod', 'chown', 'chgrp', 'shred']);
const PREFIXES = new Set(['sudo', 'env', 'nice', 'nohup', 'time', 'command', 'xargs', 'doas']);
const NULL_SINKS = /^\/dev\/(null|stdout|stderr|tty|fd\/\d+)$/;

/** Words of one shell segment, quotes removed (rough: no expansion, no escapes beyond quotes). */
const words = (seg) => [...seg.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);
/** The command text of a shell tool's arguments (JSON), or the text itself. */
export function commandOf(args) {
  try { const a = JSON.parse(args); if (typeof a === 'string') return a; for (const k of ['command', 'cmd', 'script', 'code']) if (typeof a?.[k] === 'string') return a[k]; } catch { /* not JSON */ }
  return String(args ?? '');
}
const insideOf = (root, p) => p === root || p.startsWith(root.endsWith('/') ? root : `${root}/`);

/** Commands that run what they read: a here-document given to one of these is commands, to anything else it is text. */
const SHELL_READERS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'ssh']);
/**
 * The command with the lines of its here-documents (`<<EOF` … `EOF`) blanked, when what reads them is not a shell: they
 * are what that command reads — a script for python, text for cat — not commands of this one (11-24: a line of python,
 * `[l for l in s if len(l)>40]`, was read as a redirect to a file called `40]` in the working folder). Given to a shell
 * (`bash <<EOF`) they are commands, and stay. A document with no closing line runs to the end, as in the shell.
 */
export function hereDocsOut(command) {
  const lines = String(command).split('\n');
  const out = [];
  const pending = []; // { word, strip, keep } of the documents opened on a line, in order
  for (const line of lines) {
    if (pending.length) {
      const d = pending[0];
      if ((d.strip ? line.replace(/^\t+/, '') : line) === d.word) { pending.shift(); out.push(''); } else out.push(d.keep ? line : '');
      continue;
    }
    out.push(line);
    // `<<` outside quotes (not `<<<`, a string): the word after it ends the document; quoted, the same word.
    let quote = '';
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (quote) { if (c === quote) quote = ''; else if (c === '\\' && quote === '"') i++; continue; }
      if (c === '\\') { i++; continue; }
      if (c === "'" || c === '"') { quote = c; continue; }
      if (c !== '<' || line[i + 1] !== '<' || line[i + 2] === '<' || line[i - 1] === '<') continue;
      const m = /^<<(-?)\s*(?:'([^']*)'|"([^"]*)"|\\?([^\s;&|<>()]+))/.exec(line.slice(i));
      if (!m) continue;
      const before = line.slice(0, i).split(/;|&&|\|\||\|/).pop();
      const w = words(before.replace(/[0-9]?[<>]{1,2}&?\s*("[^"]*"|'[^']*'|[^\s;&|<>]+)/g, ' '));
      while (w.length && (/^\w+=/.test(w[0]) || PREFIXES.has(w[0]))) w.shift();
      pending.push({ word: m[2] ?? m[3] ?? m[4], strip: m[1] === '-', keep: SHELL_READERS.has((w[0] ?? '').split('/').pop()) });
      i += m[0].length - 1;
    }
  }
  return out.join('\n');
}

/**
 * Does this shell command destroy (rm, mv, truncate, chmod/chown, `>`) something in a shared folder, or
 * her whole VM home? Returns the path it would hit, or ''. Rough by design: segments split on
 * ; && || | and newlines, `cd` followed, a target that cannot be resolved ($VAR, `$(…)`) counts as the
 * working folder.
 * @param {string} command
 * @param {{ shared: string[], cwd?: string, home?: string }} where - shared folders as the VM sees them; the working folder.
 */
export function sharedTouch(command, { shared = [], cwd = '', home = defaults.vmHome } = {}) {
  const roots = shared.filter(Boolean).map((p) => p.replace(/\/+$/, '') || '/');
  let dir = cwd || home;
  const resolve = (t) => {
    if (/^\$\{?HOME\b\}?/.test(t) || t === '~' || t.startsWith('~/')) return posix.normalize(t.replace(/^(\$\{?HOME\}?|~)/, home));
    if (t.startsWith('$') || t.startsWith('`')) return dir;
    return posix.normalize(t.startsWith('/') ? t : posix.join(dir, t));
  };
  const hits = (t) => {
    const p = resolve(t).replace(/\/+$/, '') || '/';
    const base = p.replace(/\/?[^/]*[*?[].*$/, '') || '/'; // a glob reaches everything under where it starts
    if (base === '/' || base === home) return p;
    return roots.some((r) => insideOf(r, p) || insideOf(base, r)) ? p : '';
  };
  // Inside quotes, > | ; & are text, not shell (a script handed to a tool: `eval "(()=>{const t=…})()"` is no redirect
  // to a file called {const): they are masked before the command is cut into segments and scanned for redirects.
  const unquoted = hereDocsOut(command).replace(/"(?:\\.|[^"\\])*"|'[^']*'/g, (q) => q.replace(/[>|;&\n]/g, '\u0001'));
  for (const seg of unquoted.split(/\n|;|&&|\|\||\|/)) {
    // Redirects that overwrite (not >>, not >&, not to /dev/null).
    for (const m of seg.matchAll(/(?<![>&0-9])[0-9]?>(?![>&])\s*("[^"]*"|'[^']*'|[^\s;&|<>]+)/g)) {
      const t = m[1].replace(/^["']|["']$/g, '');
      if (!NULL_SINKS.test(t)) { const h = hits(t); if (h) return h; }
    }
    const w = words(seg.replace(/[0-9]?>{1,2}\s*("[^"]*"|'[^']*'|[^\s;&|<>]+)/g, ' ').replace(/[0-9]?>&[0-9-]/g, ' '));
    while (w.length && (/^\w+=/.test(w[0]) || PREFIXES.has(w[0]))) w.shift();
    const cmd = (w[0] ?? '').split('/').pop();
    const rest = w.slice(1).filter((x) => !x.startsWith('-'));
    if (cmd === 'cd') { dir = rest[0] ? resolve(rest[0]) : home; continue; }
    if (cmd === 'find' && w.some((x) => x === '-delete' || x === 'rm')) { const h = hits(rest[0] ?? '.'); if (h) return h; continue; }
    if (!DESTRUCTIVE.has(cmd)) continue;
    const targets = cmd === 'chmod' || cmd === 'chown' || cmd === 'chgrp' ? rest.slice(1) : rest;
    for (const t of targets) { const h = hits(t); if (h) return h; }
  }
  return '';
}

export function compile(cfg) {
  const rx = (list) => (list ?? []).map((p) => new RegExp(p, 'i'));
  return { shell: rx(cfg.shellPatterns), protectedPaths: rx(cfg.protectedPaths) };
}

/**
 * What one shell call risks, by these rules: null, or { cat, reason, subject?, command? }. Pure.
 *   cat: protected · shell · shared · home
 * @param {{ name: string, args: string, shared?: string[], cwd?: string }} call - tool name, its
 *   arguments as JSON text, the folders shared with the host as the VM sees them, the shell's working folder.
 */
export function risk(call, cfg, compiled = compile(cfg)) {
  if (cfg.mode === 'off') return null;
  const { name: tool, args } = call;
  if (!cfg.shellTools.includes(tool)) return null;
  // A protected location anywhere in the command is a reason on its own.
  const prot = compiled.protectedPaths.map((r) => r.exec(args)).find(Boolean);
  if (prot) return { cat: 'protected', subject: prot[0].replace(/^[\s"'=:]+/, ''), reason: `dsh-computer: touches a protected location in the VM (${tool})` };
  const command = commandOf(args);
  if (compiled.shell.some((r) => r.test(args))) return { cat: 'shell', command, reason: 'dsh-computer: risky shell command in the VM' };
  const hit = sharedTouch(command, { shared: call.shared ?? [], cwd: call.cwd, home: cfg.vmHome });
  if (!hit) return null;
  const whole = hit === cfg.vmHome || hit === '/';
  return { cat: whole ? 'home' : 'shared', subject: hit, command, reason: `dsh-computer: destructive command on ${whole ? 'her whole computer' : 'a folder shared with the host'} (${hit})` };
}

/** Shell commands are audited whole up to this many chars; other tools' arguments are cut at 300. */
const SHELL_ARGS_MAX = 4000;

/** Decide for one tool call: null (allow) or the reason to ask. Pure. */
export function decide(call, cfg, compiled = compile(cfg)) { return risk(call, cfg, compiled)?.reason ?? null; }

export function apply(ctx, config = {}) {
  const cfg = { ...defaults, ...config, ...sectionOf('gate', (m) => ctx.logger?.('dsh-dot/gate')?.warn?.(m)) };
  const vm = ctx.dshComputer;
  const audit = (entry) => vm.audit?.(entry);
  const sessionOf = (exec) => exec.agent?.session?.id;
  const ours = (n) => n === 'bash' || isComputerTool(n);

  // Audit every call of the VM's shell and browser and its outcome (denied asks surface here as failures). A shell
  // command is kept whole (up to SHELL_ARGS_MAX): 11-28, one that misbehaved could not be told from its first 300 chars.
  const took = new WeakMap(); // exec → ms its dispatch took (tools/execute below)
  ctx.on('tools/result', (exec, result) => {
    if (!ours(exec.name)) return;
    const shell = cfg.shellTools.includes(exec.name);
    audit({
      kind: 'tool', tool: exec.name, session: sessionOf(exec), args: clip(exec.arguments, shell ? SHELL_ARGS_MAX : 300),
      ...(took.has(exec) ? { ms: took.get(exec) } : {}),
      ok: !result.isError, ...(result.isError ? { error: clip(result.error?.code ?? result.error?.message ?? result.error, 200) } : {}),
    });
  });
  ctx.on('tools/execute', async (exec, next) => {
    if (!ours(exec.name)) return next();
    const t0 = Date.now();
    try { return await next(); } finally { took.set(exec, Date.now() - t0); }
  });

  if (cfg.mode === 'off') return;
  const compiled = compile(cfg);
  // Prefer the reachable-from-anywhere link (IM approvals are read on a phone); keep the local one too.
  // Read at ask time: the live view mounts on dsh's web server after this plugin starts.
  const watch = () => {
    const local = vm.liveViewUrl ?? '(starting)';
    return vm.publicLiveViewUrl ? `\n实时画面 / live view: ${vm.publicLiveViewUrl}\n(本机 / local: ${local})` : `\n实时画面 / live view: ${local}`;
  };

  // The host folders shared into the VM, as the VM sees them (read per call: a remount adds one).
  const guest = (p) => (vm.backend?.toGuestPath ? vm.backend.toGuestPath(p) : p);
  const sharedNow = () => (vm.mounts ?? vm.status?.()?.mounts ?? []).map(guest);
  // dsh's bash runs in the session's folder, which the VM shares on first use (subprocess.js vmCwd).
  const cwdOf = (exec, input) => {
    const given = input?.cwd ?? input?.workdir;
    if (typeof given === 'string' && given) return guest(given);
    const host = exec.agent?.session?.header?.cwd;
    return host ? guest(host) : cfg.vmHome;
  };
  /** What a shell call risks by the rules here, with the shared folders and working folder as they are now. */
  const riskOf = (exec) => {
    if (!cfg.shellTools.includes(exec.name)) return null;
    const input = exec.input ?? exec.args ?? exec.arguments ?? {};
    const args = typeof input === 'string' ? input : JSON.stringify(input);
    let parsed = input;
    if (typeof input === 'string') try { parsed = JSON.parse(input); } catch { parsed = {}; }
    const cwd = cwdOf(exec, parsed);
    // A bash session folder not shared yet will be by the time the command runs.
    const shared = [...sharedNow(), ...(exec.agent?.session?.header?.cwd ? [cwd] : [])];
    return risk({ name: exec.name, args, shared, cwd }, cfg, compiled);
  };
  /** Why a browser call asks: money on what it lands on, or (mode `browser`) any call that does something. */
  const browserWhy = async (exec) => {
    const input = exec.input ?? exec.args ?? exec.arguments ?? {};
    if (cfg.mode === 'browser' && exec.name !== 'browser_look') return `dsh-computer: browser action ${exec.name}`;
    let line = '';
    try { line = (await lands(exec.name, input)) ?? ''; } catch (err) { audit({ kind: 'lands-error', tool: exec.name, error: String(err?.message ?? err).slice(0, 200) }); }
    const g = money({ input, line });
    return g ? `dsh-computer: the browser would touch money (${g.what})` : null;
  };
  // Her calls and her hands' are not asked about here: the new trunk's valve marks them (dotGated), the old trunk's
  // gates judge them with what this file finds about the shell (riskOf, handsOf).
  vm.gate = { riskOf };
  ctx.effect?.(() => () => { if (vm.gate?.riskOf === riskOf) delete vm.gate; }, 'dsh-dot/gate: shared');
  ctx.on('tools/pre-execute', async (exec, next) => {
    if (exec.dotGated || vm.handsOf?.(exec)) return next();
    const reason = isComputerTool(exec.name) ? await browserWhy(exec) : riskOf(exec)?.reason;
    if (!reason) return next();
    audit({ kind: 'approval-asked', tool: exec.name, session: sessionOf(exec), args: clip(exec.arguments, 300), reason });
    return { kind: 'ask', reason: `${reason}${watch()}` };
  });
}
