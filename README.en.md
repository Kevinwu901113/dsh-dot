<div align="center">

# ◎ dsh-dot

**Turn your [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) into dot · a character with a persona and a memory**

Once installed, you are no longer talking to an agent. You are talking to her.<br>
She remembers you, and has her own QQ, phone and computer.

[![npm](https://img.shields.io/npm/v/dsh-dot-life?style=flat-square&color=4f46e5&label=npm)](https://www.npmjs.com/package/dsh-dot-life)
[![license](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](LICENSE)
[![dsh](https://img.shields.io/badge/dsh-%E2%89%A5%200.2.2-111827?style=flat-square)](https://github.com/deepseek-ai/deepseek-harness)
[![node](https://img.shields.io/badge/node-%E2%89%A5%2022-339933?style=flat-square&logo=node.js&logoColor=white)](package.json)
[![stars](https://img.shields.io/github/stars/Kevinwu901113/dsh-dot?style=flat-square&color=f59e0b)](https://github.com/Kevinwu901113/dsh-dot/stargazers)

[![DSH Market](https://raw.githubusercontent.com/2BingLing/dsh-market/master/assets/readme/badge-listed-en.svg)](https://dsh.market/)
[![Awesome DSH Plugin](https://awesome-dsh-plugin.com/badge.svg)](https://awesome-dsh-plugin.com)

[简体中文](README.md) · **English**

[What makes her different](#-what-makes-her-different) · [What she has](#-what-she-has) · [Quick start](#-quick-start) · [FAQ](#-faq) · [How it works](#-how-it-works) · [Usage guide (zh)](docs/USAGE.md) · [Settings (zh)](docs/SETTINGS.md)

<img src="docs/demo.gif" alt="dsh-dot demo" width="820">

</div>

> [!TIP]
> Quickest install: in dsh, open **Settings → Plugin market**, search `dsh-dot` and install it. Restart, then click **"dot 设置"** (dot settings) in the left sidebar and walk through the steps. Other ways are under [Quick start](#-quick-start).

---

> **Dot 1.4.0 offers optional Direct mode.** Enable `dot.direct` in Dot settings, then fully quit and restart DSH. Dot can operate her phone, computer and QQ herself. You can interrupt her while she works. She can use output from a running command as it arrives or wait for the full result. The rest of this page describes the default compatibility mode. [How Direct works and how to switch back](docs/DIRECT.md)

## ✨ What makes her different

- 🎭 **She is one conversation.** The persona card you write is her system prompt as it is; dsh's own agent preamble and runtime context are not given to her. She speaks only through `send` (one to three messages at a time); anything else she writes in her conversation is read by no one.
- 📝 **She keeps her own memory.** The default memory module, `main`, can keep the reasons she gives for a choice in her daily notes. Lasting habits and views can become long-term memories. The simpler module still uses `~/dot/her/记忆.md`.
- 🤲 **Her hands.** She uses dsh subagents to operate her phone and computer and look things up. She follows your instructions on a task. When exploring on her own, she can change direction as she goes. With the default memory system, each hand starts with her personal notes (`self`). Several activities can run at once, and their results return to the same conversation.
- 🔒 **One valve: no money.** Before every call of hers and of her hands there is one check: payment links, money apps and sites, the words on pay buttons. A call that touches money is not made, and she is told why.
- ⏰ **Time of her own.** She can set reminders. When QQ is connected and you have both been quiet for a while, she occasionally gets a moment to herself. She sees when each of you last spoke and can reach out, do something on her own, or stay quiet.

## 🧰 What she has

- 📱 **A phone.** The plugin downloads and builds an Android emulator (no Java or Android Studio); you watch it inside dsh. Her hands install her apps, and she stays signed in.
- 🖥️ **A computer.** A bundled microVM (no Docker needed): shell, browser, desktop, live view. Her hands' commands run inside it, not on your machine.
- 💬 **A QQ account.** QQ runs on her computer, the same account as on her phone. Messages from one place go into her conversation as one, after 2 seconds of quiet (8 at most); she answers with `send`, pictures and stickers included. You choose when group chats wake her. In a group she knows you by your QQ number, so someone who takes your name does not pass as you.

With `dot.ask` set, she can take a meme, a word or a fact she doesn't know to a model outside (for instance Gemini through the Antigravity CLI, run as a command on your machine): only the question she writes goes out, and the answer comes back to her as it is and marked unchecked ([how](docs/USAGE.md#问外面的模型)).

The phone and the computer each have a power switch (`/phone off`, `/computer off`, or the top of the dot settings page); off stays off across restarts.

## 🚀 Quick start

### Which setup do you want?

| You want | Do this |
|---|---|
| **All of her**: persona, memory, phone, computer, QQ | Install below, then walk through "dot 设置" |
| **Just a phone and a computer**, no character | After installing, turn off the dot / qq components on the plugin page; the tools stay `phone_*` / `browser_*` and `bash` |
| **Already using [qq-bridge](https://github.com/Derpyu520/qq-bridge)** | Just install; the plugin keeps the two apart on its own. See [docs/qq-bridge.md](docs/qq-bridge.md) |

### Install

**To upgrade to 1.4.0**, use your usual installation method, then fully quit and restart DSH. Check the installed version with `/dot status`. Keep your existing settings, devices and memory. We recommend DSH 0.4.0-rc.1 for Direct mode.

On DSH 0.4 Alpha 1 or Alpha 2, the compatibility mode can retain recent messages verbatim during routine automatic compaction. After chatting, run `/dot doctor` to check the active policy. Custom presets can override it. Long conversations may use more tokens. This setting disables DSH’s recent quotes. Emergency, manual or nightly compaction may leave fewer original messages visible.

For DSH 0.3, update Dot to 1.2.1 or later and restart DSH. To stay on 0.26, install `dsh-dot-life@legacy` for the [0.26 maintenance release](https://github.com/Kevinwu901113/dsh-dot/tree/v0.26.8).

Needs dsh ≥ 0.2.2 (1.1 was verified on 0.2.2-rc.5) and hardware virtualization (Apple silicon / Intel Mac; KVM on Linux; WHPX on Windows).

Upgrading from 0.26, or staying on it: see "从旧版本升级" in [docs/USAGE.md](docs/USAGE.md#从旧版本升级).

**From [DSH Market](https://dsh.market/) (recommended):** once the market is installed, search `dsh-dot` under Settings → Plugin market.

```bash
dsh plugin --profile web add dshmarket
```

**From the command line:** quit the dsh desktop app first.

<details open>
<summary><b>macOS</b></summary>

```bash
"/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh" plugin --profile desktop add \
  dsh-dot-life
open -a "DeepSeek Harness"
```
</details>

<details>
<summary><b>Windows (PowerShell)</b></summary>

```powershell
& "$env:LOCALAPPDATA\Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd" plugin --profile desktop add `
  dsh-dot-life
```
</details>

<details>
<summary><b>Web / from source</b></summary>

```bash
dsh plugin --profile web add dsh-dot-life
dsh plugin --profile desktop add github:Kevinwu901113/dsh-dot   # from source
```
</details>

### First setup

Reopen dsh and click **"dot 设置"** in the left sidebar, then go step by step: check this computer → pick components → phone → computer → QQ. Settings, the health check (with one-click fixes) and the diagnostics bundle are on the same page.

<details>
<summary><b>What each step does</b></summary>

1. **Persona**: she reads the persona card `~/dot/persona.md`, which you write; it goes into her system prompt as it is.
2. **Phone**: once you accept the Android SDK license, the plugin downloads the emulator and system image (about 2 GB, usually 10–30 minutes) and boots it. Keep chatting meanwhile. Storage size can only be set before it is built.
3. **Apps and sign-ins**. Use the phone view or let Dot install apps. DSH asks for one-time approval whenever `account` lists, reads or edits local records. Reads can show login names and notes to the current model. A refusal suppresses another request for the same operation on that account until your next private message.
4. **QQ**: she signs in to QQ on her computer by scanning with the phone camera; see [docs/qq.md](docs/qq.md).
5. **Computer**: on by default; set `DSH_DOT_COMPUTER=off` to skip it. Watching the live view from outside: [docs/computer.md](docs/computer.md).

The same in commands:

```text
/phone doctor               # health check: virtualization, disk, memory, ports, mirrors; fixable ones via /phone doctor fix <id>
/phone accept               # accept the Android SDK license; the phone installs itself (/phone accept 32 for 32 GB storage)
/qq install → /qq account <spare account> → /qq start → /qq qr
```

</details>

All personal settings live in one file, `~/.dsh/dsh-dot.json`; the dot settings page edits it, and upgrades never overwrite it. Every key is described in [docs/SETTINGS.md](docs/SETTINGS.md) (Chinese).

## ❓ FAQ

<details>
<summary><b>Can my computer run it?</b></summary>

It needs hardware virtualization. The phone defaults to 3 GB of memory and 16 GB of storage (about 2 GB to download first); the computer's VM is capped at 4 GB of memory (about 0.5 GB idle) and needs about 10 GB of disk. With both on, plan for roughly 8 GB of memory and 30 GB of disk. Using only one? Turn the other off.

</details>

<details>
<summary><b>My C: drive is full. Can they go on another drive?</b></summary>

Yes (0.26.7 on). Set two places in the dot page's settings and restart dsh:

- **Phone**: 「手机·资源 → 安装位置」 (`phone.home`, e.g. `D:\dsh-phone`): the SDK, the system image and her phone's storage. Default `~/.dsh/phone`.
- **Computer**: 「电脑 → 数据位置」 (`computer.home`, e.g. `D:\dsh-computer`): microsandbox's image and her computer's disk. Default: microsandbox's own `~/.microsandbox` (or `MSB_HOME`). With the Docker backend this setting does nothing; Docker keeps its data where Docker Desktop is told to.

A phone or computer already installed is **not moved**: after the change a new one is downloaded and made in the new place (apps and logins start over), and the old folder stays where it was for you to delete. The folder shared with the computer (`~/dsh-computer/workspace` by default) is moved with `computer.mounts`. Before installing, the plugin checks the drive and stops with a plain message when it is clearly too small.

</details>

<details>
<summary><b>Can her accounts get banned?</b></summary>

Yes, it is possible. Platforms' terms forbid automation. **Give her spare accounts**, QQ included.

</details>

<details>
<summary><b>Will she touch my stuff?</b></summary>

Her hands' commands run in her own VM and emulator, not on your computer, except folders you share with her; her own files are read and written only under `~/dot/her`. Before every call of hers and of her hands there is one valve: anything that touches money (payment links, money apps and sites, pay buttons) is not done. When you use her computer from your own dsh sessions, risky commands and browser actions that touch money are asked about first. Every step is in the audit log.

</details>

<details>
<summary><b>How do I change what she says or her prompts?</b></summary>

Edit `~/dot/persona.md` for the persona. Every prompt the plugin gives her is editable too: run `npm run prompts` in the plugin's folder and open the local address it prints; edits are saved to `~/dot/prompts/` and override the built-in ones.

</details>

## 🧩 How it works

dsh runs the conversation and calls the tools; dsh-dot decides **who is in that conversation**. Her conversation is only the one the plugin opens for her: a session you start by hand in her folder is an ordinary dsh session, not her.

```mermaid
flowchart LR
    you(["👤 You<br/>QQ"])
    her["Her conversation<br/>persona card · memory"]
    hands["Her hands<br/>dsh subagents"]
    phone["📱 Phone"]
    computer["🖥️ Computer"]

    you -->|messages, as one| her
    her -->|send| you
    her -->|hand| hands
    hands --> phone & computer
    hands -->|one message when done| her
```

- **In**: QQ messages, reminders due, her hands' results and what you type into dsh itself all reach her conversation in the same envelope.
- **Out**: only `send`.
- **Hands**: one subagent a thing, with the phone, computer and lookup tools only, no persona.

Interfaces and details in [docs/INTERFACES.md](docs/INTERFACES.md) (Chinese); usage in [docs/USAGE.md](docs/USAGE.md) (Chinese).

## 💡 Design principles

- **She is the subject.** Persona and memory come first; devices come after. Getting things done is a by-product.
- **What code can decide, the model doesn't.** Whether a call touches money, whether a message went out: code looks and says.
- **Tools tell the truth.** Every call's result says what happened, so she can find causes herself.
- **The best code is no code.** Google's emulator + an agent adapted from Handsets for the phone, microsandbox for the computer, dsh's own subagents for her hands and its own scheduler for reminders.
- **Auditable.** Every tool call is on record.

## 🙏 Acknowledgements

[HDS-Interlude](https://github.com/REcklessNOLOve117/HDS-Interlude) · [Handsets](https://github.com/elliotgao2/handsets) · [microsandbox](https://github.com/zerocore-ai/microsandbox) · [NapCatQQ](https://github.com/NapNeko/NapCatQQ) · [SnowLuma](https://github.com/SnowLuma/SnowLuma) · [dsh-im](https://github.com/xmanrui/dsh-im) · [Moltbook](https://www.moltbook.com/heartbeat.md) · [chat-memory-benchmark](https://github.com/Ornn8/chat-memory-benchmark)

## 📄 License

[MIT](LICENSE). Versions 0.3 to 0.22 were released under AGPL-3.0-only (the interlude then used translated prompts from HDS-Interlude) and remain under AGPL; from 0.23 the interlude prompts are rewritten from scratch, contain no HDS-Interlude code or text, and the whole package is MIT.

<div align="center">

---

If she made you smile, a ⭐ helps

[![Star History Chart](https://api.star-history.com/svg?repos=Kevinwu901113/dsh-dot&type=Date)](https://star-history.com/#Kevinwu901113/dsh-dot&Date)

</div>
