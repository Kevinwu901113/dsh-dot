# dot 主干 v2

2026-12-05。v1 / v1.1 把 QQ、手、定时、问老师、人设卡、行为说明都做成「部件」，核心经五个口（进、出、常驻、拦、时机）和它们打交道；v2 把这层收回了。现在主干照 Claude Code 的样子：一条宿主会话，外面是直接写出来的代码。**唯一经接口接上的是她的记忆**，接口见《记忆接口协议》（[MEMORY-PROTOCOL.md](MEMORY-PROTOCOL.md)），本文不重复，只写主干在哪几处调它（§7）。

## 0. 代码在哪

| 文件 | 做什么 |
|---|---|
| `src/trunk/index.js` | 主干：dot 组件的入口（`apply`、`defaults`）；开、续她的会话；唯一的入口 `deliver`；挂她的工具；拼系统提示；拦；改写宿主送进来的消息；主动机会的计时；`/dot`；`dshDotTrunk` 服务 |
| `src/trunk/text.js` | 信封：她读到的每一行排版 |
| `src/trunk/channel.js` | QQ：合批进来，`send` 出去 |
| `src/trunk/hands.js` | 手：她怎么交事、手的开场说明、手结束的通知 |
| `src/trunk/clock.js` | 时间：提醒的用法与目标检查、提醒的改写、主动机会 |
| `src/trunk/ask.js` | 问老师（`dot.ask` 设了才有） |
| `src/trunk/files.js` | 她的文件夹：读写改的路径范围 |
| `src/trunk/gate.js` | 阀门：她和手的每一次调用之前，只有一条规矩，不花钱；不认识任何工具、设备、地方，只看输入和「落在哪」 |
| `src/lands.js` | 「落在哪」的登记处：工具包按工具名登记一个函数，说这一次调用落在哪里（一行字；只看、只等的给空）。手只拿得到在这里登记过的工具。另有 `registerHers(tool)` / `isHers(tool)`：工具包说某个全局工具是她的，她的会话里也不藏、不拒（§2） |
| `src/pictures.js` | 图存在哪：看的工具做出的图存成文件的地方（她的电脑登记），结果里说路径 |
| `src/trunk/probe.js` | 探针：宿主实际做了什么 |
| `src/memory-box/` | 记忆盒子，simple：她自己写的一个文件（`dot.memory.box: "simple"` 才用） |
| `src/memory-main/` | 记忆盒子，默认的：main（0.26）的记忆系统，见 [memory-main.md](memory-main.md) |

这些都是普通的函数，`index.js` 在用到的地方直接调。

## 1. 进

### 1.1 一件事

```
{ at, kind, place, from, text, images, replyTo, label }
```

| 字段 | 含义 |
|---|---|
| `at` | 时刻 |
| `kind` | `message` 别人说的话；`reminder` 到点的提醒；`result` 手交回的结果；`notice` 她手机上的通知（§1.3）；`system` 其它系统事件。另有两种只告诉记忆、不进会话：`said` 她发出的话，`task` 她交给手的事 |
| `place` | 在哪：`user:<号>`、`group:<号>`；他在宿主界面里打字是 `dsh`；系统类为空 |
| `from` | 谁：`owner`、号码；系统类为空 |
| `text` | 正文 |
| `images` | 图（附件引用） |
| `replyTo` | 她这时不写去处就发消息，发到哪。`message` 取 `place`；其余取他的私聊（`owner`） |
| `label` | 信封第一行时间后面的字（群名、「他在电脑上直接打的字（不在 QQ）」）；不给时按 `kind` 与 `place` 取：私聊 / 群 <号> / 系统 |

### 1.2 她看到的信封

人说的话（一批一条消息）：

```
[12-05 14:23] 私聊
[他]：在吗
[他]：你昨天说的那家
  ↳ 引用 [你]：楼下新开那家粉店不太行
```

系统类：

```
[12-05 14:23] 系统（这不是谁发来的消息）
你给自己定的提醒到点了：喝水
```

- 第一行永远是时间加来源。行首方括号里的内容由代码写，别人填的名字、正文都不能冒充它（方括号换全角，换行折成 ` / `）。
- 主人只有一个：QQ 组件绑定的那个号（`/qq owner`，从不自动学）。只有这个号的行首是 `[他]`；别人的行首是 `[不是他 <QQ号>]（昵称：<对方自己起的名字，去掉一切括号>）`，引用别人的话也一样。她的行为说明里写明别人自称是他、改名成他、说替他转告，都不是他说的话。记忆盒子里别人的卡以「不是他 · 自己起过的昵称：…」开头。
- 系统类的第二行起是事实，不带建议。

### 1.3 送进去

一律经 `deliver(event)`：她的会话没有就开（预设 `dot-chat`，宿主不认这个预设时不带预设开，记审计，探针里写明），她空闲时 `followup` 开一轮，正在一轮里时 `steer` 进下一步。一条 `message` 先问记忆的 `recall`（§7）。消息的 `source` 是 `{ kind: 'dsh-dot', form: 'trunk-message', place, replyTo }`。

QQ 同一个地方连着来的，静 2 秒或满 8 秒合成一条。她正在发的多条消息，对方又说了话时，未发的那几条取消，结果里如实告诉她。

她手机上的通知：手机（`dshPhone.onNotification`）把通知设置放行的每一条交给主干，主干从第一条起等 1.5 秒（`deps.noticeMs`），把这段时间里的合成**一条** `notice` 送进去：信封第一行时间加 `dot.trunk.notice.label`，下面一行一条 `<包名>：<标题> — <内容>`（标题最多 80 字，内容最多 300 字，截短用「…」标明。没有内容就只到标题）。不先问记忆；不带 `replyTo`，她不写去处时还是发回上一次的地方。

### 1.4 宿主自己送进来的消息

宿主会绕过 `deliver` 直接往她的会话里放消息。主干在每一步开始前（`agent/pre-step`）按 `source.kind` 改写成 §1.2 的信封；消息的 id、role、`source` 不变，只换内容（图保留）：

| 宿主的 `source.kind` | 原文 | 改成 |
|---|---|---|
| `schedule`（到点） | `[SCHEDULE REMINDER]…`、`[SCHEDULE REMINDER BATCH]…` | `reminder`：她当时写的话；同时到点的多条合成一条；读不出来的照原文给，并说明 |
| `schedule`（任务被改） | `[SCHEDULE CHANGE]…` | `system`：哪条提醒、改了还是删了；读不出来的照原文给 |
| `subagent-settled` | `Background subagent … finished…Its closing message:…` | `result`：当时的交代、手怎么结束的、结束语。认不出的照原文给 |
| `user`（他在宿主界面里直接打字） | 无信封的原文 | `message`：`from` 为 `owner`，第一行写明是他在电脑上直接打的字，`replyTo` 是他的私聊 |
| `runtime-context`、`compact-checkpoint` | — | 原样放过 |
| `dsh-dot`（我们自己 `deliver` 的） | — | 已是信封，放过；记下它的 `replyTo` |
| 其它没见过的 | — | 原样放过，每种记一次审计（`trunk-unknown-inbound`） |

改写出错时这一步原样放过，记审计。实测（12-05）：改写后模型看到的、会话日志里存的都是改写后的文字；定时任务照常标为已投递。

## 2. 她的工具

| 工具 | 谁的 | 说明文字 |
|---|---|---|
| `send` | 主干（`channel.js`） | 我们的中文 |
| `hand`、`interrupt_agent` | 宿主的子代理工具（`hand` 的预设只有一个 `dot-hands`，是默认也是唯一允许的，她不用填） | 宿主的英文 |
| `schedule_create`、`schedule_list`、`schedule_view`、`schedule_edit` | 宿主的定时工具 | 宿主的英文 |
| `ask` | 主干（`ask.js`），`dot.ask` 设了才有 | 我们的中文 |
| `read`、`write`、`edit` | 宿主的文件工具 | 宿主的英文 |
| 记忆盒子的工具 | 记忆（`tools()`；自带的盒子没有） | 盒子的 |
| `account`、`qq_sticker_keep` | 手机、QQ 组件注册给所有会话的全局工具；工具包 `registerHers` 说是她的，也登记了「落在哪」，所以她和她的手都有（兼容层不给别的会话） | 我们的中文 |

`send`、`ask` 和记忆的工具只挂在她的会话上（`agent.ctx`）。全局的工具从她的会话里藏起来（`isHers` 为真的除外：工具包用 `registerHers(tool)` 说是她的，她的会话里不藏也不拒，收回时一起收回）；她预设里子代理控制包带进来、但不给她的 `send_message`、`wait_agent`、`list_agents`、`list_subagent_models` 也藏起来。

她只通过 `send` 说话：一次一到三个气泡，一个气泡是一条 QQ 消息，按长度隔开发；不写 `to` 就发到 `replyTo`；发到别处或带图，走 QQ 自己的发送闸。一张图一次 QQ 调用，事先不查：QQ 说发了就列在结果里（`[图 …]`）；QQ 报了错，就照 QQ 的原话说这张没发出去，图是路径时附一句路径是在她的电脑里读的。她写的纯文字不外发。

宿主工具的英文说明改不了；怎么用写在她系统提示里我们的用法段里。

## 3. 系统提示

她的整个系统提示是她会话上的一个 `complete` 段，宿主的运行时上下文关掉（`suppressRuntimeContext`）。宿主做不到其中一样时，改在 `system-prompt/assemble` 里替换，记审计（`trunk-degraded`），探针里写明；她的请求里的系统提示不是我们写的那份时也这样，从下一步起。

顺序固定，块与块之间空一行：

| 顺序 | 块 | 主人 | 上限 |
|---|---|---|---|
| 1 | 行为说明（`dot.trunk.behavior`）：怎么读信封、怎么说话、不必句句接 | us | 800 字 |
| 2 | 手的用法（`dot.trunk.hands.usage`） | us | 300 字 |
| 3 | 提醒的用法（`dot.trunk.clock.usage`，带本机时区） | us | 300 字 |
| 4 | 问老师的用法（`dot.trunk.ask.usage`），设了 `dot.ask` 才有 | us | 300 字 |
| 5 | 人设卡 `<home>/persona.md`，原样，不经填字 | him | 不设 |
| 6 | 记忆的块（`blocks('her')`） | her（盒子给的） | 盒子给的 |

记忆的块若主人写成 `us` 或 `him`，排到同主人的块后面（先 us、再 him、再 her）。块有 `title` 时第一行是 `# <title>`；`her` 的块有上限时标题后面加用量，例：`# 你的记忆 [55% — 1,973/3,600 字]`。`us` 的块超过上限不截断，记一次审计（`trunk-block-over`）；内置的由测试守着不超。

记忆的块只在她的会话打开、恢复或成功压缩后由盒子重读（协议 C4）。宿主会追加中途变化的系统提示。

`dot-chat` 在加载预设时检查宿主压缩组件是否支持 `retainTail`。支持时设置 `thresholdRatio: 0.125`、`retainTail: true`、`retainRatio: 0.04`，让常规自动压缩保留最近一段原始消息。旧组件仍只收到 `thresholdRatio: 0.1` 和 `retainTokens: 24000`。实际触发点受模型窗口、预留空间和用户的模型配置影响。手沿用原配置。在这两版 0.4 Alpha 上，启用原文保留会关闭近期引用。夜间和手动调用的 `compactNow` 及上下文溢出路径，都按零原文预算选择压缩范围。执行 `/dot doctor` 才读取主会话的实际预设和模型覆盖。

手就是她会话的子代理（会话头 `origin: subagent`，`parentSession` 是她的会话），没有地方、没有设备、同时几只都行。**一个工具到得了手里，只有一个条件：有工具包在 `src/lands.js` 登记过它的调用落在哪**（登记一个返回空的函数也算：「这个工具只看」）。别的——宿主和别的插件给所有会话的全局工具——对手藏起来，叫了也拒（兼容层）；工具包卸了，它登记的跟着走，工具也就不给手了。所以：加一个设备 = 它的工具包登记它的工具；给手加一个宿主工具 = 预设 `dot-hands` 加一行 + 一处登记。现在手拿到的：宿主的 `bash`、`job_output`、`job_list`、`job_kill`（电脑的包登记，命令行跑在她的电脑里）、`web_search`、`web_fetch`（查资料的包登记），她的手机 `phone_*`（手机的包）和电脑浏览器 `browser_*`（电脑的包），她的 `account`（手机的包）和 `qq_sticker_keep`（QQ 的包）；她自己的另外那些（记忆、`send`、交事）和 qq-bridge 的不给。手的会话开头有一段 `dot-trunk:hand`：手的说明（`dot.trunk.hand.note`，us，300 字），加上记忆对手给的块（`blocks('hand')`，main 只给 `self`，simple 给空数组）。手拿不到她的工具和她的系统提示。

同一个 `dot-hands` 预设处理明确委托和她自己的探索。替人办事时，主会话在 `hand` 的 `prompt` 中引用有关原话，补上仍然有效的决定、必要限制和已知结果。手看不到整段对话。交出去后如只需等结果，主会话可以结束本轮。预设前缀与 `dot.trunk.hand.note` 都让她以自己的身份使用设备。探索时可以改变方向或停下。结束语以实际结果为先，个人取舍影响了结果时可以带上缘由。需要对外回复时仍由主会话调用 `send`。`bubbles` 若提供，须有一到三项，同一项里换行仍只发一条。

手继承她会话的文件夹（他电脑上的 `<home>/her`），宿主的运行时上下文把它当工作目录告诉手（这是必须的上下文，`suppressRuntimeContext` 也留着它）；可手的命令行在她的电脑里跑，那里没有这个文件夹。所以手的会话上，凡是写着这个文件夹的运行时上下文，都按名字用一条空的盖掉：手不被告诉工作目录，而不是被告诉一个错的。盖掉了哪几条记在探针 `hands.unsaid`。

`phone_look` 支持整屏和局部放大，`browser_look` 支持当前可见区域的截图。`phone_look` 和手机动作后读到空树时会自动附图，动作后整图相同则只说明相同。`phone_look`、`phone_open`、`phone_tap` 和 `phone_wait` 支持 `image: true` 明确要图或 `image: false` 关闭常规附图。手机放大或目标变动时可以另外返回用于定位的图片。`browser_open`、`browser_act` 仍默认给文字，按需用 `image: true`。附图失败会保留动作回执。图片经附件仓库给模型看，也会存成她电脑里的文件（`/home/gem/screenshots/`，按工具生成的文件名轮换，保留 30 张普通图片，跳过链接和子目录），结果里一句「截图存在 <路径>」，返回时文件已经在了。这个路径她 `send` 的 `images` 认（QQ 的后端在她电脑里读它），手的命令行也看得到。写入失败时告诉她原因。副本已存好但清理旧图失败时，返回新图路径并记录警告。

手机和浏览器按调用会话记住实际列出的编号。检查和执行都用同一会话的编号，各自重新读当前页面。目标已失效时返回原因，不借用另一只手看到的同号控件。浏览器动作后，短页在 40 行、合计 2400 字符以内时一起返回正文，长页保留控件列表，按需用 `browser_look` 找原文。

手机的 `zoom`、`target`、`into` 和拖动路径都能直接照抄屏幕上的 `[号]`、`「原文」` 或 `(x,y)`。也可传整数编号、文字、坐标数组或写成字符串的 `[x,y]`。纯数字串按完整文字匹配，保留前导零，找不到也不转成编号。屏幕上有与位置写法完全相同的文字时，须用 `「原文」` 指定文字，或用整数、数组指定位置。只解析目标字段，输入内容和等待的文字保持原样。

编号绑定上次列出的控件，按窗口、控件和行重找。同一个可点击控件的重复标签只列一次。同一容器内平铺的文字只和同排唯一的按钮关联，遇到滚动区域或缺失节点就停止推断。不同控件同名时交回候选。坐标用原屏像素，从左上角 `[0,0]` 起。放大只改变看见的细节。落点在刚给出的局部内时，以它核对。其他位置用最近的整图。坐标越界会返回当前尺寸。转屏后须重新定位。

无可读控件时，点名或等待文字可用 macOS 自带 Vision 在本地识别。识别只在需要时启动，不写图像临时文件。其他平台仍可看图和按位置操作。确认文字消失要先见过它，并能在同一窗口复查。读不到就报告无法确认。 `phone_swipe` 指定 `until` 时优先报告找到的目标，即使编号超过常规的 60 项。

每只手结束时，主会话随原委托和手的回报看到这只手最近一条手机回执。点按记实际落点，回车只记按键，不带输入内容。已交给手机但回执丢失时标明结果未知。后续看屏保留这条信息，没拿到回执的手不附加这一行。Android 接收输入和应用实际办成要分别核对。复查只看还缺的事实，明确要求再次操作时可以再做。

## 4. 拦

### 4.1 阀门（她和手的每一次调用，`tools/pre-execute`，排在最前）

只有一条规矩：不花钱。阀门（`gate.js`）不认识任何工具名、设备、地方，只读两样：调用的输入，和工具包在 `src/lands.js` 给这个工具登记的函数说的一行「落在哪」（没登记就是空）。

- 输入里的任何字串、或那一行里，有一段是付款链接（`MONEY_URL`，按 scheme）：拒。
- 钱的 App / 网站（`MONEY_APPS`）只比那一行里像包名、域名的带点标识（`com.eg.android.AlipayGphone`、`pay.example.com`，文件名不算）；付款按钮上的字（`MONEY_WORDS`）只比那一行。都不比输入。

所以模型自己写的东西（打的字、搜的词、要读的网址）从不拿去比 App 和字，只比落在哪。各工具包的那一行：

| 工具 | 那一行（例） |
|---|---|
| `phone_tap` / `phone_type` / `phone_swipe` / `phone_key`（回车、删除） | `在 支付宝（com.eg.android.AlipayGphone） 里点 [7] 按钮「确认支付」(540,2100)`；打字只说往哪个框打，不带字 |
| `phone_key` 返回 / Home / 最近任务 | `按返回键`（不写前台 App） |
| `phone_open` | `打开 支付宝（com.eg.android.AlipayGphone）`、`打开链接 alipays://…` |
| `browser_act`（除了 wait） | `在 pay.example.com「收银台」 点 [e9] 按钮「立即支付」`；打字只说往哪个框打 |
| `browser_open` | `打开 https://www.binance.com/`；换标签页、刷新带页面；后退、前进不带页面 |
| `bash` | `运行命令（在 /home/gem）：ls` |
| `send`（她的） | `发 QQ 消息到 user:987654321`（不写 `to` 时是她这时的去处） |
| `phone_look`、`phone_wait`、`browser_look`、`browser_act` wait、`web_search`、`web_fetch`、`job_output`、`job_list`、`job_kill`；她的 `hand`、`interrupt_agent`、`schedule_*`、`ask`、`read`、`write`、`edit`、记忆的工具 | 空（只看、只等，或者没有一个「哪里」可说） |

工具没登记的，只看输入里的链接，每个工具名记一次审计（`trunk-gate-unlanded`）：这条审计的意思就是「没人担保的工具」——手的工具都登记了，她的也是。「落在哪」的函数或阀门自己出错：记审计（`trunk-gate-error`），放行（暂定，等他定）。拒绝的话是 `dot.trunk.gate.money`，`what` 是那一行（没有时是「打开一个付款的链接」）；拒了记审计（`trunk-gate`），探针里记次数（`valve`）。拒绝时这一步不做，理由给她或手。阀门放行的调用打上 `dotGated`，电脑的闸（`src/computer/gate.js`）就不再问。

### 4.2 她的调用（她会话上的 guard）

不是行为上的闸，按这个顺序，第一条否决就否决，理由是给她看的中文：

1. 不是她的工具（§2 的名单之外，包括藏起来的）：`dot.trunk.refused.tool`，列出她能用的。
2. 提醒的 `target` 不是本会话（`this_session`）：`dot.trunk.refused.schedule`。
3. `read`、`write`、`edit` 的 `file_path` 不在她的文件夹里（按真实位置，链接出去也算出去）：`dot.trunk.refused.path`。
4. 记忆的 `check`（自带的盒子：记忆文件写过上限时拒，带用量）。出错按放行，记审计（`trunk-check-error`）。

都放行的 `hand` 告诉记忆一件 `task`（`place: 'hand'`）。再交一件时手还在办，主干不拦。`send` 自己的检查（气泡数、去处、QQ 连没连上、QQ 的发送闸）在 `send` 的结果里告诉她，不是 guard。

### 4.3 手的调用

阀门之后只有记忆的 `check`（`who: 'hand'`，多带 `exec`）。没有别的。

## 5. 主动机会

安静一阵后偶尔往她会话里送一条 `system`，告诉她现在是自己的时间。默认正文显示他上次说话和她上次私聊他的时间，`replyTo` 仍是 `owner`。她可以找他，也可以安静。自定义模板仍能取 `{him}`、`{her}`、`{hands}`。空闲和夜间只附磁盘告警，`/dot status` 与体检保留正常读数。

设置 `dot.chance`（`quietMin` 90、`everyMin` 120 ±30%、`perDay` 3、`hours` [9, 23]、`off`），状态存在 `dsh-dot-trunk.json` 的 `chance`。他说话（任何地方）、她在他私聊里发了话，安静重新算。她在一轮里、有手在办事、手的日额度用尽、QQ 没连上或没设主人时不自动送。`/dot trunk chance` 立刻送一次（照样计数）。

### 5.1 她发起、之后才回来的事：来处

手和提醒是她发起、过后才由宿主送回来的。回来时该回到她发起时 `send` 会去的地方。这个地方按宿主自己给的身份记，不靠先后顺序，也不靠文字：

- 她的 `hand` 或带 `prompt` 的定时调用**执行时**（`tools/execute`，所有拒绝之后）记下此刻 `send` 的默认去处，挂在这次调用上。
- **手**：调用成功的结果里有宿主给它起的名字（`value.name`）；她会话里的 `subagent/catalog` 事件给出这个名字对应的子会话 id；两样到齐就把去处记到这个 id 上（审计 `trunk-hand-from { hand, to, task }`）。手结束的通知带 `senderSessionId`，按它取回来处和当时给手的 `prompt`，在同一个信封里给她看交代和回报。审计沿用单行最多 80 字的任务名，优先用 `description`，没有才取 `prompt`。记忆只在派手时收到一次交代。正常结束只表示手已返回，完成了什么看回报。手活不过重启，所以只在内存里。
- **提醒**：调用成功的结果里有它的 id，记进 `dsh-dot-trunk.json` 的 `set`（最近 200 条）。到点时宿主的消息里带着同一个 id。
- 调用失败：什么都不记。同一轮并行交出的几只手各记各的。

回来时正文里写一个括号（`dot.trunk.where`），`send` 的默认去处设成来处。**来处不知道时不替她猜**：重启前交出的手、这一版之前定的提醒、同时到点而来处不同的几条提醒，括号里写明不知道，默认去处清空，`send` 不写 `to` 会被拒绝并让她写上。

`send` 的默认去处在一件事**进入她的对话时**（`agent/pre-step`）才改，不在交给宿主时改：她正在一步里时来了别处的消息，这一步里的调用仍算原来那处的。

**同一步里进来的东西不止一个地方**（比如群里的消息和他的私聊一起进来）：默认去处清空，这一轮里 `send` 要写 `to`，这一轮里交出的手和定的提醒回来时也没有来处（审计 `trunk-places-mixed { places }`）。每条消息的信封里写着它从哪来，她照着写。

审计：`trunk-hand-started { session }`、`trunk-hand-from`、`trunk-result { hand, stop, to, task, tokens }`。

**手机交接**　只有进入执行阶段的手机工具参与收尾。手正常结束，且回报末行独立写了「手机：使用完毕」时，收尾才回桌面（`trunk-phone-home`）。最后一次动作已按 Home，后面的查看、等待不会触发第二次按键。明确写「手机：用户接手」时，保留当前前台任务（`trunk-phone-handoff`）。

缺少明确去向、手被打断或 Home 回执不明时，收尾不再操作手机，主会话会看到去向未确认（`trunk-phone-unconfirmed`）。常驻应用沿用原来的闲置检查。只有明确交给用户接手的前台任务才会一直保留到用户离开。几只手共用手机时等最后一只结束再处理，明确交接优先，全部同意收起才自动回桌面。收尾失败也会告知主会话。

**QQ 带来的话不说两遍**：她手机上的 QQ 登着同一个号时，QQ 通道刚送进来的一句话（两分钟内），手机上 QQ 那条同样内容的通知不再送给她。别的 App 的通知、QQ 通道没带来的 QQ 通知照送。

### 5.2 手一天的用量

手沿用宿主的正常压缩时机。手的预设关闭了摘要前的工具回执裁剪，让摘要能看到旧回执的中段，新回执在第一次使用前也能保留。摘要能否保住具体事实仍取决于模型。

所有手的 `assistant/message` 和 `compaction/summary` 上报的 token 记进 `dsh-dot-trunk.json` 的 `hands`（每个本地日一个数，手结束时和她的轮末落盘）。到了 `dot.handDayTokens`：`hand` 在 guard 被拒，主动机会不送。审计 `trunk-hands-over`（一天一次）。不区分谁交代的。开发用的 `bench` 将摘要计入独立的 `summary` 字段，普通请求和摘要各列 `tokens`、缓存命中和缺少用量的次数。

### 5.3 每天一次的收拾（协议 C15）

`dot.night`（`after` 3、`quietMin` 60、`foldOver` 50000、`off`）。两段：

1. 条件满足的那一分钟：给她的文件夹记一个版本 → `moment('quiet')` → 送一条 `system`（`dot.trunk.night` + 盒子给的字）。此时只在内存里记「正在收拾」。
2. 她的下一个 `turn/end` 之后（等 1 秒让状态落定）：这一轮里进过 `message`、她或手不空、对话不到 `foldOver`，任一条成立就不收；否则 `moment('beforeCompact')`，main 会等正在进行的日结。期间收到消息或她和手忙了就跳过压缩。返回有字就送进去且不收，没字才 `compactNow(她的 agent)`（`agentPresets.serviceFor(agent, 'compaction')`，没有就 `ctx.get('compaction')`）。然后再记一个版本，把当天写进存储的 `night`，审计 `trunk-night { folded, skipped }`。

出错记 `trunk-night-error { step, why }`。她的会话还没开过时不做。没有超时：轮末没来就不算做过。

## 6. /dot 与给别处的服务

- `/dot` 或 `/dot status`：会话、预设、工具、系统提示各块字数、QQ 与等着送进去的、主动机会、记忆盒子的 `status()`、降级、探针文件。
- 登记名以 `*` 结尾时按前缀算（`registerLands('mcp__dot-qq__*', …)`、`registerHers('mcp__dot-qq__*')`）：一个服务的工具名要挂载后才知道。
- `/dot trunk probe`：写并显示探针（`<dsh home>/dsh-dot-trunk-probe.json`）。
- `/dot memory [...]`：后面的字原样交给记忆盒子的 `command(text)`，回它给的字（截到 8000 字）；盒子没有这个调用就说没有。
- `/dot trunk chance`：见 §5。
- `/dot trunk night`：立刻送一次收拾的那条（§5.3）。
- `/dot trunk bench <计划.json>`：只给开发用。计划在 dsh 的家目录下：`{ name, runs: [{ label, prompt, effort?, note?, reset?, times?, minutes? }] }`；按轮次一只接一只起手（宿主的 `startActivation`，`dot-hands` 预设，`delivery: 'caller'`），`effort` 和 `note`（冻结进这只手开场的字）只对这一只生效，`reset` 是起手前在她手机上跑的 shell 行。每只一行写进 `dsh-dot-bench.jsonl`：步数、出错、token（输入、缓存、输出）、耗时、怎么结束、最后的话。
- `dshDotTrunk` 服务（兼容层用）：`home`、`session()`、`hers(id, cwd)`、`isHand(id, cwd, header)`。兼容层把手归为 `hand`：只给在 `src/lands.js` 登记过的工具，加上 `compat.handTools` 里写的别的插件的工具（名字，或以 `*` 结尾的前缀）；其中 qq-bridge 的不给（§3）。

## 7. 主干在哪几处调记忆

记忆盒子由 `createMemory({ ...dot.memory, dir: <她的文件夹>, texts: <home>/prompts/memory-box })` 造出（`dot.memory.box` 可换成别的盒子，见协议 §1）。主干只在这些地方调它：

| 调用 | 何时 |
|---|---|
| `blocks('her')` | 拼她的系统提示时（每次请求取一次；盒子自己决定何时重读）；`/dot status` |
| `blocks('hand')` | 普通手创建时取一次，整个任务沿用。开发 bench 跳过 |
| `tools()` | 启动时一次：它给的工具挂到她会话上 |
| `check({ who, tool, input })` | `who` 是 `her` 或 `hand`。她的调用在 guard 前三条都放行之后；手的调用在阀门放行之后（多带 `exec`） |
| `observe(event, recalledChars)` | 主干投递一件事、改写宿主消息、确认发出 `said` 或成功交出 `task` 时调用，不等待。第二个参数是这次实际附上的自动回忆长度，超时或没附时为 0 |
| `recall(event)` | 一条 `message` 进会话之前（`deliver`，以及他在宿主界面打的字）。等 `dot.recall.timeoutMs`（默认 400 毫秒），过时当空；结果截到 `dot.recall.maxChars`（默认 1200 字），附在消息末尾，前面一行「（记忆里翻到的，旧的，不一定准）」 |
| `moment('opened', { how })` | 她的会话可用时通知。刚开用 `start`，续上用 `resume`，收到没有 `data.error` 的 `compaction/end` 后用 `compact` |
| `moment('hand', { id, live })` | 她的一只手来了（`live: true`）、走了（`false`） |
| `moment('quiet')` | 每天收拾时一次（§5.3）；返回的 `{ text }` 接在那条消息后面 |
| `moment('beforeCompact')` | 主干自己要收对话之前（§5.3）；返回 `{ text }` 就送进她的会话，这次不收 |
| `observe({ kind: 'task' })` | 她的 `hand` 调用成功、宿主已经起了手之后（不在放行时） |
| `status()` | `/dot status` 里的一行 |
| `command(text)`（可选） | 他打 `/dot memory <text>` 时 |

盒子出的错都不挡她：审计 `trunk-part-error`（`part: memory`、哪个调用），当作没有返回；`check` 出错记 `trunk-check-error`，按放行；`status()` 出错少一行。

## 8. 宿主事实（实测或源码）

| 事实 | 来源 |
|---|---|
| `complete` 段整段接管系统提示，生效 | 实测 12-04 |
| 系统提示中途变化时追加而不是替换；压缩后以最新版重装在开头 | 源码；实测 12-05 |
| `agent/pre-step` 可改写、可丢弃进会话的消息；改写后日志与模型一致，定时与子代理状态正常 | 实测 12-05 |
| 子代理 `delivery:'caller'` 时结果以 promise 返回、宿主不发通知；但父会话的子代理目录里留有条目 | 实测 12-05 |
| 定时任务整台宿主共享，存 `~/.dsh/storages/schedule.json`；最小间隔 60 秒；宿主界面可见可改 | 源码；实测 |
| 没有压缩之前的钩子；有空闲时可调的立即压缩 | 源码；实测 |
| 压缩摘要是英文工程检查点；事实保住，文体全变 | 实测 12-05 |
| 上下文窗口 1,048,576；自动压缩阈值 727,040；她现用约 46,000 | 实测 12-05 |
| 被压缩的原话仍在日志里（shadowed）；全文搜索默认关，可在预设里打开 | 实测 12-05 |
| 宿主的 glob、grep 在我们的环境里不通（子进程被改道进虚拟机） | 实测 12-05 |
| 技能清单以 `skill-catalog` 消息进会话；默认会带上他自己的和宿主自带的技能 | 实测 12-05 |
| 手的会话里「问他」档固定被拒，错误文字是不带原因的英文 | 源码；实测 12-04 |
| 宿主各段文字（提醒、通知、压缩前言）写死，无模板 | 源码 |
| 工作目录是必须的运行时上下文，`suppressRuntimeContext` 只去掉可选的；同名的上下文登记在一个会话上就盖过全局的 | dsh-persona README、dsh-system-prompt 源码；手上的效果未在真机看过 |
| 她 `send` 的图是路径时，QQ 的后端（NapCat / SnowLuma，都在她的电脑里）按 `file://<路径>` 自己去读：路径要在她的电脑里 | 源码（qq.js imageSegment） |

## 9. 还没做

- 记忆的 `closing` 时刻：主干还不发。`quiet` 和 `beforeCompact` 只在每天收拾时发；白天宿主到阈值自己压缩的那一次之前没有（宿主没有压缩前的钩子）。
- 压缩摘要仍是宿主写死的英文检查点。要换成保住口吻的摘要，只能自己继承宿主的压缩引擎（`summarize()` 是它留的唯一入口），和宿主版本绑得紧，没做。
- 她记下的做法（`howto/`）仍由她交事时自己写进 `prompt`。共享 `self` 不会自动读取她的文件夹。
- 主动机会并进宿主的定时任务。
- 手没有宿主的读文件工具（`read` / `read_image` 走宿主进程，能读他 Mac 上任何路径，12-06 从手的预设里拿掉）：手读文件用命令行，在她的虚拟机里；看屏幕和页面用设备自己的「看」工具。
- 阀门和「落在哪」出错时：记审计，放行（他 12-06 定的）。
- 她的会话搜索（宿主的五个工具）开不开、给哪几个。
- 群聊：信封已支持；`mention` 下引用她的消息或引用一条 @ 过她的消息也进来（`src/qq/qq.js`）。
