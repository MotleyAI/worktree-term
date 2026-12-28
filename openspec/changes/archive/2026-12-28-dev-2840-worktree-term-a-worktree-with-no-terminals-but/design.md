## Context

See proposal.md — Why. Only a host's daemon can read that host's Claude config dir, so detection is daemon-side and carried on the wire; the browser never guesses (system principles 5, web 7). The OpenSpec change status (`src/daemon/openspec/monitor.ts`, `changeStatus`) is the pattern followed: a per-repo watch, per-worktree derivation, a bounded queue, a cached report sent on `watchRepo`. Requirements are in the `daemon`, `protocol` and `web` deltas.

Principles that apply: system 1 (model-truth imports, type-only included), 2 (`index.ts` only), 3 (allowlist), 5 (log lines are parsed, never trusted), 6 (failures are logged, never swallowed), 8 (tests per tier); daemon 5 (events, never polling); protocol 2, 3, 4 (schema-inferred types, strict decoders, version bump); web 1, 2, 5.

## Goals / Non-Goals

**Goals:**
- One daemon code path for local and remote hosts.
- Detection matches Claude Code's own project-directory naming exactly, long paths included.

**Non-Goals:**
- Detecting whether a running terminal runs `claude` (decision 1).
- Changing the "Open" filter or the row's own hover text, or adding a filter for resumable worktrees.
- Choosing among several sessions: `claude --continue` picks the most recent itself.

## Decisions

1. **"No active session" means no terminals at all**, not "no terminal runs claude": the glyph takes the empty mark/ring slot, and what a terminal runs can only be guessed. (user)
2. **Glyph: an outline speech bubble (~10px) in `--muted`**, over an orange bubble (reads as the amber input mark) or a dotted ring (indistinct at 8px). (user)
3. **A click opens a new active tab running `claude --continue`**, over status-only or an extra picker entry. (user)
4. **Command: the `claude` preset's command + ` --continue` with its memory limits; fallback `claude --continue`, no limits**, over always `claude --continue` (drops the user's flags) or the first preset starting with `claude` (order-dependent). (user)
5. **Only logs with a `user`/`assistant` line count**, over any `*.jsonl`, since the glyph is a one-click action and a false positive costs a useless tab. (user)
6. **Tooltip time: absolute local `YYYY-MM-DD HH:MM`; the wire value is truncated to the minute**, capping updates of an active log at one per minute per worktree; over relative time (stale `title`) or no time. (user)
7. **New component `daemon.sessions`** (`src/daemon/sessions`) with arrow `daemon.main -> daemon.sessions`, allowlist `'daemon.sessions': ['fs']`, a structure-test row, arrow count 49 → 50, and regenerated diagrams; no arc42 principle edits. (user, approved edit)
8. **Honour `CLAUDE_CONFIG_DIR`** when set and non-empty, else `<home>/.claude`; ignoring it would be wrong for anyone who sets it. (default)
9. **Long-path encoding copied from Claude Code 2.1.322**: over 200 characters, first 200 + `-` + base36 of the absolute 32-bit Java-style string hash. (default)
10. **Check both the listed path and the real path**, since Claude Code may record either. (default)
11. **1 MiB read cap per log**; the largest first-message offset across 951 local logs is 3.6 KB. (default)
12. **No glyph on gone or prunable rows**: gone rows have terminals, prunable rows can open none. (default)
13. **New message `claudeSessions` shaped like `changeStatus`**, not a `repoState` field, so `repoState` never waits on a computation. (default)
14. **Glyph activation is de-duplicated while its `createTerm` is pending.** (default)
15. **The glyph is a `<button>`**, so Enter/Space activate it. (default)
16. **"Open" and the row hover text are unchanged; no new filter.** (default)
17. **Lifecycle:** the sessions service has the `watch / cached / close` shape of `changes`; `closeEntry()` and `watchFailed()` close a repo's watch and `Daemon.shutdown()` awaits `sessions.close()`. (codex)
18. **`watchRepo` order:** only an already-kept list is sent between `repoState`/`changeStatus` and `done`; a fresh watch publishes its first list later, as `changeStatus` does. (codex)
19. **Schema:** `.max(MAX_ENTRIES)`, a distinct-worktree refinement, and a `minute` value schema (non-negative safe integer, multiple of 60000), with valid and invalid samples and goldens. (codex)
20. **Cache keyed by file identity (dev+inode):** a counted log is re-read when its inode changes or its size drops; re-reading on every mtime change would defeat the cache, since every append changes it. (codex)
21. **Eligibility applied at publish time** from the current worktree metadata (listed, not bare, not prunable); "keep the last entry" covers only failed reads of a still-eligible worktree. (codex)
22. **`home` and env are injected by `daemon.main`** (`os.homedir()`, `process.env`); a relative `CLAUDE_CONFIG_DIR` is logged once and yields no sessions, since it names no single location. (codex)
23. **Pending key `{host, worktree}`** guards pointer and keyboard activation, cleared on reply, failure or the host leaving `connected`; the context comes from the row clicked, never from the current selection. (codex)
24. **A dedicated view method resumes**: it selects the row, sends `createTerm` with an explicit `{host, repo, worktree, op: newTab}` context, and places and activates the new tab. (codex)
25. **Test coverage listed in tasks.md**: encoding (UTF-16, over-200 hash), first-message detection and the cap, minute truncation, nearest-ancestor watching, the store reset, glyph/ring exclusivity, activation and fallback, the pending guard. (codex)
26. **Rejected (codex): bounding sessions above 1024.** Entries exist only for listed worktrees, which `repoState`/`worktreesChanged` already cap at 1024.
27. **Rejected (codex): a `daemon.server -> daemon.sessions` arrow.** `daemon.server` defines its own service interfaces (as `ChangeStatuses` for `openspec`), so it imports nothing from `daemon.sessions`.
28. **Rejected (codex): the spec additions are missing.** They are this change's daemon, protocol and web deltas.

## Risks / Trade-offs

- [Claude Code changes its log format or directory naming] → Detection silently shows no glyph. Mitigation: the rule is pinned by unit tests against the 2.1.322 behaviour, and a mismatch only hides the glyph, never shows a false one.
- [An active session's log is appended continuously] → Events every write. Mitigation: 100 ms debounce, counted files are not re-read, and `last` is truncated to the minute, so at most one message per minute per worktree.
- [The daemon's environment differs from the user's shell, e.g. `CLAUDE_CONFIG_DIR` set only in `.bashrc`] → The daemon reads `~/.claude`. Accepted: the daemon can only honour its own environment.
- [A large `projects/` directory] → Only the nearest existing ancestor (non-recursive) and each watched worktree's own project directories are watched; the directory is never listed in full.

## Migration Plan

Both protocol versions bump; an older daemon shows as `outdated` and is restarted by the existing flow.
