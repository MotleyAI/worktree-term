# web Specification

## Purpose
The browser UI served by the hub: one tab per repo, a live worktree sidebar, and terminals per worktree that switch instantly, survive reconnects and render within a fixed GPU budget.

## Requirements

### Requirement: Authentication
On load, the page SHALL read its URL fragment as a remote fragment, else as a home fragment, else as no fragment, and then remove it from the address without a navigation. A fragment's code SHALL be used once to open the session; the token the hub returns SHALL be kept in session storage and used for every later connection. A remote fragment's `host`, `home` and `hubs` SHALL be kept in session storage, replacing any kept before, and used after reloads; a page with them kept is a remote page, any other page a home page. Without a code or stored token, or when the hub refuses the credential, the page SHALL show only a message telling the user to open worktree-term with `wtd ui`, and SHALL forget a refused stored token.

#### Scenario: Code exchanged for the token
- **WHEN** the page is opened with a valid one-time code
- **THEN** it connects, the fragment is removed from the address, and a reload connects again without a code

#### Scenario: No credential
- **WHEN** the page is opened without a code in a fresh browser session
- **THEN** it shows the `wtd ui` message and opens no session

#### Scenario: Remote fragment kept across a reload
- **WHEN** the page is opened with `#code=<code>&host=box&home=7417&hubs=box,gpu` and then reloaded
- **THEN** after the reload its title is `worktree-term — box` and its Hubs menu lists `box` and `gpu`

#### Scenario: Malformed fragment ignored
- **WHEN** the page is opened with `#code=x&hub=a b` and a stored token
- **THEN** the fragment is removed, the page connects with the stored token, and no hub is opened

### Requirement: Handshake and stale bundle
The page SHALL send `hello` with its own browser protocol version and the package version it was built from, and SHALL compare both with the hub's `hello`. On a difference it SHALL reload once for that hub `instance`; if the difference remains after that reload it SHALL show a message saying the UI is outdated and to run `wtd ui`, without reloading again.

#### Scenario: Hub upgraded under an open page
- **WHEN** the hub is replaced by one of another version while the page is open
- **THEN** the page reloads once and then runs the bundle the new hub serves

### Requirement: Reconnect and restore
When its WebSocket closes, the page SHALL show that it is reconnecting and reconnect with backoff from 250 ms doubling up to 5 s. Requests pending to a host SHALL fail when the session closes or the host leaves `connected`. When a host becomes `connected`, the page SHALL compare the instance with the last instance it saw `connected` for that host: if it differs, every terminal of that host SHALL be disposed and its state cleared; in both cases the page SHALL then watch each repo of the host and, once that watch is done, re-attach every terminal of that repo it had attached that is still listed. While a host stays `connected`, a `hosts` message listing a repo of that host not listed before SHALL make the page watch it, and one no longer listing a repo SHALL make the page unwatch it, drop its state and remove its tab — except that a repo whose terminals the page holds with a live process SHALL keep its tab and state until none is left.

#### Scenario: Hub restart keeps terminals
- **WHEN** the hub restarts while the daemon keeps running
- **THEN** the page reconnects and each attached terminal shows the same screen in the same terminal object

#### Scenario: Daemon restart drops terminals
- **WHEN** the local daemon is replaced by a new instance
- **THEN** the old terminals disappear from the page and no output of the new daemon is written into them

#### Scenario: Remote link loss keeps terminals
- **WHEN** the SSH process of a connected remote host is killed and the host becomes `connected` again with the same instance
- **THEN** each attached terminal of that host shows the same screen in the same terminal object and receives new output

#### Scenario: Repo added elsewhere is watched
- **WHEN** another page adds a repo to a connected host
- **THEN** this page shows the repo's tab with its worktrees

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

### Requirement: Terminal tabs
The terminal area SHALL show the selected worktree's layout tabs, each labelled by its name, or without a name by its first terminal, with the layout's active tab shown and its tab shown in the accent colour; live terminals of the worktree missing from its layout SHALL be shown as further single-pane tabs. Choosing a tab SHALL show it at once and then store it as active with `setLayout`. The tab bar SHALL offer controls to create a new tab, split the focused pane right and split it down, each naming its keyboard shortcut on hover and each starting a new terminal through the preset picker; the new-tab control SHALL sit directly after the last tab, or at the left end of the tab bar when there are no tabs, and the split controls at the tab bar's right end; when the tabs overflow the tab bar they SHALL scroll horizontally while all three controls stay fully visible and usable, without making the tab bar taller; the split controls SHALL be disabled when the focused pane's tab cannot be split further, the new-tab control when the layout holds 64 tabs, and all of them while the host is not `connected`, the worktree is prunable or gone, or no presets have been received. Double-clicking a tab, outside its close button, SHALL replace its label with a text field holding the label's text without its exit note and marks, selected and focused; keys typed in the field SHALL reach only the field. Enter or the field losing focus SHALL close the field and, unless the trimmed text equals the text it started with, store it, at most 64 characters, as the tab's name with exactly one `setLayout`, an empty text removing the name; Escape SHALL close the field and store nothing. Each edit SHALL end exactly once, however Enter, Escape and the loss of focus follow one another. Renaming a tab missing from the layout SHALL add it to the layout as choosing it does; such a tab SHALL NOT be renamable while the layout holds 64 tabs. A new tab SHALL send `createTerm` with the chosen preset's name and command and the size of the terminal area, then add the terminal as a new active tab with `setLayout`. A terminal SHALL never be created again because a request failed or the session closed. The tab of a terminal whose process failed, and its pane header in a split, SHALL show that it exited and keep its screen readable until closed; a terminal whose process exited cleanly SHALL leave the tabs of every page, as any closed terminal does. A worktree without terminals SHALL show the presets as choices in the terminal area; no terminal SHALL be created without the user choosing one. Each time a worktree's choices are shown, their first preset SHALL be highlighted. When the choices are shown they SHALL take the keyboard focus, on their highlighted preset, unless the keyboard focus is in a text field of the page other than a terminal or in an open menu; when a picker or dialog over them closes and leaves the keyboard focus on the page body, they SHALL take it again. Showing the choices SHALL NOT otherwise move the keyboard focus.

#### Scenario: New terminal
- **WHEN** the user picks a preset in a worktree without terminals
- **THEN** that preset runs in that worktree's directory, its tab is active, and it is listed in the layout of every page

#### Scenario: Terminal without a layout tab still shown
- **WHEN** a live terminal of the worktree is missing from its layout
- **THEN** it is shown as a tab

#### Scenario: Created terminal survives a lost layout write
- **WHEN** the session closes after a terminal is created and before its `setLayout` is answered
- **THEN** after reconnecting the terminal is shown as a tab, and no second terminal was created

#### Scenario: Exited terminal
- **WHEN** the shell in a terminal runs `exit 1`
- **THEN** its tab shows that it exited and its screen stays readable until it is closed

#### Scenario: Clean exit closes the tab
- **WHEN** the shell in one of a worktree's two single-pane tabs runs `exit`
- **THEN** its tab disappears from every page showing the worktree and the remaining tab is shown

#### Scenario: Last terminal leaves the choices
- **WHEN** the user types `exit` in the only terminal of the selected worktree and then presses 1
- **THEN** the preset choices are shown, and the first preset starts as a new terminal of that worktree

#### Scenario: Confirmed close leaves the choices focused
- **WHEN** the user closes the only, running, terminal of the selected worktree, confirms, and then presses 1
- **THEN** the first preset starts as a new terminal of that worktree

#### Scenario: Choices leave the focus elsewhere alone
- **WHEN** the only terminal of the selected worktree exits cleanly while the keyboard focus is in the worktree search
- **THEN** the preset choices are shown and the search keeps the keyboard focus

#### Scenario: Choices leave an open menu its focus
- **WHEN** the user opens the Hubs menu on a page whose selected worktree has no terminals, before its preset choices are shown
- **THEN** the preset choices are shown, the Hubs button keeps the keyboard focus, and Escape closes the menu

#### Scenario: Choices focused on selection
- **WHEN** the user clicks a worktree without terminals in the sidebar, then presses ArrowDown and Enter
- **THEN** the first preset is highlighted and focused once the choices are shown, then the second, and exactly one `createTerm` is sent, for the second preset in that worktree

#### Scenario: Choices focused after worktree navigation
- **WHEN** a terminal has the keyboard focus, the user presses Alt+Down onto a worktree without terminals and then presses Enter
- **THEN** the first preset starts as a new terminal of that worktree

#### Scenario: Choices focused after a repo switch
- **WHEN** the user selects a repo tab whose selected worktree has no terminals and then presses Enter
- **THEN** the first preset starts as a new terminal of that worktree

#### Scenario: Each showing starts at the first preset
- **WHEN** the user highlights the second preset in the choices of one worktree without terminals and then selects another worktree without terminals
- **THEN** the other worktree's choices show the first preset highlighted and focused

#### Scenario: Choices focused again after the picker
- **WHEN** the selected worktree has no terminals and the user presses Ctrl+Shift+T, then Escape, then Enter
- **THEN** the first preset starts as a new terminal of that worktree

#### Scenario: Choices focused after a close dialog ends by itself
- **WHEN** the close dialog for the only, running, terminal of the selected worktree is open and another page closes that terminal
- **THEN** the dialog closes, the preset choices are shown with their first preset focused, and Enter starts it in that worktree

#### Scenario: Presets arriving after a reconnect leave the search focused
- **WHEN** the selected worktree has no terminals, the keyboard focus is in the worktree search, and the session closes and reconnects
- **THEN** the preset choices are shown again and the search keeps the keyboard focus

#### Scenario: New-tab control follows the last tab
- **WHEN** the selected worktree shows two tabs and the user opens a third, then closes it
- **THEN** the new-tab control sits directly after the last tab each time, and the split controls stay at the tab bar's right end

#### Scenario: New-tab control without tabs
- **WHEN** the selected worktree has no terminals
- **THEN** the new-tab control sits at the left end of the tab bar and the split controls at its right end

#### Scenario: Overflowing tabs keep the controls visible
- **WHEN** the selected worktree shows more tabs than fit in the tab bar
- **THEN** the tabs scroll horizontally, the tab bar keeps its height, and the new-tab and split controls stay fully visible and clickable at either end of the scroll

#### Scenario: Rename a tab
- **WHEN** the user double-clicks a tab, types "build server" and presses Enter
- **THEN** exactly one `setLayout` names the tab "build server", and the tab is labelled "build server" on every page showing the worktree, and still after a reload

#### Scenario: Rename by leaving the field
- **WHEN** the user double-clicks a tab, types "logs" and clicks elsewhere on the page
- **THEN** the tab is labelled "logs"

#### Scenario: Escape keeps the name
- **WHEN** the user double-clicks a tab named "logs", types "other" and presses Escape
- **THEN** the tab is still labelled "logs" on every page, and no `setLayout` changes its name

#### Scenario: Unchanged label stores no name
- **WHEN** the user double-clicks an unnamed tab of an exited terminal and presses Enter without typing
- **THEN** the tab stays unnamed and its label still shows that it exited

#### Scenario: Clearing the name
- **WHEN** the user double-clicks a tab named "logs", clears the field and presses Enter
- **THEN** the tab is labelled by its first terminal again and the stored tab has no name

#### Scenario: Typing in the field stays in the field
- **WHEN** the user renames a tab and types a space, Ctrl+Shift+T and letters into the field
- **THEN** the characters go into the field, no tab is chosen or created, and the terminal receives no input

#### Scenario: Renaming a tab missing from the layout
- **WHEN** the user renames a tab whose live terminal is missing from the layout
- **THEN** the tab is added to the layout with that name

#### Scenario: Name kept when a pane closes
- **WHEN** one terminal of a split tab named "build" is closed
- **THEN** the remaining tab is still labelled "build"

### Requirement: Terminal lifetime
Each terminal SHALL have exactly one terminal object and container in the page, created on the first view of its worktree, which also attaches every terminal of that worktree. The object SHALL never be re-created or removed from the document while its PTY lives — not by switching, renderer changes, reconnects or snapshots — and SHALL be disposed when its terminal is closed or its daemon instance is gone. Hidden terminals SHALL keep receiving output. Each terminal SHALL keep 10000 lines of scrollback, open links in a new window without access to the page, and measure character widths per Unicode 11.

#### Scenario: Identity across switches
- **WHEN** the user switches away from a worktree and back 20 times
- **THEN** each of its terminals is the same object in the same container throughout

#### Scenario: Hidden terminal keeps output
- **WHEN** a hidden terminal prints output and its worktree is shown again
- **THEN** the output is on its screen without a new attach

### Requirement: Attach and acknowledgement
On a snapshot for a terminal the page SHALL clear the terminal, write the snapshot, and expect output from the snapshot's offset; snapshot bytes SHALL NOT be acknowledged. Output SHALL be written in order and acknowledged with the end offset of the output the terminal has finished processing, whenever that is at least `ACK_EVERY` bytes past the last acknowledgement and whenever the terminal has processed everything it received. Acknowledgements SHALL never decrease, and processing that belongs to an earlier attach SHALL never be acknowledged. Output at an offset other than the expected one SHALL make the page attach the terminal again.

#### Scenario: Restore after reload
- **WHEN** a terminal shows a full-screen program and the page is reloaded
- **THEN** the terminal shows the same screen

#### Scenario: Large output completes
- **WHEN** a terminal prints 50 MiB of numbered lines while shown
- **THEN** every line appears once and in order, and the daemon never detaches the page

### Requirement: Lagging terminals
On `detached{reason: lagging}` the page SHALL attach the terminal again immediately if it is shown and the page is visible, and otherwise when it is next shown or the page becomes visible.

#### Scenario: Re-attach on show
- **WHEN** a hidden terminal is detached as lagging and its worktree is then shown
- **THEN** the terminal is attached again and shows the current screen

### Requirement: Worktree switching
Selecting a worktree SHALL show every pane of its active tab and hide the previous ones without waiting for any reply, fit each shown terminal to its pane, send `setVisible` with the host's shown terminals, and, while the page has the focus, send `resize` for each shown terminal whose size differs from the last one the page sent. It SHALL send no request that has a `req`. Resizing the window SHALL fit the shown terminals and, while the page has the focus, resize them.

#### Scenario: Switch sends no request
- **WHEN** the user switches between two worktrees whose terminals were already viewed
- **THEN** the page sends only `setVisible` and `resize` messages

#### Scenario: Split tab shown whole
- **WHEN** the user switches to a worktree whose active tab holds three panes
- **THEN** all three terminals are shown, each fitted to its pane, and `setVisible` lists all three

### Requirement: Renderer budget
At most 8 terminals SHALL render with WebGL at any time: the most recently shown ones. Every other terminal SHALL render with the DOM renderer. A terminal SHALL fall back to the DOM renderer when WebGL is unavailable, cannot be started, or its context is lost, and SHALL be eligible for WebGL again when it is next shown.

#### Scenario: Budget held
- **WHEN** terminals in 12 worktrees are viewed one after another
- **THEN** never more than 8 WebGL contexts are live and the 8 most recently shown terminals use WebGL

#### Scenario: Context loss
- **WHEN** a shown terminal's WebGL context is lost
- **THEN** it keeps rendering with the DOM renderer and still shows its screen

### Requirement: Outdated host
For an `outdated` host the page SHALL show that its daemon is outdated, with an action — "Restart daemon" for the local host, "Reinstall & restart" for a remote host — that first asks for confirmation in the page and then sends `restartDaemon` or `reinstallDaemon`. For a `down` remote host it SHALL offer "Install", confirmed the same way, sending `reinstallDaemon`. The confirmation SHALL list the running terminals the page last saw on the daemon instance the host reports — each by worktree label and preset — with the time it last saw them; without such a record it SHALL say that every running terminal on the host will be killed. The page SHALL keep, per host, the running terminals it last saw with their daemon instance in browser storage, keyed separately for the local host and for each remote host name, at most 256 terminals per host; unavailable storage SHALL only lose the list. A failed action SHALL show its error on the page.

#### Scenario: Restart from the page
- **WHEN** the local host is `outdated` and the user confirms the restart
- **THEN** the daemon is restarted and the host's repos are shown again

#### Scenario: Confirmation names the terminals
- **WHEN** the page saw terminals `claude` on worktree `feat` and `shell` on `main` running on a daemon instance, is reloaded, and that host is then `outdated` with the same instance
- **THEN** the confirmation lists both terminals before anything is sent

#### Scenario: Unknown terminals stated
- **WHEN** a host is `outdated` with an instance the page has no record of
- **THEN** the confirmation says every running terminal on the host will be killed

#### Scenario: Reinstall from the page
- **WHEN** a remote host is `outdated` and the user confirms "Reinstall & restart"
- **THEN** the page sends `reinstallDaemon` and shows the host's repos once it is `connected`

#### Scenario: Cancel sends nothing
- **WHEN** the user cancels the confirmation
- **THEN** no request is sent

### Requirement: Performance budgets
Switch and drag budgets SHALL be counted in frames of the page's frame interval T, the time between consecutive frames the page's display paints. With a repo of 58 worktrees and 2 terminals in each, a switch between worktrees whose terminals are among the 8 WebGL terminals SHALL take at most 1 frame, and a switch to a worktree whose terminals must start WebGL again at most 3 frames, each measured from the input event to just after the first frame painted with the switch applied. A switch to a worktree whose active tab holds 8 panes that must start WebGL again SHALL take at most 6 frames, measured the same way. While a divider of a tab holding 8 panes is dragged, the time from a pointer move to the first frame painted with the new pane sizes SHALL be at most 1 frame. A worktree added or removed with git SHALL show in, or leave, the sidebar within 250 ms of the git command finishing.

Each budget SHALL be judged in rounds: a round of 20 switches or 60 pointer moves meets a budget of n frames when its median is at most (n + ½)·T, and a sidebar round of one add and one remove meets its budget when both are reflected within 250 ms. A budget SHALL hold when at least one of up to 3 rounds, measured in turn, meets it. Each budget SHALL hold unchanged while a pull request status request of the host runs, is slow or never returns.

#### Scenario: Recently viewed switch
- **WHEN** rounds of 20 switches between recently viewed worktrees are measured
- **THEN** the median of at least one of up to 3 rounds is at most 1.5 frames

#### Scenario: WebGL reattach switch
- **WHEN** rounds of 20 switches to worktrees whose terminals render with the DOM renderer are measured
- **THEN** the median of at least one of up to 3 rounds is at most 3.5 frames

#### Scenario: Eight-pane switch
- **WHEN** rounds of 20 switches to a worktree whose active tab holds 8 panes rendering with the DOM renderer are measured
- **THEN** the median of at least one of up to 3 rounds is at most 6.5 frames

#### Scenario: Divider drag
- **WHEN** a divider of an 8-pane tab is dragged across rounds of 60 pointer moves
- **THEN** the median from pointer move to painted frame of at least one of up to 3 rounds is at most 1.5 frames

#### Scenario: Sidebar follows git
- **WHEN** rounds of one `git worktree add` and one `git worktree remove` are measured
- **THEN** in at least one of up to 3 rounds the sidebar reflects both within 250 ms

#### Scenario: A sidebar round needs both commands within budget
- **WHEN** in a round the add is reflected within 250 ms and the remove after more than 250 ms
- **THEN** that round does not meet the sidebar budget

#### Scenario: A load burst in one round
- **WHEN** the first round of a budget misses it and a later round meets it
- **THEN** the budget holds

#### Scenario: A one-frame regression still fails
- **WHEN** every recently viewed switch is slowed by more than one frame inside its measured window
- **THEN** none of the 3 rounds meets the 1-frame budget and the budget fails

#### Scenario: Budgets with a hanging status request
- **WHEN** the host's `gh` never returns while the switch and drag budgets are measured and worktrees are added and removed with git
- **THEN** every budget holds

### Requirement: Split panes
Splitting SHALL start a new terminal through the preset picker, send `createTerm` with the chosen preset's name and command and the size the new pane will have, and, once `termCreated` arrives, take the latest layout, replace the focused pane by a split of direction `right` or `down` with ratio 0.5 holding the focused pane as `a` and the new terminal as `b`, store it with `setLayout`, and focus the new pane. A focused terminal missing from the layout SHALL first get its own tab. A tab SHALL hold at most 8 panes and nest at most 16 levels; a split that would exceed either SHALL not be offered. Every pane of the shown tab SHALL be shown at its share of the terminal area, with a draggable divider between the two sides of each split; dragging SHALL resize the panes as the pointer moves, keep the ratio from 0.05 to 0.95, and store the layout with one `setLayout` when released. A `layoutChanged` for the worktree during a drag SHALL cancel the drag and show the new layout. A layout the page stored that the daemon rejects SHALL be replaced by the last layout the daemon reported. Moving a terminal into or out of a split SHALL NOT re-create its terminal object.

#### Scenario: Split right
- **WHEN** the user splits a single-pane tab right and picks a preset
- **THEN** the tab shows the old terminal on the left and the new one on the right, the new one focused, and every page shows the same split

#### Scenario: Drag persists
- **WHEN** the user drags a divider and releases it
- **THEN** one `setLayout` is sent with the new ratio and a second page shows the new sizes

#### Scenario: Remote change during a drag
- **WHEN** another page closes a pane of the tab while a divider is being dragged
- **THEN** the drag ends and the page shows the layout without the closed pane

#### Scenario: Pane limit
- **WHEN** the focused pane's tab holds 8 panes
- **THEN** the split controls are disabled and the split shortcuts do nothing

#### Scenario: Rejected layout reverts
- **WHEN** a `setLayout` the page sent fails
- **THEN** the page shows the last layout the daemon reported

#### Scenario: Concurrent creation from two pages
- **WHEN** two pages split panes of the same tab at the same time
- **THEN** both new terminals stay visible, each in the layout or as a further tab

### Requirement: Pane focus
Each tab SHALL have one focused pane, kept per page and not stored: the first pane until the user chooses another, the pane the user clicks, a new pane once created, and, when the focused pane's terminal closes, the first pane of the subtree that took its place. In a split, the focused pane's header SHALL be shown in the accent colour. While its tab is shown and no picker or dialog is open, the focused pane's terminal is the current terminal: it SHALL take the keyboard focus when its tab is shown, when it becomes the focused pane and when a picker or dialog closes. Nothing holds the keyboard while the keyboard focus is on the page body or on a control the user clicked, and no text field, open menu, picker or dialog is present to hold it; a control focused from the keyboard or by the page holds it. While nothing holds the keyboard, a pointer click and the window regaining the focus SHALL give the keyboard focus to the current terminal unless text outside the terminals is selected, and a key SHALL reach the current terminal, the first key included, unless it is a keyboard shortcut, is being composed with an input method, or is pressed with Ctrl or Meta while text outside the terminals is selected. Without a current terminal, none of this SHALL move the keyboard focus.

#### Scenario: Focus follows a closed pane's sibling
- **WHEN** the focused pane of a two-pane split is closed
- **THEN** the remaining pane is focused and receives typed input

#### Scenario: Focus follows a cleanly exited pane's sibling
- **WHEN** the user types `exit` in the focused pane of a two-pane split
- **THEN** the remaining pane is focused and receives typed input

#### Scenario: Clicking another worktree focuses its terminal
- **WHEN** a terminal of the selected worktree has the keyboard focus, the user clicks the row of another worktree that has a terminal, and types `echo b` and Enter
- **THEN** the other worktree's current terminal has the keyboard focus and runs `echo b`, without a further click

#### Scenario: Clicking another repo tab focuses its terminal
- **WHEN** the user clicks another repo tab whose selected worktree has a terminal and types text
- **THEN** the text reaches that repo's current terminal

#### Scenario: Typing after clicking the selected worktree's row
- **WHEN** the user clicks the selected worktree's row and types `echo row`
- **THEN** `echo row` reaches the current terminal

#### Scenario: Typing after clicking the active terminal tab
- **WHEN** the user clicks the active terminal tab and types text
- **THEN** the text reaches the current terminal

#### Scenario: Typing after clicking the page background
- **WHEN** the user clicks an empty part of the tab bar and types text
- **THEN** the text reaches the current terminal

#### Scenario: Typing after clicking a disabled control
- **WHEN** the split controls are disabled, the user clicks one and types text
- **THEN** the text reaches the current terminal

#### Scenario: Typing after dragging the sidebar edge
- **WHEN** the user drags the sidebar's right edge to a new width and types text
- **THEN** the text reaches the current terminal

#### Scenario: Typing after the clicked control disappears
- **WHEN** the user closes a tab whose terminal exited with its close control, no dialog is shown, and the user types text
- **THEN** the text reaches the current terminal

#### Scenario: First key not lost
- **WHEN** the keyboard focus is on the page body and the user presses, one at a time, a lower-case letter, an upper-case letter, an arrow key, Backspace, Enter and Ctrl+C
- **THEN** the current terminal's program receives each of those keys exactly once, the first included

#### Scenario: Window refocus
- **WHEN** the keyboard focus is on the page body or on a control the user clicked, the window loses the focus and regains it, and the user types text
- **THEN** the current terminal has the keyboard focus and the text reaches it

#### Scenario: Search keeps its keys
- **WHEN** the worktree search has the keyboard focus and the user types text
- **THEN** the text appears in the search and nothing reaches the current terminal

#### Scenario: Add form keeps its keys
- **WHEN** the add form in the preset picker has the keyboard focus and the user types text
- **THEN** the text appears in the form and nothing reaches the current terminal

#### Scenario: Rename field keeps its keys
- **WHEN** the user double-clicks a terminal tab and types text
- **THEN** the rename field has the keyboard focus with its text selected before typing, the typed text replaces it, and nothing reaches the current terminal

#### Scenario: Open menu keeps its keys
- **WHEN** the Hubs menu is open and the user types a letter
- **THEN** the menu stays open and nothing reaches the current terminal

#### Scenario: A control focused from the keyboard keeps its keys
- **WHEN** the user focuses an inactive terminal tab from the keyboard and presses Enter
- **THEN** that tab is shown with its terminal focused, and no Enter reached the previously focused terminal's program

#### Scenario: Copying selected page text
- **WHEN** the user selects a worktree's name in the sidebar with the pointer and presses Ctrl+C, then types `x`
- **THEN** the name is copied to the clipboard, the current terminal's program receives no Ctrl+C, and `x` reaches the current terminal

#### Scenario: Shortcut while nothing holds the keyboard
- **WHEN** the keyboard focus is on the page body and the user presses Alt+Down
- **THEN** the next worktree is selected, its current terminal has the keyboard focus, and nothing reached any terminal's program

#### Scenario: No current terminal
- **WHEN** the selected worktree has no terminals and the user clicks an empty part of the terminal area
- **THEN** no terminal takes the keyboard focus

### Requirement: Preset picker
The page SHALL keep the presets the hub sent for the session and forget them when the session closes. Starting a new terminal SHALL open a picker listing the presets in order, over the terminal area, for the selected worktree and the requested operation; with exactly one preset it SHALL use that preset without showing the picker. Digits 1–9 SHALL choose the preset at that position; arrow keys and Enter SHALL move and choose; Escape or a click outside SHALL cancel without creating anything. The picker SHALL close without creating anything when the selected worktree changes, its host leaves `connected`, the pane it would split closes, or the operation is no longer possible; choosing SHALL check again that the operation is possible. A worktree without terminals SHALL show the same list in the terminal area, choosable by click, digits or arrows and Enter. In either list, the repeats of a held digit or Enter SHALL choose nothing; the repeats of a held arrow key SHALL keep moving.

#### Scenario: Held Enter starts nothing
- **WHEN** the user focuses the label of a worktree without terminals and holds Enter until it repeats
- **THEN** that worktree is selected, its choices are shown, and no `createTerm` is sent

#### Scenario: Picker chooses a preset
- **WHEN** two presets are configured and the user presses Ctrl+Shift+T and then 2
- **THEN** a terminal running the second preset's command opens as a new active tab

#### Scenario: Single preset skips the picker
- **WHEN** only one preset is configured and the user presses Ctrl+Shift+T
- **THEN** a terminal with that preset opens without a picker

#### Scenario: Escape cancels
- **WHEN** the picker is open and the user presses Escape
- **THEN** the picker closes and no `createTerm` is sent

#### Scenario: Worktree switch cancels
- **WHEN** the picker is open and the user selects another worktree
- **THEN** the picker closes and no `createTerm` is sent

### Requirement: Closing terminals
Each pane SHALL have a close control that closes its terminal, and Ctrl+Shift+W SHALL close the focused pane's terminal; a tab's close control SHALL close every terminal of the tab. When any terminal to be closed has not exited, the page SHALL first show a dialog listing those terminals by preset and id and close nothing until the user confirms with its button or Enter; Escape or cancel SHALL close nothing. After confirmation the page SHALL send `closeTerm` for each target still live, treating `unknown-term` as done. The dialog SHALL close by itself when all its targets are gone. When every target has exited, they SHALL close without a dialog.

#### Scenario: Running terminal asks first
- **WHEN** the user presses Ctrl+Shift+W on a pane whose shell is running and then Escape
- **THEN** no `closeTerm` is sent and the terminal keeps running

#### Scenario: Tab close confirmed
- **WHEN** the user closes a tab of two running panes and confirms
- **THEN** both terminals are closed and the tab disappears from every page

#### Scenario: Exited terminal closes at once
- **WHEN** the user closes a pane whose process has exited with code 1
- **THEN** it closes without a dialog

#### Scenario: Mixed tab cancelled closes nothing
- **WHEN** the user closes a tab holding one pane whose process exited with code 1 and one running pane, and cancels
- **THEN** both terminals remain

#### Scenario: Dialog closes when its terminal exits cleanly
- **WHEN** the close dialog lists a single running terminal and that terminal's shell exits with code 0
- **THEN** the dialog closes and no `closeTerm` is sent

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

### Requirement: Attention indicators
Each terminal tab, and each pane of a split, SHALL show one mark for its terminal, the first that applies of: needs input (`state` `input`); exited with failure (the terminal has exited, which only a failed exit leaves visible); done (`unseen` with `state` `idle`); new output (`unseen` with `state` `working`); none otherwise. A tab holding several panes SHALL show the first-ranked mark of its terminals. Each worktree row and each repo tab SHALL show the first-ranked mark among the terminals of that worktree or of that repo's worktrees, counting an exited terminal only while it is `unseen`, with the number of terminals per mark on hover. A worktree row whose worktree has at least one terminal, exited ones included, and shows no mark SHALL show a hollow ring in the mark's place, with `open: <N>` on hover, `<N>` being the number of its terminals; a worktree row without terminals SHALL show neither a mark nor a ring. Repo tabs, terminal tabs and pane headers SHALL show no ring. Marks and rings SHALL follow `activity`, `termExited` and terminal list changes without user action.

#### Scenario: Agent waiting in a hidden worktree
- **WHEN** a terminal in a non-selected worktree of a non-selected repo rings the bell
- **THEN** its worktree row and its repo tab show the needs-input mark

#### Scenario: Viewing clears new output
- **WHEN** a hidden terminal prints output and its worktree is then selected
- **THEN** its new-output mark disappears from the tab, the worktree row and the repo tab

#### Scenario: Failed exit
- **WHEN** a hidden terminal's process exits with code 1
- **THEN** its tab shows the failed-exit mark and its worktree row shows it until the terminal is viewed

#### Scenario: Killed terminal marked failed
- **WHEN** a terminal's shell is killed by a signal sent from outside the daemon
- **THEN** its tab shows the failed-exit mark

#### Scenario: Quiet terminals show a ring
- **WHEN** a worktree has two terminals, neither of them needing input, exited or `unseen`
- **THEN** its worktree row shows a hollow ring titled `open: 2` and no mark, and its repo tab shows neither

#### Scenario: Mark replaces the ring
- **WHEN** one terminal of a worktree whose row shows a ring prints output while hidden
- **THEN** the row shows the new-output mark and no ring, and shows the ring again once the terminal is viewed

#### Scenario: No terminals, no ring
- **WHEN** a worktree's last terminal closes
- **THEN** its worktree row shows neither a mark nor a ring

#### Scenario: Viewed failed exit keeps the ring
- **WHEN** a terminal whose process failed has been viewed and its tab is still open
- **THEN** its worktree row shows a hollow ring and no mark

### Requirement: Page visibility
The page SHALL tell each host which of its terminals the page shows: every pane of the shown tab while the page is visible, none while it is hidden. On becoming hidden or being unloaded it SHALL send `setVisible` with no terminals to every host it told of shown terminals; on becoming visible again, and after every host is restored following a reconnect, it SHALL send the terminals it shows.

#### Scenario: Hidden page sees nothing
- **WHEN** the page becomes hidden and a shown terminal then prints output
- **THEN** the terminal's `unseen` becomes true

#### Scenario: Visible again clears
- **WHEN** the page becomes visible again
- **THEN** it sends `setVisible` with the shown terminals and their `unseen` becomes false

#### Scenario: Reconnect restores visibility
- **WHEN** the hub restarts while the page shows a two-pane tab
- **THEN** after the page reconnects the daemon counts both terminals as visible

### Requirement: Host status display
For each host that is `down` or `outdated` the page SHALL show a banner naming the host, its status and its `reason` when present, with the action the outdated host requirement states. For each host that is `needs-login` the page SHALL show a banner naming the host and saying it needs Tailscale login, with an "Open login link" button that opens the host's `login` URL in a new tab without giving that tab access to the page, and no other action; the tabs it labels SHALL show the status `needs login` and the pills of its rows SHALL show it as the pill requirement states. A `connecting` or `reconnecting` host SHALL show its status only on the tabs it labels and on the pills of its rows.

#### Scenario: Down host banner
- **WHEN** a remote host `box` is `down` with reason `ssh: Could not resolve hostname box`
- **THEN** the page shows a banner naming `box`, `down` and that reason, with an "Install" action

#### Scenario: Recovered host clears the banner
- **WHEN** a `down` host becomes `connected`
- **THEN** its banner disappears

#### Scenario: Needs-login banner with link
- **WHEN** a remote host `box` with repo `/srv/app` is `needs-login` with `login` `https://login.tailscale.com/a/abc123`
- **THEN** the page shows a banner naming `box` with an "Open login link" button linking to that URL in a new tab with no opener, and the tab labelled `box:app` shows `needs login`

#### Scenario: Approved login clears the banner
- **WHEN** a `needs-login` host becomes `connected`
- **THEN** its banner disappears and the tabs it labels show no status

### Requirement: Add repo
The repo tab bar SHALL end with an "Add repo" control opening a dialog with a host selector — listing every host with its status, hosts that are not `connected` disabled, preselecting the host of the selected tab — a list of the repos discovered on the selected host minus those it lists, a filter narrowing that list by substring, and a field for typing an absolute path. Choosing a repo or submitting a path SHALL send `addRepo`; on `done` the dialog SHALL close and the added repo's tab SHALL be selected once the hub lists it; an error SHALL be shown in the dialog. Escape SHALL close the dialog without sending anything.

#### Scenario: Discovered repo added
- **WHEN** the user opens "Add repo", picks a discovered repo of the local host
- **THEN** its tab appears, is selected, and shows its worktrees

#### Scenario: Configured repos not offered
- **WHEN** the local host lists repo `/r/a` and discovery finds `/r/a` and `/r/b`
- **THEN** the dialog offers only `/r/b`

#### Scenario: Typed path refused
- **WHEN** the user submits a typed path that is not a repository's main worktree
- **THEN** the dialog shows the `not-a-repo` error and stays open

### Requirement: Remove repo
Each repo tab SHALL offer a "Remove repo" action that asks for confirmation in the page, naming every listed repo of its group, prefixed `<host>:` for a remote host, and then sends `removeRepos` with every listed repo of its group. A tab whose group holds no listed repo SHALL instead say in the page "<label> is no longer configured; its tab goes once its terminals close.", `<label>` being the tab's label, with only a Close control, and SHALL send nothing. A `busy` reply SHALL tell the user to close the terminals of the repo it names first; any other error SHALL be shown with its message; on `done` the tab SHALL disappear once the hub no longer lists any of them.

#### Scenario: Repo removed
- **WHEN** the user removes a repo without terminals and confirms
- **THEN** its tab disappears

#### Scenario: Busy repo kept
- **WHEN** the user removes a repo with a terminal and confirms
- **THEN** the tab stays and the page says to close the repo's terminals first

#### Scenario: Group removed together
- **WHEN** the tab `app` holds this machine's listed `/r/app`, `box`'s listed `/srv/app` and a discovered clone on `gpu`, and the user removes it and confirms
- **THEN** the confirmation names `/r/app` and `box:/srv/app`, the page sends one `removeRepos` with both, and the tab disappears

### Requirement: Pane headers
A pane SHALL have a header, naming its terminal's preset and id and holding its mark and a close control, only while its tab holds more than one pane; a lone pane's terminal SHALL fill the pane.

#### Scenario: Lone pane without header
- **WHEN** a tab holds one pane
- **THEN** the pane shows no header and its terminal starts at the pane's top

#### Scenario: Split panes with headers
- **WHEN** a single-pane tab is split right
- **THEN** both panes show a header with a close control, and closing one returns the other to a pane without header

### Requirement: Sidebar width
The sidebar's right edge SHALL be a separator that the user can drag, and move by 16 px with the left and right arrow keys when focused, to set the sidebar's width between 160 and 640 px; the terminal area SHALL take the remaining width. The width SHALL be stored per browser when a drag ends or a key moves it and restored on reload; without a stored width, or with a malformed one, it SHALL be 260 px.

#### Scenario: Drag within bounds
- **WHEN** the edge is dragged to 400 px, then to 20 px, then to 5000 px from the sidebar's left
- **THEN** the sidebar is 400 px wide, then 160 px, then 640 px

#### Scenario: Width restored
- **WHEN** the width is set to 384 px and the page is reloaded
- **THEN** the sidebar is 384 px wide

### Requirement: Editing presets
The preset picker and a worktree's preset choices SHALL offer "+ Add preset", opening a form for a name and a command; submitting SHALL trim both, treat an empty command as the login shell (`command` null) and send `addPreset`, closing the form on `done` and showing the refusal in the form otherwise. A blank name, a name of more than 64 characters, a name already taken, or a command of more than 4096 characters SHALL be refused in the form without sending anything; Escape SHALL close the form without sending anything and without closing the picker. While more than one preset exists, each SHALL offer a remove control sending `removePreset` for it; a refusal SHALL be shown on the page. While more than one preset exists, each SHALL be draggable to another position, the gap it would be dropped into marked while dragging, and dropping it elsewhere SHALL send `movePreset` with its new position; in the picker, Alt+Up and Alt+Down SHALL move the highlighted preset one position, which stays highlighted and focused; until the new order arrives, or the move fails, further keyboard moves SHALL be ignored, so each moves the preset that is highlighted. In a worktree's choices, Alt+Up and Alt+Down SHALL act as the worktree shortcuts. Every list SHALL show the presets the hub last sent, and the picker SHALL stay open while presets are edited. A change to the presets SHALL NOT move the keyboard focus out of the add form, and SHALL keep it on the list's highlighted preset when the list had it; closing the add form SHALL return the keyboard focus to the list's highlighted preset while the keyboard focus is in the form or on the page body.

#### Scenario: Alt+Down in the choices selects the next worktree
- **WHEN** the choices of a worktree without terminals have the keyboard focus and the user presses Alt+Down once
- **THEN** the next listed worktree is selected, exactly one worktree further, and the presets keep their order with no `movePreset` sent

#### Scenario: Add form keeps the focus while presets change
- **WHEN** the add form is open in a worktree's choices with the keyboard focus in its name field and another page moves a preset
- **THEN** the list shows the new order and the name field keeps the keyboard focus

#### Scenario: Escape returns the focus to the list
- **WHEN** the user opens the add form in a worktree's choices, presses Escape and then Enter
- **THEN** the form closes and the first preset starts as a new terminal of that worktree

#### Scenario: A completed add leaves a dialog its focus
- **WHEN** an add is pending in a worktree's choices and the editor failure dialog takes the keyboard focus before the add is done
- **THEN** the form closes and the dialog keeps the keyboard focus

#### Scenario: Preset added from the choices
- **WHEN** the user adds a preset `echo` with a command in a worktree's preset choices while another page is open
- **THEN** `addPreset` is sent once, both pages list `echo` last, `config.json` lists it, and choosing it runs its command

#### Scenario: Preset added in the picker
- **WHEN** the user adds a preset in the new-tab picker
- **THEN** the picker stays open, lists the new preset, and choosing it opens a terminal running it

#### Scenario: Preset removed
- **WHEN** the user removes one of two presets
- **THEN** `removePreset` is sent, every page lists only the other preset, `config.json` lists only it, and no remove control is offered any more

#### Scenario: Taken name refused in the form
- **WHEN** the user submits a name that a preset already has, or a blank name
- **THEN** the form says why, nothing is sent, and Escape then closes the form

#### Scenario: Preset dragged to the front
- **WHEN** the user drags the second of two presets onto the upper half of the first in a worktree's choices while another page is open
- **THEN** `movePreset` is sent with position 0, and both pages and `config.json` list the dragged preset first

#### Scenario: Quick keyboard moves
- **WHEN** the first of three presets is highlighted and the user presses Alt+Down twice in quick succession
- **THEN** only that preset moves, by one or two positions

#### Scenario: Preset moved with the keyboard
- **WHEN** the second preset is highlighted in the new-tab picker and the user presses Alt+Up and then Enter
- **THEN** it is listed first, still highlighted and focused, and a terminal running it opens

### Requirement: Deleting worktrees
Right-clicking a worktree other than the main one SHALL open a menu offering "Delete worktree", disabled with the reason on hover for a locked or gone worktree, or while its host is not `connected`; right-clicking the main worktree SHALL open no menu and close an open one; Escape or a press outside SHALL close the menu. Choosing it SHALL send `removeWorktree` with `force` false. On `done` nothing more SHALL be asked. On `worktreeAtRisk` the page SHALL show an in-page confirmation naming the worktree, listing every reason that applies — the commits not in the bases, or that there is no base branch to check against; the uncommitted changes, untracked files included; the running terminals that will be closed, by preset and id — and saying that its branch is kept or, for a detached worktree, that its commits not in the bases become unreachable, naming its head commit; confirming SHALL send `removeWorktree` with `force` true, cancelling SHALL send nothing. The bases SHALL be named as the entries of `bases` in order, each one that is the `ref` of a `fetchFailed` entry followed by " as last fetched", the last two joined by " or " and every other by ", "; the commits sentence SHALL then go on, for each `fetchFailed` entry in order, "; couldn't compare with a fresh <ref> because the fetch failed: <reason>" with that entry's `ref` and `reason`, and end with ".". Without bases the sentence SHALL be "There is no base branch to check that its commits are merged.". Both the commits sentence and the detached note SHALL use the same naming of the bases. A failure SHALL be shown on the page.

#### Scenario: Clean worktree deleted without asking
- **WHEN** the user deletes a worktree whose branch is in the local `main`, without changes or running terminals
- **THEN** it disappears from the sidebar, its directory is gone and no confirmation was shown

#### Scenario: Every reason listed
- **WHEN** the user deletes a worktree with one commit in neither `main` nor `origin/main`, one untracked file and a running terminal `probe` 5
- **THEN** the confirmation lists "It has 1 commit not in main or origin/main.", "It has 1 uncommitted change, untracked files included." and "Running terminals will be closed: probe 5."

#### Scenario: Only one base exists
- **WHEN** the daemon reports 2 commits ahead with `bases` ["main"], or with `bases` ["origin/master"]
- **THEN** the confirmation lists "It has 2 commits not in main." or "It has 2 commits not in origin/master." respectively

#### Scenario: The base is named
- **WHEN** the daemon reports 3 commits ahead with `bases` ["feature-x", "origin/feature-x", "main", "origin/main"] and no failed fetch
- **THEN** the confirmation lists "It has 3 commits not in feature-x, origin/feature-x, main or origin/main."

#### Scenario: Stacked worktree with unmerged commits
- **WHEN** the user deletes a worktree whose branch was created from `feature-x`, with one commit in none of `feature-x`, `origin/feature-x`, `main` and `origin/main`
- **THEN** the confirmation lists "It has 1 commit not in feature-x, origin/feature-x, main or origin/main."

#### Scenario: Fetch failed
- **WHEN** the user deletes a worktree with one commit in neither `main` nor `origin/main` as last fetched, and the remote cannot be reached
- **THEN** the confirmation lists "It has 1 commit not in main or origin/main as last fetched; couldn't compare with a fresh origin/main because the fetch failed: " followed by git's reason and "."

#### Scenario: Two fetches failed
- **WHEN** the daemon reports 1 commit ahead with `bases` ["feature-x", "origin/feature-x", "main", "origin/main"] and `fetchFailed` [`{ref: "origin/feature-x", reason: "r1"}`, `{ref: "origin/main", reason: "r2"}`]
- **THEN** the confirmation lists "It has 1 commit not in feature-x, origin/feature-x as last fetched, main or origin/main as last fetched; couldn't compare with a fresh origin/feature-x because the fetch failed: r1; couldn't compare with a fresh origin/main because the fetch failed: r2."

#### Scenario: Failed ref not among the bases
- **WHEN** the daemon reports 1 commit ahead with `bases` ["main"] and `fetchFailed` [`{ref: "origin/main", reason: "r"}`]
- **THEN** the confirmation lists "It has 1 commit not in main; couldn't compare with a fresh origin/main because the fetch failed: r."

#### Scenario: No base to compare with
- **WHEN** the daemon reports `bases` empty and `ahead` null
- **THEN** the confirmation lists "There is no base branch to check that its commits are merged."

#### Scenario: Detached worktree
- **WHEN** the user deletes a detached worktree with one commit in neither `main` nor `origin/main`
- **THEN** the confirmation lists that commit, says "It has no branch: once it is deleted, its commits not in main or origin/main become unreachable" and names its head

#### Scenario: Detached worktree after a failed fetch
- **WHEN** the daemon reports a detached worktree's commits with `bases` ["main", "origin/main"] and a `fetchFailed` entry for "origin/main"
- **THEN** the detached note says its commits not in main or origin/main as last fetched become unreachable

#### Scenario: Detached worktree without a base
- **WHEN** the daemon reports a detached worktree with `bases` empty
- **THEN** the detached note says "It has no branch: once it is deleted, its commits become unreachable" and names its head

#### Scenario: Fetch reason cannot reshape the dialog
- **WHEN** a `fetchFailed` entry's `reason` contains markup such as `<b>`
- **THEN** it is shown as literal text in the commits sentence

#### Scenario: Cancel keeps the worktree
- **WHEN** the user cancels that confirmation
- **THEN** nothing is sent and the worktree and its terminal remain

#### Scenario: Confirm deletes it
- **WHEN** the user confirms it
- **THEN** the worktree disappears, its terminal is closed and its branch remains

#### Scenario: Main worktree
- **WHEN** the user right-clicks the main worktree
- **THEN** no menu opens, and an open worktree menu closes

### Requirement: Terminal size with several pages
Only a page that has the focus SHALL send `resize`. A page that gains the focus SHALL send `resize` with the size of every terminal it shows, and so SHALL a page for the shown terminals of a host whose link connects again; afterwards it SHALL send a terminal's size only when it differs from the last one it sent. A page without the focus SHALL fit its terminals to its own panes without sending `resize`.

#### Scenario: Background page leaves the size alone
- **WHEN** a second page opens in the background with a smaller window and shows a terminal of the focused page
- **THEN** the PTY keeps the focused page's size

#### Scenario: Focus takes the size over
- **WHEN** the second page gains the focus
- **THEN** the PTY takes the second page's size, and resizing the first page's window while it is in the background does not change it

#### Scenario: Refocus takes it back
- **WHEN** the first page gains the focus again
- **THEN** the PTY takes the first page's current size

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

### Requirement: Hubs menu
The page header SHALL show a hub menu button when there is at least one remote host: on a home page the session's remote hosts, on a remote page its kept `hubs`. The button SHALL be labelled with the name of the page's own hub: on a home page the local host's name as the hub lists it, on a remote page its `host`. The menu SHALL list "This machine" followed by each such host name in order, marking the page's own hub — "This machine" on a home page, its `host` on a remote page. Picking the marked entry SHALL do nothing. On a home page, picking a host SHALL close the menu and open that host's hub as the hub opening requirement states. On a remote page, picking "This machine" SHALL navigate the tab to `http://127.0.0.1:<home>/`, and picking another host SHALL navigate it to `http://127.0.0.1:<home>/#hub=<name>`. On a home page, a fragment with `hub` SHALL open that host's hub once the session greets; a name no remote host carries SHALL show the status `no host named <name>`.

#### Scenario: Menu lists hubs
- **WHEN** a home page's session lists remote hosts `box` and `gpu`
- **THEN** the Hubs menu lists "This machine", `box` and `gpu`, with "This machine" marked

#### Scenario: Button names the page's hub
- **WHEN** a home page's session lists the local host `laptop` and the remote host `box`, and a remote page for `box` is opened
- **THEN** the home page's button reads `laptop` and the remote page's button reads `box`

#### Scenario: No menu without remote hosts
- **WHEN** a home page's session lists only the local host
- **THEN** the header shows no Hubs menu

#### Scenario: Back home from a remote page
- **WHEN** a remote page with `home` 7417, opened from a home page in the same tab, picks "This machine"
- **THEN** the tab shows the home page on `http://127.0.0.1:7417/`, connected with its stored token

#### Scenario: Switching between remotes goes through home
- **WHEN** a remote page for `box` with `home` 7417 picks `gpu`
- **THEN** the tab navigates to `http://127.0.0.1:7417/#hub=gpu`, which opens `gpu`'s hub

#### Scenario: Opening from the address
- **WHEN** a home page is opened with `#code=<code>&hub=box`
- **THEN** it connects and opens `box`'s hub without any click

#### Scenario: Unknown hub in the address
- **WHEN** a home page is opened with `#hub=nope` and no remote host is named `nope`
- **THEN** the status line shows `no host named nope` and the page stays

#### Scenario: Hubs keep their own tabs
- **WHEN** the home page lists repos `/r/app` and `/r/lib`, and `box`'s own hub lists only `/srv/api`
- **THEN** the remote page for `box` shows only the tab of `/srv/api` and its clones on the hosts `box`'s hub lists

### Requirement: Hub opening status
Opening a host's hub from a home page SHALL send `openHub` for that host and show a status line beside the Hubs menu for the latest opening only, ignoring any reply to an earlier one: `Opening <host>…` while waiting; on `hubLogin`, `<host> needs Tailscale login` with an "Open login link" button opening the `login` URL in a new tab without giving that tab access to the page; on `hub-outdated`, `<host>: <message>` with a "Reinstall on <host>" button, which sends `installHub`, shows `Installing on <host>…`, and on `done` opens the hub again; on any other error, `<host>: <message>` with a × that clears the line; on `hubOpened`, navigation of the tab to its `url`. A remote page SHALL never send `openHub`.

#### Scenario: Opening navigates the tab
- **WHEN** the user picks `box` in the Hubs menu and the hub replies `hubOpened` with `http://127.0.0.1:7418/#code=<code>&host=box&home=7417&hubs=box`
- **THEN** the same tab shows `box`'s hub on `http://127.0.0.1:7418/`, titled `worktree-term — box`, listing `box`'s own repos

#### Scenario: Login link while opening
- **WHEN** the hub replies `hubLogin` with `https://login.tailscale.com/a/abc123` and, after approval, `hubOpened`
- **THEN** the status line shows `box needs Tailscale login` with an "Open login link" button linking to that URL in a new tab with no opener, and then the tab navigates to the remote hub

#### Scenario: Outdated remote reinstalled from the status line
- **WHEN** the hub replies `error` with code `hub-outdated` for `box` and the user clicks "Reinstall on box"
- **THEN** the page sends `installHub` for `box`, shows `Installing on box…`, and after `done` sends `openHub` for `box` again

#### Scenario: Failure shown with its reason
- **WHEN** the hub replies `error` with code `hub-failed` and message `ssh: Could not resolve hostname box`
- **THEN** the status line shows `box: ssh: Could not resolve hostname box` with a ×, and the tab stays on the home page

#### Scenario: Later pick wins
- **WHEN** the user picks `box`, then `gpu` before `box`'s reply arrives, and `box`'s `hubOpened` arrives first
- **THEN** the tab does not navigate to `box` and the status line shows `Opening gpu…`

### Requirement: Page title
A home page's title SHALL be `worktree-term`; a remote page's title SHALL be `worktree-term — <host>`.

#### Scenario: Remote page titled by host
- **WHEN** a page is opened with a remote fragment whose `host` is `devbox`
- **THEN** its title is `worktree-term — devbox`

### Requirement: Out-of-memory exits
The tab of a terminal whose `exit` has `oom` true, and its pane header in a split, SHALL say `killed: out of memory` in place of the generic exit indication, on every page, and keep the terminal's screen readable until it is closed; the terminal SHALL be counted as exited with failure for marks.

#### Scenario: Out-of-memory kill shown on every page
- **WHEN** two pages show a worktree whose terminal is killed for lack of memory
- **THEN** both pages show `killed: out of memory` on its tab and its screen stays readable

#### Scenario: Out-of-memory kill in a split
- **WHEN** one pane of a two-pane split is killed for lack of memory
- **THEN** its pane header says `killed: out of memory` and the other pane keeps running

#### Scenario: Page opened after the kill
- **WHEN** a page connects after a terminal was killed for lack of memory
- **THEN** its tab says `killed: out of memory`

### Requirement: Preset limits on new terminals
Every `createTerm` the page sends SHALL carry, as `memory`, the chosen preset's `memory` as last received in `presets`, or `{}` when it has none.

#### Scenario: Limits travel with the preset
- **WHEN** the hub sends a preset `tests` with `memory` `{max: "24G"}` and the user opens a new tab with it
- **THEN** the page sends `createTerm` with `memory` `{max: "24G"}`

#### Scenario: Preset without limits
- **WHEN** the user splits a pane choosing a preset without `memory`
- **THEN** the page sends `createTerm` with `memory` `{}`

### Requirement: Open in editor
The tab bar SHALL offer an "Open in editor" control at its right end, after the split controls, titled `Open in editor (right-click to change the command)` and showing a code-window icon — a window outline with `</>` inside — drawn in the current text colour; when the tabs overflow the tab bar it SHALL stay fully visible and usable. It SHALL be disabled, its title then giving the reason, while no worktree is selected, the selected worktree is prunable or gone, the selected worktree's host is not `connected`, the page is a remote page, no `editor` has been received, or a request it sent has not been answered. Choosing it SHALL send `openEditor{req, host, worktree}` with the selected worktree's host and path and show nothing on `done`. An `error` answer SHALL open a dialog with a Close control: for `editor-missing` it SHALL say "Could not find `<program>`. Install it, or right-click the editor button to set the command of the editor you prefer.", `<program>` being `sshfs` or `fusermount3` when the error's message is exactly that name, else the first word of the editor command the page shows; for any other code it SHALL say "Could not open the editor: <message>" with the error's message, shown as text.

#### Scenario: Control at the right end
- **WHEN** a worktree with three tabs is selected
- **THEN** the "Open in editor" control is the last control of the tab bar, after split right and split down

#### Scenario: Control stays visible on overflow
- **WHEN** the tabs overflow the tab bar
- **THEN** the "Open in editor" control is fully visible and choosing it sends `openEditor`

#### Scenario: Code-window icon
- **WHEN** the page is shown
- **THEN** the control shows the code-window icon and no text glyph

#### Scenario: Opening the selected worktree
- **WHEN** a local worktree at `/r/feat x` is selected and the control is chosen
- **THEN** the page sends `openEditor` with this machine's host and `worktree` `/r/feat x`, and the control is disabled until the answer arrives

#### Scenario: Opening a remote worktree
- **WHEN** a worktree `/srv/app-wt` of the `connected` remote host `box` is selected on a home page and the control is chosen
- **THEN** the page sends `openEditor` with `box`'s host index and `worktree` `/srv/app-wt`

#### Scenario: Disabled without a worktree
- **WHEN** no worktree is selected
- **THEN** the control is disabled and its title says no worktree is selected

#### Scenario: Disabled for remote worktrees
- **WHEN** any worktree is selected on a remote page
- **THEN** the control is disabled and its title says to open the editor from this machine's page

#### Scenario: Disabled while the host is not connected
- **WHEN** a worktree of a remote host that is `reconnecting` is selected
- **THEN** the control is disabled and its title gives the host's status

#### Scenario: Disabled for prunable and gone worktrees
- **WHEN** a prunable worktree, or a gone worktree with live terminals, is selected
- **THEN** the control is disabled

#### Scenario: Missing editor
- **WHEN** the editor command is `kate` and the answer is `error` with code `editor-missing`
- **THEN** a dialog says "Could not find `kate`. Install it, or right-click the editor button to set the command of the editor you prefer."

#### Scenario: Missing mount program
- **WHEN** a remote worktree is opened and the answer is `error` with code `editor-missing` and message `sshfs`
- **THEN** the dialog names `sshfs`

#### Scenario: Other launch failure
- **WHEN** the answer is `error` with code `editor-failed` and message `<b>no</b>`
- **THEN** a dialog says "Could not open the editor: <b>no</b>" with the markup shown as text

### Requirement: Editing the editor command
Right-clicking the "Open in editor" control, enabled or disabled, SHALL open a form beside it, except on a remote page and before `editor` has been received. The form SHALL hold a text field with the editor command the page shows, focused and selected, the hint "{path} stands for the worktree path; without it, the path is added at the end.", and the controls Save, Reset to default and Cancel. Save, or Enter in the field, SHALL trim the text and refuse it in the form without sending anything when it is blank, longer than 4096 characters or not a valid editor command; it SHALL close the form without sending anything when the text equals the shown command; otherwise it SHALL send `setEditor{req, command}`. Reset to default SHALL send `setEditor{req, command: null}`. `done` SHALL close the form; an `error` SHALL be shown in the form. Cancel, Escape or a press outside the form SHALL close it without sending anything. The page SHALL show the editor command the hub last sent.

#### Scenario: Command saved
- **WHEN** the form is opened, `code {path}` is entered and saved
- **THEN** the page sends `setEditor` with `command` `code {path}`, closes the form on `done`, and shows `code {path}` once `editor` arrives

#### Scenario: Reset to default
- **WHEN** the command is `code {path}` and Reset to default is chosen
- **THEN** the page sends `setEditor` with `command` null and, once `editor` arrives, the form shows `kate`

#### Scenario: Invalid command refused in the form
- **WHEN** a blank text, a text of 4097 characters or `code "{path}` is saved
- **THEN** the form shows a refusal and nothing is sent

#### Scenario: Unchanged command not sent
- **WHEN** the form is saved with the command it opened with
- **THEN** the form closes and nothing is sent

#### Scenario: Escape closes without saving
- **WHEN** the command is edited and Escape is pressed
- **THEN** the form closes, nothing is sent and the command is unchanged

#### Scenario: Right-click on a disabled control
- **WHEN** no worktree is selected and the control is right-clicked on a home page
- **THEN** the form opens

#### Scenario: No form on a remote page
- **WHEN** the control is right-clicked on a remote page
- **THEN** no form opens

#### Scenario: Refusal shown in the form
- **WHEN** a saved command is answered with `error` code `internal`
- **THEN** the form stays open and shows the error's message

### Requirement: Pull request icons
A worktree row whose branch has a pull request in the latest `prStatus` received for its repo since the repo's latest `repoState` SHALL show a pull request icon directly left of its attention mark or ring. The icon SHALL be GitHub's glyph for the `state` in GitHub's colour: open (green), draft (grey), merged (purple), closed (red). An open or draft pull request SHALL also carry a badge at the glyph's corner: a red ✕ when `checks` is `failing` or `conflicts` is true, else an amber dot when `checks` is `pending`, else none; a merged or closed one SHALL carry none. On hover the icon SHALL show one line: `#<number> <state>`, followed for an open or draft pull request by ` · checks failing` or ` · checks pending`, then ` · conflicts` when conflicting, then ` · changes requested`, ` · approved` or ` · review required` for its review. A primary click on the icon SHALL open the pull request's URL in a new window and SHALL NOT change the selected worktree. A row without a pull request, a detached row and a gone row SHALL show no icon and reserve no space for one, with marks and rings staying aligned at the row's right edge. Rows SHALL render without waiting for a status, and icons SHALL appear, change and disappear as `prStatus` messages arrive, without user action.

#### Scenario: Icons by state
- **WHEN** a repo's worktrees are on branches with an open pull request whose checks pass, an open one whose checks fail, a merged one, and none
- **THEN** the rows show the open glyph without a badge, the open glyph with a red ✕, the merged glyph, and no icon

#### Scenario: Pending and draft
- **WHEN** a branch has a draft pull request whose checks are pending
- **THEN** its row shows the draft glyph with an amber dot

#### Scenario: Hover line
- **WHEN** the user hovers the icon of open pull request #123 whose checks fail and whose review requests changes
- **THEN** it shows `#123 open · checks failing · changes requested`

#### Scenario: Merged hover line
- **WHEN** the user hovers the icon of merged pull request #7
- **THEN** it shows `#7 merged`

#### Scenario: Click opens the pull request
- **WHEN** the user clicks the icon of an unselected worktree's pull request
- **THEN** a new window opens the pull request's URL and the selected worktree does not change

#### Scenario: No pull request, no space
- **WHEN** a row has no pull request and another row in the same repo has one
- **THEN** the first row shows no icon, and both rows' marks and rings line up at the right edge

#### Scenario: Icon follows GitHub without reload
- **WHEN** a pull request shown as open is merged on GitHub
- **THEN** its row shows the merged glyph within one refresh interval, without a reload

#### Scenario: Second page shows icons
- **WHEN** a second page connects to the same hub while the first shows pull request icons
- **THEN** the second page shows the same icons without a new status request

#### Scenario: No gh, no icons, no error
- **WHEN** the host has no `gh`, or `gh` is not logged in
- **THEN** the page shows no pull request icons and no error

### Requirement: Clone discovery
When its session starts, the page SHALL send `discoverRepos` once for every `connected` host, this machine included, and for every other host once, when it first becomes `connected` in the session; a host whose discovery failed SHALL be discovered again when it next becomes `connected`; it SHALL NOT otherwise discover again in that session. It SHALL watch, once per (host, path), every discovered repo that its host does not list and whose origin is not null and equals the known origin of a listed repo of any host, as soon as both are known, also when that origin becomes known after the discovery reply; it SHALL NOT watch any other discovered repo. Replies to these requests SHALL be told apart from the "Add repo" dialog's by their request ids, and neither SHALL affect the other.

#### Scenario: Remote clone found and watched
- **WHEN** this machine lists `/r/app` with origin `github.com/acme/app`, and discovery on remote host `box` finds `/home/me/src/app` with that origin and `/home/me/src/other` with another
- **THEN** the page watches `/home/me/src/app` on `box` and not `/home/me/src/other`

#### Scenario: Local clone found
- **WHEN** this machine lists `/r/app` and discovery on this machine finds `/r/app-2` with the same origin
- **THEN** the page watches `/r/app-2`

#### Scenario: Host connecting later is discovered once
- **WHEN** remote host `box` is `down` when the session starts, becomes `connected`, drops and connects again
- **THEN** the page sends `discoverRepos` for `box` exactly once, after its first connection

#### Scenario: Origin known after discovery
- **WHEN** discovery on `box` replies before the `repoState` of this machine's listed `/r/app` arrives with the matching origin
- **THEN** the page watches `box`'s matching clone once that `repoState` arrives

#### Scenario: Null origins never match
- **WHEN** a listed repo and a discovered repo both have a null origin
- **THEN** the discovered repo is not watched

#### Scenario: Add repo unaffected
- **WHEN** the "Add repo" dialog's discovery and the session's discovery for the same host are both pending
- **THEN** the dialog shows only its own reply's repos and the session's watches follow only its own reply

### Requirement: Host and clone pills
A row of a remote host's worktree SHALL show, after its label, a pill with the host's name, coloured by a hue derived from the name alone; when the tab holds more than one clone on that host, the pill SHALL read `<host> · <clone>`. A row of a local worktree SHALL show no pill, unless the tab holds more than one clone on this machine, in which case it SHALL show a muted pill reading `<clone>`. A clone's label SHALL be its directory name, adding leading path segments until the labels of that host's clones in the tab are unique. While a row's host is `connecting` or `reconnecting` its pill SHALL be dimmed, and while it is `down`, `outdated` or `needs-login` the pill SHALL be shown in the error colour; the pill's hover text SHALL give the host's name and status. Pills SHALL take no part in the name search, and at the minimum sidebar width the pill SHALL stay visible while the label is truncated.

#### Scenario: Single local clone unchanged
- **WHEN** a tab holds one local clone and no other
- **THEN** its rows show no pill

#### Scenario: Remote rows carry the host
- **WHEN** a tab holds this machine's `/r/app` and remote host `box`'s `/srv/app`
- **THEN** `box`'s rows show a pill `box` and this machine's rows show none

#### Scenario: Several clones on one host
- **WHEN** a tab holds `box`'s `/srv/app` and `/srv/x/app`, and this machine's `/r/app` and `/r/app-2`
- **THEN** `box`'s rows show `box · srv/app` and `box · x/app`, and this machine's rows show `app` and `app-2`

#### Scenario: Same colour everywhere
- **WHEN** rows of `box` appear in two tabs and in two pages
- **THEN** every `box` pill has the same colour

#### Scenario: Host status on the pill
- **WHEN** `box` becomes `reconnecting` and then `down`
- **THEN** its pills are dimmed and then shown in the error colour, and hovering one says `box: down`

### Requirement: Reordering repo tabs
While more than one repo tab is shown, each SHALL be draggable to another position in the tab bar; a single tab SHALL NOT be draggable. While a tab is dragged over a tab, the gap it would be dropped into SHALL be marked: the gap before that tab over its left half, the gap after it over its right half. Dropping the tab into a gap not beside it SHALL send `setTabOrder` once; dropping it into a gap beside it, dropping it outside the tabs, or cancelling the drag SHALL send nothing; in every case the mark SHALL be removed. Dragging a tab SHALL NOT select it. The tabs SHALL move only when the hub's `tabOrder` arrives; a failed `setTabOrder` SHALL be reported on the page, the tabs keeping their order.

The `order` sent SHALL be the keys of the shown tabs in their new order, together with the **kept** keys: the keys of the hub's tab order that are no shown tab's key and are not dead. A key SHALL be **dead** unless a repo whose origin is still unknown could yet form its group: a key `origin:<origin>` SHALL be dead when the origin of every repo the hosts list or the page keeps is known; every other key that is no shown tab's key SHALL be dead, since a repo of unknown origin already forms the group of its own key. Each kept key SHALL be placed directly after the nearest key before it in the hub's tab order that is itself sent, or first when there is none; kept keys sharing that place SHALL keep their order.

Alt+Left and Alt+Right, and every other use of the order of the tabs, SHALL follow the order shown.

#### Scenario: Tab dragged to the front
- **WHEN** the tabs are `a`, `b`, `c`, the hub's tab order is empty, another page is open, and the user drags `c` onto the left half of `a`
- **THEN** `setTabOrder` is sent once with the keys of `c`, `a`, `b` in that order, both pages show `c`, `a`, `b`, and `config.json` lists those keys under `tabOrder`

#### Scenario: Tab dragged to the end
- **WHEN** the tabs are `a`, `b`, `c` and the user drags `a` onto the right half of `c`
- **THEN** the tabs are `b`, `c`, `a`

#### Scenario: Order survives a reload
- **WHEN** the user has dragged `c` before `a` and reloads the page
- **THEN** the tabs are `c`, `a`, `b`

#### Scenario: Gap marked while dragging
- **WHEN** the user drags `a` over the right half of `b` without dropping
- **THEN** the gap after `b` is marked, no other gap is marked, and nothing is sent

#### Scenario: Drop beside itself sends nothing
- **WHEN** the tabs are `a`, `b`, `c` and the user drops `b` onto the right half of `a` or onto the left half of `c`
- **THEN** no `setTabOrder` is sent, no gap stays marked, and the tabs keep their order

#### Scenario: Cancelled drag sends nothing
- **WHEN** the user drags a tab over another and presses Escape, or releases it outside the tab bar
- **THEN** no `setTabOrder` is sent, no gap stays marked, and the tabs keep their order

#### Scenario: Dragging does not select
- **WHEN** the tab `a` is selected and the user drags `c` before `a`
- **THEN** the tab `a` is still selected, with the same worktree

#### Scenario: Single tab not draggable
- **WHEN** one repo tab is shown
- **THEN** it is not draggable

#### Scenario: Remove control still works
- **WHEN** more than one tab is shown and the user clicks a tab's remove control
- **THEN** the removal is asked for as before and no `setTabOrder` is sent

#### Scenario: Keyboard navigation follows the shown order
- **WHEN** the tabs were `a`, `b`, `c` with `a` selected, the user has dragged `c` before `a`, and presses Alt+Left and then Alt+Right twice
- **THEN** `c` is selected, and then `a` and `b`

#### Scenario: Added repo trails the ordered tabs
- **WHEN** the tab order names `c`, `a`, `b` in that order and a repo `d` with a new origin is added to `config.json` before every other repo
- **THEN** the tabs are `c`, `a`, `b`, `d`

#### Scenario: Refusal reported
- **WHEN** the user drops a tab elsewhere and the hub answers `error`
- **THEN** the page reports that reordering the tabs failed with the hub's message, and the tabs keep their order

#### Scenario: Absent key that may return is kept in place
- **WHEN** the hub's tab order is [`origin:o/a`, `origin:o/api`, `origin:o/b`], the tabs are `a`, `b` and `box:api`, `box` being `down` and its `/srv/api` of unknown origin, and the user drags `b` before `a`
- **THEN** the `order` sent is [`origin:o/b`, `origin:o/a`, `origin:o/api`, `box:/srv/api`]

#### Scenario: Dead keys dropped
- **WHEN** the hub's tab order is [`origin:o/gone`, `origin:o/a`, `this:/r/old`, `origin:o/b`], every repo's origin is known, the tabs are `a`, `b`, and the user drags `b` before `a`
- **THEN** the `order` sent is [`origin:o/b`, `origin:o/a`]

#### Scenario: Kept key after a dead one keeps its place
- **WHEN** the hub's tab order is [`origin:o/a`, `nohost:/x`, `origin:o/k1`, `origin:o/k2`, `origin:o/b`], the tabs are `a`, `b` and a tab of unknown origin, and the user drags `b` before `a`
- **THEN** in the `order` sent `origin:o/k1` and `origin:o/k2` directly follow `origin:o/a` in that order, and `nohost:/x` is absent

#### Scenario: Kept key with nothing before it goes first
- **WHEN** the hub's tab order is [`origin:o/k`, `origin:o/a`, `origin:o/b`], the tabs are `a`, `b` and a tab of unknown origin, and the user drags `b` before `a`
- **THEN** the `order` sent starts with `origin:o/k`, followed by `origin:o/b` and `origin:o/a`

#### Scenario: Merged repo's own key dropped
- **WHEN** the hub's tab order is [`box:/srv/app`, `origin:o/a`, `origin:o/b`], `box`'s `/srv/app` has joined the tab `a`, `/srv/api` of `box` has an unknown origin, and the user drags `b` before `a`
- **THEN** the `order` sent holds `origin:o/b`, `origin:o/a` and `box:/srv/api`, and not `box:/srv/app`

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
