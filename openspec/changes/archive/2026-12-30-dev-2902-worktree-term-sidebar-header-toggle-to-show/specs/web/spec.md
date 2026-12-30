## ADDED Requirements

### Requirement: Session log filter
The sidebar header SHALL show, for the selected tab, a session log toggle directly after "Starred", whether or not a repo of the tab uses OpenSpec: a button showing only the outline speech bubble that rows show as their session glyph, and no text, whose hover text "Show only worktrees with a Claude session log" is also its accessible name and whose on or off setting is exposed as its pressed state. While off it SHALL show the glyph in the muted text colour; while on, in the text colour on a background that differs from an off toggle's.

A worktree SHALL have a **session log** when the repo holding it on its host has an entry for its path in the latest `claudeSessions` received for that repo since the repo's latest `repoState`, whether or not the worktree has terminals, gone and prunable worktrees included. Until that repo's first `claudeSessions` since its latest `repoState` arrives, none of its worktrees has a session log. While the toggle is on, the session log filter SHALL list only the worktrees with a session log; while it is off, it SHALL list every worktree. Rows SHALL render without waiting for `claudeSessions`, and the list SHALL follow `claudeSessions` messages without user action.

Each repo tab SHALL keep its own setting, stored per browser across reloads under its group's key, without changing any other stored setting; a tab without one SHALL have the toggle off. Selecting another tab SHALL show that tab's setting without a transition. When the browser refuses to store the setting, the change SHALL still apply and the page SHALL show that saving failed.

#### Scenario: Glyph only, with hover text
- **WHEN** a repo tab whose repo has no `openspec/` directory is shown
- **THEN** the session log toggle is shown directly after "Starred", shows the speech bubble and no text, and its hover text and accessible name are "Show only worktrees with a Claude session log"

#### Scenario: On and off colours
- **WHEN** the session log toggle is turned on
- **THEN** its glyph changes from the muted colour to the text colour, its background differs from an off toggle's, and it is exposed as pressed

#### Scenario: Lists worktrees with a session log, terminals or not
- **WHEN** `a` has a terminal and a session log, `b` has no terminals and a session log, `c` has a terminal and no session log, `d` has neither, `e`, which is selected, has neither, and the session log toggle is turned on
- **THEN** only `a`, `b` and `e` are listed

#### Scenario: Gone and prunable worktrees count
- **WHEN** the session log toggle is on, a prunable worktree has an entry in `claudeSessions`, and a gone worktree with a terminal has one too
- **THEN** both are listed

#### Scenario: Combined with "Open"
- **WHEN** the session log toggle and "Open" are on, `a` has a terminal and a session log, `b` has a session log and no terminals, `c` has a terminal and no session log, and `d`, which is selected, has neither
- **THEN** only `a` and `d` are listed

#### Scenario: Combined with "Starred", a change filter and the search
- **WHEN** the session log toggle, "Starred" and "In progress" are on and the search is `feat`; `feat/a` is checked, in progress and has a session log; `feat/b` is checked and in progress without one; `feat/c` is checked, archived and has one; `feat/d` is unchecked, in progress and has one; `fix/e` is checked, in progress and has one; and `main`, which is selected, matches none of them
- **THEN** only `feat/a` and `main` are listed

#### Scenario: Selected worktree stays listed
- **WHEN** the session log toggle is on and the selected worktree has no session log
- **THEN** it stays listed and selected

#### Scenario: Before the first claudeSessions
- **WHEN** the session log toggle is stored as on, the page is loaded, and a repo's `repoState` has arrived but its `claudeSessions` has not
- **THEN** the rows render and only the selected worktree is listed, and once `claudeSessions` arrives the worktrees with an entry are listed too, without user action

#### Scenario: Follows the daemon
- **WHEN** the session log toggle is on and a `claudeSessions` adding an unlisted worktree arrives, and later one without it
- **THEN** that worktree is listed and then no longer listed, without a reload

#### Scenario: A new repoState forgets the old entries
- **WHEN** the session log toggle is on, a `claudeSessions` lists unselected worktree `b`, and then a `repoState` of that repo arrives with no `claudeSessions` after it
- **THEN** `b` is no longer listed, until a `claudeSessions` lists it again

#### Scenario: Remote host worktrees
- **WHEN** a tab holds this machine's and `box`'s worktrees at the same path `/srv/app`, only `box`'s `claudeSessions` has an entry for `/srv/app`, another worktree is selected, and the session log toggle is turned on
- **THEN** `box`'s row is listed and this machine's is not

#### Scenario: Setting persists per tab and keeps other settings
- **WHEN** "Starred", "Open", the "Archived" change filter and the search `feat` are set in one repo tab, the session log toggle is turned on there, another repo tab is selected and the page is reloaded
- **THEN** the other tab shows the toggle off and is not narrowed by it, and the first tab shows it on, together with "Starred", "Open", "Archived" and `feat`, all as before

#### Scenario: Switching tabs shows no transition
- **WHEN** two repo tabs have different settings for the session log toggle and the user switches between them
- **THEN** the toggle shows each tab's setting without a transition

#### Scenario: Refused storage write
- **WHEN** the browser refuses to store the setting and the user turns the session log toggle on
- **THEN** the list is narrowed by it and the page shows that saving its settings failed

## MODIFIED Requirements

### Requirement: Repo tabs
The page SHALL show one tab per repo group. Every repo a host lists SHALL belong to exactly one group: the group of its origin when its origin is known and not null, otherwise a group of its own. A listed repo's origin SHALL be known from its latest `repoState` in the session, and SHALL stay known while its host is not `connected`. A discovered clone SHALL join the group of its origin and SHALL NOT form a group. A group's **hub position** SHALL be that of its first listed member in hub order — the hosts in the hub's order, each host's repos in order. Tabs whose group's key is in the tab order the hub last sent SHALL come first, in that order; every other tab SHALL follow, by hub position; a key of the tab order that is no group's key SHALL be ignored. The tabs SHALL follow a `tabOrder` from the hub without a reload. Each tab SHALL be labelled like its group's first listed member: the repo directory's name, adding leading path segments until the labels of that host's repos are unique, prefixed `<host>:` for a remote host. Hovering a tab SHALL show the path of every repo in its group, prefixed `<host>:` for a remote host. The selected tab SHALL be shown in the accent colour. A listed repo whose watch fails SHALL show the error and its path in its tab's area. A tab whose first listed member's host is not `connected` SHALL show that host's status. A group's key SHALL be `origin:<origin>` for an origin group and `<host name>:<repo>` for a repo of its own. A tab's view preferences — its filter switches, session log filter, change filters, name search and selected worktree — SHALL be stored under its group's key; a preference stored under any other key SHALL be ignored.

#### Scenario: Duplicate names disambiguated
- **WHEN** the repos are `/a/x/app` and `/b/y/app` with different origins
- **THEN** the tabs are labelled `x/app` and `y/app`

#### Scenario: Watch failure shown
- **WHEN** a configured repo path is not a repository's main worktree
- **THEN** its tab shows the `not-a-repo` error naming the path

#### Scenario: Remote tab shows host status
- **WHEN** a remote host `box` with repo `/srv/app` is `reconnecting` and the session has not yet learnt that repo's origin
- **THEN** the tab labelled `box:app` shows the status `reconnecting`

#### Scenario: Same origin, one tab
- **WHEN** this machine lists `/r/app` and remote host `box` lists `/srv/app`, both with origin `github.com/acme/app`
- **THEN** there is one tab, labelled `app`, whose sidebar lists the worktrees of both

#### Scenario: Remote-only repo keeps its tab
- **WHEN** remote hosts `box` and `gpu` list `/srv/api` and `/data/api` with the same origin, which no repo of this machine has
- **THEN** there is one tab, labelled `box:api`, listing the worktrees of both

#### Scenario: Origin-less repos stay apart
- **WHEN** this machine lists `/r/a` and `box` lists `/srv/a`, both without an origin
- **THEN** they have two tabs

#### Scenario: Down host's repo merges once connected
- **WHEN** `box` lists `/srv/app` and is `down` when the page loads, then becomes `connected` and its `repoState` has the origin of this machine's `/r/app`
- **THEN** the tab `box:app` is shown while `box` is down and disappears once `box`'s worktrees appear in the tab `app`

#### Scenario: Merged while reconnecting
- **WHEN** `box`'s `/srv/app` has joined the tab `app` and `box` becomes `reconnecting`
- **THEN** no tab `box:app` appears

#### Scenario: Two listed local clones share a tab
- **WHEN** this machine lists `/r/app` and then `/r/app-2`, both with the same origin
- **THEN** there is one tab, labelled `app`

#### Scenario: Preferences follow the origin
- **WHEN** "Starred" is turned on in the tab of origin `github.com/acme/app`, `config.json` lists another clone of it first, and the page is reloaded
- **THEN** "Starred" is still on in that tab

#### Scenario: Without a tab order, hub order
- **WHEN** the hub's tab order is empty and this machine lists `/r/a`, `/r/b` and `/r/c`, each with its own origin
- **THEN** the tabs are `a`, `b`, `c`

#### Scenario: Stored order first, the rest in hub order
- **WHEN** this machine lists `/r/a`, `/r/b`, `/r/c` and `/r/d` with origins `o/a`, `o/b`, `o/c` and `o/d`, and the hub's tab order is [`origin:o/c`, `origin:o/a`]
- **THEN** the tabs are `c`, `a`, `b`, `d`

#### Scenario: Unknown keys ignored
- **WHEN** the hub's tab order is [`origin:o/gone`, `origin:o/b`, `nohost:/x`] and this machine lists `/r/a` and `/r/b` with origins `o/a` and `o/b`
- **THEN** the tabs are `b`, `a`

#### Scenario: Order follows the origin, not the first member
- **WHEN** the tab order is [`origin:o/b`, `origin:o/a`], and `config.json` then lists another clone of `o/a` before every other repo
- **THEN** the tabs are still `b`, `a`

#### Scenario: Origin-less repo ordered by its own key
- **WHEN** this machine lists `/r/a` with origin `o/a` and `box` lists `/srv/tool` without an origin, and the tab order is [`box:/srv/tool`, `origin:o/a`]
- **THEN** the tabs are `box:tool`, `a`

#### Scenario: Down host's tab trails until its origin is known
- **WHEN** the tab order is [`origin:o/api`, `origin:o/a`], this machine lists `/r/a` with origin `o/a`, and `box`, `down` when the page loads, lists `/srv/api`, whose origin `o/api` no other listed repo has
- **THEN** the tabs are `a`, `box:api` while `box` is down, and `box:api`, `a` once `box` is `connected` and its `repoState` has arrived

#### Scenario: New order applied without a reload
- **WHEN** the tabs are `a`, `b` and the hub sends `tabOrder` [`origin:o/b`, `origin:o/a`]
- **THEN** the tabs are `b`, `a`, and the selected tab and its selected worktree are unchanged

### Requirement: Worktree filters
The sidebar header SHALL hold no title: its first control SHALL be the name search. After the name search the header SHALL show, for the selected repo, in this order: "Open", "Starred", the session log toggle, and, while shown, the change filter toggles. "Open" and "Starred" are the two independent **filter switches**. "Open" SHALL be a switch labelled "Open", with the hover text "Show only worktrees with open terminals", showing only worktrees that have at least one terminal in any state, an exited terminal that is still shown included. "Starred" SHALL be a button showing only a star glyph and no text, whose hover text "Show starred worktrees only" is also its accessible name and whose on or off setting is exposed as its pressed state, showing only checked worktrees; while off it SHALL show an outline star in the muted text colour, and while on a filled star in the star's colour on a background that differs from an off toggle's. "Starred" and the session log toggle SHALL sit closer to each other than the header's other controls do. "Open" SHALL go by the presence of terminals, the condition under which a worktree row shows an attention mark or a hollow ring, not by the mark shown; a gone worktree SHALL count as having terminals. The **sidebar filters** are the filter switches, the session log filter, the change filters and the name search: the sidebar SHALL list the worktrees that every sidebar filter lists, and the selected worktree. Each repo SHALL keep its own setting for each switch, stored per browser across reloads; a repo without one SHALL have that switch off, and a "Starred" setting stored before "Open" existed SHALL keep applying. The list SHALL follow checked changes and terminals being created and closed, from any page, without user action. Selecting another repo SHALL show that repo's settings without animating the switches; only the user's toggling SHALL animate a switch. "Open"'s on colour SHALL differ from the star's colour and from every attention mark's colour. At the minimum sidebar width the name search, both switches, the session log toggle and every change filter toggle shown SHALL lie wholly inside the sidebar and be usable; the header MAY wrap onto more rows.

#### Scenario: Header order
- **WHEN** a repo tab whose repo uses OpenSpec is shown
- **THEN** the header's controls are, in order, the name search, "Open", "Starred", the session log toggle and the five change filter toggles

#### Scenario: "Starred" is a glyph toggle
- **WHEN** "Starred" is off and is then turned on
- **THEN** it shows no text, its hover text and accessible name are "Show starred worktrees only", it shows an outline star in the muted colour, and then a filled star in the star's colour on a background that differs from the off one, exposed as pressed

#### Scenario: Filter persists
- **WHEN** "Starred" is turned on and the page is reloaded
- **THEN** "Starred" is still on and only checked worktrees are listed

#### Scenario: Filter belongs to its repo
- **WHEN** "Starred" is on in one repo and another repo is selected
- **THEN** the other repo lists all its worktrees, and turning its "Starred" on and off leaves the first repo's "Starred" on

#### Scenario: Switching repos does not animate the toggle
- **WHEN** two repos have different settings for a switch and the user switches between them
- **THEN** that switch shows each repo's setting without a transition, for "Starred" and for "Open" alike

#### Scenario: Selected worktree stays listed
- **WHEN** the selected worktree is unchecked while "Starred" is on
- **THEN** it stays listed and selected

#### Scenario: Open lists worktrees with terminals
- **WHEN** a repo has worktree `a` with a running terminal, `b` with a terminal waiting for input, `c` whose only terminal exited with code 1 and has been viewed, `d` with no terminals, and a gone worktree `e` with a running terminal, `a` is selected and "Open" is turned on
- **THEN** `a`, `b`, `c` and `e` are listed and `d` is not

#### Scenario: Both switches on
- **WHEN** "Starred" and "Open" are on, `a` is checked and has a terminal, `b` is checked without terminals, `c` is unchecked with a terminal, and `d`, which is selected, has neither
- **THEN** only `a` and `d` are listed

#### Scenario: Terminal created from another page
- **WHEN** "Open" is on in one page and another page connected to the same hub creates a terminal in a worktree the first page does not list
- **THEN** the first page lists that worktree

#### Scenario: Last terminal closed from another page
- **WHEN** "Open" is on in one page and another page closes the last terminal of a worktree the first page lists but has not selected
- **THEN** the first page no longer lists that worktree

#### Scenario: Selected worktree keeps its place when its last terminal closes
- **WHEN** "Open" is on and the last terminal of the selected worktree closes
- **THEN** it stays listed and selected, showing the preset choices, until another worktree is selected, after which it is no longer listed

#### Scenario: Selected gone worktree leaves with its last terminal
- **WHEN** "Open" is on and the last terminal of the selected gone worktree closes
- **THEN** that worktree is no longer listed, and the first worktree the switches show, else the first worktree, is selected

#### Scenario: Open persists per repo and keeps "Starred"
- **WHEN** a repo has "Starred" stored as on from before "Open" existed, "Open" is turned on there and the page is reloaded
- **THEN** both switches are on in that repo, another repo shows both off, and turning "Open" off leaves "Starred" on, also after a reload

#### Scenario: Open's colour
- **WHEN** "Open" is on
- **THEN** its colour differs from the star's and from the needs-input, failed-exit, done and new-output marks'

#### Scenario: Narrow sidebar
- **WHEN** the sidebar is 160 px wide in a tab whose repo uses OpenSpec
- **THEN** the name search, both switches, the session log toggle and the five change filter toggles lie wholly inside the sidebar, text can be typed in the name search, and each switch and each toggle toggles when clicked

#### Scenario: No title
- **WHEN** a repo tab is shown
- **THEN** the sidebar header shows no "Worktrees" title and its first control is the name search

### Requirement: Selection
The selected repo tab and each tab's selected worktree, identified by its host and path, SHALL be stored per browser and restored on reload. A tab without a stored selection, or whose stored worktree is no longer among the worktrees and gone worktrees of its group, SHALL select the first worktree its "Starred" and "Open" switches show, else its first worktree, when it is first shown in the page, whenever the user toggles one of those two switches, and whenever the worktree so selected is no longer among its group's worktrees and gone worktrees; it SHALL keep that worktree selected otherwise, whatever terminal or checked changes occur. The session log filter, the change filters and the name search SHALL play no part in which worktree is so selected, and toggling the session log filter or a change filter SHALL NOT change the selected worktree. When groups merge or split, the selected tab SHALL become the tab whose group now holds the selected worktree, which SHALL stay selected.

#### Scenario: Selection restored
- **WHEN** a worktree of the second repo is selected and the page is reloaded
- **THEN** the second repo tab and that worktree are selected

#### Scenario: Default follows the switches
- **WHEN** a repo without a stored selection shows its first worktree, which has no terminals, and the user turns "Open" on
- **THEN** the first worktree with a terminal is selected

#### Scenario: Default stays when its last terminal closes
- **WHEN** a repo without a stored selection has, with "Open" on, selected its first worktree with a terminal, and that worktree's last terminal closes
- **THEN** it stays selected and listed

#### Scenario: Default stays when unchecked
- **WHEN** a repo without a stored selection has, with "Starred" on, selected its first checked worktree, and that worktree is unchecked
- **THEN** it stays selected and listed

#### Scenario: Same path on two hosts
- **WHEN** a tab holds this machine's and `box`'s worktrees at the same path `/srv/app`, and `box`'s is selected
- **THEN** only `box`'s row is shown selected, and its terminals are shown

#### Scenario: Merge keeps the selection
- **WHEN** a worktree of the tab `box:app` is selected and that tab's repo joins the tab `app`
- **THEN** the tab `app` is selected with that worktree

#### Scenario: Change filter leaves the default
- **WHEN** a repo without a stored selection shows its first worktree, which has no change, and the user turns the "Archived" change filter on while another worktree's change is archived
- **THEN** the first worktree stays selected and listed, with the archived one

#### Scenario: Default at first show ignores the change filters
- **WHEN** a repo without a stored selection has the "Archived" change filter stored as on, its first worktree has no change, and the page is loaded
- **THEN** the first worktree is selected

#### Scenario: Session log filter leaves the default
- **WHEN** a repo without a stored selection shows its first worktree, which has no session log, and the user turns the session log toggle on and then off while another worktree has a session log
- **THEN** the first worktree stays selected and listed throughout

#### Scenario: Default at first show ignores the session log filter
- **WHEN** a repo without a stored selection has the session log toggle stored as on, its first worktree has no session log and a later one has, and the page is loaded and its `claudeSessions` arrives
- **THEN** the first worktree is selected and stays selected

### Requirement: Keyboard shortcuts
The page SHALL handle these shortcuts whether the keyboard focus is in a terminal or elsewhere on the page, except while a picker or dialog is open or text is being composed with an input method; a handled shortcut SHALL act once per key press, SHALL NOT reach the terminal's program, and SHALL suppress the browser's own action:
- Alt+Up / Alt+Down: select the previous / next worktree as the sidebar lists them, doing nothing at either end.
- Alt+Left / Alt+Right: select the previous / next repo tab in the order the tabs are shown, doing nothing at either end.
- Ctrl+Shift+Left / Ctrl+Shift+Right: choose the previous / next terminal tab, doing nothing at either end.
- Alt+Shift+Left/Right/Up/Down: focus the pane in that direction — among panes lying wholly beyond the focused pane's edge on that side, the one overlapping it most along the other axis, then the nearest, then the first in the tab's order; nothing when there is none.
- Ctrl+Shift+T: new tab; Ctrl+Shift+D: split right; Ctrl+Shift+E: split down; each through the preset picker and only when the corresponding control is enabled.
- Ctrl+Shift+W: close the focused pane, as specified for closing terminals.
- Ctrl+Shift+C: copy the focused terminal's selection to the clipboard; nothing without a selection; a failed copy SHALL be reported on the page.
- Ctrl+Shift+V: paste the clipboard into the focused terminal as pasted text; the browser's paste SHALL be let through to the terminal.
Holding a navigation shortcut (worktree, repo tab, terminal tab or pane) SHALL repeat it; holding any other shortcut SHALL act once.

#### Scenario: Worktree navigation respects the filter
- **WHEN** "Starred" is on and the user presses Alt+Down
- **THEN** the next checked worktree is selected, skipping unchecked ones

#### Scenario: Worktree navigation respects "Open"
- **WHEN** "Open" is on and the user presses Alt+Down
- **THEN** the next worktree with a terminal is selected, skipping worktrees without terminals

#### Scenario: Worktree navigation respects the change filters
- **WHEN** the "In progress" change filter is on and the user presses Alt+Down, then Alt+Up
- **THEN** the next worktree whose change is in progress is selected, skipping the others, and then the previous one

#### Scenario: Worktree navigation respects the session log filter
- **WHEN** the session log toggle is on and the user presses Alt+Down
- **THEN** the next worktree with a session log is selected, skipping worktrees without one

#### Scenario: Navigation stops at the end
- **WHEN** the last listed worktree is selected and the user presses Alt+Down
- **THEN** the selection does not change

#### Scenario: Navigation keeps the keyboard in the terminal
- **WHEN** a terminal has the keyboard focus and the user presses Alt+Down onto a worktree that has a terminal, then types text
- **THEN** that worktree's current terminal has the keyboard focus and the text reaches it

#### Scenario: Repo navigation
- **WHEN** the first of three repo tabs is selected and the user presses Alt+Right twice, then once more
- **THEN** the third repo tab is selected, its current terminal has the keyboard focus, and the last press changes nothing

#### Scenario: Tab navigation
- **WHEN** the first of three terminal tabs is active and the user presses Ctrl+Shift+Right twice
- **THEN** the third tab is active

#### Scenario: Pane navigation
- **WHEN** a tab is split right and its right pane split down with ratio 0.3, the top-right pane is focused, and the user presses Alt+Shift+Left and then Alt+Shift+Right
- **THEN** the left pane is focused and then the bottom-right pane, the one overlapping the left pane most

#### Scenario: Shortcut does not reach the program
- **WHEN** a terminal running `cat -v` is focused and the user presses Alt+Up, Alt+Left or Ctrl+Shift+Left
- **THEN** nothing is echoed by `cat`

#### Scenario: Copy and paste
- **WHEN** the user selects text in a terminal, presses Ctrl+Shift+C, focuses another terminal and presses Ctrl+Shift+V
- **THEN** the selected text is typed into the second terminal

### Requirement: Worktree name search
The sidebar header SHALL hold, before the filter switches, a text box for the selected repo: while it holds text, the sidebar SHALL list only the worktrees whose label contains that text, trimmed and ignoring case, that the other sidebar filters also list, and the selected worktree. While it holds text, a control beside it SHALL empty it. Each repo SHALL keep its own text, stored per browser across reloads; a repo without one SHALL list every worktree the other sidebar filters list. The text SHALL play no part in which worktree is selected without a stored selection. When the browser refuses to store a setting of the page, the change SHALL still apply and the page SHALL show that saving failed.

#### Scenario: Search narrows the list
- **WHEN** a repo has worktrees on `feature/login`, `fix/Logout` and `docs`, `feature/login` is selected and the user types `LOG`
- **THEN** the sidebar lists `feature/login` and `fix/Logout` only

#### Scenario: Selected worktree stays listed
- **WHEN** the selected worktree's label does not contain the typed text
- **THEN** it stays listed and selected

#### Scenario: Search belongs to its repo and persists
- **WHEN** text is typed in one repo, another repo is selected and the page is reloaded
- **THEN** the other repo shows an empty box and every worktree its other sidebar filters list, and the first repo shows its text and lists only the matching worktrees and the selected one

#### Scenario: Clear control empties the search
- **WHEN** the user activates the clear control
- **THEN** the box is empty and focused, the clear control is gone, and every worktree the other sidebar filters list is listed, with the selected one, also after a reload

#### Scenario: Search with "Starred" on
- **WHEN** the search is `feat` and "Starred" is on
- **THEN** only checked worktrees whose label contains `feat`, and the selected worktree, are listed

#### Scenario: Refused storage write
- **WHEN** the browser refuses to store the search and the user types text
- **THEN** the list is narrowed by the text and the page shows that saving its settings failed

### Requirement: Change filters
While at least one repo of the selected tab's group has `openspec` true in the latest `changeStatus` received for it since its latest `repoState`, the sidebar header SHALL show, directly after the session log toggle, five change filter toggles in this order, each a button showing only a glyph and no text, whose hover text is also its accessible name and whose on or off setting is exposed as its pressed state:
- "In progress": the task-list glyph, matching rows whose change `state` is `active`, with the hover text "Show only worktrees whose change is in progress".
- "Archived locally": the archive glyph, matching `uncommitted` and `unpushed`, with the hover text "Show only worktrees whose change is archived but not committed or not pushed".
- "Archived": the archive glyph, matching `archived`, with the hover text "Show only worktrees whose change is archived".
- "Conflict": the alert glyph, matching `conflict`, with the hover text "Show only worktrees whose change is both active and archived".
- "No icon": the circle-slash glyph, matching rows that show no change icon, with the hover text "Show only worktrees without a change icon".

A toggle that is off SHALL show its glyph in the muted text colour. A toggle that is on SHALL show its glyph in the colour of the change icon it matches — blue, amber, purple, red — and "No icon" in the text colour, on a background that differs from an off toggle's.

A row's kind SHALL follow what the row shows: the kind of its change icon, or "No icon" when it shows none, as a row without an entry, a detached row, a gone row and every row of a repo without OpenSpec do. While no toggle is on, the change filters SHALL list every worktree; while one or more are on, they SHALL list only the rows whose kind matches a toggle that is on. The sidebar SHALL list the rows that every sidebar filter lists, and the selected worktree.

While no repo of the selected tab's group has `openspec` true, the header SHALL show no change filter toggle and the change filters SHALL list every worktree, whatever their stored settings, which SHALL be kept and SHALL apply again once the toggles are shown.

Each repo tab SHALL keep its own setting for each toggle, stored per browser across reloads; a tab without one SHALL have that toggle off. Selecting another tab SHALL show that tab's settings without a transition. When the browser refuses to store a setting, the change SHALL still apply and the page SHALL show that saving failed. The toggles SHALL appear and disappear, and the list SHALL follow change states, as `changeStatus` messages arrive, without user action.

#### Scenario: Shown in a repo with OpenSpec
- **WHEN** the selected tab's repo has an `openspec/` directory and no worktree with a change
- **THEN** the header shows the five toggles after the session log toggle, in the order in progress, archived locally, archived, conflict, no icon, all off

#### Scenario: Hidden in a repo without OpenSpec
- **WHEN** the selected tab's repo has no `openspec/` directory
- **THEN** the header shows the name search, "Open", "Starred" and the session log toggle, and no change filter toggle

#### Scenario: Glyph only, with hover text
- **WHEN** the toggles are shown
- **THEN** none shows text, and their hover texts and accessible names are "Show only worktrees whose change is in progress", "Show only worktrees whose change is archived but not committed or not pushed", "Show only worktrees whose change is archived", "Show only worktrees whose change is both active and archived" and "Show only worktrees without a change icon"

#### Scenario: On and off colours
- **WHEN** each toggle is turned on
- **THEN** its glyph changes from the muted colour to blue, amber, purple, red and the text colour respectively, its background differs from an off toggle's, and it is exposed as pressed

#### Scenario: Each toggle lists its kind
- **WHEN** a repo's worktrees have change states `active`, `uncommitted`, `unpushed`, `archived`, `conflict` and none, one more is detached, a gone worktree has a terminal, the worktree without a change is selected, and each toggle is turned on alone in turn
- **THEN** besides the selected worktree the sidebar lists: the `active` one; the `uncommitted` and `unpushed` ones; the `archived` one; the `conflict` one; and, for "No icon", the detached and the gone ones

#### Scenario: Any toggle that is on
- **WHEN** "In progress" and "Archived" are both on
- **THEN** the worktrees whose change is `active` or `archived`, and the selected worktree, are listed

#### Scenario: No toggle on
- **WHEN** every toggle is off
- **THEN** every worktree the other sidebar filters list is listed

#### Scenario: Combined with the switches and the search
- **WHEN** "Archived" and "Starred" are on and the search is `feat`, `feat/a` is archived and checked, `feat/b` is archived and unchecked, `feat/c` is active and checked, `fix/d` is archived and checked, and `main`, without a change, is selected
- **THEN** only `feat/a` and `main` are listed

#### Scenario: Combined with "Open"
- **WHEN** "In progress" and "Open" are on, `a` is active with a terminal, `b` is active without terminals, `c` is archived with a terminal, and `d`, which is selected, has neither a change nor a terminal
- **THEN** only `a` and `d` are listed

#### Scenario: Selected worktree stays listed
- **WHEN** "Archived" is on and the selected worktree's change is in progress
- **THEN** it stays listed and selected

#### Scenario: Settings persist per tab
- **WHEN** "In progress" and "No icon" are turned on in one repo tab, another repo tab that uses OpenSpec is selected and the page is reloaded
- **THEN** the other tab shows all five toggles off and lists all its worktrees, and the first tab shows "In progress" and "No icon" on and lists only the matching worktrees and the selected one

#### Scenario: Switching tabs shows no transition
- **WHEN** two repo tabs have different settings for a toggle and the user switches between them
- **THEN** the toggle shows each tab's setting without a transition

#### Scenario: Stored settings do nothing while hidden
- **WHEN** a tab whose repo has no `openspec/` directory has "Archived" stored as on
- **THEN** no toggle is shown and every worktree is listed

#### Scenario: Toggles follow the directory without reload
- **WHEN** an `openspec/` directory is created in a worktree of a repo that had none, with "Archived" stored as on, and is later removed
- **THEN** the five toggles appear with "Archived" on and only archived worktrees and the selected one are listed, and after the removal the toggles disappear and every worktree is listed, without a reload

#### Scenario: List follows the archive without reload
- **WHEN** "Archived" is on, an unselected worktree's change is in progress, and it is archived, committed and pushed
- **THEN** that worktree is not listed until its state is `archived`, and is listed from then on, without a reload

#### Scenario: One clone with OpenSpec, one without
- **WHEN** the selected tab holds this machine's clone, which has an `openspec/` directory and a worktree whose change is in progress, and `box`'s clone, which has none and has a worktree on a branch, a detached worktree and a gone worktree with a terminal
- **THEN** the toggles are shown; with "No icon" on, `box`'s three rows are listed and this machine's in-progress one is not; with "In progress" on instead, this machine's in-progress row is listed and `box`'s rows are not, except the selected one

#### Scenario: Refused storage write
- **WHEN** the browser refuses to store the setting and the user turns a toggle on
- **THEN** the list is narrowed by it and the page shows that saving its settings failed
