## Why

The sidebar lists each repo's worktrees in the order `git worktree list` prints them: main worktree first, then by path. Worktrees kept in a second directory (e.g. some under `repo.worktrees/` and some under `repo/repo.worktrees/`) therefore come after all the others instead of between their neighbours by name, so a user scanning for a branch cannot rely on the list's order.

## What Changes

- The sidebar orders each repo's worktrees itself instead of inheriting the daemon's order: the main worktree first, then the others in label order, then gone worktrees (still with terminals) in label order.
- Label order is natural order: digit runs compare as numbers (`dev-999` before `dev-1000`), letters compare ignoring case with lowercase first on a case tie, and equal labels by path.
- The order applies within each repo's block; blocks keep today's order (this machine's repos first, then each remote host's).
- Alt+Up / Alt+Down and the default selection follow the new order, since both are defined by the sidebar's order.

## Capabilities

### New Capabilities

### Modified Capabilities
- `web`: the Worktree sidebar requirement replaces "each repo's worktrees in its daemon's order" with the label order above, and orders gone worktrees by label after their repo's listed ones.

## Impact

- `src/web/ui/sidebar.ts` (`sidebarEntries`, and the `groupRows` docstring) and its tests; view-level tests in `src/web/ui/view.test.ts`; an e2e test in `test/e2e/sidebar.spec.ts`.
- No change to the daemon, the protocol or the hub.
