// dsh-dot/tools: her own tools as the host is given them (taken out of core.js as it was): hands (what she gives
// her hands), say (her one way of saying something), his_ok (his yes, in his words), ask (a model outside, only when
// dot.ask.command is set: ask.js), and her hands' ask_her, wait_for and done (defined in hands-wiring.js) — registered
// in this order. Holds no state of its own.
import { approvalKind, KINDS } from './gates.js';
import { HIS_OK_TOOL, SAY_TOOL } from '../tool-prefixes.js';
import { prompt } from '../prompts.js';
import { head, oneLine, tagged } from '../cut.js';
import { isOwnerTarget } from './text.js';
import { forHim as onHisBusiness, heSpoke } from './turns.js';
import { titleOf } from './things.js';
import { ago } from '../clock.js';
import { handleOfTarget } from '../qq/qq.js';
import { ABOUT_MAX, aboutChars, shown } from './say.js';

const PLACES = ['phone', 'computer', 'web', 'host'];
/** Whom (and where) the voice is told it says this to: the group's or the person's number first, then the name they go by (cut.js). */
const targetText = (handle, card) => { const n = handle.split(':').at(-1); return tagged(handle.startsWith('qq:group:') ? `群 ${n}` : `QQ ${n}`, card?.name ?? ''); };
/** What holds the place she gave a thing to: a thing of hers there (what, whose, since when), or someone else on the device. */
const busyText = (v) => {
  if (v.again) return prompt('dot.hands.busy.again');
  const t = v.holder?.thing;
  if (!t) return prompt('dot.hands.busy.other', { tool: v.holder?.tool ?? '' });
  const since = ago(t.startedAt, Date.now());
  return prompt('dot.hands.busy', { task: titleOf(t.task), whose: t.forHim ? '他要的' : '你自己的', since: since ? `${since}前` : '刚' });
};

/**
 * @param dot  the plugin's parts (core.js apply): ctx, audit, sessions, turns, voice, hw; read when used: hands, ledger, consent
 * → { register(scope) } — scope: the host's tools scope (ctx.inject(['tools'], …))
 */
export function createTools(dot) {
  const { ctx, audit, sessions, turns, voice, hw } = dot;
  const { say, saidText, tellHim } = voice;
  const register = (scope) => {
    scope.effect(() => scope.tools.register({
      name: 'hands',
      description: prompt('dot.hands-tool'),
      parameters: { type: 'object', properties: { device: { type: 'string', enum: ['phone', 'computer', 'web', 'host'], description: 'phone / computer：在你的那台设备上做；web：查资料，不碰设备；host：在他这台电脑本机上用命令行做（他开口要的才交）' }, do: { type: 'string', description: '要做成的事，说完整；要打的字原样写上。手上的事停在要你拿主意的地方时，这里写你的回答' }, say: { type: 'string', description: '这件事里要打给别人看的话（评论、回帖、在 App 里回人）：写你想说的意思，原话会替你写好、照着打上去' }, add: { type: 'string', description: '给正在做的那件事补一句（他又加了要求、你想起一点）：它下一步之前就看到，接着做；几个地方都有事在做时，device 填那件所在的地方' }, stop: { type: 'boolean', description: '手上的事不做了；填了 device 只停那个地方的那件，不填就全停' }, after: { type: 'boolean', description: '接着这台设备上一件停下的事做（它停在要他来、要你定的地方，现在可以接着了）：屏幕还停在那里' } }, additionalProperties: false },
      output: { schema: { type: 'object', properties: { status: { type: 'string' } }, required: ['status'], additionalProperties: true }, render: (_a, v) => [{ type: 'text', text: v?.status === 'started' ? prompt('dot.hands.started') : v?.status === 'added' ? prompt('dot.hands.added') : v?.status === 'busy' ? busyText(v) : v?.status === 'which' ? prompt('dot.hands.which', { things: v.things ?? '' }) : v?.status === 'stopped' ? prompt('dot.hands.stopped') : v?.status === 'idle' ? prompt(_a?.add ? 'dot.hands.add.idle' : 'dot.hands.idle') : `${_a?.add ? '没加上' : '没开始'}：${v?.why ?? ''}` }] },
      async execute(args) {
        // Which of her things she means by stop and add: the place it is in (one thing a place). Stop without one is
        // everything; add without one is the thing under way when there is only one. A place with nothing in it while
        // other things are under way: she is told what is where ('which').
        const named = PLACES.includes(args?.device) ? args.device : '';
        const under = dot.hands.things();
        const which = named ? (dot.hands.on(named) ? { thing: dot.hands.on(named).id } : null) : under.length === 1 ? { thing: under[0].id } : null;
        const where = () => ({ status: 'which', things: under.map((x) => titleOf(x.task)).join('；') });
        if (args?.stop) {
          if (named && !which) return under.length ? where() : { status: 'idle' };
          const open = named ? [which.thing] : dot.ledger.unfinished().map((e) => e.id);
          const t = turns.get(sessions.last());
          // She stopped it (her tool): it is hers, whatever turn it was in. That he had spoken in that turn is kept beside
          // it as what it is — not turned into "he called it off" (11-27: a thing she gave by mistake and stopped herself
          // came back to her as stopped by him, "don't do it again").
          const stopped = dot.hands.stop({ by: 'her', cause: heSpoke(t) ? 'he-spoke' : 'stopped', ...(named ? which : {}) });
          if (stopped) turns.stopped(t, open);
          return { status: stopped ? 'stopped' : 'idle' };
        }
        // Words her hands are to type for someone to read are hers to mean and the card's to write (say.js): they go
        // into what her hands are given, as the words to type.
        let words = '';
        if (String(args?.say ?? '').trim()) {
          try { words = await say.compose({ about: args.say, where: String(args?.do ?? '').trim() }); } catch (err) { return { status: 'failed', why: `要打的话没写出来：${err.message}` }; }
          if (!words) return { status: 'failed', why: '这句话她不想说，没有交出去' };
        }
        const given = [String(args?.do ?? '').trim(), words ? prompt('dot.hands.words', { words }).trim() : ''].filter(Boolean).join('\n');
        // One more thing for the hands at work: read between two of their steps.
        // add given but blank is not a new thing to do (11-27: an empty call went through as a thing with no task).
        if (args?.add !== undefined && !String(args.add).trim() && !String(args?.do ?? '').trim()) return { status: 'failed', why: prompt('dot.hands.nothing').trim() };
        if (String(args?.add ?? '').trim()) { if (!which && under.length) return where(); return dot.hands.add([String(args.add).trim(), words ? prompt('dot.hands.words', { words }).trim() : ''].filter(Boolean).join('\n'), which ?? undefined); }
        const device = args?.device === 'computer' ? 'computer' : args?.device === 'web' ? 'web' : args?.device === 'host' ? 'host' : 'phone';
        // Whose business this is: his (a turn his words opened, or one her hands came back to on his business) or her own.
        const t = turns.get(sessions.last());
        const forHim = onHisBusiness(t);
        // This machine is his: her hands go there on his business only, never in her own time.
        if (device === 'host' && !forHim) { audit('hands-host-refused', { session: sessions.last() }); return { status: 'failed', why: prompt('dot.hands.host.his').trim() }; }
        if (device === 'phone') hw.cancelPhoneHome();
        // Given in the turn a thing came back to: it carries on from where that one stopped — the device is as it was left.
        // Or, asked for, the last thing on that device that stopped short (his yes came in a later turn of his).
        const before = t?.by.thing ? dot.ledger.get(t.by.thing) : args?.after ? dot.ledger.recent(10).find((e) => e.device === device && e.state === 'ended' && e.outcome !== 'done') : null;
        const after = before?.state === 'ended' && before.outcome !== 'done' ? `\n${prompt('dot.hands.after', { task: before.task, where: before.question ? `问过：${before.question}` : before.summary || before.detail ? `停下时说的是：${head(before.summary || before.detail, 300)}` : '没有留下话' }).trim()}` : '';
        // A place is not a thing to do: with nothing given and nothing to carry on from, nothing is begun (11-27: hands
        // with only device: web opened a thing whose whole task was the place's note).
        if (!given && !after) return { status: 'failed', why: prompt('dot.hands.nothing').trim() };
        const started = await dot.hands.start({ device, task: `${prompt(device === 'computer' ? 'dot.hands.where.computer' : device === 'web' ? 'dot.hands.where.web' : device === 'host' ? 'dot.hands.where.host' : 'dot.hands.where.phone').trim()}${given}${after}`, forHim, ...(before && after ? { after: before.id } : {}) });
        turns.opened(t, started?.id);
        // A place that is held, said again and again in one turn: the code counts it (a cheap model may give the same
        // thing over and over); past the first time she is told it is the same answer, not anything new.
        if (started?.status === 'busy' && turns.busyAt(t, device) > 1) return { ...started, again: true };
        return started;
      },
    }), 'dsh-dot: hands tool');
    // Her one way of saying something to anyone (say.js). She gives what she knows that bears on it — or nothing —
    // and the words are written by a call that is only her card; what went out comes back to her as the result.
    scope.effect(() => scope.tools.register({
      name: SAY_TOOL,
      description: prompt('dot.say-tool', { max: ABOUT_MAX }),
      parameters: { type: 'object', properties: { to: { type: 'string', description: '说给谁：不填就是他；别人填 user:<QQ号>，群里填 group:<群号>' }, about: { type: 'string', description: `你的意思，一句话，最多 ${ABOUT_MAX} 个字：你的看法、要问的事、想怎么接。不是要发的原话；只是接他的话、没有自己的意思，就不填` }, points: { type: 'array', items: { type: 'string' }, description: '要带过去的内容，一条一个事实或一项：你查到的、问来的、你整理出的结论、清单的每一项。会照原意说到，不增不减；事情簿上那件事的结果不用写' }, together: { type: 'boolean', description: '这次说的放进同一条消息、里面分行（他要一条消息里换行、要汇报放一整条时）；不填就是一行一条消息' }, context: { type: 'string', description: '说给别人时：对方刚说了什么、在哪说的' }, images: { type: 'array', items: { type: 'string' }, description: '要一起发的图："phone:screen"、"computer:screen"、"phone:latest"、图片网址。表情包不用填，会自己挑' }, again: { type: 'boolean', description: '上一条没发出去时填 true：把写好的那几行原样再发一次，不重写' } }, additionalProperties: false },
      output: { schema: { type: 'object', properties: { status: { type: 'string' } }, required: ['status'], additionalProperties: true }, render: (_a, v) => {
        const text = v?.status === 'needs-ok' ? prompt('dot.gates.asked.her', { what: v.what ?? '' }) : v?.status === 'said' ? saidText(v) : v?.status === 'silent' ? prompt('dot.say.silent') : v?.status === 'held' ? prompt('dot.owner-interrupt') : v?.status === 'about-long' ? prompt('dot.say.about.long', { chars: v.chars, max: v.max }) : v?.unsent?.length ? prompt('dot.say.unsent', { why: v.why ?? '', lines: v.unsent.map(shown).join('\n') }) : `没说成：${v?.why ?? ''}`;
        // What he said about where it went, after whatever came of it: in front of her each time she speaks there.
        return [{ type: 'text', text: v?.told?.length ? `${text}\n${prompt('dot.say.told', { said: v.told.map((x) => `- ${String(x).replace(/\s*\n+\s*/g, ' / ')}`).join('\n') }).trim()}` : text }];
      } },
      async execute(args) {
        const to = String(args?.to ?? '').trim() || 'owner';
        // A meaning is a sentence (say.js ABOUT_MAX): more is content, which goes in points. Nothing is cut and nothing
        // goes out; she is told why, whoever it was for.
        const chars = aboutChars(args?.about);
        const long = chars > ABOUT_MAX ? { status: 'about-long', chars, max: ABOUT_MAX } : null;
        if (long) audit('say-about-long', { session: sessions.last(), to, chars });
        const mine = { about: args?.about, points: args?.points, together: args?.together === true, images: args?.images, again: args?.again === true };
        if (isOwnerTarget(to, ctx.get('dshQq')?.owner)) return long ?? tellHim(turns.get(sessions.last()), mine);
        // Whom it goes to, as she remembers them (dsh-dot/memory): the card's impression and his words about them go to
        // the voice, and his words come back with the result, whatever it is. Nothing here reads them as rules.
        const handle = handleOfTarget(to), card = handle ? ctx.get('dotMemory')?.object?.(handle) ?? null : null;
        const said = card?.said ?? [];
        const told = (r) => (said.length ? { ...r, told: said } : r);
        if (long) return told(long);
        // Someone she does not talk with, a group gone quiet, a file off her devices: his yes first (gates.js).
        const why = ctx.get('dshQq')?.gateFor?.({ to, images: args?.images ?? [] });
        if (why) {
          const k = approvalKind('qq_send', why);
          if (!dot.consent.allows({ kind: k.kind, subject: k.subject })) { dot.consent.ask(k); audit('consent-asked', { session: sessions.last(), kind: k.kind, to }); return told({ status: 'needs-ok', what: k.what }); }
          audit('consent-used', { session: sessions.last(), kind: k.kind, to });
        }
        return told(await say.speak({ to, ...mine, context: args?.context,
          target: handle ? targetText(handle, card) : oneLine(to), facts: card?.impression ? [`你对${targetText(handle, card)}的印象：${oneLine(card.impression)}`] : [], said }));
      },
    }), 'dsh-dot: say tool');
    // His yes, in his own words (dot.consent.js): only in a turn his words opened, kept with the kind of thing it is for.
    scope.effect(() => scope.tools.register({
      name: HIS_OK_TOOL,
      description: prompt('dot.gates.ok-tool'),
      parameters: { type: 'object', properties: { kind: { type: 'string', enum: Object.keys(KINDS), description: Object.entries(KINDS).map(([k, v]) => `${k}：${v}`).join('；') }, always: { type: 'boolean', description: '他明说以后这种都行才填 true' } }, required: ['kind'], additionalProperties: false },
      output: { schema: { type: 'object', properties: { status: { type: 'string' } }, required: ['status'], additionalProperties: true }, render: (_a, v) => [{ type: 'text', text: prompt(v?.status === 'ok' ? 'dot.gates.ok' : 'dot.gates.ok.refused', { what: KINDS[v?.kind] ?? '' }) }] },
      async execute(args) {
        const t = turns.get(sessions.last());
        const kind = String(args?.kind ?? '');
        if (!KINDS[kind] || !heSpoke(t)) { audit('consent-refused', { session: sessions.last(), kind }); return { status: 'refused', kind }; }
        // A yes answers a question: the newest thing of this kind that stopped to ask him, or that she was told to ask
        // him about. With none waiting there is nothing for it to be a yes to.
        const since = Date.now() - 6 * 3600_000;
        const waiting = [
          ...dot.ledger.recent(10).filter((e) => e.outcome === 'stuck' && e.ask?.for === 'him' && e.ask.tier !== 'him' && e.ask.kind === kind && !e.askSettled && (e.endedAt ?? 0) >= since).map((e) => ({ at: e.endedAt, subject: e.ask.subject ?? '' })),
          ...dot.consent.asking().filter((a) => a.kind === kind).map((a) => ({ at: a.at, subject: a.subject ?? '' })),
        ].sort((a, b) => b.at - a.at)[0];
        // Nothing has stopped to ask him: he asked for this himself, in the words of this turn. That counts as his yes
        // (11-23, his decision) — for the next thing of this kind, once. Whether his words do ask for it is her reading:
        // the code has his words on record with it, not a check of them — except for a step that reaches someone else,
        // where the one it reaches has to be in those words (dot.consent.js, 11-25).
        if (!waiting) {
          const g = dot.consent.grant({ kind, words: t.hisWords ?? '', ahead: true });
          audit('consent-granted', { session: sessions.last(), kind, subject: '', always: false, ahead: true, words: g.words.slice(0, 80) });
          return { status: 'ok', kind };
        }
        const g = dot.consent.grant({ kind, subject: waiting.subject, words: t.hisWords ?? '', always: Boolean(args?.always) });
        audit('consent-granted', { session: sessions.last(), kind, subject: g.subject, always: g.always });
        return { status: 'ok', kind };
      },
    }), 'dsh-dot: his yes');
    // A model outside, asked a question of hers (ask.js): there only when dot.ask.command is set. What goes out is the
    // frame and her question; the answer comes back to her as it was, with whose it is — kept or not is hers to decide.
    if (dot.ask) {
      const left = (v) => (v?.left == null ? '' : `今天还能问 ${v.left} 次。`);
      scope.effect(() => scope.tools.register({
        name: 'ask',
        description: prompt('dot.ask-tool', { name: dot.ask.name, limit: dot.ask.perDay > 0 ? `一天最多问 ${dot.ask.perDay} 次。` : '' }),
        parameters: { type: 'object', properties: { question: { type: 'string', description: `要问 ${dot.ask.name} 的话，你自己组织；发出去的只有这一段（前面加一句让它用中文简短回答）` } }, required: ['question'], additionalProperties: false },
        output: { schema: { type: 'object', properties: { status: { type: 'string' } }, required: ['status'], additionalProperties: true }, render: (_a, v) => [{ type: 'text', text: v?.status === 'answered' ? prompt('dot.ask.answer', { answer: v.answer ?? '', name: v.name ?? '', left: left(v) }) : prompt('dot.ask.failed', { why: v?.why ?? '', left: left(v) }) }] },
        execute: (args) => dot.ask.ask(args?.question),
      }), 'dsh-dot: ask tool');
    }
    scope.effect(() => scope.tools.register(hw.askTool()), 'dsh-dot: hands ask tool');
    scope.effect(() => scope.tools.register(hw.waitTool()), 'dsh-dot: hands wait tool');
    scope.effect(() => scope.tools.register(hw.doneTool()), 'dsh-dot: hands done tool');
  };
  return { register };
}
