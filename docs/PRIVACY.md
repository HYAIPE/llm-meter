# What LLM Meter reads, keeps and shows

Nothing is sent to this project or anyone else. The only program that goes online is your own `codex`, which is started as
`codex app-server` and asked for `account/rateLimits/read`. That happens every 5 minutes while the widget or dashboard is open.

## Reads

| Where | What for |
|---|---|
| `~/.claude/projects/**/*.jsonl` | Token counts, models, times, titles, folders. With **Everything**: recent messages and tool calls |
| `~/.claude/sessions/*.json` | Which sessions are open, and their status |
| `~/.codex/sessions`, `archived_sessions`, `session_index.jsonl` | The same for Codex |
| What Claude Code passes to its status line | Only the plan limits, and the session's id to tell reports apart |
| Windows' list of programs | Which terminals are busy. Command lines are only read with **Everything** |
| `~/.claude/ide/*.lock` | Which folders are open in an editor. These files also hold a token for Claude's editor connection, which is not used, kept or shown |
| VS Code and Cursor window titles | To bring up the right window |

Login files such as `.credentials.json` and `auth.json` are never opened.

## Keeps, in `%LOCALAPPDATA%\LLM Meter`

| File | Contents |
|---|---|
| `cache.json` | Per log: folder, title, and per response its time, model and token counts |
| `cache.v1.json` | A copy of the history from version 1.0, made when it was converted |
| `names.json` | Names you gave to sessions |
| `claude-limits.json` | The last plan limits, and a short code for each of the last 50 sessions |
| `settings.json`, `widget.json`, `setup.json` | Settings, the widget's place, and which status line was set up |
| `access.key` | The key described in [SECURITY.md](../SECURITY.md) |

Prompts, replies and commands are never saved.

## Erases

- **Leave out projects** removes them from `cache.json` and from every view. The copy from version 1.0 is not changed.
- **Keep token history** deletes older usage each time the logs are read.
- **Clear history** deletes all usage so far, and the copies from version 1.0. Titles and folders of logs that still exist stay.
- Deleting the folder removes everything. The logs of Claude Code and Codex are never changed.
