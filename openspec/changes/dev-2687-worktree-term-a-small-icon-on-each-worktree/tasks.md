## 1. Tests first (pr-tests)

- [x] 1.1 `src/protocol/messages.test.ts` and `test-samples.ts`: `changeStatus` round-trips (two entries; empty `changes`), closed `state` set, `id` pattern and 255 bound, absolute `worktree`, `tasks` present exactly when `active` with `done ≤ total`, distinct `worktree`s, 1025 entries rejected, browser `host{m: changeStatus}` round-trips (protocol delta scenarios); `constants.test.ts` expects 14 / 19; verify they fail
- [x] 1.2 `src/daemon/openspec/*.test.ts` (unit; runner and file reads typed against the real modules): change id from branch (user segment, no segment, `_`, invalid ids incl. uppercase, `--`, 256 chars, the reserved `archive`); folder lookup (active, newest of several dated archives, names not matching `YYYY-MM-DD-<id>` ignored, no `openspec/`); `tasks.md` counting (`-`/`*`, `[x]`/`[X]`, indented sub-tasks, non-task lines, missing file → 0/0, 3 MiB file streamed with its last line counted); state derivation from scripted git outcomes for `conflict`, `active`, `uncommitted` (incl. a rename record and an output overflow), `archived` via push ref, `unpushed` via push ref, no push ref with `<r>/HEAD` holding / lacking the archive, `<r>` chosen from `pushRemote` / `pushDefault` / `branch.<b>.remote` / `origin`, `<r>/HEAD` absent; every git call carries `--no-optional-locks`; scheduler: one computation per worktree with one coalesced rerun, ≤4 per daemon FIFO, results of a superseded run never published, failure keeps the last state and logs, `close()` kills children and suppresses callbacks; first list always sent, identical list not resent; verify they fail
- [x] 1.3 `test/process/daemon-openspec.test.ts` (real git repos in temp dirs, real daemon): every daemon delta scenario — active with progress and a `tasks.md` edit within 1 s, branch without a user segment, no `openspec/` / no folder / detached → no entry, invalid id, both folders → conflict, `openspec archive` uncommitted, merged specs uncommitted, committed-not-pushed then pushed (bare remote) each within 1 s, unrelated unpushed `src/` commit stays archived, edit inside the archived folder → uncommitted, push remote `fork` with `origin` behind → archived, merged and branch deleted and pruned with `origin/HEAD` holding the archive → archived, never pushed → unpushed, newest archive counts, reftable repo (`git init --ref-format=reftable`) commit then push, `git add` in the main and in a linked worktree each recomputed, the index's mtime and content unchanged by the daemon's computations and no follow-up computation, second connection served from memory after `repoState` before `done`, no change no event, 40 worktrees with a hanging git (PATH shim) → ≤4 running, killed after 5 s, `repoState`/`done` at once, failure keeps the state for a later watcher, a watch that cannot be installed is logged and the rest keep working; `test/process/daemon-server-connections.test.ts` (or the startup test): the handshake scenario asserts `protocol` equals `DAEMON_PROTOCOL_VERSION`; verify they fail
- [x] 1.4 `src/web/client/store.test.ts`: `changeStatus` stored per (host, repo), reset by `repoState`, dropped with the repo and with the host, ignored for an unknown repo; `src/web/ui/changes.test.ts`: hover line for every state incl. `no tasks`, glyph and colour class per state, row lookup by host and path (none for detached and gone rows); verify they fail
- [x] 1.5 `test/e2e/contract.ts`: a test id for the change icon (e.g. `TID.changeIcon`) and its `data-state`; e2e fixture support for creating OpenSpec folders, commits and pushes in a fixture repo
- [x] 1.6 `test/e2e/changes.spec.ts`: every web "OpenSpec change icons" scenario — icons by state, the three hover-line forms, placement directly left of the PR icon and directly left of the mark without one, no-entry rows reserve no space and PR icons/marks/rings align, a click selects the row and opens no window, the icon follows archive → commit → push without reload, a remote-host row (the hosts e2e harness) shows the icon; verify they fail
- [x] 1.7 Codex review of the tests against the spec deltas and design

## 2. Architecture

- [x] 2.1 `architecture/model.c4`: `openspec = component 'OpenSpec'` under `daemon` after `prs`, and `daemon.main -> daemon.openspec`, exactly as approved in design.md; regenerate the embedded diagrams with `la-arch-diagrams`; `test/architecture/structure.test.ts`: add `['daemon.openspec', 'src/daemon/openspec', true]`; verify `la-arch-check` and LikeC4 validation pass
- [x] 2.2 `test/architecture/dependencies.ts`: allowlist `'daemon.openspec': ['fs', 'child_process'],` as approved; verify the architecture tier passes

## 3. Protocol

- [x] 3.1 Change status schema and `changeStatus` event in `src/protocol/messages.ts` (id value in `values.ts`), exported type; `DAEMON_PROTOCOL_VERSION` 14, `BROWSER_PROTOCOL_VERSION` 19; re-bless `wire.golden.json`; verify 1.1 passes

## 4. Daemon

- [x] 4.1 `src/daemon/openspec/`: id derivation, folder lookup, streamed `tasks.md` count, git queries (`--no-optional-locks`, 5 s, capped output), state derivation, per-worktree scheduler with coalesced reruns, daemon-wide queue (4), watch targets per worktree and per repo with reconciliation and logged install failures, cache, `close()`; verify 1.2 passes
- [x] 4.2 `src/daemon/server/daemon.ts`: `ChangeStatuses` service interface; start/stop with the repo watch, feed worktree-list changes, send the kept `changeStatus` after `repoState` before `done`, broadcast changes, await its `close()` in shutdown; `src/daemon/main/index.ts`: wire the service; verify 1.3 passes

## 5. Web

- [x] 5.1 `src/web/client/store.ts` and `connection.ts`: keep `changes` per (host, repo) with the same lifecycle as `prs`; verify 1.4 store cases pass
- [x] 5.2 `src/web/ui/changes.ts`: Octicons `tasklist`, `archive`, `alert` 16 px paths copied exactly from the Octicons source (MIT), hover builder, row lookup; `ChangeIcon` in `app.tsx` placed before `PrIcon` in `WorktreeEntry`, not a link; `src/web/main/styles.css`: blue `#58a6ff`, amber `#d29922`, purple `#a371f7`, red `#f85149`, sizing as `.pr-icon`; verify 1.4 UI cases and 1.6 pass

## 6. Gates

- [x] 6.1 Run the local test scope (`la-affected-tests --base main` plus `test/e2e/changes.spec.ts`, `test/e2e/prs.spec.ts`, `test/e2e/sidebar.spec.ts`, `test/e2e/perf.spec.ts`); all green
- [x] 6.2 Enforcement bundle: `la-arch-check`, LikeC4 validation, `trmv-typecheck` against its baseline, `pnpm lint`; all green
