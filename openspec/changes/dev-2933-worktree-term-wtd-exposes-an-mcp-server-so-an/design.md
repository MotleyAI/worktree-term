## Context

See proposal.md — Why. Everything the tools need already travels on the browser link: a session receives `hosts`, `presets` and, per watched repo, `repoState`, `worktreesChanged` and `claudeSessions`, and may send `host{watchRepo}`, `host{setChecked}` and `host{createTerm}`. The daemon broadcasts `checkedChanged` and `termCreated` to every other client, so pages update live, and a terminal outlives the client that created it. The page, not the hub, sends `watchRepo` for each repo a `hosts` entry lists. The hub accepts an upgrade on `/ws` whose `Sec-WebSocket-Protocol` offers exactly `wtd` and `wtd.token.<token>`, whose `Host` is `127.0.0.1:<port>` and whose `Origin` is `http://<Host>` (`src/hub/server/credential.ts`, `listener.ts`). `wtd ui` already makes a hub serve through `ensureHub` in `src/hub/main/index.ts`, which returns the port and the token read from the owner-only token file.

Principles that apply: system 1 (model-truth imports), 2 (`index.ts` is the only surface another element imports), 3 (allowlist), 4 (strict compiler and lint), 5 (tool arguments parsed by schema, hub messages decoded by the protocol's decoders), 6 (every failure becomes a tool error or is rethrown), 7 (nothing listens: stdio only), 8 (tests per tier); cli 1 (the command only wires and delegates), 2 (usage errors); hub 3 (the client presents the token, `Host` and `Origin` the hub demands; the hub is unchanged); protocol 4 (no wire change, so no version bump); mcp 1–4 (new, below).

## Goals / Non-Goals

**Goals:**
- One path to the daemons for pages and agents: the tools send only what a page sends.
- Tools work with no UI open and for every configured host.

**Non-Goals:**
- Focusing or selecting the new tab in open pages (decision 4); writing the worktree's layout (decision 13).
- Any new wire message, protocol version bump, hub endpoint or listening surface.
- A tool to close terminals, or to create or remove worktrees.
- Refusing to act while some host is unread (decision 3).

## Decisions

1. **Transport: stdio `wtd mcp`**, over Streamable HTTP on the hub or both: it can start the hub as `wtd ui` does and keeps the token out of the MCP client's config; no new listening surface. (user)
2. **Hub path: one browser-link session per tool call** — connect to `/ws` with the token, `hello`, read `hosts` and `presets`, `watchRepo` each listed repo, act, close — over a session held for the process's life (every idle agent would hold an ssh link per remote host) or new hub HTTP endpoints (a second route to the daemon to keep in agreement with the page's). (default; the user left it open)
3. **Unread hosts: act on a unique match and name the unread hosts in the result**, over refusing unless `host` is given. (user)
4. **`start_session` takes `preset`, `prompt` and `resume`; it does not focus the tab in open pages.** (user)
5. **`list_worktrees` is part of the tool set.** (user)
6. **Architecture edits** (user, approved wording):
   - `architecture/model.c4`: node `mcp = node 'MCP' { metadata { package 'src/mcp' specs ['mcp'] } }`, arrows `mcp -> protocol` and `cli -> mcp`. The CLI hands the node a function giving the hub's port and token from `hub.main`; there is no `mcp -> hub` arrow.
   - Dependency allowlist: `mcp` may import `ws`, `zod` and `@modelcontextprotocol/sdk`.
   - `architecture/typescript.cli.arc42.md`, purpose: "The `wtd` entry point: parses argv and dispatches to daemon, hub, bridge, installer and MCP commands. Leaf node."
   - New `architecture/typescript.mcp.arc42.md`:

     ```markdown
     # MCP

     ## Purpose & context

     Stdio MCP server for coding agents: lists worktrees, stars one and starts a terminal in one, picked by branch name. A browser-link client of the hub for the length of one tool call. Leaf node.

     ## Building blocks

     Leaf; see view `system`.

     ## Principles

     1. Reaches worktrees only through the hub's browser link; never imports hub or daemon code. [enforced: arch_check:model-truth]
     2. Sends only messages a page sends. [review]
     3. Holds no hub session between tool calls. [review]
     4. Writes only MCP messages to stdout. [review]

     ## Rationale

     One path to the daemons for pages and agents keeps their behaviour from drifting apart.
     ```
7. **Existing tests aligned with the plan** (user, approved edit): `test/architecture/structure.test.ts` gains the row `['mcp', 'src/mcp', true]` and its pinned arrow count goes from 52 to 54; `src/cli/run.test.ts` and `test/process/cli.test.ts` add `mcp` wherever they pin the help text or the command list. Nothing else in those files changes.
8. **Disambiguation by optional `host` (host name) and `repo` (absolute path or its last segment)**, over matching on the worktree path: an agent knows names, and the error's candidate list gives both. (default)
9. **The hub is made to serve per call, not at server start**, so the server lists its tools when the hub cannot start and survives a hub restart between calls. (default)
10. **The official `@modelcontextprotocol/sdk`**, over a hand-written JSON-RPC layer. (default)
11. **15 s to read the hosts; new terminals are 80×24**, the size the page uses when it cannot measure. (default)
12. **Refusing whenever a host is unread**, as Codex asked: not done. rejected (codex): it contradicts the user's decision 3.
13. **The new terminal is not written into the layout**, over appending it as the active tab as the page does: pages already show a live terminal missing from the layout as a further tab, an agent's call then never switches the tab a person is looking at, and no whole-layout write can clobber a concurrent edit. (user, on a codex finding)
14. **`resume` is refused while the worktree has a `claude`-preset terminal that has not exited**, over the sidebar's "no terminals at all" (an open shell would block the agent, which cannot close terminals) or never refusing (two sessions on one conversation). (user, on a codex finding)
15. **A preset without a command takes neither `prompt` nor `resume`**: there is nothing to append to. (codex)
16. **Saved sessions may arrive after `repoState`** (`claudeSessions` is sent on `watchRepo` only when already kept): the call waits for it within the same 15 s only when it needs it (`list_worktrees`, `resume`); unreported, `list_worktrees` gives null and `resume` is an error. (codex)
17. **WebSocket credentials**: subprotocols `wtd` and `wtd.token.<token>`, `Origin: http://127.0.0.1:<port>`; no `Authorization` header on the upgrade. (codex)
18. **Tool error text is flattened to one line** (runs of whitespace holding a newline become one space, as `message()` in `src/cli/run.ts` does), since daemon and hub error messages may hold newlines. (codex)
19. **Architecture model, diagram and architecture-test updates are tasks of this change** (section 1). (codex)
20. **A repo whose `watchRepo` fails makes its host unread for that repo only**, with the failure as the cause; the host's other repos are still read. (default)
21. **The server's stderr carries nothing in normal operation**; a failure outside a tool call (a broken stdio transport) ends the process non-zero with one line, as other commands do. (default)
22. **`WTD_MCP_READ_MS` shortens the 15 s limit**, read by the CLI and used by tests only, as `WTD_HUB_OPEN_MS` shortens the hub's. (default)

## Risks / Trade-offs

- [Each call pays the link setup to every host, an ssh round trip per remote host] → calls are rare; a slow host is cut off at 15 s and reported unread.
- [A branch also checked out on an unread host is not seen, so the tool acts on the one it read] → accepted (decision 3); the result names the unread hosts, and both actions are easy to undo.
- [`@modelcontextprotocol/sdk` may not accept zod 4 schemas or may not bundle cleanly with esbuild] → task 2.1 proves both before anything is built on it; the fallback is declaring the tools' input schemas as JSON Schema and parsing arguments with the repo's own zod schemas.
- [`prompt` is appended to any preset's command, whatever the program] → documented in the tool description; it is what the user asked for.
- [A Claude started by hand inside a shell tab is not seen by the `resume` guard] → accepted (decision 14).
