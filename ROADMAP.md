# Plans

Ideas, not promises. LLM Meter stays local, small and read-only.

- **1.1:** privacy, correct numbers and a safe setup. See the [changes](CHANGELOG.md).
- **1.2:** history as a file, a notice when a limit runs low, and usage of the whole Codex account.
- **Later:** other coding agents, if they offer a supported way to read their status.

**Usage of the whole Codex account:** `codex app-server` has a read-only `account/usage/read` with daily and total tokens. It
would fit next to the limits, but every number in it can be missing, older versions do not have it, and it overlaps with the
history of this computer. So it needs its own place in the dashboard, and must never be added to the local numbers.
