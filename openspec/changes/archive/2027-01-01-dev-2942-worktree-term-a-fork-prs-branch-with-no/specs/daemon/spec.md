## MODIFIED Requirements

### Requirement: Pull request status
The daemon SHALL report for each watched repo the pull request of each worktree branch, fetched with the `gh` CLI found on its `PATH`. A remote's GitHub repository SHALL be the one its URL names, in the form `https://<host>/<owner>/<name>`, `<user>@<host>:<owner>/<name>` or `ssh://[<user>@]<host>[:<port>]/<owner>/<name>`, each with or without a `.git` suffix, an SSH host being resolved to its real host name through the user's SSH configuration. The repo's GitHub repository SHALL be `origin`'s. A worktree's branch `<b>` SHALL be pushed to its push remote: the one git resolves (`branch.<b>.pushRemote`, else `remote.pushDefault`, else `branch.<b>.remote`); else, when the repo has no remote-tracking branch `refs/remotes/origin/<b>` and exactly one other configured remote `<r>` has a remote-tracking branch `refs/remotes/<r>/<b>`, that remote; else `origin`. Its pushed branch SHALL be `<x>` when the effective `push.default` is `upstream` or `tracking`, `branch.<b>.remote` is its push remote and `branch.<b>.merge` has exactly one value, `refs/heads/<x>`; otherwise it SHALL be `<b>`, whatever `<b>` tracks. Its push repository SHALL be its push remote's GitHub repository. A branch whose push remote is not a configured remote, whose push remote's URL has none of the forms above, or whose push repository is on another host than the repo's GitHub repository (hosts compared ignoring case) SHALL have no push repository. A detached or bare worktree SHALL have none either. A branch's candidates SHALL be the pull requests whose head is its pushed branch of its push repository, also after that branch was deleted on GitHub, and that belong to the repo's GitHub repository or to the repository it is a fork of. Repositories SHALL be compared ignoring case, each by the name GitHub gives it. A pull request of any other repository, whose head is in another repository, or whose head repository no longer exists, SHALL never be a candidate, and a branch without a push repository SHALL have no candidates. A push repository other than the repo's GitHub repository that GitHub does not resolve for the user SHALL give its branches no candidates. Of several candidates, the most recently updated open or draft one SHALL be chosen, else the most recently updated one. A status SHALL give the pull request's number and URL, its `state` (`draft` for an open draft), its `checks` from its head commit's combined check status (`failing` for failure or error, `pending` for pending or expected, `passing` for success, `none` without checks), `conflicts` true exactly when GitHub reports it conflicting with its base, and its `review` decision (`approved`, `changes-requested`, `review-required`, or null without one).

The daemon SHALL refresh a repo's statuses with one request, whatever the number of worktrees and push repositories: when its watch starts, when its set of worktree paths with their branches changes, and every 60 s (or `WTD_PR_INTERVAL_MS` when that is a positive integer, capped at 2147483647 ms) while it is watched. A change of `head`, `locked` or `prunable` alone SHALL NOT refresh it, and a repo no connection watches SHALL NOT be refreshed. At most one refresh per repo SHALL run at a time: a refresh asked for while one runs SHALL run once after it, and a timed refresh due while one runs SHALL be skipped. At most 4 refreshes SHALL run at a time per daemon, the others waiting in the order asked; a waiting refresh of a repo no longer watched SHALL be dropped. Every process a refresh starts SHALL be bounded in time (20 s for `gh`, 5 s for any other) and killed when it overruns.

A refresh SHALL succeed with no pull requests when the repo has no `origin`, `origin`'s URL has none of the forms above, `gh` is missing, or `gh` reports no login for the host. A refresh whose response reports only that GitHub does not resolve push repositories other than the repo's GitHub repository SHALL succeed. A refresh that times out, fails otherwise, or returns a response that does not parse SHALL change nothing and SHALL send no `error`. The daemon SHALL keep each repo's last successful statuses in memory while it runs, also after the repo is no longer watched. When a refresh succeeds with statuses that differ from those kept, or none are kept yet, the daemon SHALL send every watcher of the repo `prStatus{repo, prs}` listing the status of every branch that has a pull request. On `watchRepo` of a repo whose statuses it keeps, the daemon SHALL send `prStatus` from them after `repoState` and before `done`. No reply or event other than `prStatus` SHALL wait for a refresh.

#### Scenario: Status of an open pull request
- **WHEN** a watched repo's worktree is on branch `feature/x`, pushed to a GitHub `origin`, with an open pull request #12 whose checks fail
- **THEN** watchers receive `prStatus` listing `feature/x` with `number` 12, `state` "open" and `checks` "failing"

#### Scenario: Open pull request preferred
- **WHEN** branch `feature/x` has a closed pull request updated today and an open one updated last week
- **THEN** the status lists the open one

#### Scenario: Pull request into the parent repository
- **WHEN** `origin` is a fork and branch `feature/x` of `origin` has a pull request into the repository it is a fork of
- **THEN** the status lists that pull request

#### Scenario: Merged pull request after its branch was deleted
- **WHEN** branch `feature/x`'s pull request was merged and the branch deleted on GitHub
- **THEN** the status lists it with `state` "merged"

#### Scenario: Same branch name in another fork
- **WHEN** a pull request from another fork has head branch `feature/x` and `origin`'s `feature/x` has none
- **THEN** the status lists no pull request for `feature/x`

#### Scenario: Pull request in another repository
- **WHEN** `origin`'s `main` is the head of a merged pull request into a fork of the `origin` repository, and of none into `origin` or its parent
- **THEN** the status lists no pull request for `main`

#### Scenario: Pull request found past others of the same head
- **WHEN** `origin`'s `feature/x` is the head of five pull requests into other repositories, all updated more recently than its one pull request into `origin`
- **THEN** the status lists the pull request into `origin`

#### Scenario: Upstream names another branch
- **WHEN** a worktree's branch `feature/y` was created from `origin/main` with tracking and never pushed, `push.default` is unset, and `origin`'s `main` has a merged pull request
- **THEN** the status lists no pull request for `feature/y`

#### Scenario: Pushed to the upstream's name
- **WHEN** `push.default` is `upstream`, a worktree's branch `wip` tracks `origin/feature/x`, and `feature/x` has pull request #12
- **THEN** the status lists `wip` with `number` 12

#### Scenario: Several upstream branches
- **WHEN** `push.default` is `upstream` and a worktree's branch `multi` has two `branch.multi.merge` values
- **THEN** the daemon asks GitHub for the pull requests of `multi`

#### Scenario: Pushed to origin while tracking another remote
- **WHEN** a worktree's branch `feature/x` tracks `upstream/feature/x` and `branch.feature/x.pushRemote` or `remote.pushDefault` is `origin`, and `origin`'s `feature/x` has a pull request
- **THEN** the status lists that pull request for `feature/x`

#### Scenario: Branch tracking another remote
- **WHEN** a worktree's branch `feature/x` tracks `upstream/feature/x` of a GitHub repository on `origin`'s host, neither `branch.feature/x.pushRemote` nor `remote.pushDefault` is set, `upstream`'s `feature/x` has pull request #9 into `origin`, and `origin`'s `feature/x` has pull request #3
- **THEN** the status lists `feature/x` with `number` 9

#### Scenario: Branch pushed to another remote
- **WHEN** a worktree's branch `feature/x` tracks `origin/feature/x`, `branch.feature/x.pushRemote` is `fork`, `fork`'s `feature/x` has pull request #9 into `origin`, and `origin`'s `feature/x` has pull request #3
- **THEN** the status lists `feature/x` with `number` 9

#### Scenario: Branch pushed to a fork
- **WHEN** a worktree's branch `anismiles/graphql-parameters` has `branch.anismiles/graphql-parameters.remote` `anismiles`, whose URL is `https://github.com/anismiles/slayer.git`, `push.default` is unset, and pull request #768 into `origin` has head `anismiles/slayer:anismiles/graphql-parameters`
- **THEN** the status lists `anismiles/graphql-parameters` with `number` 768

#### Scenario: Fork branch with nothing configured
- **WHEN** a worktree's branch `anismiles/cli-format-box` has no `branch.anismiles/cli-format-box.remote` and no push remote, `push.default` is unset, the repo has `refs/remotes/anismiles/anismiles/cli-format-box` and no `refs/remotes/origin/anismiles/cli-format-box`, remote `anismiles` has URL `https://github.com/anismiles/slayer.git`, and pull request #882 into `origin` has head `anismiles/slayer:anismiles/cli-format-box`
- **THEN** the status lists `anismiles/cli-format-box` with `number` 882

#### Scenario: Same branch on several other remotes
- **WHEN** a worktree's branch `feature/x` has nothing configured, the repo has `refs/remotes/fork-a/feature/x` and `refs/remotes/fork-b/feature/x` and no `refs/remotes/origin/feature/x`, and `fork-a`'s `feature/x` has a pull request into `origin`
- **THEN** the status lists no pull request for `feature/x`

#### Scenario: Branch on no remote
- **WHEN** a worktree's branch `feature/x` has nothing configured, no remote has a remote-tracking branch `feature/x`, and a fork's `feature/x` has a pull request into `origin`
- **THEN** the status lists no pull request for `feature/x`

#### Scenario: Branch on origin and on a fork
- **WHEN** a worktree's branch `feature/x` has nothing configured, the repo has `refs/remotes/origin/feature/x` and `refs/remotes/fork/feature/x`, `origin`'s `feature/x` has pull request #3 and `fork`'s `feature/x` has pull request #9 into `origin`
- **THEN** the status lists `feature/x` with `number` 3

#### Scenario: Configured remote wins over another remote's branch
- **WHEN** a worktree's branch `feature/x` has `branch.feature/x.remote` `origin`, the repo has `refs/remotes/fork/feature/x` and no `refs/remotes/origin/feature/x`, and `fork`'s `feature/x` has pull request #9 into `origin`
- **THEN** the status lists no pull request for `feature/x`

#### Scenario: Remote-tracking branch of a longer name
- **WHEN** a worktree's branch `b` has nothing configured, remote `a` is configured, no remote `a/x` is, and the repo's only remote-tracking branch ending in `/b` is `refs/remotes/a/x/b`
- **THEN** the daemon asks GitHub for `origin`'s `b`, and nothing of `a`'s repository for it

#### Scenario: Unconfigured branch found on a remote of another host
- **WHEN** a worktree's branch `feature/x` has nothing configured and its only remote-tracking branch is `refs/remotes/lab/feature/x`, `lab`'s URL being `https://gitlab.com/acme/app`
- **THEN** the status lists no pull request for it, and the request to GitHub asks nothing of that remote's repository

#### Scenario: One request with an unconfigured fork branch
- **WHEN** a watched repo has a worktree pushed to `origin` and one whose branch has nothing configured and is found on a fork remote
- **THEN** `gh` runs once per refresh

#### Scenario: Fork pushed to the upstream's name
- **WHEN** `push.default` is `upstream`, a worktree's branch `wip` tracks `fork/feature/x`, and `fork`'s `feature/x` has pull request #9 into `origin`
- **THEN** the status lists `wip` with `number` 9

#### Scenario: Same branch name in another fork than the push remote
- **WHEN** a worktree's branch `feature/x` is pushed to remote `fork-a`, `fork-a`'s `feature/x` has no pull request, and another fork's `feature/x` has a pull request into `origin`
- **THEN** the status lists no pull request for `feature/x`

#### Scenario: Same branch name pushed to two repositories
- **WHEN** two worktrees' branches `feature/x` and `wip` are pushed as `feature/x`, the first to `origin` and the second to `fork`, and each repository's `feature/x` has its own pull request into `origin`
- **THEN** the status lists each branch with its own repository's pull request

#### Scenario: Fork pull request found past others of the same head
- **WHEN** a worktree's branch is pushed to `fork`'s `main`, which has a pull request into `origin`, and five pull requests into `origin` headed by other forks' `main` were updated more recently
- **THEN** the status lists `fork`'s pull request

#### Scenario: Fork branch deleted after merge
- **WHEN** a worktree's branch is pushed to `fork`'s `feature/x`, whose pull request into `origin` was merged, and `fork`'s `feature/x` was deleted on GitHub
- **THEN** the status lists it with `state` "merged"

#### Scenario: Push remote naming origin's repository
- **WHEN** a worktree's branch `feature/x` is pushed to remote `mine`, whose URL names `origin`'s repository, and `origin`'s `feature/x` has pull request #12
- **THEN** the status lists `feature/x` with `number` 12

#### Scenario: Push remote on another host
- **WHEN** a worktree's branch is pushed to a remote whose URL is `https://gitlab.com/acme/app` or names a GitHub host other than `origin`'s
- **THEN** the status lists no pull request for it, and the request to GitHub asks nothing of that remote's repository

#### Scenario: Push remote not configured
- **WHEN** a worktree's branch `feature/x` has `branch.feature/x.pushRemote` naming no configured remote
- **THEN** the status lists no pull request for `feature/x`, and the refresh succeeds

#### Scenario: Push repository GitHub does not resolve
- **WHEN** a worktree's branch is pushed to a fork that was deleted or that the user cannot see, another worktree's branch pushed to a resolvable fork has pull request #9, and a third pushed to `origin` has pull request #12
- **THEN** watchers receive `prStatus` listing #9 and #12 and nothing for the first branch, and no `error`

#### Scenario: Unresolved push repository alongside another failure
- **WHEN** GitHub reports that it does not resolve a fork a worktree's branch is pushed to and also reports an error for `origin`'s repository
- **THEN** the refresh fails: no `prStatus` and no `error` is sent, and the kept statuses stay

#### Scenario: One request with forks
- **WHEN** a watched repo's worktrees are pushed to `origin` and to three forks
- **THEN** `gh` runs once per refresh

#### Scenario: One request per refresh
- **WHEN** a repo with 58 worktrees on distinct branches is watched
- **THEN** `gh` runs once for the first refresh, and once per later refresh

#### Scenario: Second connection served from memory
- **WHEN** a second connection watches a repo whose statuses the daemon keeps
- **THEN** it receives `prStatus` after `repoState` and before `done`, and `gh` does not run

#### Scenario: Branch change refreshes
- **WHEN** `git worktree add` adds a worktree on a new branch to a watched repo
- **THEN** `gh` runs again without waiting for the interval

#### Scenario: Commit does not refresh
- **WHEN** a commit is made in a watched worktree
- **THEN** `gh` does not run before the interval elapses

#### Scenario: Status change sent within an interval
- **WHEN** a pull request's state changes on GitHub while its repo is watched
- **THEN** watchers receive the new `prStatus` within one interval

#### Scenario: No change, no event
- **WHEN** a refresh finds the same statuses as kept
- **THEN** no `prStatus` is sent

#### Scenario: Unwatched repo not refreshed
- **WHEN** the last connection unwatches a repo
- **THEN** `gh` no longer runs for it

#### Scenario: Missing gh or login
- **WHEN** `gh` is missing on the host, or reports no login for the repo's GitHub host
- **THEN** watchers receive `prStatus` with no pull requests, and never an `error`

#### Scenario: Origin removed
- **WHEN** a watched repo whose statuses list pull requests loses its `origin` remote and refreshes
- **THEN** watchers receive `prStatus` with no pull requests

#### Scenario: Failed refresh keeps the status
- **WHEN** `gh` exits with an error or times out after statuses were sent
- **THEN** no `prStatus` and no `error` is sent, and the kept statuses are sent to a later watcher

#### Scenario: Hanging gh delays nothing
- **WHEN** `gh` never returns
- **THEN** `watchRepo` still gets `repoState` and `done` at once, `worktreesChanged` still arrives within 250 ms of `git worktree add`, and `gh` is killed after 20 s

#### Scenario: Bounded concurrency
- **WHEN** a connection watches 10 repos at once and `gh` hangs
- **THEN** at most 4 `gh` processes run at a time

### Requirement: OpenSpec change status
The daemon SHALL report for each watched repo the state of the OpenSpec change of each worktree's branch, derived only from that worktree's files and the repo's local git data, never from the network. A branch's named id SHALL be the branch name with its first `/`-terminated segment removed when it contains a `/`, every `_` replaced by `-`, and every run of `-` collapsed to one; it SHALL be looked up only when it is a valid id: 1–255 characters matching `^[a-z0-9]+(-[a-z0-9]+)*$` and not `archive`. In the worktree, an id's active folder SHALL be the directory `openspec/changes/<id>/` and its archived folder the directory `openspec/changes/archive/<date>-<id>/` whose `<date>` is `YYYY-MM-DD`, the greatest such name when there are several. The worktree's change SHALL be its branch's named id when that is looked up and has either folder. Otherwise it SHALL be the branch's added id: the one valid id that has, in the worktree, an active folder or a dated archive folder at a path that is not a directory in the base commit, the base commit being the merge base of HEAD and `origin`'s default branch (`refs/remotes/origin/HEAD`); a branch SHALL have no added id when several valid ids have such a folder, when none has, or when there is no base commit. A worktree SHALL have no entry when it is detached or bare, it has no `openspec/` directory, or it has no change. The daemon SHALL also report whether the repo uses OpenSpec: `openspec` SHALL be true exactly when at least one of the repo's worktrees that is not bare has an `openspec/` directory, a detached worktree and one whose id is not looked up included.

A worktree's `state` SHALL be: `conflict` when both folders exist; `active` when only the active folder exists, with `tasks` counting the lines of its `tasks.md` that match `^\s*[-*] \[[ xX]\] ` as `total` and those with `x` or `X` as `done` (both 0 without the file), whatever its size; otherwise, with the change paths being `openspec/specs`, the active folder and the archived folder: `uncommitted` when git reports any change to the change paths in the working tree or index, untracked files included; else `archived` when the branch's push ref exists and HEAD and it hold the same content at the change paths, the push ref being the one git resolves or, when git resolves none, `refs/remotes/<r>/<x>` for its push remote `<r>` and its pushed branch `<x>`, both as under Pull request status; or, without a push ref, when the default branch (`refs/remotes/<r>/HEAD`) of that push remote `<r>` exists, holds the archived folder and lacks the active folder; else `unpushed`. The daemon's own git commands SHALL NOT write to the repository, its index included.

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

#### Scenario: Runs of separators collapse
- **WHEN** a worktree is on branch `egor/dev-4-with-__x_-y` and has `openspec/changes/dev-4-with-x-y/`
- **THEN** its entry has `id` "dev-4-with-x-y"

#### Scenario: No OpenSpec, no entry
- **WHEN** a worktree has no `openspec/` directory, or it has no change, or it is detached
- **THEN** `changeStatus` lists no entry for it

#### Scenario: Invalid id not looked up
- **WHEN** a worktree is on branch `egor/DEV-3-Baz` and has `openspec/changes/DEV-3-Baz/`
- **THEN** `changeStatus` lists no entry for it

#### Scenario: Reserved id not looked up
- **WHEN** a worktree is on branch `egor/archive` and `openspec/changes/archive/` holds archived changes, each also a directory in the base commit
- **THEN** `changeStatus` lists no entry for it

#### Scenario: Change named unlike the branch
- **WHEN** a worktree is on branch `anismiles/cli-format-box`, has no folder for `cli-format-box`, and has `openspec/changes/archive/2026-12-30-cli-box-table/`, which is not in the base commit, every other change folder being a directory there
- **THEN** its entry has `id` "cli-box-table" and the state of that change

#### Scenario: New change folder on a branch named unlike it
- **WHEN** `openspec/changes/cli-box-table/` with a `tasks.md` of one `- [x]` and two `- [ ]` lines is created, uncommitted, in a worktree on branch `anismiles/cli-format-box` that had no change
- **THEN** within 1 s watchers receive `changeStatus` listing it with `id` "cli-box-table", `state` "active" and `tasks` {done: 1, total: 3}

#### Scenario: Added change replaced by another
- **WHEN** the only added change folder of a worktree is removed and a folder for another valid id is created
- **THEN** within 1 s its entry has the other `id`

#### Scenario: Branch adding two changes
- **WHEN** a worktree whose named id has no folder has `openspec/changes/one/` and `openspec/changes/two/`, neither in the base commit
- **THEN** `changeStatus` lists no entry for it

#### Scenario: Named change wins over an added one
- **WHEN** a worktree on branch `egor/dev-1-foo` has `openspec/changes/dev-1-foo/` and `openspec/changes/other/`, neither in the base commit
- **THEN** its entry has `id` "dev-1-foo"

#### Scenario: Change already in the base commit
- **WHEN** every change folder of a worktree whose named id has no folder is a directory in the base commit
- **THEN** `changeStatus` lists no entry for it

#### Scenario: File in the base commit where the folder is
- **WHEN** the base commit holds a file or a symbolic link at `openspec/changes/cli-box-table` and the worktree has the directory `openspec/changes/cli-box-table/`
- **THEN** `cli-box-table` counts as added

#### Scenario: No default branch of origin
- **WHEN** the repo has no `refs/remotes/origin/HEAD`, or HEAD and it share no commit, and a worktree whose named id has no folder has one other change folder
- **THEN** `changeStatus` lists no entry for it

#### Scenario: Added change on a branch that is not looked up
- **WHEN** a worktree on branch `egor/DEV-3-Baz` has `openspec/changes/fix-baz/`, not in the base commit, and no other change folder that is not there
- **THEN** its entry has `id` "fix-baz"

#### Scenario: Added change both active and archived
- **WHEN** a worktree's added id has both its active folder and an archived folder
- **THEN** its entry has `state` "conflict"

#### Scenario: Added change archived twice
- **WHEN** a worktree's added id has archived folders dated `2026-11-01` and `2026-12-16`
- **THEN** its state is derived from the `2026-12-16` folder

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

#### Scenario: Pushed to a fork with nothing configured
- **WHEN** an archived, committed branch `<b>` has nothing configured, the repo has `refs/remotes/fork/<b>` and no `refs/remotes/origin/<b>`, and `refs/remotes/fork/<b>` holds the archive
- **THEN** its entry has `state` "archived", and "unpushed" while `refs/remotes/fork/<b>` is behind the archive

#### Scenario: Pushed to origin with nothing configured
- **WHEN** an archived, committed branch `<b>` has nothing configured and was pushed with `git push origin <b>`
- **THEN** its entry has `state` "archived", and "unpushed" once a later commit changes the change paths

#### Scenario: Pushed by name while tracking another branch
- **WHEN** an archived, committed branch `feature/y` tracks `origin/main`, `push.default` is unset, and `refs/remotes/origin/feature/y` holds the archive
- **THEN** its entry has `state` "archived"

#### Scenario: Tracking another branch and never pushed
- **WHEN** an archived, committed branch `feature/y` tracks `origin/main`, the repo has no `refs/remotes/origin/feature/y`, and `origin`'s default branch lacks the archived folder
- **THEN** its entry has `state` "unpushed"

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
