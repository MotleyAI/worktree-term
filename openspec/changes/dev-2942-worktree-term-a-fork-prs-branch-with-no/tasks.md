## 1. Architecture harnesses (approved edits, design decision 2)

- [ ] 1.1 `architecture/model.c4`: add `remotes = component 'Remotes'` in `daemon { }` after `derivations`, and `daemon.prs -> daemon.remotes` and `daemon.openspec -> daemon.remotes` after `daemon.sessions -> daemon.derivations`; verify `npx likec4 validate` passes
- [ ] 1.2 `test/architecture/structure.test.ts`: add `['daemon.remotes', 'src/daemon/remotes', true],` after the `daemon.derivations` row and change `toHaveLength(52)` to `toHaveLength(54)`; add `daemon.remotes` to `test/architecture/dependencies.ts` if that table needs every element, with no I/O module; verify the architecture tier passes once `src/daemon/remotes/index.ts` exists
- [ ] 1.3 Regenerate the embedded diagrams with `la-arch-diagrams` (no hand edits); verify `la-arch-check` passes

## 2. `daemon.remotes`

- [ ] 2.1 Move `parseRefs`, `parseConfig`, `pushTarget`, their schemas and the two git argument lists from `src/daemon/prs/github.ts` to `src/daemon/remotes/`, exposed through `index.ts`; widen the ref listing to `refs/remotes` and the config read to the configured remote names; verify unit tests beside the code cover well-formed and malformed output of both
- [ ] 2.2 `pushTarget`: the remote git resolves; else the one other configured remote holding `refs/remotes/<r>/<b>` when `origin` holds none; else `origin`; the pushed branch as today; verify unit tests for: nothing configured with only a fork ref, with only an `origin` ref, with both, with two forks, with no ref; `branch.<b>.remote` set while another remote holds the branch; a ref `refs/remotes/a/x/b` with remote `a` configured and branch `b`; a remote name containing `/`; `push.default` `upstream` with one and with two merge values

## 3. Pull request status

- [ ] 3.1 `src/daemon/prs/github.ts` uses `daemon.remotes` for the reads and the push target; verify `src/daemon/prs/github.test.ts` covers the eight added "Pull request status" scenarios of the delta, and that one refresh still runs `git for-each-ref` once, `git config` once and `gh` once
- [ ] 3.2 Process tier: `test/process/daemon-prs.test.ts` with real git: a branch with nothing configured and a remote-tracking branch on one fork remote gets that fork's pull request; with two fork remotes it gets none; verify it passes

## 4. OpenSpec push ref

- [ ] 4.1 `archivedState` in `src/daemon/openspec/derive.ts`: when `%(push)` is empty, run the two shared reads, take `pushTarget`, and use `refs/remotes/<remote>/<branch>`; remove the triangular helper; the default-branch check uses the same remote; verify `derive.test.ts` covers the four added push scenarios of the delta, the existing triangular cases unchanged in outcome, and that no extra git process runs when git resolves a push ref
- [ ] 4.2 Process tier: `test/process/daemon-openspec.test.ts` with real git: an archived change pushed with `git push fork <b>` and with `git push origin <b>`, no upstream, becomes "archived" within 1 s of the push and "unpushed" after a later commit to the change paths; verify it passes

## 5. Added change

- [ ] 5.1 New module in `src/daemon/openspec/` finding the added id: worktree change folders minus those that are directories in the merge base of HEAD and `refs/remotes/origin/HEAD`; check first on a real repo which `git ls-tree` form lists the entries of `openspec/changes/` and `openspec/changes/archive/` with their types; that call's output cap is larger than the 64 KiB default; verify unit tests for: one added active folder, one added archived folder, two added ids, none added, a file and a symbolic link at the path in the base commit, an invalid folder name, the folder `archive`, no `refs/remotes/origin/HEAD`, no merge base, and no git process when the worktree has no change folder
- [ ] 5.2 `createDerive` uses the added id when the named id is null or has neither folder, then derives as for a named id; a worktree with `openspec/` and no change returns the flat watch targets `openspec`, `openspec/changes`, `openspec/changes/archive` and its git dir; verify `derive.test.ts` covers the added "OpenSpec change status" scenarios of the delta, including named-wins, `conflict` and newest-archive for an added id, and that a detached worktree still has no entry
- [ ] 5.3 Process tier: `test/process/daemon-openspec.test.ts` with real git: on a branch named unlike its change, creating the change folder gives an "active" entry with task counts within 1 s; removing it and creating another gives the other id within 1 s; a second added folder removes the entry; archiving, committing and pushing to a fork remote without upstream gives "archived"; verify it passes

## 6. Gate

- [ ] 6.1 Run the enforcement bundle (`la-arch-check`, `npx likec4 validate`, `trmv-typecheck` against its baseline) and the local test scope; verify all pass
