<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/logo-dark.svg">
    <img alt="Hopdeck" src="docs/logo-light.svg" width="300">
  </picture>
</p>

<p align="center"><img alt="The Hopdeck mascot: an orange monkey with headphones" src="docs/mascot.png" width="130"></p>

<p align="center"><b>Hop between your Claude Code or Codex projects and conversations without leaving the terminal.</b></p>

[Español](README.md) · **English**

[![npm](https://img.shields.io/npm/v/hopdeck.svg)](https://www.npmjs.com/package/hopdeck)
[![CI](https://github.com/fabriciodev26/hopdeck/actions/workflows/ci.yml/badge.svg)](https://github.com/fabriciodev26/hopdeck/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A522-brightgreen.svg)](package.json)

Type `claude` in your terminal and **pick which project and conversation to continue**, without leaving and without `cd`.
The project list stays on the left and the conversation on the right.

### Claude and Codex

With shortcuts installed, `claude` opens Hopdeck for Claude Code and `codex` opens it for Codex CLI. Each mode has its own history and preferences. Commands with arguments (`claude -p ...`, `codex exec ...`, `codex resume ...`) still run the original CLI directly.

Codex mode shows only conversations identified as originating from Codex CLI, the Codex app or its extension. Work sessions (`codex_work_desktop`) and unknown origins are excluded, including when they share a project directory with Codex sessions. Directory names are not used to determine origin.

```bash
hopdeck --provider claude
hopdeck --provider codex
hopdeck shortcut on
```

Existing users can run `hopdeck shortcut on` again and open a new terminal to add the Codex shortcut. From a source checkout, run `npm link` first to point the global command at the local version.

**Codex mode:** projects, conversations, previews, images, project/title/first-message search, new and resumed chats, multiple live chats and the Git panel. Requires an installed `codex` supporting `codex app-server`. Hopdeck reads history through its local API and resumes with `codex resume <ID>`; it does not edit Codex databases. Custom titles and archives are local to Hopdeck (`~/.hopdeck-codex.json`). Statistics and full-content search remain available in Claude mode; Codex activity indicators are basic and depend on its terminal text.

In Codex, `i` / `F7` opens the gallery and `[Image #N]` markers support hover previews and full-size clicks. Images come from saved history attachments and local files that still exist. Remote URLs and attachments exposed only as `fileId` are not downloaded. Deleted files and images that have not been sent yet cannot be previewed.

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/02-vista-dividida-light.svg">
  <img alt="Split view: project list on the left, chat on the right" src="docs/screenshots/02-vista-dividida.svg">
</picture>

<p align="center"><img alt="Hopdeck in action: preview, chat, image on hover and git panel" src="docs/demo.gif" width="900"></p>

> **Independent community project.** Not affiliated with, endorsed or sponsored by Anthropic or OpenAI.
> Hopdeck reads local Claude Code history or queries history through Codex CLI, then launches your installed `claude` or `codex` command. Each CLI retains its own authentication and normal connections.

## Contents

[Why](#why) · [Install](#install) · [Getting started](#getting-started) · [Keys](#keys) · [Features](#features) · [Compatibility](#compatibility) · [Configuration](#configuration) · [Privacy](#privacy) · [Troubleshooting](#troubleshooting) · [Contributing and license](#contributing-and-license)

## Why

Claude Code stores each conversation tied to a folder. To resume one you have to remember the folder, `cd` into it and run `claude --resume`.
Hopdeck shows **all your projects and conversations on one screen**, with previews, search, and several chats open at once.

## Install

**You need**

- [Node.js](https://nodejs.org) 22 or newer.
- An account for [Claude Code](https://claude.com/claude-code) or [Codex CLI](https://developers.openai.com/codex/cli). If the selected CLI is missing, Hopdeck offers to install it when you open it.
- A terminal with color. On Windows, **Windows Terminal** is recommended.

**Install**

```bash
npm install -g hopdeck
hopdeck
```

You can also install it with pnpm:

```bash
pnpm add -g hopdeck@latest
hopdeck
```

If pnpm asks you to configure its global directory, run `pnpm setup` and open a new terminal. pnpm 12 may select the previous version during its default 24-hour waiting period for newly published releases.

The first time you open Hopdeck, a welcome screen appears. Press `Enter` to continue or `Esc` to skip it. A bare `hopdeck` then lets you choose **Claude Code** or **Codex** and remembers your choice. You can also select one directly with `hopdeck --provider claude` or `hopdeck --provider codex`.

If the selected CLI is missing, Hopdeck shows **Install now** and the official installer URL. When you accept, it downloads and runs Anthropic's or OpenAI's installer for Windows, Linux or macOS, then offers to sign in through the CLI itself. You can cancel, retry a failure, or postpone signing in. Only the selected provider is installed. An existing installation takes you straight to your projects. If you remove the CLI later, Hopdeck offers to reinstall it when you try to open a chat.

Provider installation requires internet and its interpreter: PowerShell on Windows, Bash for Claude or `sh` for Codex on Linux/macOS. Hopdeck recognizes standard native installation locations without restarting the terminal. It never installs providers during `npm install` / `pnpm add`, with `--version`, `--help`, `--list`, in CI, or with `HOPDECK_NOPROMPT=1`. Uninstalling Hopdeck leaves Claude/Codex installed.

Done. You can also try it without installing: `npx hopdeck`.

**The first time** you open it, Hopdeck asks whether typing `claude` should open it. If you say yes, it adds a small `claude` function to your shell profile (bash, zsh, fish or PowerShell), after saving a **backup** of the profile (it works in a new terminal):

- `claude` alone → opens Hopdeck.
- `claude <any argument>` (`-p`, `--resume`, `--model`…) → works exactly as usual.

You can say no and always use `hopdeck`. If you change your mind: `hopdeck shortcut on`.

**Remove only the shortcut:** `hopdeck shortcut off`. **Uninstall Hopdeck completely:** `hopdeck uninstall` (asks first; removes the shortcut, your preferences and cache, and the program). To skip the shortcut once: `HOPDECK_SKIP=1 claude`.

**Something wrong?** Run `hopdeck doctor`: it checks your setup and tells you how to fix whatever is missing.

## Getting started

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/01-lista-y-vista-previa-light.svg">
  <img alt="Project list and preview of the selected conversation" src="docs/screenshots/01-lista-y-vista-previa.svg">
</picture>

1. Pick a project with `↑` `↓` or by hovering it with the mouse.
2. `→` or `⏎` expands its conversations. While you move, the right pane shows **a preview**.
3. `⏎` on a conversation **resumes** it. `＋ New conversation` (or `n`) starts a new one in that project.
4. `F1` goes back to the list and `F2` to the chat. Opened conversations **stay alive** while you switch (marked with `●`).
5. `q` closes Hopdeck. Your history stays saved and can be resumed.

## Keys

| Key | Action |
|---|---|
| `↑` `↓` (or `j` `k`) | Move through the list |
| `→` / `⏎` | Expand the project / resume the conversation |
| `←` / `esc` | Back |
| `n` | New conversation in the selected project |
| `o` | **Pick a folder** and open a chat there ([see below](#pick-a-folder)) |
| `/` | Search by project or title (`Tab` also searches inside the text) |
| `Ctrl+P` / `F5` | **Quick jump** across every conversation of every project |
| `F1` / `F2` | Focus the list / the chat |
| `c` / `F6` | Close the open chat |
| `i` / `F7` | View the conversation's images |
| `p` | Pin the project on top (★) |
| `x` / `H` | Hide the project / show hidden and archived |
| `R` | Rename the conversation |
| `a` | Archive / unarchive the conversation (nothing is deleted) |
| `[` `]` | Narrow / widen the list |
| `F3` | Turn the mouse off/on (to select text with the terminal) |
| `F4` | Hide/show the list to give the chat the full width |
| `F8` · `b` | Show/hide the git panel (third panel). `b` works with the focus on the list; on macOS `F8` usually needs `Fn` |
| `t` · `F9` | Switch between light and dark theme instantly (remembered). Also: `hopdeck theme light\|dark\|auto` |
| `r` · `?` · `q` | Reload · help · quit |

Every text box supports a cursor: `←` `→`, `Home`/`End`, `Delete`, and `Ctrl+U` to clear up to the start.

## Features

### Hover preview

With no chat open, the right pane shows the last messages of the selected conversation. With the mouse you only need to **hover** the list, no click needed.

On the title row, at the right, you get the conversation statistics: `MSGS` (messages), `TOK` (tokens: input, output and cache), `COST` (estimated cost), `TOOLS` (tools used) and the model. `COST ≈$12.40` is what those tokens would cost at API prices for each message's model (with a subscription it is not what you pay); if some messages come from a model without a known price it shows `≥`, and if none does, it is left out.

`5H` and `7D` are how much of your plan's limits you have used (the 5-hour window and the weekly one), green, amber from 70 % and red from 90 %. Claude Code only hands that data to its own status line, so you have to turn that on: copy [`docs/claude-statusline.js`](docs/claude-statusline.js) (for example to `~/.claude/statusline.js`) and add `"statusLine": { "type": "command", "command": "node ~/.claude/statusline.js", "refreshInterval": 60 }` to `~/.claude/settings.json` (on Windows, with forward slashes: `node C:/Users/your-user/.claude/statusline.js`). That script shows the session cost and the limits inside the chat, and saves the limits (only percentages and reset times) to `~/.hopdeck-limits.json`, readable only by you, so Hopdeck can show them. They only exist with a subscription (Pro, Max or Ultra) and after the first reply of the session; if the file has not been updated for 15 minutes because no session is open, or the window has already reset, they are not shown. They show in the preview and with the chat open, and on a narrow pane the least important ones are dropped first. They are computed in the background the first time, and afterwards only what Claude appends is read.

### Pick a folder

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/03-selector-de-carpetas-light.svg">
  <img alt="Folder picker" src="docs/screenshots/03-selector-de-carpetas.svg">
</picture>

Press `o` to open a chat in **any folder**, with or without history, without typing paths:

| Key | Action |
|---|---|
| `↑` `↓` | Move |
| `⏎` / `→` | **Enter** the highlighted folder (to keep browsing) |
| `space` | **Open a chat** in the highlighted folder, without entering |
| `✔ Open chat here` | Open a chat in the folder you are looking at |
| `←` | Go up one level (on Windows, from a drive root it lists the drives) |
| `/` | Filter folders by typing |
| `.` | Show / hide hidden folders |
| `~` | Back to your home folder |
| `n` or `＋ New folder here…` | Create a folder by typing just its name (asks for a second `⏎` to confirm) |

It always starts at `~`. Recently used folders appear on top (`↻ recent`).

### Quick jump

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/05-salto-rapido-light.svg">
  <img alt="Quick jump with Ctrl+P" src="docs/screenshots/05-salto-rapido.svg">
</picture>

`Ctrl+P` searches **every** conversation of **every** project (title, project and first message). `⏎` opens it directly.

### Images in the chat

In Claude and Codex chats, click an `http://` or `https://` URL to open your default browser. Links displaying a title instead of the address (OSC 8) and links wrapped across lines also work; dragging over text still selects it.

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/04-hover-imagen-light.svg">
  <img alt="Floating box with the image when hovering [Image #1]" src="docs/screenshots/04-hover-imagen.svg">
</picture>

- If a chat shows `[Image #3]` (an image you already sent), **hover it** and a quick preview appears without covering the rest of the chat. A terminal can only draw a small version (two pixels per character), so a screenshot with text is not legible: **click the marker** and it opens full size, at its real resolution, in your system's image viewer.
- `i` / `F7` opens a **gallery** with all the conversation's images (`← →` navigate, `o` opens it in the system viewer, `Esc` closes).
- An image you just pasted and have not sent yet **cannot** be shown: it is not in the history yet.

### Git panel

`F8` (or `b` with the focus on the list) opens a read-only **third panel** to the right of the chat with the git state of the chat's folder (or the selected project):

- the **current branch**, with how far ahead or behind the remote it is;
- the **uncommitted changes** (modified, new or deleted files);
- the **recent branches**;
- the **branch activity**: branch switches, created branches and merges, taken from git's `reflog`. Anything from the last 10 minutes has an orange dot. It tells you when a branch was created or switched, whether by Claude or by anyone else (git does not record who did it).

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/06-panel-git-light.svg">
  <img alt="Git panel with the branch, the changes and the branch activity" src="docs/screenshots/06-panel-git.svg">
</picture>

It refreshes itself every few seconds and never modifies the repository. It needs `git` and a terminal of about 140 columns or more (if it does not fit, you get a notice). It is only in the built-in terminal, not in tmux mode.

### Chat status

- A new chat shows up in the list immediately (`● New conversation`), even if the folder has no history yet.
- Each chat shows its status: an indicator while Claude works, `●` when waiting and `✔` when it finished while you were looking elsewhere. When one finishes you get a bell and a desktop notification (turn it off in the settings).
- When you reopen Hopdeck it remembers the project and conversation you were on.

### Scroll and copy

- **Scroll** the chat with the mouse wheel or `PgUp` / `PgDn`; `End` or typing returns you to the bottom.
- **Select and copy:** drag with the mouse over the chat to mark text; it is not copied by itself. Copy it with `Ctrl+C` or right click, and clear the selection with `Esc` or by clicking elsewhere. If you drag to the top or bottom edge the chat scrolls on its own and the selection follows, so you can mark far more than fits on screen. For the old behaviour (copy on release) set `"copyOnSelect": true` in `~/.hopdeck.json`. `F3` turns the mouse off if you prefer terminal selection (or use `Shift`+drag).

**Command+C on macOS:** Hopdeck also recognizes `⌘C` on its selection when the terminal sends `ESC [99;9u` (CSI u). The terminal's native Copy shortcut may intercept it; supporting CSI u does not mean a terminal forwards `⌘C` by default. Hopdeck does not change your keybindings or copy automatically when you select text.

- **iTerm2:** in a profile dedicated to Hopdeck, open **Settings → Profiles → Keys → Key Mappings**, add `⌘C`, choose **Send Escape Sequence**, and enter `[99;9u` (without typing `ESC`). This forwards the shortcut to Hopdeck. [iTerm2 reference](https://iterm2.com/documentation-preferences-profiles-keys.html).
- **Ghostty:** in a configuration dedicated to Hopdeck, use `keybind = super+c=csi:99;9u`. This overrides native Copy while that configuration is in use. [Ghostty action reference](https://ghostty.org/docs/config/keybind/reference).
- **Apple Terminal, or without configuring keybindings:** press `F3` (or `Fn+F3`) to turn off Hopdeck's mouse, select text using the terminal itself, and press `⌘C`. Press `F3` again to restore Hopdeck's mouse. This copies the terminal's selection, rather than the chat's internal selection.

`Ctrl+C` and right click still copy the internal selection on macOS. Without an internal selection, `Ctrl+C` is forwarded to the chat to interrupt it. Windows and Linux keep their existing shortcuts.

### More

- The project's **git branch** is shown and the list refreshes itself.
- Available in **Spanish and English** (follows the system language).

## Commands

| Command | What it does |
|---|---|
| `hopdeck` | Opens Hopdeck |
| `hopdeck shortcut on` / `hopdeck shortcut off` | Installs or removes the shortcut so that `claude` opens Hopdeck |
| `hopdeck theme light` / `dark` / `auto` | Changes the color theme and remembers it (`hopdeck theme` shows the current one) |
| `hopdeck mascot` | Draws the mascot in the terminal (`--size small\|normal\|large`; `--plain` draws it without colors). It also shows on Hopdeck's start screen |
| `hopdeck uninstall` | **Uninstalls Hopdeck completely**: the shortcut, your preferences and cache, and the program. Asks first (without a terminal, use `--yes`). Does not touch your Claude Code history |
| `hopdeck doctor` | Checks your setup and tells you how to fix whatever is missing |
| `hopdeck --list` | Lists the projects as plain text |
| `hopdeck --version` | Shows the version |
| `hopdeck --model opus` | Anything starting with `-` is passed to `claude` when opening chats |

Each command has **one single form**. Any other word, or a variant such as `install`, `--uninstall`, `desinstalar` or `unistall`, gives an error that suggests the right command and neither opens Hopdeck nor does anything.

## Compatibility

| System | Works with | Notes |
|---|---|---|
| **Windows** | PowerShell, CMD, Windows Terminal | All features. This is where it has been tested the most. |
| **macOS / Linux** | Any terminal with color | It uses the built-in terminal, with every feature (hover preview, chat images). If you prefer `tmux` panes, run `HOPDECK_TMUX=1 hopdeck` (the list responds to the wheel and clicks, but no hover preview or chat images). |
| **WSL** | Same as Linux | Reads WSL's history, which is separate from Windows' (see [troubleshooting](#troubleshooting)). |

## Configuration

You almost never need to change anything. The most useful options:

| Environment variable | Effect |
|---|---|
| `HOPDECK_LANG` | `es` or `en` (default: system language) |
| `HOPDECK_THEME` | `light` or `dark`: takes priority over what `hopdeck theme` saved |
| `HOPDECK_SIXEL` | `1` forces the real image when hovering `[Image #N]`, `0` always uses blocks (auto-detected by default) |
| `NO_COLOR` | Disable colors |
| `CLAUDE_CONFIG_DIR` | Claude Code folder, if it is not `~/.claude` |
| `HOPDECK_SKIP=1` | Skip Hopdeck once: `HOPDECK_SKIP=1 claude` |

Your preferences (pinned and hidden projects, list width, mouse…) are saved automatically in `~/.hopdeck.json`.

<details>
<summary>Advanced options</summary>

Keys in `~/.hopdeck.json` you can edit by hand:

| Key | Purpose | Default |
|---|---|---|
| `notify` | Desktop notification when a chat finishes | `true` |
| `mouse` | Mouse enabled (`F3` toggles) | `true` |
| `copyOnSelect` | Copy to the clipboard as soon as you release a chat selection | `false` |
| `sidebar` | List width (`[` and `]` adjust it) | automatic |
| `maxImages` | Max images per conversation in the gallery | `200` |
| `previewMsgs` | Messages shown in the preview | `12` |

Other variables: `HOPDECK_TMUX=1` uses tmux panes on Linux/macOS, `HOPDECK_EMBED=1` forces the built-in terminal, `HOPDECK_NOTMUX=1` avoids tmux and `HOPDECK_NOEMBED=1` disables it; `HOPDECK_CONFIG` and `HOPDECK_CACHE` change the paths of your preferences and the cache.

</details>

## Privacy

- **No telemetry or analytics.** History is queried locally. Hopdeck only downloads an installer when you accept setup for a missing provider; each CLI retains its normal connections.
- It reads Claude Code or Codex history and launches its CLI. Each provider handles authentication; Hopdeck does not store your credentials.
- It only writes its preferences and cache (in your home folder), the `hopdeck shortcut on` block in your shell profile and, if you rename a conversation, that conversation's title.

More details, and how to report a security problem: [SECURITY.md](SECURITY.md).

## Troubleshooting

Always start with `hopdeck doctor`.

**`Ctrl+V` does not paste images (Windows Terminal).** Windows Terminal keeps `Ctrl+V` for text paste. Options:
- Use **`Alt+V`**, which pastes the image into Claude with no setup.
- Or remap `Ctrl+V`: in *Settings → Open JSON file*, inside `"actions"`, add
  `{ "command": { "action": "sendInput", "input": "\u001bv" }, "keys": "ctrl+v" }`
  and remove `ctrl+v` from the paste action. Text still pastes with `Ctrl+Shift+V`.

**I can't see a conversation I just had.** Hopdeck reads the history of the system it runs on. If you use Claude Code in **both WSL and Windows**, each has its own history, and the Windows Hopdeck does not see what you did in WSL (or vice versa). A new chat shows up in the list right away, but it only links to its conversation once Claude saves it (after your first message).

**The mouse wheel doesn't scroll the chat.** It works with the chat history and with Claude in full screen. If it does not respond, use `PgUp` / `PgDn`.

**I can't select text with the mouse.** Press `F3` to turn Hopdeck's mouse off, or hold `Shift` while dragging.

**I want `claude` back to normal.** `hopdeck shortcut off`, or `HOPDECK_SKIP=1 claude` to skip it once.

**It looks wrong in my terminal.** Try `hopdeck theme light` (light background) or `NO_COLOR=1`.

## Contributing and license

Want to help or see how it is built? See [CONTRIBUTING.md](CONTRIBUTING.md). Change history: [CHANGELOG.md](CHANGELOG.md) (Spanish).

[MIT](LICENSE) © 2026 fabriciodev26. Dependencies keep their own licenses ([details](THIRD_PARTY_NOTICES.md)).
