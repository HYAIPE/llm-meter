# Security

## Report a problem

Use **Report a vulnerability** on the Security tab of this repository. If you do not see it, open an issue that only asks for a
private contact. Please leave details, logs and keys out of public issues. Only the newest version gets fixes.

## What is protected

| From | How |
|---|---|
| Other computers | The server only listens on 127.0.0.1 |
| Websites you visit | Requests from other pages and unknown host names are refused, and nothing is readable without a pass |
| Other Windows users and sandboxed programs | Every request for data needs a pass signed with `access.key`, which is in your own profile |
| Another program on the same port | The widget and `start.bat` ask the server to prove that it knows the key before they send a pass |
| Text in logs and titles | It is only ever shown as text, never as HTML, and never run |

The key is never sent. The dashboard gets a link that works once within a minute, and swaps it for a pass that stays in that
browser tab for up to a week.

## What is not

- Programs that run as you can read the key, and your Claude and Codex logs too. So can an administrator.
- Hiding secrets works on common patterns and misses others. Choose **Private** before sharing your screen.
- The widget is built on your computer and is not signed. No ready-made program is offered for download.
