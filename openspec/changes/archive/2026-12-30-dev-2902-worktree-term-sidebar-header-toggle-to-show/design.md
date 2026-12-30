## Context

See proposal.md for the why. The client already holds each repo's latest `claudeSessions` (`RepoState.sessions`, cleared on every `repoState` in `src/web/client/store.ts`), so the change is web-only.

The sidebar has two kinds of list filter today:

- `WorktreeFilter { checked, open }` — the filter switches. `defaultRow` and `visibleRows` both receive it, so they choose the default selection.
- `ChangeFilter` and the name search — passed only to `visibleRows`, so they never affect the default.

`View` holds the default selection as soon as a tab's rows exist (`holdDefault` runs in an effect). `claudeSessions` arrives in its own message after `repoState`, like `changeStatus`.

Applicable principles: `typescript.web` 1 (no Node APIs), 2 (only `client` decodes wire data; `ui` reads the store's decoded sessions), 5 (toggling makes no network round trip); `system` 1–2 (imports follow the model; `ui -> client` already exists), 4 (strict compiler/lint), 6 (a refused storage write is reported, not swallowed), 8 (tests in each tier). No model or arc42 change. The spec delta stays in `web`, which `typescript.web` owns.

## Goals / Non-Goals

**Goals:**

- One rule decides whether a filter can affect the default selection, enforced by what each function receives.
- One glyph toggle component and one style for every glyph-only header toggle.

**Non-Goals:**

- No change to the row session glyph (`rowSession`) or to "Open", which still ignores session glyphs.
- No protocol, daemon or hub change.

## Decisions

### Filters outside the default go only to `visibleRows`

`visibleRows`'s trailing parameter becomes one options object holding every filter that does not choose the default: `{ changes?: ChangeFilter; session?: SessionFilter }`, with `SessionFilter { on: boolean; has: (row: RowId) => boolean }`. `defaultRow` keeps calling `visibleRows` without it, so no filter placed there can leak into the default. A new filter that should not choose the default needs no extra code path. Alternative rejected: adding `session` to `WorktreeFilter` and masking it out in `defaultRow`, a check that has to be kept right by hand.

### Session log lookup apart from the glyph

`hasSessionLog(members, row)` in `src/web/ui/sessions.ts` finds the member holding the row (same host, a worktree or terminal at the row's path, as `rowDetails` does) and checks for an entry for the path in that member's `sessions`. It ignores terminals, gone and prunable rows, unlike `rowSession`, which decides whether the glyph shows. Before the first `claudeSessions` since `repoState`, `sessions` is empty, so only the selected row is listed, with no extra state.

### Storage

A new key, `wtd.sessionFilters`, holds a `RepoFilters` record (`{ [groupKey]: 'session' }`), loaded and written like `wtd.openFilters`. `withFilter`/`isFilterOn` are reused by widening their switch-name parameter to cover `'session'`. `setSessionFilter(on)` writes through `View.store`, which reports a refused write, and does not call `releaseDefault`.

### One glyph toggle

`app.tsx` gets one `GlyphToggle` (button, `aria-pressed`, hover text as `title` and `aria-label`, a 16 px Octicons path at 12 px, a tone class). The change filters, "Starred" and the session log toggle all render through it. "Open" keeps `FilterToggle`. "Starred" swaps its path between `star` and `star-fill`; the session toggle uses `SPEECH_BUBBLE`. The header's glyph toggles mount keyed by the selected tab's key, as `ChangeFilters` is today, and the glyph toggle style has no transition, so switching tabs never animates them. Test ids: `filter-checked` stays on "Starred", `filter-session` is new.

### Header layout

The `.sidebar-filters` row is "Open", then a tight group (2 px gap) of "Starred" and the session toggle, then the change filter group, with the existing 10 px gap between them. `.change-filter` generalises to `.glyph-toggle` with tone classes (`star`, `text`, and the change tones). On colours: "Starred" uses `--star`, the session toggle `--text`.

### Decisions log

1. Session filter form: glyph-only toggle with the speech bubble the rows show. Options: speech bubble, two bubbles (`comment-discussion`), history clock. Taken: speech bubble, so one symbol keeps one meaning across the sidebar. (user)
2. "Starred" becomes a glyph-only toggle using Octicons `star` / `star-fill`. Options: Octicons, text ☆ / ★. Taken: Octicons, which match the neighbouring glyphs' weight and style. (user)
3. Header order: name search, "Open", "Starred", session log toggle, change filters, with "Starred" and the session toggle as a tight pair. (user)
4. "Open" stays a text switch: the brief named only the star. (user)
5. Default selection: the session filter plays no part, like the change filters and the search. Options: take part like "Starred"/"Open", or stay out. Taken: stay out, so the default never depends on when `claudeSessions` arrives relative to the default being held. (user delegated the choice; chosen by the agent)
6. On colours: "Starred" in the star colour, the session toggle in the text colour, as the approved draft shows. (default)
7. A row counts by its `claudeSessions` entry, terminals, gone and prunable rows included. (issue)
8. Separate storage key `wtd.sessionFilters`, leaving every other stored setting untouched. (default)
9. The session toggle is always shown, not only in OpenSpec repos. (default)
10. Test ids: keep `filter-checked`, add `filter-session`. (default)
11. Requirements say "as the sidebar lists them" / "the other sidebar filters", defined once in "Worktree filters", instead of naming every filter. (default)
12. "Repo tabs" names the session log filter and change filters among the preferences stored under the group key. (codex)
13. Tasks list every existing e2e that drives "Starred" as a checkbox, and every header-order assertion and contract comment to update. (codex)
14. Scenarios and tests cover the `repoState` reset of sessions and the state before the first `claudeSessions`. (codex)
15. Scenarios and tests cover combinations with "Open", "Starred", a change filter and the search; a selected row failing every filter; rows with and without terminals; gone, prunable and remote-host rows. (codex)
16. Tests cover `wtd.sessionFilters` being keyed by group, surviving reloads, leaving the other stored settings alone, and a refused write. (codex)
17. Every place that pins the header order is updated: spec, `contract.ts` comments, `sidebar.spec.ts` order assertions. (codex)
18. Glyph toggles mount keyed by the tab and have no transition; an e2e checks that switching differently configured tabs shows no transition. (codex)
19. A view test and a scenario prove that toggling the session filter in a tab without a stored selection keeps the selected row and derives no new default. (codex)

## Risks / Trade-offs

- [Existing e2e drive "Starred" with `.check()` / `toBeChecked()`] → tasks.md lists each one; they move to `click()` and `aria-pressed`, with user approval at pr-tests.
- [Header wraps differently at 160 px with one more control] → the narrow-sidebar e2e checks that every control lies inside the sidebar and works.
