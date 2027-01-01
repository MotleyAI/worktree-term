## Why

A worktree on a fork contributor's branch shows neither its pull request icon nor its OpenSpec icon. The branch was fetched from `pull/N/head` and pushed to the fork's remote without an upstream, so nothing is configured for it, and the daemon assumes `origin`. Its OpenSpec change is also named unlike the branch, so the branch name finds no change.

Two parts of the daemon each work out where a branch is pushed, and they disagree: the pull request lookup and the OpenSpec push state.

## What Changes

- A branch with no configured push remote, no remote-tracking branch on `origin` and a remote-tracking branch of its name on exactly one other configured remote is treated as pushed to that remote. Its pull request is then looked up as for any branch pushed there.
- The OpenSpec state uses the same push remote and pushed branch as the pull request lookup. When git resolves no push ref, the push ref is that remote's remote-tracking branch. A change pushed by name without an upstream, to a fork or to `origin`, now reads `archived` instead of `unpushed`.
- A worktree whose branch name finds no change folder shows the one change its branch adds over the merge base with `origin`'s default branch.
- A new pure daemon element, `daemon.remotes`, holds the push remote rule for both users.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `daemon`: "Pull request status" gains the push remote found from remote-tracking branches. "OpenSpec change status" takes its push remote and pushed branch from that rule, and finds a change the branch adds when its name finds none.

## Impact

- Code: `src/daemon/remotes/` (new), `src/daemon/prs/github.ts`, `src/daemon/openspec/derive.ts` and a new module beside it for the added change.
- Architecture: `architecture/model.c4` (element and two arrows), the regenerated diagrams in `architecture/system.arc42.md` and `architecture/typescript.daemon.arc42.md`, `test/architecture/structure.test.ts`.
- Protocol and web: unchanged. `changeStatus` entries may now carry an id that is not derived from the branch name.
- Each pull request refresh still runs `gh` once and no git process per branch. A worktree whose branch name finds no change runs up to three more git processes per computation.
