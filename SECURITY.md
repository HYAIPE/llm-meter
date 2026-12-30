# Security

## Report a problem

Use **Report a vulnerability** on the Security tab of this repository. If you do not see it, open an issue that only asks for a
private contact. Please leave details, logs and keys out of public issues. Only the newest version gets fixes.

## What is protected

| From | How |
|---|---|
| Other computers | The server only listens on 127.0.0.1 |
| Websites you visit | Requests from other pages and unknown host names are refused, and nothing is readable without a pass |
| Other Windows users and sandboxed programs | Every request for data needs a pass signed with `access.key`. Only your account, Windows and administrators can open it, which is checked at every start |
| Another program on the same port | The widget and `start.bat` ask the server to prove that it knows the key before they send a pass |
| Text in logs and titles | It is only ever shown as text, never as HTML, and never run |

The key is never sent. The dashboard gets a link that works once within a minute, also after a restart, and swaps it for a pass
that stays in that browser tab for up to a week. Used links are noted in the data folder. If that fails, the link does not work.

If the check finds that others could open the key, it is replaced by a new one, because they may have read it. Dashboards that are
open at that moment have to be opened again. If the key cannot be protected, LLM Meter still works, but the widget, the dashboard
and the server window say so. To change the key yourself, close LLM Meter and delete `access.key`. A new one is made at the next start.

## What is not

- Programs that run as you can read the key, and your Claude and Codex logs too. So can an administrator.
- Only the key is locked. Your saved history has the permissions of its folder. That is your own profile, but some programs let others
  into it, such as the accounts that Codex runs sandboxed commands as. It matters more if `LLM_METER_DATA` points to a shared folder.
- A drive without Windows permissions, such as many USB sticks, cannot protect the key. You are warned, but not stopped.
- An account that may write to your data folder could put a key there that it knows, before LLM Meter first starts. If you let others
  write to that folder, delete `access.key` as described above.
- Hiding secrets works on common patterns and misses others. Choose **Private** before sharing your screen.
- The widget is built on your computer and is not signed. No ready-made program is offered for download.
