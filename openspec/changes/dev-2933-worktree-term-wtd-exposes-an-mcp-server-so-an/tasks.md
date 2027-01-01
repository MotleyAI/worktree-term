## 1. Architecture harnesses (approved edits, design decisions 6 and 7)

- [ ] 1.1 `architecture/model.c4`: add the `mcp` node after `cli` and the arrows `mcp -> protocol` and `cli -> mcp` after the `cli ->` arrows, exactly as design decision 6 words them; create `src/mcp/index.ts` so the package exists; verify `npx likec4 validate` passes (until this task lands, `la-arch-check` reports `spec-mapping: spec group mcp is mapped by no element`; that finding is expected and is cleared here, with the arrows' measured edges arriving in sections 4 and 5)
- [ ] 1.2 `architecture/typescript.mcp.arc42.md`: create with the exact text of design decision 6; `architecture/typescript.cli.arc42.md`: replace the purpose line with the one in decision 6; verify `la-arch-check` accepts both files
- [ ] 1.3 `test/architecture/dependencies.ts`: add `mcp: ['ws', 'zod', '@modelcontextprotocol/sdk']` to `ALLOWLIST`; `test/architecture/structure.test.ts`: add `['mcp', 'src/mcp', true]` after the `cli` row and change `toHaveLength(52)` to `toHaveLength(54)`; verify the architecture tier passes
- [ ] 1.4 Regenerate the embedded diagrams with `la-arch-diagrams` (no hand edits); verify `la-arch-check` passes, the `mcp` spec mapped to the `mcp` node

## 2. Dependency

- [ ] 2.1 Add `@modelcontextprotocol/sdk` (exact version, like the other dependencies) and prove it with this repo's zod 4 and the esbuild bundle: a stdio server with one zod-described tool answers `tools/list` and a call from the built `dist/wtd.mjs`; if zod 4 schemas are not accepted, declare input schemas as JSON Schema and parse arguments with zod inside the handlers (design, Risks); verify `pnpm build` succeeds and the probe answers

## 3. Hub entry for the CLI

- [ ] 3.1 `src/hub/main/index.ts`: export the function that makes a hub of this version serve and returns its port and token (today's private `ensureHub`), loading the configuration first as `printCode` does; verify `wtd ui` process tests still pass and a unit or process test covers the export

## 4. MCP node (`src/mcp`)

- [ ] 4.1 Hub session client: connect to `ws://127.0.0.1:<port>/ws` with subprotocols `wtd` and `wtd.token.<token>` and `Origin: http://127.0.0.1:<port>`, exchange `hello` (a version mismatch is an error), decode every message with the protocol's decoders, correlate replies by `req`, and close on completion or failure; verify unit tests against a fake hub socket, including a session that ends before the answer
- [ ] 4.2 Reading the hosts: on `hosts`, send `host{watchRepo}` for every listed repo of a connected host; a host is read when connected with `repoState` or an error for each repo, unread when `down`, `outdated` or `needs-login` or when 15 s pass; a failed repo is unread for that repo only; wait for `claudeSessions` per repo only when the tool needs it; the time limit is injectable for tests; verify unit tests for each status, the timeout, a late `claudeSessions`, and a failed repo
- [ ] 4.3 Picking: exact branch match over read worktrees, never detached, bare or prunable; `host` by name, `repo` by absolute path or last segment; the none / several / unknown-host / unread-host errors and the unread-hosts note, per the `mcp` spec; verify unit tests for every scenario of "Picking a worktree"
- [ ] 4.4 Session command: preset lookup (default `claude`), ` --continue`, the single-quoted prompt with `'` as `'\''`, the 8192 limit, the no-command and `resume` guards (saved session known and present, no unexited `claude`-preset terminal); verify unit tests for every command and error scenario of "Starting a session"
- [ ] 4.5 Tools `list_worktrees`, `star_worktree`, `start_session` on the SDK server: strict input schemas (unknown arguments refused), results as JSON text, every failure as an `isError` result of one line (whitespace runs holding a newline become one space); `start_session` sends `createTerm` with cols 80, rows 24 and the preset's memory limits and never sends `setLayout`; verify unit tests with a fake session for results and errors
- [ ] 4.6 `index.ts`: the one export the CLI calls, taking the hub function, the package version and the stdio streams; resolves when stdin ends; verify `la-arch-check` and the architecture tier pass

## 5. CLI

- [ ] 5.1 `src/cli/run.ts`: add `mcp` to the usage text and the command table (no arguments, no options), delegating to `src/mcp` with the hub function from `hub.main`; a failure prints `wtd mcp: <cause>` and exits 1; verify `src/cli/run.test.ts` covers help, the unexpected argument and the foreign option

## 6. Process tests

- [ ] 6.1 `test/process/mcp.test.ts`: run the built `wtd mcp` with the SDK's stdio client against a real hub and daemon in a temporary home, a second browser-link client standing in for an open page; cover the `cli` delta's "MCP command" scenarios and the `mcp` delta's scenarios for hub use per call (hub started, other version replaced, hub cannot start), starring (seen by the page, cleared, idempotent, kept across a daemon restart), starting a session (created, outlives the server, layout unchanged, presets, memory limits, prompt, resume cases with a temporary `CLAUDE_CONFIG_DIR`), listing, ambiguity across two repos, and no match; verify the file passes in the process tier
- [ ] 6.2 Remote and unread hosts through the fake ssh of `test/process`: a remote host's worktrees are listed and acted on by `host`, the same branch on two hosts is an error listing both, a `down` host is named unread without a 15 s wait, and a host that never connects times out with `WTD_MCP_READ_MS` shortening the limit (read from the environment by the CLI, as the hub's `WTD_HUB_*` budgets are); verify the file passes
- [ ] 6.3 "No session left behind": assert from the fake hub socket of 4.1 that the client closes its socket after each answer, and in the process tier that a tool call leaves the hub's link count to the daemon as it was (the daemon's connection count, or the absence of the call's `ssh` child for a remote host); verify both assertions pass

## 7. Documentation

- [ ] 7.1 README: a section on `wtd mcp` with `claude mcp add wtd -- wtd mcp`, the three tools and their arguments, and that a remote host's agents use that host's own `wtd mcp`; verify the command in it matches the help text

## 8. Gates

- [ ] 8.1 Run the enforcement bundle (`la-arch-check`, `npx likec4 validate`, `trmv-typecheck`), `pnpm lint`, and the tests in this change's local scope; verify all pass
