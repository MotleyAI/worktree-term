## MODIFIED Requirements

### Requirement: Worktree sidebar
The sidebar SHALL list the worktrees of every repo in the selected tab's group — this machine's repos first, then each remote host's in the hub's order, a host's repos in path order, each repo's worktrees with its main worktree first and the others in label order — without bare entries, each row identified by its host and path, each labelled with its branch, or `<directory name> @ <first 7 digits of head>` when detached, or the directory name when it has no head. Label order SHALL compare runs of digits as numbers and letters ignoring case, put lowercase first when two labels differ only in case, and order equal labels by path. On hover a worktree SHALL show its path, prefixed `<host>:` for a remote host's worktree, followed by one line `<preset> <id>: <status>` per terminal, or "no terminals", where the status is `waiting for input` (`state` `input`), `running` (`state` `working`), `done` (`state` `idle` and `unseen`), `idle` (`state` `idle`), `exited`, `exited with code <code>`, `killed: out of memory` (an `exit` whose `oom` is true) or `killed by <signal>`, the exit taking precedence. A prunable worktree SHALL be shown greyed and SHALL offer no new terminal. A worktree no longer listed that still has live terminals SHALL be listed after the other worktrees of its repo, in label order, marked as gone, without a checkbox, until its last terminal closes. Each listed worktree SHALL have a checkbox reflecting the daemon's checked state, and toggling it SHALL send `setChecked` to the worktree's host. A primary click anywhere in a worktree's row SHALL select it, except on its checkbox, which only toggles it; a right-click SHALL open the worktree menu without selecting. Enter or Space on a worktree's label SHALL select it. Worktree list changes SHALL show without user action.

#### Scenario: Labels
- **WHEN** worktrees are on branch `feature/x`, detached at `0123456789…` in directory `wt2`, and bare
- **THEN** the sidebar shows `feature/x` and `wt2 @ 0123456`, and no bare entry

#### Scenario: Status on hover
- **WHEN** a worktree has a terminal `probe` 3 printing continuously and a terminal `probe` 4 that exited with code 1
- **THEN** hovering it shows its path, `probe 3: running` and `probe 4: exited with code 1`

#### Scenario: Vanished worktree keeps its terminals
- **WHEN** a worktree with a running terminal is removed with `git worktree remove --force`
- **THEN** it stays listed as gone, its terminal remains usable, and it disappears after the terminal is closed

#### Scenario: Checkbox shared
- **WHEN** a worktree is checked in one page
- **THEN** it shows as checked in another page connected to the same hub

#### Scenario: The whole row selects
- **WHEN** the user clicks an unselected worktree's row at its top edge, at its bottom edge, in the space right of its label, or just above its checkbox
- **THEN** that worktree is selected

#### Scenario: The checkbox only toggles
- **WHEN** the user clicks an unselected worktree's checkbox
- **THEN** the checkbox toggles and the selected worktree does not change

#### Scenario: Right-click does not select
- **WHEN** the user right-clicks an unselected worktree's row
- **THEN** the worktree menu opens and the selected worktree does not change

#### Scenario: Keyboard selects
- **WHEN** the user focuses an unselected worktree's label and presses Enter, or another's and presses Space
- **THEN** that worktree is selected

#### Scenario: Out-of-memory status on hover
- **WHEN** a worktree has a terminal `tests` 5 whose `exit` has `signal` "SIGKILL" and `oom` true
- **THEN** hovering it shows `tests 5: killed: out of memory`

#### Scenario: Rows of every clone
- **WHEN** the selected tab holds this machine's `/r/app` with worktrees `main` and `feat`, and `box`'s `/srv/app` with worktrees `main` and `fix`
- **THEN** the sidebar lists this machine's `main` and `feat`, then `box`'s `main` and `fix`

#### Scenario: Remote path on hover
- **WHEN** a worktree `/srv/app-fix` of `box` without terminals is hovered
- **THEN** it shows `box:/srv/app-fix` and "no terminals"

#### Scenario: Checkbox goes to the row's host
- **WHEN** the user toggles the checkbox of a `box` row
- **THEN** `setChecked` goes to `box` and only that row changes

#### Scenario: Label order wherever the worktree is
- **WHEN** a repo `/r/app` on `main` has worktrees `/r/app.worktrees/b` on `egor/dev-2808` and `/r/app/app.worktrees/a` on `egor/dev-2692`
- **THEN** the sidebar lists `main`, `egor/dev-2692`, `egor/dev-2808`

#### Scenario: Main worktree first
- **WHEN** a repo's main worktree is on `zz-feature` and its other worktree is on `aa-fix`
- **THEN** the sidebar lists `zz-feature`, `aa-fix`

#### Scenario: Bare main entry
- **WHEN** a repo's main entry is bare and its worktrees are on `zed` and `abc`
- **THEN** the sidebar lists `abc`, `zed`, and no bare entry

#### Scenario: Numbers compare as numbers
- **WHEN** a repo's worktrees other than its main one are on `dev-1000` and `dev-999`
- **THEN** the sidebar lists `dev-999` before `dev-1000`

#### Scenario: Case ignored
- **WHEN** a repo's worktrees other than its main one are on `beta`, `Alpha` and `alpha`
- **THEN** the sidebar lists `alpha`, `Alpha`, `beta`

#### Scenario: Equal labels by path
- **WHEN** a repo's worktrees `/r/b/wt` and `/r/a/wt` are both detached at the same head
- **THEN** the sidebar lists `/r/a/wt` before `/r/b/wt`

#### Scenario: Gone worktrees last, in label order
- **WHEN** a repo's listed worktrees are on `main` and `feat`, and its gone worktrees with live terminals are `/r/wt-b` and `/r/wt-a`
- **THEN** the sidebar lists `main`, `feat`, `wt-a`, `wt-b`

#### Scenario: Sorted within each clone
- **WHEN** the selected tab holds this machine's `/r/app` with worktrees on `main`, `zed` and `feat`, and `box`'s `/srv/app` with worktrees on `main`, `fix` and `abc`
- **THEN** the sidebar lists this machine's `main`, `feat`, `zed`, then `box`'s `main`, `abc`, `fix`

#### Scenario: Branch switch moves the row
- **WHEN** a repo on `main` has selected worktree on `aaa` and another on `mmm`, and the selected one switches to branch `zzz`
- **THEN** the sidebar lists `main`, `mmm`, `zzz` without user action, and `zzz` stays selected

#### Scenario: Fresh tab selects the main worktree
- **WHEN** a tab without a stored selection holds one repo whose main worktree is on `zz-feature` and whose other worktree is on `aa-fix`
- **THEN** the main worktree is selected

#### Scenario: Alt+Down follows label order
- **WHEN** the repo of "Label order wherever the worktree is" has `egor/dev-2692` selected and the user presses Alt+Down
- **THEN** `egor/dev-2808` is selected
