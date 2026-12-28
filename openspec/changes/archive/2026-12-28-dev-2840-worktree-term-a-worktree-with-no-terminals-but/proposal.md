## Why

A sidebar worktree row without terminals shows nothing in its mark/ring slot, even when Claude Code holds a session log for it that `claude --continue` would resume, so idle worktrees that still have a conversation to go back to cannot be told apart from the rest.

## What Changes

- Each daemon detects, per watched worktree, whether its host's Claude Code config dir (`CLAUDE_CONFIG_DIR`, else `~/.claude`) holds a session log with at least one conversation message for that worktree, and the time of the newest one, observing the logs through file-system events.
- New daemon event `claudeSessions{repo, sessions}` carrying, per worktree with a resumable session, the minute of its last session; relayed to the browser like every daemon event. `DAEMON_PROTOCOL_VERSION` 15 → 16 and `BROWSER_PROTOCOL_VERSION` 20 → 21.
- A worktree row with no terminals and a resumable session shows a muted speech-bubble glyph in the mark/ring slot; its hover text gives the last session's time and says a click resumes it. Clicking it, or Enter/Space on it, opens a new active tab in that worktree running the `claude` preset's command with ` --continue` appended (`claude --continue` without such a preset).
- Once the worktree has a terminal, its mark or ring shows there as today, never the glyph.
- Remote hosts behave the same, each daemon reading its own config dir.

## Capabilities

### New Capabilities
None.

### Modified Capabilities
- `daemon`: new requirement for Claude session detection and the `claudeSessions` event, and its place in the `watchRepo` reply sequence.
- `protocol`: the daemon-to-client catalogue gains `claudeSessions`; both protocol versions bump.
- `web`: new requirement for the session glyph, its hover text and its resume action.

## Impact

- New daemon component `daemon.sessions` (`src/daemon/sessions`), wired in `daemon.main`; `daemon.server` gains a sessions service beside `prs` and `changes`.
- `src/protocol/messages.ts`, `constants.ts`, `values.ts`, `test-samples.ts`, `wire.golden.json`, `frozen.golden.json`.
- `src/web/client/store.ts`, `connection.ts`; `src/web/ui/app.tsx`, `marks.ts`, `view.ts`; `src/web/main/styles.css`.
- Architecture harnesses: `architecture/model.c4` (component and arrow), `test/architecture/dependencies.ts` (allowlist), `test/architecture/structure.test.ts`, regenerated diagrams in `system.arc42.md` and `typescript.daemon.arc42.md`.
- Old daemons show as `outdated` until updated, as on every daemon protocol bump.
