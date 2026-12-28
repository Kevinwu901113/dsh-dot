# 设置：`~/.dsh/dsh-dot.json`

dsh-dot 的所有个人设置都写在**一个文件**里：

| 系统 | 路径 |
|---|---|
| macOS / Linux | `~/.dsh/dsh-dot.json` |
| Windows | `%USERPROFILE%\.dsh\dsh-dot.json` |
| 设了 `DSH_HOME` 时 | `$DSH_HOME/dsh-dot.json` |

- 文件不存在就是全用默认值，需要时自己建。
- 它在插件包外面，**升级插件不会覆盖**；桌面版拿不到终端环境变量，也能用它配置。
- **改完重启 dsh 才生效**（退出桌面版再打开）。
- 文件写坏了（不是合法 JSON）会被整个忽略，日志里有一行 `dsh-dot.json ignored`。

## 让 dsh（或别的 agent）帮你改

把下面这段连同你的需求发给 dsh 即可：

```text
帮我改 dsh-dot 的设置：<你的需求，例如"手机存储改成 32 GB">。
设置文件是 ~/.dsh/dsh-dot.json，说明在 https://github.com/Kevinwu901113/dsh-dot/blob/main/docs/SETTINGS.md 。
先读这份说明，再读现有的设置文件，只改需要的键，保留其他内容，改完告诉我要不要重启、有没有只在新建时生效的项。
```

**给 agent 的规则**（dsh、Claude、Codex 等改这个文件时照做）：

1. 先读现有文件；不存在就新建 `{}`。只增改相关的键，**不要删别的段和键**。
2. 顶层按组件分段：`phone`、`computer`、`gate`、`qq`、`dot`、`compat`。键名和类型照下面的表，不要发明新键。
3. 写合法 JSON（不能有注释、尾逗号）。想留说明就用 `_` 开头的键，如 `"_note": "..."`，会被忽略。
4. 下文标 **🔒 建立时** 的项只对新建的手机 / 虚拟机生效，改之前先告诉用户要重建、会丢什么，得到同意再动。
5. 有专门命令的（`/phone size`、`/qq owner` 等），优先告诉用户用命令，命令不用重启。
6. 改完提醒用户重启 dsh。

## 示例

```json
{
  "phone": { "dataGb": 32, "ramMb": 4096 },
  "computer": { "rootDisk": "32G", "memory": "6G", "cpus": 4 },
  "qq": { "githubProxy": "https://ghfast.top/", "groupPolicy": "all" },
  "dot": { "chance": { "perDay": 2 } }
}
```

## 常见需求

| 我想… | 改什么 | 注意 |
|---|---|---|
| **手机存储大一点** | 建手机前：`/phone size 32`，或 `/phone accept 32`，或 `phone.dataGb`（8–256） | 🔒 建立时。手机建好后**扩不了**（改 AVD 的 `config.ini` 实测无效）。已经满了：卸 App、清 App 数据；或者删掉 `~/.dsh/phone/avd/dot.avd/` 和 `dot.ini` 重建（手机里的 App 和登录全丢），重建前先 `/phone size <GB>` |
| 手机内存 / 机型 / 语言 / 时区 | `phone.ramMb`、`phone.device`、`phone.locale`、`phone.timezone` | `ramMb`、`device` 🔒 建立时（同上，删 AVD 重建） |
| 也弹出模拟器自己的窗口 | `phone.window: true` | 默认不弹，画面在 dsh 的手机标签页和 dot 页面看 |
| 关掉手机 / 电脑 | dot 页面顶部的开关，或 `/phone off`、`/computer off` | 立刻关机，重启 dsh 也保持关着；`on` 再开。组件仍然加载着，只是机器不开 |
| **电脑磁盘大一点** | `computer.rootDisk`，如 `"32G"` | 重启 dsh 后，microsandbox 会尝试把已有的托管根盘扩到目标大小。只扩不缩，保留软件和登录。用 `/dot status` 检查实际剩余空间 |
| 电脑内存 / CPU | `computer.memory`（如 `"6G"`）、`computer.cpus` | 重启 dsh 生效 |
| 电脑里 QQ 报 `no space left` / `ENOSPC` | 先用 `/dot doctor` 看电脑根盘，另看宿主机空间 | 根盘太小可调大 `computer.rootDisk` 再重启 dsh。无需删除虚拟机或快照 |
| 共享文件夹给电脑 | `computer.mounts: ["/Users/你/Projects/a"]` | |
| **C 盘不够：手机、电脑装到别的盘** | `phone.home`、`computer.home`（dot 页面：「手机·资源 → 安装位置」「电脑 → 数据位置」），如 `"D:\\dsh-phone"`、`"D:\\dsh-computer"` | 重启 dsh 生效。已经装好的**不会搬过去**：新位置重新下载、新建，装过的 App、登录要重来，旧文件夹手动删。`computer.home` 只管 microsandbox；共享文件夹 `~/dsh-computer/workspace` 用 `computer.mounts` 换 |
| 国内网络下载慢 | QQ 安装：`qq.githubProxy`；虚拟机镜像：`computer.image` 换镜像源 | |
| 她能去问外面的模型（不懂的梗、知识） | `dot.ask`，见下「问外面的模型」 | 不配就没有这个工具；发出去的只有她写的问题 |
| 她自己的时间 | `dot.chance`，见下「主动机会」 | 做什么由她定，也可以什么都不做 |
| 她的手一天花多少 | `dot.handDayTokens`，见下「手一天的用量」 | 不分谁交代的，所有手合在一起算 |
| 让她的手读你的邮件、日程 | 装对应的插件，再把工具名写进 `compat.handTools` | 见下「借别的插件的工具给手」 |
| 群聊里插话的规则 | `qq.groupPolicy`：`mention`（被 @，或有人引用她的消息、引用一条 @ 过她的消息时才进来，默认）/ `all` / `none` | |
| 回复不拆条、不模拟打字 | `qq.typingMsPerChar: 0` | |
| 电脑审批多 / 少 | `gate.mode`：`risky`（默认）/ `browser`（每个浏览器动作都问）/ `off` | |
| 换她的家目录 | `dot.home` | 默认 `~/dot` |
| **没有硬件虚拟化 / 不要手机** | `phone.enabled: false` | |
| 关掉某个组件 | `qq.enabled`、`dot.enabled` 设 `false` | 其余组件照常 |
| **已有自己的角色，只要手机和电脑** | `dot`、`qq` 两段都写 `"enabled": false` | |
| **不要电脑** | 只能用环境变量 `DSH_DOT_COMPUTER=off`（见下） | 电脑组件会改 dsh 的全局沙箱设置，必须在插件加载前决定，设置文件来不及 |

### 设置环境变量（只有关电脑等少数项需要）

```bash
# macOS 桌面版：设完退出并重开 dsh
launchctl setenv DSH_DOT_COMPUTER off
```

```powershell
# Windows：设完重开 dsh
setx DSH_DOT_COMPUTER off
```

## 全部键

只列常改的；完整列表和含义见各组件文档：[phone](phone.md)、[computer](computer.md)、[qq](qq.md)、[INTERFACES](INTERFACES.md)。源码里每个组件的 `defaults` 就是全集。

### `phone`

| 键 | 默认 | 作用 |
|---|---|---|
| `enabled` | `true` | `false` 关掉手机 |
| `home` | `""`（= `~/.dsh/phone`） | 安装位置：SDK、系统镜像和她手机的存储放在哪（如 `"D:\\dsh-phone"`；JSON 里反斜杠写两个，或写 `D:/dsh-phone`）。重启 dsh 生效；已有的手机不搬，新位置重新下载、新建一部，旧文件夹手动删 |
| `dataGb` | `16` | 存储（GB，8–256）🔒 建立时 |
| `ramMb` | `3072` | 内存 🔒 建立时 |
| `device` | `"pixel_6"` | 机型 🔒 建立时 |
| `api` / `abi` | `35` / 跟随 CPU | 系统镜像 🔒 建立时 |
| `locale` / `timezone` | `"zh-CN"` / `"Asia/Shanghai"` | 语言、时区 |
| `number` | `""` | 她的手机号，注册登录 App 用（也可用 `/phone number`；账号密码另存 `~/.dsh/dsh-dot-accounts.json`，见 [phone.md](phone.md)） |
| `window` | `false` | 另外弹出模拟器自己的窗口 |
| `power` | `true` | 电源开关（见上） |
| `gpu` | `""` | 渲染方式。空 = Windows 用 `swiftshader_indirect`（软件渲染：显卡渲染在部分 Windows 上会崩，0xC0000005），其他系统 `auto`；也可填 `auto` / `host` / `angle_indirect` |
| `connectivityCheck` | `"cn"` | 安卓判断"有没有网"的检测地址：`cn` = `connect.rom.miui.com/generate_204`（国内能访问；默认的 Google 地址国内访问不了，会显示"连接受限"），`google` = 系统默认，或自填返回 204 的地址 |
| `dnsServer` | `""` | 给模拟器指定 DNS，如 `223.5.5.5`；空 = 用电脑的。校园网等封了外部 DNS 的网络必须留空 |
| `proxy` | `""` | 手机的流量走代理：`system` = 电脑的系统代理，或 `http://host:port`；空 = 不走 |
| `bootTimeoutMs` / `bootSlowMs` | `600000` / `300000` | 开机超时 / 超过这么久显示"开机较慢"（毫秒） |
| `quickBoot` | `false` | Quick Boot 快照（退出存、启动读）。默认关：每次冷启动，慢一些，但被强杀后不会读到写了一半的快照 |
| `adbPort` | `5137` | 插件自己的 adb server 端口，避开 MuMu、雷电、手机助手等自带旧 adb 占用的 5037；`0` = 用 5037 |
| `notifyMuted` | `[]` | 通知不记的包名（也可用 `/phone notify mute`；记下的在 `/phone notifications`） |
| `notifyCatchUpMs` | `43200000`（12 小时） | dsh 没开时到的通知，重启后这么久以内的照样记下；更早的不记 |
| `keepAppsAlive` | `true` | 不让后台 App 被冻结（聊天 App 收消息靠它） |
| `publicUrl` | `""` | 你对外暴露的 dsh 地址，用于实时画面链接 |

### `computer`

| 键 | 默认 | 作用 |
|---|---|---|
| `rootDisk` | `"16G"` | microsandbox 托管根盘的目标大小（如 `16G` 或 `16384M`），重启生效，只扩不缩 |
| `home` | `""`（= `MSB_HOME`，没有就是 `~/.microsandbox`） | 数据位置，只管 microsandbox 后端：镜像和她电脑的磁盘放在哪（如 `"D:\\dsh-computer"`）。插件起的每个 `msb` 都带 `MSB_HOME=<这里>`。重启 dsh 生效；已有的电脑不搬，新位置重新下载镜像、新建一台，旧文件夹手动删。Docker 后端的数据在 Docker Desktop 设置的位置 |
| `memory` / `cpus` | `"4G"` / `2` | 资源上限 |
| `mounts` | `[]` | 共享文件夹（空 = dsh 启动所在的文件夹，能共享时；否则 `~/dsh-computer/workspace`。桌面版是后者） |
| `autoShare` | `false` | 命令在哪个文件夹跑就把那个文件夹共享进电脑。默认关：只共享 `mounts`，以前自动共享进去的会在下次开机时撤掉（11-26：`~/dot` 和 `~/Documents/okx` 曾这样被带进电脑） |
| `backend` | `"auto"` | `microsandbox` / `docker` |
| `power` | `true` | 电源开关：`false` = 关机，重启 dsh 也保持关着（dot 页面顶部的开关、`/computer on`、`/computer off`） |
| `image` | 国内镜像 `enterprise-public-cn-beijing.cr.volces.com/vefaas-public/all-in-one-sandbox:latest` | 镜像（作者官方的国内镜像，与 `ghcr.io/agent-infra/sandbox:latest` 同一镜像；海外用户可改回 ghcr）🔒 建立时 |
| `publicUrl` | `""` | 你对外暴露的 dsh 地址 |

网关端口只能用环境变量 `DSH_COMPUTER_PORT` 改。

### `gate`

| 键 | 默认 | 作用 |
|---|---|---|
| `mode` | `"risky"` | `off` / `risky` / `browser` |

分类表（`readOnlyTools`、`alwaysAskTools`、`protectedPaths`、`shellPatterns` 等）也可以在这里覆盖，见 [computer.md](computer.md)。

### `qq`

| 键 | 默认 | 作用 |
|---|---|---|
| `enabled` | `true` | `false` 关掉 |
| `backend` | `"napcat"` | `snowluma`（也可 `/qq backend`） |
| `qq` / `owner` | `""` | 她的号 / 你的号（建议用 `/qq account`、`/qq owner`） |
| `githubProxy` | `""` | GitHub 下载镜像前缀，如 `https://ghfast.top/` |
| `groupPolicy` | `"mention"` | `mention` / `all` / `none`（旧文件里的 `score` 按 `mention` 算） |
| `imageSeeMax` | `4` | 别人发来的图和表情包，每条消息最多给她看几张；0 只给文字 |
| `typingMsPerChar` | `60` | 分条发送的打字停顿，0 一次发完 |
| `ignore` | `""` | 不回复的 QQ 号（别的机器人），逗号或空格分开；qq-bridge 的机器人号自动认出，不用填 |
| `loopMax` | `4` | 防互刷（只管群聊）：一个群里和同一个号一来一回这么多轮、中间没别人说话，就暂停理它；0 关 |
| `loopCooldownMinutes` | `10` | 防互刷暂停多久 |

### `dot`

| 键 | 默认 | 作用 |
|---|---|---|
| `enabled` | `true` | `false` 关掉 |
| `home` | `~/dot` | 她的家：人设卡 `persona.md`、她的文件夹 `her/`、提示词覆盖 `prompts/` |
| `herEffort` | `"low"` | 她的会话的思考强度（在开始往会话里送东西之前设在会话上）；`''` 或 `false` = 跟随 dsh 的模型选择器。模型不支持的强度不发 |
| `handEffort` | `"off"` | 创建手时先设好档位再执行第一步。默认关闭推理，旧配置 `"none"` 也按 `"off"` 处理。填 `"low"` 可启用低推理，空字符串沿用主会话档位。模型不支持所选档位时沿用宿主选择。可在 `/dot trunk probe` 写出的文件中查看最近一次手请求的 `hands.requestEffort`。 |
| `ask` | `null` | 她能去问的一个外面的模型：`{ command, name, timeoutSec, perDay }`，见下「问外面的模型」。不设（或没有 `command`）就没有 `ask` 工具 |
| `chance` | `null` | 安静一阵后偶尔告诉她现在是自己的时间，见下「主动机会」 |
| `night` | `null` | 每天一次的收拾：`{ off, after, quietMin, foldOver }`，见下「每天一次的收拾」 |
| `direct` | `false` | 直接行动。木槿自己使用设备。始终接收中途来话。重启 DSH 生效。此模式下 `handDayTokens` 统计当天全部直接判断，`handTaskTokens` 统计连续一段活动。详见[直接行动](DIRECT.md) |
| `duplex` | `true` | 兼容模式下，QQ 新来话可暂缓尚未发出的消息、新委托和提醒正文变更。已启动的手继续运行。关闭后重启 DSH，恢复原有的收发时机和来处选择。已保存的具体提醒地址不会变回别名。详见 [主干接口](INTERFACES.md) 第 1.3、2 和 5.1 节 |
| `handDayTokens` | `30000000` | 她的手一天一共能用多少 token，见下「手一天的用量」；`0` 不设 |
| `handTaskTokens` | `5000000` | 一只手办一件事最多用多少 token：到了它的工具全部被拒绝（提示词 `dot.trunk.hand.over`），只能如实说办到哪收尾；审计 `trunk-hand-over`；`0` 不设 |
| `memory` | `null` | `{ "box", "llm", "limit" }`。`box`：用哪个记忆盒子，不写是 `"main"`（0.26 的那套记忆，数据在 `~/dot/memory/`，见 [memory-main.md](memory-main.md)）；`"simple"` 是她自己写的一个文件（`~/dot/her/记忆.md`，`limit` 是它的字数上限，默认 3600）；也可以写一个导出 `createMemory` 的模块的路径。`llm`：main 的盒子自己的模型，不写 key 就用 dsh 当前选的模型 |
| `recall` | `null` | `{ "timeoutMs": 400, "maxChars": 1200 }`。一条消息送进她的会话之前，问记忆有没有要附在后面的回忆：等这么多毫秒，附这么多字以内，前面一行「（记忆里翻到的，旧的，不一定准）」。自带的记忆盒子不附，设了也看不出区别。改了要重启 dsh |

`dsh-dot.json` 里留着的 `dot.trunk` 不再读（只有一个主干）。

### 问外面的模型（`dot.ask`）

```json
{
  "dot": {
    "ask": {
      "command": ["agy", "--model", "gemini-4-hydrogen-low", "-p", "{question}"],
      "name": "Gemini",
      "timeoutSec": 90,
      "perDay": 50
    }
  }
}
```

| 键 | 默认 | 作用 |
|---|---|---|
| `command` | — | 要起的命令，**参数数组**（不经过 shell）。第一项是可执行文件：裸命令名在 dsh 进程的 `PATH` 之外还会找 `~/.local/bin`、`/opt/homebrew/bin`、`/usr/local/bin`（从程序坞打开的 dsh 的 `PATH` 往往没有这些）；也可以写绝对路径或 `~/` 开头。哪一项里有 `{question}`，就把要发出去的整段文字（框 + 她的问题）放在那里，作为同一个参数；没有一项有 `{question}` 时放在最后一个参数。没有这个键就没有 `ask` 工具 |
| `name` | 命令的文件名 | 她看到的名字（「可以拿去问 Gemini」「以上是 Gemini 说的」） |
| `timeoutSec` | `90` | 等这么久没结束就停掉（整个进程组），告诉她超时了 |
| `perDay` | `50` | 一天最多问几次（本地日，重启不清零；`0` 不限） |

- **Antigravity CLI（`agy`）**：先在终端里装好、登录一次，`agy -p "你好"` 能回答就行。模型可换 `gemini-4-hydrogen-low` / `-medium` / `-high` / `-xhigh`（越往后越慢）。
- **换成别的命令**：任何「把问题当参数、回答打在标准输出」的命令都行，比如 `["ollama", "run", "qwen3", "{question}"]`，或者你自己写的脚本 `["~/bin/ask.sh", "{question}"]`。标准输入是关着的，工作目录是一个空的临时目录，标准错误只进审计。
- 发出去前面那句固定的话是提示词 `dot.ask.frame`，可以用 `npm run prompts` 改。
- 这一项是对象，dot 设置页上没有它，直接改文件。

### 主动机会（`dot.chance`）

他和她都安静一阵之后，偶尔往她的会话里送一条系统消息（`dot.trunk.chance`）。默认显示他上次说话、她上次私聊他的时间，没记录时照实显示。空闲和夜间只附上磁盘告警，正常读数可在 `/dot status` 查看。她若使用 `send`，不写 `to` 仍发到他的私聊。已有的自定义模板可以继续用 `{him}`、`{her}` 和 `{hands}` 显示双方上次说话的时间和手是否忙碌。

```json
{ "dot": { "chance": { "quietMin": 90, "everyMin": 120, "perDay": 3, "hours": [9, 23] } } }
```

| 键 | 默认 | 作用 |
|---|---|---|
| `off` | `false` | `true` 整个关掉（`/dot trunk chance` 也不送） |
| `quietMin` | `90` | 他（任何地方说话都算）和她（发给他的）都没说话满这么多分钟才算安静；他一说话重新算 |
| `everyMin` | `120` | 两次之间至少隔多久（分钟）；每次实际在这个数的 70%–130% 之间随机 |
| `perDay` | `3` | 一天最多几次（本地日，重启不清零） |
| `hours` | `[9, 23]` | 只在这个本地时段内送（`[开始点, 结束点)`）；每天开始那一刻随机推后 0–45 分钟 |

另外：有手正在办事、她正在一轮里、QQ 没连上、QQ 没设主人号码时不送。上次的时刻和今天的次数存在 `~/.dsh/dsh-dot-trunk.json` 的 `chance` 里，重启后照算（第一次装上从启动那一刻算一个间隔）。`/dot status` 里看下一次最早什么时候、今天几次；`/dot trunk chance` 立刻送一次（不看时间条件，照样计数、记审计 `trunk-chance`）。这一项是对象，dot 设置页上没有它，直接改文件；改了要重启 dsh。

### 每天一次的收拾（`dot.night`）

每个本地日一次，分两段，中间隔着她自己的一轮。

**送进去。** `after` 点之后第一次安静的时候——他和她都满 `quietMin` 分钟没说话（最早从这次启动算起，所以刚启动的一小时内不会触发）、手上没事、她不在一轮里：给她的文件夹记一个版本（`git`，机器上没有就跳过并记审计 `trunk-version-skipped`），往她的会话里送一条系统消息（提示词 `dot.trunk.night`，后面接记忆盒子在 `quiet` 时要说的话）。

**她这一轮结束之后。** 下面四条都满足才把对话收起来（宿主自己的压缩，这时立刻做一次）：这一轮里没有别的消息进来；她和手都空着；对话超过 `foldOver` 个 token；记忆盒子在 `beforeCompact` 没有话要说（有话就把那句话送进去，这次不收）。默认 main 会等已启动的日结，期间有新消息就跳过压缩。不管收没收，都再记一个版本，然后才记下「今天做过了」。

没有计时器在等：她那一轮没结束（比如 DSH 中途退出），今天就不算做过，下次安静时再来一次。白天对话长到宿主的阈值时宿主仍会自己压缩，那一次之前没有这一轮（宿主没有压缩前的钩子）。`/dot trunk night` 立刻送一次。

| 键 | 默认 | 作用 |
|---|---|---|
| `off` | `false` | `true` 整个关掉 |
| `after` | `3` | 本地几点之后才做（机器那时睡着的话，醒来后第一次安静时做） |
| `quietMin` | `60` | 他和她都没说话满这么多分钟才算安静 |
| `foldOver` | `50000` | 对话超过这么多 token 才收；不到就只收拾、不收对话 |

她文件夹的版本可以直接用 git 看：`git -C ~/dot/her log --stat`，`day` 是白天的改动，`night` 是收拾那一轮的改动；要退回某一次的改动用 `git -C ~/dot/her revert <commit>`。

### 手一天的用量（`dot.handDayTokens`）

她所有的手在一个本地日里用掉的 token（宿主报的数，输入加输出）记在一起，不分是谁交代的。到了 `handDayTokens`：再交事给手会被拒绝并告诉她原因（提示词 `dot.trunk.hands.over`），主动机会也不再送，第二天从零算。已经在办的手不会被停，所以实际用量可以超过这个数；它是开新手的门槛，不是硬上限。`0` 不设。今天用了多少看 `/dot status`。

这个数是用量不是钱：手的 token 大部分是缓存命中的输入，实测 480 万 token 约 0.5 元。

### `compat`（和 qq-bridge 共处，见 [qq-bridge.md](qq-bridge.md)）

| 键 | 默认 | 作用 |
|---|---|---|
| `qqBridge` | `"auto"` | `auto` 装了 qq-bridge 就认 / `true` / `false` |
| `qqBridgeRoot` | `""` | 自动找不到时填它的目录 |
| `ownerDevices` | `true` | qq-bridge closed-agent 模式的管理员私聊能用她的手机和电脑 |
| `ownerComputer` | `"vm"` | 那个私聊里的命令：`vm` 她的电脑（不共享它的目录）/ `host` 本机 |
| `hideBridgeTools` | `true` | 她的会话里不出现 qq-bridge 的 MCP 工具 |
| `handTools` | `[]` | 别的插件的工具里她的手也能用的：工具名的列表（或一段用逗号、空格隔开的字），末尾 `*` 表示这个开头的都算。见下「借别的插件的工具给手」 |
| `refreshMs` | `5000` | 多久重读一次它的配置 |

### 借别的插件的工具给手（`compat.handTools`）

dsh-dot 自己不接邮箱、日历、网盘。装了别的插件（插件市场里的邮件、日历、知识库这类）之后，它们的工具默认对她和她的手都不可见；把想借给手的工具名写在这里，手就能用：

```json
{ "compat": { "handTools": ["email_list", "email_read", "email_search", "calendar_list", "calendar_search", "molio_kb_*"] } }
```

- 只借给手，不给她自己的会话；她要用就交给手去办。不写就是不借，装没装那些插件她都照常。
- 写读的工具，别写发信、建日程这类会以你的名义改东西的：宿主不告诉插件哪个工具只读，这里也分不出来。她的行为说明里写着你的东西只看不动，但那是说明，不是拦截。
- 这些工具的调用照样先过阀门（不花钱），按输入判断。

## 优先级和旧文件

组件默认值、旧的单组件文件（`~/.dsh/dsh-phone.json`、`dsh-computer.json`、`dsh-qq.json`）、插件自带的 `cordis.patch.yml`、**`dsh-dot.json`** 依次覆盖。部分命令仍会单独保存设置，例如 `/phone size`、`/phone accept`、`/phone number` 写进 `dsh-phone.json`。

从 1.2 起，`/qq owner` 和设置页都写入 `dsh-dot.json` 的 `qq.owner`，保存后即时生效。删除这个键会重新继承原配置，包括旧文件里的主人号码。要明确清空，可在文件中填空字符串。

旧文件继续有效，不用迁移；新设置写进 `dsh-dot.json` 就行。不要去改 `node_modules` 里插件自带的 `cordis.patch.yml`，升级会被覆盖。
