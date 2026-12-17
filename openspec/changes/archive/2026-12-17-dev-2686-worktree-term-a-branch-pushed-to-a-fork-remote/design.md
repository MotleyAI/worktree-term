## Context

See proposal.md for the symptom. Everything lives in `src/daemon/prs/github.ts`. It hard-codes `origin` in two roles:

- **Base repository**: where pull requests land, `origin` or its parent. This is correct and unchanged.
- **Push repository**: where a branch lives as a pull request head. It is hard-coded to `origin` in three places:
  - `originBranch` returns null for any other push remote;
  - `isCandidate` requires `headRepository == origin`;
  - the `ref(...)` lookup exists only on origin.

**Structural cause.** "Push repository" is a per-branch value, but it is modelled as a constant. The fix makes it per-branch. Every branch then runs the same single lookup path and the same candidate predicate. A branch pushed to `origin` is just the case where the push repository is `origin`. There is no fork-specific second path, following DEV-2485's rule of one predicate over every alias.

Applicable principles:
- system 1–3: no new imports or dependencies; `daemon.prs` already runs `git`, `ssh` and `gh`.
- system 5: `git remote get-url` output and the `gh` body of a partial GraphQL error are schema-parsed at the boundary.
- system 6: errors are never swallowed. Only the enumerated push-repository errors (D4) are tolerated, and everything else is a typed failure.
- system 8: unit tests sit beside the code; process tests use `FakeGh`.
- daemon 5: only forge state is polled (unchanged).

There is no model, import or arc42 change, and no new capability. The spec stays in `daemon`, and the web spec is unchanged.

## Goals / Non-Goals

**Goals:**
- A branch is looked up on its push remote's repository, with exactly the guarantees origin branches have today: ref and head-name aliases, survival of branch deletion, and immunity to same-named heads in other forks.
- One request per refresh, however many push repositories there are.
- A push repository that GitHub cannot resolve affects only its own branches.

**Non-Goals:**
- `remote.<name>.pushurl` (D3).
- A push remote given as a URL instead of a configured remote name (D2).
- Push remotes on another host than origin's, or not on GitHub (the issue's out of scope).
- Paginating beyond `first: 5` (unchanged from DEV-2485; see Risks).

## Decisions

### D1 — Push remote and pushed branch name

- `git for-each-ref`'s `%(push:remotename)` stays git's resolution of the push remote. Empty means `origin`.
- The existing `git config -z --get-regexp` read already returns `push.default`, `branch.<b>.remote` and `branch.<b>.merge`.
- The branch's pushed name is `<x>` when `push.default` is `upstream` or `tracking`, `branch.<b>.remote` equals the push remote, and there is exactly one `refs/heads/<x>` merge value. Otherwise it is `<b>`. This is today's `originBranch` with `origin` replaced by the branch's push remote.

### D2 — Push repository from the remote's URL

- For each distinct push remote other than `origin` used by a worktree branch, run `git remote get-url <remote>` (5 s bound).
  - exit 0: trim the output and `parseOrigin` it.
  - exit 2 (no such remote): that remote's branches have no push repository.
  - any other failure fails the refresh as today.
- Unparsable URL: no push repository.
- SSH hosts resolve through the existing per-URL `ssh -G` cache. A push repository whose resolved host differs from origin's resolved host (ignoring case) is dropped: it can never head a pull request into origin, and `gh` is asked about one host only.
- Push repositories are deduplicated by `owner/name` ignoring case. A remote whose URL names origin's repository maps onto origin's block.
- Alternatives considered:
  - Read `remote.<r>.url` from `git config`. Rejected: it skips `insteadOf` rewrites, which `get-url` applies, as it already does for origin.
  - Treat an unknown remote name as a URL. Rejected: it is an exotic configuration, and today it already gives no pull request.

### D3 — Fetch URL, not push URL

`git remote get-url <remote>` (the fetch URL) defines every remote's repository. This is the definition the spec already uses for origin.

Alternative: `git remote get-url --push`. Rejected (user):
- it would change origin's behaviour, hiding every origin branch's icon under the common `pushurl = no_push` safety setup;
- it is ambiguous with several push URLs.

### D4 — One query, one predicate, tolerated push-repository errors

- The single GraphQL request is origin's `repository(...)` block as today, plus one top-level block `f<j>: repository(owner, name)` for each distinct non-origin push repository:
  - origin's block holds `nameWithOwner`, head-name aliases per distinct pushed name (`n<i>`/`o<i>`), and `parent { nameWithOwner, n<i>/o<i> }`;
  - origin's ref aliases `r<i>` cover only branches whose push repository is origin;
  - each fork block holds `nameWithOwner` plus `ref(...)` aliases for only the branches pushed to it.
- Head-name aliases are per distinct pushed name and shared by every push repository. Each branch filters them with its own push repository.
- Candidate predicate, per branch: `headRepository.nameWithOwner` equals its push repository's `nameWithOwner` as GitHub returned it, and `repository.nameWithOwner` is origin's or origin's parent's, all ignoring case. Using GitHub's names handles renamed repositories exactly as for origin today.
- Partial errors: `gh` exits 1 and still prints the body (probed).
  - On exit 1, try to parse stdout as a GraphQL body with `data` and a non-empty `errors` array.
  - The refresh succeeds iff every error has type NOT_FOUND or FORBIDDEN and a path that is exactly [f<j>], a fork block alias. Those fork blocks (null or not) give their branches no candidates, ref or head-name.
  - Anything else fails the refresh as today: any error elsewhere, of another type, or with a missing, malformed or deeper `path`, a non-JSON body, or exit 1 with a body that does not parse. This includes a mix of tolerated and fatal errors.
- Alternatives considered:
  - Head-name lookups on origin and parent only for fork branches. Rejected: DEV-2485 found other forks' same-named heads crowding out `first: 5`, and it would be a second path that must agree by hand.
  - Query each fork in its own request. Rejected: it breaks one request per refresh.

### Decisions log

1. The push repository is per branch, with one lookup path and one candidate predicate for origin and fork branches (structural fix, not a fork special case). (default)
2. Fork branches also get a `ref(...)` lookup on their push repository, in the same single request, rather than head-name lookups on origin and parent only. Head-name-only was rejected in DEV-2485 because same-named heads from other forks crowd out `first: 5`. (default)
3. A push repository that GitHub cannot resolve yields no pull request for its branches and does not fail the refresh, provided every GraphQL error's path is confined to such blocks. Errors anywhere else fail the refresh as today. `gh` exits 1 and still prints the body (probed). Without this, one deleted fork would freeze every branch's status. (default)
4. A remote's repository comes from its URL (`git remote get-url`), not its `pushurl`: the definition the spec already uses for origin. (default)
5. A push remote that is not a configured remote, has no parsable URL, or is on another host than origin gives no pull request. This is the issue's out-of-scope behaviour. (default)
6. The pushed-branch-name rule (`upstream`/`tracking` → the upstream's name) applies to the push remote, not only origin. (default)
7. The existing scenarios "Branch tracking another remote" and "Branch pushed to another remote" are rewritten to look the branch up on that remote's repository. This follows the issue's Expected rule. The DEV-2485 guarantee (never another branch's or repository's pull request) is kept by the per-branch predicate. (default)
8. `github-capture.json` is re-captured from a real `gh api graphql` call with the new query, never hand-edited (as in DEV-2485). (default)
9. Codex: push URLs are ignored; use `git remote get-url --push`. Options: A, the push URL for every remote including origin; B, the fetch URL for every remote. **B taken** (user): it is the spec's existing definition for origin, while A would hide every origin branch's icon under the common `pushurl = no_push` setup and is ambiguous with several push URLs. Cost accepted: a remote whose `pushurl` names another GitHub repository than its `url` shows no icon, never a wrong one. rejected (codex)
10. Codex: query size grows without bound with forks. Rejected (codex): a fork block carries `ref(...)` aliases only for the branches pushed to it, so the request grows with the number of distinct branches exactly as today (the 58-worktree scenario). The "One request with forks" scenario pins it.
11. Codex: partial-error handling needs mixed-error tests and exact path validation. Folded (codex), into D4 and the scenarios "Push repository GitHub does not resolve" and "Unresolved push repository alongside another failure":
    - a tolerated error's `path[0]` must equal a fork block alias exactly;
    - a body mixing tolerated and fatal errors fails the refresh, as does an error with a missing or malformed `path`;
    - a tolerated block that is `null` gives its branches no pull request and is not an invalid response.
12. CodeRabbit: a fork-block error is tolerated whatever its type, so a transient error drops that fork's statuses. Folded (user), into D4: only NOT_FOUND or FORBIDDEN at exactly [f<j>] is tolerated. FORBIDDEN covers forks hidden by SAML or IP allowlists, so one such fork does not freeze every branch.
13. CodeRabbit: resolve branch settings per worktree when `extensions.worktreeConfig` overrides them. Rejected (user): `branch.*` settings belong to the branch, which every worktree shares, and per-worktree reads would add git processes per worktree to every refresh.

## Risks / Trade-offs

- [A remote whose `pushurl` names another GitHub repository than its `url`] → That branch is looked up on the `url` repository and shows no icon. Never a wrong one, since the head repository must match (decision 9).
- [A fork pull request crowded out of both its ref aliases and origin's or parent's head-name aliases (five newer foreign pull requests on each)] → It is missed. This is the same bound as origin branches today, accepted rather than paginating.
- [One `git remote get-url` per distinct non-origin push remote] → Each is bounded at 5 s and runs before `gh`, which dominates. Typically it is zero or one process.
- [Tolerating errors could hide a real failure] → Only errors whose path starts exactly at a fork block are tolerated. Every other error fails the refresh, which keeps the last statuses as today.
