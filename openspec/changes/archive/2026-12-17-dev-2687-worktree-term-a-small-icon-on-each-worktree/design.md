## Context

See proposal.md (Why). Pull request status is the model: `daemon.prs` computes, `daemon.server` declares the service
interface and broadcasts `prStatus`, `daemon.main` injects it, the hub forwards daemon events generically, and
`web.client` stores, `web.ui` renders. Constraints that shape the approach:

- Daemon principle 5: worktree changes are observed by events, never by polling; only forge state is polled. A
  change's state is worktree state, so it is event-driven and never asks the network.
- System principles 1–3: a new component imports only along model arrows, exposes only its `index.ts`, and uses
  only the I/O built-ins its allowlist entry permits. Principle 5: git output and `tasks.md` are parsed at the
  boundary. Principle 6: failures are logged, never swallowed. Principle 8: unit tests beside the code, process
  tests in `test/process`, e2e in `test/e2e`.
- Protocol principles 2–4: schema first, strict decoders, a wire change bumps both versions (the event is shared by
  both links).
- Web principle 2: only `web.client` decodes; principle 7: data arrives over the hub's WebSocket.

## Goals / Non-Goals

**Goals:**
- A state per worktree that is true without any network access, so it works the same on local, remote and VM hosts.
- An inotify budget that stays small with many worktrees.

**Non-Goals:**
- Stealth repos (change kept in la's private OpenSpec store): no icon.
- Any click action on the icon; any polling; any forge query for this state.

## Decisions

Structure:
- New component `daemon.openspec` in `src/daemon/openspec/` (exposes `index.ts`), built and injected by
  `daemon.main` like `prs`; `daemon.server` declares a `ChangeStatuses` service interface (watch per repo with
  `update(worktrees)` and `close()`, `cached(repo)`, `close()`) and never imports the component.
- Harness edits, approved verbatim (user, approved wording): in `architecture/model.c4`, under `daemon` after
  `prs = component 'PRs'`, the line `openspec = component 'OpenSpec'`, and the relation
  `daemon.main -> daemon.openspec`; in `test/architecture/dependencies.ts` ALLOWLIST,
  `'daemon.openspec': ['fs', 'child_process'],`. Embedded diagrams in `system.arc42.md` and
  `typescript.daemon.arc42.md` are regenerated with `la-arch-diagrams`; no principle changes.

Derivation (requirement "OpenSpec change status" in the daemon delta):
- Push ref: `git for-each-ref --format=%(push)` for the branch, git's own resolution, so every remote and
  `push.default` mode is covered. "Same content at the change paths": `git diff --quiet <push> HEAD -- <paths>`. When it resolves none for `simple` (or unset) in a triangular setup (push remote set and not the upstream's), `refs/remotes/<pushremote>/<branch>`, which is where `git push` sends it then.
- No push ref: the remote `<r>` from `branch.<b>.pushRemote`, `remote.pushDefault`, `branch.<b>.remote`, else
  `origin`; `refs/remotes/<r>/HEAD` resolved, and its tree checked with `git ls-tree` for the archived folder and
  the active folder.
- Uncommitted: `git status --porcelain -z --untracked-files=all -- <paths>`; the first record is enough, so output
  is capped and an overflow means dirty.
- Every git command runs with `--no-optional-locks`: otherwise `git status` refreshes and rewrites the index, the
  index watch fires and the computation loops.
- `tasks.md` is streamed line by line over the whole file: bounded memory, exact counts.

Watching (no recursive watch of the archive tree, which grows with every archived change):
- Per worktree, non-recursive: `openspec/`, `openspec/changes/`, `openspec/changes/archive/`, the active folder.
  Recursive: the change's own dated archive folder and `openspec/specs/`. The index and HEAD: in the common dir for
  the main worktree, in its admin dir for a linked one.
- Per repo (recompute every worktree): the common dir's `refs/heads/` and `refs/remotes/` (recursive),
  `packed-refs`, and `reftable/` for the reftable format.
- Targets come and go with their directories (`openspec/` created later, an archive appearing); the target set is
  reconciled after each computation, as the worktree watch reconciles its own.
- A watch that cannot be installed (ENOSPC, EMFILE) is logged once per repo; the others keep working.

Scheduling: events debounced 100 ms per worktree; one computation per worktree at a time with one coalesced rerun
(the PR monitor's scheme), so results never arrive out of order and the backlog is bounded by the worktree count; at
most 4 per daemon, FIFO; every git process bounded to 5 s and capped in output, killed on overrun.

Protocol: a separate `changeStatus{repo, changes}` event keyed by worktree path, not a field on `worktree`: the state
depends on each worktree's files, and a field would make `worktreesChanged` fire for non-list changes.

Web: `src/web/ui/changes.ts` beside `prs.ts` (icon, hover line, row lookup by host and path); the row renders the
icon before `PrIcon`; it is a plain element, not a link, so a click falls through to the row.

### Decisions log

1. Stealth/private store: in-repo `openspec/` only vs also the private store → in-repo only: the icon means "does
   the PR carry the spec update", which never applies to the store; avoids coupling to la internals (user).
2. Active and archived both present: distinct error state vs treat as active → distinct `conflict` icon: a real
   inconsistency needing a manual fix (user).
3. Paths compared for committed/pushed: change paths plus `openspec/specs/` vs change paths only → include
   `openspec/specs/`, where the archive's merge lands, so "archived" is never a false green (user).
4. Refresh by file-system events: daemon principle 5 forbids polling worktree state (default).
5. Remote hosts handled by each host's daemon, as for pull request status (default).
6. Push ref from git's `%(push)` resolution (default).
7. No push ref: keep a landed-on-the-remote's-default-branch fallback, using the branch's own remote, vs drop it
   (no push ref → unpushed) vs persist "a push ref was once seen" → keep it: without it every merged worktree whose
   branch was deleted shows amber forever, and the default branch holding this exact dated archive means the spec
   update has landed (user; remote-awareness from codex).
8. `--no-optional-locks` on every git call, against an index-write → watch → recompute loop (default).
9. Separate `changeStatus` event keyed by worktree path (default).
10. New component `daemon.openspec` wired by `daemon.main` behind a server-side interface; harness edits as quoted
    above (user, approved wording).
11. Icon directly left of the pull request icon, so "pull request icon directly left of the mark" stays true
    (default).
12. Several dated archives of one id: the newest counts (default).
13. Only valid OpenSpec change names are looked up (default).
14. States kept only while the repo is watched: cheap and local to recompute, unlike pull request status (default).
15. Uncommitted vs unpushed: same amber archive glyph (one "archived locally" state, as the issue asks) vs a badge
    → same glyph and colour; the hover names the status (user).
16. Every hover names the state after the id; the issue's example `<id> · 7/9 tasks` becomes
    `<id> · in progress · 7/9 tasks` (user).
17. This id's dated archive folder watched recursively, so edits inside it are seen (codex).
18. The common dir's `reftable/` watched too (codex).
19. One computation per worktree with one coalesced rerun: no stale overwrite, bounded backlog (codex).
20. A watch that cannot be installed is logged once per repo; the rest keep working (codex).
21. `git status` output capped; any output, overflow included, means uncommitted (codex).
22. `tasks.md` streamed in full instead of reading its first 1 MiB (codex).
23. Protocol spec versions updated to 14 and 18, then to 14 and 19 once the repo tab order change took browser 18 (user); the daemon spec's stale "`protocol` 6" handshake scenario
    reworded to `DAEMON_PROTOCOL_VERSION` (codex).
24. Explicit tests for push ref present/absent, deleted branch, non-`origin` push remote, renames, packed refs,
    reftable, linked vs main index/HEAD, archive edits, serialised recomputation, protocol bounds and malformed
    input, and e2e placement beside the pull request icon (codex).
25. Triangular `simple` push: git's `%(push)` resolves nothing although `git push` pushes as `current` → fall back to `refs/remotes/<pushremote>/<branch>` in exactly that case, vs require `push.default=current` (user).

## Risks / Trade-offs

- [Remote-tracking refs are only as fresh as the last fetch or push] → acceptable: the icon reports what this clone
  knows; a push updates the ref at once, which is the transition that matters.
- [`refs/remotes/<r>/HEAD` unset (repo made with `git remote add`)] → merged-and-deleted rows show `unpushed`;
  `git remote set-head <r> -a` fixes it.
- [inotify budget with many worktrees] → only `openspec/specs/` and one archive folder per worktree are recursive;
  watch failures are logged.
- [Edits elsewhere in the archive tree are not observed] → they do not affect any worktree's state by definition.

## Migration Plan

Wire change: both protocol versions rise, so the hub restarts outdated daemons on upgrade, as for any wire change. No
persisted state changes; rollback is a downgrade.
