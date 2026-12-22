## MODIFIED Requirements

### Requirement: OpenSpec change status
The daemon SHALL report for each watched repo the state of the OpenSpec change of each worktree's branch, derived only from that worktree's files and the repo's local git data, never from the network. A branch's change id SHALL be the branch name with its first `/`-terminated segment removed when it contains a `/`, and every `_` replaced by `-`; the id SHALL be looked up only when it is 1–255 characters matching `^[a-z0-9]+(-[a-z0-9]+)*$` and is not `archive`. In the worktree, the change's active folder SHALL be the directory `openspec/changes/<id>/` and its archived folder the directory `openspec/changes/archive/<date>-<id>/` whose `<date>` is `YYYY-MM-DD`, the greatest such name when there are several. A worktree SHALL have no entry when it is detached or bare, it has no `openspec/` directory, its id is not looked up, or neither folder exists. The daemon SHALL also report whether the repo uses OpenSpec: `openspec` SHALL be true exactly when at least one of the repo's worktrees that is not bare has an `openspec/` directory, a detached worktree and one whose id is not looked up included.

A worktree's `state` SHALL be: `conflict` when both folders exist; `active` when only the active folder exists, with `tasks` counting the lines of its `tasks.md` that match `^\s*[-*] \[[ xX]\] ` as `total` and those with `x` or `X` as `done` (both 0 without the file), whatever its size; otherwise, with the change paths being `openspec/specs`, the active folder and the archived folder: `uncommitted` when git reports any change to the change paths in the working tree or index, untracked files included; else `archived` when the branch's push ref exists and HEAD and it hold the same content at the change paths, the push ref being the one git resolves or, when git resolves none because `push.default` is `simple` or unset and the branch's push remote `<r>` is set and is not its upstream's remote, `refs/remotes/<r>/<b>`, as `git push` then pushes; or, without a push ref, when the default branch (`refs/remotes/<r>/HEAD`) of the branch's remote `<r>` (`branch.<b>.pushRemote`, else `remote.pushDefault`, else `branch.<b>.remote`, else `origin`) exists, holds the archived folder and lacks the active folder; else `unpushed`. The daemon's own git commands SHALL NOT write to the repository, its index included.

The daemon SHALL compute every worktree's state, and whether it has an `openspec/` directory, when the repo's watch starts, and recompute both, observed through file-system events rather than polling, within 1 s of its `openspec/` directory appearing or disappearing, whatever its branch, and of a change to its `openspec/` directory, its `openspec/changes/` and `openspec/changes/archive/` directories, its change's active folder, anything under its change's archived folder or its `openspec/specs/`, its index or HEAD, the repo's local or remote-tracking refs, or its branch; a change elsewhere in the archive SHALL NOT be needed for a correct state. At most one computation per worktree SHALL run at a time, one asked for meanwhile running once after it, and at most 4 per daemon, the others waiting in the order asked. Every process a computation starts SHALL be bounded in time (5 s) and in output, and killed when it overruns. A computation that fails SHALL keep that worktree's last state and whether it last had an `openspec/` directory, a worktree without a computation that succeeded counting as having none; a failure, or a watch the daemon cannot install, SHALL be logged on standard error and SHALL send no `error`.

The daemon SHALL keep each watched repo's states in memory while it is watched. When a computation changes the list or `openspec`, or none was sent yet since the watch started, the daemon SHALL send every watcher of the repo `changeStatus{repo, changes, openspec}` listing every worktree that has an entry. On `watchRepo` of a repo whose list it keeps, the daemon SHALL send `changeStatus` from it after `repoState` and before `done`. No reply or event other than `changeStatus` SHALL wait for a computation.

#### Scenario: Active change with task progress
- **WHEN** a watched repo's worktree is on branch `egor/dev-1-foo` and has `openspec/changes/dev-1-foo/tasks.md` with seven `- [x]` and two `- [ ]` lines
- **THEN** watchers receive `changeStatus` listing that worktree with `id` "dev-1-foo", `state` "active" and `tasks` {done: 7, total: 9}

#### Scenario: Task list edited
- **WHEN** a `- [ ]` line of that `tasks.md` is changed to `- [x]`
- **THEN** within 1 s watchers receive `changeStatus` with `tasks` {done: 8, total: 9}

#### Scenario: Large task list counted in full
- **WHEN** a change's `tasks.md` is 3 MiB long with its last line `- [x] last`
- **THEN** that line is counted in `done` and `total`

#### Scenario: Branch without a user segment
- **WHEN** a worktree is on branch `dev_2_bar` and has `openspec/changes/dev-2-bar/`
- **THEN** its entry has `id` "dev-2-bar"

#### Scenario: No OpenSpec, no entry
- **WHEN** a worktree has no `openspec/` directory, or its branch's change has neither folder, or it is detached
- **THEN** `changeStatus` lists no entry for it

#### Scenario: Invalid id not looked up
- **WHEN** a worktree is on branch `egor/DEV-3-Baz` and has `openspec/changes/DEV-3-Baz/`
- **THEN** `changeStatus` lists no entry for it

#### Scenario: Reserved id not looked up
- **WHEN** a worktree is on branch `egor/archive` and `openspec/changes/archive/` holds archived changes
- **THEN** `changeStatus` lists no entry for it

#### Scenario: Both folders present
- **WHEN** a worktree has both `openspec/changes/dev-1-foo/` and `openspec/changes/archive/2026-12-16-dev-1-foo/`
- **THEN** its entry has `state` "conflict"

#### Scenario: Archive not committed
- **WHEN** `openspec archive dev-1-foo` has run in a worktree and nothing was committed
- **THEN** within 1 s its entry has `state` "uncommitted"

#### Scenario: Merged specs not committed
- **WHEN** the archive's folder move is committed but a file under `openspec/specs/` it changed is not
- **THEN** its entry has `state` "uncommitted"

#### Scenario: Archive committed, not pushed
- **WHEN** the archive is committed and the branch's push ref is behind it
- **THEN** within 1 s of the commit its entry has `state` "unpushed"

#### Scenario: Archive pushed
- **WHEN** the branch is then pushed
- **THEN** within 1 s its entry has `state` "archived"

#### Scenario: Unrelated unpushed commit
- **WHEN** an archived change is pushed and a later commit touching only `src/` is not
- **THEN** its entry has `state` "archived"

#### Scenario: Edit inside the archived folder
- **WHEN** a file under an archived, pushed change's `openspec/changes/archive/2026-12-16-dev-1-foo/` is edited
- **THEN** within 1 s its entry has `state` "uncommitted"

#### Scenario: Pushed to another remote
- **WHEN** the branch's push remote is `fork`, the archive is pushed there and `origin`'s copy of the branch is behind
- **THEN** its entry has `state` "archived"

#### Scenario: Merged and branch deleted
- **WHEN** the branch has no push ref because its remote branch was deleted after merge and pruned, and its remote's default branch holds the archived folder and not the active one
- **THEN** its entry has `state` "archived"

#### Scenario: Never pushed
- **WHEN** an archived, committed branch has no push ref and its remote's default branch lacks the archived folder
- **THEN** its entry has `state` "unpushed"

#### Scenario: Newest archive counts
- **WHEN** a worktree has `openspec/changes/archive/2026-11-01-dev-1-foo/` and `openspec/changes/archive/2026-12-16-dev-1-foo/`
- **THEN** its state is derived from `2026-12-16-dev-1-foo`

#### Scenario: Reftable repository
- **WHEN** a watched repo uses the reftable ref format and an archived change is committed, then pushed
- **THEN** its entry becomes "unpushed", then "archived", each within 1 s

#### Scenario: Linked and main worktrees
- **WHEN** an archive is staged with `git add` in the main worktree and in a linked worktree
- **THEN** each entry is recomputed within 1 s

#### Scenario: Own git commands write nothing
- **WHEN** the daemon computes a worktree's state
- **THEN** the worktree's index file is not modified and no further computation follows from it

#### Scenario: Status served from memory
- **WHEN** a second connection watches a repo whose change states the daemon keeps
- **THEN** it receives `changeStatus` after `repoState` and before `done`

#### Scenario: No change, no event
- **WHEN** a recomputation yields the same list and the same `openspec` as kept
- **THEN** no `changeStatus` is sent

#### Scenario: Bounded concurrency
- **WHEN** a repo with 40 worktrees is watched and git hangs
- **THEN** at most 4 computations run at a time, each git process is killed after 5 s, and `repoState` and `done` still arrive at once

#### Scenario: Failed computation keeps the state
- **WHEN** a computation fails after a state was sent
- **THEN** no `changeStatus` and no `error` is sent, and the kept state and the kept `openspec` are sent to a later watcher

#### Scenario: OpenSpec without a change
- **WHEN** a watched repo's only worktree is on branch `main`, has an `openspec/` directory and no change folder
- **THEN** watchers receive `changeStatus` with `changes` empty and `openspec` true

#### Scenario: Repo without OpenSpec
- **WHEN** no worktree of a watched repo has an `openspec/` directory
- **THEN** watchers receive `changeStatus` with `changes` empty and `openspec` false

#### Scenario: Detached worktree counts
- **WHEN** the only worktree of a watched repo that has an `openspec/` directory is detached
- **THEN** `changeStatus` has `openspec` true and no entry for it

#### Scenario: Branch that is not looked up counts
- **WHEN** the only worktree of a watched repo that has an `openspec/` directory is on branch `egor/DEV-3-Baz`
- **THEN** `changeStatus` has `openspec` true and no entry for it

#### Scenario: Bare repository does not count
- **WHEN** a watched bare repo holds a directory `openspec/` and none of its other worktrees has one
- **THEN** `changeStatus` has `openspec` false

#### Scenario: Flag follows the directory
- **WHEN** `openspec/` is created in a worktree of a watched repo that had none, in a worktree on a branch, in a detached one and in one on branch `egor/DEV-3-Baz`, and is later removed
- **THEN** within 1 s of the creation watchers receive `changeStatus` with `changes` empty and `openspec` true, and within 1 s of the removal one with `openspec` false

#### Scenario: Flag alone changes
- **WHEN** a repo's list stays empty and its `openspec` changes
- **THEN** `changeStatus` is sent

#### Scenario: One of several worktrees loses the directory
- **WHEN** two worktrees of a watched repo have an `openspec/` directory and one of them loses it
- **THEN** `openspec` stays true and no `changeStatus` is sent for it

#### Scenario: Failed computation keeps the flag
- **WHEN** a worktree's computation fails after `openspec` true was sent because of that worktree, or after `openspec` false was sent
- **THEN** no `changeStatus` is sent and a later watcher receives the same `openspec`

#### Scenario: First computation fails
- **WHEN** the first computation of a repo's only worktree fails
- **THEN** watchers receive `changeStatus` with `changes` empty and `openspec` false
