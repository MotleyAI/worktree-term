## Why

A worktree whose branch is pushed to a remote other than `origin` shows no pull request icon, even when that branch heads a pull request into `origin`. For example, `anismiles/graphql-parameters` is pushed to remote `anismiles` (`anismiles/slayer`) and heads MotleyAI/slayer#768, but its row shows nothing. The daemon assumes every branch lives on `origin`, so it never looks up a branch pushed anywhere else.

## What Changes

- A branch's pull request is looked up on its **push repository**: the GitHub repository its push remote's URL names. Today that is always `origin`. The pull request's base stays `origin` or `origin`'s parent.
- The pushed-branch-name rule (`push.default` `upstream`/`tracking` → the upstream's name) applies to whichever remote the branch is pushed to.
- Branches pushed to `origin` and branches pushed to a fork share one lookup and one candidate rule, so a branch never shows another branch's or another repository's pull request.
- A push remote on another host, not on GitHub, not configured, or that GitHub cannot resolve for the user (deleted or inaccessible fork) gives its branches no pull request. It does not fail the refresh for the repo's other branches.
- Still one `gh` request per refresh.
- The scenarios "Branch tracking another remote" and "Branch pushed to another remote" now look the branch up on that remote's repository instead of listing nothing.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `daemon`: requirement "Pull request status". Branches are looked up on their push remote's repository, not only on `origin`'s.

## Impact

- Code: `src/daemon/prs/github.ts` (branch resolution, query, candidate predicate, partial-error handling of the `gh` response).
- Tests: `src/daemon/prs/github.test.ts`, `src/daemon/prs/github-capture.json` (re-captured), `test/process/daemon-prs.test.ts`, `test/support/fake-gh.ts`.
- Unchanged: the protocol, the web UI and the web spec (icons are keyed by local branch), and the architecture model.
