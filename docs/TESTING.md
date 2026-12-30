# Testing

`npm test` needs only Node. It uses temporary folders, free ports, made-up logs and a stand-in for `codex`, and never touches
your own Claude or Codex files. Please keep it that way: no real logs, titles or keys in tests.

| File | Covers |
|---|---|
| `accounting.test.mjs` | Every Codex response counts once: order, restarts, helper threads, forks, the old cache |
| `server.test.mjs` | Passes, other websites, one-time links, port conflicts, what each setting shows |
| `privacy.test.mjs` | Hiding secrets, settings, moving old files |
| `setup.test.mjs` | Claude's settings file, limits from several sessions, broken answers from Codex |
| `usage.test.mjs`, `live.test.mjs` | Reading logs and open sessions |

On GitHub, Windows also builds the widget, starts it and runs `test/smoke.mjs` against it.

## By hand, before a release

| Check | Expect |
|---|---|
| Windows 10 and 11: `widget.bat`, all three views, drag, restart | Builds without a warning and keeps its place |
| Two screens, different scaling, unplugging one | The widget stays visible |
| Sleep and wake | Numbers catch up within a minute |
| `setup-claude.bat`, one answer in Claude Code, `--remove` | Limits appear; the settings file is as before |
| Codex signed in, and signed out | Limits, or a hint to sign in |
| Click a session with VS Code and with Cursor | The right window comes up |
| Update from 1.0 with a `data` folder | History, names and place are kept |
| "Start with Windows" on, restart, off | Starts once, then not at all |

## Release

1. Tests pass on GitHub, and the table above is done. Write down which Windows, Node, Claude Code and Codex versions were used.
2. The version is the same in `package.json`, `widget/app.manifest` (numbers only) and `CHANGELOG.md`.
3. Make the archive from the tagged commit, and publish its checksum with it:
   `git archive --format=zip --prefix=llm-meter/ -o llm-meter.zip <tag>` and `certutil -hashfile llm-meter.zip SHA256`.
4. The archive holds only source code. The widget is built on each computer, so there is nothing to sign.

To go back to 1.0, close the widget and start the old folder: its `data` folder is still there. Usage from the time in between is
read again from the logs that still exist.
