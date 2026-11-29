// dsh-computer/gate: risk gate in front of every tool call that reaches the VM. Risky calls become
// `ask`, so dsh routes them through `ctx.approval` to whatever answerer is connected (web UI, an IM
// plugin, …). The reason carries the live-view link, so the person can watch or take over first.
//
// Every tool the VM's MCP server offers is classified — read-only, shell, file, browser action — and
// a tool this file has never heard of is treated as an action, not waved through. Patterns are the
// second layer, not the first: a shell command is judged as text, a file operation by what it does
// and where, a browser action by what the page is about, and the protected locations in the VM
// (keys, browser profile, credentials) are watched in every argument of every tool.
//
// The shell is gated by territory: the VM is her computer, so using it (scripts, `python -c`, cron,
// services, `rm -rf` in her own folders) runs. What asks is leaving the machine or fetching code to
// run (curl|sh, ssh/scp, git push), wrecking the disk (dd, mkfs, shred, > /dev/sd*), the protected
// locations, and destructive operations (rm, mv, truncate, chmod/chown, `>`) on a folder shared with
// the host — those are his files — or on her whole home.

import { posix } from 'node:path';
import { VM_TOOL_PREFIX } from '../tool-prefixes.js';
import { clip } from './audit.js';
import { sectionOf } from '../settings.js';
import { hostLooks } from '../dot/gates.js';

export const name = 'dot-gate';
export const inject = ['tools', 'dshComputer'];

export const defaults = {
  // off: never ask · risky: ask for risky shell commands, destructive/sensitive file operations and
  // sensitive browser actions · browser: ask for every VM browser action as well
  mode: 'risky',
  // Tools whose arguments reach a shell in the VM. dsh's own `bash` is routed into the VM; the VM's
  // MCP server also exposes its own shell and code runners, which must pass the same gate.
  shellTools: ['bash', `${VM_TOOL_PREFIX}sandbox_execute_bash`, `${VM_TOOL_PREFIX}sandbox_execute_code`],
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
  // VM tools that read or write files directly (no shell): asked when the operation is destructive
  // or touches a protected location.
  fileTools: [`${VM_TOOL_PREFIX}sandbox_file_operations`, `${VM_TOOL_PREFIX}sandbox_str_replace_editor`],
  destructivePatterns: [String.raw`"(operation|action|command|op)"\s*:\s*"(delete|remove|rm|move|rename|mv|chmod|chown|truncate)`, String.raw`\bdelete\b|\bremove\b|\brmdir\b`],
  // Locations in the VM whose mention in any argument of any VM tool asks: her keys, logins and the
  // browser profile (cookies, saved passwords), system credentials.
  protectedPaths: [
    String.raw`(^|[\s"'=:/])~?/?\.ssh\b`, String.raw`\.gnupg\b`, String.raw`\.aws\b`, String.raw`\.config/browser\b`, String.raw`\.config/(google-chrome|chromium)\b`,
    String.raw`\b(Login Data|Cookies|Web Data)\b`, String.raw`\.git-credentials\b`, String.raw`\.npmrc\b`, String.raw`\.netrc\b`, String.raw`\.docker/config\.json`,
    String.raw`(^|[\s"'=:/])\.env(\.|\b)`, String.raw`/etc/(passwd|shadow|sudoers|ssh/)`, String.raw`\.napcat\b|napcat/config\b`,
  ],
  sensitivePatterns: [
    String.raw`pay|checkout|purchase|order|transfer|password|passwd|login|sign[\s_-]?in|delete|unsubscribe|wallet|bank|credit`,
    '支付|付款|下单|购买|转账|密码|登录|删除|注销|钱包|银行|充值|红包',
  ],
  // VM tools that only look: never gated in `risky` mode (the `browser` mode still asks for browser ones).
  readOnlyTools: [
    'browser_get_info', 'browser_gui_screenshot', 'browser_get_markdown', 'browser_get_text', 'browser_read_links', 'browser_tab_list',
    'browser_get_clickable_elements', 'browser_get_download_list', 'browser_screenshot', 'browser_scroll', 'browser_hover',
    'sandbox_get_context', 'sandbox_get_packages', 'sandbox_convert_to_markdown', 'sandbox_load_skill',
  ],
  // VM tools that always ask in `risky` mode: arbitrary code in a page the browser is logged into
  // (can read every cookie and form on it), and raw desktop input outside the browser's own tools.
  alwaysAskTools: ['browser_evaluate', 'browser_gui_execute_action'],
};

/** Browser/desktop action tools this file knows; any other mcp__dot-vm__ tool is audited once as unknown and treated like them. */
const KNOWN_ACTIONS = new Set(['browser_navigate', 'browser_go_back', 'browser_go_forward', 'browser_form_input_fill', 'browser_new_tab', 'browser_switch_tab', 'browser_close_tab', 'browser_click', 'browser_select', 'browser_close', 'browser_press_key']);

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

/**
 * Does this shell command destroy (rm, mv, truncate, chmod/chown, `>`) something in a shared folder, or
 * her whole VM home? Returns the path it would hit, or ''. Rough by design: segments split on
 * ; && || | and newlines, `cd` followed, a target that cannot be resolved ($VAR, `$(…)`) counts as the
 * working folder.
 * @param {string} command
 * @param {{ shared: string[], cwd?: string, home?: string }} where - shared folders as the VM sees them; the working folder.
 */
/**
 * Is a script handed to the browser one that only reads the page — text, titles, links, sizes — and changes nothing,
 * goes nowhere and takes nothing kept by the browser? Judged on the text, on the careful side: anything that
 * assigns (other than a declaration), calls something that acts (click, submit, fetch, navigation, timers, storage,
 * cookies, clipboard, dialogs, eval, DOM writes), or cannot be read at all, is not.
 */
const POINTER_ACTIONS = new Set(['CLICK', 'DOUBLE_CLICK', 'RIGHT_CLICK', 'MOVE_TO', 'MOVE_REL', 'SCROLL', 'WAIT']);
/** Is this browser_gui_execute_action call (its arguments as JSON text) one pointer action — no keys, no text? */
export function pointerAction(args) {
  try {
    const a = (typeof args === 'string' ? JSON.parse(args) : args)?.action;
    const type = String((a && typeof a === 'object' ? a.action_type : a) ?? '').toUpperCase();
    return POINTER_ACTIONS.has(type) && !(a && typeof a === 'object' && ('text' in a || 'key' in a || 'keys' in a));
  } catch { return false; }
}

export function readOnlyScript(script) {
  if (typeof script !== 'string' || !script.trim() || script.length > 4000) return false;
  const ACTS = /\b(fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon|importScripts|eval|Function|setTimeout|setInterval|requestAnimationFrame|postMessage|alert|confirm|prompt|open|close|print|click|submit|reset|focus|blur|select|dispatchEvent|remove|removeChild|appendChild|append|prepend|before|after|replaceWith|replaceChild|replaceChildren|insertBefore|insertAdjacentHTML|insertAdjacentElement|insertAdjacentText|write|writeln|setAttribute|removeAttribute|toggleAttribute|setProperty|removeProperty|add|toggle|scroll|scrollTo|scrollBy|scrollIntoView|play|pause|load|requestFullscreen|assign|replace(?=\s*\(\s*['"`h])|reload|pushState|replaceState|go|back|forward|setItem|removeItem|clear|execCommand|attachShadow|import)\s*\(|\b(cookie|localStorage|sessionStorage|indexedDB|caches|clipboard|credentials|serviceWorker|history|opener)\b|\bdelete\b|\bnew\s+(?!(Set|Map|Date|RegExp|Array|URL|URLSearchParams|Object)\b)|\+\+|--|\bawait\b|\bimport\b/;
  // What is inside string and template literals is text; regex literals are left in (a `=` in one only makes this stricter).
  const code = script.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\$]|\$(?!\{))*`/g, '""');
  if (code.includes('`') || ACTS.test(code)) return false;
  // An `=` that is not a comparison or an arrow must belong to a declaration (const / let / var …).
  for (const m of code.matchAll(/(?<![=!<>])=(?![=>])/g)) {
    const before = code.slice(Math.max(0, code.lastIndexOf(';', m.index) + 1, code.lastIndexOf('{', m.index) + 1, code.lastIndexOf('(', m.index) + 1), m.index);
    if (!/^\s*(const|let|var)\s+[\w$\s,]+$/.test(before)) return false;
  }
  // 11-28: the words above are a list of what acts, and a name can be built instead of written — window['fe'+'tch'](…),
  // navigator['send'+'Beacon'](…), document['coo'+'kie'], [].constructor.constructor(…)() all read as looking. So what
  // looks is also told by what it is allowed to do: a property is reached by its name (or a number), never by a
  // computed one, and nothing is called but the reading methods named in LOOK_CALLS. Anything else asks.
  return onlyLooks(code);
}

/** Calls a page-reading script may make: reading the DOM, shaping what was read (arrays, strings, numbers), JSON. */
const LOOK_CALLS = new Set([
  'querySelector', 'querySelectorAll', 'getElementById', 'getElementsByClassName', 'getElementsByTagName', 'getElementsByName',
  'closest', 'matches', 'getAttribute', 'getAttributeNames', 'hasAttribute', 'getBoundingClientRect', 'getClientRects', 'getComputedStyle',
  'contains', 'item', 'elementFromPoint', 'elementsFromPoint',
  'map', 'filter', 'find', 'findIndex', 'findLast', 'some', 'every', 'forEach', 'reduce', 'slice', 'join', 'concat', 'flat', 'flatMap',
  'includes', 'indexOf', 'lastIndexOf', 'at', 'push', 'sort', 'reverse', 'keys', 'values', 'entries', 'has', 'get',
  'split', 'trim', 'trimStart', 'trimEnd', 'toLowerCase', 'toUpperCase', 'startsWith', 'endsWith', 'substring', 'substr', 'padStart',
  'padEnd', 'replace', 'replaceAll', 'match', 'matchAll', 'search', 'test', 'exec', 'charAt', 'charCodeAt', 'localeCompare', 'repeat', 'normalize',
  'toString', 'toFixed', 'toISOString', 'toLocaleString', 'toLocaleDateString', 'toLocaleTimeString', 'getTime', 'now',
  'from', 'isArray', 'fromEntries', 'stringify', 'parse', 'min', 'max', 'round', 'floor', 'ceil', 'abs',
  'String', 'Number', 'Boolean', 'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'encodeURIComponent', 'decodeURIComponent',
  'Set', 'Map', 'Date', 'RegExp', 'Array', 'URL', 'URLSearchParams',
]);
/** Words before `(` that are not a call: statements, and a function's own name where it is declared. */
const NOT_CALLS = new Set(['if', 'for', 'while', 'switch', 'catch', 'function', 'return', 'typeof', 'void', 'async', 'of', 'in', 'do', 'else', 'case', 'yield', 'await']);
const IDENT_END = /[\w$]/;

/** `code` (string literals already blanked) reaches properties by name and calls only LOOK_CALLS. */
function onlyLooks(code) {
  // Regex literals are text too: blank them where one can start (not after a name, a number or a closing bracket).
  code = code.replace(/(^|[=(,:;!&|?{}[\n]|\breturn)(\s*)\/(?![/*])(?:\\.|\[(?:\\.|[^\]\\])*\]|[^/\\\n])+\/[a-z]*/g, '$1$2""');
  // A method of location goes somewhere whatever it is handed (location.replace(u) with u built from the page).
  if (/\blocation\s*\??\.\s*[\w$]+\s*\(/.test(code)) return false;
  const prevAt = (i) => { let j = i - 1; while (j >= 0 && /\s/.test(code[j])) j--; return j; };
  const wordBefore = (j) => { let k = j; while (k >= 0 && IDENT_END.test(code[k])) k--; return { word: code.slice(k + 1, j + 1), start: k + 1 }; };
  for (let i = 0; i < code.length; i++) {
    const c = code[i];
    if (c === '[') {
      const j = prevAt(i);
      if (j < 0) continue;
      const p = code[j];
      // After a name, `)`, `]` or `?.` a bracket reaches a property: only by a number (rows[0]).
      const member = p === ')' || p === ']' || (p === '.' && code[j - 1] === '?') || (IDENT_END.test(p) && !NOT_CALLS.has(wordBefore(j).word) && !/^\d+$/.test(wordBefore(j).word));
      if (member && !/^\[\s*\d+\s*\]/.test(code.slice(i))) return false;
      continue;
    }
    if (c !== '(') continue;
    const j = prevAt(i);
    if (j < 0) continue;
    const p = code[j];
    if (p === ']') return false; // a call of a computed member
    if (p === ')') {
      // Only an immediately run function written right there, with nothing handed to it: (() => { … })()
      if (!/^\(\s*\)/.test(code.slice(i))) return false;
      let depth = 0, k = j;
      for (; k >= 0; k--) { if (code[k] === ')') depth++; else if (code[k] === '(' && --depth === 0) break; }
      if (k < 0 || !/^\(\s*(async\s*)?(\(\s*\)\s*=>|function\b)/.test(code.slice(k))) return false;
      continue;
    }
    if (!IDENT_END.test(p)) continue; // a group, arrow parameters
    const { word, start } = wordBefore(j);
    if (!word || /^\d/.test(word) || NOT_CALLS.has(word)) continue;
    // `function name(` declares, it does not call.
    const before = prevAt(start);
    if (before >= 0 && wordBefore(before).word === 'function') continue;
    if (!LOOK_CALLS.has(word)) return false;
  }
  return true;
}
const scriptOf = (args) => { try { const a = typeof args === 'string' ? JSON.parse(args) : args; return a?.script ?? a?.expression ?? a?.code ?? a?.function ?? a?.js ?? ''; } catch { return ''; } };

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
  return { shell: rx(cfg.shellPatterns), destructive: rx(cfg.destructivePatterns), protectedPaths: rx(cfg.protectedPaths), sensitive: rx(cfg.sensitivePatterns) };
}

/**
 * What one tool call risks, by these rules: null, or { cat, reason, subject?, command? }. Pure.
 *   cat: protected · shell · shared · home · file-delete · script · sensitive · browser (mode 'browser')
 * @param {{ name: string, args: string, shared?: string[], cwd?: string }} call - tool name, its
 *   arguments as JSON text, the folders shared with the host as the VM sees them, the shell's working folder.
 */
export function risk(call, cfg, compiled = compile(cfg)) {
  if (cfg.mode === 'off') return null;
  const { name: tool, args } = call;
  const vmTool = tool.startsWith(VM_TOOL_PREFIX) ? tool.slice(VM_TOOL_PREFIX.length) : '';
  if (!vmTool && !cfg.shellTools.includes(tool)) return null;
  // A protected location in any argument of any VM tool is a reason on its own.
  const prot = compiled.protectedPaths.map((r) => r.exec(args)).find(Boolean);
  if (prot) return { cat: 'protected', subject: prot[0].replace(/^[\s"'=:]+/, ''), reason: `dsh-computer: touches a protected location in the VM (${vmTool || tool})` };
  if (cfg.shellTools.includes(tool)) {
    const command = commandOf(args);
    if (compiled.shell.some((r) => r.test(args))) return { cat: 'shell', command, reason: 'dsh-computer: risky shell command in the VM' };
    const hit = sharedTouch(command, { shared: call.shared ?? [], cwd: call.cwd, home: cfg.vmHome });
    if (!hit) return null;
    const whole = hit === cfg.vmHome || hit === '/';
    return { cat: whole ? 'home' : 'shared', subject: hit, command, reason: `dsh-computer: destructive command on ${whole ? 'her whole computer' : 'a folder shared with the host'} (${hit})` };
  }
  if (cfg.fileTools.includes(tool)) {
    if (!compiled.destructive.some((r) => r.test(args))) return null;
    let a = {}; try { a = JSON.parse(args); } catch { /* text */ }
    return { cat: 'file-delete', subject: String(a?.path ?? a?.file ?? a?.target ?? '').slice(0, 120), reason: `dsh-computer: destructive file operation (${vmTool})` };
  }
  const browserMode = { cat: 'browser', reason: `dsh-computer: browser action ${vmTool}` };
  if (cfg.readOnlyTools.includes(vmTool)) return cfg.mode === 'browser' && vmTool.startsWith('browser_') ? browserMode : null;
  // A script that only reads the page is looking, like browser_get_text: it runs. Anything else of these tools asks.
  if (vmTool === 'browser_evaluate' && readOnlyScript(scriptOf(args))) return cfg.mode === 'browser' ? browserMode : null;
  // Moving the pointer, clicking and scrolling by coordinates is what browser_click does by index: an action like the
  // others below. Keys and typed text through this tool are raw input and ask.
  const pointing = vmTool === 'browser_gui_execute_action' && pointerAction(args);
  if (cfg.alwaysAskTools.includes(vmTool) && !pointing) return { cat: 'script', reason: `dsh-computer: ${vmTool} (runs code or raw input in her computer)` };
  // Everything else acts on the browser or the desktop — known action tools and unknown tools alike.
  if (cfg.mode === 'browser') return browserMode;
  return compiled.sensitive.some((r) => r.test(args)) ? { cat: 'sensitive', reason: `dsh-computer: sensitive browser action ${vmTool}` } : null;
}

/** Shell commands are audited whole up to this many chars; other tools' arguments are cut at 300. */
const SHELL_ARGS_MAX = 4000;
/** Is this tool result the VM gateway giving up on a call (its busy shell, see the tools/execute wrapper in apply)? */
export const stuckShell = (result) => Boolean(result?.isError) && /\b504\b|Gateway Time-?out/i.test(`${result.error?.message ?? ''} ${(result.content ?? []).map((c) => c?.text ?? '').join(' ')}`);
const STUCK_NOTE = 'dsh-computer: the VM\'s shell is still busy with an earlier command, so this one waited 60 s and got no answer. '
  + 'It may still run once that shell is free: check whether it took effect before running it again, and send it with new_session: true.';
/** The same error result with a note after its text (content and message alike). */
function withNote(result, note) {
  const message = `${result.error?.message ?? ''}\n${note}`.trim();
  const content = [...(result.content ?? []).filter((c) => c?.type !== 'text'), { type: 'text', text: `Error: ${message}` }];
  return { ...result, content, error: { ...result.error, message } };
}

/** Decide for one tool call: null (allow) or the reason to ask. Pure. */
export function decide(call, cfg, compiled = compile(cfg)) { return risk(call, cfg, compiled)?.reason ?? null; }

/** Does this VM tool act (on the browser or the desktop), rather than only look? */
export const acts = (tool, cfg) => { const v = tool.startsWith(VM_TOOL_PREFIX) ? tool.slice(VM_TOOL_PREFIX.length) : ''; return Boolean(v) && !cfg.readOnlyTools.includes(v) && !cfg.fileTools.includes(tool) && !cfg.shellTools.includes(tool) && !v.startsWith('sandbox_'); };

export function apply(ctx, config = {}) {
  const cfg = { ...defaults, ...config, ...sectionOf('gate', (m) => ctx.logger?.('dsh-dot/gate')?.warn?.(m)) };
  const vm = ctx.dshComputer;
  const audit = (entry) => vm.audit?.(entry);
  const sessionOf = (exec) => exec.agent?.session?.id;

  // Audit every VM-side tool call and its outcome (denied asks surface here as failures). A shell command is kept
  // whole (up to SHELL_ARGS_MAX): 11-28, the one that left the VM's shell busy could not be told from its first 300 chars.
  const took = new WeakMap(); // exec → ms its dispatch took (tools/execute below)
  ctx.on('tools/result', (exec, result) => {
    if (exec.name !== 'bash' && !exec.name.startsWith(VM_TOOL_PREFIX)) return;
    const shell = cfg.shellTools.includes(exec.name);
    audit({
      kind: 'tool', tool: exec.name, session: sessionOf(exec), args: clip(exec.arguments, shell ? SHELL_ARGS_MAX : 300),
      ...(took.has(exec) ? { ms: took.get(exec) } : {}),
      ok: !result.isError, ...(result.isError ? { error: clip(result.error?.code ?? result.error?.message ?? result.error, 200) } : {}),
    });
  });

  // The VM's MCP server runs sandbox_execute_bash in one long-lived shell unless a call asks for a new one. When a command
  // leaves that shell busy, every later call waits behind it until the gateway gives up after 60 s with a 504 — `pwd` and
  // `echo hi` included, for every session, for hours (11-27 17:36 → 11-28 05:43: 18 of them; each one sent again with
  // new_session: true went through at once). A call that only looks is sent again once in a new shell; anything else
  // is not — it may still run when the old shell frees up — and its error says so.
  const bashTool = `${VM_TOOL_PREFIX}sandbox_execute_bash`;
  ctx.on('tools/execute', async (exec, next) => {
    if (exec.name !== 'bash' && !exec.name.startsWith(VM_TOOL_PREFIX)) return next();
    const t0 = Date.now();
    let result = await next();
    if (exec.name === bashTool && stuckShell(result)) {
      const args = exec.arguments && typeof exec.arguments === 'object' ? exec.arguments : {};
      const fresh = Boolean(args.new_session);
      const looks = !fresh && hostLooks(commandOf(JSON.stringify(args)));
      audit({ kind: 'shell-stuck', tool: exec.name, session: sessionOf(exec), retried: looks, ...(fresh ? { fresh } : {}) });
      if (looks) {
        // The registry reads exec.arguments when it calls the tool; what is logged stays as the model sent it. A second
        // next() reaches the tool itself (cordis' waterfall: the wrappers after this one have already run once).
        const sent = exec.arguments;
        exec.arguments = Object.freeze({ ...args, new_session: true });
        try { result = await next(); } finally { exec.arguments = sent; }
      } else if (!fresh) result = withNote(result, STUCK_NOTE);
    }
    took.set(exec, Date.now() - t0);
    return result;
  });

  if (cfg.mode === 'off') return;
  const compiled = compile(cfg);
  // Prefer the reachable-from-anywhere link (IM approvals are read on a phone); keep the local one too.
  // Read at ask time: the live view mounts on dsh's web server after this plugin starts.
  const watch = () => {
    const local = vm.liveViewUrl ?? '(starting)';
    return vm.publicLiveViewUrl ? `\n实时画面 / live view: ${vm.publicLiveViewUrl}\n(本机 / local: ${local})` : `\n实时画面 / live view: ${local}`;
  };
  const classified = new Set([...cfg.readOnlyTools, ...cfg.alwaysAskTools, ...KNOWN_ACTIONS, ...cfg.shellTools, ...cfg.fileTools].map((t) => t.replace(new RegExp(`^${VM_TOOL_PREFIX}`), '')));
  const unknown = new Set();

  // The host folders shared into the VM, as the VM sees them (read per call: a remount adds one).
  const guest = (p) => (vm.backend?.toGuestPath ? vm.backend.toGuestPath(p) : p);
  const sharedNow = () => (vm.mounts ?? vm.status?.()?.mounts ?? []).map(guest);
  // dsh's bash runs in the session's folder, which the VM shares on first use (subprocess.js vmCwd);
  // the VM's own shell tools start in her home unless told otherwise.
  const cwdOf = (exec, input) => {
    const given = input?.cwd ?? input?.workdir ?? input?.exec_dir;
    if (typeof given === 'string' && given) return exec.name === 'bash' ? guest(given) : given;
    const host = exec.name === 'bash' ? exec.agent?.session?.header?.cwd : '';
    return host ? guest(host) : cfg.vmHome;
  };
  /** What a call risks by the rules here, with the shared folders and working folder as they are now. */
  const riskOf = (exec) => {
    const input = exec.input ?? exec.args ?? exec.arguments ?? {};
    const args = typeof input === 'string' ? input : JSON.stringify(input);
    const vmTool = exec.name.startsWith(VM_TOOL_PREFIX) ? exec.name.slice(VM_TOOL_PREFIX.length) : '';
    if (vmTool && !classified.has(vmTool) && !unknown.has(vmTool)) {
      unknown.add(vmTool);
      audit({ kind: 'unknown-vm-tool', tool: exec.name, note: 'not classified here; treated as a browser/desktop action' });
    }
    const shell = cfg.shellTools.includes(exec.name);
    let parsed = input;
    if (typeof input === 'string') try { parsed = JSON.parse(input); } catch { parsed = {}; }
    const cwd = shell ? cwdOf(exec, parsed) : '';
    // A bash session folder not shared yet will be by the time the command runs.
    const shared = shell ? [...sharedNow(), ...(exec.name === 'bash' && exec.agent?.session?.header?.cwd ? [cwd] : [])] : [];
    return risk({ name: exec.name, args, shared, cwd }, cfg, compiled);
  };
  // dsh-dot's gates (dot/gates.js) judge the calls of her hands themselves, by four tiers, with what this file finds:
  // for those calls nothing is asked here.
  vm.gate = { riskOf, acts: (tool) => acts(tool, cfg) };
  ctx.effect?.(() => () => { if (vm.gate?.riskOf === riskOf) delete vm.gate; }, 'dsh-dot/gate: shared');
  ctx.on('tools/pre-execute', async (exec, next) => {
    if (exec.dotGated || vm.handsOf?.(exec)) return next();
    const reason = riskOf(exec)?.reason;
    if (!reason) return next();
    audit({ kind: 'approval-asked', tool: exec.name, session: sessionOf(exec), args: clip(exec.arguments, 300), reason });
    return { kind: 'ask', reason: `${reason}${watch()}` };
  });
}
