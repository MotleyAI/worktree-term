## 1. Tests (failing first)

- [x] 1.1 Unit tests in src/web/ui/sidebar.test.ts for `sidebarEntries`: scenarios "Label order wherever the worktree is" (path-shuffled fixture: the label order differs from the path order), "Main worktree first", "Bare main entry", "Numbers compare as numbers", "Case ignored", "Equal labels by path", "Gone worktrees last, in label order"; plus leading zeros (`dev-07` vs `dev-7`: equal by collation, then by path) and punctuation (`egor/x` vs `egor-x`: a fixed, asserted order) (D8). Verify: they fail against the current daemon-order code.
- [x] 1.2 Unit tests in src/web/ui/sidebar.test.ts for `groupRows` / `defaultRow`: "Sorted within each clone", and `defaultRow` returning the main worktree when it sorts after another label and, with a bare main entry, the first label (D9). Verify: they fail against the current code where the order differs.
- [x] 1.3 View tests in src/web/ui/view.test.ts: "Fresh tab selects the main worktree", and Alt+Down / Alt+Up stepping through the filtered, sorted rows ("Alt+Down follows label order") (D12). Verify: the Alt+Down test fails against the current code.
- [x] 1.4 E2e test in test/e2e/sidebar.spec.ts for "Branch switch moves the row": switch the selected worktree's branch with the `git` helper under a live page; assert the listed order changes without user action and the worktree stays selected (D10). Verify: it fails against the current code.
- [x] 1.5 Audit the order-pinning tests (D11): rename `lists worktrees in the daemon’s order without bare entries` in src/web/ui/sidebar.test.ts; confirm the `groupRows` member-order test and the literal row sequences in test/e2e/keyboard.spec.ts still hold under label order. Any changed assertion needs the user's approval first. Verify: listed in the pr-tests report.

## 2. Implementation

- [x] 2.1 In src/web/ui/sidebar.ts, sort in `sidebarEntries`: main (non-bare) first, then listed worktrees by label, then gone worktrees by label; labels via one module-level `Intl.Collator('en', { numeric: true, caseFirst: 'lower' })`, ties by plain path comparison. Update the `sidebarEntries` and `groupRows` docstrings. Verify: all tests from section 1 pass.

## 3. Gates

- [x] 3.1 Run the local test scope (`la-affected-tests --base main` plus the e2e specs touched) and the enforcement bundle (`la-arch-check`, LikeC4 validation, `trmv-typecheck`), plus `pnpm lint` and `tsc -b`. Verify: all green.
