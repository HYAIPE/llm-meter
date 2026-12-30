# Changes

## 1.1.0-alpha.1 (not released)

**Changes you will notice**

- New installations show session names, but not what agents are doing. Turn that on under Show. Existing ones stay as they are.
- Files moved from `data` to `%LOCALAPPDATA%\LLM Meter`. They are copied once, and the old folder stays.
- The dashboard opens from the widget or `start.bat`, no longer from a bookmark.
- Codex totals can be lower than before, because they were too high.

**Fixed**

- Other users, programs and websites on the same computer could read sessions from the local server.
- Codex responses could count twice, and helper threads and forks counted their parent's history again.
- Passwords with spaces, private keys and several other secrets were only partly hidden.
- `setup-claude.bat --remove` could remove someone else's status line, and running the setup twice replaced the backup.
- Limits from several Claude sessions could overwrite each other, and changing accounts showed the old numbers.
- A strange answer from Codex could stop the server.

**New**

- Show everything, session names only, or private. Leave out projects, limit how long history is kept, or clear it.
- When limits were last updated, and a clear message when another program uses the port.

## 1.0.0

First version.
