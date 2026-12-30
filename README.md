<div align="center">

# LLM METER

### **SEE EVERYTHING YOUR CODING AGENTS ARE DOING**

**Your Claude Code and Codex limits, and every running session, in one place on your desktop.**

<br />

![Local only](https://img.shields.io/badge/RUNS-LOCALLY-111111?style=for-the-badge)
![No tracking](https://img.shields.io/badge/TRACKING-NONE-111111?style=for-the-badge)
![No packages](https://img.shields.io/badge/PACKAGES-ZERO-111111?style=for-the-badge)
![MIT license](https://img.shields.io/badge/LICENSE-MIT-111111?style=for-the-badge)

<br />

This has been helping me keep track of my coding agents. Maybe it helps you too.

<br />

![The widget as one line, panel and sidebar, showing sample data](docs/widget.png)

<sub>The three widget views, shown with sample data</sub>

<br />

[**Start**](#-start) &nbsp;·&nbsp; [**Widget**](#-widget) &nbsp;·&nbsp; [**Dashboard**](#-dashboard) &nbsp;·&nbsp; [**Privacy**](#-privacy) &nbsp;·&nbsp; [**Developers**](#-for-developers)

</div>

---

## ✨ WHAT YOU GET

| Feature | What it does |
|---|---|
| 📊 **Limits** | How much of your 5-hour and weekly limits is used, and when they reset |
| 🟢 **Live status** | Which agents are working, done, idle or waiting for you |
| 📌 **Always on top** | A see-through widget: one line, a panel or a sidebar |
| 🪟 **One click** | Click a session to bring up its VS Code window |
| 🔽 **Fold away** | Used up Codex? Hide its bars and just see when it resets |
| 📝 **Your own names** | Right-click a session to rename it, so you know what is what |
| 📈 **History** | Tokens per day, model and project, with a searchable list of sessions |

**Works with**

![Claude Code](https://img.shields.io/badge/Claude_Code-111111?style=flat-square&logo=claudecode)
![Codex](https://img.shields.io/badge/Codex-111111?style=flat-square)
![VS Code](https://img.shields.io/badge/VS_Code-111111?style=flat-square)
![Cursor](https://img.shields.io/badge/Cursor-111111?style=flat-square&logo=cursor)
![Windows 10 and 11](https://img.shields.io/badge/Windows_10_%7C_11-111111?style=flat-square)

---

## 🚀 START

You need **Windows 10 or 11**, **[Node](https://nodejs.org) 20 or newer**, and **Claude Code, Codex or both**.

| Step | Do this |
|:---:|---|
| **1** | Download or clone this repository to a folder where it can stay |
| **2** | Set up your limits, see below |
| **3** | Run **`widget.bat`** for the widget, or **`start.bat`** for the dashboard in your browser |

### Setting up your limits

| Tool | What to do |
|---|---|
| **Claude Code** | Run **`setup-claude.bat`** once. Your limits appear after Claude's next answer |
| **Codex** | Nothing. It works automatically if the `codex` command is installed and signed in |

Not signed in to Codex yet? Run `codex login` in a terminal. Only use one of the two? The one that is not installed is left out.

**Why only Claude needs a setup:** Codex gives its limits when asked. Claude Code only passes them to a status line, so the
setup adds one.

The first start of the widget builds it from source with the C# compiler included in Windows. If you downloaded a ZIP,
Windows may ask whether you trust the `.bat` files. They are short, so have a look inside first.

<details>
<summary><b>What does the Claude setup change?</b></summary>

<br />

It sets a [status line](https://code.claude.com/docs/en/statusline) in `~/.claude/settings.json`. Claude Code then passes
your plan limits to a small script after each answer, which saves them for the dashboard and shows them in Claude Code.
A status line you already have is never replaced, and the old settings are kept as `settings.json.llm-meter-backup`.
To undo it, run `setup-claude.bat --remove`, which only removes the one it added. If you move this folder, run the setup again.
If it cannot tell whether a status line is its own, it changes nothing, shows it to you, and asks you to add `--moved`.

</details>

---

## 📌 WIDGET

| Action | Result |
|---|---|
| **Double-click** | Steps through one line, panel and sidebar |
| **Drag** | Moves it anywhere; the sidebar docks to the nearest side of the screen |
| **Click a session's name** | Brings up its VS Code window, or opens the folder if there is none |
| **Click the arrow next to Claude or Codex** | Hides its limits and only shows when they reset. Click again to bring them back |
| **Right-click a session** | Rename it, or go back to its original name. Only LLM Meter shows the new name |
| **Right-click** | Dashboard, refresh, view, glass tint, what to show, "Start with Windows" and close |

### What the squares mean

| | Status | Meaning |
|:---:|---|---|
| <img src="docs/icons/working.svg" width="16" height="16" alt=""> | **Working** | The agent is busy |
| <img src="docs/icons/background.svg" width="16" height="16" alt=""> | **Background** | The agent has stopped, but a command it started is still on, such as a dev server |
| <img src="docs/icons/done.svg" width="16" height="16" alt=""> | **Done** | Answered in the last 30 minutes |
| <img src="docs/icons/idle.svg" width="16" height="16" alt=""> | **Idle** | Nothing happening |
| <img src="docs/icons/needs-you.svg" width="16" height="16" alt=""> | **Needs you** | Waiting for your answer or permission |

### Reading the bars

Limit bars are green, turn yellow at 75% and red at 90%. The taller line shows how much of that time window has passed:
if the bar is ahead of it, you may run out early.

The number after a terminal's name, as in "PowerShell 1234 in VS Code", is its process ID. VS Code shows the same number
when you hover over the terminal's tab.

---

## 📊 DASHBOARD

- **Limits** for each plan, with reset times.
- **Running now:** every open session, its subagents, a live read-only activity feed, and commands in other terminals.
- **History:** tokens per day, by model and by project, and a searchable list of sessions.
- **Settings:** what to show, which projects to leave out, how long to keep the history, and clearing it.

Open it from the widget's menu or with `start.bat`. Typing the address yourself shows nothing, see below.

---

## 🔒 PRIVACY

Everything stays on your computer. There is no tracking, and this project never reads your Claude or Codex login. The only
thing that goes online is Codex itself, when it is asked for your limits.

**You choose what is shown,** in the widget's menu or in the dashboard:

| Show | What you see |
|---|---|
| **Everything** | Also what the agents are doing: prompts, replies and commands |
| **Session names only** | Names, folders, models and status. This is how a new installation starts |
| **Private** | Only projects, models, status and limits, for example while sharing your screen. Clicking a session does nothing then, because its folder is left out |

A stricter choice empties the widget or page where you make it at once, and the other ones within a few seconds. Private is not
anonymous: it still shows the names of your project folders.

**Only you can read it.** Other users and websites cannot get your data from the local server, because every request needs a
pass made with a key that only your Windows account can open. Programs you run yourself could read that key, just like your
Claude and Codex logs.

**What is saved:** token counts, session titles, the names you give them, and folder paths, in `%LOCALAPPDATA%\LLM Meter`.
Common forms of passwords and keys are hidden, though it cannot recognize every secret.
**Clear history** in the dashboard deletes the saved usage, not the logs of Claude Code and Codex. [All details](docs/PRIVACY.md)

---

## 💡 GOOD TO KNOW

- **Claude limits** update when you use Claude Code, and need a Pro, Max or Ultra plan. **Codex limits** are checked every
  5 minutes, or every minute with Refresh.
- **Old numbers:** hover over Claude or Codex in the widget to see when its limits were last updated.
- **Limits cover all your use,** including claude.ai, ChatGPT and other computers. The token history covers this computer.
- **History outlives the logs.** Claude Code deletes old logs, after 30 days by default. Usage that was already read stays.
- **≈ before a number** means it may be too high or too low: something in the Codex log could not be told apart for certain, or
  the log is gone and an older version read it. **~ before the responses** means their number is an estimate.
- **The numbers are what your logs say,** not a bill and not your plan's usage.
- **Codex** does not record which threads are open, so threads active in the last 2 hours are shown. One that writes
  nothing for 30 minutes shows as idle until it continues.
- **Names you give** belong to one session and stay when you reopen it. Claude, Codex and VS Code keep their own titles.
- **To update,** close the widget, get the new version and run `widget.bat` again. Coming from 1.0? Your files are copied from
  the `data` folder to `%LOCALAPPDATA%\LLM Meter`. The old folder stays until you delete it. The dashboard's settings can delete
  just the usage in it.
- **To uninstall,** run `setup-claude.bat --remove`, turn off "Start with Windows", close the widget, and delete this folder and
  `%LOCALAPPDATA%\LLM Meter`.
- **"Port 4517 is used by another program":** close that program, or set the environment variable `PORT` to another number.
- **Log files and session statuses** are not official interfaces and can change with an update. If something goes missing,
  look in `lib/logs.mjs` or `lib/live.mjs` first.
- **Clicking a session** works with VS Code and Cursor windows that show the folder name in their title, as they do by default.

---

## 🔧 FOR DEVELOPERS

![Node.js](https://img.shields.io/badge/Node.js-111111?style=flat-square&logo=nodedotjs)
![JavaScript](https://img.shields.io/badge/JavaScript-111111?style=flat-square&logo=javascript)
![C# and WPF](https://img.shields.io/badge/C%23_%2B_WPF-111111?style=flat-square&logo=dotnet)
![HTML5](https://img.shields.io/badge/HTML5-111111?style=flat-square&logo=html5)
![CSS](https://img.shields.io/badge/CSS-111111?style=flat-square&logo=css)

| Path | Contents |
|---|---|
| `server.mjs` | Local web server |
| `lib/logs.mjs` | Token usage from the Claude and Codex logs |
| `lib/live.mjs` | Open sessions, subagents and terminals |
| `lib/names.mjs` | Names you give your sessions |
| `lib/access.mjs` | Who may read the server |
| `lib/privacy.mjs` | Hides secrets, and what each setting leaves out |
| `lib/data.mjs` | Where files are kept, and the settings |
| `lib/quota.mjs` | Plan limits |
| `lib/statusline.mjs`, `lib/setup.mjs` | Gets the limits from Claude Code |
| `public/` | Dashboard page |
| `widget/` | Widget source and build script |

- Run the tests with `npm test`.
- After changing `widget/Widget.cs`, close the widget and run `widget.bat` to rebuild it.
- `PORT`, `CLAUDE_CONFIG_DIR`, `CODEX_HOME` and `LLM_METER_DATA` are respected.
- More: [testing](docs/TESTING.md), [security](SECURITY.md), [changes](CHANGELOG.md), [plans](ROADMAP.md).

---

<div align="center">

## 🤝 CREDITS

Inspired by [wolfmcnally/llm-usage](https://github.com/wolfmcnally/llm-usage)
and [kollinger/llm-usage-dashboard](https://github.com/kollinger/llm-usage-dashboard).

Released under the [MIT License](LICENSE). Not affiliated with Anthropic or OpenAI.

### **FORK IT. CHANGE IT. MAKE IT YOURS.**

</div>
