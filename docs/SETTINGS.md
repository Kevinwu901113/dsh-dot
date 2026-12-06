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
2. 顶层按组件分段：`phone`、`computer`、`gate`、`qq`、`dot`、`compat`，外加不属于哪个组件的 `llm`（模型请求闸门）。键名和类型照下面的表，不要发明新键。
3. 写合法 JSON（不能有注释、尾逗号）。想留说明就用 `_` 开头的键，如 `"_note": "..."`，会被忽略。
4. 下文标 **🔒 建立时** 的项只对新建的手机 / 虚拟机生效，改之前先告诉用户要重建、会丢什么，得到同意再动。
5. 有专门命令的（`/phone size`、`/qq owner` 等），优先告诉用户用命令，命令不用重启。
6. 改完提醒用户重启 dsh。

## 示例

```json
{
  "phone": { "dataGb": 32, "ramMb": 4096 },
  "computer": { "rootDisk": "32G", "memory": "6G", "cpus": 4 },
  "qq": { "githubProxy": "https://ghfast.top/", "groupPolicy": "score" },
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
| **电脑磁盘大一点** | `computer.rootDisk`，如 `"32G"` | 🔒 建立时。已有虚拟机扩不了，要重建：`msb rm -f dsh-computer` 并删 `~/.microsandbox/snapshots/dsh-computer/`（见 [computer.md](computer.md#六维护)），装过的东西和 QQ 登录会丢。0.11.3 之前建的虚拟机只有约 4 GB |
| 电脑内存 / CPU | `computer.memory`（如 `"6G"`）、`computer.cpus` | 重启 dsh 生效 |
| 电脑里 QQ 报 `no space left` / `ENOSPC` | 先 `/qq clean`（清缓存和残留），还不够 `/qq clean napcat`（用 SnowLuma 时删掉 NapCat） | 根治是加大 `computer.rootDisk` 重建 |
| 共享文件夹给电脑 | `computer.mounts: ["/Users/你/Projects/a"]` | |
| 国内网络下载慢 | QQ 安装：`qq.githubProxy`；虚拟机镜像：`computer.image` 换镜像源 | |
| 她能去问外面的模型（不懂的梗、知识） | `dot.ask`，见下「问外面的模型」 | 不配就没有这个工具；发出去的只有她写的问题 |
| 她主动找你 | `dot.chance`，见下「主动机会」 | 只是告诉她现在可以找你；找不找由她 |
| 群聊里插话的规则 | `qq.groupPolicy`：`mention`（被 @ 才回，默认）/ `score`（按价值评分，配 `qq.scoreThreshold` 0–10）/ `all` / `none` | |
| 回复不拆条、不模拟打字 | `qq.typingMsPerChar: 0` | |
| 发 QQ 的审批松紧 | `qq.sendPolicy`：`reply`（默认）/ `always` / `off` | |
| **和她聊天时报 429 / `rate limit reached for RPM`** | `llm.backgroundRpm` 调小（默认 20，后台的请求每分钟最多几次；你们的对话不受限） | 被限流后闸门自己会减半、冷却，dot 页面「状态」里看近一分钟的请求数 |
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
| `rootDisk` | `"16G"` | 磁盘 🔒 建立时 |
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
| `groupPolicy` | `"mention"` | `mention` / `score` / `all` / `none` |
| `scoreThreshold` | `7` | `score` 模式的插话门槛（0–10） |
| `sendPolicy` | `"reply"` | `reply` / `always` / `off` |
| `replyWindowMinutes` | `30` | `reply` 模式下多久内算"对方找过她" |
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
| `ask` | `null` | 她能去问的一个外面的模型：`{ command, name, timeoutSec, perDay }`，见下「问外面的模型」。不设（或没有 `command`）就没有 `ask` 工具 |
| `chance` | `null` | 安静一阵后偶尔往她的会话里送一条「现在可以找他」的系统消息，见下「主动机会」 |
| `memory` | `null` | `{ "limit": 3600 }`，她的记忆文件（`~/dot/her/记忆.md`）的上限，按字数（一个汉字、一个字母、一个换行都算一个）。系统提示里她那一块的第一行写着用了多少（`# 你的记忆 [55% — 1,973/3,600 字]`）；她用 `write` / `edit` 写这个文件、写完会超过上限时被拒，结果里说现在多少、上限多少、写完会是多少。文件已经超过上限时（比如把上限改小了），让它变短的写入不拦。不截断。`box`：换用的记忆盒子（一个导出 `createMemory` 的模块，绝对路径或相对 `home`，见 [MEMORY-PROTOCOL.md](MEMORY-PROTOCOL.md)）。改了要重启 dsh |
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

他和她都安静一阵之后，偶尔往她的会话里送一条系统消息（提示词 `dot.trunk.chance`）：现在几点、他上次说话、她上次跟他说话、手在不在办事。只有事实，找不找、说什么由她。这条走和 QQ 消息同一个入口，算作从他私聊那里来，所以她 `send` 不写 `to` 就发给他。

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

### `llm`（模型请求闸门，`src/llm-gate.js`）

后台的模型请求（QQ 群聊评分）和你们的对话共用同一个 provider 的 key。这道闸门在每个请求前面：只压后台的，你们的对话、她的会话和手（以及认不出来的请求）照常发。每个 provider 分开算。dot 页面「状态」里能看到近一分钟的请求数、后台上限、是否在冷却。

| 键 | 默认 | 作用 |
|---|---|---|
| `workEffort` | `high` | 后台干活的思考强度。和对话分开——dsh 只有一个模型选择器，在任何对话里改思考强度都会变成全局默认。可选 `off` / `low` / `high` / `max`，`''` = 跟随选择器。模型不支持所选强度时（问宿主一次）也跟随，不会发出被拒的请求。QQ 群聊评分固定 `off`。她的会话有自己的强度（`dot.herEffort`，默认 `low`） |
| `backgroundRpm` | `20` | 后台请求每分钟最多几次（近 60 秒内所有请求都算进去，但只压后台的；间隔至少 60/上限 秒，一次放一个）。`0` = 不限速（只计数） |
| `foregroundQuietSeconds` | `15` | 你们的对话有请求在发时后台不发（一个请求开着超过 10 分钟就当它已经被丢下）；发完后再等这么多秒（她一轮有好几步） |
| `maxBackgroundWaitSeconds` | `180` | 一个后台请求最多被压后多久，到了就放行。最多 270（填更大也按 270） |
| `holdRetries` | `true` | 你们的对话被限流（429）后，dsh 自己的快速重试（几秒内连试 5 次，都在同一分钟里）先等到这一分钟有余量（或 provider 给的 retry-after）再发 |
| `retryHoldMaxSeconds` | `30` | 上一项最多等多久 |

被限流（任何请求收到 `RATE_LIMIT`）时：后台至少停到最近一次被拒后的 60 秒，后台上限减半（最少 1）。60 秒内的再次被拒（一批一起被拒、dsh 的几次重试）算同一次；过了这一分钟又被拒才算再一次：再减半，冷却加倍（带随机抖动，最多 10 分钟）；provider 给了 retry-after 就按它。3 分钟没再被限流后每分钟加回 1。冷却开始和结束各记一行日志和审计（`kind: llm-gate`）。

额度或余额用完（`QUOTA`）、登录或 API key 用不了（`AUTH` 一类）时，不是冷却：每个请求都会一样失败，直到你去处理。所以后台请求一个都不发（当场按同一个错误结束），直到这个 provider 有一次请求成功，或者提供方给的恢复时间到了（到时放一个出去试）。审计 `account-held` / `account-resumed`。

### `compat`（和 qq-bridge 共处，见 [qq-bridge.md](qq-bridge.md)）

| 键 | 默认 | 作用 |
|---|---|---|
| `qqBridge` | `"auto"` | `auto` 装了 qq-bridge 就认 / `true` / `false` |
| `qqBridgeRoot` | `""` | 自动找不到时填它的目录 |
| `ownerDevices` | `true` | qq-bridge closed-agent 模式的管理员私聊能用她的手机和电脑 |
| `ownerComputer` | `"vm"` | 那个私聊里的命令：`vm` 她的电脑（不共享它的目录）/ `host` 本机 |
| `hideBridgeTools` | `true` | 她的会话里不出现 qq-bridge 的 MCP 工具 |
| `refreshMs` | `5000` | 多久重读一次它的配置 |

## 优先级和旧文件

从弱到强：组件默认值 → 旧的单组件文件（`~/.dsh/dsh-phone.json`、`dsh-computer.json`、`dsh-qq.json`）→ 插件自带的 `cordis.patch.yml` → **`dsh-dot.json`** → 命令设的值（`/phone size`、`/phone accept`、`/phone number` 写进 `dsh-phone.json`；`/qq …` 写进 `dsh-qq.json`）。

旧文件继续有效，不用迁移；新设置写进 `dsh-dot.json` 就行。不要去改 `node_modules` 里插件自带的 `cordis.patch.yml`，升级会被覆盖。
