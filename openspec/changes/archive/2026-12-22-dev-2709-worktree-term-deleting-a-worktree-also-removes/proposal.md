## Why

When a worktree with a live terminal is deleted, a Docker container that terminal started (e.g. the SonarQube MCP container from `sonar run mcp`, which bind-mounts the worktree) can be left running and keep using RAM. The container belongs to the Docker daemon, not to the terminal's process tree, so ending the terminal's processes cannot guarantee it goes away.

## What Changes

- After `removeWorktree` succeeds, the daemon removes every running container with a bind mount whose source is the worktree's path or a path inside it, once the worktree's closed terminals are reaped.
- Best effort: a missing `docker`, an unreachable Docker daemon, or a failed or timed-out command is logged and never changes the removal's answer.
- `done` is answered as today; the worktree path stays `busy` until the cleanup ends, and `shutdown` waits for every removal in flight, cleanup included.
- New platform element `containers` runs the `docker` commands (`WTD_DOCKER` overrides the program).
- Architecture: `platform.containers` in the model with `daemon.main -> platform.containers`; its allowlist entry; the platform arc42 purpose sentence; system principle 8 lets `test/integration` hold opt-in tests against real Docker.

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

- `platform`: new requirement "Container removal by mount" — which containers match a directory and how they are removed.
- `daemon`: "Worktree removal" — container cleanup after a successful removal, its ordering, `busy` window and best-effort failure handling; shutdown waits for removals in flight.

## Impact

- Code: `src/platform/containers/` (new), `src/daemon/server/daemon.ts` (service, ordering, `removing`, shutdown), `src/daemon/main/index.ts` (wiring).
- Architecture: `architecture/model.c4`, `architecture/typescript.platform.arc42.md`, `architecture/system.arc42.md` (principle 8), regenerated diagrams, `test/architecture/dependencies.ts`.
- Tests: platform unit tests, daemon unit tests, a process test with a fake `docker` (`test/support/fake-docker.ts`), an opt-in real-Docker test in `test/integration/`.
- Protocol and web: unchanged.
