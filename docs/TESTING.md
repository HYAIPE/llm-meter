# Testing

`npm test` needs only Node. It uses temporary folders, free ports, made-up logs and a stand-in for `codex`, and never touches
your own Claude or Codex files, or the `data` folder next to the program. Please keep it that way: no real logs, titles or keys in
tests.

| File | Covers |
|---|---|
| `accounting.test.mjs` | Every Codex response counts once: order, restarts, helper threads, forks, old caches, random logs. What is deleted, and what if that fails |
| `server.test.mjs` | Passes, other websites, one-time links, port conflicts, what each setting shows, which files clearing touches |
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

## Release

1. Tests pass on GitHub, and the table above is done. Write down which Windows, Node, Claude Code and Codex versions were used.
2. The version is the same in `package.json`, `widget/app.manifest` (numbers only) and `CHANGELOG.md`.
3. Make the archive from the tagged commit, and publish its checksum with it:
   `git archive --format=zip --prefix=llm-meter/ -o llm-meter.zip <tag>` and `certutil -hashfile llm-meter.zip SHA256`.
4. The archive holds only source code. The widget is built on each computer, so there is nothing to sign.

To go back to 1.0, close the widget and start the old folder: its `data` folder is still there. Usage from the time in between is
read again from the logs that still exist.

To go back to the first 1.1 alpha, close the widget and rename `cache.v2.json` to `cache.json` in the data folder. If there is none,
delete `cache.json`, and the logs that still exist are read again.
