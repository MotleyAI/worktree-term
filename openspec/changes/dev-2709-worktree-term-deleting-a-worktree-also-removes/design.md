## Context

See proposal.md (Why). `removeWorktreeNow` (`src/daemon/server/daemon.ts`) runs `git worktree remove`, then `retire(terms)`, which closes each terminal (`TerminalProcess.close()`: `SIGHUP` to the group, `SIGKILL` 5 s later) without waiting for the reap, and answers `done`. `shutdown` waits for terminal reaping but does not track removals in flight.

Investigation (tracker issue): `sonar run mcp` does not pass a signal on to its `docker run` child; the container went away in every reproduction attempt, so the leaking path is unknown. Keying the cleanup on the bind mount covers any cause.

Probe on Docker 29.10 (2026-12-17): `docker ps --filter volume=<p>` matches a bind source equal to `<p>` and also a mount whose destination is `<p>`, and matches neither a subdirectory source nor `<p>/`. Docker stores a bind source as given (a symlink source stays the link path).

Structural cause: a container belongs to the Docker daemon, not to the terminal's process tree, so a process-based close cannot guarantee its end. The fix keys cleanup on the resource that the deletion orphans: the bind mount of the deleted directory.

Principles that apply: system 1 (import law), 2 (`index.ts` only), 3 (allowlist), 4 (strict), 5 (docker output schema-parsed), 6 (failures returned typed and reported, never swallowed), 8 (tests per tier); platform 1 (knows nothing of daemon); daemon 2 (unchanged — no PTY lifecycle change).

## Goals / Non-Goals

**Goals:**
- No running container keeps a bind mount into a worktree wtd deleted.
- Never `docker rm -f` a container whose bind sources are all outside the deleted tree.
- Deletion stays as fast and as successful as today, whatever Docker does.

**Non-Goals:**
- A container whose bind source is a symlink outside the worktree that points into it is not matched: Docker stores the link path, which no longer resolves after deletion. (user)
- No second scan for containers started after the one listing; the worktree's terminals are reaped by then. (rejected codex finding)
- No chunking of container ids against `ARG_MAX` (2 MiB here; ~30 000 ids of 64 characters). (rejected codex finding)
- No protocol or web change; a client cannot observe the cleanup's outcome.

## Decisions

1. **Match by bind source equal to or inside the worktree path**, not by exact path only: a container mounting `<wt>/data` is orphaned exactly like one mounting `<wt>`. Exact-only would leave that leak. (user)
2. **`done` first, cleanup after.** The path stays in `removing` (so `createTerm`/`removeWorktree` answer `busy`) until cleanup ends. Waiting for cleanup before `done` was rejected: a terminal ignoring `SIGHUP` or a hung docker would hold the UI's delete for up to 5 s plus docker limits. (user)
3. **Opt-in real-Docker integration test** (`test/integration/docker-containers.test.ts`, skipped when Docker is unreachable), with system principle 8 widened. The matching decides what gets `rm -f`, and only a real daemon can show a mismatch (the issue's own `--filter volume=` assumption was wrong). Principle 8's clause changes from "`test/integration` holds only opt-in real-SSH tests" to: "`test/integration` holds only opt-in tests against real external programs (≡ ssh, docker)" (user, approved wording)
4. **Harness edits.** `architecture/model.c4`: `containers = component 'Containers'` under `platform`, and `daemon.main -> platform.containers`. `architecture/typescript.platform.arc42.md` Purpose sentence ending becomes: "…mounting a remote directory over `sshfs` and unmounting it (`mounts`); removing the running containers that bind-mount a directory (`containers`)." `test/architecture/dependencies.ts`: `'platform.containers': ['child_process', 'fs', 'zod'],`. Diagrams regenerated with `la-arch-diagrams`. (user, approved wording)
5. **Match in code from `docker inspect`**, not with `docker ps --filter volume=`, which also matches destinations and misses subdirectories (probe above). Steps: `docker ps -q --no-trunc` → `docker inspect <ids>` (zod-parsed) → `docker rm -f <matched>`. (default)
6. **New element `platform.containers` behind an injected daemon service** (`services.removeContainers`, wired in `daemon.main`), as the issue suggested; `daemon.server` declares the service type itself and imports nothing new, so no `daemon.server -> platform` arrow. (default)
7. **20 s limit per docker command**, `SIGKILL` on expiry, the same as the fetch limit. (default)
8. **Roots: the lexical worktree path plus its real path, read before `git worktree remove`.** A `realpath` failure (e.g. `ENOENT` for a prunable worktree) leaves only the lexical path and never affects the removal. (default, codex)
9. **Fail-closed matching.** Roots and sources are normalised with trailing separators removed; a match is `source === root` or `source.startsWith(root + '/')`; an empty or relative source never matches; unparsable or partial inspect output removes nothing. (codex)
10. **`WTD_DOCKER` read from `process.env` at call time** (as `WTD_SSHFS`), and the docker child inherits `process.env`, so `DOCKER_HOST` and contexts apply. The process test covers the real daemon wiring. (codex)
11. **`shutdown` waits for every removal in flight**, from its git step through its cleanup. Today a removal mid-git at shutdown would miss its cleanup and its answer. Bounded by the existing limits. (codex)
12. **A missing `docker` is logged**, like any other cleanup failure: one line naming the worktree and the reason. The tracker requires it; the earlier default (silent) was reversed. (codex)
13. **Spec scenarios** cover cleanup failure, missing docker, stopped containers, destination-only matches, and cleanup only after reaping. (codex)
14. **Concurrent terminal retirement is not a race** — rejected (codex): `closeTerminal` deletes the entry from `terminals` first; the exit path looks it up there (`daemon.ts` `exited` handler), and removal snapshots and closes its terminals synchronously, so no terminal is closed twice.
15. **Snapshot semantics, no re-scan** — rejected (codex): after the terminals are reaped and the directory is gone, a later container was started by something wtd does not own.
16. **No `ARG_MAX` chunking** — rejected (codex): needs ~30 000 running containers.

## Risks / Trade-offs

- [A later Docker changes `inspect`'s `Mounts` shape] → zod parse fails closed (nothing removed, failure logged); the opt-in integration test catches it against a real daemon.
- [A compose service mounting `<wt>/data` is force-removed] → intended (decision 1): its source directory is deleted.
- [A re-created worktree at the same path answers `busy` for a few seconds] → bounded by 5 s reaping plus docker limits; accepted (decision 2).
- [Shutdown takes longer while a removal fetches] → bounded by the 20 s fetch and docker limits (decision 11).
- [`done` no longer means containers are gone] → cleanup is best effort; its outcome is only in the daemon log.
