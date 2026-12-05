# dsh-dot 用法手册

README 讲她是谁、怎么装；这里是装好以后查的东西：组件、命令、页面、数据放在哪、安全边界、和别的插件怎么共存、从旧版本升级。设置项单独在 [SETTINGS.md](SETTINGS.md)。

## 组件

一个插件，七个组件：三个是她自己，三个是她的东西，一个管和别的插件共处。每个都能单独关，缺了哪个其余照常跑。

**她自己**

| 组件 | 是什么 | 依赖 | 关掉 |
|---|---|---|---|
| **`interlude`** 🌙 | 人设卡和说话检查表、自己的时间、她自己做过的事的账 · [文档](interlude.md) | — | `DSH_DOT_INTERLUDE=off` |
| **`memory`** 🧠 | 原话库 + 自动召回（本机 multilingual-e5-small，可切 SiliconFlow / DashScope）；三栏笔记（关于你 / 她自己 / 还没了的事）；对象卡（认识的人和去过的群，带他交代过的原话）；日记；对话太长时交班 · [文档](memory.md) | — | `DSH_DOT_MEMORY=off` |
| **`dot`** ◎ | 联系人层：她的对话（只有插件为她开的那一个）、什么叫醒她（一个 30 秒的时钟）、她的手（手机、电脑、查资料、本机四个地方，各一次一件、不同地方同时做，每个地方自带只做事的预设）、事情簿、手艺簿、要你点头的事（代码分四档，在聊天里问你）、替她说话的那次调用、出错和额度用完时以插件名义告诉你、定时结果 → IM、右侧栏状态面板 | [dsh-im](https://github.com/xmanrui/dsh-im) | `DSH_DOT_CONTACT=off` |

**她的东西**

| 组件 | 是什么 | 依赖 | 关掉 |
|---|---|---|---|
| **`phone`** 📱 | Android 模拟器，以 `mcp__dot-phone__*` 暴露（[mobile-mcp](https://github.com/mobile-next/mobile-mcp) 走 adb）；有人发来的消息叫醒她，App 自己的推送攒着 · [文档](phone.md) | 硬件虚拟化 | `DSH_DOT_PHONE=off` |
| **`computer`** 🖥️ | 自带 microVM，以宿主的 `bash` 和三个 `browser_*` 工具暴露：命令行、浏览器、桌面、实时画面、闸门、审计 · [文档](computer.md) | [microsandbox](https://github.com/zerocore-ai/microsandbox)（自带）或 Docker | `DSH_DOT_COMPUTER=off` |
| **`qq`** 💬 | 她电脑里的 QQ（NapCat / SnowLuma，OneBot 11），和手机同号；表情包 · [文档](qq.md) | computer | `DSH_DOT_QQ=off` |

**共处**

| 组件 | 是什么 | 依赖 | 关掉 |
|---|---|---|---|
| **`compat`** 🤝 | 和别的插件共处：每个会话归谁、看得见哪些工具、命令在哪跑；现在认 [qq-bridge](https://github.com/Derpyu520/qq-bridge) · [文档](qq-bridge.md) | — | `DSH_DOT_COMPAT=off` |

## 她的一天

| 时候 | 发生什么 |
|---|---|
| **你找她** | QQ 消息 1–2 秒叫醒她；你连着发几条，她等你说完再看；她这一轮还在跑时你又说了话，插进这一轮，她下一步就看到；回复按行拆成多条。让她去做的事十几秒内做完的，只回你一次、带着结果；还在做，先说一声在弄 |
| **手机响了** | 有人发来的消息叫醒她（`[11-04 04:52 手机通知] QQ · [没有号码] 宽：在吗`），她自己去回，或者不理；App 自己的推送不叫醒她，下次她醒着时一起看一眼 |
| **用手机和电脑** | 她把一整件事交给「手」；手做完、没做成、或停在要人定的地方，结果和当时的画面才回到她的对话，她看了再定。手机、电脑、查资料、你这台电脑本机各自同时只做一件，不同地方可以同时做；交到一个正忙的地方，不排队，她当场知道那里在做什么，自己决定等、补一句、换地方还是停掉那件。每件事记在事情簿里 |
| **自己的时间** | 你上一句话之后、或她的一天开始之后安静 30 分钟（默认），她醒着、手上没事，来一次；来过一次就要等你再找她、或第二天，每天最多两次。她可以在那段时间里自己留一个「下次」。只告诉她「这段时间是你自己的」，结束时不用她写总结 |
| **想找你** | 没有次数上限：她眼前有今天主动了几次、你回了几次、上一条回没回，找不找由她定 |
| **睡觉** | 过了她平时的作息（默认 `08:00-23:00`），安静 30 分钟就睡着；睡着后写当天的日记、整理笔记、核对手艺簿。睡着时只有你的消息能叫醒她，到点自己醒 |
| **出了问题** | 她的一轮出错、或你的话她没接到，插件用自己的名义告诉你一次（不写成她说的）；模型额度用完、登录或 API key 用不了，告诉你是哪一种、怎么办，后台的事先停下，你改好后给她发一句话就接着 |

她只有一个对话：插件为她开的那一个（第一次有东西找她时开，太长了交接到新的一段）。在 dot 工作区里手动新建的会话是普通的 dsh 会话，不是她：没有她的人设、记忆和工具，通知和自己的时间也不会进去。

## 问外面的模型

她碰到不懂的梗、词、知识，可以用 `ask` 工具去问一个外面的模型。默认没有这个工具；在 `~/.dsh/dsh-dot.json` 的 `dot` 段写上 `ask.command` 才有（写法和换别的命令见 [SETTINGS.md](SETTINGS.md#问外面的模型dotask)），重启 dsh 生效。

- **怎么问**：插件在你这台电脑上直接起那个命令（比如 Antigravity CLI 的 `agy -p`），不经过 shell、不经过她的手，一次一个问题，在一个每次新建、用完就删的空临时目录里跑；一次大约二十秒，她这一轮在那里等。同一时间只问一个，第二个当场被告知「上一个还在等」。
- **发出去什么**：一句固定的框（`dot.ask.frame`：用中文、简短、说人话、不确定就说不确定、需要就联网查、只回答不做别的）加上她自己写的问题。**不带**聊天原文、记忆、人设；她被告知问的话会离开这台机器，别把你的私事原样放进去——但写什么是她写的，代码不检查。
- **回来什么**：命令的标准输出，去掉颜色码，最多 4000 字（超了截断并写明后面还有多少字）；后面一行写明是谁说的、没核实、今天还能问几次。没问成就如实说原因：找不到命令、超时被停掉、出错退出（退出码和错误输出的第一行）、今天的次数用完。
- **不自动记**：回答不进记忆，记不记、怎么用由她用 `memory` 工具自己定。
- **上限**：`dot.ask.perDay`（默认 50，`0` 不限），按本地日计，重启不清零；起了命令的才算一次（超时、出错退出也算），找不到命令、在等上一个、次数用完不算。dot 面板「今天」里有「问外面的模型」几次（当天问过才显示）。
- **留痕**：每次问答在审计里一行 `ask`：问题（前 500 字）、用时、成没成、退出码、错误输出第一行、回答字数；回答全文不另存——它已经作为工具结果在她的对话记录里。

## 命令

```text
/dot [stop|owed|close <id> [原因]|doctor|test|howto [<app>|trial]|nightcheck [apply]|replay <文件|latest> [次数]|voicetest <文件|regression> [次数]|prompts [stop|rebase <id> [--reset]]]
/dot memory [now|diary|handoff|recall …]
/dot people [approve <id>|merge <a> <b>|forget <名字或句柄>]
/interlude [preset <code>|canon|doings|feedback [#id] <一句话>|free]
/phone [on|off|doctor [fix <id>]|accept [GB]|size <GB>|number <号码>|restart|retry|screenshot|notifications|notify [mute|wake <包名>]]
/computer [on|off]
/qq [install [snowluma]|backend|account|owner|start|stop|qr|log|clean [napcat]|stickers [sync]|group <mention|all|none|score>]
```

**手艺簿有没有用（`/dot howto trial`）**：在 `~/.dsh/dsh-dot.json` 的 `dot` 段写 `"howtoTrial": true`，重启 dsh；之后每件事由它的编号定下给不给手那里的笔记和捷径，一半给、一半不给，其余照常。照常用她一两个星期，再 `/dot howto trial` 看两边的件数、做到的比例、步数、错、用时和花费（中位数；哪边不到 10 件会直接说还分不出），以及笔记从没给到过手上的地方。看完把 `howtoTrial` 删掉或改回 `false` 再重启（开着时 `_log.jsonl` 不截断，关掉后下一件事结束时又只留最近 400 行，所以先看再关）。

## 两个页面

- **「dot 设置」**（左侧栏）：装、设、查、导——初始化步骤、设置表单、体检、诊断包。
- **dot 面板**（会话顶部 ◎ 按钮打开的右侧栏）：她的生活——设备状态、她此刻在做什么、等你点头的事、手艺簿、今天的 token，以及**最近 30 场**（每次被叫醒到结束是一场，展开看她做了什么、说了什么）。

## 改人设和提示词

- **人设**：`~/dot/persona.md`，按 `## ` 标题分段；哪段给拿主意的读、哪段给说话的读，写在 `~/dot/persona/parts.json`。`/interlude preset <分享码>` 从 [typ0.space](https://typ0.space) 导入社区预设生成它。
- **提示词**：在 dsh 里发 `/dot prompts`，回一个本机网址（默认 http://127.0.0.1:7870/），打开就能改；`/dot prompts stop` 关掉。她收到的每段话都是 `src/prompts/` 里的纯文本，页面保存到 `~/dot/prompts/` 覆盖内置版本。开发时在仓库里 `npm run prompts` 也行，见 [prompts.md](prompts.md)。

## 改完量一下：说话的回归集

改了人设卡或 `dot.say.*` 提示词以后，在 dsh 里发：

```text
/dot voicetest regression [次数]
```

它把 `examples/voice-regression.json` 里的每个场景交给替她说话的那次调用各跑若干次（默认 5，最多 20），只记不发：不进她的对话、记忆和事情簿。花的是 次数 × 场景数 次小调用（现在 9 个场景，默认 45 次），和平时替她说一句话的那种调用一样（`dot.sayEffort`、`dot.sayMaxTokens`）。用的是你此刻装着的人设卡（`~/dot/persona.md`；卡里没有讲说话的一节时，后面接 `dot.say.style`，和平时一样）。每个场景交给模型的那段话由 `say.js` 自己拼（和她平时说话时同一个函数），提示词一改，这里的输入跟着变。

回来的是一张表，一个场景一行：

```text
开机 「醒啦」 chars 9/2 · over 100% · ask 100% · silent 0% · pic 0%/ref no · msgs 2 · same 0% · FAIL
```

- `「…」`：你认可的回复（几个都列出来）。
- `chars 9/2`：她这几次发出去的字数的中位数 / 你那几句里最长的一句的字数（表情包、小表情和 `[不回]` 不算字）。
- `over`：比你最长那句长出 max(2 倍, 多 6 个字) 的次数占比——「过于回复」。
- `ask`：最后一句是问句（？/? 结尾，或「吗」结尾）的占比——「经典句末反问」；你认可的回复本身就是问句时不算，记 `—`。
- `silent`：`[不回]` 的占比；`pic`：带了图的占比，后面是你那句有没有图；`msgs`：发了几条的中位数；`same`：去掉标点、语气词后和你某一句一字不差的占比（只看看，不算过不过）。
- `over` 和 `ask` 都不超过 20% 算过（`src/dot/voicecheck.js` 开头的两个数，先这么定）。调用失败（截断、空回）单独记 `failed`，不进上面的数。
- 没过的场景下面各列两次她的原话；最后一行是总数。上一次跑过同一套时，再列每个场景前后的变化，并说两次之间换了什么：人设卡（她读到的系统提示词的 sha，和审计 `say-call` 里的 `systemSha` 是同一个）、输入（各场景拼出来的那段话的 sha）、版本、模型和 effort。
- 数都是代码数的，没有让模型打分。合不合语境、表情包配不配，代码看不出来，要看原话：结果在 `~/.dsh/dot-replay/voice-regression.out.json`。

加一个场景：照着 `voice-regression.json` 里的写，另存一份放到 `~/.dsh/dot-replay/` 下，发 `/dot voicetest <文件名> [次数]`（结果在旁边的 `.out.json`）。一个场景是她平时说话那次调用拿到的东西：`shape` 是 `reply`（回他的话：`dialogue` 之前的几句、`his` 他这句、`facts`、`about`、`stickers`、`unprompted` 她先开口、`now` 写这句话的时刻如 `2026-11-29T15:00`、`quietMinutes` 在这之前安静了多少分钟——不写 `now` 就不带时间；`avoid` 一组词，回复里出现任何一个就算一次「说了没在做的事」，表里记作 made）、`report`（照着说：`his`、事情簿的 `must`、`may`，她的要点 `points`、`together` 放一条消息；说给别人时写 `target`（说给谁）、`context`（对方刚说的）、`said`（他交代过那里的话），不写 `his`）或 `lead`（他在场的事，接一句或不回：刚交给手的事只写 `his`；他说话时停下的事再写 `"stopped": true`）；`facts`、`must` 里的一句可以写成提示词 id，如 `{"prompt": "dot.say.fact.none"}`；`want` 是你认可的每一种回复，照她写的样子写（图写成 `[表情包 sticker:编号]`，编号要在 `stickers` 里）；输入是我们替你写的标 `"wording": "ours"`。只有 `{ name, text }` 的旧文件照旧能跑。

## 数据都在哪

| 路径 | 内容 |
|---|---|
| `~/dot/persona.md`、`~/dot/persona/` | 人设卡和它拆开的各段 |
| `~/dot/interlude/` | 导入的预设 `canon.json`、她的账 `doings.json`、每天的用量 `meta.json` |
| `~/dot/memory/` | `memory.md`（给你看的）、`diary.md`、`transcript.jsonl`、召回索引 `recall/`、交班记录 |
| `~/dot/her/` | 她自己的地方：自己的时间里放的东西、手艺簿 `howto/`（手机本身、每个 App、电脑的笔记和每件事的记录） |
| `~/dot/prompts/` | 你改过的提示词，覆盖内置版本 |
| `~/.dsh/dsh-dot.json` | 所有个人设置 |
| `~/.dsh/phone/` | 模拟器、镜像、AVD；`~/.dsh/dsh-phone*.{log,jsonl,json}` 日志 / 审计 / 设置 |
| `~/.dsh/dsh-computer*` | 电脑的日志、审计（她的每一步、闸门的每次判断、替她说话的每次调用）、状态 |

## 安全边界

- **要你点头的事分四档，由代码判断**：钱的事（转账、红包、理财、支付类 App 和网站）不做；付款或下单的最后一步、实名和人脸、人机验证、扫码登录、发到你手机上的验证码，只能你本人来；装 App、开权限、注册、同意条款、删东西、加好友、打电话发短信、改密码绑定、打手机号或密钥、给不熟的人发消息，以及电脑上往外连（ssh、git push、下载了直接跑）、用 sudo、碰受保护的文件、改你共享的文件夹，先在聊天里问你。没有按钮：你在聊天里说同意才算，一次只管那一件，说「以后都行」才长期。
- **你这台电脑本机**：她的手只在你开口要的事上去，只看不改的命令直接做，要改动、安装、联网、碰密钥的先问你；她自己的时间里不去。
- 手机实时画面、dot 面板、dot 设置页、电脑实时桌面都挂在 dsh 自己的 web server 上（`/dsh-dot/*`），每个请求先过 dsh 的登录和来源检查。插件不开自己的端口、不自带鉴权。
- 虚拟机网关只绑 `127.0.0.1:18080`，要求密钥（自动生成在 `~/.dsh/dsh-computer.key`），只有插件内部持有。
- **「你」只有一个来源**：`/qq owner` 指定的号，私聊和群里一样。手机通知上的昵称谁都能改，永远不算你的指令；群里别的号码用你的名字说话，那一行标「未验证身份」。

## 与其他插件共存

- **电脑组件开着时会改全局设置**：subprocess provider 换成虚拟机里的、`sandbox-policy` 设为 `danger-full-access`（虚拟机才是隔离边界）、权限预设改写成 `computer` / `computer-auto`。所以不要同时装别的沙箱 / subprocess / 权限预设插件；要用就 `DSH_DOT_COMPUTER=off`。
- **工具名**：手机是七个 `phone_*`，电脑的浏览器是三个 `browser_*`，定义在 `src/tool-prefixes.js`。
- **记忆共存**：`DSH_DOT_MEMORY_COEXIST` 默认 `auto`，发现 `hermesMemory` / `autoMemory` / `dshMemory` / `memoryBank` 等就切到 `people-only`，只保留对象卡（人和群）、还没了的事、日记和召回。`full` / `people-only` 可强制。
- **一个 QQ 号只能有一个应答者**：不要在她的号上再跑别的 OneBot 机器人。
- **[qq-bridge](https://github.com/Derpyu520/qq-bridge)**：自动认出并共处，见 [qq-bridge.md](qq-bridge.md)——它的会话里不出现 dot 的工具，它的目录不进她的虚拟机，它的机器人号她不回；它 closed-agent 模式的管理员私聊能用她的手机和电脑。
- **`bash` 也过电脑闸门**：别的插件再给 `bash` 加审批，同一条命令会问两次。
- **上下文压缩插件**：dsh-dot 注入的消息带固定 `source`，压缩时请保留、别当成用户原话：

  | source | 含义 |
  |---|---|
  | `{ kind: 'dsh-dot', form: 'phone-notification' }` | 手机通知、她 QQ 上的人叫醒 |
| `{ kind: 'dsh-dot', form: 'turn-note' }` | 跟着叫醒她的那条的短消息（现在几点、想起的原话、事情簿那几行） |
| `{ kind: 'dsh-dot', form: 'errand-note' }` | 留在她对话里、不叫醒她的一句（如「那条他没回」） |
  | `{ kind: 'dsh-dot', form: 'hands-result' }` | 交给手的一件事结束了，结果和当时的画面回到她的对话 |
  | `{ kind: 'dsh-interlude', form: 'free' }` | 自己的时间 |
  | `{ kind: 'handoff', generation }` | 记忆交班 |
  | `{ kind: 'user', rpcId: 'qq-dot-…' }` | 主人的 QQ 消息（普通用户消息） |

## 从旧版本升级

升级后都要**完全退出并重新启动 dsh**。每个版本改了什么，见 [Releases](https://github.com/Kevinwu901113/dsh-dot/releases)。

- **v0.9 起 npm 包名是 `dsh-dot-life`**（`dsh-dot` 在 npm 上被占；v0.8.x 的 `@kevinwu901113/dsh-dot` 已 deprecated）。装过旧名的先 `dsh plugin --profile desktop remove @kevinwu901113/dsh-dot` 再装，`~/dot`、`~/.dsh/phone`、虚拟机都不用动。
- **v0.9.2 起工具名带命名空间**：`mcp__vm__*` → `mcp__dot-vm__*`，`mcp__phone__*` → `mcp__dot-phone__*`。
- **v0.20 起记忆精简成原话 + 三栏笔记**：旧的 `memory.json` 第一次加载时自动迁移，去向写在 `~/dot/memory/memory-migration.md`，见 [memory.md](memory.md#从-019-升级)。
- `dsh-computer`（v0.1–0.5）和 `dsh-interlude` 曾是独立插件，v0.3 / v0.4 起并入，git 历史一并合入。装过的先 `remove dsh-computer dsh-interlude`。
