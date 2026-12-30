# dsh-dot 用法手册

README 讲她是谁、怎么装；这里是装好以后查的东西：组件、命令、页面、数据放在哪、安全边界、和别的插件怎么共存、从旧版本升级。设置项单独在 [SETTINGS.md](SETTINGS.md)，她的会话怎么运作见 [INTERFACES.md](INTERFACES.md)。

## 组件

一个插件，几个组件：一个是她自己，三个是她的东西，一个管和别的插件共处。每个都能单独关，缺了哪个其余照常跑。

| 组件 | 是什么 | 依赖 | 关掉 |
|---|---|---|---|
| **`dot`** ◎ | 她的会话（只有插件为她开的那一个）：进来的都排成一条消息，话只经 `send` 出去，人设卡是她的系统提示词，记忆是她自己写的文件，手是她会话的子代理，她和手的每次调用前一道阀门（不花钱），提醒和主动机会 · [文档](INTERFACES.md) | — | `DSH_DOT_CONTACT=off` |
| **`phone`** 📱 | Android 模拟器，七个工具 `phone_*`（手机端程序和 adb）· [文档](phone.md) | 硬件虚拟化 | `DSH_DOT_PHONE=off` |
| **`computer`** 🖥️ | 自带 microVM，以宿主的 `bash` 和三个 `browser_*` 工具暴露：命令行、浏览器、桌面、实时画面、闸门、审计 · [文档](computer.md) | [microsandbox](https://github.com/zerocore-ai/microsandbox)（自带）或 Docker | `DSH_DOT_COMPUTER=off` |
| **`qq`** 💬 | 她电脑里的 QQ（NapCat / SnowLuma，OneBot 11），和手机同号；表情包 · [文档](qq.md) | computer | `DSH_DOT_QQ=off` |
| **`compat`** 🤝 | 和别的插件共处：每个会话归谁、看得见哪些工具、命令在哪跑；现在认 [qq-bridge](https://github.com/Derpyu520/qq-bridge) · [文档](qq-bridge.md) | — | `DSH_DOT_COMPAT=off` |

默认兼容模式下，插件在第一条消息到达时为她开一个会话。直接模式由木槿自己调用工具，每次判断使用当前记录。两种模式下，在 dot 文件夹里手动新建的会话都属于普通 DSH 会话。

## 她什么时候说话或停下

以下是兼容模式的用法。直接模式始终接收中途来话，发送用 `send`，不带 `end_turn`。详见[直接行动](DIRECT.md)。

`dot.duplex` 默认开启。她可以单独用 `quiet` 安静结束，或在一次单独的 `send` 里选 `end_turn: true`，等所有内容确认发出后结束这轮。写在会话里的普通文字不会发到 QQ。只发出一部分或送达未知时，先看回执，别把没收到确认当成没发。关掉这个设置并重启后，两种选项都收起。

她原来就有的主动机会到来时，内置 main 可把同一对 QQ 账号最近一段连续的纯文字私聊附给她。原文还在当前上下文时不重复补，图片和引用不补。没有额外唤醒，也不保证她会主动补交。要确认一件事办到了哪一步，看你实际收到的内容和她的回执。[工具与主动机会](INTERFACES.md)

## 问外面的模型

她碰到不懂的梗、词、知识，可以用 `ask` 工具去问一个外面的模型。默认没有这个工具；在 `~/.dsh/dsh-dot.json` 的 `dot` 段写上 `ask.command` 才有（写法和换别的命令见 [SETTINGS.md](SETTINGS.md#问外面的模型dotask)），重启 dsh 生效。

- **怎么问**：插件在你这台电脑上直接起那个命令（比如 Antigravity CLI 的 `agy -p`），不经过 shell、不经过她的手，一次一个问题，在一个每次新建、用完就删的空临时目录里跑；她这一轮在那里等。同一时间只问一个，第二个当场被告知「上一个还在等」。
- **发出去什么**：一句固定的框（`dot.ask.frame`：用中文、简短、说人话、不确定就说不确定、需要就联网查、只回答不做别的）加上她自己写的问题。**不带**聊天原文、记忆、人设。
- **回来什么**：命令的标准输出，去掉颜色码，最多 4000 字（超了截断并写明后面还有多少字）；后面一行写明是谁说的、没核实、今天还能问几次。没问成就如实说原因：找不到命令、超时被停掉、出错退出（退出码和错误输出的第一行）、今天的次数用完。
- **不自动记**：回答不进记忆，记不记由她自己写进记忆文件。
- **上限**：`dot.ask.perDay`（默认 50，`0` 不限），按本地日计，记在 `~/.dsh/dsh-dot-trunk.json`，重启不清零；起了命令的才算一次。
- **留痕**：每次问答在审计里一行 `ask`：问题（前 500 字）、用时、成没成、退出码、错误输出第一行、回答字数。

## 命令

```text
/dot [status|doctor|trunk probe|trunk chance|trunk night]
/phone [on|off|doctor [fix <id>]|accept [GB]|size <GB>|number <号码>|restart|retry|screenshot|notifications|notify [mute|wake <包名>]]
/computer [on|off]
/qq [install [snowluma]|backend|account|owner|start|stop|qr|log|clean [napcat]|stickers [sync]|group <mention|all|none>]
```

`/dot status` 显示已就绪设备内的空间，电脑看根盘 `/`，手机看 `/data`。使用率达到 90% 时标出提醒。完整体检可用 `/dot doctor`、`/phone doctor` 或 dot 页面的体检。宿主机可用空间另算，设备关机或读取失败时省略对应读数。

她在已有的主动机会和夜间整理消息中看到同样的读数。没有额外定时检查，没有自动清理。

## 页面

- **「dot 设置」**（左侧栏）：装、设、查、导——初始化步骤、设置表单、体检、诊断包、重置。
- **手机和电脑的实时画面**：手机在 `/dsh-dot/phone/`，电脑在右侧栏的「Computer」标签。

## 改人设和提示词

- **人设**：`~/dot/persona.md`，原样放进她的系统提示词。
- **提示词**：在插件目录里 `npm run prompts`，打开它给的本机网址（默认 http://127.0.0.1:7870/）就能改；她收到的每段话都是 `src/prompts/` 里的纯文本，页面保存到 `~/dot/prompts/` 覆盖内置版本，见 [prompts.md](prompts.md)。

## 数据都在哪

| 路径 | 内容 |
|---|---|
| `~/dot/persona.md` | 人设卡 |
| `~/dot/her/` | 她的文件夹：她的记忆 `记忆.md`，她自己写的别的文件 |
| `~/dot/prompts/` | 你改过的提示词，覆盖内置版本 |
| `~/.dsh/dsh-dot.json` | 所有个人设置 |
| `~/.dsh/dsh-dot-trunk.json`、`dsh-dot-trunk-probe.json` | 她的会话是哪一个、往哪回、主动机会、今天问了几次；探针 |
| `~/.dsh/phone/` | 模拟器、镜像、AVD；`~/.dsh/dsh-phone*.{log,jsonl,json}` 日志 / 审计 / 设置 |
| `~/.dsh/dsh-computer*` | 电脑的日志、审计（她和手的每一步、阀门的每次判断）、状态 |
| `~/.dsh/dsh-qq*` | QQ 的设置、日志、审计 |

## 安全边界

- **一道阀门：不花钱**：她和手的每一次调用之前，代码看调用的输入里有没有付款链接，再看这一步落在哪（哪个 App、哪个页面、哪个按钮）里有没有付款链接、钱的 App 或网站、付款按钮上的字。碰到就不做，理由给她或手。
- **她的文件**：她只能读写 `~/dot/her` 下面的文件（按真实位置）；人设卡和提示词覆盖是你的。
- **你自己的会话**：你在 dsh 里用她的电脑时，危险的 shell 命令和碰钱的浏览器操作改成先问你（`gate.mode`）。
- 手机实时画面、dot 设置页、电脑实时桌面都挂在 dsh 自己的 web server 上（`/dsh-dot/*`），每个请求先过 dsh 的登录和来源检查。插件不开自己的端口、不自带鉴权。
- 虚拟机网关只绑 `127.0.0.1:18080`，要求密钥（自动生成在 `~/.dsh/dsh-computer.key`），只有插件内部持有。
- **「你」只有一个来源**：`/qq owner` 指定的号，私聊和群里一样；别人改成你的名字也只是 `[号码] 名字`。

## 与其他插件共存

- **电脑组件开着时会改全局设置**：subprocess provider 换成虚拟机里的、`sandbox-policy` 设为 `danger-full-access`（虚拟机才是隔离边界）、权限预设改写成 `computer` / `computer-auto`。所以不要同时装别的沙箱 / subprocess / 权限预设插件；要用就 `DSH_DOT_COMPUTER=off`。
- **工具名**：手机是七个 `phone_*`，电脑的浏览器是三个 `browser_*`，定义在 `src/tool-prefixes.js`。
- **一个 QQ 号只能有一个应答者**：不要在她的号上再跑别的 OneBot 机器人。
- **[qq-bridge](https://github.com/Derpyu520/qq-bridge)**：自动认出并共处，见 [qq-bridge.md](qq-bridge.md)——它的会话里不出现 dot 的工具，它的目录不进她的虚拟机，它的机器人号她不回；它 closed-agent 模式的管理员私聊能用她的手机和电脑。
- **`bash` 也过电脑闸门**：别的插件再给 `bash` 加审批，同一条命令会问两次。
- **上下文压缩插件**：插件送进她会话的消息带 `source: { kind: 'dsh-dot', form: 'trunk-message' }`，压缩时请保留、别当成用户原话。

## 从旧版本升级

升级后都要**完全退出并重新启动 dsh**。每个版本改了什么，见 [Releases](https://github.com/Kevinwu901113/dsh-dot/releases)。

### Dot 1.4.0

沿用原来的安装方式，重启后用 `/dot status` 确认版本。已有配置、设备和记忆可继续使用。想试直接行动时，在「dot 设置 → 设置」打开 `dot.direct` 并重启。切换前先等当前操作完成。两种模式共用记忆，近期对话各自保存。详见[直接行动与回退](DIRECT.md)。

### DSH 0.4 Alpha 1、Alpha 2 与 Dot 1.3.1

1.3.1 加入了对这两个宿主版本的支持。以下说明适用于兼容模式。升级后可以继续原会话，无需删除配置、设备或记忆。

- 与她聊过后运行 `/dot doctor`。默认应看到「主会话自动压缩」保留近期原文，目标 4%。这是常规自动压缩从可用消息预算中划出的比例。体检只读当前配置，不调用模型或验证实际窗口能否容纳它。小窗口尤其要留意自定义的固定保留量，例如 128K 窗口按 12.5% 触发时，保留 24,000 token 会超过触发预算。原文越长，能保留的条数越少。长会话输入用量可能增加。
- 看到「近期引用」时，转入的消息和手的回报可能没有原文。若你在个人配置中复制过 `dot-chat` 的插件列表，请对照新版预设核查 `compaction-basic` 和当前模型的 `modelPolicies`。有意关闭原文保留的设置会继续生效。未载入主会话时，体检不会替你创建会话。
- 已经略去的原文不会因更新自动恢复。自然主动机会只能补上有来源记录的近期私聊。启用原文保留后，DSH 0.4 Alpha 也会关闭摘要自带的近期引用。上下文溢出后的紧急压缩、手动压缩和夜间整理不会使用这 4% 的预算，下一轮能看到的近期原话可能比更新前更少。涉及尚未办完的事，请先核对最后的要求和回执，避免重复操作。

### 更早的版本

- **v0.9 起 npm 包名是 `dsh-dot-life`**（`dsh-dot` 在 npm 上被占；v0.8.x 的 `@kevinwu901113/dsh-dot` 已 deprecated）。装过旧名的先 `dsh plugin --profile desktop remove @kevinwu901113/dsh-dot` 再装，`~/dot`、`~/.dsh/phone`、虚拟机都不用动。
- `dsh-computer`（v0.1–0.5）和 `dsh-interlude` 曾是独立插件，v0.3 / v0.4 起并入，git 历史一并合入。装过的先 `remove dsh-computer dsh-interlude`。
- **1.x 换了主干**（`src/trunk/`；第一个发布的是 1.1.0，1.0.0 没有单独发）：她是宿主里的一个会话，旧主干（`dot` 的旧身体、`interlude` 组件）删掉了。从 0.26 升上来：
  - **记忆接着用**：`~/dot/memory/` 原样读写，不用迁移（默认的记忆盒子就是 0.26 那套）。没有 API key 也行，用 dsh 当前选的模型。
  - **对话不带过来**：她开一个新会话；以前聊过什么靠记忆和召回。
  - **手机改由插件自带的设备端程序驱动**（[PHONE-AGENT.md](PHONE-AGENT.md)），不再用 mobile-mcp：首次用手机时自动推到手机上，不用装什么；它起不来时同样的事走 adb。
  - **人设卡、`dsh-dot.json`、账号、QQ、手机、电脑**不用动。`dsh-dot.json` 里旧主干的设置项（`dot.howto`、`dot.sayPast`、`llm.workEffort` 等）不再读，留着无害。`~/dot/interlude/` 和 `~/.dsh/dsh-dot-state.json` 留在磁盘上，没人读。
  - **想留在旧主干**：装 `dsh-dot-life@legacy`（0.26.8 支持 DSH 0.3，源码在分支 `fix/0.26.8`）。旧主干不再加功能。从 1.x 退回 0.26，1.x 期间的记忆仍在同一个文件夹里，旧主干照读。
