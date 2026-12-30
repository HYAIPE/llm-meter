# Testing

`npm test` needs only Node. It uses temporary folders, free ports, made-up logs and a stand-in for `codex`, and never touches
your own Claude or Codex files, or the `data` folder next to the program. Please keep it that way: no real logs, titles or keys in
tests.

| File | Covers |
|---|---|
| `accounting.test.mjs` | Every Codex response counts once: order, restarts, helper threads, forks, hundreds of answers per total, old caches, random logs. What is deleted, what stays in the file, and what if that fails |
| `server.test.mjs` | Passes, other websites, one-time links, port conflicts, what each setting shows, which files clearing touches. On Windows: who can open the key, asked from Windows itself with `access.ps1` |
| `privacy.test.mjs` | Hiding secrets, settings, moving old files |
| `gate.test.mjs` | The dashboard ignores answers from before a change |
| `setup.test.mjs` | Claude's settings file, limits from several sessions, broken answers from Codex |
| `usage.test.mjs`, `live.test.mjs` | Reading logs and open sessions |

GitHub runs this with Node 20 and 24 on Windows, where it also builds the widget, starts it and runs `test/smoke.mjs` against it. It
also runs on Linux, to keep the tests honest. That does not mean that LLM Meter supports Linux.

## By hand, before a release

| Check | Expect |
|---|---|
| Windows 10 and 11: `widget.bat`, all three views, drag, restart | Builds without a warning and keeps its place |
| Two screens, different scaling, unplugging one | The widget stays visible |
| Sleep and wake | Numbers catch up within a minute |
| `setup-claude.bat`, one answer in Claude Code, `--remove` | Limits appear; the settings file is as before |
| Codex signed in, and signed out | Limits like in Codex itself, or a hint to sign in |
| Dashboard in two tabs, then Private in the widget, and again with the server stopped | Names are gone in the widget at once and in both tabs within a few seconds, and do not come back |
| Another Windows account opens `%LOCALAPPDATA%\LLM Meter\access.key` of the first one | Access is denied |
| Click a session with VS Code and with Cursor | The right window comes up |
| Update from 1.0 with a `data` folder | History, names and place are kept. Clear history leaves the old folder alone; deleting the old copy is a second button |
| "Start with Windows" on, restart, off | Starts once, then not at all |
| Remove it: `setup-claude.bat --remove`, "Start with Windows" off, delete the program and data folders | Claude Code works as before, nothing starts |

### Results for 1.1.0-alpha.1

Not released. **Test copy** means a real build of the widget and server with made-up sessions and its own data folder, started by a
script. Nobody has used it by hand for these, so they do not replace the checks above.

| Check | Result | Date |
|---|---|---|
| Windows 11 Home 26200, Node 20.17: build, all three views, closes its server | Passed with a test copy | 2026-12-29 |
| Widget starts while the key is made or replaced; key that cannot be protected | Passed with a test copy | 2026-12-29 |
| Private in the widget and in two tabs, with slow, failed and late answers | Passed with a test copy and a real browser. Another tab follows within about 3 seconds | 2026-12-29 |
| Update from 1.0 and from both earlier alphas, with and without logs; going back | Passed with made-up data | 2026-12-29 |
| Key with extra read access for guests: Windows refuses the guest account afterwards | Passed, worked out by Windows without signing in | 2026-12-29 |
| Data folder on a share without Windows permissions | Passed: works and says that the key is not protected | 2026-12-29 |
| Another Windows account, signed in, tries to open the key | **Pending** | |
| Windows 10 | **Pending** | |
| Click, drag and dock by hand; VS Code and Cursor windows | **Pending** | |
| Two screens, different scaling, unplugging one | **Pending** (one screen here) | |
| Sleep and wake; restart of Windows; "Start with Windows" | **Pending** | |
| Claude Code (2.1.358 installed): setup, real limits, removal | **Pending** (only with made-up settings files) | |
| Codex (0.180.0 installed): signed in, signed out, another account | **Pending** (only with a stand-in for Codex) | |
| Removing everything | **Pending** | |

## Release

1. Tests pass on GitHub, and the table above is done. Write down which Windows, Node, Claude Code and Codex versions were used.
2. The version is the same in `package.json`, `widget/app.manifest` (numbers only) and `CHANGELOG.md`.
3. Make the archive from the tagged commit, and publish its checksum with it:
   `git archive --format=zip --prefix=llm-meter/ -o llm-meter.zip <tag>` and `certutil -hashfile llm-meter.zip SHA256`.
4. The archive holds only source code. The widget is built on each computer, so there is nothing to sign.

### Going back

Updating never brings back what you cleared. Going back to 1.0 can, so only do it if that is fine with you:

- **To 1.0:** close the widget and start the old folder, whose `data` folder is still there. 1.0 shows the history from before the
  update, and reads all logs that still exist. It does not know about clearing, time limits or projects you left out since then.
- **To an earlier 1.1 alpha:** close the widget. In the data folder, delete `cache.json` and rename `cache.v3.json` to `cache.json`,
  or `cache.v2.json` for the first alpha. If there is no such copy, only delete `cache.json`. The logs that still exist are read
  again. Usage from logs that are gone only comes back if the copy has it. What you cleared or limited does not come back.
