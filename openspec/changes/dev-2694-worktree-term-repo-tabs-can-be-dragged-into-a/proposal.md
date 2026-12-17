## Why

Repo tabs sit where each group's first listed repo is in hub order, so the only way to reorder them is to edit `config.json` by hand, and a tab moves whenever its group's first listed member changes. Users want to drag tabs into the order they work in and have that order follow them to every page and machine using the hub.

## What Changes

- Repo tabs can be dragged to a new position, with the drop gap marked while dragging, as presets already can. A single tab cannot be dragged.
- The hub stores the order as a list of group keys in a new optional top-level `config.json` key, `tabOrder`. It receives the order through a new browser message `setTabOrder` and sends it to every session with a new message `tabOrder`. The handshake now sends `tabOrder` between `editor` and `hosts`.
- Tabs the order names come first, in that order; every other tab follows in today's hub order; keys naming no tab are ignored.
- On a drop the page sends the whole order. It keeps stored keys whose group may yet appear because an origin is still unknown, and drops keys that can no longer match any tab.
- **BREAKING** (browser link only): `BROWSER_PROTOCOL_VERSION` goes from 17 to 18. The daemon link is unchanged, so daemons are not marked outdated.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `web`: "Repo tabs" orders tabs by the hub's tab order, then by hub position. New requirement "Reordering repo tabs" covers dragging, the gap mark, no-op drops and the order sent.
- `hub`: "Configuration" gains `tabOrder`; "Browser session handshake" sends `tabOrder` before `hosts`; "Configuration edits" covers a tab order edit. New requirement "Editing the tab order" covers `setTabOrder`.
- `protocol`: the browser link moves to version 18; "Browser-link message catalogue" gains `setTabOrder` and `tabOrder`; "Value limits" gains the tab key and the 1024-key limit.

## Impact

- `src/protocol`: new tab key value and two messages; version bump; `wire.golden.json` re-blessed.
- `src/hub/config`: `tabOrder` in the config schema and a tab order edit in the editor.
- `src/hub/router`: handshake, `setTabOrder` handling, broadcast to sessions.
- `src/web/client`: `setTabOrder` request and a store signal for the last `tabOrder` received.
- `src/web/ui`: pure ordering and sent-order functions in `groups.ts`; `view.ts` tabs follow the order; drag-and-drop on `RepoTabButton` in `app.tsx`; drop-gap styles in `src/web/main/styles.css`.
- Tests: unit beside each changed module, `test/process` for the hub, `test/e2e` for dragging.
- No architecture model or arc42 change: every new import follows an existing arrow.
