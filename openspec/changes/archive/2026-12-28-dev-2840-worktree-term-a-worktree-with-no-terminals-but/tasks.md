## 1. Architecture harnesses (approved edits, design decision 7)

- [x] 1.1 `architecture/model.c4`: add `sessions = component 'Sessions'` in `daemon { }` after `openspec`, and `daemon.main -> daemon.sessions` after `daemon.main -> daemon.openspec`; verify `npx likec4 validate` passes
- [x] 1.2 `test/architecture/dependencies.ts`: add `'daemon.sessions': ['fs'],` after `daemon.openspec`; `test/architecture/structure.test.ts`: add `['daemon.sessions', 'src/daemon/sessions', true],` after the `daemon.openspec` row and change `toHaveLength(49)` to `toHaveLength(50)`; verify the architecture tier passes once `src/daemon/sessions/index.ts` exists
- [x] 1.3 Regenerate the embedded diagrams with `la-arch-diagrams` (no hand edits); verify `la-arch-check` passes

## 2. Protocol

- [x] 2.1 Add a `minute` value schema (non-negative safe integer, multiple of 60000) and a `claudeSession` `{worktree, last}` strict schema; add the `claudeSessions{repo, sessions}` daemon event with `.max(MAX_ENTRIES)` and a distinct-worktree refinement; export the `ClaudeSession` type; verify `src/protocol/messages.test.ts` covers the protocol delta's round-trip, whole-minute, distinct/bounded and closed-entry scenarios
- [x] 2.2 Raise `DAEMON_PROTOCOL_VERSION` to 16 and `BROWSER_PROTOCOL_VERSION` to 21; add `claudeSessions` to `test-samples.ts`; re-bless `wire.golden.json` (and `frozen.golden.json` if it changes); verify `src/protocol/wire.golden.test.ts` and `constants.test.ts` pass

## 3. Daemon: `daemon.sessions`

- [x] 3.1 Project-directory naming: the `[A-Za-z0-9]` replacement over UTF-16 code units, and over 200 characters the first 200 + `-` + base36 of the absolute 32-bit `(h<<5)-h+c|0` hash; verify unit tests for the issue's example, `/r/café`, a path whose name is exactly 200 and 201 characters, and a hash value checked against Claude Code 2.1.322's output for a real long path
- [x] 3.2 Config dir resolution from injected `env` and `home`: absolute `CLAUDE_CONFIG_DIR`, unset, empty, relative (logged once, no sessions); verify unit tests for each
- [x] 3.3 Log qualification: a regular `*.jsonl` file directly in the directory with a line that parses as a JSON object of `type` `user`/`assistant` within its first 1 MiB, reading stopped at that line; a counted file not re-read unless its dev+inode changes or its size drops; verify unit tests for summary-only, snapshot-only, non-JSON, a match after 1 MiB, subdirectory logs, non-`.jsonl` files, a same-size replacement, and that a counted file is not re-read on append
- [x] 3.4 Per-worktree derivation: union of the listed path's and the real path's directories, `last` = greatest mtime among counted logs truncated to the minute, no entry for bare/prunable/unlisted worktrees (applied at publish time); verify unit tests
- [x] 3.5 Monitor in the shape of `src/daemon/openspec/monitor.ts` (`watch / cached / close`): watch each worktree's project directories and the nearest existing ancestor of `<config>/projects` (no higher than the config dir's parent), 100 ms debounce, one computation per worktree with one queued, at most 4 per daemon, failures logged once and keeping the last entry while eligible, first report once every worktree computed, then only on list change; verify `monitor.test.ts` with fake watch/derive covering ordering, debounce, the queue limit, a failure, ancestor re-targeting when `projects/` appears, worktrees added/removed/turned prunable, and the same-minute no-send case
- [x] 3.6 `index.ts` wiring the real `fs.watch` and file reads; `daemon.main` passes `process.env` and `os.homedir()`; verify `la-arch-check` and the architecture tier pass

## 4. Daemon server

- [x] 4.1 `daemon.server`: a `ClaudeSessions` service interface defined in `daemon.ts` beside `ChangeStatuses`; start a repo's sessions watch in `createWatch`, update it from `worktreesChanged`, close it in `closeEntry()` and `watchFailed()`, await `sessions.close()` in `shutdown()`, send a kept list after `repoState` and `changeStatus` and before `done`; verify `src/daemon/server/daemon.test.ts` covers the order, a fresh watch not waiting, and closing on unwatch, watch failure and shutdown
- [x] 4.2 Process tier: `test/process/daemon-sessions.test.ts` against a real daemon with a temporary `CLAUDE_CONFIG_DIR`, covering the daemon delta's scenarios (session found, newest log, appears later, Claude installed later, time follows, log removed, replaced log, kept list on watch, worktree removed, unreadable directory, relative config variable); verify it passes

## 5. Web

- [x] 5.1 `web.client` store keeps the latest `claudeSessions` per repo, cleared by `repoState`; `connection.ts` routes it; verify store unit tests for the reset on `repoState` and live updates
- [x] 5.2 A pure helper deciding the glyph (non-gone, non-prunable, no terminals, has an entry) and its hover text in local time; verify `marks.test.ts` (or a new `sessions.test.ts`) covers glyph/ring/mark exclusivity, gone and prunable rows, and the hover format
- [x] 5.3 Resume command helper: the `claude` preset's command + ` --continue` with its memory limits, else `claude --continue` with none; verify unit tests for a flagged command, a null command and a missing preset
- [x] 5.4 `View` resume method: select the row, send `createTerm` with an explicit `{host, repo, worktree, op: newTab}` context, place and activate the new tab, a `{host, worktree}` pending guard cleared on reply, failure or the host leaving `connected`, and a failure notice; verify `view.test.ts` covers another worktree being selected, repeated activation, a failure then a retry, and a remote host
- [x] 5.5 `app.tsx`: a `SessionGlyph` `<button>` (outline speech bubble SVG, `--muted`, aria-label = hover text) rendered in the mark/ring slot; style in `styles.css`; verify `test/e2e/sessions.spec.ts` covers the web delta's scenarios (glyph on an idle worktree, terminal replaces it, hover text, placement after the other icons, click and keyboard resume, without a claude preset, repeated activation, live appear/disappear, the "Open" filter, a remote host row)

## 6. Gate

- [x] 6.1 Run the enforcement bundle (`la-arch-check`, `npx likec4 validate`, `trmv-typecheck` against its baseline) and the local test scope; verify all pass
