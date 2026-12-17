## MODIFIED Requirements

### Requirement: Pull request status
The daemon SHALL report for each watched repo the pull request of each worktree branch, fetched with the `gh` CLI found on its `PATH`. A remote's GitHub repository SHALL be the one its URL names, in the form `https://<host>/<owner>/<name>`, `<user>@<host>:<owner>/<name>` or `ssh://[<user>@]<host>[:<port>]/<owner>/<name>`, each with or without a `.git` suffix, an SSH host being resolved to its real host name through the user's SSH configuration. The repo's GitHub repository SHALL be `origin`'s. A worktree's branch `<b>` SHALL be pushed to its push remote as git resolves it (`branch.<b>.pushRemote`, else `remote.pushDefault`, else `branch.<b>.remote`), or to `origin` when none is set. Its pushed branch SHALL be `<x>` when the effective `push.default` is `upstream` or `tracking`, `branch.<b>.remote` is its push remote and `branch.<b>.merge` has exactly one value, `refs/heads/<x>`; otherwise it SHALL be `<b>`, whatever `<b>` tracks. Its push repository SHALL be its push remote's GitHub repository. A branch whose push remote is not a configured remote, whose push remote's URL has none of the forms above, or whose push repository is on another host than the repo's GitHub repository (hosts compared ignoring case) SHALL have no push repository. A detached or bare worktree SHALL have none either. A branch's candidates SHALL be the pull requests whose head is its pushed branch of its push repository, also after that branch was deleted on GitHub, and that belong to the repo's GitHub repository or to the repository it is a fork of. Repositories SHALL be compared ignoring case, each by the name GitHub gives it. A pull request of any other repository, whose head is in another repository, or whose head repository no longer exists, SHALL never be a candidate, and a branch without a push repository SHALL have no candidates. A push repository other than the repo's GitHub repository that GitHub does not resolve for the user SHALL give its branches no candidates. Of several candidates, the most recently updated open or draft one SHALL be chosen, else the most recently updated one. A status SHALL give the pull request's number and URL, its `state` (`draft` for an open draft), its `checks` from its head commit's combined check status (`failing` for failure or error, `pending` for pending or expected, `passing` for success, `none` without checks), `conflicts` true exactly when GitHub reports it conflicting with its base, and its `review` decision (`approved`, `changes-requested`, `review-required`, or null without one).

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
