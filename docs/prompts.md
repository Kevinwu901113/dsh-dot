# 提示词：`src/prompts/` 和 `npm run prompts`

插件交给模型的每一段话都是 `src/prompts/` 里的一个 UTF-8 纯文本文件，文件名就是它的代号（`dot.trunk.behavior.txt` → `dot.trunk.behavior`）。代码只负责拼：按情况选文件、把 `{名字}` 换成实际内容。

**覆盖**：把文件复制到 `<home>/prompts/`（`<home>` 是她的家目录，默认 `~/dot`，即 `dot.home`）再改，同名文件优先于内置的。按修改时间重新读，改完她下一轮就用新的，不用重启 dsh；删掉覆盖文件就回到内置版本。升级插件不会动你的覆盖。

**基线**：覆盖文件第一行可以是 `# base: <hash>`，记着它是照哪版内置改的（内置文本的 sha256 前 12 位，这一行不算进提示词）；页面「保存」会自动写上。

**写法**：
- `{名字}` 是占位符，代码填；没填到的原样留着，并在日志里提醒一次。别删，删了那部分内容就不出现了。
- 某一行只有一个 `{名字}` 且它是空的，这一行整行省掉。
- 几个文件是表格，一行一项 `代号=文字`（`dot.trunk.chance.ago`、`dot.trunk.chance.hands`、`dot.trunk.reminder.how`、`dot.trunk.result.how`、`computer.said`、`computer.roles`、`phone.said`、`phone.kinds`）：只改等号右边。
- 人设卡（`<home>/persona.md`）和记忆盒子的字（`src/memory-box/texts/`）不是这里的文件，不经过占位符替换。

**页面**：在插件目录里跑 `npm run prompts`，打开它给的网址（默认 http://127.0.0.1:7870/，只监听本机，`PORT=xxxx` 换端口）。左边按她看到的顺序列出全部文件，标着「内置」或「已改过」；右边是整个文件，「保存」写到 `<home>/prompts/`，「恢复内置」删掉覆盖文件，「预览」用样例数据跑真实代码（没保存的改动也能预览），「全貌」拼出她的整段系统提示词（样例人设卡和记忆）。`npm run prompts -- --src` 时「保存」直接写进 `src/prompts/`，改的是内置版本。

| 分组 | 是什么 | 文件 |
|---|---|---|
| 她的系统提示词 | 行为说明 / 手的用法 / 提醒的用法 / 问外面的模型的用法（人设卡原文和记忆盒子的块跟在后面） | `dot.trunk.behavior` / `dot.trunk.hands.usage` / `dot.trunk.clock.usage` / `dot.trunk.ask.usage` |
| 进她会话的消息 | 他在 dsh 界面里直接打的字 / 主动机会 | `dot.trunk.typed` / `dot.trunk.chance` `.chance.ago` `.chance.hands` |
| | 宿主送进来的：到点的提醒、任务被改、手结束 | `dot.trunk.reminder` `.reminder.raw` `.reminder.change` `.reminder.change.raw` `.reminder.how`；`dot.trunk.result` `.result.how` `.result.none` `.result.omitted` `.result.raw` |
| | 引用的那条取不到 | `dot.trunk.quote.unsupported` `.quote.none` |
| 她的工具 | `send` 的说明 / 结果 | `dot.trunk.send-tool`；`dot.trunk.sent` `.sent.cancelled` `.sent.failed` `.sent.lost` `.sent.nothing` `.send.refused` `.send.count` `.send.empty` `.send.offline` `.send.nowhere` `.send.to`；一张图 QQ 报了错 `qq.image.refused`（QQ 的原话；图是路径时附 `qq.image.where`：路径在她的电脑里读） |
| | `ask`（设了 `dot.ask.command` 才有） | `dot.ask-tool` `dot.trunk.ask.limit` `.ask.question`；发出去的框 `dot.ask.frame`；结果 `dot.ask.answer` `dot.ask.failed` `dot.trunk.ask.left` |
| | 被拒 | 不是她的工具 `dot.trunk.refused.tool`；不在她文件夹里 `dot.trunk.refused.path`；提醒定到了别的会话 `dot.trunk.refused.schedule` |
| 阀门 | 碰到钱 / 她的 `send` 给阀门看的那一行 | `dot.trunk.gate.money` / `dot.trunk.send.lands` |
| 她的手 | 手一开始拿到的那段 | `dot.trunk.hand.note` |
| | 手机的工具 | `phone.look-tool` `phone.tap-tool` `phone.type-tool` `phone.swipe-tool` `phone.key-tool` `phone.open-tool` `phone.wait-tool`；结果里的话 `phone.said` `phone.kinds` |
| | 电脑浏览器的工具 | `computer.open-tool` `computer.look-tool` `computer.act-tool`；结果里的话 `computer.said` `computer.roles` |
| 拿不到手机工具的会话 | 手机的那一段 | `phone.hers` `phone.device.number` `phone.stickers` |
| QQ | QQ 连上时的那一段（compat 说是她的、或没有 compat 的会话） | `qq.channel` `qq.channel.owner` `qq.channel.score` `qq.stickers` `qq.channel.no-stickers` `qq.faces` |
| | `qq_send` 发到一半他说了话 | `qq.send-interrupted` |
| | 群消息打分 | `qq.score.system` `qq.score.who` `qq.score.user` |

**还在代码里的**：
- 工具说明（`qq_send` `qq_sticker_keep` `account`）和命令说明：跟参数定义写在一起，启动时注册一次，改了也要重启才生效。
- 信封的格式（时间和地方那一行、行首方括号）：`src/trunk/text.js`。
- 数据的格式和空值占位、工具返回的话。

测试（`test/prompts.test.js`）检查：每个文件都被代码用到、代码里的每个代号都有文件、页面列全了所有文件、覆盖优先、几段代表性的提示词逐字等于预期。
