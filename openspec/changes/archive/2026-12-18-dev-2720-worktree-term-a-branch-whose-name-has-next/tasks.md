## 1. Tests first

- [x] 1.1 `src/daemon/openspec/id.test.ts`: `egor/dev--1` and `egor/dev__1` map to `dev-1`, the dev-2699 branch maps to its folder's id, `egor/_dev-1` still maps to none
- [x] 1.2 `test/process/daemon-openspec.test.ts`: the "Runs of separators collapse" scenario

## 2. Daemon

- [x] 2.1 `src/daemon/openspec/id.ts`: collapse runs of `-` after replacing `_`; verify 1.1 and 1.2 pass

## 3. Gates

- [x] 3.1 Lint, type-check, the full non-integration suite and `openspec validate --strict` pass
