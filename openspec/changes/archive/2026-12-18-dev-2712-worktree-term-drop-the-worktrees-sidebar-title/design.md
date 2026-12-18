## Context

See proposal.md (Why). The change icons of DEV-2687 are the base: `daemon.openspec` derives one entry per worktree,
`daemon.server` sends `changeStatus`, the hub forwards daemon events generically, `web.client` stores the list per
(host, repo) and `web.ui` renders the icons. Constraints that shape the approach:

- Daemon principle 5: worktree state is observed by events, never by polling. Whether a worktree has `openspec/` is
  worktree state.
- System principle 5: the new field is schema-parsed; principle 6: a failed computation is logged, never swallowed;
  principle 8: tests in every tier; principles 1 and 2: imports only along model arrows, through `index.ts`.
- Protocol: schema first, strict decoders; `changeStatus` travels on both links, so both versions rise.
- Web principle 2: only `web.client` decodes, so the flag reaches `web.ui` through the store.

No element, arrow, allowlist entry or arc42 clause changes.

## Goals / Non-Goals

**Goals:**
- The page knows that a repo uses OpenSpec even while no branch has a change, so the toggles stay put.
- One definition of a row's kind, shared by the row's icon and the filter, so the two cannot disagree.

**Non-Goals:**
- Any change to the row icons: a row already shows one only with `openspec/` and a change for its branch.
- The change filters taking part in the default selection (decision 2).
- A fallback for a daemon that does not send `openspec`: a daemon on protocol 14 is already shown as outdated.
- Stealth repos (change kept in la's private OpenSpec store): no icon, so their rows count as "No icon".

## Decisions

Wire:
- `changeStatus{repo, changes, openspec}`, `openspec` a required boolean. `DAEMON_PROTOCOL_VERSION` 15,
  `BROWSER_PROTOCOL_VERSION` 20; `wire.golden.json` re-blessed.

Daemon (`src/daemon/openspec`, `src/daemon/server`):
- A successful derivation also says whether the worktree has `openspec/`. It checks this for every worktree that is
  not bare, before the id is looked at, so a detached worktree and one whose id is not looked up answer too.
- A worktree without an id still returns watch targets: enough to see its `openspec/` appear and disappear (its root;
  the directory's removal must be seen as well). Today such a worktree returns no targets and is never recomputed.
- The monitor keeps the answer per worktree, false until a computation succeeded, unchanged by a failed one. The
  repo's flag is the OR over its worktrees. What is compared with the last send is the list and the flag together,
  so a flag-only change is sent and an unchanged pair is not.
- The service's `changed` callback and `cached` carry the flag with the list; `daemon.server` sends both, on a
  change and from memory after `repoState`.

Web client:
- `RepoState` gains `openspec`, false until a `changeStatus` arrives, reset to false by `repoState`, with the same
  lifecycle as `changes`.

Web UI:
- Kinds: `active`, `local` (`uncommitted`, `unpushed`), `archived`, `conflict`, `none`. A row's kind comes from the
  same lookup that gives the row its icon (`rowChange`), null giving `none`; gone rows are `none`.
- The toggles are shown while any member of the selected tab has `openspec` true. While they are not shown, the
  filter is taken as all off; the stored settings are untouched.
- The list is `visibleRows` with one more condition; the selected row stays listed as before. Alt+Up/Down already
  walk that list.
- Storage: one more per-browser record keyed by tab key, holding that tab's kinds that are on; written through the
  view's existing store path, so a refused write shows the existing notice. A malformed stored value counts as all
  off.
- Setting a change filter does not release the held default selection, unlike "Starred" and "Open".
- Toggles are `<button aria-pressed>` with `title` and `aria-label`; glyphs are the row icons' Octicons plus Octicons
  `circle-slash` (16 px path copied exactly, MIT). On colours are the row icons' colours.
- The `sidebar-title` element and its style are removed.

### Decisions log

1. **How the page knows a repo uses OpenSpec.** Options: the daemon reports a flag on `changeStatus`; the page infers
   it from the presence of entries. Taken: the daemon flag, true when any non-bare worktree has `openspec/`. It
   matches the request literally, and the toggles do not come and go with the first and last change. Accepted cost:
   both protocol versions rise and remote daemons must be updated. (user)
2. **Default selection.** Options: the change filters take part like "Starred" and "Open"; they take no part, like
   the name search. Taken: no part. Change statuses arrive after the worktree list, so taking part would make the
   default depend on arrival order. (user)
3. **Row icons need no change.** They already require `openspec/` and a change for the branch. (default)
4. **Hidden toggles filter nothing, settings kept.** A filter with no visible control could hide rows with no way to
   turn it off. (default)
5. **Tab with several clones.** The toggles show when any member has the flag; rows of a clone without OpenSpec are
   "No icon". (default)
6. **Detached worktrees count for the flag.** The flag is about the repo's files, not about a branch's change.
   (default)
7. **"No icon" glyph is circle-slash.** An empty circle would read as the hollow ring that means "has terminals".
   (default)
8. **Glyph-only pressed buttons, not switches.** The issue asks for compact toggles without labels. (default)
9. **One amber toggle for `uncommitted` and `unpushed`.** From the issue: one toggle per glyph. (default)
10. **`openspec` is required on the wire.** No fallback for older daemons, which are shown as outdated. (default)
11. **Worktrees without a looked-up id are watched and computed.** Finding: derivation returns before inspecting or
    watching a detached worktree or one with an invalid id, so `openspec/` appearing there could not flip the flag.
    Folded: stated in the daemon delta and above, with unit and process tests for both. (codex)
12. **What a failed computation does to the flag.** Finding: untested and undefined for a first failure. Folded: a
    failure keeps the worktree's last answer; a worktree never computed successfully counts as without `openspec/`;
    scenarios "Failed computation keeps the flag", "First computation fails" and "Flag alone changes". (codex)
13. **Selection requirement wording.** Finding: "toggles never move the selection" contradicts the Selection
    requirement, which re-picks the default when a filter switch is flipped. Folded in part: the requirement now
    names "Starred" and "Open" and says the change filters play no part. Rejected in part: no existing scenario or
    test is rewritten, because "Starred" and "Open" behave as before. (codex)
14. **Tab with several clones is tested.** Finding: no coverage of a clone without OpenSpec beside one with it.
    Folded: scenario "One clone with OpenSpec, one without", unit and e2e. (codex)
15. **Flag-only live update is tested.** Finding: no test where the flag changes while the list stays empty. Folded:
    daemon scenario "Flag follows the directory" (process) and web scenario "Toggles follow the directory without
    reload" (e2e). (codex)
16. **The 160 px test uses an OpenSpec repo.** Finding: the existing test would not show the toggles. Folded: the
    "Narrow sidebar" scenario names an OpenSpec repo and every control. (codex)

## Risks / Trade-offs

- [Watching the root of a worktree without an id adds one watch per such worktree and fires on any file created
  there] → the computation for such a worktree is one `stat`, debounced, and runs under the existing limit of 4.
- [Toggles appear a moment after the rows on load, because `changeStatus` follows `repoState`, so a stored filter
  narrows the list slightly after it is first drawn] → accepted; the daemon sends the kept status before `done`, so
  on a repo already watched it is the same burst.
- [Seven controls in a 160 px header] → the header wraps; the e2e narrow test checks every control's bounds.

## Migration Plan

Both protocol versions rise, so a hub and its local daemon restart together on upgrade, and each remote host shows
as outdated until its daemon is reinstalled from the page, as for any protocol bump. No stored data changes shape;
the new per-browser record is absent until a toggle is first used.
