## Why

A coding agent cannot act on worktree-term: starring a worktree or starting `claude` in one only works through the page. An agent that has just created a worktree for an issue should be able to star it and start a Claude session in it without anyone opening the UI.

## What Changes

- New command `wtd mcp`: a stdio MCP server, registered with `claude mcp add wtd -- wtd mcp`.
- Three tools: `list_worktrees` (read-only), `star_worktree` (set or clear a worktree's star) and `start_session` (open a new terminal in a worktree, by default the `claude` preset, optionally with an initial prompt or resuming the saved session).
- A worktree is picked by branch name, narrowed by optional `repo` and `host`; no match or several matches is an error listing the candidates.
- Every tool covers all hosts the hub is configured with, and starts the hub itself when none is serving.
- No change to either wire protocol and no new listening surface.

## Capabilities

### New Capabilities
- `mcp`: the MCP server `wtd mcp` runs: its tools, how a worktree is picked, how hosts that cannot be read are reported, and how failures are returned.

### Modified Capabilities
- `cli`: the help output lists `mcp`, and a new `mcp` command requirement is added.

## Impact

- New node `mcp` (`src/mcp`) in the architecture model, with arrows `mcp -> protocol` and `cli -> mcp`, its arc42 file, and a dependency allowlist entry.
- New dependency `@modelcontextprotocol/sdk`, bundled into `dist/wtd.mjs`.
- `src/hub/main` exports the function that makes a hub serve; `src/cli/run.ts` gains the command.
- README: how to register the server.
