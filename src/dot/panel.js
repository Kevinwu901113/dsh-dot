// dsh-dot/dot panel: one read-only page about her — devices, where her life stands, today's
// numbers, the last N scenes of her life (activity.js), what she remembers, her diary, the last two
// passages of her script — served on dsh's
// own web server (`/dsh-dot/panel/`), so the "dot" sidebar tab is an iframe of the same origin and
// nothing new listens on a port. The page is one file with no dependencies, like the phone's live
// view; it polls `/dsh-dot/panel/api/state` every 3 s while visible. The layout follows what the
// companion consoles around dsh show (NimuQDock's overview row, qq-bridge's number tiles,
// companion-core's diary list); nothing here can change her — actions stay in /dot, /interlude.

import { homedir } from 'node:os';
import { join } from 'node:path';
import { overrideNotes } from '../prompts.js';
import { dshHome as dshHomeOf } from '../settings.js';
import { rejectUnlessOwner } from '../web-auth.js';
import { createActivity, DEFAULT_SCENES } from './activity.js';

const PANEL_PATH = '/dsh-dot/panel'; // the phone's live view is /dsh-dot/phone; prefixes must not nest

// One reader per (DSH_HOME, home): it caches each file's parsed tail until the file changes.
const readers = new Map();
function activityOf(dot, opts = {}) {
  const dshHome = dshHomeOf();
  const home = dot?.home || join(homedir(), 'dot');
  const key = `${dshHome}\0${home}`;
  if (!readers.has(key)) readers.set(key, createActivity({ dshHome, home }));
  return readers.get(key).scenes({
    limit: Math.max(1, Math.min(100, Number(opts.scenes) || DEFAULT_SCENES)),
    busy: (id) => Boolean(dot?.busy?.(id)),
    retired: (id) => Boolean(dot?.retired?.(id)),
    turnOf: (id) => dot?.turn?.(id) ?? null,
  });
}

/** Everything the page shows, gathered from the services that exist right now. `opts.scenes`: how many scenes (default 30). */
export async function collectState(ctx, opts = {}) {
  const get = (n) => { try { return ctx.get(n); } catch (error) { void error; return undefined; } };
  const dot = get('dshDot');
  const phone = get('dshPhone');
  const qq = get('dshQq');
  const computer = get('dshComputer');
  const interlude = get('dshInterlude');
  const memory = get('dotMemory');
  const safe = async (fn) => { try { return await fn(); } catch (error) { return { error: String(error?.message ?? error) }; } };
  return {
    at: Date.now(),
    devices: {
      phone: phone ? await safe(() => phone.status()) : null,
      qq: qq ? await safe(() => qq.status()) : null,
      computer: computer ? await safe(() => computer.status()) : null,
    },
    dot: dot ? { session: dot.session?.() || '', today: dot.stats?.() ?? null, turns: dot.turns?.() ?? [], consent: dot.consent?.() ?? null, knowhow: dot.knowhow?.() ?? [], things: dot.things?.(20) ?? [] } : null,
    interlude: interlude ? await safe(() => interlude.status()) : null,
    memory: memory ? await safe(() => memory.panel()) : null,
    // The last N scenes (one wake until its turn ended), read back from the records that exist.
    activity: await safe(() => ({ scenes: activityOf(dot, opts) })),
    prompts: await safe(() => overrideNotes()),
  };
}

/** The page. */
export function pageHtml() {
  return `<!doctype html><html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>dot</title>
<style>
:root{color-scheme:light dark;--fg:#222;--mute:#777;--bg:#fafafa;--card:#fff;--line:#e3e3e3;--ok:#2e9e5b;--warn:#d98a1a;--bad:#c94a4a;--bar:#4a7fd6}
@media (prefers-color-scheme:dark){:root{--fg:#ddd;--mute:#888;--bg:#161616;--card:#1f1f1f;--line:#333;--bar:#6a9bea}}
html,body{margin:0;background:var(--bg);color:var(--fg);font:13px/1.5 system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif}
main{padding:10px;display:grid;gap:10px;max-width:720px;margin:0 auto}
.row{display:flex;flex-wrap:wrap;gap:6px}
.badge{display:inline-flex;align-items:center;gap:6px;padding:3px 9px;border:1px solid var(--line);border-radius:999px;background:var(--card);white-space:nowrap}
.dotc{width:8px;height:8px;border-radius:50%;background:var(--mute)}.ok .dotc{background:var(--ok)}.warn .dotc{background:var(--warn)}.bad .dotc{background:var(--bad)}
.card{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:10px 12px}
h2{font-size:12px;font-weight:600;color:var(--mute);margin:0 0 6px;letter-spacing:.04em}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(88px,1fr));gap:8px}
.tile{text-align:center}.tile b{display:block;font-size:20px;font-weight:600;line-height:1.1}.tile span{color:var(--mute);font-size:11px}
.bar{height:6px;background:var(--line);border-radius:3px;overflow:hidden;margin:4px 0}.bar i{display:block;height:100%;background:var(--bar)}
.kv{display:grid;grid-template-columns:auto 1fr;gap:2px 10px}.kv span:first-child{color:var(--mute);white-space:nowrap}
.mute{color:var(--mute)}.pre{white-space:pre-wrap;word-break:break-word}
ul{margin:4px 0;padding-left:18px}li{margin:2px 0}
details summary{cursor:pointer;color:var(--mute)}
#err{color:var(--bad)}
.scenes{display:grid;gap:4px}
.scene{border-top:1px solid var(--line);padding-top:4px}.scene:first-child{border-top:0;padding-top:0}
.scene>summary{list-style:none;display:grid;grid-template-columns:minmax(96px,34%) 1fr;gap:8px;align-items:baseline;color:var(--fg)}
.scene>summary::-webkit-details-marker{display:none}
.smeta{display:flex;flex-wrap:wrap;gap:4px;align-items:baseline;min-width:0}.smeta b{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%}
.sprev{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.st{font-size:11px;padding:0 6px;border-radius:999px;border:1px solid var(--line);color:var(--mute)}.st.run{color:var(--ok);border-color:var(--ok)}.st.fail{color:var(--bad);border-color:var(--bad)}.st.warn{color:var(--warn);border-color:var(--warn)}
.tag{display:inline-block;font-size:11px;padding:0 5px;margin-right:4px;border-radius:4px;background:var(--line);color:var(--fg);white-space:nowrap}
.sbody{margin:4px 0 6px;padding-left:8px;border-left:2px solid var(--line)}
.acts{list-style:none;padding:0;margin:2px 0}.acts li{margin:3px 0;word-break:break-word}
.sfoot{font-size:11px;color:var(--mute)}
h2 select{float:right;font:inherit;font-size:11px;background:var(--card);color:var(--mute);border:1px solid var(--line);border-radius:4px}
</style></head><body><main>
<div class="row" id="badges"></div>
<div class="card"><h2>她现在</h2><div id="now"></div></div>
<div class="card"><h2>今天</h2><div class="tiles" id="today"></div></div>
<div class="card"><h2><span id="actTitle">最近 30 场</span><select id="actN" aria-label="scenes"><option>10</option><option selected>30</option><option>60</option><option>100</option></select></h2><div class="scenes" id="activity"></div></div>
<div class="card"><h2>记忆</h2><div id="memory"></div></div>
<div class="card"><h2>日记</h2><div id="diary"></div></div>
<div class="card"><h2>她自己做的事</h2><div id="script"></div></div>
<div class="mute" id="foot"></div><div id="err"></div>
</main>
<script>
const $=(id)=>document.getElementById(id);
const esc=(s)=>String(s??'').replace(/[&<>"]/g,(c)=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const fmt=(n)=>Number(n??0).toLocaleString('zh-CN');
// Yuan at DeepSeek's official price of each call's hour (src/price.js yuanText); '' when the model has no price.
const yuan=(y)=>y==null||!isFinite(y)?'':'¥'+(y>=0.1?y.toFixed(2):y>=0.01?y.toFixed(3):y>0?y.toFixed(4):'0');
const ago=(ms)=>{if(!ms)return '';const d=Date.now()-ms;const m=Math.round(d/60000);if(m<1)return '刚才';if(m<60)return m+' 分钟前';const h=Math.round(m/60);if(h<48)return h+' 小时前';return Math.round(h/24)+' 天前'};
const at=(ms)=>ms?new Date(ms).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}):'';
const badge=(cls,label,text)=>'<span class="badge '+cls+'"><i class="dotc"></i>'+esc(label)+(text?' <span class="mute">'+esc(text)+'</span>':'')+'</span>';
const tile=(n,label)=>'<div class="tile"><b>'+esc(n)+'</b><span>'+esc(label)+'</span></div>';
const bar=(v,max)=>'<div class="bar"><i style="width:'+Math.min(100,Math.round(100*(v||0)/(max||1)))+'%"></i></div>';
const ZH=true; // the rest of this page is Chinese; Electron's navigator.language said en on a Chinese Mac
const T=ZH?{title:(n)=>'最近 '+n+' 场',none:'还没有记录（她被叫醒、幕间、玩过之后这里会出现）',run:'进行中',done:'完成',fail:'出错',stalled:(m)=>'卡住 '+m+' 分钟',quiet:'没出声',tools:'工具',model:'模型',times:' 次',tin:'token 入',tout:'出',
  src:{owner:'你',qq:'QQ',phone:'手机',interlude:'幕间',schedule:'定时',play:'玩'},
  phase:{advance:'推进','follow-up':'跟进',intent:'打算到点',seed:'开场',diary:'日记'},
  act:{qq:'回 QQ',reply:'回你',image:'发图',sticker:'存表情',saw:'看了',like:'点赞',comment:'评论',follow:'关注',play:'玩',install:'装 App',diary:'写日记',interlude:'幕间',contact:'主动联系',approval:'审批',look:'去看',try:'试新的',post:'发帖'},
  via:{web:'web',phone:'手机',computer:'电脑'}}
 :{title:(n)=>'Last '+n+' scenes',none:'Nothing yet (scenes appear once she is woken, has an interlude round, or plays)',run:'running',done:'done',fail:'failed',stalled:(m)=>'stalled '+m+' min',quiet:'stayed quiet',tools:'tools',model:'model',times:'×',tin:'tokens in',tout:'out',
  src:{owner:'You',qq:'QQ',phone:'Phone',interlude:'Interlude',schedule:'Scheduled',play:'Play'},
  phase:{advance:'advance','follow-up':'follow-up',intent:'intent',seed:'seed',diary:'diary'},
  act:{qq:'QQ reply',reply:'Replied',image:'Image',sticker:'Kept sticker',saw:'Saw',like:'Like',comment:'Comment',follow:'Follow',play:'Play',install:'Install app',diary:'Diary',interlude:'Interlude',contact:'Reached out',approval:'Approval',look:'Looked',try:'Tried',post:'Posted'},
  via:{web:'web',phone:'phone',computer:'computer'}};
let sceneN=30;try{sceneN=+localStorage.getItem('dot.scenes')||30}catch(e){}
const openScenes=new Set();
const srcLabel=(src)=>{const k=T.src[src.kind]||src.kind||'';if(!src.name)return k;if(src.kind==='phone')return k+'·'+src.name;if(src.kind==='interlude'||src.kind==='schedule')return k+' · '+(T.phase[src.name]||src.name);if(src.kind==='play')return k+' · '+src.name;return k+' '+src.name;};
const actLabel=(a)=>(T.act[a.k]||a.k)+(a.k==='look'&&a.via?'（'+(T.via[a.via]||a.via)+'）':'');
function renderActivity(act){
  $('actTitle').textContent=T.title(sceneN);
  const list=act&&act.scenes;
  if(act&&act.error){$('activity').innerHTML='<span class="mute">'+esc(act.error)+'</span>';return}
  if(!list||!list.length){$('activity').innerHTML='<span class="mute">'+esc(T.none)+'</span>';return}
  $('activity').innerHTML=list.map((sc)=>{
    const id=sc.at+'|'+sc.session+'|'+sc.source.kind;
    const st=sc.status==='running'?'<span class="st run">'+T.run+'</span>':sc.status==='stalled'?'<span class="st fail">'+esc(T.stalled(sc.minutes||0))+'</span>':sc.status==='failed'?'<span class="st fail">'+T.fail+'</span>':'<span class="st">'+T.done+'</span>';
    const first=sc.actions[0];
    const prev=first?'<span class="tag">'+esc(actLabel(first))+'</span>'+esc(first.text)+(sc.actions.length>1?' <span class="mute">+'+(sc.actions.length-1)+'</span>':''):'<span class="mute">'+esc(sc.quiet?T.quiet:(sc.trigger||''))+'</span>';
    const f=sc.stats||{},foot=[];
    if(f.tools)foot.push(T.tools+' '+f.tools+T.times);
    if(f.model)foot.push(T.model+' '+f.model+T.times);
    if(f.in||f.out)foot.push(T.tin+' '+fmt(f.in)+' / '+T.tout+' '+fmt(f.out));
    let body='';
    if(sc.trigger)body+='<div class="mute">「'+esc(sc.trigger)+'」'+(sc.count>1?' ×'+sc.count:'')+'</div>';
    if(sc.actions.length)body+='<ul class="acts">'+sc.actions.map((a)=>'<li><span class="tag">'+esc(actLabel(a))+'</span>'+esc(a.text)+'</li>').join('')+'</ul>';
    else if(sc.quiet)body+='<div class="mute">'+esc(T.quiet)+'</div>';
    if(foot.length)body+='<div class="sfoot">'+esc(foot.join(' · '))+'</div>';
    return '<details class="scene" data-id="'+esc(id)+'"'+(openScenes.has(id)?' open':'')+'><summary><span class="smeta"><span class="mute">'+esc(at(sc.at))+'</span>'+st+'<b>'+esc(srcLabel(sc.source))+'</b></span><span class="sprev">'+prev+'</span></summary><div class="sbody">'+(body||'<span class="mute">—</span>')+'</div></details>';
  }).join('');
}
document.addEventListener('toggle',(e)=>{const d=e.target;if(!d.classList||!d.classList.contains('scene'))return;if(d.open)openScenes.add(d.dataset.id);else openScenes.delete(d.dataset.id);},true);
function render(s){
  const d=s.devices||{}, it=s.interlude, m=s.memory, dot=s.dot;
  let b='';
  const pstate={'needs-license':'等你 /phone accept',downloading:'下载中',booting:'开机中',error:'出错'};
  if(d.phone) b+=badge(d.phone.state==='ready'?'ok':d.phone.error?'bad':'warn','手机',d.phone.state==='ready'?'就绪':d.phone.progress?d.phone.progress.text+(d.phone.progress.pct!=null?' · '+d.phone.progress.pct+'%':''):(pstate[d.phone.state]||d.phone.state||''));
  if(d.qq) b+=badge(d.qq.connected?'ok':d.qq.error?'bad':'warn','电脑 QQ',d.qq.connected?(d.qq.selfId||'在线'):(d.qq.state||'离线'));
  const cstate={ready:'就绪',starting:'启动中',remounting:'换绑中','shell-only':'只有 shell',unsafe:'网关未上锁 已停用',error:'出错'};
  const cstage={downloading:'下载镜像中（首次几 GB）',installing:'创建中',starting:'开机中'};
  if(d.computer) b+=badge(d.computer.state==='ready'?'ok':d.computer.state==='error'?'bad':'warn','电脑',(d.computer.state==='starting'&&cstage[d.computer.stage])||cstate[d.computer.state]||d.computer.state||'');
  if(d.computer&&(d.computer.gatewayOpen||d.computer.portRelayOpen)) b+=badge('bad','电脑网关',d.computer.gatewayOpen?'无密钥开放':'端口转发未关');
  if(m&&m.conversation) b+=badge(m.conversation.session?'ok':'warn','她的对话','第 '+m.gen+' 段 · '+fmt(m.conversation.tokens)+' / '+fmt(m.conversation.handoffAt)+' token');
  for(const t of (dot&&dot.turns)||[]){if(t.state==='running')continue;const who=t.conversation?'她的对话':'会话';const mins=Math.floor(t.idleMs/60000);b+=badge('bad',who,'卡住 '+mins+' 分钟 · '+(t.doing||''));}
  for(const n of Array.isArray(s.prompts)?s.prompts:[])b+=badge('warn','提示词覆盖',n);
  $('badges').innerHTML=b||'<span class="mute">没有组件在线</span>';
  if(it){
    let h='<div class="kv">';
    const f=it.free||{};
    h+='<span>自己的时间</span><span>'+(f.perDay?('今天 '+(f.today||0)+'/'+f.perDay+' 次 · 折算 '+fmt(f.tokens||0)+'/'+fmt(f.dailyTokens||0)+' token'+(yuan(f.yuan)?' · 约 '+yuan(f.yuan)+'（按官方价估）':'')+(f.next?' <span class="mute">· 下一次约 '+esc(at(f.next))+'</span>':'')):'关着')+'</span>';
    h+='</div>';
    $('now').innerHTML=h;
  } else $('now').innerHTML='<span class="mute">人设组件未加载</span>';
  if(dot&&dot.things&&dot.things.length){
    const word={done:'做完',stopped:'被停',failed:'没做成',timeout:'太久',stuck:'卡住'};
    let h='<div class="kv">';
    for(const e of dot.things.slice(0,8)){const st=e.state==='running'?'在做':e.state==='queued'?'排队':(word[e.outcome]||e.outcome||'');const tk=e.units||0,all=e.tokens?(e.tokens.in||0)+(e.tokens.cached||0)+(e.tokens.out||0):0,ck=e.tokens?(e.tokens.cached||0):0;h+='<span>'+esc(st)+'</span><span>'+esc(String(e.task).slice(0,60))+(e.summary?'<br>'+esc(String(e.summary).slice(0,80)):'')+' <span class="mute">· '+(e.asker==='him'?'你要的':'她自己的')+' · '+(e.steps||0)+' 步'+(tk?(yuan(e.yuan)?' · 约 '+yuan(e.yuan)+'（按官方价估）':'')+' · 折算 '+fmt(tk)+' token（共 '+fmt(all)+(ck?'，其中缓存命中 '+fmt(ck):'')+'）':'')+'</span></span>';}
    h+='</div>';
    $('now').innerHTML+=h;
  }
  const kh=(dot&&dot.knowhow)||[];
  if(kh.length){
    let h='<div class="kv">';
    for(const p of kh.slice(0,12)){const name=p.app==='phone'?'手机本身':p.app==='computer'?'电脑':p.app;const ts=(p.tasks||[]).slice(-3).map((t)=>esc(t.task)+' 做成 '+t.done+'/'+t.runs+(t.steps.length?' · '+t.steps.slice(-5).join('→')+' 步':'')+(t.tokens&&t.tokens.length?' · '+t.tokens.slice(-5).map((n)=>Math.round(n/1000)+'k').join('→'):'')).join('<br>');h+='<span>'+esc(name)+(p.notes?'':' <span class="mute">· 还没经验</span>')+'</span><span>'+(ts||'<span class="mute">最近 '+esc((p.last||[]).join('→'))+' 步</span>')+'</span>';}
    h+='</div>';
    $('now').innerHTML+='<div class="mute" style="margin-top:8px">手艺簿（越用越快、越省）</div>'+h;
  }
  const cs=dot&&dot.consent;
  if(cs&&((cs.asking||[]).length||(cs.standing||[]).length)){
    let h='<div class="kv">';
    for(const a of cs.asking||[])h+='<span>等你点头</span><span>'+esc(a.what||a.kind)+'</span>';
    for(const g of cs.standing||[])h+='<span>你说过都行</span><span>'+esc(g.what||g.kind)+(g.subject?' <span class="mute">· '+esc(g.subject)+'</span>':'')+'</span>';
    h+='</div>';
    $('now').innerHTML+=h;
  }
  let t='';
  if(it){t+=tile((it.doings&&it.doings.today?it.doings.today.doings:0),'自己做的事');}
  if(dot&&dot.today){t+=tile(dot.today.woke,'通知叫醒')+tile(dot.today.owner,'你的消息');if(dot.today.asked)t+=tile(dot.today.asked,'问外面的模型');}
  // Today's tokens: the memory's calls and the things given to her hands today (the interlude's own counters stopped
  // counting when its narrator went in 0.24, and read 0 here since).
  const d0=new Date();d0.setHours(0,0,0,0);
  const own=((dot&&dot.things)||[]).filter((e)=>(e.openedAt||0)>=d0.getTime());
  const tin=own.reduce((n,e)=>n+((e.tokens&&e.tokens.in)||0),0)+(m?m.ledger.in:0), tout=own.reduce((n,e)=>n+((e.tokens&&e.tokens.out)||0),0)+(m?m.ledger.out:0);
  t+=tile(fmt(tin),'token 入（记忆+手）')+tile(fmt(tout),'token 出（记忆+手）');
  if(m&&m.ledger&&yuan(m.ledger.yuan))t+=tile(yuan(m.ledger.yuan),'记忆调用 · 按官方价估');
  $('today').innerHTML=t;
  if(m){
    let h='<div class="kv">';
    h+='<span>关于你</span><span>'+m.owner.entries.length+' 条 · '+m.owner.chars+'/'+m.owner.limit+' 字'+bar(m.owner.chars,m.owner.limit)+'</span>';
    h+='<span>她自己</span><span>'+m.self.entries.length+' 条 · '+m.self.chars+'/'+m.self.limit+' 字'+bar(m.self.chars,m.self.limit)+'</span>';
    if(m.open){h+='<span>还没了的事</span><span>'+m.open.entries.length+' 件 · '+m.open.chars+'/'+m.open.limit+' 字'+bar(m.open.chars,m.open.limit)+'</span>';}
    h+='<span>认识的人</span><span>'+m.people+(m.contacts?' <span class="mute">(+'+m.contacts+' 好友没说过话)</span>':'')+(m.places?' · 去过的群 '+m.places:'')+(m.merges?' · 待确认合并 '+m.merges:'')+'</span>';
    h+='<span>整理</span><span>攒了 '+m.sinceCursor+(m.consolidateEvery?'/'+m.consolidateEvery:'')+' 条 · 整理过 '+m.consolidations+' 次</span>';
    if(m.recall){const r=m.recall;h+='<span>自动召回</span><span>'+esc(r.backend)+(r.model?' · '+esc(r.model):'')+(r.rerank&&r.rerank!=='none'?' + '+esc(r.rerank)+(r.rerankState&&r.rerankState!=='ready'?' ('+esc(r.rerankState)+')':''):' · 不重排')+' · <span class="'+(r.ready||r.backend==='off'?'':'mute')+'">'+esc(r.state)+'</span> · 索引 '+fmt(r.turns)+' 轮'+(r.lastQuery?' · 上次 '+r.lastQuery.ms+' ms / '+r.lastQuery.hits+' 条':'')+'</span>';}
    h+='</div>';
    if(m.open&&m.open.entries.length) h+='<details><summary>还没了的事</summary><ul>'+m.open.entries.map(e=>'<li>'+esc(e)+'</li>').join('')+'</ul></details>';
    if(m.self.entries.length) h+='<details><summary>她自己记下的</summary><ul>'+m.self.entries.map(e=>'<li>'+esc(e)+'</li>').join('')+'</ul></details>';
    $('memory').innerHTML=h;
    if(m.diary&&m.diary.length){
      const [first,...rest]=m.diary;
      let dh='<div><b>'+esc(first.day)+'</b><div class="pre">'+esc(first.text)+'</div></div>';
      if(rest.length) dh+='<details><summary>往前翻 '+rest.length+' 篇</summary>'+rest.map(e=>'<div style="margin-top:8px"><b>'+esc(e.day)+'</b><div class="pre">'+esc(e.text)+'</div></div>').join('')+'</details>';
      $('diary').innerHTML=dh;
    } else $('diary').innerHTML='<span class="mute">还没有日记（每天她睡下后写）</span>';
  } else {$('memory').innerHTML='<span class="mute">记忆未加载</span>';$('diary').innerHTML='';}
  const dz=(it&&it.doings&&it.doings.recent)||[];
  if(dz.length){
    $('script').innerHTML=dz.slice().reverse().map(e=>'<div style="margin-bottom:8px"><b class="mute">'+esc(e.at)+' · '+esc(e.status||'')+(e.tokens?' · '+fmt(e.tokens)+' token'+(yuan(e.yuanSpent)?' · 约 '+yuan(e.yuanSpent):''):'')+'</b><div class="pre">'+esc(e.what)+(e.result?'\\n'+esc(e.result):'')+(e.feedback?'\\n'+e.feedback.map(esc).join('\\n'):'')+'</div></div>').join('');
  } else $('script').innerHTML='<span class="mute">还没有（自己的时间里做的事会记在这里）</span>';
  renderActivity(s.activity);
  $('foot').textContent='更新于 '+new Date(s.at).toLocaleTimeString('zh-CN');
}
async function tick(){
  if(document.hidden) return;
  try{const r=await fetch('api/state?scenes='+sceneN,{cache:'no-store'});if(!r.ok)throw new Error('HTTP '+r.status);render(await r.json());$('err').textContent='';}
  catch(e){$('err').textContent='读取状态失败：'+e.message}
}
$('actN').value=String(sceneN);$('actN').addEventListener('change',(e)=>{sceneN=+e.target.value||30;try{localStorage.setItem('dot.scenes',String(sceneN))}catch(err){}tick()});
tick();setInterval(tick,3000);document.addEventListener('visibilitychange',()=>{if(!document.hidden)tick()});
</script></body></html>`;
}

/** Mount the page and its JSON on dsh's web server. Returns the dispose function. */
export function mountPanel(ctx, webServer, logger, connection = ctx.get?.('connection')) {
  const html = pageHtml();
  return webServer.register({
    kind: 'prefix', path: PANEL_PATH,
    handler: async (req, res) => {
      // dsh's own login and Host/Origin fence decide who may read about her (src/web-auth.js).
      if (rejectUnlessOwner(connection, req, res)) return;
      let url;
      try { url = new URL(req.url ?? '/', 'http://127.0.0.1'); } catch (error) { void error; res.writeHead(400).end(); return; }
      const sub = url.pathname.slice(PANEL_PATH.length);
      if (req.method !== 'GET') { res.writeHead(405).end(); return; }
      if (sub === '' || sub === '/') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(html); return; }
      if (sub === '/api/state') {
        try { res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify(await collectState(ctx, { scenes: url.searchParams.get('scenes') }))); }
        catch (err) { logger?.warn?.(`panel state failed: ${err.message}`); res.writeHead(500, { 'content-type': 'application/json' }).end(JSON.stringify({ error: err.message })); }
        return;
      }
      res.writeHead(404).end();
    },
  });
}
