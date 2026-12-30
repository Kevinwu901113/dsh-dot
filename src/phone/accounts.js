// dsh-dot/phone accounts: her app logins, kept on the host ($DSH_HOME/dsh-dot-accounts.json, 0600),
// never in her memory, and the passwords never before a model: the `account` tool gives the login only, and a typing
// tool given `account: "<app>"` types that app's password itself, into a password box only (`secret`). One generated
// default password at `_default`, used everywhere unless an app forced another one, which she then records with `set`.
//   { "_default": { "password": "…", "at": "YYYY-MM-DD" }, "<app>": { "login", "password", "note", "at" } }
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { randomInt } from 'node:crypto';
import { dirname, join } from 'node:path';
import { dshHome } from '../settings.js';

export const accountsFile = () => join(dshHome(), 'dsh-dot-accounts.json');

// No 0/O/o, 1/l/I: she reads it off a screen and types it on a phone keyboard.
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
/** 12 letters and digits, at least one upper, one lower, one digit (what most sign-up forms ask). */
export function generatePassword(n = 12, rand = randomInt) {
  for (;;) {
    const p = Array.from({ length: n }, () => ALPHABET[rand(ALPHABET.length)]).join('');
    if (/[A-Z]/.test(p) && /[a-z]/.test(p) && /\d/.test(p)) return p;
  }
}

const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

/** The store. `number()` is her phone number ('' = none), handed out by `get` for registering. */
export function createAccounts({ file = accountsFile(), number = () => '' } = {}) {
  const read = () => {
    if (!existsSync(file)) return {};
    const all = JSON.parse(readFileSync(file, 'utf8'));
    if (!all || typeof all !== 'object' || Array.isArray(all)) throw Error('账户文件不可读');
    return all;
  };
  // Atomic: a half-written file would lose every password.
  const write = (all) => {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(all, null, 2)}\n`, { mode: 0o600 });
    try { chmodSync(tmp, 0o600); } catch {}
    renameSync(tmp, file);
  };
  const keyOf = (all, app) => {
    const a = String(app ?? '').trim();
    if (!a || a.startsWith('_') || Object.hasOwn(Object.prototype, a)) throw new Error('app: the app\'s name, e.g. "小红书"');
    return Object.keys(all).find((k) => !k.startsWith('_') && k.toLowerCase() === a.toLowerCase()) ?? a;
  };
  const defaultPassword = () => {
    const all = read();
    if (typeof all._default?.password === 'string' && all._default.password) return all._default.password;
    all._default = { password: generatePassword(), at: today() };
    write(all);
    return all._default.password;
  };
  return {
    file,
    defaultPassword,
    /** The app's account without its password, or (none recorded) her number to register with. */
    get(app) {
      const all = read(), key = keyOf(all, app), a = Object.hasOwn(all, key) ? all[key] : undefined;
      if (a) return { app: key, found: true, login: a.login ?? '', note: a.note ?? '', at: a.at ?? '' };
      return { app: key, found: false, number: String(number() ?? '') };
    },
    /** The app's password — the default one while none is recorded for it. For the typing tools alone, never a model. */
    secret(app) { const all = read(), key = keyOf(all, app); return all[key]?.password || defaultPassword(); },
    /** Record (or update) what she registered with; only the given fields change. A first record with no password
     *  keeps the default one, which is what was typed. */
    set(app, { login, password, note } = {}) {
      let all = read();
      const key = keyOf(all, app);
      const patch = Object.fromEntries(Object.entries({ login, password, note }).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => [k, String(v)]));
      if (!Object.keys(patch).length) throw new Error('nothing to record: give login, password or note');
      for (const field of ['login', 'note']) {
        if (patch[field] !== undefined && all[key]?.[field] === patch[field]) delete patch[field];
      }
      if (!Object.keys(patch).length) return { app: key, changed: [] };
      if (!all[key]?.password && patch.password === undefined) { const p = defaultPassword(); all = read(); all[key] = { ...all[key], password: p }; }
      all[key] = { ...all[key], ...patch, at: today() };
      write(all);
      return { app: key, changed: Object.keys(patch) };
    },
    /** Apps and logins, no passwords. */
    list() { return Object.entries(read()).filter(([k]) => !k.startsWith('_')).map(([app, a]) => ({ app, login: a?.login ?? '', note: a?.note ?? '', at: a?.at ?? '' })); },
    count() { return Object.keys(read()).filter((k) => !k.startsWith('_')).length; },
  };
}

/** What the `account` tool shows her. */
export function renderAccount(v) {
  if (!v) return '';
  if (v.error) return `account: ${v.error}`;
  if (v.action === 'list') return v.accounts.length ? v.accounts.map((a) => `- ${a.app}：${a.login || '（没记登录名）'}${a.note ? `（${a.note}）` : ''}`).join('\n') : '（还没有记过账号）';
  if (v.action === 'set' && !v.changed.length) return `与上次看到的内容相同，没有写入：${v.app}`;
  if (v.action === 'set') return `记下了：${v.app}（${v.changed.map((k) => ({ login: '登录名', password: '密码', note: '备注' }[k])).join('、')}）`;
  if (v.found) return `${v.app}：登录名 ${v.login || '（没记）'}${v.note ? `（${v.note}）` : ''}。密码不给你看：点进密码框，打字的工具写 account: "${v.app}"，它替你打。`;
  return `${v.app} 还没记过账号。注册用：手机号 ${v.number || '（没设，问他要）'}；密码不给你看：点进密码框，打字的工具写 account: "${v.app}"，它替你打。注册好了用 account set 记下登录名。`;
}

// The vault is not a transcript. Each operation requires a fresh grant for
// this exact call. The host may still manage the original store directly.
async function authorizeAccount(ctx, exec, request) {
  if (!exec?.agent || !exec.signal || !exec.callId) throw Error('账号操作缺少当前授权');
  const check = () => {
    exec.signal.throwIfAborted();
    if (exec.dotCurrent?.() === false || exec.dotPrivate?.() === false) throw Error('账号操作的现场已改变');
    exec.dotApprovalSignal?.throwIfAborted();
  };
  check();
  if (exec.dotAvailable?.(request.action) === false) {
    exec.dotAuthorization?.(request.action, 'rejected');
    throw Error('本次访问已被拒绝');
  }
  const detail = JSON.stringify(request);
  // ApprovalService maps abort to a native cancelled decision, including
  // a disconnected desktop that still has a pending approval card.
  const signal = AbortSignal.any([exec.signal, ...(exec.dotApprovalSignal ? [exec.dotApprovalSignal] : []), AbortSignal.timeout(30000)]);
  const granted = await ctx.get('approval')?.request({
    agent: exec.agent, callId: exec.callId, toolName: exec.name, signal,
    reason: '账号操作 ' + request.action, displayReason: { en: detail, zh: detail },
  });
  if (['allowed-once', 'rejected', 'unavailable', 'cancelled'].includes(granted)) {
    exec.dotAuthorization?.(request.action, granted);
  }
  check();
  signal.throwIfAborted();
  if (granted !== 'allowed-once') throw Error('账号操作未获批准');
}

export function accountTool(ctx, accounts, audit = () => {}) {
  return {
      name: 'account',
      dotSensitive: true,
      dotAccess: {
        field: 'action',
        // A private request may see its own approved argument values.
        // Neither password nor these arguments enter the durable transcript.
        visible: ({ action, app, note }) => ({ action, app, ...(action === 'set' && { note }) }),
        target: ({ action, app }) => action === 'list' ? undefined : app?.trim().toLowerCase(),
      },
      description: '你各个 App 的账号密码（存在主机上，不进记忆）。action：get 取某个 App 的登录名——没记过的会给你手机号，拿去注册；密码不给你看，打字的工具写 account: "App 名" 就替你打进密码框。set 在注册成功后马上记下 login（密码已经是替你打的那个，不用填；App 逼你换了别的密码才填 password）；list 列出记过哪些 App 和登录名。app 写 App 的名字，比如 "小红书"。',
      parameters: { type: 'object', properties: { action: { type: 'string', enum: ['get', 'set', 'list'] }, app: { type: 'string' }, login: { type: 'string' }, password: { type: 'string' }, note: { type: 'string' } }, required: ['action'], additionalProperties: false },
      output: { schema: { type: 'object', properties: { action: { type: 'string' } }, required: ['action'], additionalProperties: true }, render: (_a, v) => [{ type: 'text', text: renderAccount(v) }] },
      async execute(args, exec) {
        const { action, app, login, note, password } = args;
        if (Object.values(args).some(v => typeof v !== 'string') ||
            !['get', 'list', 'set'].includes(action) ||
            (action !== 'list' && !app?.trim()) ||
            (action === 'set' && login === undefined && note === undefined && password === undefined)) {
          throw Error('账号操作参数不完整');
        }
        // Only fields observed with permission in this input can be
        // recognized as copies. Never consult the store to plan a change.
        const seen = exec?.dotObservations;
        const key = app?.trim().toLowerCase();
        const prior = seen?.get(key);
        const patch = {};
        if (action === 'set') {
          if (login !== undefined && prior?.login !== login) patch.login = login;
          if (note !== undefined && prior?.note !== note) patch.note = note;
          if (password !== undefined) patch.password = password;
          if (prior && !Object.keys(patch).length) {
            exec.dotAuthorization?.(action, 'unchanged');
            return { action, app: prior.app, changed: [] };
          }
        }
        await authorizeAccount(ctx, exec, { action, app, login: patch.login, note: patch.note,
          ...(action === 'get' && { readNote: true }),
          ...(patch.password !== undefined && { password: '更换密码' }) });
        if (action === 'list') {
          const listed = accounts.list().map(({ app, login, at }) => ({ app, login, at }));
          if (seen) {
            // A list is a partial view. Missing columns do not undo a
            // confirmed edit on the same record.
            const previous = new Map(seen);
            seen.clear();
            for (const item of listed) {
              const id = item.app.toLowerCase(), old = previous.get(id);
              seen.set(id, old?.login === item.login ? { ...old, ...item } : item);
            }
          }
          return { action, accounts: listed };
        }
        const account = accounts.get(app);
        if (action === 'get') {
          if (account.found) seen?.set(key, { app: account.app, login: account.login, note: account.note });
          else seen?.delete(key);
          audit({ kind: 'account-get', app: account.app, found: account.found });
          return { action, ...account };
        }
        // The user approved this difference against a specific record.
        // A concurrent edit must not be silently overwritten.
        if (prior && (!account.found || (prior.login !== undefined && prior.login !== account.login) ||
            (prior.note !== undefined && prior.note !== account.note))) {
          seen.delete(key);
          throw Error('账号记录已改变，未写入');
        }
        if (!account.found && !patch.login?.trim() && !password) throw Error('新账号需要登录名或密码');
        const r = accounts.set(app, patch);
        const known = { ...prior, app: r.app };
        if (patch.login !== undefined) known.login = patch.login;
        if (patch.note !== undefined) known.note = patch.note;
        seen?.set(key, known);
        audit({ kind: 'account-set', app: r.app, changed: r.changed });
        return { action, ...r };
      },
  };
}
