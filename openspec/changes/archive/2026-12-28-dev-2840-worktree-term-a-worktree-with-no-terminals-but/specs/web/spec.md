## ADDED Requirements

### Requirement: Claude session glyph
A worktree row that is neither gone nor prunable, whose worktree has no terminals and has an entry in the latest `claudeSessions` received for its repo since the repo's latest `repoState`, SHALL show a session glyph — an outline speech bubble in the muted text colour — in the place of the attention mark and ring, at the row's right edge, with pull request and change icons staying directly left of it. A row whose worktree has at least one terminal SHALL show its mark or ring there and never the session glyph. On hover the glyph SHALL show `Claude session · last <YYYY-MM-DD HH:MM> · click to resume with claude --continue`, the time being the entry's `last` in the browser's local time zone. The glyph SHALL be a button labelled with that text. Clicking it, or pressing Enter or Space on it, SHALL select its row and send to the row's host `createTerm` for its worktree with preset `claude`, the size a new tab would have, and, when a preset named `claude` with a non-null command is configured, that command followed by ` --continue` and that preset's memory limits, otherwise the command `claude --continue` and no memory limits; once `termCreated` arrives the terminal SHALL open as a new active tab of that worktree. While such a `createTerm` of a row has no reply, activating its glyph again SHALL send nothing. A failed `createTerm` SHALL show `Creating a terminal failed: <message>`. Rows SHALL render without waiting for `claudeSessions`, and glyphs SHALL appear, change and disappear as `claudeSessions` messages arrive and terminals are created and closed, without user action. The "Open" switch SHALL NOT count a session glyph.

#### Scenario: Glyph on an idle worktree
- **WHEN** a repo's worktree `a` has no terminals and an entry in `claudeSessions`, and `b` has no terminals and no entry
- **THEN** `a`'s row shows the session glyph at its right edge, and `b`'s row shows nothing there

#### Scenario: Terminal replaces the glyph
- **WHEN** a terminal is created in a worktree whose row shows the session glyph
- **THEN** the row shows its mark or ring and no session glyph, and the glyph returns once its last terminal closes

#### Scenario: Hover text
- **WHEN** the user hovers the session glyph of an entry whose `last` is 2026-12-27 11:09 in the browser's time zone
- **THEN** it shows `Claude session · last 2026-12-27 11:09 · click to resume with claude --continue`

#### Scenario: Placed after the other icons
- **WHEN** a row shows a change icon, a pull request icon and the session glyph
- **THEN** the change icon, the pull request icon and the session glyph sit in that order at the row's right edge, lined up with the other rows' marks and rings

#### Scenario: Click resumes with the claude preset
- **WHEN** a preset `claude` has command `claude --model opus` and memory limit `max` "4G", another worktree is selected, and the user clicks a row's session glyph
- **THEN** that row is selected, `createTerm` with preset `claude`, command `claude --model opus --continue` and memory {max: "4G"} goes to the row's host, and the terminal opens as the row's active tab

#### Scenario: Without a claude preset
- **WHEN** no preset is named `claude`, or its command is null, and the user clicks a session glyph
- **THEN** `createTerm` carries preset `claude`, command `claude --continue` and no memory limits

#### Scenario: Keyboard resumes
- **WHEN** the user focuses a session glyph and presses Enter, or another's and presses Space
- **THEN** each sends one `createTerm` as a click would

#### Scenario: Repeated activation sends once
- **WHEN** the user clicks a session glyph three times before `termCreated` arrives
- **THEN** one `createTerm` is sent

#### Scenario: Create fails
- **WHEN** the `createTerm` a session glyph sent fails with `spawn-failed`
- **THEN** the page shows `Creating a terminal failed:` with the error message, the row still shows the glyph, and activating it again sends a new `createTerm`

#### Scenario: Glyph follows the daemon
- **WHEN** a `claudeSessions` adding a worktree arrives, and later one without it
- **THEN** its row's glyph appears and then disappears, without a reload

#### Scenario: Gone and prunable rows
- **WHEN** a prunable worktree has an entry
- **THEN** its row shows no session glyph

#### Scenario: Open filter ignores the glyph
- **WHEN** "Open" is on and an unselected worktree without terminals shows the session glyph
- **THEN** it is not listed

#### Scenario: Remote host rows
- **WHEN** a worktree of a remote host has no terminals and an entry in its host's `claudeSessions`
- **THEN** its row shows the session glyph, and clicking it sends `createTerm` to that host
