## Why

No sidebar header control narrows the list to the worktrees that have a Claude Code session log, the ones `claude --continue` would resume. In a repo with many worktrees, the rows showing the session glyph are scattered through the list.

## What Changes

- Add a glyph-only "session log" filter toggle to the sidebar header (the speech bubble rows already show), listing only worktrees with an entry in their repo's latest `claudeSessions`, whether or not they have terminals. It combines with the other filters, plays no part in default selection, follows `claudeSessions` live and is stored per tab.
- Turn "Starred" from a text switch into a glyph-only toggle (outline star off, filled star on); its behaviour is unchanged.
- Reorder the header: name search, "Open" switch, "Starred" toggle, session log toggle, change filter toggles.
- Say "as the sidebar lists them" wherever a requirement depends on the list, instead of naming each filter.

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

- `web`: adds the "Session log filter" requirement; modifies "Repo tabs", "Worktree filters", "Selection", "Keyboard shortcuts", "Worktree name search" and "Change filters" for the new toggle, the glyph "Starred" toggle and the new header order.

## Impact

- `src/web/ui/sidebar.ts` (list filtering), `src/web/ui/sessions.ts` (session log lookup), `src/web/ui/view.ts` (setting, storage, listed rows), `src/web/ui/app.tsx` (header controls), `src/web/main/styles.css` (glyph toggle style).
- New browser storage key `wtd.sessionFilters`; existing keys unchanged.
- No protocol, daemon or hub change: the client already receives `claudeSessions`.
- E2E: `test/e2e/contract.ts` gains `filterSession`; tests driving "Starred" as a checkbox switch to clicking it and reading its pressed state.
