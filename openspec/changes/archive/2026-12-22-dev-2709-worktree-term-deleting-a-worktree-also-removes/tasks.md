## 1. Architecture harnesses (approved wording in design.md decisions 3–4)

- [x] 1.1 Add `containers = component 'Containers'` under `platform` and `daemon.main -> platform.containers` to `architecture/model.c4`; verify `npx likec4 validate` (or the lightest parsing command) passes
- [x] 1.2 Change the Purpose sentence of `architecture/typescript.platform.arc42.md` and system principle 8 in `architecture/system.arc42.md` to the approved wording verbatim, then regenerate diagrams with `la-arch-diagrams`; verify `la-arch-check` passes once `src/platform/containers/index.ts` exists (task 2.1)
- [x] 1.3 Add `'platform.containers': ['child_process', 'fs', 'zod'],` to `test/architecture/dependencies.ts`; verify the architecture test project passes

## 2. Platform: container removal by mount

- [x] 2.1 Create `src/platform/containers/` (`containers.ts` + `index.ts`) exporting the removal of the containers mounting a set of root paths, returning the removed ids or a typed failure (`missing` naming the program, `failed` with a reason, `timed out`). Program `WTD_DOCKER` from `process.env` at call time, else `docker`; child env = `process.env`; 20 s `SIGKILL` limit per command; `ps -q --no-trunc` → `inspect` (zod-parsed; unparsable → remove nothing, fail) → `rm -f` of the matches. Verify with `src/platform/containers/containers.test.ts` covering every platform "Container removal by mount" scenario, plus: `No such object` / `No such container` tolerated, an empty or relative source, a bind source equal to the root with a trailing `/`
- [x] 2.2 Matching is fail-closed (design decision 9): normalise roots and sources, strip trailing separators, `===` or `startsWith(root + '/')`; verify with the unit tests of 2.1 (`/w/ab` not matched, `/w` not matched, destination-only and volume mounts not matched)

## 3. Daemon

- [x] 3.1 Add `removeContainers` to `DaemonServices` in `src/daemon/server/daemon.ts` with its type declared there (no import from platform), and wire `removeContainersMounting` in `src/daemon/main/index.ts`; verify typecheck and `la-arch-check` (no `daemon.server -> platform` edge)
- [x] 3.2 In `removeWorktreeNow`: before `git worktree remove`, read the worktree's real path (failure → lexical path only). After a successful removal and `done`, wait for the reap of the terminals that removal closed (have `closeTerminal`/`retire` expose their reap promises), then call `removeContainers` with the roots; a failure (including `missing`) is reported as one line naming the worktree and the reason; nothing on `worktreeAtRisk` or a git failure. Keep the path in `removing` until the cleanup ends. Verify with `src/daemon/server/daemon.test.ts` and a fake service: called after `done` and after reaping, forced and unforced, with and without terminals; not called on `worktreeAtRisk` or git failure; `createTerm`/`removeWorktree` answer `busy` while it runs; a failure is reported and the removal still answered `done`
- [x] 3.3 Track every removal in flight (git step through cleanup) and make `shutdown` await them; verify with a `daemon.test.ts` case where shutdown starts during a pending cleanup and ends only after it

## 4. Process and integration tests

- [x] 4.1 Add `test/support/fake-docker.ts`: a fake `docker` program (pointed to by `WTD_DOCKER`) serving `ps`, `inspect` and `rm` from a JSON state file and recording every call; verify through 4.2
- [x] 4.2 Extend `test/process/daemon-worktrees.test.ts` covering the daemon "Worktree removal" container scenarios against a real daemon and the fake docker: the containers mounting the path and a subdirectory removed, those of another worktree and the main worktree kept; cleanup only after a `SIGHUP`-ignoring terminal is reaped; `busy` until cleanup ends; no removal on `worktreeAtRisk`; missing / failing docker still `done` with one log line; directory already gone; plus the "Shutdown waits for a removal in progress" scenario
- [x] 4.3 Add opt-in `test/integration/docker-containers.test.ts` (skipped when `docker info` fails): real containers bind-mounting the path, a subdirectory, a `<path>x` sibling, and a different source at destination = path; only the first two are removed. Verify with `pnpm test:integration` on a host with Docker

## 5. Finish

- [x] 5.1 Run the enforcement bundle (`la-arch-check`, LikeC4 validate, `trmv-typecheck` against its baseline) and the local test scope; fix until green
