# dsh-dot 现在是什么样

只写现在成立的事。为什么是这样、量过什么，见 `DESIGN.md`（按日期记的决定和测量，只往后加）。两边对不上时，以这里和代码为准；这里和代码对不上时，以代码为准，并改这里。

## 一句话

dot 是一个在自己手机上过日子的角色：有自己的手机、账号、作息；他是她 QQ 里的一个联系人；两次对话之间她在过自己的生活。她在自己的对话里拿主意，事情交给手去做，说出去的话由一次只带人设卡的调用写。能干活是附带的。

## 总则

遇到设计问题，按这几条判：

- 她的日子只由真做过的事组成；模型写的叙述不当成事实（0.24）。
- 事实只记在代码写的账上，每个读者自己措辞，谁也不读别人写好的句子（0.25）。
- 底层知道、却没如实告诉她的事由代码改；她本可以从经验里学会的判断留给她（11-27）。这是代码能替她改什么的判准。
- 判断不了就拦：读不出、认不出、没有规则的，一律当成要问他的事，不因为「不认识」放行（11-23）。
- 按结构修，不逐条打补丁；能删就不加（11-24「删掉没起过作用的」、11-26「按结构修」）。
- 她说话的样子只从人设卡来（他的卡里「## 怎么说话」那一节），代码和提示词只管格式（11-26）。

## 全貌

```
   他的话 ─┐                                        ┌─ 手机
 有人写来 ─┤                                        ├─ 她的电脑
   定时 ───┼─▶ arrive ─▶ 拿主意（人设 + 记忆 + 事情簿）─ hands ─▶ 动手 ─┼─ 查资料
 自己的时间 ┤                 │            ▲                        └─ 本机
 手做完了 ─┘                 │            └──── 事情簿（代码记）◀──┘
                             └─▶ 说（只有人设和事实）─▶ 出口 ─▶ QQ / 她的窗口 / IM
```

| 地方 | 是什么 | 读什么 | 写什么 | 预设和工具 |
|---|---|---|---|---|
| 拿主意 | 她的对话：插件为她开的那一个（`dot/sessions.js`） | 人设卡的 `decide` 部分（`interlude:canon` 段）、`dot.rules`、记忆（`dot:memory`）、手机 / 电脑 / QQ 在她这边的那段（`phone.hers`、`dot.computer.hers`、`qq.channel`）、跟着每次到达的短消息（`dot:now` 带事情簿那几行、`dot:recall`、`dot:facts`、`dot:said`、`dot:pushes`、`dot:woke`、`dot:say`）、进来的东西 | 交代手（`hands`）、要说的意思和要带的内容（`say` 的 `about` / `points`）、他的同意（`his_ok`）、记忆（`memory`）、`later`、`~/dot/her/` 下的文件。她在对话里写的字没有人读 | `dot` 预设（`cordis.patch.yml` `preset-dot`：读写文件、定时、目标、压缩）；`dot.lean` 时只留 `HER_TOOLS`（`src/tool-prefixes.js`） |
| 动手 | 一件事一个会话（`dot/hands.js`），没有人设、记忆、QQ | 要做的事、手艺簿里那个地方的笔记、`dot.hands.system`、那个地方的操作说明（`phone.device` 等） | 设备上的操作；`done` / `ask_her` / `wait_for` | 四个预设 `dot-hands-phone` / `-computer` / `-host` / `-web`（`HANDS_PRESETS`）；设备工具由 compat 按 `hands:<地方>` 给 |
| 说 | 一次单独的调用（`dot/say.js`），系统提示词只有人设卡的 `say` 部分 | 最近的原话、事情簿给的事实、她 `about` 里那句意思、她的要点（`points`，和事情簿的句子同走「照着说」）、她的表情包、以前怎么回的 | 发出去的话，经一个出口（`dot/outlet.js`） | 不带工具；`dot.sayEffort`（off）、`dot.sayMaxTokens`（600） |

## 什么叫醒她，从哪进来

- **一个入口**：进她对话的一切都是 `arrive({ kind, for, … })`（`dot/arrive.js`）。`kind`：`his`（他的话）、`person`（有人写来：通知、QQ 消息、一件事在等的回复）、`push`（App 自己的推送，不单独进，跟着下一次）、`hands`（手回来）、`setup`（设备装好）、`own`（自己的时间）、`note`（插件留的一句，不叫醒）。
- **等着的落盘**：他的话和有人写来的，从到达到交进她的对话（或被丢掉）这一段记在状态文件的 `pendingArrivals` 里；dsh 重启 20 秒后把还在的再经 `arrive()` 送一次（`arrive.restore`，审计 `arrivals-restored`），超过 12 小时的不送。已经交进对话的不记、不重送。推送、手的结果、插件留的话不记（手的结果有事情簿）。
- **能不能进只由 `holdFor` 一处说**：他的话等缓冲关（`ownerQuietMs` 1500 / `ownerMaxWaitMs` 6000 / `ownerTypingMaxMs` 15000）、气泡发完、交接完；她睡着和一轮在跑都不挡（他叫得醒她，跑着的一轮 steer 进去）。有人写来的等她醒、等合批（`notifyBatchMs`）、等交接、等她这一轮结束。自己的时间等她醒、等她什么都不在做（`quiet()`）。其余只等交接。
- **通知**：有人发来的才叫醒她（认得出发信人，或 App 标成消息 / 来电）；App 自己的推送留最近 `pushesKept`（12）条。QQ 连着时手机 QQ 的通知不进。
- **一轮是谁的**（`dot/turns.js`）：一个字段 `by`（`whose` him / her / schedule，`where` qq / desk，`form`，`thing`），只由 `turns.js` 按进这一轮的东西写，别处只用 `heSpoke`、`forHim`、`overQq`、`atHisWindow` 读。
- **一个回答**：他的话让她去做一件事时，回他之前等 `ackHoldMs`（15 秒）：到点时他要的事都没在做了，只由结果那一轮回一次；还在做，先说一声；这期间他又说话，不单独回。
- **先读再说**：要发给他的话还没出去、他又有她没读到的话（`arrive.hisUnread`），这次先不说；连着最多让 `ownerPreemptMax`（2）次（`voice.readFirst`）。
- **失败是一种结局**：她的一轮以错误结束、或他的话 `ownerLostMs`（45 秒）内没被接到，插件以自己的名义告诉他（`dot.turn-failed` / `dot.turn-lost`），`failureNoticeMs`（10 分钟）内同类一次。上下文超长不算失败：交接到新对话，这一轮收到的东西经 `arrive()` 再送一次。一轮 `turnStallMs`（5 分钟）没有会话事件记为卡住；两次时钟之间超过 2 分钟（`HOST_ASLEEP_MS`）算机器睡了，不计进去。

## 手

- **一件事一个会话**：`hands { device, do, say?, add?, stop?, after? }`（`dot/tools.js`）。`say` 是要手打出去给人看的话，由「说」写好再交给手。每件事的手没见过别的事；`after` 只接那个地方上一件没做成的。
- **四个地方**：`phone`（她的手机）、`computer`（她的电脑）、`web`（查资料，不碰设备）、`host`（跑着 dsh 的这台机器，只在他的事上去，自己的时间里不去：`dot.hands.host.his`）。去哪由她的对话判断，代码不路由。
- **一个地方一把锁**（`hands.js` `holder(device)`）：各一次一件，不同地方同时做；交到正忙的地方当场回 `busy`（在做什么、谁要的、多久了），不排队。别的会话（qq-bridge 管理员私聊；没有 compat 时任何会话）直接用手机或电脑时占住它，这一轮结束或 `DIRECT_IDLE_MS`（2 分钟）不碰就放开（`laneGate`，prepend 的 `tools/pre-execute`）。
- **收尾**：`done { summary, detail, task, reached, awaiting }`。`reached` 必填，`false` 记 `failed`（`not-reached`）。这件事里放行过碰到别人的一步（`call`、`message`、`friend`、`send-file`）时 `awaiting` 必填（等谁回，不等填空串），没填不算收尾。要人定的用 `ask_her { question, for: her|him, screen }`，这件事以 `stuck` 结束在那个问题上。
- **等待是一步**：`wait_for`（屏幕上出现 / 消失某几个字、来一条通知、或只等几秒），代码每 `waitPollMs`（2 秒）看一次，最多 `waitMaxMs`（120 秒）。等别人回不占手：记成事情簿上的 `awaiting`，最长 `awaitMs`（24 小时），有人用那个名字在那个 App 来消息就记成答复并叫醒她。
- **代码数的上限**：同一类错误连着 `sameErrorNudge`（3）次提醒换办法，`sameErrorStop`（6）次停下记 `failed`（`same-error`）；连着两眼屏幕一样、中间没动作，提醒一句（`dot.hands.same-screen`）；一件事花到 `thingCostCap`（100 万折算 token）停下，变成要他点头的事；一段做满 `handsMaxMs`（10 分钟）记 `timeout`。
- **工具按地方给**：手机和查资料的预设只有查资料；电脑和本机多命令行、读文件、任务（fs 插件的 `write` / `edit` 关着，改文件走命令行，闸门看得到）；本机没有查资料。不是那个地方的工具在判档之前就拒（`hands-not-theirs`）。不是用这四个预设建的手的会话只有 `ask_her`、`done`、`wait_for`。
- **命令落在哪**：电脑组件开着时命令行都进虚拟机，分流只看起始目录（`computer/subprocess.js` `routeFor`）；本机的事从 `<dsh>/dsh-dot-hands/host` 发起，走 dsh 自己的本机运行器，不收 `workdir`。

## 两本账

**事情簿**（`dot/ledger.js`，只由代码写）。一件事一条：`id`、`asker`（him / her）、`device`、`task`、`state`（running / ended）、`outcome`（done / stopped / failed / timeout / stuck）、`by`（him / her / code）、`cause`（restart、no-session、interrupted、broke-off、no-result、timeout、stopped、command、over-cap、not-reached、same-error、he-spoke 等）、`error`、`summary`、`detail`、`name`、`question`、`ask { for, kind, subject, tier, what, screen }`、`steps`、`tokens`、`units`、`yuan`、`awaiting`、`back`（结局送到她面前的时刻）、`told`（他真听到的时刻：「说」那次的话里有它且整段送到了）、`shown`（没说成的旧结果摆到她面前的那一次；不算他听到）、`closed`。
- **还欠着的**（`openOf`）：在做的；他的事结束了他还没听到的（`owedToHim`）；问他的还没答的（他下一句话读过就算答了：`askSettled`）；在等别人回的。不因条数或时间被挤掉，了结才离开。其余是历史，留最新 100 件。
- 她每轮那几行（`things.thingsLines`，最多 `THINGS_LINES_MAX` 8 行）、「说」拿到的事实、面板，都从这里读。`/dot owed` 列欠他的，`/dot close <id> [原因]` 由他关掉。重启时没结束的一律记 `failed`（`restart`），告诉她一次。
- **欠他的结果什么时候说**：在它自己的那一轮——第一个拿到这个结果的那一轮（`met`，那一轮开始时记下，`turns.js`），照事情簿说、必须说到。那一轮断了（余额用完、重启）没说成的，不塞进他下一句不相干的话里：她只是在和他说话时，作为一行事实摆在她面前（`dot.say.fact.untold`），提不提是她的；摆过一次、她开过口，就不再摆，她每轮那几行里也不再列（`shown`）；这不算他听到了：事情簿上它还欠着，`/dot owed` 里标「给她看过，没照着说」，她后来照着说到了、或他 `/dot close` 才了结。等着他的——要他点头的一步、问他的话、别人欠的回复——只要还开着就一直说。对他说的句子里，事情的名字用手收尾时给的短名（`things.whatOf`），没有才用她交代手的第一句。

**手艺簿**（`dot/howto.js`，`~/dot/her/howto/`）。地方是手机本身、每个 App、电脑。一件事结束按地方各记一行进 `_log.jsonl`（步数、错、事情簿的结局、用时、花费、占这件事的几成）；做成的一次记下走通的路（`route`），同一件事最短的那条是捷径。值得学的地方（有错、没做成、步数明显多于平常且 ≥ `howtoMinSteps`）由一次小调用重写 `<地方>.md`（≤ `howtoMaxChars`）。一件事里第一次到某地方，有笔记才给手（`dot.howto.given`）。她睡着时核对一遍（`dot/nightcheck.js`，`dot.nightcheck`）：去掉教训里的原因推测、去掉和后来在册记录对不上的，改前原样在 `_nightcheck.json`。**手艺簿和夜间核对留不留没定**，等有 / 无对照的结果。 每一行记着这件事在这个地方有没有拿到笔记和捷径（`notes` / `shortcut`：given、none、review、withheld）。有 / 无对照：`dot.howtoTrial`（默认关）开着时，到了有笔记的地方给不给由事情 id 的一个哈希位定，`/dot howto trial` 按两边列件数、做到几成、步数、错、用时、花费的中位数，一边不到 10 件就写明还分不出。

## 要他的事

- **四档**（`dot/gates.js`，代码按屏幕和动作判，不听自述）：`forbid` 不做（钱、理财和支付类 App 与站点）；`him` 他本人来（付款最后一步、实名人脸、人机验证、扫码登录、发到他手机的验证码；手停在那一页）；`ask` 先问他（装 App、权限、注册、条款、删东西、加好友、打电话发短信、改密码绑定、打手机号或像密钥的字、给不熟的人发消息、电脑上往外连或碰他的文件、花超 `thingCostCap`）；其余是她的（含按账号本登录）。批里判不了的一步整批不做（`refuse`，告诉手拆开）。
- **没有按钮**：宿主或插件在她的会话里要审批时，`approval/request` 的答复器当场答（他的同意盖得住就放行，否则拒绝并照上面走）。她用自己的话问他，他在自己开口的那一轮同意了，她用 `his_ok` 记下。
- **同意怎么对**（`dot/consent.js`）：种类相同、对象完全相同才算；没写对象的只盖没对象的请求。一次同意第一次用时绑在那件事上（6 小时），30 分钟没用就作废；他明说「以后这种都行」才长期（只对那个对象）。他自己开口要的事算提前的同意（`ahead`），给下一件这类的事用一次；碰到别人的一步（`REACHES`）只认他话里说到的那个人。
- **各设备的判法在哪**：手机 `gates.classify`（`PHONE_LOOK_TOOLS` 是只看的白名单，其余都是动作；点按按落点下的字判，读不出屏幕或前台 App 就问）；电脑 `computer/gate.js` 报风险（`risk()`）、`gates.classifyComputer` 加上浏览器此刻的页面判档，dot 在 `dshComputer.handsOf` 上声明哪些调用归它，不是她的手的调用照旧走 gate.js 的审批；本机 `gates.classifyHost`（只看的命令清单 `HOST_LOOK`、git 的 `HOST_GIT_FORMS`）加上 `computer/host-sandbox.js` 的盒子。
- **她能写的地方**：她自己的对话只能写 `~/dot/her/` 下面（`gates.herWritable`，按真实路径判，`her-write-refused`）；手的预设不注册写文件的工具（fs 插件 0.2.2 起认 `write: false` / `edit: false`）。

## 说和出口

- **她给的两样**（12-01）：`about` 是她的意思（看法、要问的、想怎么接），一句话，最多 `ABOUT_MAX`（50）字，超了 `say` 什么都不写、不发，告诉她字数和内容该放哪（`dot.say.about.long`，审计 `say-about-long`），不截断；给「说」时框成「你想表达的意思，不是原话」（`dot.say.about`，聊天、照着说、刚交出去三种共用）。`points` 是她要带过去的内容，一条一个事实或一项，和事情簿的句子走同一条路：照着说。
- **两种**：聊天（这一轮在事情簿上没有要说的、她也没给要点）——给对话和她手上有没有事，自由写；照着说（这一轮有事停了、到头了、要他点头，或她给了要点）——要说的是一组句子：事情簿的第一人称平白句子（`dot.plain.*`）在前、她的要点在后，一样的只留一句（`mustOf`），一次说完，「说」只拿他刚说的那句和这些句子，不给对话（`reportInput`、`dot.say.report`）。对别人、群里说时也一样：有要点就照着说（`dot.say.report.other`：说给谁、她对那里的印象、对方刚说的、他交代过这里的话），没有就照聊天说；对方刚说的（`context`）是摆在前面的一个事实，不当成她的意思。照着说时对他不能 `[不回]`（事情簿的结果欠着他，要点是她自己要带的），对别人可以。刚交出去的事只给「交给手了、还没东西回来」这个事实，不接固定句子；她可以 `[不回]`。他在场的事——刚交给手的、他说话时她停下的（`knownToHim`）——从不是必须说到的句子，只是摆在她面前的一个事实，不带事情的名字：没有别的要报时走这一种；旁边另有要报的结果时，作为一行事实跟在照事情簿说的那一种里（`dot.say.report.stopped` / `.opened`）。聊天那一种带一行时间（`sayNow`，`dot.say.now`）：现在几点、星期几、时段（代码给的词），和在这之前安静了多久（代码算的）；对话各行不带时间戳，照事情簿说的和手替她打的字不带。
- **一条还是几条**：发出去一行一条消息；单独一行的 ``` 包起来的几行是一条。她填 `together` 时这次写的整段由代码合成一条（行内换行用 `WITHIN`，到 QQ 再换回来），照着说的那种同时告诉「说」（`dot.say.together` 替换 `dot.say.report.lines` 那句「一行一条消息」），聊天那种只由代码合并、不改它的输入。说出去后给她看的原话里，一条里分了行的用 ``` 框起来（`say.js` `shown`）。
- **核对**：话里的数字（时间、次数、哈希）必须是给过它的（`unfounded`；她的要点、对别人说时的印象和对方的话也算给过的），不过就重写一次，再不过发句子本身（事情簿的句子和她的要点，`say-plain`）。`dot.replyCheck`：括号里的动作去掉，命中 `~/dot/persona.checks.txt` 的说法重写一次，第二次照发。聊天那一种的意思没有核对。
- **说话的样子**：只从卡里「## 怎么说话」来（切成 `persona/voice.md`，只给「说」）；卡里认不出这一节时，卡后面接上插件的几句（`dot.say.style`），并告诉他一次（`dot.card.no-voice`）。提示词只管格式：一行一条气泡，单独一行的 ``` 包起来的几行是一条消息；进展只照括号里说；`[不回]`。
- **以前怎么回的**（`memory.sayings`）：回他的那种按他最后一句话找以前聊到差不多、他半小时内接着说下去的几段，最多 `sayPast`（4）段，等 `sayPastWaitMs`（1.5 秒）。用了哪几段记在 `~/dot/her/sayings/used.jsonl`；她在 `~/dot/her/sayings.md` 写「不看 …」「常看 …」决定以后看不看。
- **表情包**：她挑过的、有名字的、其余，取 12 张，每张给名字、画面（`looks`）、谁发的几次；在单独一行写 `[表情包 sticker:<id>]` 或 `[face:<编号>]`。挑了没有的记 `sticker-unknown`。
- **空着回来**不是不说：再问一次，还空算失败（`say-empty`）。
- **出口**（`dot/outlet.js`）：QQ 连着走 QQ（一行一条，按字数停顿，他开口时停下）；他在她的窗口里说话时写到那个窗口；QQ 没连走 dsh-im。送到的才进原话库。整条没发出去时原话留着告诉她（`dot.say.unsent`），要不要原样再发（`say` 的 `again: true`，15 分钟内）由她定。插件自己的提醒（出错、额度、设备）以插件名义发，不记成她的话。

## 人设

- **卡**：`~/dot/persona.md`，他的。按 `## ` 标题切成 `~/dot/persona/` 下的几份（`who.md`、`voice.md`、`examples.md`），`persona/parts.json` 写哪份给谁读（`decide` / `say`）（`persona/parts.js`）。`persona.md` 比清单新时重切，清单里的分配保留。
- **从 canon 导入**：`/interlude preset <分享码>` 或 dot 页面从 `interlude.presetHub` 取 HDS-Interlude 格式的 `storyDefaults`，写 `~/dot/interlude/canon.json`，再由 `persona/card.js` 生成卡和 `persona.checks.txt`（canon 的黑名单，代码检查用，不进提示词），`persona.source.json` 记来源。手改过的卡不被覆盖；导入的新 canon 替换时旧的留 `.bak-<时间>`。没有卡时 canon 渲染后代用。
- **谁的文件**：`~/dot/her/` 是她的（笔记、手艺簿、`sayings.md`）；人设卡、canon、`~/dot/prompts/` 的提示词覆盖是他的。

## 记忆

`src/memory/`，细节和数据见 `docs/memory.md`。
- **原话库** `~/dot/memory/transcript.jsonl`：她对话里真发生的（他的话、送到的话、通知、手带回的结果、定时任务）。
- **召回**（`recall.js`）：每次叫醒前按叫醒她的话从原话库取：余弦、BM25、窗口前最近几轮三路按名次融合，最多 `recallTopK` 轮、`recallMaxTokens`；默认本机 multilingual-e5-small，可切云端。
- **事实条**（`facts.js`）：整理后把用得上的事写成一句话加情境，叫醒时挑出 ≤ `factsPicked` 条。
- **常驻笔记**（`store.js`）：关于他、她自己（每天一次的调用以 add / replace 写，硬上限）、她知道的说法、还没了的事（整理时写，过期由代码收）。
- **对象卡**（`store.js`，`memory.people`）：她认识的人和去过的群共用一种卡，以后的 App、网站也是（`app:<包名>`、`site:<域名>`，现在还没有入口）。是什么由句柄定（`kindOf`：`qq:group:<号>` 是群，其余是人），一张卡多个句柄。到达时只按句柄认：有号码的渠道从不按昵称跨号码认人，只有名字的渠道才在同平台的人里按唯一名字找；群只按群号，不合并、不进整理。是不是他只看号码（`qq.isOwner`，私聊和群一样）：名字是他的、号码不是，或渠道只有名字，标「未验证身份」，不计到他卡上。卡上：名字、句柄、次数（人：私聊、群里说话、她发给他；群：看到、@ 她、她在群里说）、上次、一句印象（人的由整理写，群的只由她写），以及**他交代过的话**（`said`）：她用 `memory` 工具 `target=said` 记，只能是这一轮里他某一条话的连续原文（私聊、窗口里的，或群里号码核对过的；群里说的只能记在那个群上），每条 ≤200 字、她加的每卡 ≤5 条，审计 `memory-said` 有原文。卡在叫醒她的消息里出现（地点在前、人在后），在她对人或群 `say` 时交给「说」那次调用（`dot.say.fact.said`），并跟在 `say` 的每种结果后面（`dot.say.told`）。代码不按它拦任何东西；怎么做是她的。群消息不管叫没叫醒她都在群卡上计数（`qq.onGroupSeen`，最多一分钟落一次盘），群名随好友列表一起同步。手机 QQ 那条路拿不到群。
- **整理**：攒满 `consolidateEveryLines`（120）行、写日记前、交接前各一次；输入里有事情簿，事情簿上有的不记进还没了的事。
- **一天收尾**挂在她睡着上：日记和两栏笔记。
- **交接**：对话超过 `memory.handoffTokens`（20 万）先整理、再冻结投递、开新对话带最后 12 句、换过去、归档旧的。
- 日子（「明天」「下周三」、农历）由 `when.js` 算；凌晨 5 点前说的「明天 / 昨天」两个日子都写上。

同一个东西在几处的叫法（只在 `say` 里做 `to` ↔ 句柄的转换，存储各管各的）：

| 东西 | 手艺簿地点 | 同意 subject | QQ 目标 `to` | 对象卡句柄 |
|---|---|---|---|---|
| QQ 群 | — | `group:<号>` | `group:<号>` | `qq:group:<号>` |
| QQ 的人 | — | `user:<号>` | `user:<号>` | `qq:<号>` |
| 手机 App | `QQ`、`微信` 或包名 | 工具名 | — | 预留 `app:<包名>` |
| 网站 | — | 主机名 | — | 预留 `site:<域名>` |

## 时间

- **一个时钟**（`dot/core.js`，30 秒）：依次是她的睡眠、卡住的轮、没回的那条、插件文件被换（`integrity.js`）、挂上来的（`dshDot.onTick`：自己的时间）、排着的她自己的事。预算的轮询（`budgetPollSeconds`）不在上面。
- **作息**（`dot/sleep.js`）：醒着 → 快睡着（过了 `awakeHours`，默认 08:00–23:00）→ 睡着（再安静 `sleepAfterQuietMinutes` 30 分钟）。她的任何动静重新计时（`stir`）。睡着后只有他叫得醒；别人的通知留到她醒来。
- **夜里是一件事**：`sleep.onSleep` 给每个监听者一次（记忆的一天收尾、手艺簿核对）；重启后或后挂上的，下一个时钟给一次；核对记下做过的那一夜（`nightcheckNight`）。
- **自己的时间**（`interlude`）：「他最后一句话」和「她的一天开始」取晚的那个，安静 `idleMinutes`（30）、她醒着、在平时的时段里、手上没事，来一次，那段安静记成用过（`meta.ownFrom`）；她自己的动静不推迟它。每天最多 `freeTimesPerDay`（2）；`/interlude free` 不算次数。她可以用 `later { minutes }` 留一个下次（一段只留一个，从 `later` 来的那段不能再留，最短 `idleMinutes`，过了睡的点不收，当天作废）。花费按折算 token：每段 `freeTokenCap`（10 万，到 80% 提醒收尾）、每天 `freeDailyTokens`（20 万），手在她这件事上的步子算在里面，到了上限这一轮停、手的下一步也被拒。持续到她在这段时间交出去的事都结束；做了什么以事情簿为准，记进 `~/dot/interlude/doings.json`。这段时间里在社交 App 打字要先问他。

## 设备

- **手机**（`src/phone/`，`docs/phone.md`）：插件下载、建 AVD、开机、接管的 Android 模拟器，`mcp__dot-phone__*`（mobile-mcp）。另有 `phone_type`（输入法打字并核对）、`phone_zoom`（放大一块屏幕）。通知靠 logcat 事件加 `dumpsys` 快照。她最后一步之后 `phoneHomeAfterMs`（3 分钟）回桌面。账号本 `~/.dsh/dsh-dot-accounts.json`。
- **电脑**（`src/computer/`，`docs/computer.md`，可选）：microsandbox 微型虚拟机（Intel Mac 用 Docker），网关带密钥，实时桌面挂在 dsh 自己的 web server 上。只共享 `computer.mounts`（`autoShare` 默认关）。电脑组件开着时 dsh 的 subprocess provider 换成进虚拟机的那个。
- **QQ**（`src/qq/`，`docs/qq.md`）：电脑里的 NapCat 或 SnowLuma（OneBot 11），和手机同号；只认她的号，`qq.owner` 是他。消息直接叫醒她，她的话经它发出。需要电脑。
- **和 qq-bridge 共处**（`src/compat/qq-bridge.js`，`docs/qq-bridge.md`）：每个会话归谁（`dot` / `dot-lean` / `hands:<地方>` / `qqb-sandbox` / `qqb-owner` / `other`），按归属藏工具；它的目录不共享进虚拟机；它的机器人号不回。
- **本机的盒子**（`computer/host-sandbox.js`）：只有 macOS 有（`sandbox-exec`），手在本机跑的命令在只读、断网的盒子里，他对那一条说了行才在盒子外跑一次；放登录和密钥的位置盒子里读不到。别的系统没有盒子，本机的每条命令都先问他。

## 横切的几样

- **模型请求闸门**（`src/llm-gate.js`，挂在 `llm/stream` 上，全局）：后台请求（记忆、群聊打分、手艺簿、手在她自己的事上）按 `llm.backgroundRpm` 限速、让着前台；被限流时冷却、减半。额度用完或登录 / key 失效（`quota` / `auth`）时这个 provider 记为 held，后台请求当场以同样的错误结束，直到一次成功或恢复时间到；dot 以插件名义告诉他一次（`dot.account.quota` / `.auth`）。后台干活的思考强度 `llm.workEffort`。
- **一次调用怎么结束**：`outcomeOf` 分成 ok、rate-limit、quota、auth、context、truncated、empty、aborted、transient、other。插件手写的调用只经 `callModel`（`src/llm-call.js`）。
- **花费**（`src/price.js`）：`PRICES` 一张表（内置 DeepSeek 官方的 `deepseek-flash`）；`costOf` 是按调用时刻官方价的元（高峰翻倍），`unitsOf` 是折算 token（空闲价、未命中输入为 1，缓存命中 0.02、输出 4）；`charge` 两个一起给。上限都用折算 token。不认识的模型不打折、不出钱数，`/dot` 有一行。`interlude.price` 是他自己的价，设了就代替表。
- **存储**（`src/fsstore.js`）：写要么完整要么不写（写旁边、刷盘、改名）；读不出的文件先复制成 `<文件>.broken-<时间>` 再开新的，复制不了就不写；JSON 行逐行读，坏行跳过。
- **审计**：dot 和记忆的事件写进电脑组件的 `~/.dsh/dsh-computer-audit.jsonl`（没有电脑组件时写手机的 `~/.dsh/dsh-phone-audit.jsonl`）；interlude 的只在有电脑组件时写；10 MB 轮转。
- **构建戳**（`src/build.js`）：`npm run pack` 打的包带 `dsh-dot-build.json`（提交、分支），dot 页面和启动日志显示；`dev` 用 `x.y.z-dev.N`。
- **量她**：`/dot voicetest <文件> [次数]` 把存下的「说」的输入再跑若干次、只记不发；`/dot voicetest regression [次数]` 跑固定的回归集（`examples/voice-regression.json`：他认可的回复做成用例，输入由 `say.js` 自己的拼法拼出），由代码数超长、句末反问、不回、表情包，并和上一次比（`dot/voicecheck.js`，没有模型当裁判）；`dot.replayKeep` > 0 时存她对话发给模型的请求（`~/.dsh/dot-replay/decide/`，带 `systemSha` / `toolsSha`），`/dot replay <文件|latest> [次数]` 原样重发、只记不做（`dot/replay.js`）。
- **提示词**：每段话是 `src/prompts/<id>.txt`，`~/dot/prompts/` 同名文件覆盖，按修改时间重读（`src/prompts.js`，`docs/prompts.md`）。
- **设置**：一个文件 `~/.dsh/dsh-dot.json`，按组件分段（`src/settings.js`；页面上能改的在 `src/settings-schema.js`；`docs/SETTINGS.md`）。

## 模块表

| 路径 | 放的是 |
|---|---|
| `cordis.patch.yml` | 组件清单、换掉的宿主插件（subprocess、sandbox-policy、权限预设）、她的 `dot` 预设和手的四个预设 |
| `src/dot/core.js` | dot 组件的默认值、导出、接线（钩子注册顺序）、30 秒的时钟、`dshDot` 服务 |
| `src/dot/sessions.js` | 哪些会话是她的、她的对话（`lastSession`）、开新对话、lean |
| `src/dot/arrive.js` | 唯一入口 `arrive()`、等候表和 `holdFor`、他的缓冲、合批、推送、她自己的事的排队 |
| `src/dot/turns.js` | 她的每一轮、`by` 和四个谓词、跟着每次到达的短消息（`agent/pre-step`）、卡住和没接到 |
| `src/dot/voice.js` | 她和他之间：主动找他的记录、`ackHold`、先读再说、出口和「说」的装配 |
| `src/dot/say.js` | 写她的话的那次调用、两种写法、数字核对、表情包标记、`[不回]` |
| `src/dot/outlet.js` | 唯一出口：QQ、她的窗口、IM |
| `src/dot/sayings.js` | 写话时看了以前哪几段（`used.jsonl`）和她的 `sayings.md` |
| `src/dot/hands.js` | 手：一件事的生命周期、一个地方一把锁 |
| `src/dot/hands-wiring.js` | 手接到宿主上：闸门、`approval/request` 答复器、手艺簿、夜间核对、手的工具、回桌面 |
| `src/dot/tools.js` | 她的工具：`hands`、`say`、`his_ok` |
| `src/dot/ledger.js` | 事情簿 |
| `src/dot/things.js` | 事情簿读给谁：她那几行、「说」的事实、欠他的、等的回复 |
| `src/dot/gates.js` | 四档的全部名单和判法（手机、电脑、本机），她能写的地方 |
| `src/dot/consent.js` | 他的同意 |
| `src/dot/howto.js` | 手艺簿 |
| `src/dot/nightcheck.js` | 手艺簿对着记录核对 |
| `src/dot/sleep.js` | 作息和夜里那一件事 |
| `src/dot/status.js`、`command.js`、`replay.js`、`voicecheck.js` | `/dot` 的状态行和子命令、voicetest 和回归集的度量、replay、提示词页 |
| `src/dot/panel.js`、`activity.js` | 右侧栏面板和「最近 30 场」 |
| `src/dot/budget.js`、`checkup.js`、`text.js` | dsh-budget 的提醒、体检的接线、插件自己的话和消息的小读法 |
| `src/interlude/core.js` | interlude 组件的接线：她的系统提示词开头和裁剪、`/interlude`、`dshInterlude` 服务 |
| `src/persona/canon.js` | Canon：读、渲染、从预设站导入 |
| `src/interlude/owntime.js` | 自己的时间：何时来、`later`、预算 |
| `src/interlude/doings.js` | 她自己做的事的账（`doings.json`） |
| `src/persona/card.js` | 人设卡由 canon 生成、检查表、`checkReply` |
| `src/persona/parts.js` | 卡切成几份、谁读哪份 |
| `src/memory/memory.js` | 记忆组件：原话库、整理、每天一次、交接、`memory` / `recall` 工具、`dotMemory` 服务 |
| `src/memory/recall.js`、`facts.js`、`store.js`、`when.js` | 召回、事实条、笔记和对象卡的数据规则、日子换算 |
| `src/phone/phone.js` | 手机组件：安装、开机、接管、MCP、通知、`/phone`、`dshPhone` 服务 |
| `src/phone/apps.js` | `KNOWN_APPS`：她可能装的社交 App |
| `src/phone/notifications.js`、`typing.js`、`accounts.js`、`live-view.js`、`mcp-entry.cjs` | 通知事件、输入法打字、账号本、实时画面、mobile-mcp 的入口 |
| `src/computer/vm.js` | 电脑组件：虚拟机生命周期、共享、`/computer`、`dshComputer` 服务 |
| `src/computer/backends/` | microsandbox、Docker 两个后端，代理 |
| `src/computer/gate.js` | 进虚拟机的工具的风险判定和审批、shell 卡住重发、工具审计 |
| `src/computer/subprocess.js` | 换掉的 subprocess provider：命令进虚拟机或本机（`routeFor`） |
| `src/computer/host-sandbox.js` | 本机的只读断网盒子（macOS） |
| `src/computer/audit.js`、`key.js`、`live-view.js`、`docker.js` | 审计文件、网关密钥、实时桌面、Docker 命令行 |
| `src/qq/qq.js` | QQ 组件：NapCat / SnowLuma、收发、`sendPolicy`、群打分、`/qq`、`dshQq` 服务 |
| `src/qq/stickers.js`、`sticker-sync.js` | 表情包库、同步到手机相册 |
| `src/compat/qq-bridge.js` | compat 组件：会话归属、工具可见性、`dshDotCompat` 服务 |
| `src/page/` | dot 设置页（`/dsh-dot/page/`）、它的接口（`/dsh-dot/api`）、诊断包 |
| `src/llm-gate.js`、`llm-call.js`、`price.js` | 模型请求闸门和结局分型、手写调用的入口、价格 |
| `src/fsstore.js`、`settings.js`、`settings-schema.js`、`prompts.js`、`prompts/` | 存储规则、设置文件、页面上的设置项、提示词读取和文本 |
| `src/tool-prefixes.js` | 工具名前缀、各类工具名单、预设 id |
| `src/clock.js`、`hours.js`、`cut.js`、`said.js`、`refusals.js` | 时间写法、作息时段、安全截断、从消息还原他的原话、被规则拒的调用 |
| `src/reset.js`、`integrity.js`、`build.js`、`doctor.js`、`web-auth.js` | 分级重置、运行中文件被换、构建戳、体检、网页统一走 dsh 的登录 |
| `lib/client.js`、`ui/` | 前端：侧栏、标签页、header 按钮 |
| `scripts/prompts.mjs`、`pack.mjs` | 提示词页面、打包（写构建戳） |

## 宿主依赖

升级 dsh 时先看这几处。

| 钩子 / 服务 | 谁用，做什么 |
|---|---|
| `session/event` | `dot/turns.js`（一轮的开始结束、卡住）；`price.js` `noteRoute`（会话用哪个模型）；`dot/hands-wiring.js`（手的会话的进展）；`interlude/core.js`（他最后一句话、自己的时间的轮）；`memory/memory.js`（原话库、每轮结束量 token、交接） |
| `tools/pre-execute` | `hands-wiring` `laneGate`（prepend，一个地方一把锁）、`preExecute`（四档闸门、不是这个地方的工具、她能写的地方、绕圈）；`phone.js`（装卸 App、像密码的字要审批，手机关着就拒）；`qq.js`（`qq_send` 的 `sendPolicy`、SnowLuma 工具的 `qqToolGate`）；`interlude`（自己的时间超预算就拒、社交 App 里打字要问）；`computer/gate.js`（进虚拟机的工具判风险，要审批） |
| `tools/post-execute` | `hands-wiring` `onPostExecute`（手艺簿记步、同一个错和同一个屏幕的提醒）；`phone.js`（动作之后带上现在的屏幕文字） |
| `tools/execute` | `computer/gate.js`（虚拟机 shell 卡住时只看的调用换新 shell 重发一次，记用时） |
| `tools/result` | `computer/gate.js`（每次 bash 和虚拟机工具调用进审计） |
| `llm/stream` | `llm-gate.js`（全局：限速、结局分型、账号 held）；`dot/replay.js`（`replayKeep` > 0 时存她对话的请求） |
| `approval/request` | `hands-wiring` `onApproval`（prepend：在她的会话和手的会话里当场答，不等按钮） |
| `agent/pre-step` | `turns.preStep`（跟着每次到达的短消息：时间、事情簿、召回、事实条、说过的话） |
| `agent/created`、`agent/disposed`、`tools/change` | compat（按会话归属 `tools.restrict`，工具集变了重算） |
| `systemPrompt` 段 | `interlude:canon`（人设卡）、`dot:rules`、`dot:hands`（手的会话）、`dot:setup`、`dot:memory`、手机和 QQ 的段；`system-prompt/assemble`：interlude 裁掉宿主的开场白和 lean 时宿主的段，`hands-wiring` 把设备的段只给手 |
| `commands` | `/dot`（含 `/dot memory`、`/dot people`）、`/interlude`、`/phone`、`/computer`、`/qq` |
| `tools` | `hands`、`say`、`his_ok`、`ask_her`、`done`、`wait_for`、`memory`、`recall`、`later`、`account`、`phone_type`、`phone_zoom`、`qq_send`、`qq_sticker_keep` |
| `sessionController`、`agents`、`workspaceRegistry` | 开她的对话和手的会话、往会话里注入和 steer、找活的 agent、归档会话 |
| `attachments` | 图进她的对话和手的结果、`phone_zoom` |
| `llm`、`agentDefaultModel` | 手写的调用（「说」、记忆、手艺簿、核对、群打分、replay） |
| `webServer`、`connection` | 面板、dot 设置页、手机和电脑的实时画面（都在 dsh 的登录之后） |
| `dshIm`、`schedule`、`budget` | IM 后备通道和投递目标；定时任务；可选的花费上限 |
| `header.agentPreset`、`header.cwd` | 会话是哪个预设建的（她的、手的哪个地方）、命令从哪来 |
| 宿主插件 | `cordis.patch.yml` 换掉 `dsh-subprocess-local`、改 `dsh-sandbox-policy` 和 `dsh-permission-presets`，用 `dsh-agent-preset` 建五个预设，用 `dsh-tool-fs` 的 `write` / `edit` 开关 |
| 新主干（`dot.trunk = "new"`，`src/trunk/`） | `agent/created`（她的 agent：`agent.ctx.tools.register/restrict/guard`、`agent.ctx.systemPrompt.section({ complete })` 和 `suppressRuntimeContext()`、`agent.ctx.on('system-prompt/assemble' / 'agent/turn-stopping')`）；`tools/change`（重算藏哪些全局工具）；`session/event`（探针、压缩后重读记忆文件）；`llm/stream`（全局，只看她会话的请求：探针、`complete` 段是否生效）；`sessionController.create({ agentPreset: 'dot-chat' })`、`agents.get`、`followup` / `steer`；`dshQq.onMessage` / `send` / `gateFor` / `getMessage`；预设 `preset-dot-chat`。其中按 agent 作用域的 `complete` 段、`suppressRuntimeContext`、`turn-stopping` 没在 0.2.2 上验过，见 `/dot trunk probe` |
| 插件之间的服务 | `dshDot`、`dshInterlude`、`dotMemory`、`dshPhone`、`dshComputer`、`dshQq`、`dshDotCompat`：组件互相只经 `ctx.get` 找，缺了照常跑 |

## 已知的缺口 / 还没定的

- 手艺簿加夜间核对留不留：等 `dot.howtoTrial` 在真实使用里跑出的有 / 无对照（`/dot howto trial`）。
- 她怎么学：方向是记录和验收由代码固定，学习只走原话召回加她自己记的笔记，她提的改动过了回放才留；正式设计文档没有。现在只有 `sayings.md` 这一个她自己能闭合的回路。
- 聊天那一种「说」的意思没有核对；`unfounded` 只认数字，拦不住「我看完了」这种话。
- 凌晨的「明天」两个日子都给她，哪个是他的意思由她判，留着观察。
- 他提前给的同意只核对象，不核内容：她交代手打的话是不是他要的那句，代码不比对。
- 不是 macOS 的本机没有盒子，本机的每条命令都要问他。盒子挡不住宿主进程里的工具（所以本机的手没有查资料）。
- 电脑的两个后端（`src/computer/backends/`）没有自动化测试。
- `deepseek-account` 是不是真按官方 API 价扣钱没核实；工作日的法定节假日按高峰算。
- compat 关掉时（`DSH_DOT_COMPAT=off`）手机和电脑的 MCP 工具对所有手的会话可见，只剩预设这一层。
