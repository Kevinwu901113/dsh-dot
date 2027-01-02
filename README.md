<div align="center">

# ◎ dsh-dot

**让你的 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 成为 dot · 一个有人设、有记忆的角色**

装上之后，和你说话的不再是一个 agent，是她。<br>
她记得你，有自己的 QQ、手机和电脑。

[![npm](https://img.shields.io/npm/v/dsh-dot-life?style=flat-square&color=4f46e5&label=npm)](https://www.npmjs.com/package/dsh-dot-life)
[![license](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](LICENSE)
[![dsh](https://img.shields.io/badge/dsh-%E2%89%A5%200.2.2-111827?style=flat-square)](https://github.com/deepseek-ai/deepseek-harness)
[![node](https://img.shields.io/badge/node-%E2%89%A5%2022-339933?style=flat-square&logo=node.js&logoColor=white)](package.json)
[![stars](https://img.shields.io/github/stars/Kevinwu901113/dsh-dot?style=flat-square&color=f59e0b)](https://github.com/Kevinwu901113/dsh-dot/stargazers)

[![DSH Market](https://raw.githubusercontent.com/2BingLing/dsh-market/master/assets/readme/badge-listed-zh.svg)](https://dsh.market/)
[![Awesome DSH Plugin](https://awesome-dsh-plugin.com/badge.svg)](https://awesome-dsh-plugin.com)

**简体中文** · [English](README.en.md)

[她不一样在哪](#-她不一样在哪) · [她有什么](#-她有什么) · [快速开始](#-快速开始) · [常见问题](#-常见问题) · [怎么运作](#-怎么运作) · [用法手册](docs/USAGE.md) · [设置](docs/SETTINGS.md)

<img src="docs/demo.gif" alt="dsh-dot demo" width="820">

</div>

> [!TIP]
> 最快的装法：在 dsh 的「设置 → 插件市场」里搜 `dsh-dot` 点安装，重启后点左侧栏的 **「dot 设置」** 一步步走完。其他装法见[快速开始](#-快速开始)。

---

> **Dot 1.5.0 支持直接行动。** 在「dot 设置 → 设置」打开 `dot.direct`，完全退出并重启 DSH。木槿可以直接操作手机、电脑和 QQ。你可以在她工作时插话。她能在长命令结束前利用已返回的输出，也可以等结果齐了再回复。下文介绍默认的兼容模式。[直接行动的用法、边界与回退](docs/DIRECT.md)

## ✨ 她不一样在哪

- **🎭 她就是一条会话**：你写的人设卡原样就是她的系统提示词，dsh 自带的 agent 开场白、运行时上下文都不给她。她只通过 `send` 说话（一次一到三条）；她在会话里写的别的字谁也看不到。
- **📝 她自己记**。默认的 [main 记忆盒子](docs/memory-main.md) 会整理经历。她说过的取舍可以留在摘记里，逐渐稳定的习惯和看法可以写进长期笔记。简易记忆仍用 `~/dot/her/记忆.md`。
- **🤲 她的手**。她通过 dsh 的子代理操作自己的手机和电脑、查资料。你交代的事有明确要求时照要求办，她自己探索时可以看着眼前的东西改主意。默认 main 会把她给自己记下的看法和习惯（`self`）带给每只手。几件事可以同时办，结果回到同一条会话。
- **🔒 一个阀门：不花钱**：她和手的每一次调用之前都过同一道检查：付款链接、钱的 App 和网站、付款按钮上的字，碰到就不做，理由给她看。
- **⏰ 她自己的时间**。她能给自己定提醒。QQ 在线时，你们都安静一阵后，她偶尔会收到一条系统提示，能看到你们各自上次说话的时间。她可以主动找你、做自己的事，也可以什么都不做。

## 🧰 她有什么

<table>
<tr>
<td width="33%" valign="top">

### 📱 一部手机
插件自己下载、建好一台 Android 模拟器，不需要 Java 或 Android Studio，画面在 dsh 里看。App 她的手自己装，登录态一直保留。

</td>
<td width="33%" valign="top">

### 🖥️ 一台电脑
一台自带的小虚拟机（不需要 Docker）：命令行、浏览器、桌面、实时画面。手的命令都在虚拟机里跑，碰不到你的机器。

</td>
<td width="33%" valign="top">

### 💬 一个 QQ 号
QQ 跑在她的电脑里，和手机上是同一个号。同一处连着来的消息，安静 2 秒（最多 8 秒）合成一条送进她的会话；她用 `send` 回，能发图和表情包。群里什么时候叫醒她可以选；群里只按 QQ 号认你，别人把名字改成你的也冒充不了。

</td>
</tr>
</table>

设了 `dot.ask` 时，她碰到不懂的梗、词、知识可以去问一个外面的模型（比如 Antigravity CLI 里的 Gemini，在你这台电脑上起命令问）：发出去的只有她自己写的问题，回答原样给她、注明没核实（[怎么开](docs/USAGE.md#问外面的模型)）。

手机和电脑各有电源开关（`/phone off`、`/computer off`，或 dot 设置页顶部），关了重启 dsh 也保持关着。

## 🚀 快速开始

### 你要哪种用法？

| 你想要 | 怎么做 |
|---|---|
| **完整的她**：人设、记忆、手机、电脑、QQ | 照下面装，然后在「dot 设置」里一步步点完 |
| **只要一部手机和一台电脑**，不要角色 | 装好后在插件页关掉 dot / qq 两个组件，工具还是 `phone_*` / `browser_*` 和 `bash` |
| **已经在用 [qq-bridge](https://github.com/Derpyu520/qq-bridge)** | 直接装，不用配，插件会自动和它分开，见 [docs/qq-bridge.md](docs/qq-bridge.md) |

### 安装

**升级到 1.5.0** 时，沿用原来的安装方式，完全退出并重启 DSH。用 `/dot status` 核对版本。已有配置、设备和记忆可以继续用。直接行动建议搭配 DSH 0.4.0-rc.1。

使用 DSH 0.4 Alpha 1 或 Alpha 2 时，兼容模式可在常规自动压缩后保留近期原文。与她聊过后用 `/dot doctor` 检查实际设置。[自定义预设、用量和夜间整理的注意事项](docs/USAGE.md#从旧版本升级)

使用 DSH 0.3 时，请将 Dot 更新到 1.2.1 或更高版本，再重启 DSH。仍在使用 0.26 的用户可通过 `dsh-dot-life@legacy` 获取[同系列维护版](https://github.com/Kevinwu901113/dsh-dot/tree/v0.26.8)。

需要 dsh ≥ 0.2.2（1.1 是在 0.2.2-rc.5 上验证的），以及硬件虚拟化（Apple silicon / Intel Mac；Linux 需 KVM；Windows 需 WHPX）。

从 0.26 升到 1.x 要注意什么、想留在旧版怎么装，见[用法手册](docs/USAGE.md#从旧版本升级)的「从旧版本升级」。

**从 [DSH Market](https://dsh.market/) 装（推荐）**：装好插件市场后，在「设置 → 插件市场」里搜 `dsh-dot` 点安装。

```bash
dsh plugin --profile web add dshmarket
```

**用命令行装**：先退出 dsh 桌面版。

<details open>
<summary><b>macOS</b></summary>

```bash
"/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh" plugin --profile desktop add \
  dsh-dot-life
open -a "DeepSeek Harness"
```
</details>

<details>
<summary><b>Windows（PowerShell）</b></summary>

```powershell
& "$env:LOCALAPPDATA\Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd" plugin --profile desktop add `
  dsh-dot-life
```
</details>

<details>
<summary><b>Web 版 / 从源码</b></summary>

```bash
dsh plugin --profile web add dsh-dot-life
dsh plugin --profile desktop add github:Kevinwu901113/dsh-dot   # 源码
```
</details>

### 第一次设置

重新打开 dsh，点左侧栏的 **「dot 设置」**，照着一步步点完：检查这台电脑 → 选组件 → 手机 → 电脑 → QQ。设置、体检（能修的一键修）、导出诊断包也都在这一页。

<details>
<summary><b>每一步具体做什么</b></summary>

1. **人设**：她读的是 `~/dot/persona.md` 这张人设卡，你自己写；它原样放进她的系统提示词。
2. **手机**：接受 Android SDK 许可后，插件下载模拟器和系统镜像（约 2 GB，常见 10–30 分钟），装完自动开机。装的时候照常聊天，她不会等。存储大小只能在建好之前设。
3. **装 App、登录**。在手机画面里像真手机一样操作，或者让她自己装。每次用 `account` 列出、查看或修改本机账号记录，DSH 都需要你单次批准。查看可能将登录名和备注交给当前模型。拒绝后，同一轮不会再弹出相同申请。
4. **QQ**：她用手机摄像头扫码登录电脑上的 QQ，详见 [docs/qq.md](docs/qq.md)。
5. **电脑**：默认装上并启动；不要就设 `DSH_DOT_COMPUTER=off`。在外面用手机看实时画面见 [docs/computer.md](docs/computer.md)。

喜欢敲命令的话，等价的是：

```text
/phone doctor               # 体检：虚拟化、磁盘、内存、端口、下载源；能一键修的给 /phone doctor fix <id>
/phone accept               # 接受 Android SDK 许可，手机开始自己装（/phone accept 32 给 32 GB 存储）
/qq install → /qq account <小号> → /qq start → /qq qr
```

</details>

所有个人设置都在一个文件 `~/.dsh/dsh-dot.json`，「dot 设置」页改的就是它，升级插件不会覆盖。每一项的说明在 [docs/SETTINGS.md](docs/SETTINGS.md)。懒得自己改，也可以直接对 dsh 说「按 docs/SETTINGS.md 把 dsh-dot 的手机存储改成 32 GB」。

## ❓ 常见问题

<details>
<summary><b>我的电脑跑得动吗？</b></summary>

需要能开硬件虚拟化。手机默认 3 GB 内存、16 GB 存储（第一次下载约 2 GB）；电脑虚拟机内存上限 4 GB、空闲时约 0.5 GB，磁盘约 10 GB。两样都开，大约留出 8 GB 内存和 30 GB 磁盘。只用其中一样，就把另一样关掉。

</details>

<details>
<summary><b>C 盘不够，能装到别的盘吗？</b></summary>

能（0.26.7 起）。在 dot 页面的设置里填两处，重启 dsh：

- **手机**：「手机·资源 → 安装位置」（`phone.home`，例如 `D:\dsh-phone`）。SDK、系统镜像和她手机的存储都放到那里；默认在 `~/.dsh/phone`。
- **电脑**：「电脑 → 数据位置」（`computer.home`，例如 `D:\dsh-computer`）。microsandbox 的镜像和她电脑的磁盘放到那里；默认是 microsandbox 自己的 `~/.microsandbox`（或环境变量 `MSB_HOME`）。用 Docker 后端时不归它管，位置在 Docker Desktop 的设置里。

已经装好的手机、电脑**不会自动搬过去**：改了以后在新位置重新下载、新建一部（装过的 App、登录要重来），旧文件夹留在原处，不要了手动删掉。和电脑共享的文件夹（默认 `~/dsh-computer/workspace`）用 `computer.mounts` 换地方。装之前插件会先看那个盘够不够，明显不够就直接说清楚停下。详见 [docs/phone.md](docs/phone.md#装到别的盘)、[docs/computer.md](docs/computer.md#装到别的盘)。

</details>

<details>
<summary><b>会被封号吗？</b></summary>

有可能。各平台的条款都不允许自动化操作，**请给她用小号**，QQ 也一样。

</details>

<details>
<summary><b>她会不会乱动我的东西？</b></summary>

手的命令在她自己的虚拟机和模拟器里跑，碰不到你的电脑，你共享给她的文件夹除外；她自己的文件只能在 `~/dot/her` 里读写。她和手的每一次调用之前有一道阀门：碰到钱（付款链接、钱的 App 和网站、付款按钮）就不做。你自己在 dsh 里用她的电脑时，危险的命令和碰钱的浏览器操作会先问你。每一步都有审计记录。

</details>

<details>
<summary><b>怎么改她说的话、她的提示词？</b></summary>

人设直接改 `~/dot/persona.md`。插件给她的每段提示词也都能改：在插件目录里跑 `npm run prompts`，打开它给的本机网址就能编辑，保存到 `~/dot/prompts/`，覆盖内置版本。

</details>

## 🧩 怎么运作

dsh 负责跑对话、调工具；dsh-dot 决定**这段对话里的人是谁**。她的对话只有插件为她开的那一条：你在 dot 的文件夹里手动新建的会话只是普通的 dsh 会话，不是她。

```mermaid
flowchart LR
    you(["👤 你<br/>QQ"])
    her["她的会话<br/>人设卡 · 记忆"]
    hands["她的手<br/>dsh 的子代理"]
    phone["📱 手机"]
    computer["🖥️ 电脑"]

    you -->|消息，合成一条| her
    her -->|send| you
    her -->|hand| hands
    hands --> phone & computer
    hands -->|办完回一条消息| her
```

- **进**：QQ 消息、到点的提醒、手的结果、你在 dsh 界面里直接打的字，都排成同一种信封进她的会话。
- **出**：只有 `send`。
- **手**：每件事一个子代理，只拿手机、电脑、查资料的工具，不带人设。

接口和细节见 [docs/INTERFACES.md](docs/INTERFACES.md)，用法见 [docs/USAGE.md](docs/USAGE.md)。

## 💡 设计原则

- **她是主体**：先有人设和记忆，再有设备。能干活是附带的。
- **能由代码判断的，不交给模型**：碰不碰钱、发没发出去，都是代码看、代码说。
- **工具说真话**：每次调用的结果照实说发生了什么，原因由她自己找。
- **最好的代码是不写代码**：手机用 Google 官方模拟器 + Handsets 改的手机端程序，电脑用 microsandbox，手用 dsh 自带的子代理，定时用 dsh 自带的。
- **可审计**：每一次工具调用都有记录。

## 🙏 致谢

[HDS-Interlude](https://github.com/REcklessNOLOve117/HDS-Interlude) · [Handsets](https://github.com/elliotgao2/handsets) · [microsandbox](https://github.com/zerocore-ai/microsandbox) · [NapCatQQ](https://github.com/NapNeko/NapCatQQ) · [SnowLuma](https://github.com/SnowLuma/SnowLuma) · [dsh-im](https://github.com/xmanrui/dsh-im) · [Moltbook](https://www.moltbook.com/heartbeat.md) · [chat-memory-benchmark](https://github.com/Ornn8/chat-memory-benchmark)

## 📄 许可证

[MIT](LICENSE)。0.3 到 0.22 的版本以 AGPL-3.0-only 发布（当时幕间用了 HDS-Interlude 的提示词译文），那些版本仍按 AGPL；0.23 起幕间提示词全部重写，不含 HDS-Interlude 的代码或文字，整包按 MIT 发布。

<div align="center">

---

如果她让你会心一笑，点个 ⭐ 吧

[![Star History Chart](https://api.star-history.com/svg?repos=Kevinwu901113/dsh-dot&type=Date)](https://star-history.com/#Kevinwu901113/dsh-dot&Date)

</div>
