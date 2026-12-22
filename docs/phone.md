# dsh-dot/phone · 她的手机

An Android phone the plugin installs and runs for the character, given to the model as seven tools (`phone_look`, `phone_tap`, `phone_type`, `phone_swipe`, `phone_key`, `phone_open`, `phone_wait`). No Android Studio, no Java: the plugin fetches three archives from Google's repository, writes the AVD itself, boots the emulator, and drives it through an agent of its own on the phone (from [Handsets](https://github.com/elliotgao2/handsets), MIT; see [PHONE-AGENT.md](PHONE-AGENT.md)) and adb.

## 它做什么

1. **安装**（第一次）：接受 [Android SDK 许可](https://developer.android.com/studio/terms)后（`/phone accept`，或配置 `acceptLicense: true`，或 `~/.dsh/dsh-phone.json` 里 `{"acceptLicense": true}`），从 `dl.google.com/android/repository` 读索引，下载 stable 通道的 emulator、platform-tools 和 `system-images;android-<api>;google_apis;<abi>`（约 1.7 GB），解压到 `~/.dsh/phone/`（`home`，可以换盘，见「装到别的盘」）。`google_apis` 镜像没有 Play 商店——检测面最小，App 用 APK 装。
2. **AVD**：`~/.dsh/phone/avd/dot.avd/config.ini` 由插件写（Pixel 6 尺寸、1080×2400、3 GB 内存、数据分区默认 16 GB、不带 Play）。数据分区大小在手机建好之前选：`/phone accept <GB>` 或 `/phone size <GB>`（8–256）；建好后模拟器不会扩大已有分区，`/phone size` 只显示当前大小。想改尺寸或内存，改配置后删掉这个目录重建（手机里的数据会没）。
3. **开机**：`emulator -avd dot -port <端口> -no-boot-anim -gpu auto`，等 `sys.boot_completed`，然后常亮屏幕、关动画、解锁。上一次 dsh 留下的还在跑的模拟器会被直接接管，不会开两个——但只接管控制台报告 AVD 名是 `dot` 的那台（`adb emu avd name`）：MuMu、雷电、BlueStacks 等也会以 `emulator-5554` 出现在 adb 里，占着端口不等于是她的手机。端口从 `port`（5554）起找第一个 adb 没列出的（到 5584 为止）。模拟器自己退出会在 `restartDelayMs` 后重开。手机在 dsh 退出后继续运行。
4. **工具**（`src/phone/tools.js`）：七个，前缀 `phone_`，没有设备参数，坐标只有一种（屏幕像素，元素中心）。设备端返回的树中，共用一个可点控件的文字排在同一行，重复标签只列一次。编号按屏幕位置分配，同行的号可能不连续。嵌套的点击控件、滚动区域各自分开。没有控件关系时仍按单项显示。勾选、选中、焦点、可用状态和密码框标记也参与屏幕变化判断。`phone_look` 看屏幕（可带整屏截图 `image`，或 `zoom` 放大一块；图同时存成她电脑里的文件，结果里说路径）；`phone_tap` 点（`target` 可照抄屏幕里的 `[号]`、`「字」` 或 `(x,y)`，和放大、输入、拖动共用一种写法，详见 [接口说明](INTERFACES.md)；`hold` 长按、`twice` 连点）；`phone_type` 打字（`into` 先点哪个框，默认先清空，`append` 接着打，`enter` 打完回车）；`phone_swipe` 翻（`direction` 按内容走：看下面写 down；`distance` short/half/long；`until` 翻到出现某几个字为止；`on` + `to` 拖动）；`phone_key`（back/home/enter/delete/recent）；`phone_open`（`app` 名字或包名，名字找不到时列出可打开的 App；`link` 网址或 App 链接；`fresh` 先关再开）；`phone_wait`（`appear` / `gone` / `seconds`）。每个动作回同一个样子：第一行前台 App 和这一步做了什么，读得出的字和上次一样时照实说只是字一样（图片、网页里的字读不出来，可能动了），下面一行一个元素 `[号] 类型「字」(x,y)`，最多 60 行，没列出来的合成一行。号和字在动手前对着新读的屏幕再找一次（按字和位置）；找不到、有几个一样的，就不做，带着现在的屏幕说一句。动作之后等屏幕静下来再读：有手机端程序时在手机上等主屏 140 ms 没有界面事件（每次最多 1.5 秒）。打开应用尚未切到目标窗口或仍显示旧页时可多等一次 300 ms，再读一次。普通翻屏会给出系统报告的列表范围，未观察到滚动时不推断已经到头。没有手机端程序时读到两次一样（最多 1.2 秒）。工具说明和返回的句子都在 `src/prompts/phone.*`。读屏、点、滑、按键、开 App、打字（默认直接写进输入框再读回，追加时用输入法在光标处插入，保留原文）、截图都走手机端程序（`src/phone/agent.js`，jar 在 `vendor/`，首次用时推到手机）；它没起来时同样的事走 adb：uiautomator、`input`、输入法（首次使用自动装 ADB Keyboard）、`screencap`。
5. **手机交接**　手明确说使用完毕，才自动回桌面。明确交给你时，页面会留在前台，打开实时画面就能接手。中断、缺少去向或 Home 回执不明时，不再按键并告诉主会话，常驻应用闲置一分钟后按原有规则回副屏。已经按过 Home，之后只观察，收尾不会再按。常驻应用留在主屏期间，副屏提醒可能暂停。
6. **落在哪**：每个工具向 `src/lands.js` 登记一个函数，说这一次调用会落在哪（前台 App、号或字解析到的元素、要开的 App 或链接），一行字。阀门（`src/trunk/gate.js`）只拿工具名、输入和这一行去比钱的名单。
7. **通知**：插件盯着系统的事件日志（`adb logcat -b events notification_enqueue`），每有 App 发通知就立刻读一次通知栏（`dumpsys notification`），另外每 `notifyPollMs` 兜底轮询一次。新出现的通知（启动时已经在栏里的不算；系统包不算；`notifyApps` 可以只挑几个 App）记进审计，最近 20 条 `/phone notifications` 看；可以按 App 静音——`/phone notify mute <包名>` / `wake <包名>`（持久化在 `dsh-phone.json`），`/phone notify` 看每个 App 发过多少条和当前策略。放行的每条新通知（或更新）还交给 `dshPhone.onNotification(fn)` 的监听者（`{ pkg, title, text, postedAt }`）：主干把几秒内的合成一条通知消息送进她的会话（见 [INTERFACES.md](INTERFACES.md)），不想让某个 App 的进来就 `notify mute` 它。
8. **实时画面**：默认只有插件的网页（模拟器不弹自己的窗口；要它也弹出来设 `window: true`）。网页，挂在 **dsh 自己的 web server** 上：`<dsh 地址>/dsh-dot/phone/`——dsh 右侧栏的「手机」标签页就是它：画面跟着屏幕变（页面一帧一帧地要：画完上一帧才要下一帧，所以页面和 dsh 哪边都不会积压；有手机自己的屏幕流时用它，流畅，没有就退回 adb 截图，每几秒一帧），能直接点、滑、按返回/主页、输入文字，登录 App 就在这里做。**它不单独监听端口**：页面、每一帧画面和每一次点击都先过 dsh 的 `connection` 服务（dsh 自己的登录态 + Host/Origin 围栏，转发头一概不认），只有登录了这个 dsh 的人能看能点。想在别的设备上看，把 dsh 本身暴露出去（如 `tailscale serve` dsh 的端口，或 dsh 的远程访问），再把那个地址写进 `publicUrl`，审批提醒里的链接就是 `<publicUrl>/dsh-dot/phone/`。无头跑（服务器）时 `window: false` 只用网页。网页里的文字输入走 `adb shell input text`，只支持 ASCII（账号、验证码够用）；中文由她自己的工具输。
9. **摄像头**：后置摄像头是模拟器的虚拟场景（`hw.camera.back=virtualscene`，前置没有）——一个有电视和书架的 3D 房间。场景里的 `wall` 海报每次开机前被挪到镜头正前方 1.5 米、1 米见方（插件改写模拟器的 `resources/Toren1BD.posters`，原文件存成 `.orig`，`table` 海报不动），所以往海报上放一张图，她打开相机或扫一扫看到的就是它。`dshPhone.showToCamera(png)` 负责放：先按 HOME 回桌面（有 App 开着摄像头时换图不生效），`adb emu virtualscene-image wall` 清空海报，再设成新写的 `resources/dsh-dot-poster-<毫秒>.png`（同一路径或不先清空，模拟器会一直显示这个进程里放的第一张），旧文件删掉。QQ 扫码登录电脑端就靠它（见 [qq.md](qq.md)）。0.10.8 之前开起来的手机要 `/phone restart` 一次海报才会挪过去；更早建的、没有摄像头的 AVD 会被自动补上 `virtualscene`，同样下次开机生效。
11. **表情包在相册里**：她电脑 QQ 那边存的表情包（`~/.dsh/stickers/`，见 qq.md）同步到手机 `/sdcard/Pictures/dot-stickers/<id>.<png|jpg|gif|webp>`（扩展名按文件头判断），推完发 `MEDIA_SCANNER_SCAN_FILE` 广播，相册里就有一个 dot-stickers 相册，任何 App 都能从相册选图发。手机就绪时、表情包有增减时各同步一次（按文件名 + 大小比，已经在的不重推；从收藏里挤掉的在手机上也删掉；文件夹里不是 `<id>.<ext>` 的文件不动）。`/qq stickers` 看同步了几张，`/qq stickers sync` 立刻推一次。

`/phone` 看状态（含存储大小），子命令：`accept [GB]`、`size <GB>`、`retry`、`restart`、`screenshot`、`notifications`、`notify [mute|wake <包名>]`。

### 如何理解输入结果

手机会分别报告输入框回读和回车。应用可能立即消费、格式化或截断输入。普通文本回读不一致时，工具给出当前画面并标明结果未确认，跳过本次请求的回车。输入法追加时核对光标处插入前后的内容，原有文字或页面其他位置的同文无法证明追加成功。密码不回显。按过回车只说明按键动作，是否提交成功还要看应用反馈。

## 配置

| 配置项 | 默认 | 作用 |
|---|---|---|
| `home` | `~/.dsh/phone` | SDK 三件套、系统镜像和 AVD（她的存储）所在；dot 页面设置里的「手机·资源 → 安装位置」。`~` 和 `D:\dsh-phone`、`D:/dsh-phone` 都认。改了重启 dsh 生效，见下面「装到别的盘」 |
| `api` / `tag` / `abi` | `35` / `google_apis` / 跟随宿主 CPU | 系统镜像；Apple silicon 用 `arm64-v8a`，x86 用 `x86_64` |
| `avd` / `device` | `dot` / `pixel_6` | AVD 名和机型 |
| `ramMb` / `dataGb` | `3072` / `16` | 内存、数据分区（`dataGb` 也可用 `/phone accept <GB>` / `/phone size <GB>` 在建手机前设） |
| `port` | `5554` | 控制台端口的起点：被别的模拟器占着就往后找（+2，到 5584）；adb 序列号 `emulator-<端口>` |
| `window` / `DSH_DOT_PHONE_WINDOW=on` | `false` | 另外弹出模拟器自己的窗口（默认不弹，画面在 dsh 里看） |
| `power` | `true` | 电源开关：`false` = 关机，重启 dsh 也保持关着；用 dot 页面顶部的开关或 `/phone on`、`/phone off` 改 |
| `liveView` | `true` | 在 dsh 的 web server 上挂实时画面页（`/dsh-dot/phone/`）；`false` 关闭 |
| `liveStream` | `true` | 实时画面优先用手机端程序的屏幕流（JPEG，只在有人看的时候开）；`false` 只用 adb 截图 |
| `publicUrl` | 无 | 这个 dsh 对外的地址（你自己的暴露方式）；实时画面链接 = `<publicUrl>/dsh-dot/phone/`，写进审批提醒 |
| `gpu` | 空（Windows 用 `swiftshader_indirect`，其他系统 `auto`） | 模拟器 `-gpu`（`auto` / `host` / `software` 等）。`auto` 在 API 35 上可能被强制成 CPU 软件渲染：`~/.dsh/phone/emulator.log` 里有 `forcing software rendering for GLES`。软件渲染下每次截屏都是宿主 CPU 重新合成整屏，持续高频截屏会让虚拟机卡过 15 秒、被模拟器的卡死检测杀掉（日志 `detected a hanging thread 'QEMU2 main loop'`）。Mac 上可改 `"host"` 用显卡，改后重启手机，确认日志里不再有 `forcing software rendering` |
| `keepAppsAlive` / `keepAliveEveryMinutes` | `true` / `10` | 关掉 doze、standby、cached-apps freezer，给所有第三方 App（含她以后装的）后台运行许可，否则 QQ 退后台几分钟就被冻结、收不到消息（真机实测：发出到弹通知差 3.5 分钟） |
| `locale` / `timezone` | `zh-CN` / `Asia/Shanghai` | 手机的语言和时区 |
| `number` | 无 | 她的手机号（注册、登录 App 用）；也可用 `/phone number <号码>` 设 |
| `installers` | 浏览器、文件管理器 | 开机时被允许安装未知应用的包；`[]` 则她得自己去设置里开 |
| `acceptLicense` / `DSH_DOT_PHONE_ACCEPT_LICENSE=yes` | `false` | SDK 许可 |
| `channel` | `stable` | 模拟器通道 |
| `bootTimeoutMs` / `bootSlowMs` / `restartDelayMs` | `600000` / `300000` / `10000` | 开机等待、超过多久算「开机较慢」、崩溃重开间隔 |
| `notifications` | `true` | 盯不盯通知栏 |
| `notifyPollMs` / `notifyApps` / `notifyMuted` | `4000` / `[]` / `[]` | 兜底快照间隔（事件到了会立刻读，`0` = 只靠事件）；只关心哪些包（空 = 所有非系统 App，含以后装的）；静音的包（`/phone notify mute` 也写这里） |
| `resident` / `residentMergeMs` | `[]` / `10000` | 常驻副屏的 App 包名（如 `["my.maya.android"]`）。手机端程序让它们保持前台，屏上新增文字按 App 合并为通知，沿用静音策略。她打开其中一个时挪到主屏，用完或闲置一分钟后挪回。交给用户的任务在主屏前台期间保留。空 = 不建副屏。见 [PHONE-AGENT.md](PHONE-AGENT.md) §8 |
| `DSH_DOT_PHONE=off` | | 整个组件不加载 |

桌面版没有 shell 环境变量时，用 `~/.dsh/dsh-phone.json` 写同名字段。

## 装到别的盘

手机连下载带存储要 20 GB 上下（下载约 2 GB、模拟器和系统约 4 GB、存储默认 16 GB），默认都放在 `~/.dsh/phone`，Windows 上就是 C 盘。C 盘不够时，在 dot 页面的设置里填「手机·资源 → 安装位置」（`phone.home`，例如 `D:\dsh-phone`），重启 dsh。

- **已经装好的手机不会搬过去**：重启后插件在新位置重新下载、新建一部手机，她在旧手机里装的 App 和登录要重来；旧的 `~/.dsh/phone` 留在原处，不要了可以手动删掉。插件不替你搬旧手机；把旧文件夹整个挪过去再用没有测过（AVD 的 `.ini` 里记着旧的绝对路径），不建议。
- 装手机（下载、新建存储）之前插件先看一眼那个盘的剩余空间，明显不够就直接停下，告诉你哪个文件夹、还剩多少、大约要多少、在哪改位置；只是余量紧的不拦（`/phone doctor` 会提醒）。
- 电脑放在哪见 [computer.md](computer.md)「装到别的盘」。

## 装 App 和登录

- **她自己装。** 手机没有应用商店，和一个人拿到新手机一样：她用手机上的浏览器打开官网，下载安装包，点开安装。插件开机时已允许浏览器和文件管理器安装未知应用（`installers`），所以不用进设置。这是故意的——养一个会自己折腾手机的角色，而不是替她把一切装好。`adb install` 当然也能用，但那是你的事，不是她的。
- 注册、登录她的手自己来（见下一节）；你也可以在手机画面（dot 页面的「看画面」）里亲手登录。验证码、人脸、短信验证都由你过。
- **用小号**：各平台条款都不允许自动化，模拟器也可能被检测。登录态在 AVD 里，重启不丢；`~/.dsh/phone/avd/` 整个目录就是这部手机，可以备份。

## 她的手机号和账号

- **手机号**：`/phone number 13800138000`（`/phone number -` 清掉），或 `dsh-dot.json` 里 `phone.number`；命令设的优先，不用重启。设了以后 `account get` 遇到没记过的 App，给的就是这个号。
- **账号**：存在 `~/.dsh/dsh-dot-accounts.json`（0600，原子写入），不进她的记忆——整理记忆本来就不记密码，记了也会丢。
- `account` 工具（她的会话和她的手有——手机向 `src/lands.js` 说它是她的（`registerHers`）、也登记了「落在哪」；别的会话没有；compat 关掉时所有会话都有）：`get <app>` 取登录名和密码，没记过的给她手机号和默认密码去注册；`set <app>` 注册成功或被逼改密码后马上记下；`list` 只列 App 和登录名。
- **默认密码**：第一次用到时随机生成一个（12 位字母数字，不含 0/O/o/1/l/I），存在同一个文件的 `_default`，以后每个 App 都用它，除非 App 逼她换。
- 想看、想改：直接编辑那个文件（JSON）。审计日志（`dsh-phone-audit.jsonl`）只记 `account-get` / `account-set` 和 App 名、登录名，不记密码。
- `/phone` 的状态里有号码和记了几个 App 的账号，不显示密码。

## 平台

| | 可用 | 备注 |
|---|---|---|
| macOS Apple silicon | ✅ | arm64 镜像原生速度；第一次启动系统会问是否允许模拟器用虚拟化 |
| macOS Intel | ✅ | x86_64 镜像，依赖 Hypervisor.framework |
| Linux x86_64 | ✅ | 需要 KVM（`/dev/kvm` 可写）；默认就是无头 |
| Linux arm64 | ❌ | Google 不发 Linux arm64 模拟器 |
| Windows x64 | ✅ | 需要 WHPX 或 Hyper-V；解压用 PowerShell |
| 另一台 Linux 虚拟机里 | ❌ | 嵌套虚拟化。手机和电脑是两台设备，不是一台装另一台 |

## 已知限制

- App 开在前台时不会发通知（QQ 的聊天窗口开着就收不到那个人的消息通知）。

- 第一次下载约 2 GB，取决于到 `dl.google.com` 的速度。
- 没有 Play 商店和 Google 服务；需要 GMS 的 App 不能用。
- 模拟器检测：部分 App 会限制功能或拒绝登录。退路是一台真安卓机接 adb——`ANDROID_SERIAL` 换成真机序列号即可，组件其余不变（待做：`serial` 配置项）。
- 多台手机未做。
- 数据分区建好后不能扩大（改 `config.ini` 的 `disk.dataPartition.size` 不生效，实测）；满了只能清 App 数据、卸 App，或清空重建。

## 模拟器挂了

接管的模拟器（上次 dsh 留下的）不是我们的子进程，QEMU 卡死崩溃（11-03：所有 QEMU 线程 15 秒无响应后 crash）时没有退出事件。所以就绪后每 `aliveEveryMs`（15 s）问一次 `adb get-state`，连续 3 次没回应就记 `emulator-gone`、状态转 error、停通知监听，`restartDelayMs` 后像退出一样重开。
