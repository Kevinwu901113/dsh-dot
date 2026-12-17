# main 的记忆盒子：`src/memory-main/`

2026-12-07。把 main（0.26.6）的记忆系统——`src/memory/{memory,store,recall,facts,when}.js`、它的 `memory.*` 提示词、它的数据格式——原样搬进一个盒子，接在记忆接口协议（[MEMORY-PROTOCOL.md](MEMORY-PROTOCOL.md)）的六个调用后面。算法、默认值、文件格式、措辞照 main；main 怎么工作见 `git show origin/main:docs/memory.md`，这里只写它在盒子里怎么接、和 main 哪里不一样。

1.0 起这个盒子是默认的（`dot.memory.box` 不写，或写 `"main"`）。（1.1.0 里 `dot.memory.box` 不写时实际跑的是她自己写的那个文件，1.1.1 改回 main；只有那个文件、没有 `~/dot/memory/` 的，接着用那个文件，两样都有的用 main，启动日志里说那个文件没在读、怎么换。）从 0.26 升上来的，`~/dot/memory/` 里的记忆原样接着用，不用迁移。另一个盒子（`src/memory-box/`，她自己写的一个文件）写 `"box": "simple"` 才用。

## 模型从哪来

盒子要调模型（整理、每天那次、事实条）。两条路：

- **什么都不写**：用 dsh 当前选的模型（主干把宿主的模型交给盒子，`src/trunk/model.js`）。只登录了 dsh、没有 API key 的人走这条。用量算在 dsh 的账号上。
- **写了 key**（`dot.memory.llm.key`，或环境变量 `DEEPSEEK_API_KEY`）：盒子自己用 `fetch` 调那个地址，和 dsh 选的模型无关。

```json
{
  "dot": {
    "memory": { "llm": { "key": "<DeepSeek 的 key>" } },
    "recall": { "timeoutMs": 9000, "maxChars": 8000 }
  }
}
```

改完重启 dsh。`box` 也可以写一个模块的路径（绝对路径，或相对 dot 的家）；载入失败时主干退回 simple 的盒子，并记一条警告。

## 设置（`dot.memory` 里，盒子读这些）

| 键 | 默认 | 说明 |
|---|---|---|
| `llm.url` | `https://api.deepseek.com/chat/completions` | OpenAI 兼容的 chat-completions 地址，盒子自己用 `fetch` 调 |
| `llm.model` | `deepseek-flash` | DeepSeek 开放平台现在的模型名（deepseek-chat 已在 2026-07 停用） |
| `llm.key` | `''` | 不写就读 `llm.keyEnv` 指的环境变量；都没有就用 dsh 当前选的模型，下面的 `url`、`model` 不起作用 |
| `llm.keyEnv` | `DEEPSEEK_API_KEY` | |
| `llm.timeoutMs` | 180000 | 一次调用最多等多久 |
| `llm.effort` | `none` | 前台挑选事实条时默认关闭推理。通过 dsh 调用时用 `off`，直连 api.deepseek.com 时发送 `thinking.type=disabled`。自定义地址沿用原有的 `reasoning_effort` 参数。 |
| `llm.workEffort` | `high` | 后台整理、日记和写事实条的推理档位。两项都可填空字符串，使用 dsh 的模型选择或直连接口的默认值。 |
| `data` | `''` | 数据文件夹；空 = 她的文件夹旁边的 `memory/`（`~/dot/memory`，main 用的那个） |
| `maxTokens` | 16384 | 一次回复的输出上限，同 main；思考的 token 也算在里面（DeepSeek 的接口最多收 393216），设成 8192 时每天那次还没写出字就被截断了 |
| 其余 | 同 main | `consolidateEveryLines` 120 · `chunkLines` 160 · `minChunkLines` 10 · `inputChars` 40000 · `limits` { owner 1375, self 2200, open 800, impression 80, words 600 } · `openKeepDaysAfterDue` 3 · `openKeepDaysIdle` 14 · `recall*`（同 main，`recallWaitMs` 3000）· `facts` true · `factsShown` 60 · `factsPicked` 6 · `factsWaitMs` 8000 |

main 的 `/dot memory recall …` 命令存下的选择（`$DSH_HOME/dsh-memory.json` 里的 backend、model、rerank、mirror、keys）照旧读，优先于上表；盒子不写这个文件。main 放在 `dsh-dot.json` 顶层 `memory` 段里的设置盒子不读：要用就搬到 `dot.memory` 里。

key 只用在请求头里：不写进日志、审计、状态和任何文件；端点的报错里出现 key 也换成 `***`。

## 六个调用

| 调用 | 做什么 |
|---|---|
| `blocks('her')` | 一块（owner her，无标题、无总上限）：main 的 `<memory>`——说明、关于他、你自己记下的、你知道的说法、还没了的事（今天到期的排在最前，带日子）。在她的会话打开时（`opened`：开、续、压缩之后）定下，中间不变（C4）。普通手在创建时通过 `blocks('hand')` 读取当时的 `self`，空栏返回 `[]` |
| `tools()` | `memory`（main 的：owner / self / open / person / said）和 `recall`（main 的：人和群、还没了的事、原话） |
| `check()` | 不拦：密码、key 在工具里拒，结果说原因 |
| `observe(e)` | 记进 `transcript.jsonl`（见下）；按 QQ 号碰人和群的卡；她的话发出去（`said`）时把这一轮建进召回索引；攒满 `consolidateEveryLines` 行整理一次；午夜后第一件事时跑每天那次。不等，模型调用在后台 |
| `recall(e)` | 只对 `message`：这条消息的群和发话人的卡（不含他）、今天到期的、她系统提示里那份笔记之后变了的栏（每次变化说一次；她自己用工具改的不说）、事实条（一次模型调用挑，最多等 `factsWaitMs`）、翻出来的原话（最多等 `recallWaitMs`）。主干在 `dot.recall.timeoutMs` 后不再等、截到 `dot.recall.maxChars` |
| `moment('opened', { how })` | 重新定下她那一块；`start`、`compact` 时开一个新的「段」（`memory.window`，召回不翻这一段里的话，它们在她的上下文里），`resume` 沿用。压缩后的开场带上昨天已落盘的日记摘录。`quiet` 会列出未了的事，`beforeCompact` 等已经启动的日结完成 |
| `status()` | `/dot status` 里几行：三栏用量、卡、原话和上次整理后的行数、日记到哪天、模型（或没配置时哪些关着）、今天的调用数和 token、召回的后端和状态、最近的警告 |
| `command(text)` | `/dot memory`：`show`（默认；`memory.md` 的内容加事实条数、原话行数）、`consolidate`（现在就整理一次，回改了什么或为什么没成） |

## 原话库怎么记

| 主干的事 | 原话库 |
|---|---|
| `message`，他私聊或在 dsh 里打的字 | `owner`：他的话（去掉 `[他]：`） |
| `message`，别人的私聊、任何群（他在群里说的也算） | `phone`：信封第一行的地方加原样的几行（main 把 QQ 上别人的话也记成 `[手机]`） |
| `said` | `her`：`to` 是他的私聊时 `owner`，否则 `user:<号>` / `group:<号>`；图记成 `[图 …]` / `[表情包 sticker:…]` |
| `result` | 一条 `note`，去掉括号里的说明行，最多 600 字。可以带上她实际说出的取舍，不重复存委派摘要 |
| `reminder` | `schedule` |
| `task`、`system` | 不记（main 也不记她交手的那一下和插件自己的话） |

### 经历怎样留下来

整理时，`memory.extract` 的 `day` 摘记可以保留她说过的选择和缘由，结果未知的仍写未知。日结时，`memory.daily` 只在有依据的情况下更新 `self`，保留适用条件，改变看法可以换掉旧条目。受托做过某件事或反复转述同一次经历，都不足以认定是她的偏好。两步沿用原有调用。普通操作只需记录结果。

主会话在开始、恢复或压缩后重读记忆。期间更新也能随下一条 `message` 送达。自由时间属于 `system`，不会单独召回记忆或等待日结完成。

当天摘记和日记可以保留她表达过的感受、理由和疑问。仅仅还想试试不会生成待办。夜间压缩前若日结还在写，等现有调用结束，期间有来信便跳过这次压缩。压缩后的会话打开或恢复时，若昨天的日记已写入，开场附上带日期的摘录（最多 150 字正文）。更早的日记留在文件里。没有另存近况，不改宿主摘要。宿主自行触发的压缩不经过夜间等待。

每只普通手创建时拿到当时的 `self`，运行期间保持不变。该栏沿用 `limits.self`，默认 2,200 字。它是自由文本，可能涉及人际细节，也会占用手的输入。其他栏、原话和日记不随之附送。手读取时不改变主会话变更的送达进度，开发 bench 跳过个人笔记。

## 模型什么时候调

- 整理：新原话攒满 120 行一次（main 一样），之后接一次事实条写入；
- 每天那次：午夜后她的第一件事时，先把没整理的整理掉，再一次（很长的一天分几次）；
- 事实条挑选：每条进来的 `message` 一次（有事实条才调）。

没有 key：这三样都不调，`status()` 写明关着；原话、索引、召回、她的两个工具、还没了的事的到期照常。

## 和 main 不一样的地方

- 没有交班：主干只有一条会话，宿主压缩。召回不翻的「当前会话」换成盒子自己记的段（见上）。
- 没有和别的记忆插件共存（`coexist`）、没有回填旧会话、没有 `/dot memory …` 和 `/dot people …` 命令、没有 QQ 好友和群列表同步、没有她在群里看到但没叫醒她的消息计数、没有 llm 闸门和后台排队、没有按价钱记账（`yuan`）、没有日记面板和她自己的时间（`herLife`）、没有 `sayings`。
- 日子按午夜分，不按她的作息；每天那次在午夜后她的第一件事时跑，不在她睡着时。
- 今天到期的不在常驻块里，跟在每条消息下面；常驻块里还没了的事只按日子排、不单列。
- 召回、事实条、卡片和变了的栏一起跟在消息后面，顺序：卡、今天到期的、变了的栏、事实条、原话（主干会截，原话最长，放最后）。
- 定时提醒不再触发召回（主干只对 `message` 问）。
- 她的 `said` 只认「这一轮」他的话：主干不报轮次，算法是：她回过话之后，下一条进来的消息开始新的一轮。
- 群卡的「看到群里说话」只数进到她会话里的消息。
- 提示词：两处「[手机] 是手机通知」改成「[手机] 是别人发来的消息（QQ 上别人说的，以前还有手机通知）」；每天那次和 `memory` 工具里关于手艺簿、Canon 的半句去掉或改成人设卡；`say` 改成 `send`。新加三段：两个工具的说明（原来写在代码里）、「这一栏后来变了」那一行。
- `memory` 工具写印象被拒时说原因；`recall` 工具查原话出错时说出错了。
- 输出上限 8192（见上）。
- 协议 C10 说模型只在 `quiet` 之后调：这个盒子照 main 在 `observe` 之后（后台）和 `recall` 里（挑事实条）调。

## 文件（`~/dot/memory/`，main 的）

`memory.json`、`memory.md`（给你看）、`transcript.jsonl`、`recall/<后端>-<模型>/`、`facts.jsonl`、`facts/<后端>-<模型>/`、`diary.md`、`calls.jsonl`，照 main 的格式读写，不迁移。新加：`memory-main.log`（盒子的日志）、`memory.json` 里的 `window`（段）。她文件夹里的 `记忆.md`（自带盒子的）不读、不动。
