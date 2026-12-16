## 1. Tests first (pr-tests)

- [ ] 1.1 `src/daemon/prs/github.test.ts`, push remote and pushed name per design D1 (real git, fake runner for `gh`). Assert the branches asked, the push repository each is filtered by, and the local branch each status is keyed by. Cover:
  - a branch with `branch.<b>.remote` set to a fork remote and `push.default` unset → looked up as the fork's `<b>` (the issue's `anismiles/graphql-parameters` shape);
  - `branch.<b>.pushRemote` and `remote.pushDefault` naming a fork;
  - `push.default` `upstream` and `tracking` with `branch.<b>.remote` = the fork → the upstream's name on the fork;
  - `upstream` with `pushRemote` ≠ `branch.<b>.remote` → own name.

  Verify they fail.
- [ ] 1.2 `src/daemon/prs/github.test.ts`, push repository per design D2. Cover:
  - `git remote get-url <fork>` runs once per distinct non-origin push remote and never for origin;
  - exit 2 → no PR for that remote's branches, and the refresh succeeds;
  - any other exit → `exit`;
  - a timeout → `timeout`;
  - an unparsable URL → no PR;
  - a fork URL on another host (`https://gitlab.com/…`, or a GitHub Enterprise host ≠ origin's) → no PR, and the query has no block for it;
  - an SSH fork URL whose alias resolves through `ssh -G` to origin's host → kept;
  - one that resolves elsewhere → dropped;
  - a remote whose URL names origin's repository (case differing) → folded into origin's block.

  Verify they fail.
- [ ] 1.3 `src/daemon/prs/github.test.ts`, query shape per design D4 (`buildQuery` or its successor). Cover:
  - one top-level block per distinct non-origin push repository;
  - its `ref(...)` aliases only for branches pushed to it;
  - origin's ref aliases only for origin-pushed branches;
  - head-name aliases once per distinct pushed name on origin and parent;
  - no fork block when every branch is pushed to origin. Pin today's query shape for that case unchanged apart from alias selection.

  Verify they fail.
- [ ] 1.4 `src/daemon/prs/github.test.ts`, candidates per design D4. Cover:
  - a fork PR into origin is found through the fork's ref aliases and through origin's head-name aliases;
  - a fork PR into origin's parent is found;
  - another fork's same-named head → none (scenario "Same branch name in another fork than the push remote");
  - origin's `feature/x` PR is never listed for a branch pushed to a fork's `feature/x` (scenarios "Branch tracking another remote" and "Branch pushed to another remote");
  - `feature/x` pushed to origin and `wip` pushed as `feature/x` to a fork each get their own PR;
  - five newer foreign `main` heads do not hide the fork's `main` PR;
  - a fork branch deleted after merge (null ref) → `merged` through head-name aliases;
  - a renamed fork is compared by the `nameWithOwner` GitHub returns, ignoring case.

  Verify they fail.
- [ ] 1.5 `src/daemon/prs/github.test.ts`, partial errors per design D4 (`gh` exit 1 with a GraphQL body on stdout). Cover:
  - every error with `path[0]` exactly a fork alias → success, those forks' branches without PR, the others listed, including a resolvable fork beside the unresolved one;
  - the tolerated block being `null`;
  - an error on origin's block alongside a fork error → `exit`;
  - an error without `path`, with an empty or non-array `path`, or whose `path[0]` merely starts with a fork alias's text → `exit`;
  - exit 1 with non-JSON stdout, or JSON without `data` → `exit` (unchanged);
  - exit 1 when there are no fork blocks → `exit` (unchanged).

  Verify they fail.
- [ ] 1.6 `src/daemon/prs/github.test.ts`, align the existing tests that pin "tracks or is pushed to another remote → not asked" to the new rule. Ask the user for approval first, naming each test and what changes in it.
- [ ] 1.7 `test/support/fake-gh.ts`:
  - answer per (head repository, branch), with each node's `headRepository` set accordingly;
  - answer the fork blocks;
  - support a behaviour that exits 1 with a partial-error body for named fork blocks.

  Keep the existing behaviours working unchanged.
- [ ] 1.8 `test/process/daemon-prs.test.ts`. Cover:
  - a worktree on a branch whose `branch.<b>.remote` is a fork remote (GitHub URL on origin's host) gets that fork's PR in `prStatus`, beside an origin branch's PR;
  - `gh` runs once per refresh with origin and three forks;
  - a fork answered as unresolved leaves the other branches listed and sends no `error`.

  Verify they fail.
- [ ] 1.9 Codex review of the tests against the spec delta and design.

## 2. Daemon

- [ ] 2.1 `src/daemon/prs/github.ts`, push remote and pushed name per design D1 (generalise `originBranch`/`originBranches` from origin to the branch's push remote). Verify 1.1 passes.
- [ ] 2.2 `src/daemon/prs/github.ts`, push repositories per design D2: `git remote get-url` per distinct non-origin push remote (5 s, exit 2 = none), `parseOrigin`, `ssh -G` host resolution through the existing cache, host match against origin, and dedup by `owner/name` ignoring case. Verify 1.2 passes.
- [ ] 2.3 `src/daemon/prs/github.ts`, query and candidates per design D4: fork blocks, per-branch predicate against the returned `nameWithOwner`, and zod schemas for the fork blocks. Verify 1.3, 1.4 and 1.6 pass.
- [ ] 2.4 `src/daemon/prs/github.ts`, partial-error handling per design D4: parse the `gh` exit-1 body with zod, tolerate only errors whose `path[0]` is exactly a fork alias, and fail on everything else. Verify 1.5, 1.7 and 1.8 pass.
- [ ] 2.5 Re-capture `src/daemon/prs/github-capture.json` from real `gh api graphql` with the new query, never hand-edited. Use MotleyAI/slayer as origin, with branch `anismiles/graphql-parameters` pushed to `anismiles/slayer` (PR #768) plus one origin branch with a PR. Re-capture a second body with an extra fork block naming a repository that does not exist (exit 1, NOT_FOUND). Update the capture test to cover both. Verify it passes.

## 3. Gates

- [ ] 3.1 Run the local test scope (`la-affected-tests --base main`, plus `test/process/daemon-prs.test.ts`); all green.
- [ ] 3.2 Enforcement bundle: `la-arch-check`, LikeC4 validation, `trmv-typecheck`, `pnpm lint`; all green.
