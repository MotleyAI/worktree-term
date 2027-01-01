## Context

See proposal.md for the motivation.

- `src/daemon/prs/github.ts` reads `git for-each-ref refs/heads` and a `git config --get-regexp` listing once per refresh and computes each branch's push target (`pushTarget`): the remote git resolves, else `origin`.
- `src/daemon/openspec/derive.ts` asks git per worktree for `%(push)`, `%(push:remotename)` and `%(upstream:remotename)`, and has its own special case for a triangular `simple` push. With nothing configured it uses no push ref at all.
- `daemon.prs` and `daemon.openspec` are siblings with no arrow between them.
- Probed: `%(push:remotename)` is empty exactly when none of `branch.<b>.pushRemote`, `remote.pushDefault` and `branch.<b>.remote` is set. `git remote add` creates no `refs/remotes/<r>/HEAD`, so a fork remote usually has no default branch ref.

Principles that apply: system 1 (arrows), 2 (only `index.ts` exposed), 3 (I/O allowlist: none added), 5 (git output parsed at the boundary), 6, 8 (unit tests beside the code, `test/process` for daemon behaviour); daemon 5 (no polling: the new inputs are files and refs already watched).

## Goals / Non-Goals

**Goals:**

- One definition of a branch's push remote and pushed branch, used by the pull request lookup and the OpenSpec state.
- A change is found for a branch not named after it.

**Non-Goals:**

- Choosing among several remotes that hold the branch: ambiguous, so `origin`, as now.
- A branch on no remote (fetched from `pull/N/head`, never pushed): no icon, as now.
- A branch that adds two changes: no OpenSpec entry.
- Keeping an added change's entry once the change is in `origin`'s default branch and the local branch contains that commit. It stays after a squash merge.
- A clone whose `origin` is a stale fork: the added change can be ambiguous, so no entry.
- Protocol or web changes.

## Decisions

1. **The OpenSpec icon is fixed here, by finding the change a branch adds** (user). Alternative: fix only the push side and leave the row without an OpenSpec icon. Taken because fork branches never follow the tracker's branch naming.

2. **The shared rule lives in a new element `daemon.remotes`** (user, approved wording). Alternative: `daemon.worktrees`, which would give `prs` and `openspec` an import licence to `removeWorktree`. The approved `architecture/model.c4` edit, verbatim:

   ```
         remotes = component 'Remotes'
   ```

   inside `daemon { }` after `derivations`, and

   ```
       daemon.prs -> daemon.remotes
       daemon.openspec -> daemon.remotes
   ```

   Mechanical consequences: diagrams regenerated with `la-arch-diagrams`; `test/architecture/structure.test.ts` gains the row `['daemon.remotes', 'src/daemon/remotes', true]` and its arrow count goes from 52 to 54. The element is pure, so `test/architecture/dependencies.ts` gets no I/O entry beyond what an element with none needs, and no arc42 file is added.

3. **The base of an added change is the merge base of HEAD and `refs/remotes/origin/HEAD`** (user). Alternative: the nearest of every remote's default branch, which depends on which remotes happen to have that ref.

4. **OpenSpec uses the same push remote as the pull request lookup, `origin` included** (user). A branch pushed to `origin` without an upstream was read as `unpushed`.

5. **The push ref is the one git resolves, else `refs/remotes/<push remote>/<pushed branch>`, with no further condition** (codex). Alternative: only when nothing is configured or in the triangular case, which left a branch tracking another branch and pushed by name inconsistent with the pull request lookup. The triangular special case folds into this rule.

6. **One shared rule instead of the same rule added in both elements** (default). Two code paths that must agree by hand are the cause of the bug.

7. **Ambiguous or absent remote-tracking branch means `origin`** (default). The issue puts both out of scope.

8. **Remotes are matched by configured name** (default). `refs/remotes/a/x/b` belongs to remote `a` when `a` is configured, never to a remote `a/x` that is not.

9. **The named id wins over an added one** (default). Every row that resolves today is unchanged.

10. **The added id is also looked for when the branch name gives no valid id** (default). Added ids must themselves be valid.

11. **Change folders count from the working tree** (default), so a new uncommitted change shows at once. On a worktree whose HEAD is the base commit, a new folder is that worktree's change.

12. **A path counts as in the base commit only when it is a directory there** (codex). A file or symbolic link at the path does not hide a new change folder.

13. **The newest-archive and `conflict` rules apply to an added id as to a named one** (codex).

14. **Rejected (codex): "the plan changes push-ref semantics but says no spec is edited".** The delta modifies both requirements; "no new capability" meant no new spec file.

15. **Test matrix extended** (codex): nothing configured with only a fork ref, with only an `origin` ref, an upstream on another branch with a same-named remote-tracking branch, and the added id changing as folders come and go.

### Shape

`src/daemon/remotes/` (exposed through `index.ts`):

- the git argument lists both callers run: one `for-each-ref` over `refs/heads` and `refs/remotes` giving each ref's name and, for a local branch, its push remote name; one `config --get-regexp` giving `push.default`, each `branch.<b>.merge` and `branch.<b>.remote`, and the configured remote names;
- zod-checked parsers of both outputs, returning null when malformed;
- `pushTarget(branch, parsed)`: the remote and the pushed branch name, by the rule in the "Pull request status" requirement.

`parseRefs`, `parseConfig`, `pushTarget` and their schemas move out of `prs/github.ts`; `github.ts` keeps `pushTargets` over the worktrees and everything about GitHub.

`openspec/derive.ts`, in `archivedState`: keep the per-branch `%(push)` query. Only when it is empty, run the two shared reads, compute `pushTarget`, and use `refs/remotes/<remote>/<branch>`. The `triangular` helper and its `push.default` query go away. The default-branch check uses `pushTarget`'s remote.

Added change, a new module in `src/daemon/openspec/` used by `createDerive` when the named id is null or has neither folder:

1. list the directories of `openspec/changes/` (valid ids, not `archive`) and the dated directories of `openspec/changes/archive/`;
2. if there are none, stop; else `git rev-parse --verify --quiet refs/remotes/origin/HEAD^{commit}` and `git merge-base HEAD refs/remotes/origin/HEAD` (exit 1: no base);
3. list the base commit's directories at those two levels with `git ls-tree`, reading each entry's type, and drop the folders that are directories there;
4. exactly one distinct id left: that id, then `findFolders` and `deriveChange` as for a named id.

Watches: `deriveChange` already watches `openspec/changes` and `openspec/changes/archive` flat, the worktree's git dir, and the repo's refs. A worktree with no change must return the same flat targets so a new folder is seen; today the no-id path watches only the worktree root.

## Risks / Trade-offs

- [The base listing can be large in a repo with many archived changes] → that one `ls-tree` call gets a larger output cap than the 64 KiB default; overflow is a failed computation, which keeps the last state.
- [More git processes for worktrees without a named change, `main` included] → at most three per computation, behind the existing 4-per-daemon limit and 5 s bound.
- [Rows change from `unpushed` to `archived`] → intended: those branches are pushed. Covered by scenarios in the delta.
- [Existing unit tests pin the old `for-each-ref` arguments and the triangular query] → `src/daemon/prs/github.test.ts` and `src/daemon/openspec/derive.test.ts` fakes must answer the new commands; aligning them needs the user's approval, file by file, in the tests stage.
