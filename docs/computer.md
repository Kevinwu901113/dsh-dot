# dsh-dot/computer（原 dsh-computer）

> Since dsh-dot v0.3 the computer is a component of [dsh-dot](../README.md) rather than a separate plugin: install `dsh-dot-life` (npm) or `github:Kevinwu901113/dsh-dot` (source). Everything below still applies; component names are `dsh-dot-life/computer`, `/subprocess`, `/gate`.

**English** | [中文](#中文说明)

Give [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (dsh) its own computer: a persistent Linux microVM with a browser, a live desktop view, and approval gates. No Docker required.

![dsh-computer demo](demo.gif)

*The agent runs commands and opens a page inside its own VM; the Computer panel in dsh shows its desktop live. (Recorded with a scripted model.)*

- **Every agent command runs in the VM**, never on your machine. Only the folders in `mounts` are shared into the VM, at the same path (none set: the folder dsh starts in when it can be shared, else `~/dsh-computer/workspace`); `autoShare: true` brings back sharing each session's workspace on first use.
- **Its own browser** (`mcp__dot-vm__browser_*` tools), with logins that persist across restarts.
- **Live view inside dsh**: a monitor button in the session header opens a Computer tab in the right sidebar. Watch, click, type, or take over for a QR login or CAPTCHA.
- **Audit log**: every command, VM tool call, approval and folder change is appended to `~/.dsh/dsh-computer-audit.jsonl`.
- **Phone-friendly live view**: the desktop is served on dsh's own web server behind dsh's login (`/dsh-dot/computer/`); the VM gateway port is keyed (`SANDBOX_API_KEY`, generated per machine). Expose dsh itself (e.g. `tailscale serve`), set `publicUrl`, and approval messages — including IM approval cards — link to it.
- **Approval gates by territory**, with a link to the live view: the VM is the agent's own machine, so using it runs (scripts, `python -c`, cron, services, `rm -rf` in its own folders); leaving it or fetching code to run (`curl | sh`, `ssh`/`scp`, `git push`), wrecking the disk (`dd`, `mkfs`, `shred`), `sudo`, protected locations, destructive commands (`rm`, `mv`, `truncate`, `chmod`/`chown`, `>`) on a folder shared with your machine or on the agent's whole home, and payment/login/delete clicks ask.
- **Always there**: the VM keeps running after dsh quits and dsh reconnects to the same machine on next start.
- **Lightweight**: a bundled [microsandbox](https://github.com/microsandbox/microsandbox) microVM (Hypervisor.framework on Apple silicon, WHP on Windows, KVM on Linux); Intel Macs fall back to Docker.

### Install (dsh desktop, macOS)

```bash
osascript -e 'quit app "DeepSeek Harness"'
"/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh" \
  plugin --profile desktop add dsh-dot-life
open -a "DeepSeek Harness"
```

The first start pulls the VM image (a few GB); agent commands queue until it is ready. Choose the **Computer** permission preset under the input box.

Status: v0.5.0, verified on dsh desktop 0.2.0-rc.2 (macOS, Apple silicon). Want a Dots-style always-on agent on top of this (IM, schedules, budget caps)? See **[dsh-dot](https://github.com/Kevinwu901113/dsh-dot)**. Design notes and roadmap: [COMPUTER-DESIGN.md](COMPUTER-DESIGN.md) (Chinese).

---

<a id="中文说明"></a>

## 中文说明

给 DeepSeek Harness（dsh）一台自己的电脑：一台常驻的 Linux 微型虚拟机，带浏览器、实时桌面画面和审批闸门。不需要装 Docker。

- agent 的 bash 命令在虚拟机里执行，不碰你的系统。
- agent 的浏览器（`mcp__dot-vm__browser_*` 工具）在虚拟机里，登录态长期保留。
- 你随时可以打开实时画面观看或接手操作（扫码、验证码）。
- 虚拟机的每个工具都有分类，审批信息附实时画面链接：只读工具（截图、取文本、看目录）不问；shell（dsh 的 `bash`、虚拟机的 `sandbox_execute_bash` / `sandbox_execute_code`）**按地盘判**：虚拟机是她自己的电脑，在里面正常用电脑的都不问（`python -c`、`node -e`、`eval`、`nohup`、`chmod +x`、`crontab`、`systemctl`、在她自己目录里 `rm -rf`）；问的是离开这台机器或拿远程代码来跑（`curl | sh`、`curl | python`、`base64 -d | sh`、`ssh`、`scp`、`git push`）、毁盘（`dd if=`、`mkfs`、`shred`/`wipe`、`> /dev/sd*`）、`sudo`，以及对**和你的电脑共享的文件夹**的破坏性操作——`rm`、`mv`、`truncate`、`chmod`/`chown`、`find -delete`、`>` 覆盖写（`>>` 追加不算），按当时真实的共享路径判（换绑后新加的文件夹立刻算），跟着 `cd` 走；dsh 的 `bash` 在会话文件夹里跑（就是共享的那个），所以相对路径也算你的文件；一下删掉她整个家目录（`rm -rf ~`）或 `/` 也问。她虚拟机里的东西不是一次性的（装的软件、QQ 和浏览器登录态都在磁盘上，删了要重新装、重新登录），但那是她自己的，删坏了是她的事；你的文件不一样。文件工具（`sandbox_file_operations`、`sandbox_str_replace_editor`）删除/移动问，普通读写不问；浏览器动作按页面内容判（支付、登录、删除等问）；`browser_evaluate`（在登录态页面里跑任意 JS）和 `browser_gui_execute_action`（绕过浏览器工具的桌面级输入）**总是问**——例外只有只读页面的脚本：属性按名字（或数字下标）取、只调用读 DOM 和整理文本的方法（`querySelectorAll`、`map`、`trim`、`JSON.stringify` 这一类），拼出来的名字（`window['fe'+'tch']`）、计算属性、`location` 的方法、调用结果再调用都算不上只读；单纯指针动作的 `browser_gui_execute_action` 按普通浏览器动作判；任何工具的参数里出现受保护位置（`~/.ssh`、浏览器 profile/Cookies、`.aws`、`.env`、`/etc/shadow`、NapCat 配置等）**总是问**；镜像以后新增的、这里没见过的工具按浏览器动作对待并记一条审计。
- 虚拟机的 MCP 服务默认在一个常驻 shell 里跑 `sandbox_execute_bash`，前面一条命令把它占住时，后面所有没带 `new_session` 的调用都要排满 60 秒拿到 504（连 `pwd` 也是）。遇到这种 504：只读的命令（`ls`、`cat`、`grep`、`pwd`…，判法同本机的只读清单）自动带 `new_session: true` 再发一次；其他命令不重发（旧 shell 空出来以后它可能还会跑），错误后面附一句说明。审计里每次记 `shell-stuck`，shell 命令整条记下（最多 4000 字），并记耗时 `ms`。
- dot 的手在这台电脑上做事时，不走上面的审批，改走和手机一样的四档闸门（`src/dot/gates.js` 的 `classifyComputer`）：上面这些规则找到的风险加上浏览器当前页面（地址、标题）来判。钱的站点不做；收银台、人机验证、扫码登录、实名这类页面上的操作只能他本人来；离开这台机器、碰受保护位置、删改共享文件夹、在网页里跑脚本，按「种类 + 对象」（如 `push:origin`、`shared-delete:<路径>`）问他，他在对话里同意了才做；其余是她自己的事。
- 只共享 `mounts` 里列的文件夹，路径不变（没列：dsh 启动所在的文件夹能共享就共享它，否则 `~/dsh-computer/workspace`）。`autoShare: true` 时才按会话的工作区自动共享。
- dsh 退出后虚拟机继续运行；下次启动自动连回同一台。

当前版本 0.5.0，在 dsh 桌面版 0.2.0-rc.2（macOS，Apple 芯片）上验证通过。

## 一、要求

| 项目 | 要求 |
|---|---|
| 系统 | macOS（Apple 芯片）、Linux（有 `/dev/kvm`）、Windows（开启 Hypervisor Platform）。Intel Mac 自动改用 Docker |
| 内存 | 虚拟机默认 4GB 上限，空闲约 0.5GB |
| 磁盘 | 约 10GB 空闲（虚拟机镜像）；放在哪见「装到别的盘」 |
| 网络 | 首次启动要下载镜像（默认从国内镜像 `enterprise-public-cn-beijing.cr.volces.com` 拉；`image` 可改回源头 `ghcr.io`）；插件会自动使用系统代理 |

虚拟机由 [microsandbox](https://github.com/microsandbox/microsandbox) 运行（libkrun 微型虚拟机，macOS 用 Hypervisor.framework）。它随插件的 npm 依赖一起安装，不需要单独安装。

## 二、安装

### dsh 桌面版（macOS）

桌面版使用名为 `desktop` 的配置，要用 App 自带的 dsh 命令安装：

```bash
osascript -e 'quit app "DeepSeek Harness"'      # 先退出桌面版
"/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh" \
  plugin --profile desktop add dsh-dot-life
open -a "DeepSeek Harness"
```

重新打开后，在输入框下方的权限选择里会出现 **Computer** 预设。

### 命令行版

```bash
npm i -g @deepseek-ai/dsh@0.2.0-rc.2
dsh plugin --profile web add dsh-dot-life
cd ~/某个项目 && dsh web
```

### 第一次启动

插件会自动下载镜像（几 GB）并创建虚拟机，这期间 agent 的命令排队等待，不会报错。完成后日志出现：

```
computer ready — live view: http://127.0.0.1:<dsh 端口>/dsh-dot/computer/vnc/index.html?autoconnect=true&resize=scale&…
```

## 三、共享文件夹

- 默认（`autoShare: false`）只共享 `mounts` 里列的文件夹；没列时是 dsh 启动所在的文件夹（能共享时；桌面版不能，用 `~/dsh-computer/workspace`）。以前自动共享进去、现在不在这份清单上的，下次开机时撤掉（按 `~/.dsh/dsh-computer-state.json` 的记录对账，不要删它）。
- `autoShare: true` 时，在某个工作区新建会话并执行命令，插件自动把这个工作区共享进虚拟机，路径和本机一致。比如 `/Users/你/Documents/项目` 在虚拟机里也是这个路径。
- 共享新文件夹需要重建虚拟机：停机 → 磁盘快照 → 带新文件夹恢复，大约 20 秒。期间的命令自动排队，虚拟机里的文件、安装的软件和浏览器登录态都保留。
- **`autoShare` 也不会共享**：家目录本身、隐藏目录（如 `~/.dsh`、`~/.ssh`）、`~/Library`、`~/Applications`，以及家目录以外的位置。在这些位置启动时，命令在虚拟机的 `/home/gem` 里执行，并共享 `~/dsh-computer/workspace`。
- 想固定共享某些文件夹，在设置里写 `mounts`（见第五节）。显式写出的文件夹不受上面的限制。

## 四、观看与接管

**在 dsh 界面里**：会话顶部右侧有一个显示器按钮，点一下就在右侧栏打开"虚拟机"标签页，可以直接点击和输入；再点一下收起。也可以在右侧栏的"+"引导页里选"虚拟机"。虚拟机还没就绪时，标签页会显示等待状态并自动重试。

**在浏览器里**：打开 dsh 的地址加 `/dsh-dot/computer/`（日志 `computer ready — live view:` 一行有完整链接）。它挂在 dsh 自己的 web server 上，每个请求先过 dsh 的登录态（和手机实时画面、dot 面板同一道门），然后由插件带着网关密钥转给虚拟机。VNC 的 WebSocket 也经同一中继：入口页在通过登录态后发一张 120 秒、一次性的连接票（桌面版的界面走的是 app 内部桥，WebSocket 带不上登录 cookie，所以用票），WebSocket 凭票或凭登录态进入。票绑定领票时的客户端地址，换个地址拿着同一张票进不来；入口页和 noVNC 页面带 `cache-control: no-store`、`referrer-policy: no-referrer`，票不会经缓存或 Referer 泄露。看到的就是 agent 的电脑桌面，可以直接点击、输入。

**在手机上（不在电脑旁时）**：暴露 **dsh 本身**，而不是虚拟机端口。推荐用 [Tailscale](https://tailscale.com)：

```bash
tailscale serve --bg --https=443 http://127.0.0.1:<dsh 端口>   # 只在你的 tailnet 内可见
```

然后把得到的地址（如 `https://my-mac.tailnet-xxxx.ts.net`）写进设置文件的 `publicUrl`（或 `DSH_COMPUTER_PUBLIC_URL`）。之后审批消息（包括转发到 IM 的审批卡片）里的实时画面链接会用这个地址，在手机上点开、用 dsh 的登录态登录，就能看和接管。

### 网关密钥

虚拟机镜像（AIO sandbox）的网关在本机的 `127.0.0.1:18080` 上同时提供 shell、文件、浏览器 CDP、MCP、noVNC 和网页终端；镜像默认不设密钥时这些全部开放给本机任何进程。插件在第一次启动时生成一把密钥，存在 `~/.dsh/dsh-computer.key`（仅属主可读），创建虚拟机和每次启动镜像服务时作为 `SANDBOX_API_KEY` 交给镜像；插件内部所有调用方（就绪探测、`mcp__dot-vm__*` 的 MCP 客户端、实时画面中继、QQ 桥接）都带着这把钥匙，别的程序没有。已存在的虚拟机会在下次启动时自动补上密钥（microsandbox 重启镜像服务，Docker 重建容器、保留家目录卷）；如果重启后网关仍然不要密钥就放行、或者端口转发关不掉，电脑组件**不会进入就绪**：状态是 `unsafe`，浏览器工具（`mcp__dot-vm__*`）不挂载、实时桌面不可用、她的 QQ 不连（只剩 shell），dot 面板亮红色的「电脑网关」，日志里有 error——那是镜像版本不认 `SANDBOX_API_KEY`，请升级镜像或换 `image`。

想和别的工具共用一把钥匙，在设置文件里写 `apiKey`。

镜像的 nginx 还有一个按 `Host: <端口>-x` 转发到 VM 内任意回环端口的 server（浏览器的 CDP 9222 也在内），它不检查密钥；插件在每次服务启动后把它改成 404 并 reload（`portRelayOpen` 状态为 true 表示没改成）。她的 QQ（NapCat）改走网关的认证路径（内部路由 server 会 include `/opt/gem/nginx/*.conf`，插件把自己的 location 放在那里），不再需要它。

## 五、配置

桌面版拿不到终端环境变量（只能用 `launchctl setenv` 设置），推荐写设置文件 `~/.dsh/dsh-computer.json`，改完重启 dsh：

```json
{
  "mounts": ["/Users/你/Projects/a", "/Users/你/Projects/b"],
  "memory": "6G",
  "cpus": 4
}
```

| 设置项 / 环境变量 | 默认值 | 作用 |
|---|---|---|
| `mounts` / `DSH_COMPUTER_MOUNTS` | `[]`（见第三节） | 固定共享的文件夹；环境变量用 `:` 分隔（Windows 用 `;`） |
| `autoShare` | `false` | `true`：命令在哪个工作区跑就把它共享进虚拟机（以前的默认）；`false`：只共享 `mounts` |
| `memory` / `cpus` | `4G` / `2` | 虚拟机资源上限 |
| `rootDisk` | `16G` | 她的磁盘（可写根层）。msb 默认约 4 GB，镜像自己占 3 GB，装了 QQ 就满（`/qq log` 里 `no space left on device`）。**只在新建虚拟机时生效**：已有的虚拟机不能扩，要换大盘得删掉重建（装过的东西和 QQ 登录会丢；0.11.3 之前建的都是 4 GB） |
| `publicUrl` / `DSH_COMPUTER_PUBLIC_URL` | 空 | 你暴露出去的 **dsh 本身**的地址（见第四节），实时画面链接用它，用于审批消息和状态接口；不是虚拟机端口 |
| `apiKey` | 自动生成 | 虚拟机网关密钥（`SANDBOX_API_KEY`）；空则用 `~/.dsh/dsh-computer.key` 里自动生成的那把 |
| `mcp` | `true` | 由本组件挂载虚拟机的 `mcp__dot-vm__*` 工具（MCP 客户端带网关密钥）；不要再在 `cordis.patch.yml` 里单独配 dsh-mcp-client 指向 `/mcp` |
| `DSH_COMPUTER_PORT` | `18080` | 虚拟机网关在本机的端口（仅监听 127.0.0.1，需要密钥）；只能用环境变量设置 |
| `image` / `DSH_COMPUTER_IMAGE` | `enterprise-public-cn-beijing.cr.volces.com/vefaas-public/all-in-one-sandbox:latest` | 虚拟机镜像（v0.21.1 起默认用作者官方的国内镜像，与源头 `ghcr.io/agent-infra/sandbox:latest` 同一镜像；海外可改回 ghcr） |
| `backend` / `DSH_COMPUTER_BACKEND` | `auto` | `microsandbox` 或 `docker` |
| `home` | 空 | 只管 microsandbox：它放镜像、虚拟机磁盘和快照的文件夹（dot 页面设置里的「电脑 → 数据位置」）。空 = microsandbox 自己的默认：环境变量 `MSB_HOME`，没有就是 `~/.microsandbox`。填了以后插件起的每个 `msb` 都带 `MSB_HOME=<这个文件夹>`（不存在会建）；`~`、`D:\dsh-computer`、`D:/dsh-computer`、带空格的路径都认。改了重启 dsh 生效，见下面「装到别的盘」 |
| `DSH_COMPUTER_GATE` | `risky` | `off` 不拦截；`risky` 按上面的分类拦；`browser` 另外每个浏览器动作都审批。分类表（`readOnlyTools`、`alwaysAskTools`、`fileTools`、`protectedPaths`、`shellPatterns`、`vmHome`…）可在 `dot-gate` 的 config 里覆盖 |
| `DSH_COMPUTER_PRESET` | `computer` | `computer-auto` 关闭审批，只建议在虚拟机里没有重要登录态时用 |

### 装到别的盘

电脑第一次启动要下载几 GB 的镜像，再建一块 `rootDisk`（默认 16G，随用随长）的磁盘。用 microsandbox 后端时这些都在 microsandbox 自己的文件夹里（默认 `~/.microsandbox`，Windows 上就是 C 盘）。C 盘不够时，在 dot 页面的设置里填「电脑 → 数据位置」（`computer.home`，例如 `D:\dsh-computer`），重启 dsh。

- **已经建好的电脑不会搬过去**：重启后在新位置重新下载镜像、新建电脑，里面装过的东西和 QQ 登录要重来；旧的 `~/.microsandbox` 留在原处，不要了可以手动删掉（里面若还有别的程序用 microsandbox 建的东西，先看清楚）。
- **Docker 后端（Intel Mac，或 `backend: docker`）不归这个设置管**：镜像和容器在 Docker Desktop 设置的位置（Settings → Resources → Disk image location）。
- 下载镜像、建电脑之前插件先看一眼那个盘的剩余空间，明显不够就直接停下，告诉你哪个文件夹、还剩多少、大约要多少、在哪改位置；只是余量紧的不拦（`/phone doctor` 会提醒）。
- 和你的电脑共享的文件夹（没设 `mounts` 时是 `~/dsh-computer/workspace`）不在这里面，它用 `mounts` 换地方。
- 手机放在哪见 [phone.md](phone.md)「装到别的盘」。

## 六、维护

插件自带的 msb 命令在 dsh 配置目录里（桌面版如下）：

```bash
MSB=~/.dsh/profiles/desktop/node_modules/@superradcompany/microsandbox-darwin-arm64/bin/msb
$MSB list                         # 虚拟机状态
$MSB exec -u gem dsh-computer -- bash   # 进入虚拟机
$MSB stop dsh-computer            # 停机（下次 dsh 启动自动唤醒）
$MSB rm -f dsh-computer           # 删除虚拟机；若有快照，下次启动从最近的快照恢复
$MSB snapshot list --group dsh-computer
```

每次共享新文件夹都会留下一个磁盘快照（`~/.microsandbox/snapshots/dsh-computer/`；设了 `home` 就在 `<home>/snapshots/dsh-computer/`）。自己在终端里跑 `$MSB` 时，设了 `home` 要先 `export MSB_HOME=<home>`（Windows：`$env:MSB_HOME="D:\dsh-computer"`），不然看到的是默认位置里的那套。快照是链式的，后一个依赖前一个，不能单独删除；每次增加约 15–20MB。虚拟机被误删时，插件下次启动会从最新快照恢复。要回收空间只能整体重置：`$MSB rm -f dsh-computer` 后删除整个快照目录，虚拟机里的状态会一起清空。

## 七、出问题时

插件把每次虚拟机操作写进 `~/.dsh/dsh-computer.log`。把最后 50 行发出来即可：

```bash
tail -n 50 ~/.dsh/dsh-computer.log
```

| 现象 | 处理 |
|---|---|
| 日志里有“本机虚拟化不可用” | Windows：管理员执行 `Enable-WindowsOptionalFeature -Online -FeatureName HypervisorPlatform -All` 和 `bcdedit /set "{current}" hypervisorlaunchtype auto`，然后重启 |
| 镜像下载很慢或失败 | 确认系统代理可用，或用 `image` 换成能访问的镜像源 |
| 浏览器工具报错，bash 正常 | 等一分钟；插件会自动清理浏览器锁文件并重启浏览器 |
| agent 命令长时间无输出 | 看日志是否停在 `restore` 或 `pull` |

## 八、已知限制

- Mac 休眠时虚拟机暂停；真正 7×24 常驻需要一直开着的机器。
- `127.0.0.1:18080` 只对本机开放且需要密钥（见第四节）；但密钥文件对本机当前用户可读，以当前用户身份运行的程序仍可拿到。不要在虚拟机里登录高价值账号。
- 浏览器登录后约 30–45 秒才把 cookie 写盘，立刻共享新文件夹或重启可能丢失刚完成的登录。
- 共享文件夹以外的虚拟机文件（如 `/home/gem`），dsh 的文件读写工具看不到，只能通过命令访问。
- 一个 dsh 配一台虚拟机，还没有“每个会话一台”。
- Docker 后端（Intel Mac）不支持自动共享新文件夹，需要在设置里写 `mounts` 后执行 `docker rm -f dsh-computer`。
- Windows 只验证到虚拟化检测，桌面版完整流程未验证。

## 九、开发：界面部分

界面代码在 `ui/`（虚拟机、手机、dot 三个标签页）。`lib/client.js` 可以用 dsh 官方仓库的 tsdown 预设编译，也可以照 dsh-companion-core 的做法手改（它就是一段可读的 `__ModuleLoader__.load`）；dot 标签页就是手改加上的，`ui/src` 已同步，重新编译结果一致。编译方法：把 `ui/` 放进官方仓库的 `packages/client/dsh-dot-ui/`，执行 `pnpm install --filter "dsh-dot-ui..."`，然后在该目录运行 `npx tsc -p tsconfig.json --noCheck && npx tsdown`，把生成的 `lib/client.js` 复制到本插件的 `lib/`。虚拟机标签页走同源的 `/dsh-dot/computer/`，不关心 `DSH_COMPUTER_PORT`。

## 十、审计日志与状态接口

**审计日志** `~/.dsh/dsh-computer-audit.jsonl`，每行一条 JSON，超过 10MB 轮转为 `.1`：

| `kind` | 何时记录 | 主要字段 |
|---|---|---|
| `exec` / `terminal` | 每个在虚拟机里启动的进程 | `argv`、`cwd` |
| `tool` | 每次 bash 或虚拟机工具调用结束（被拒绝的审批也在这里，`ok: false`） | `tool`、`session`、`args`、`ok`、`error` |
| `approval-asked` | 审批闸门要求审批 | `tool`、`session`、`args`、`reason` |
| `mount` | 共享 / 取消共享文件夹 | `action`、`dir`、`mounts` |
| `status` | 虚拟机状态变化 | `state`、`error` |

**状态接口**（给同一 dsh 里的其他插件用，例如 [dsh-dot](https://github.com/Kevinwu901113/dsh-dot)）：注入 `dshComputer` 服务后，

```js
ctx.dshComputer.status()
// { state: 'starting' | 'shell-only' | 'ready' | 'remounting' | 'error',
//   backend, liveViewUrl, publicLiveViewUrl, mounts, error }
const stop = ctx.dshComputer.onStatus((snapshot) => { /* 状态变化时调用 */ })
```

`dshComputer.audit(entry)` 也可以被其他插件用来往同一份审计日志里追加记录。
