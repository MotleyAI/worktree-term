## Why

The sidebar header spends its first slot on the word "Worktrees", which tells the user nothing. Since DEV-2687 each worktree row can show an OpenSpec change icon, but there is no way to list only the worktrees in one change state, for example every worktree whose change is archived and can be deleted.

## What Changes

- Remove the "Worktrees" title from the sidebar header. The name search and the "Starred" and "Open" switches move up into its place.
- Add five glyph-only toggles to the sidebar header, one per change icon kind and one for rows without an icon: in progress, archived but not committed or not pushed, archived, conflict, no icon. While one or more are on, the sidebar lists only the worktrees whose icon kind matches any of them, combined with "Starred", "Open" and the name search. Each repo tab keeps its own settings per browser.
- Show the toggles only in a tab that has a repo using OpenSpec. The daemon reports this: `changeStatus` gains a boolean `openspec`, true when a non-bare worktree of the repo has an `openspec/` directory.
- **BREAKING** (wire): `changeStatus` becomes `{repo, changes, openspec}`. `DAEMON_PROTOCOL_VERSION` goes from 14 to 15 and `BROWSER_PROTOCOL_VERSION` from 19 to 20. A remote host shows as outdated until its daemon is updated.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `web`: the sidebar header loses its title; a new requirement covers the change filter toggles; the filter, name search, selection and keyboard requirements name the toggles where they describe the listed worktrees.
- `daemon`: the OpenSpec change status requirement also reports whether the repo has an `openspec/` directory.
- `protocol`: `changeStatus` carries `openspec`; both protocol versions rise.

## Impact

- `src/protocol`: the `changeStatus` schema, both version constants, the wire golden.
- `src/daemon/openspec`, `src/daemon/server`: deriving, keeping and sending the flag.
- `src/web/client`: the store keeps the flag per repo.
- `src/web/ui`, `src/web/main/styles.css`: the header, the toggles, the list filter and its storage.
- Tests in `src/**`, `test/process/daemon-openspec.test.ts`, `test/e2e/sidebar.spec.ts`, `test/e2e/changes.spec.ts`, `test/e2e/keyboard.spec.ts`.
- No architecture model or arc42 change.
