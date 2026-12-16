## Why

The `/la:pr` flow archives a branch's OpenSpec change on the PR branch before merge, so the spec update lands in the
same PR as the code. Nothing in the sidebar shows whether that step is done: a green PR may still need its archive,
and an archived change may not be committed or pushed yet.

## What Changes

- The daemon derives, for each worktree of a watched repo, the state of the OpenSpec change its branch maps to
  (`active` with task progress, `uncommitted`, `unpushed`, `archived`, or `conflict` when both the active and an
  archived folder exist), from the worktree's files and local git refs only, observed by file-system events.
- New daemon event `changeStatus{repo, changes}`, forwarded by the hub like every daemon event. **BREAKING** (wire):
  `DAEMON_PROTOCOL_VERSION` 13 → 14 and `BROWSER_PROTOCOL_VERSION` 17 → 18.
- Each worktree row shows a change icon directly left of its PR icon (or of its attention mark without one), with a
  hover line naming the change id and its status.
- Repos without `openspec/` in the worktree, and la's stealth private store, show no icon.

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

- `daemon`: new requirement "OpenSpec change status"; the handshake scenario names `DAEMON_PROTOCOL_VERSION`
  instead of a stale literal.
- `protocol`: versions 14 and 18; the daemon-to-client message list gains `changeStatus`, with its schema.
- `web`: new requirement "OpenSpec change icons".

## Impact

- New daemon component `daemon.openspec` (`src/daemon/openspec/`), wired by `daemon.main`; `daemon.server` gains a
  change-status service interface, like pull request statuses.
- `src/protocol/messages.ts`, `constants.ts`, values, test samples and the wire golden.
- `src/web/client` store and connection, `src/web/ui` (a `changes.ts` beside `prs.ts`, the row in `app.tsx`), styles.
- `architecture/model.c4` (new component and arrow), `test/architecture/dependencies.ts` allowlist and
  `structure.test.ts` unit list, regenerated diagrams in `system.arc42.md` and `typescript.daemon.arc42.md`.
- Every daemon must be restarted by the hub on upgrade (version bump), as for any wire change.
