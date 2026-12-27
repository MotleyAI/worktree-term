## Context

See proposal.md for the symptom. The structural cause: the sidebar defines no order of its own. `sidebarEntries` (src/web/ui/sidebar.ts) keeps the daemon's list, which is `git worktree list --porcelain -z` order (`parsePorcelain`: the first record is `main`, the rest by path), and `groupRows` concatenates each member's entries. Every consumer — the rendered rows, `defaultRow`, `visibleRows` (filters, change filters, search) and the Alt+Up / Alt+Down step — reads those rows, so the order is decided in exactly one place.

Principles that apply: web 1 (no Node APIs — `Intl.Collator` is an ECMAScript built-in), system 1 (no new cross-element imports), system 8 (unit tests beside the code, e2e under test/e2e). No arc42 or model edit; the spec stays in `web`, owned by `typescript.web`.

## Goals / Non-Goals

**Goals:**
- One defined sidebar order per repo, computed in `sidebarEntries`, independent of where worktrees sit on disk.

**Non-Goals:**
- Why some worktrees were created inside the repo directory.
- Any change to the daemon's or the protocol's worktree order.
- Agreement of the order across browser engines or ICU versions; it only has to be stable within a page.

## Decisions

- **D1 — Sort within each clone's block, not across the whole tab.** Options: within each block / across the tab. Within-block keeps same-pill rows together and does not reshuffle shown rows when a remote host connects late; across-tab would put the same branch on two hosts side by side. Taken: within each block. (user)
- **D2 — The main worktree stays first in its block.** Options: first / sorted with the rest. First keeps the block's anchor and keeps a fresh tab's default selection on the main worktree instead of the alphabetically first branch. Taken: first. (user)
- **D3 — Natural order.** Options: natural (`Intl.Collator('en', { numeric: true })`) / plain character order. Natural keeps `dev-999` before `dev-1000` and `release-2` before `release-10`, and puts capitalised labels with their lowercase neighbours. Taken: natural, one module-level collator. (user)
- **D4 — Gone worktrees sorted by label among themselves, after their block's listed ones.** Today they keep terminal insertion order; label order is the same rule applied to them. (default)
- **D5 — Equal labels ordered by path (plain code-unit comparison).** Makes the order total and deterministic. (default)
- **D6 — The sort lives in `sidebarEntries`.** It is the single per-repo path every consumer reads, so no call site sorts on its own. (default)
- **D7 — The four worktrees inside the repo directory are out of scope**, per the issue. (default)
- **D8 — Case ties pinned lowercase first** (`caseFirst: 'lower'`), with unit tests for case ties, leading zeros (`dev-07` vs `dev-7`, equal by collation then by path) and punctuation (`egor/x` vs `egor-x`). (codex)
- **D9 — Bare main entry covered.** `parsePorcelain` marks a bare first record `main: true`; it is dropped, so the remaining worktrees sort purely by label. Unit tests for `sidebarEntries` and `defaultRow` in that case. (codex)
- **D10 — The branch-switch scenario is an e2e test** in test/e2e/sidebar.spec.ts; the e2e harness already switches a worktree's branch under a live page (`git(wt, 'checkout', '-q', '-b', …)` in test/e2e/changes.spec.ts), so daemon → store → view propagation, row movement and selection retention are exercised end to end. (codex)
- **D11 — Order-pinning tests audited explicitly**: `src/web/ui/sidebar.test.ts` "lists worktrees in the daemon's order…" (rename), `groupRows` member-order test (still valid), `test/e2e/keyboard.spec.ts` literal row sequences (already label order). Any assertion that changes needs the user's approval. (codex)
- **D12 — Selection through the sorted rows tested at view level**: a "Fresh tab selects the main worktree" scenario and a view.test.ts test that Alt+Down follows the filtered, sorted rows. (codex)
- **Rejected (codex) — pin the order across ICU versions.** The order only has to be stable within one page; nothing compares orders across browsers.

## Risks / Trade-offs

- [The order differs from `git branch` byte order for digit-count changes and mixed case] → intended (D3); the spec states the rule.
- [A row moves when its worktree switches branch] → selection is by host and path, so it stays selected; covered by the e2e scenario.
- [Sorting on every rows recomputation] → n log n over one repo's worktrees (≈170 in the largest known repo) with a reused collator; negligible.
