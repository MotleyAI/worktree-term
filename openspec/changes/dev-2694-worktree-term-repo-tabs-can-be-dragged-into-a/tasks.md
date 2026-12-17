## 1. Protocol

- [ ] 1.1 Add the tab key value (1–4161 characters), `setTabOrder{req, order}` (browser to hub) and `tabOrder{order}` (hub to browser) with at most 1024 distinct keys to `src/protocol`; raise `BROWSER_PROTOCOL_VERSION` to 18 and re-bless `wire.golden.json`; extend `test-samples.ts`; verify with `src/protocol/messages.test.ts` covering the protocol delta scenarios (round-trip, bounds, distinctness, direction, longest key) and a green `wire.golden.test.ts`

## 2. Hub

- [ ] 2.1 Add optional `tabOrder` to the config schema in `src/hub/config/config.ts` (default empty, invalid start naming `tabOrder`); verify with `config.test.ts` covering the hub "Configuration" tab order scenarios
- [ ] 2.2 Add a tab order edit to `src/hub/config/editor.ts`. It replaces only `tabOrder`, an empty order removes the key, and an equal order leaves the file unchanged and reports no change. Verify with `editor.test.ts`: other keys kept as written, removal, the no-op, concurrent edits not losing each other, and an invalid file not overwritten.
- [ ] 2.3 Send `tabOrder` from the session snapshot between `editor` and `hosts` in the handshake (`src/hub/router/session.ts`); verify with the modified "Presets before hosts" test in `test/process/hub-server-websocket.test.ts`
- [ ] 2.4 Handle `setTabOrder` in the router: `done` to the requester, then `tabOrder` to every open session when the file changed, `internal` on a failed edit, and new sessions snapshot the stored order. Verify with `test/process/hub-router-config.test.ts` covering the "Editing the tab order" scenarios.

## 3. Web: ordering

- [ ] 3.1 Add `setTabOrder` to `src/web/client/connection.ts` and keep the last `tabOrder` received in the client store; verify with the client unit tests
- [ ] 3.2 In `src/web/ui/groups.ts`, add a pure function ordering the groups: stored keys first in stored order, then the rest by hub position, unknown keys ignored. Verify with `groups.test.ts` covering the "Repo tabs" order scenarios.
- [ ] 3.3 In `src/web/ui/groups.ts`, add a pure function computing the `order` to send from the stored order, the new shown order and which origins are unknown. Verify with `groups.test.ts` covering:
  - the "Reordering repo tabs" sent-order scenarios;
  - a dead key leading, in the middle, and several absent keys in a row;
  - a merged repo's own key being dropped.
- [ ] 3.4 Make `View.tabs` in `src/web/ui/view.ts` follow the stored order, so the fallback first tab and Alt+Left/Right use the shown order, and add `View.reorderTabs`, which reports a failure as a notice. Verify with `view.test.ts`: a new order applied keeps the selected tab and worktree, and a refusal is reported.

## 4. Web: dragging

- [ ] 4.1 Make `RepoTabButton` in `src/web/ui/app.tsx` draggable while more than one tab is shown, marking the gap over the left or right half, and add the drop-gap styles to `src/web/main/styles.css`. A drop into a gap not beside the tab sends `setTabOrder` once; a drop beside it, a drop outside, or Escape sends nothing; every drag ends with no mark left. Verify with task 5.1.

## 5. End-to-end

- [ ] 5.1 Add `test/e2e/tab-order.spec.ts` covering:
  - dragging to the front with a second page open (both pages and `config.json` updated) and dragging to the end;
  - the order surviving a reload;
  - the gap mark, a drop beside itself, and a cancelled drag (Escape, and a release outside the tab bar);
  - dragging not selecting, and the remove control still working;
  - a single tab not draggable;
  - Alt+Left/Right following the shown order;
  - an added repo trailing the ordered tabs;
  - a refusal reported;
  - a new order from the hub applied without a reload.
  
  Verify that it passes under Playwright.

## 6. Gates

- [ ] 6.1 Run the local test scope (`la-affected-tests --base main`, plus the wire golden and every e2e spec touching repo tabs), `pnpm lint`, `tsc -b`, `la-arch-check` and `npx likec4 validate`, and verify all are green
