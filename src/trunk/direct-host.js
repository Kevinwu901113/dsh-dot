// DSH's files and calendar live outside the model. The old id is a delivery
// address, never a reason to start its old loop or replay its inbox.
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { FILE_TOOLS, pathRefusal } from './files.js';
import { directStorage } from './direct-storage.js';
import { scheduleEvent, scheduleRefusal } from './clock.js';
import { typedEvent, placeKey } from './channel.js';

function currentCall(exec) {
  exec.signal.throwIfAborted();
  if (exec.dotCurrent?.() === false) throw Error('现场已改变，操作未提交');
}

const string = { type: 'string', required: true };
const result = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => [{ type: 'text', text: value.text ?? JSON.stringify(value) }],
};
const fileArgs = {
  read: { offset: { type: 'integer' }, limit: { type: 'integer' } },
  write: { content: string },
  edit: { old_string: string, new_string: string, replace_all: { type: 'boolean' } },
};
const fileHelp = {
  read: '读自己文件夹里的 UTF-8 文本，按行返回，offset 从 1 开始。',
  write: '在自己的文件夹内创建或完整替换一个 UTF-8 文本文件。',
  edit: '替换自己文件夹里的原文。默认只允许一个匹配，replace_all 可替换全部。',
};

// The preset's file tools assume a live Session working-directory projection.
// Use the same host fs, policy and observation hooks with a fixed directory.
function fileTool(ctx, herDir, name) {
  return defineTool({
    name, description: fileHelp[name], parameters: { file_path: string, ...fileArgs[name] }, output: result,
    async execute(args, exec) {
      const fs = ctx.get('fs');
      const deny = pathRefusal(herDir, name, args);
      if (deny) throw Error(deny);
      const target = await fs.resolve(args.file_path, { cwd: herDir, signal: exec.signal });
      const path = fs.processPath(target);
      const outside = pathRefusal(herDir, name, { file_path: path });
      if (outside || !path || resolve(path) === resolve(herDir)) throw Error(outside || '请指定文件');
      const observe = version => ctx.emit('fs/observed', target, { kind: 'present', version }, exec);
      if (name === 'read') {
        if ((args.offset ?? 1) < 1 || (args.limit ?? 1) < 1) throw Error('行号和行数从 1 开始');
        const info = await fs.stat(target, exec.signal);
        if (!info) {
          ctx.emit('fs/observed', target, { kind: 'absent' }, exec);
          throw Error('文件不存在');
        }
        if (info.type !== 'file' || info.size > 2 * 1024 * 1024) throw Error('只读普通文本文件，最多 2 MiB');
        // Only an authorised, ordinary file can be observed as an open input.
        // Its contents and version are still unknown.
        currentCall(exec);
        exec.dotObserve?.();
        const data = await fs.readText(target, exec.signal);
        // Publish a file observation only if the content and the observed
        // version belong to the same stable read.
        const after = await fs.stat(target, exec.signal);
        exec.signal.throwIfAborted();
        const current = exec.dotCurrent?.() !== false;
        if (!current && !exec.dotRetainRead?.()) throw Error('现场已改变，操作未提交');
        if (info.version == null || (after && after.version == null)) throw Error('无法核验读取的文件版本');
        if (!after || after.type !== 'file' || after.size !== info.size || after.version !== info.version)
          throw Error('读取期间文件发生变化，未取得一致版本');
        // An interrupted read may return the bytes already acquired for
        // this reader. Do not mint a fresh write observation for them.
        if (current) observe(info.version);
        const lines = data.split(/\r?\n/);
        const start = (args.offset ?? 1) - 1;
        const end = Math.min(lines.length, start + (args.limit ?? 2000));
        let text = '';
        let i = start;
        for (; i < end; i++) {
          const row = `${i + 1}\t${lines[i]}\n`;
          if (text.length + row.length > 64000) {
            if (!text) return { text: row.slice(0, 64000) + '（本行过长，后文省略）' };
            break;
          }
          text += row;
        }
        return { text: text + (i < lines.length ? `（还有内容，下一行 ${i + 1}）` : '（文件末尾）') };
      }
      const policy = ctx.get('sandboxPolicy')?.resolve({ session: exec.agent?.session, parent: exec.parent?.token });
      if (fs.sandboxMode !== undefined && !policy) throw Error('宿主文件权限不可用');
      const intent = await ctx.waterfall(`fs/${name}-intent`, target, exec, () => undefined);
      currentCall(exec);
      const refused = pathRefusal(herDir, name, { file_path: path });
      if (refused) throw Error(refused);
      const outcome = name === 'write'
        ? await fs.writeText(target, args.content, intent, exec.signal, policy)
        : await fs.editText(target, {
          oldString: args.old_string, newString: args.new_string, replaceAll: args.replace_all ?? false,
        }, intent, exec.signal, policy);
      observe(outcome.version);
      return { text: `${name === 'write' ? '已写入' : '已编辑'} ${path}` };
    },
  });
}

const target = { type: 'string', enum: ['this_session'] };
const fields = { title: { type: 'string' }, prompt: { type: 'string' }, rrule: { type: 'string' }, target };
const scheduleArgs = {
  schedule_create: { title: string, prompt: string, rrule: string, target: { ...target, required: true } },
  schedule_list: { active: { type: 'boolean' }, limit: { type: 'integer' }, offset: { type: 'integer' } },
  schedule_view: { id: string },
  schedule_edit: { id: string, action: { ...string, enum: ['update', 'delete'] }, ...fields,
    active: { type: 'boolean' }, expectedUpdatedAt: { type: 'string' } },
};
const scheduleHelp = {
  schedule_create: '设置给自己的提醒。target 写 this_session，rrule 使用宿主的 RRULE 格式。',
  schedule_list: '查看发给自己的提醒。',
  schedule_view: '按 id 查看自己的提醒。',
  schedule_edit: '更新、暂停、恢复或删除自己的提醒。只有当前会话可作为目标。',
};

// The Host catalog covers *all* sessions. Never return the unfiltered page,
// and bind a mutation to the version that was checked for ownership.
function calendarTool(ctx, name, id, anchor, binding) {
  const destination = { kind: 'session', sessionId: id };
  const ours = entry => entry?.target?.kind === 'session' && entry.target.sessionId === id && binding(entry.id);
  return defineTool({
    name, description: scheduleHelp[name], parameters: scheduleArgs[name], output: result,
    async execute(args, exec) {
      const schedule = ctx.get('schedule');
      const deny = scheduleRefusal(name, args);
      if (deny) throw Error(deny);
      const signal = exec.signal;
      if (name === 'schedule_create') {
        if (args.target !== 'this_session') throw Error('请选择 this_session');
        await anchor(signal);
        currentCall(exec);
        return schedule.create({ title: args.title, prompt: args.prompt,
          timing: { kind: 'rrule', rrule: args.rrule }, target: destination }, id, signal);
      }
      if (name === 'schedule_list') {
        if ((args.offset ?? 0) < 0 || (args.limit ?? 1) < 1 || args.limit > 500) throw Error('页码或查询数量无效');
        const items = [];
        let offset = 0;
        for (;;) {
          signal.throwIfAborted();
          const page = await schedule.list({ active: args.active, limit: 500, offset });
          items.push(...page.items.filter(ours));
          offset += page.items.length;
          if (!page.items.length || offset >= page.total) break;
        }
        const start = args.offset ?? 0, limit = args.limit ?? 100;
        const page = items.slice(start, start + limit);
        return { items: page, shown: page.length, total: items.length, offset: start, limit };
      }
      const current = await schedule.view({ id: args.id });
      if (!ours(current)) throw Error('找不到自己的提醒');
      if (name === 'schedule_view') return current;
      const { action, id: task, expectedUpdatedAt = current.updatedAt, rrule, target: to, ...patch } = args;
      if (action === 'delete' && (rrule !== undefined || to !== undefined || Object.keys(patch).length)) {
        throw Error('删除提醒只接受 id 和版本');
      }
      if (rrule !== undefined) patch.timing = { kind: 'rrule', rrule };
      if (to !== undefined) patch.target = destination;
      if (!expectedUpdatedAt) throw Error('提醒没有可核实的版本');
      currentCall(exec);
      return schedule.edit({ id: task, action, expectedUpdatedAt, ...(action === 'update' && { patch }) }, id, signal);
    },
  });
}

function reminder(message, store, qq) {
  const owner = placeKey('owner', qq()?.owner);
  const places = store.get('set') ?? {}, speakers = store.get('reminderOwners') ?? {};
  const bound = new Set();
  const event = scheduleEvent(message, id => {
    const to = Object.hasOwn(places, id) ? places[id] : '';
    const speaker = Object.hasOwn(speakers, id) ? speakers[id] : '';
    if (speaker) bound.add(speaker);
    if (speaker && speaker !== owner) return '';
    if (!speaker && to === 'owner') return '';
    return to;
  }, qq()?.owner);
  if (event.kind !== 'reminder') event.replyTo = '';
  if (bound.size === 1) event.speaker = [...bound][0];
  if (bound.size > 1 || [...bound].some(speaker => speaker !== owner)) {
    event.replyTo = '';
    event.text = '有提醒到点，原来的账号绑定已改变，不能转给当前账号。';
    event.speaker = [...bound].find(speaker => speaker !== owner);
  }
  return event;
}

/** Mount only the two native ingress boundaries. Neither one can run a model. */
export function createDirectHost(ctx, { scope, herDir, store, deliver, logger, audit = () => {}, qq = () => undefined }) {
  const legacy = store.get('session');
  const id = legacy || store.get('directId');
  if (!id || scope.key.session.id !== id) throw Error('Dot host identity mismatch');
  const off = [], pending = new Set(), fresh = new WeakMap();
  let closed = false, opening;
  const on = (name, fn) => off.push(ctx.on(name, fn, { prepend: true }));
  const active = () => {
    if (closed || (store.get('session') || store.get('directId')) !== id) throw Error('Dot host detached');
  };
  const checked = header => {
    if (header?.id !== id || header.parentSession || header.delegationDepth ||
        header.origin === 'subagent' || (header.agentPreset && header.agentPreset !== 'dot-chat') ||
        !header.cwd || realpathSync(header.cwd) !== realpathSync(herDir)) throw Error('Dot session identity mismatch');
  };
  const track = work => {
    pending.add(work);
    work.then(() => pending.delete(work), err => {
      pending.delete(work);
      logger?.warn?.('Dot direct host: ' + (err.code ?? err.name));
    });
    return work;
  };
  const accept = (event, message) => {
    active();
    const ticket = { id: message.id };
    if (event.place === 'dsh' && message.source?.kind === 'user') {
      ticket.words = message.content.filter(b => b.type === 'text').map(b => b.text);
    }
    return track(Promise.resolve(deliver(event, ticket)).then(value => {
      if (value === false) throw Error('Dot input was not admitted');
    }));
  };
  const ready = (async () => {
    const stored = await ctx.get('sessionPersistence')?.stat(id);
    if (stored) checked(stored.header);
    if (ctx.get('agents')?.get(id)?.status === 'running') throw Error('Old Dot agent is running');
  })();
  const address = () => {
    const q = qq();
    return JSON.stringify([q?.selfId, q?.owner]);
  };
  const binding = task => {
    const speaker = store.get('reminderOwners')?.[task];
    return !speaker || speaker === placeKey('owner', qq()?.owner);
  };
  async function anchor(signal) {
    active();
    await ready;
    const stored = await ctx.get('sessionPersistence').stat(id, { signal });
    if (stored) return checked(stored.header);
    if (legacy) throw Error('旧会话已不可用，不能把提醒改投其他会话');
    opening ??= (async () => {
      // A zero-event SessionData flush writes nothing to JSONL. This native
      // boundary marker materializes the address without a prompt or turn.
      const seed = [{ type: 'session/end-seed', data: {}, seq: 0, time: Date.now() }];
      const data = await ctx.get('sessionData').create(id, { cwd: herDir, agentPreset: 'dot-chat' }, { signal, seed });
      try { await data.flush(); } finally { await data.close(); }
    })().finally(() => { opening = undefined; });
    await opening;
  }
  if (ctx.get('fs')) for (const name of FILE_TOOLS) {
    const definition = fileTool(ctx, herDir, name);
    off.push(scope.ctx.tools.register(name === 'read' ? { ...definition, dotParallelRead: () => true } : definition));
  }
  if (ctx.get('schedule')) for (const name of Object.keys(scheduleArgs)) {
    off.push(scope.ctx.tools.register(calendarTool(ctx, name, id, anchor, binding)));
  }

  // Only insertions observed in this process qualify. Cold queues and retries
  // are never silently promoted into new commands on an ordinary UI resume.
  const storage = directStorage(ctx, scope.key, { active, anchor, checked, ready });
  async function typed(agent, message, signal) {
    const queue = fresh.get(agent);
    const original = queue?.get(message.id);
    if (signal?.aborted || !queue?.delete(message.id) || message.source?.kind !== 'user') return false;
    if (original !== address()) return false;
    checked(agent.session.header);
    const event = typedEvent(message);
    event.images = message.content.filter(c => c.type === 'image');
    await accept(event, message);
    return true;
  }
  const rejectTyped = err => audit('direct-host-rejected', { where: 'typed', why: err.code ?? err.name });
  on('agent/inbox/inserted', ({ agent, message }) => {
    if (agent?.session?.id !== id || message?.source?.kind !== 'user' || ctx.get('agents')?.get(id) !== agent) return;
    if (!fresh.has(agent)) fresh.set(agent, new Map());
    fresh.get(agent).set(message.id, address());
    const driver = storage.driver();
    if (agent === driver?.agent && !driver.cancelled) {
      if (driver.accepted.has(message.id)) {
        agent.inbox.remove(message.id);
        return;
      }
      driver.accepted.add(message.id);
      track(typed(agent, message).then(accepted => {
        if (accepted && ctx.get('agents')?.get(id) === agent) agent.inbox.remove(message.id);
      })).catch(rejectTyped);
    }
  });
  on('agent/inbox/discarded', ({ agent, message }) => fresh.get(agent)?.delete(message?.id));
  on('agent/pre-step', async (payload, next) => {
    const agent = payload.agent;
    if (agent?.session?.id !== id) return next();
    try {
      await ready;
      checked(agent.session.header);
      for (const message of payload.messages ?? []) {
        await typed(agent, message, payload.signal);
      }
      await storage.hold(payload);
    } catch (err) {
      rejectTyped(err);
    }
    return { kind: 'reject' };
  });
  on('tools/pre-execute', (exec, next) => exec.agent?.session?.id === id && exec.agent !== scope.key
    ? { kind: 'deny', reason: 'Dot 旧会话只接收输入' } : next());
  on('llm/stream', (options, next) => {
    if (options?.sessionId === id) throw Error('Dot 旧会话只接收输入');
    return next();
  });

  // Calendar receipts and concurrent tool calls share a single native writer.
  on('schedule/resolve-agent', async (targetId, next) => {
    if (targetId !== id) return next();
    const { session, release } = await storage.reminder();
    let work;
    // The scheduler may resolve an address only to inspect its previous receipt.
    // No message arrives in that case. Do not retain an open session.
    const finished = new Promise(resolve => setImmediate(resolve)).then(() => work).finally(release);
    track(finished);
    return {
      session, status: 'idle', inbox: { nextTurn: [], nextStep: [] },
      followup(message) {
        if (work || message.source?.kind !== 'schedule') throw Error('Unexpected schedule message');
        work = accept(reminder(message, store, qq), message);
      },
      whenIdle: () => finished,
    };
  });
  return {
    id, ready,
    current: storage.current,
    execute: (fn, signal, opts) => track(storage.execute(fn, signal, opts)),
    rest: storage.rest,
    async dispose() {
      closed = true;
      for (const stop of off.reverse()) stop?.();
      await Promise.allSettled([ready, ...pending]);
      await storage.rest();
    },
  };
}
