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

## Shows

| | Everything | Session names only | Private |
|---|---|---|---|
| Limits, status, models, times, token counts, project names | yes | yes | yes |
| Titles, the names you gave, full folders, terminals, session ids | yes | yes | no |
| Prompts, replies, commands | yes | no | no |

This is about what the local server sends, not only about what you see. In **Private**:

- Sessions get a random code instead of their id, which changes with every start.
- A click cannot open a session's folder, because the folder is not sent.
- Subagents and programs in terminals only have a name if it is a common one, such as `Explore` or `node`.
- The dashboard only says how many projects you left out.
- Project names stay. They are the names of your folders, so leave out a project if its name is private.

After a change, open pages forget what they showed before they show anything new, and ignore answers from before it. A change in
the widget reaches the dashboard within a few seconds, and the other way around. If a stricter choice cannot be saved, nothing is
shown until it can. A page in a hidden tab stays covered until the server has answered again.

## Keeps, in `%LOCALAPPDATA%\LLM Meter`

| File | Contents |
|---|---|
| `cache.json` | Per log: folder, title, and per response its time, model and token counts |
| `cache.v1.json` to `cache.v3.json` | Copies of the history from before an update converted it |
| `cache.unreadable-*.json` | A history file that was damaged, kept in case it can be repaired |
| `names.json` | Names you gave to sessions |
| `claude-limits.json` | The last plan limits, and a short code for each of the last 50 sessions |
| `settings.json`, `widget.json`, `setup.json` | Settings, the widget's place, and which status line was set up |
| `moved.json` | Where files from version 1.0 were copied from |
| `access.key`, `used-links` | The key described in [SECURITY.md](../SECURITY.md), and which links to the dashboard were used in the last minutes |

Prompts, replies and commands are never saved.

## Erases

| You do | Deleted | Stays |
|---|---|---|
| **Clear history** | Usage up to now in `cache.json`, and all `cache.v*` and `cache.unreadable-*` files next to it | Names, settings, limits, the key |
| **Keep token history** | Older usage, also in those copies | Newer usage. A damaged copy cannot be checked, so it is deleted |
| **Leave out projects** | Their usage, also in those copies | If you allow a project again, its logs are read again |
| **Delete the old copy from version 1.0** | `cache.json` and `cache.v1.json` in the old `data` folder. Only offered if this version copied your files from there | Everything else in it |

- Only files in the data folder in use are touched, never those of another installation.
- The logs of Claude Code and Codex are never changed. They still hold what was used, until those programs delete them.
- Deleted usage does not come back, also if you lift the time limit later or the logs are read again.
- For logs that still exist, `cache.json` keeps the folder, the title, the ids of the session and its answers, and codes made from
  Codex's running totals. They tell what was already seen, so that copies of it do not count as new. The size and date of the log
  file stay, too. Token counts, models and times of the erased usage do not.
- There is one exception. With a time limit, a Codex session that also has newer usage keeps when it began and up to two sums: its
  last running total, and what was used since. They include older usage, because the next total does, too. They go when all of the
  session's usage is past the limit, or with **Clear history**.
- Files are deleted the normal way. Special programs may be able to restore them.
- If something could not be deleted, the dashboard says what.

Deleting the folder removes everything in it. If the `data` folder of version 1.0 is still next to the program, delete that as well.
Otherwise it is copied again at the next start, with its old history.

## Another folder

`LLM_METER_DATA` can point somewhere else. LLM Meter only restricts who can open the key, not the folder, so everyone who can open
that folder can read your history and names. Choose one that only you can open, and not one that is shared or synced.
