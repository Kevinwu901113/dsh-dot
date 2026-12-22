# 手机代理（1.1.0 设计，待他审）

她的手机现在经 mobilecli（mobile-mcp 带来的二进制）读屏和操作。1.1.0 换成我们自己的**手机代理**：一个跑在手机里的程序，独占安卓唯一的 UiAutomation 连接，统一负责读屏、操作、截图、画面流、副屏、迁移应用和界面变化。为什么换、量到了什么，见 [ROADMAP.md](ROADMAP.md) 的 1.1.0 一节。

这份文档定的是：代理放在哪、怎么起、怎么连、提供哪些命令、宿主这边哪些地方跟着改、哪些不改。

## 1. 来源与许可

代码取自 [Handsets](https://github.com/elliotgao2/handsets)（MIT，`8fdbe9b`，2026-06-01）的设备端（`src/dev/handsets/daemon/`），只取用得到的部分，收进本仓库维护，不作依赖。理由：它停更半年、未到 1.0，而且我们必须改它（下面的 §3、§5）。保留它的 MIT 声明（`android/phone-agent/LICENSE-handsets`）。

跨屏读取和建副屏参考了 Astra 12-10 的实验代码（`handsets-cross-display.patch`、`DotTestDisplay.java`）。

## 2. 放在哪、怎么编

| 东西 | 位置 |
|---|---|
| Java 源码 | `android/phone-agent/src/dev/dshdot/phone/` |
| 编译脚本 | `scripts/build-phone-agent.sh`：`javac` 对 `android-35` 的 `android.jar` 编译，`d8` 转成 dex，打成 jar |
| 编好的产物 | `vendor/dsh-dot-phone.jar`，提交进仓库，随 npm 包分发 |

用户不需要安卓编译工具。改了 Java 源码的人跑一次脚本、把新 jar 一起提交；测试检查 jar 里记的源码指纹和源码一致，忘了重编会失败。

## 3. 怎么起、怎么连

1. 手机就绪后，宿主比较手机里 `/data/local/tmp/dsh-dot-phone.jar` 的指纹，不同才推送。
2. 宿主起一个常驻子进程：`adb shell CLASSPATH=/data/local/tmp/dsh-dot-phone.jar app_process / dev.dshdot.phone.Main`。代理以 shell 身份运行。同名的旧代理先结束。
3. 代理监听**抽象本地套接字** `dsh-dot-phone`。宿主用 `adb forward tcp:0 localabstract:dsh-dot-phone` 拿到一个本机端口去连。
4. 子进程退出、连接断开：宿主按退避重起（1 秒、2 秒……最多 30 秒）。重起期间工具走 adb 退路（§7），审计 `phone-agent-down` / `phone-agent-up`，同一原因只记一次。
5. 手机组件停止时结束代理、撤掉转发。

**安全**（Handsets 原样不能用的原因）：Handsets 在手机的 `127.0.0.1:9008` 上监听、不鉴权，而它以 shell 身份运行、命令里有执行 shell、读短信和通讯录、装卸应用。手机上任何能联网的 App 都能连上来用这些。我们的代理：

- 只听抽象本地套接字，每个连接先查对方的 uid，只接受 shell（2000）和 root（0），也就是只有 adb 能连；
- 只带 §5 列出的命令。shell、短信、通话、通讯录、日历、定位、安装卸载、推拉文件、改系统设置和属性，一概不带。

## 4. 帧格式

沿用 Handsets：请求是 4 字节大端长度加一行 UTF-8 文本 `动词 键=值 …`；回答是 4 字节长度加内容，出错以 `ERR:` 开头。普通命令在一条连接上一问一答，宿主开一条，按顺序发。画面流和界面变化各占一条专用连接，代理只往外推。

文本参数（要打的字）用 base64，避免空格和换行。

## 5. 命令

所有涉及屏幕的命令都带 `display=<id>`，不写是主屏 0。

| 命令 | 做什么 | 回答 |
|---|---|---|
| `ping` | | `pong <版本> <源码指纹>` |
| `dump` | 读这块屏上**所有窗口**的界面树（含输入法、弹窗），用安卓 11 起的「所有屏的窗口」接口 | JSON：`{display, size:{width,height,rotation}, windows:[{id, type, pkg, focused, root}]}`，节点字段同 Handsets（`cls pkg rid text desc hint bounds flags children`） |
| `top` | 这块屏最上面的应用 | `{pkg, activity, task}` |
| `apps` | 桌面上能打开的应用 | `[{pkg, label}]` |
| `tap x y` / `doubletap x y` / `longpress x y ms` | | `ok` |
| `swipe x1 y1 x2 y2 ms` / `drag x1 y1 x2 y2 ms` | | `ok` |
| `touch down\|move\|up x y` | 一根手指的逐段动作（现在 `gesture` 用 adb `input motionevent` 拼） | `ok` |
| `key name` | back、home、enter、delete、recent | `ok` |
| `text b64=…` | 往当前输入框**设**文字（`ACTION_SET_TEXT`，中文可用） | `{ok, now}`：输入框现在的内容；密码框只回长度 |
| `submit` | 按输入法的「完成／搜索」 | `ok` |
| `start pkg=…` / `start url=…` | 打开应用、打开链接，可指定在哪块屏 | `ok` |
| `stop pkg=…` | 结束应用 | `ok` |
| `screenshot display=0 size=… q=…` | 按长边缩放主屏。尺寸或旋转方向变化后重建镜像 | 默认 JPEG。指定 `format=png` 返回 PNG，复用同一帧的编码 |
| `screenshot display=0 x=… y=… w=… h=… outW=… outH=…` | 从新取的主屏原图按像素裁剪，再缩放到指定宽高 | PNG |
| `settle idle_ms=… timeout_ms=…` | 等当前屏安静后读一次 | 同 `dump`，加 `waited` 和可选的 `scroll` |
| `displays` | 现有的屏 | `[{id, w, h, owned}]` |
| `display_create name w h dpi` | 建一块副屏，代理持有它，代理退出它就消失，上面的应用回主屏 | `{id}` |
| `stream fps q` | 专用连接：这块屏的 JPEG 帧，变化时推 | 连续的帧 |
| `watch quiet_ms` | 专用连接：这块屏的内容变了、并安静了 `quiet_ms`，推一次「和上次相比多出来的文字行」 | 连续的 JSON：`{display, ts, added:[…]}` |
| `quit` | | `bye` |

Android 14 及以上读取窗口前刷新无障碍缓存，主屏操作、主动读屏和副屏收到事件后的读取共用这个入口。旧版 Android 仍用系统返回的内容。刷新只影响读取结果，应用没有发出事件时不会额外触发监听。

点按的安静时间从抬手后算。宿主请求安静 140 毫秒，最多等 1500 毫秒。返回的 `waited` 是已安静的毫秒数，`-1` 表示没等到安静。翻动前清除上次滚动范围。若主屏报告了滚动，`scroll` 给出窗口号、首末索引、总数和两个轴的位移。宿主只采用当前应用窗口的范围。

两处和 Handsets 不同，都是为副屏：

- **等界面静下来按屏算**。Handsets 只要有任何界面事件就重新计时。副屏上挂着一个热闹的群，主屏就永远等不到静。我们只数事件所在的那块屏。
- **`watch` 只给文字的增量**，不解析任何 App 的界面（未读角标、会话排序）。挪进这块屏的应用先建立基线，挪进来那一刻已有的文字不算新的。

## 6. 宿主这边改什么

手机后端（`src/phone/phone.js` 的 `backend`）通过代理操作。七个工具在 `tools.js` 中处理观察结果。代理支持 `settle` 时，一次往返就能等静并读屏。

| 后端方法 | 现在 | 换成 |
|---|---|---|
| `read` | mobilecli `dump ui` + `apps foreground` | `dump`（前台应用取最上面的应用窗口） |
| `settle`（新） | 宿主轮询读屏 | `settle` |
| `apps` | mobilecli `apps list` | `apps` |
| `tap` `doubleTap` `longPress` `swipe` `drag` | mobilecli `io …` | 同名命令 |
| `gesture` | adb `input motionevent` | `touch` |
| `key` | mobilecli `io button` | `key` |
| `launch` `stop` `openLink` | mobilecli `apps …` / `url` | `start` / `stop` |
| `type` | ADB 键盘逐 3 字广播、每段等 110 毫秒 | `text`；输入框不接受（网页、游戏里自画的输入框）时退回 ADB 键盘 |
| 密码代填 | ADB 键盘 | `text`，密码只在宿主到代理的这一段出现，不进模型、不进审计，代理回答只给长度 |
| `picture` | mobilecli `screenshot` | `screenshot`，有原屏尺寸和旋转信息时用原尺寸 PNG，旧代理保留 1280 像素 JPEG 预览 |
| `zoom` | 宿主裁图 | 优先在手机上裁图，取不到时按相同区域裁切 adb 的原图。原屏尺寸变了就让她重新定位 |
| 实时画面 | mobilecli `screencapture --format mjpeg` | `stream`；拿不到退回 adb 截图（现有的退路） |

**拿掉**：`@mobilenext/mobile-mcp` 依赖（连带 mobilecli 的 FSL 许可二进制）；读屏「mobilecli 失败退回 `uiautomator dump`」那条路（代理在线时它必然失败）。

**不改**：通知（adb 的 logcat 事件加 `dumpsys notification`，不经 UiAutomation）；模拟器的启停和设置；实时画面里他手动点按走的 adb `input`。

## 7. 代理不在时

当系统无法确认某个输入事件、写入后无法重新核对焦点或写入过程抛错，代理回 `ERR:input-unconfirmed`。宿主按操作可能已发生处理，和发送后断线一样，只补看当前界面，不经 adb 重做。直接写入后，若读回的普通文本与原文不同，则把差异交还，不补回车。输入框明确拒绝直接写入时仍可用输入法。节点标记 `F` 表示焦点，`E` 表示可编辑，`h` 表示正在显示提示。核对文本时保留原始空白，忽略提示文字。

代理起不来或正在重起时，工具退回 adb：读屏 `uiautomator dump`（此时 UiAutomation 空着，能用），点按 `input`，截图 `screencap`，打字 ADB 键盘。比现在慢，但她不至于用不了手机。

## 8. 副屏常驻（同在 1.1.0）

- 设置 `phone.resident`：要常驻副屏的应用包名列表，默认空。空就不建副屏，行为和 1.0 一样。
- 手机就绪后，代理为常驻应用建一块副屏（720×1600），把它们开在上面，按显示器开一个 `watch`。任务在哪块屏、挪屏（`dumpsys activity`、`am start --display`、`am display move-stack`）由宿主走 adb 做，不经代理：这几样用不着 UiAutomation，代理不在时也做得了。
- 手明确用完手机，常驻应用挪回副屏，主屏回桌面。明确交给用户时，保留主屏当前的前台任务，其他常驻应用照常挪回。去向未确认时不按键、不固定前台任务，常驻应用照常在闲置后归位。
- `watch` 推来的增量，按应用合成一条（`phone.residentMergeMs`，默认 10 秒），交给和手机通知同一批监听者、同一套静音策略，所以进她对话的是同一种信封。标题为「副屏文字变化」。同一批里按到达顺序保留各行。文字可能来自别人、她自己或界面刷新，无法据此确认发送者。宿主不再按近期输入片段删行，代价是她自己的输入也可能触发提醒。
- 实现在 `src/phone/resident.js`：每 15 秒查一次（副屏和 `watch` 还在不在、App 在不在副屏上）；代理重启后副屏没了就重建。她用 `phone_open` 打开常驻 App 时把它挪到主屏，而不是在副屏上再开一次。

## 9. 风险

- **安卓 16**：有测试记录显示，安卓 16 上用 `app_process` 持有 UiAutomation 的程序会被回收（mobilecli 同样受影响）。1.1.0 把模拟器镜像锁在安卓 15（API 35），升级前先验证。
- **手动接手**　交给用户的任务只要还在主屏前台，闲置也不会被挪回。离开前台后沿用原来的闲置规则，每 15 秒检查一次，距上次使用满 60 秒再挪回。用户在实时画面里操作也算使用。交接期间该应用的主屏变化不在副屏监听范围内。
- **他看不到副屏**：实时画面只显示主屏。要不要给一个看副屏的入口，以后再说。
