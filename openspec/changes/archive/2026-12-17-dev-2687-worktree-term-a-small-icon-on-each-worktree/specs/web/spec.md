## ADDED Requirements

### Requirement: OpenSpec change icons
A worktree row whose worktree has an entry in the latest `changeStatus` received for its repo since the repo's latest `repoState` SHALL show a change icon directly left of its pull request icon, or directly left of its attention mark or ring when it has no pull request icon. The icon SHALL be, by `state`: `active` the task-list glyph in blue; `uncommitted` and `unpushed` the archive glyph in amber; `archived` the archive glyph in purple; `conflict` the alert glyph in red. On hover the icon SHALL show one line: the change `id`, then ` · in progress · <done>/<total> tasks` for `active` (` · in progress · no tasks` when `total` is 0), ` · archived · not committed` for `uncommitted`, ` · archived · not pushed` for `unpushed`, ` · archived` for `archived`, ` · active and archived both present` for `conflict`. The icon SHALL NOT be a link: a click on it SHALL act as a click on its row. A row without an entry, a detached row and a gone row SHALL show no change icon and reserve no space for one, with pull request icons, marks and rings staying aligned at the row's right edge. Rows SHALL render without waiting for a change status, and icons SHALL appear, change and disappear as `changeStatus` messages arrive, without user action.

#### Scenario: Icons by state
- **WHEN** a repo's worktrees have change states `active`, `uncommitted`, `unpushed`, `archived`, `conflict`, and none
- **THEN** the rows show the blue task-list glyph, the amber archive glyph twice, the purple archive glyph, the red alert glyph, and no change icon

#### Scenario: In-progress hover line
- **WHEN** the user hovers the change icon of `active` change `dev-1-foo` with 7 of 9 tasks done
- **THEN** it shows `dev-1-foo · in progress · 7/9 tasks`

#### Scenario: No tasks hover line
- **WHEN** the user hovers the change icon of `active` change `dev-1-foo` with `total` 0
- **THEN** it shows `dev-1-foo · in progress · no tasks`

#### Scenario: Archived-locally hover lines
- **WHEN** the user hovers the change icons of `uncommitted` change `dev-1-foo` and `unpushed` change `dev-2-bar`
- **THEN** they show `dev-1-foo · archived · not committed` and `dev-2-bar · archived · not pushed`

#### Scenario: Placed left of the pull request icon
- **WHEN** a row has both a change icon and a pull request icon
- **THEN** the change icon sits directly left of the pull request icon, which sits directly left of the attention mark or ring

#### Scenario: Without a pull request
- **WHEN** a row has a change icon and no pull request
- **THEN** the change icon sits directly left of the attention mark or ring

#### Scenario: No change, no space
- **WHEN** a row has no change entry and another row in the same repo has one
- **THEN** the first row shows no change icon, and both rows' pull request icons, marks and rings line up at the right edge

#### Scenario: Click selects the row
- **WHEN** the user clicks the change icon of an unselected worktree
- **THEN** that worktree becomes selected and no window opens

#### Scenario: Icon follows the archive without reload
- **WHEN** a worktree's change is archived, committed and pushed while the page is open
- **THEN** its icon turns from the task-list glyph to the amber archive glyph and then to the purple one, without a reload

#### Scenario: Remote host rows
- **WHEN** a repo on a remote host has a worktree with an active change
- **THEN** its row shows the change icon as a local row would
