## MODIFIED Requirements

### Requirement: Repo tabs
The page SHALL show one tab per repo group. Every repo a host lists SHALL belong to exactly one group: the group of its origin when its origin is known and not null, otherwise a group of its own. A listed repo's origin SHALL be known from its latest `repoState` in the session, and SHALL stay known while its host is not `connected`. A discovered clone SHALL join the group of its origin and SHALL NOT form a group. A group's **hub position** SHALL be that of its first listed member in hub order — the hosts in the hub's order, each host's repos in order. Tabs whose group's key is in the tab order the hub last sent SHALL come first, in that order; every other tab SHALL follow, by hub position; a key of the tab order that is no group's key SHALL be ignored. The tabs SHALL follow a `tabOrder` from the hub without a reload. Each tab SHALL be labelled like its group's first listed member: the repo directory's name, adding leading path segments until the labels of that host's repos are unique, prefixed `<host>:` for a remote host. Hovering a tab SHALL show the path of every repo in its group, prefixed `<host>:` for a remote host. The selected tab SHALL be shown in the accent colour. A listed repo whose watch fails SHALL show the error and its path in its tab's area. A tab whose first listed member's host is not `connected` SHALL show that host's status. A group's key SHALL be `origin:<origin>` for an origin group and `<host name>:<repo>` for a repo of its own. A tab's view preferences — its filter switches, name search and selected worktree — SHALL be stored under its group's key; a preference stored under any other key SHALL be ignored.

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

## ADDED Requirements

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
