# Changes

## 1.1.0-alpha.1 (not released)

**Changes you will notice**

- New installations show session names, but not what agents are doing. Turn that on under Show. Existing ones stay as they are.
- Files moved from `data` to `%LOCALAPPDATA%\LLM Meter`. They are copied once, and the old folder stays.
- The dashboard opens from the widget or `start.bat`, no longer from a bookmark.
- Codex totals can be lower or higher than before, because some responses counted twice and others not at all.
- In Private, clicking a session no longer opens its folder, because the folder is no longer sent.
- If other accounts could open the key, it is replaced once. Dashboards that are open then have to be opened again.

**Fixed**

- Other users, programs and websites on the same computer could read sessions from the local server.
- Codex responses could count twice, and helper threads and forks counted their parent's history again.
- Codex usage was lost when a running total started over and came back to an earlier number, and counted twice when several
  responses followed one total.
- Codex usage counted twice in part when more than 200 answers came before their running total, or more than 32 totals before their
  answers. This was found with made-up logs. Codex does not normally write such logs.
- After clearing the history, the token counts, model and time of the last Codex answers could stay in the file.
- Passwords with spaces, private keys and several other secrets were only partly hidden.
- `setup-claude.bat --remove` could remove someone else's status line, and running the setup twice replaced the backup.
- Clear history could delete the history of another installation, and left damaged copies behind. It now only touches the folder in
  use, and says what it could not delete.
- A link to the dashboard could be used a second time after a restart.
- After switching to Private, open pages could show names for up to a minute.
- The key could be read by other accounts if something had given them access to your profile, or to the key itself.
- Limits from several Claude sessions could overwrite each other, and changing accounts showed the old numbers.
- A strange answer from Codex could stop the server.

**New**

- Show everything, session names only, or private. Leave out projects, limit how long history is kept, or clear it.
- ≈ and ~ mark numbers that could not be worked out for certain.
- A warning if the key cannot be protected, for example on a USB stick.
- When limits were last updated, and a clear message when another program uses the port.

## 1.0.0

First version.
