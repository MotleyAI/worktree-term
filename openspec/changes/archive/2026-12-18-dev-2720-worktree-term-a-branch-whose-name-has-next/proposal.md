## Why

A worktree whose branch has `_` next to `-`, or several `_` in a row, shows no change icon although its change
folder exists. The daemon maps `egor/dev-2699-names-starting-with-__slayer_-work-like-any` to
`dev-2699-names-starting-with---slayer--work-like-any`, which the id pattern rejects, while `/la:pr` names the folder
`dev-2699-names-starting-with-slayer-work-like-any`: it also collapses runs of `-` to one.

## What Changes

- The branch-to-change-id mapping collapses every run of `-` to one after replacing `_` with `-`, matching `/la:pr`.
  Ids with a leading or trailing separator are still not looked up.

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

- `daemon`: requirement "OpenSpec change status" — the id mapping collapses runs of `-`; new scenario "Runs of
  separators collapse".

## Impact

- `src/daemon/openspec/id.ts` and its unit test; `test/process/daemon-openspec.test.ts`.
- No wire change.
