## Purpose
The MCP server `wtd mcp` offers to coding agents: tools that list worktrees, star one and start a terminal session in one, picked by branch name, on every host the hub is configured with.

## ADDED Requirements

### Requirement: Server and tools
The server SHALL speak MCP over standard input and output, name itself `wtd` with the package version, and offer exactly the tools `list_worktrees`, `star_worktree` and `start_session`, each with an input schema. Arguments that do not match a tool's schema, unknown arguments included, SHALL be refused without anything being done.

#### Scenario: Tools listed
- **WHEN** a client lists the server's tools
- **THEN** it receives `list_worktrees`, `star_worktree` and `start_session`, each with an input schema, and no other tool

#### Scenario: Invalid arguments
- **WHEN** a client calls `star_worktree` without `starred`
- **THEN** the call fails, and no worktree's star changes

### Requirement: Hub use per call
Each tool call SHALL make a hub of the server's own version serve, as `wtd ui` does (see `cli`), act through that hub as a page does, and leave no session on the hub once it has answered. A call SHALL change neither wire protocol's messages: every message it sends is one a page sends.

#### Scenario: Hub started by a call
- **WHEN** no hub is running and a client calls `list_worktrees`
- **THEN** a hub serves afterwards and the call returns the worktrees

#### Scenario: Hub of another version replaced
- **WHEN** a hub reporting another version is running and a client calls `list_worktrees`
- **THEN** that hub exits, a hub of the server's version serves, and the call returns the worktrees

#### Scenario: No session left behind
- **WHEN** a tool call has been answered
- **THEN** the hub holds no session opened by that call

#### Scenario: Hub cannot start
- **WHEN** the hub cannot be started and a client calls any tool
- **THEN** the call returns an error naming the cause, and the server keeps serving

### Requirement: Reading the hosts
A call SHALL read every host the hub lists. A host is read once it is `connected` and has reported the state of each of its repos, or reported that repo as failed. A host whose status is `down`, `outdated` or `needs-login`, and a host not read within 15 s of the call's session opening, SHALL count as unread, with its status and reason, or that it timed out, as the cause. A repo that failed SHALL make its host unread only for that repo, with the failure as the cause. The call SHALL NOT wait longer once every host is read or unread.

#### Scenario: Host down
- **WHEN** one configured host is `down` and a client calls `list_worktrees`
- **THEN** the result lists the other hosts' worktrees and names the down host as unread with its reason, without waiting 15 s

#### Scenario: Host still connecting
- **WHEN** one host stays `connecting` for longer than 15 s
- **THEN** the call answers after 15 s and names that host as unread because it timed out

#### Scenario: Remote host read
- **WHEN** the hub is configured with a remote host that connects
- **THEN** `list_worktrees` includes that host's worktrees under its name

### Requirement: Picking a worktree
`star_worktree` and `start_session` SHALL pick the worktree whose checked-out branch equals `branch` exactly, among the worktrees read. A detached, bare or prunable worktree SHALL never match; a main worktree can. Optional `host` SHALL keep only worktrees of the host of that name; optional `repo` SHALL keep only worktrees of a repo whose absolute path, or whose path's last segment, equals it. With exactly one match the tool SHALL act on it. With none it SHALL return an error saying so and naming every unread host. With several it SHALL return an error listing each candidate's host, repo and path, and do nothing. A `host` that names no listed host SHALL be an error listing the host names; a `host` that is unread SHALL be an error giving its cause. When the tool acts while a host is unread and `host` was not given, its result SHALL name every unread host and its cause.

#### Scenario: Unique branch
- **WHEN** exactly one worktree has branch `feature/x` and a client calls `star_worktree` with `branch` `feature/x` and `starred` true
- **THEN** that worktree is starred

#### Scenario: No match
- **WHEN** no worktree has branch `nope` and a client calls `star_worktree` with `branch` `nope`
- **THEN** the call returns an error saying no worktree has that branch, and no star changes

#### Scenario: Same branch in two repos
- **WHEN** two repos each have a worktree on branch `main` and a client calls `star_worktree` with `branch` `main`
- **THEN** the call returns an error listing both worktrees with host, repo and path, and no star changes

#### Scenario: Narrowed by repo
- **WHEN** two repos each have a worktree on branch `main` and a client calls `star_worktree` with `branch` `main` and `repo` set to one repo's directory name
- **THEN** that repo's worktree is starred and the other is not

#### Scenario: Same branch on two hosts
- **WHEN** a local and a remote host each have a worktree on branch `feature/x`
- **THEN** a call without `host` returns an error listing both, and a call with `host` set to the remote host's name acts on the remote worktree

#### Scenario: Detached worktree never matches
- **WHEN** the only worktree at the commit of branch `feature/x` is detached
- **THEN** a call with `branch` `feature/x` returns the no-match error

#### Scenario: Unique match with a host unread
- **WHEN** exactly one read worktree has branch `feature/x`, another host is `down`, and a client calls `star_worktree` with `branch` `feature/x`
- **THEN** the worktree is starred and the result names the down host as unread with its reason

#### Scenario: No match with a host unread
- **WHEN** no read worktree has branch `feature/x` and another host is `down`
- **THEN** the error says no worktree has that branch and names the down host as unread

#### Scenario: Unknown host
- **WHEN** a client passes `host` `nope` and no host has that name
- **THEN** the call returns an error listing the host names

#### Scenario: Named host unread
- **WHEN** a client passes `host` naming a host that is `down`
- **THEN** the call returns an error giving that host's status and reason, and nothing is done

### Requirement: Starring a worktree
`star_worktree` SHALL take `branch`, `starred` and optionally `repo` and `host`, and set the picked worktree's star to `starred`: the flag the sidebar's star shows. Setting the value the star already has SHALL succeed. The result SHALL give the worktree's host, repo, path and branch and the star's value. A refusal by the daemon SHALL be returned as the error.

#### Scenario: Star seen by an open page
- **WHEN** a page is open and a client calls `star_worktree` with `starred` true
- **THEN** the page shows the worktree starred without a reload, and the star is still set after the daemon restarts

#### Scenario: Clearing a star
- **WHEN** the worktree is starred and a client calls `star_worktree` with `starred` false
- **THEN** the worktree is no longer starred on any page

#### Scenario: Already starred
- **WHEN** the worktree is starred and a client calls `star_worktree` with `starred` true
- **THEN** the call succeeds and the worktree stays starred

### Requirement: Starting a session
`start_session` SHALL take `branch` and optionally `repo`, `host`, `preset`, `prompt` and `resume`, and create one terminal in the picked worktree running the named preset, `claude` when `preset` is omitted, with that preset's command and memory limits as the hub reports them, 80 columns by 24 rows. It SHALL NOT change the worktree's stored layout, so the terminal shows on every page as a further tab (see `web`), and SHALL NOT change what any page has selected. A `preset` the hub does not list SHALL be an error listing the presets. With `resume` true the command SHALL be followed by ` --continue`; with `prompt` it SHALL then be followed by a space and the prompt as one single-quoted shell argument, with each `'` in it written as `'\''`. `resume` true SHALL be an error unless the preset is `claude`, the worktree has a saved Claude session, and the worktree has no `claude`-preset terminal that has not exited; the error for a running one SHALL name its terminal id. When the daemon has not reported the repo's saved sessions within the time hosts are read in, `resume` true SHALL be an error saying they are not known yet. `prompt` or `resume` true with a preset that has no command SHALL be an error. A resulting command longer than 8192 characters SHALL be an error. In every error case no terminal SHALL be created. A refusal by the daemon SHALL be returned as the error. The result SHALL give the worktree's host, repo, path and branch, the terminal's id, the preset and the command.

#### Scenario: Claude session started
- **WHEN** a page is open and a client calls `start_session` with the branch of a worktree
- **THEN** a terminal running the `claude` preset's command exists in that worktree, the page shows it as a tab without a reload, and the result gives its terminal id

#### Scenario: Terminal outlives the call
- **WHEN** `start_session` has answered and the server process has exited
- **THEN** the terminal is still running and a page opened afterwards shows it

#### Scenario: Layout and selection untouched
- **WHEN** a page shows another tab of the same worktree and a client calls `start_session`
- **THEN** the page's active tab is unchanged, the worktree's stored layout is unchanged, and the new terminal appears as a further tab

#### Scenario: Another preset
- **WHEN** a client calls `start_session` with `preset` `shell`
- **THEN** a terminal of the `shell` preset is created

#### Scenario: Unknown preset
- **WHEN** a client calls `start_session` with `preset` `nope`
- **THEN** the call returns an error listing the configured presets, and no terminal is created

#### Scenario: Preset memory limits
- **WHEN** the `claude` preset has memory limits and a client calls `start_session`
- **THEN** the terminal is created with those limits

#### Scenario: Initial prompt
- **WHEN** a client calls `start_session` with `prompt` `fix it's bug`
- **THEN** the terminal's command is `claude 'fix it'\''s bug'`

#### Scenario: Resume
- **WHEN** the worktree has a saved Claude session and no terminals, and a client calls `start_session` with `resume` true and `prompt` `go on`
- **THEN** the terminal's command is `claude --continue 'go on'`

#### Scenario: Resume without a saved session
- **WHEN** the worktree has no saved Claude session and a client calls `start_session` with `resume` true
- **THEN** the call returns an error saying there is no saved session, and no terminal is created

#### Scenario: Resume beside a running Claude terminal
- **WHEN** the worktree has a running `claude` terminal and a saved session, and a client calls `start_session` with `resume` true
- **THEN** the call returns an error naming that terminal's id, and no terminal is created

#### Scenario: Resume beside a shell
- **WHEN** the worktree has a saved session and only a running `shell` terminal, and a client calls `start_session` with `resume` true
- **THEN** a terminal running `claude --continue` is created

#### Scenario: Resume with another preset
- **WHEN** a client calls `start_session` with `resume` true and `preset` `codex`
- **THEN** the call returns an error, and no terminal is created

#### Scenario: Prompt for a preset without a command
- **WHEN** a client calls `start_session` with `preset` `shell` and a `prompt`
- **THEN** the call returns an error, and no terminal is created

#### Scenario: Command too long
- **WHEN** a client calls `start_session` with a `prompt` of 9000 characters
- **THEN** the call returns an error, and no terminal is created

#### Scenario: Session on a remote host
- **WHEN** the picked worktree is on a remote host
- **THEN** the terminal is created on that host and pages show it under that host

### Requirement: Listing worktrees
`list_worktrees` SHALL take optional `repo` and `host`, matched as picking a worktree matches them, and change nothing. Its result SHALL give, for every worktree read that they keep: the host's name, the repo's path, the worktree's path, its branch or null when detached, whether it is the main worktree, whether it is starred, whether it has a saved Claude session or null when the daemon has not reported the repo's saved sessions, and its terminals, each with its id, preset, attention state and whether it has exited. It SHALL also give every unread host with its cause. An unknown `host` SHALL be an error listing the host names.

#### Scenario: Worktrees listed
- **WHEN** a repo has a starred worktree on `feature/x` with a running `claude` terminal and a detached worktree
- **THEN** the result lists both, the first with its branch, starred true and that terminal, the second with branch null

#### Scenario: Filtered by repo
- **WHEN** two repos are configured and a client calls `list_worktrees` with `repo` set to one of them
- **THEN** only that repo's worktrees are listed

#### Scenario: Saved session shown
- **WHEN** a worktree has a saved Claude session
- **THEN** its entry says so, and a worktree of the same repo without one says it has none

### Requirement: Tool errors
Every failure of a tool call — a hub that cannot be made to serve, a hub session that ends before the answer, a picking error, a refusal by the daemon or the hub — SHALL be returned as an MCP tool result marked as an error, holding one line of text. The server SHALL keep serving after it.

#### Scenario: Daemon refusal on one line
- **WHEN** the daemon refuses a request with a message spanning several lines
- **THEN** the tool result is marked as an error and its text is one line

#### Scenario: Server survives an error
- **WHEN** a tool call has returned an error
- **THEN** the next tool call is answered
