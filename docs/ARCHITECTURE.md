# dsh-dot 现在是什么样

只写现在成立的事。为什么是这样、量过什么，见 `DESIGN.md`（按日期记的决定和测量，只往后加）。两边对不上时，以这里和代码为准；这里和代码对不上时，以代码为准，并改这里。

## 一句话

dot 是一个角色：她是一条 dsh 会话，人设卡是她的系统提示词，记忆是她自己写的一个文件，话只经 `send` 出去；事情交给手（dsh 原生的子代理）在她的手机、电脑上办。能干活是附带的。主干的全部接口见 [INTERFACES.md](INTERFACES.md)，记忆的接口见 [MEMORY-PROTOCOL.md](MEMORY-PROTOCOL.md)。

## 总则

遇到设计问题，按这几条判：

- 工具说真话：每次调用的结果照实说发生了什么，她自己找原因；代码不替她判断，也不替她改话。
- 能删就不加；按结构修，不逐条打补丁，不留特例和垫片。
- 她说话的样子只从人设卡来，代码和提示词只管格式。

## 设备

- **手机**（`src/phone/`，`docs/phone.md`）：插件下载、建 AVD、开机、接管的 Android 模拟器，七个工具 `phone_*`（`src/phone/tools.js`，底下是 mobile-mcp 带的 mobilecli 和 adb）。
- **电脑**（`src/computer/`，`docs/computer.md`，可选）：microsandbox 微型虚拟机（Intel Mac 用 Docker），网关带密钥，实时桌面挂在 dsh 自己的 web server 上；宿主的 `bash` 改道进虚拟机；浏览器三个工具 `browser_*`。
- **QQ**（`src/qq/`，`docs/qq.md`）：电脑里的 NapCat 或 SnowLuma（OneBot 11），和手机同号；`qq.owner` 是他。消息进她的会话，她的 `send` 经它发出。需要电脑。
- **和 qq-bridge 共处**（`src/compat/qq-bridge.js`，`docs/qq-bridge.md`）：每个会话归谁（`dot` / `hand` / `qqb-sandbox` / `qqb-owner` / `other`），按归属藏工具；手只拿在 `src/lands.js` 登记过的工具。

## 横切的几样

- **阀门**（`src/trunk/gate.js`）：她和手的每一次调用之前，只有一条：不花钱。读调用的输入和 `src/lands.js` 里工具包登记的「落在哪」。
- **电脑的闸**（`src/computer/gate.js`）：他自己的会话里用她的电脑时，危险的 shell 命令和碰钱的浏览器操作改成「问」；阀门放过的（她和手的）调用不再问。
- **模型请求闸门**（`src/llm-gate.js`，挂在 `llm/stream` 上，全局）：后台请求（群聊打分）按 `llm.backgroundRpm` 限速、让着前台；结局分型（`outcomeOf`）。
- **存储**（`src/fsstore.js`）：写要么完整要么不写；读不出的文件先复制成 `<文件>.broken-<时间>` 再开新的，复制不了就不写。
- **审计**：主干的事件写进电脑组件的 `~/.dsh/dsh-computer-audit.jsonl`（没有电脑组件时写手机的）；QQ 的写 `~/.dsh/dsh-qq-audit.jsonl`。
- **构建戳**（`src/build.js`）：`npm run pack` 打的包带 `dsh-dot-build.json`（提交、分支），dot 页面和启动日志显示。
- **提示词**：每段话是 `src/prompts/<id>.txt`，`~/dot/prompts/` 同名文件覆盖，按修改时间重读（`src/prompts.js`，`docs/prompts.md`）。
- **设置**：一个文件 `~/.dsh/dsh-dot.json`，按组件分段（`src/settings.js`；页面上能改的在 `src/settings-schema.js`；`docs/SETTINGS.md`）。

## 模块表

| 路径 | 放的是 |
|---|---|
| `cordis.patch.yml` | 组件清单、换掉的宿主插件（subprocess、sandbox-policy、权限预设）、她的 `dot-chat` 预设和手的 `dot-hands` 预设 |
| `src/trunk/` | dot 组件：她的会话、入口、她的工具、系统提示词、阀门、主动机会、`/dot`、`dshDotTrunk` 服务（文件分工见 INTERFACES.md §0） |
| `src/memory-box/` | 自带的记忆盒子：`<home>/her/记忆.md` |
| `src/lands.js`、`src/pictures.js` | 「落在哪」的登记处；看的工具做出的图存在哪 |
| `src/persona/card.js` | 读人设卡 `<home>/persona.md` |
| `src/phone/phone.js` | 手机组件：安装、开机、接管、通知、`/phone`、`dshPhone` 服务；七个工具的后端 |
| `src/phone/tools.js`、`apps.js` | 七个手机工具；认得的 App 名 |
| `src/phone/notifications.js`、`typing.js`、`accounts.js`、`live-view.js` | 通知、输入法打字、账号本、实时画面 |
| `src/computer/vm.js` | 电脑组件：虚拟机生命周期、共享、`/computer`、`dshComputer` 服务 |
| `src/computer/backends/` | microsandbox、Docker 两个后端，代理 |
| `src/computer/browser.js`、`browser-cdp.js` | 浏览器三个工具和它们的后端 |
| `src/computer/gate.js` | 进虚拟机的工具的风险判定和审批、shell 卡住重发、工具审计 |
| `src/computer/subprocess.js` | 换掉的 subprocess provider：命令进虚拟机或本机（`routeFor`） |
| `src/computer/audit.js`、`key.js`、`live-view.js`、`docker.js` | 审计文件、网关密钥、实时桌面、Docker 命令行 |
| `src/web/web.js` | 宿主的 `web_search` / `web_fetch` 落在哪（不落在任何地方） |
| `src/qq/qq.js` | QQ 组件：NapCat / SnowLuma、收发、`sendPolicy`、群打分、`/qq`、`dshQq` 服务 |
| `src/qq/stickers.js`、`sticker-sync.js` | 表情包库、同步到手机相册 |
| `src/compat/qq-bridge.js` | compat 组件：会话归属、工具可见性、`dshDotCompat` 服务 |
| `src/page/` | dot 设置页（`/dsh-dot/page/`）、它的接口（`/dsh-dot/api`）、诊断包 |
| `src/llm-gate.js` | 模型请求闸门和结局分型 |
| `src/fsstore.js`、`settings.js`、`settings-schema.js`、`prompts.js`、`prompts/` | 存储规则、设置文件、页面上的设置项、提示词读取和文本 |
| `src/tool-prefixes.js` | 设备工具名单、只属于她的工具名单 |
| `src/cut.js`、`reset.js`、`integrity.js`、`build.js`、`doctor.js`、`web-auth.js` | 安全截断、分级重置、运行中文件被换、构建戳、体检、网页统一走 dsh 的登录 |
| `lib/client.js`、`ui/` | 前端：侧栏、标签页、header 按钮 |
| `scripts/prompts.mjs`、`pack.mjs` | 提示词页面、打包（写构建戳） |

## 宿主依赖

升级 dsh 时先看这几处。

| 钩子 / 服务 | 谁用，做什么 |
|---|---|
| `agent/created`、`agent/disposed`、`tools/change` | 主干（她的 agent 和手）；compat（按会话归属 `tools.restrict`，工具集变了重算） |
| `agent.ctx` 上的 `tools.register/restrict/guard`、`systemPrompt.section({ complete })`、`suppressRuntimeContext` | 主干：只挂在她的会话上的工具、系统提示词 |
| `tools/pre-execute` | 主干的阀门（prepend）；`computer/gate.js`（他自己的会话里的电脑审批）；`qq.js`（`qq_send` 和 SnowLuma 工具的发送闸） |
| `tools/execute`、`tools/result` | `computer/gate.js`（虚拟机 shell 卡住时重发、每次调用进审计） |
| `agent/pre-step` | 主干：宿主自己送进她会话的消息改写成信封 |
| `session/event`、`llm/stream`、`system-prompt/assemble`、`agent/turn-stopping` | 主干的探针和降级；`llm-gate.js`（全局限速） |
| `commands` | `/dot`、`/phone`、`/computer`、`/qq` |
| `tools`（全局） | `account`、`phone_*`、`browser_*`、`qq_send`、`qq_sticker_keep` |
| `sessionController`、`agents`、`subagents` | 开她的会话、往会话里送消息、找活的 agent；手是她会话的子代理 |
| `attachments` | 图进她的会话、看的工具的图 |
| `llm`、`agentDefaultModel` | 她会话的思考强度、群打分 |
| `webServer`、`connection` | dot 设置页、手机和电脑的实时画面（都在 dsh 的登录之后） |
| 宿主插件 | `cordis.patch.yml` 换掉 `dsh-subprocess-local`、改 `dsh-sandbox-policy` 和 `dsh-permission-presets`，用 `dsh-agent-preset` 建她和手的两个预设 |
| 插件之间的服务 | `dshDotTrunk`、`dshPhone`、`dshComputer`、`dshQq`、`dshDotCompat`：组件互相只经 `ctx.get` 找，缺了照常跑 |

## 已知的缺口 / 还没定的

- 见 INTERFACES.md §9。
- 电脑的两个后端（`src/computer/backends/`）没有自动化测试。
- compat 关掉时（`DSH_DOT_COMPAT=off`）她的工具（`account`、`qq_send` …）和设备工具对所有会话可见，只剩预设这一层。
