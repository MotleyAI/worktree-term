## 1. Tests first (pr-tests)

- [x] 1.1 `src/protocol/messages.test.ts`, `test-samples.ts`, `constants.test.ts`: `changeStatus` round-trips with `openspec` true and false (entries; empty `changes`), fails without `openspec` and with a non-boolean one; versions 15 and 20; verify these fail before 3.1 and pass after
- [x] 1.2 `src/daemon/openspec/derive.test.ts`: a successful result says whether the worktree has `openspec/`, for a worktree on a branch, a detached one, one on `egor/DEV-3-Baz` and a bare one (never true); a worktree without an id returns targets that see `openspec/` appear and disappear. `monitor.test.ts`: flag is the OR over worktrees; sent with the first list; sent when only the flag changes; not sent when list and flag are unchanged (one of two worktrees loses the directory); a failure after true keeps true, after false keeps false; a first failure counts false; `cached` returns the flag; a dropped worktree stops counting. Runner and file reads typed against the real modules
- [x] 1.3 `test/process/daemon-openspec.test.ts` (real git repos, real daemon): every new daemon delta scenario — OpenSpec without a change, repo without OpenSpec, detached counts, not-looked-up branch counts, bare repository does not count, flag follows the directory within 1 s for the three worktree kinds, a second watcher gets the kept flag after `repoState` and before `done`; existing cases assert `openspec` true
- [x] 1.4 `src/daemon/server/daemon.test.ts`: `changeStatus` carries the service's flag on a change and from memory
- [x] 1.5 `src/web/client/store.test.ts`: `openspec` stored per (host, repo), false before a `changeStatus`, reset by `repoState`, dropped with the repo and the host
- [x] 1.6 `src/web/ui/changes.test.ts` and `sidebar.test.ts`: kind of every state, of a row without an entry, a detached row, a gone row and a row of a clone without OpenSpec; the list with no kind on, one on, several on, combined with "Starred", "Open" and the search, selected row kept; toggles-shown rule over members; filter taken as all off while not shown; the stored record's read (malformed value → all off) and write per tab key. `view.test.ts`: setting a change filter stores it, reports a refused write, and does not release the held default selection
- [x] 1.7 `test/e2e/contract.ts`: test ids for the five toggles; fixture support for a repo without `openspec/` beside one with it, and for creating and removing `openspec/` in a worktree
- [x] 1.8 `test/e2e/sidebar.spec.ts`: every "Change filters" scenario and the changed "Worktree filters" ones — no title and search first; shown with OpenSpec in order, hidden without; glyph only with the five hover texts and accessible names; on/off colours, background and pressed state; each toggle lists its kind; any-of; none on; combined with switches and search; combined with "Open"; selected stays; per-tab persistence across reload; no transition on tab switch; stored settings inert while hidden; refused storage write; narrow sidebar at 160 px in an OpenSpec repo with every control inside and usable. Existing header tests that locate the title are aligned
- [x] 1.9 `test/e2e/changes.spec.ts`: "Toggles follow the directory without reload" and "List follows the archive without reload"; `test/e2e/hosts.spec.ts` or the spec holding multi-clone tabs: "One clone with OpenSpec, one without"; `test/e2e/keyboard.spec.ts`: "Worktree navigation respects the change filters"; the two new Selection scenarios in the spec file holding the Selection tests
- [x] 1.10 Codex review of the tests against the spec deltas and design

## 2. Protocol

- [x] 2.1 `src/protocol/messages.ts`: `openspec: z.boolean()` on `changeStatus`; `constants.ts`: `DAEMON_PROTOCOL_VERSION` 15, `BROWSER_PROTOCOL_VERSION` 20; re-bless `wire.golden.json`; verify 1.1 and the wire golden test pass

## 3. Daemon

- [x] 3.1 `src/daemon/openspec/derive.ts` and `folders.ts`: check `openspec/` for every non-bare worktree before the id; result carries the answer; targets for a worktree without an id; verify 1.2 derive cases pass
- [x] 3.2 `src/daemon/openspec/monitor.ts`: per-worktree answer, repo flag, compare list and flag together, `changed` and `cached` carry the flag; verify 1.2 monitor cases pass
- [x] 3.3 `src/daemon/server/daemon.ts` (service interface, both sends) and `src/daemon/main/index.ts`: verify 1.3 and 1.4 pass

## 4. Web

- [x] 4.1 `src/web/client/store.ts`: `openspec` per (host, repo) with the lifecycle of `changes`; verify 1.5 passes
- [x] 4.2 `src/web/ui/changes.ts`, `sidebar.ts`, `view.ts`: kinds, row kind, the list condition, toggles-shown rule, the per-tab stored record, `setChangeFilter` without releasing the held default; verify 1.6 passes
- [x] 4.3 `src/web/ui/app.tsx` and `src/web/main/styles.css`: remove the title and its style; five `aria-pressed` glyph buttons after "Open" with the Octicons `circle-slash` 16 px path copied exactly; on colours of the row icons; header wraps at 160 px; verify 1.8 and 1.9 pass

## 5. Gates

- [x] 5.1 Run the local test scope (`la-affected-tests --base main` plus `test/e2e/sidebar.spec.ts`, `changes.spec.ts`, `keyboard.spec.ts`, `prs.spec.ts`, `perf.spec.ts` and the multi-clone spec); all green
- [x] 5.2 Enforcement bundle: `la-arch-check`, LikeC4 validation, `trmv-typecheck` against its baseline, `pnpm lint`; all green
