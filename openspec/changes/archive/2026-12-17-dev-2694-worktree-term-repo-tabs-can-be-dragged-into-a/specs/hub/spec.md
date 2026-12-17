## MODIFIED Requirements

### Requirement: Browser session handshake
On an accepted upgrade the hub SHALL send `hello` with `protocol` equal to `BROWSER_PROTOCOL_VERSION`, its package version and its `instance`, then, if the session authenticated with a code, `token{token}`. After the browser's `hello` it SHALL send `presets` with the presets of the session's configuration snapshot, then `editor` with the session's editor command, then `tabOrder` with the tab order of the session's configuration snapshot, then `hosts`. A message before the browser's `hello` SHALL get `error{req: null, host: null, code: bad-message}` and close the session; a browser `hello` with another `protocol` SHALL get `error{req: null, host: null, code: version-mismatch}` and close it.

#### Scenario: Code session receives the token
- **WHEN** a browser connects with a valid code
- **THEN** it receives `hello`, then `token` with the hub token

#### Scenario: Token session receives no token
- **WHEN** a browser connects with the token
- **THEN** it receives `hello` and no `token` message

#### Scenario: Presets before hosts
- **WHEN** a browser completes the handshake
- **THEN** it receives `presets`, then `editor`, then `tabOrder`, and then `hosts`

#### Scenario: Message before hello
- **WHEN** a browser's first message is a `host` envelope
- **THEN** it receives `error` with `bad-message` and the session closes

#### Scenario: Browser of another protocol refused
- **WHEN** a browser sends `hello` with `protocol` equal to `BROWSER_PROTOCOL_VERSION` + 1
- **THEN** it receives `error` with `version-mismatch` and the session closes

### Requirement: Configuration
The configuration SHALL be `config.json` holding a JSON object with optional `port` (an integer from 1024 to 65535, default 7417), optional `repos` (at most 256 paths, each absolute or starting with `~/`, which is expanded against the home directory without resolving symbolic links), optional `roots` (1 to 32 discovery roots, each an absolute path, `~`, or `~/` followed by at least one character; default `["~"]`; never expanded by the hub), optional `presets` (1 to 64 objects `{name, command, memory}`, `memory` optional, each name 1–64 characters with at least one non-whitespace character and unique by exact comparison, each `command` null or 1–4096 characters, each `memory` memory limits as the protocol states), optional `terminalMemory` (memory limits), optional `editor` (an editor command as the protocol states; default `kate`), optional `tabOrder` (at most 1024 distinct tab keys as the protocol states; default empty) and optional `hosts` (at most 63 objects `{name, ssh, port, repos, roots}`, `port`, `repos` and `roots` optional). A host's `name` SHALL be 1–64 characters from `[A-Za-z0-9._-]`, unique among hosts; its `ssh` alias SHALL be 1–255 characters without whitespace or control characters and SHALL NOT start with `-`; its `port` SHALL be an integer from 1024 to 65535, unique among hosts and different from the hub's `port` (its default included); its `repos` SHALL be at most 256 absolute paths; its `roots` SHALL follow the rules and default of the top-level `roots`. The top-level `repos` and `roots` SHALL belong to the local host. Any other key, in the object, in a preset, in memory limits or in a host, SHALL make it invalid. A preset's **effective limits** SHALL be `terminalMemory` with each key the preset's `memory` holds replaced by its value; effective limits whose `high` exceeds their `max`, both being sizes without `%`, SHALL make the configuration invalid, naming the preset. Without `presets` the presets SHALL be exactly `[{name: "shell", command: null}, {name: "claude", command: "claude"}, {name: "codex", command: "codex"}]`; with it, exactly the listed presets in their order. A missing file SHALL mean the defaults; the hub SHALL create it only to record a repo, preset, editor or tab order edit from the page. An invalid configuration at start SHALL fail the start with one line naming the file and the first problem. Each new browser session SHALL use a snapshot of the configuration read when it starts; if that read is invalid, the session SHALL receive `error{req: null, host: null, code: internal}` naming the problem and use the last valid configuration. A changed port SHALL take effect only when the hub restarts.

#### Scenario: Defaults without a file
- **WHEN** no `config.json` exists and the hub starts
- **THEN** it listens on port 7417, lists no repos and no remote hosts, and sessions receive the presets `shell` (command null), `claude` (command `claude`) and `codex` (command `codex`), in that order, and the editor command `kate`

#### Scenario: Unknown key refused
- **WHEN** `config.json` holds the key `theme` and the hub starts
- **THEN** the start fails with a line naming the file and `theme`

#### Scenario: Configured presets replace the default
- **WHEN** `config.json` lists presets `claude` (command `claude`) and `shell` (command null), in that order
- **THEN** sessions receive exactly those two presets in that order

#### Scenario: Invalid presets refused
- **WHEN** `config.json` holds an empty `presets` list, two presets named `a`, or a preset whose command is ""
- **THEN** the start fails with a line naming the file and `presets`

#### Scenario: Configured editor command
- **WHEN** `config.json` holds `editor` `code --new-window {path}`
- **THEN** sessions receive the editor command `code --new-window {path}`

#### Scenario: Invalid editor command refused
- **WHEN** `config.json` holds `editor` "", "   ", `code "{path}` or a string of 4097 characters
- **THEN** the start fails with a line naming the file and `editor`

#### Scenario: Remote hosts listed in order
- **WHEN** `config.json` lists hosts `b` and `a`, in that order
- **THEN** sessions receive `hosts` with the local host at index 0, `b` at index 1 and `a` at index 2, both remote

#### Scenario: Option-like alias refused
- **WHEN** a host's `ssh` is `-oProxyCommand=x` or contains a space
- **THEN** the start fails with a line naming the file and `ssh`

#### Scenario: Home-relative remote repo refused
- **WHEN** a host's `repos` holds `~/app`
- **THEN** the start fails with a line naming the file and `repos`

#### Scenario: Duplicate host names refused
- **WHEN** two hosts are named `box`
- **THEN** the start fails with a line naming the file and `hosts`

#### Scenario: Clashing host ports refused
- **WHEN** two hosts have `port` 7420, or a host has `port` 7417 while the top-level `port` is absent
- **THEN** the start fails with a line naming the file and `port`

#### Scenario: Edit picked up by a new session
- **WHEN** a repo or a preset is added to `config.json` by hand while a session is open, and a new session starts
- **THEN** the new session's `hosts` lists the repo, its `presets` lists the preset, and the open session's do not change

#### Scenario: Invalid edit keeps the last valid configuration
- **WHEN** `config.json` becomes invalid and a new session starts
- **THEN** that session receives an `internal` error and the repos and presets of the last valid configuration

#### Scenario: Memory limits accepted
- **WHEN** `config.json` holds `terminalMemory` `{high: "16G"}` and a preset `tests` with `memory` `{max: "24G", swapMax: "0"}`
- **THEN** the hub starts

#### Scenario: Malformed memory limits refused
- **WHEN** `config.json` holds `terminalMemory` `{max: "lots"}`, or a preset whose `memory` holds the key `min`
- **THEN** the start fails with a line naming the file and `terminalMemory` or `presets`

#### Scenario: High above max after the merge refused
- **WHEN** `config.json` holds `terminalMemory` `{high: "32G"}` and a preset `tests` with `memory` `{max: "16G"}`
- **THEN** the start fails with a line naming the file and the preset `tests`

#### Scenario: Percent and size not compared
- **WHEN** a preset's effective limits are `{high: "50%", max: "16G"}`
- **THEN** the hub starts

#### Scenario: Configured tab order
- **WHEN** `config.json` holds `tabOrder` [`origin:github.com/acme/app`, `box:/srv/api`]
- **THEN** sessions receive `tabOrder` with exactly those keys in that order

#### Scenario: No tab order by default
- **WHEN** `config.json` has no `tabOrder`
- **THEN** sessions receive `tabOrder` with an empty `order`

#### Scenario: Invalid tab order refused
- **WHEN** `config.json` holds a `tabOrder` that is not a list, lists a key twice, holds an empty key, a key that is not a string or a key of 4162 characters, or holds 1025 keys
- **THEN** the start fails with a line naming the file and `tabOrder`

#### Scenario: Unknown keys accepted in the tab order
- **WHEN** `config.json` holds `tabOrder` [`origin:example.com/gone`, `nohost:/nowhere`] and lists no such repo or host
- **THEN** the hub starts and sessions receive both keys

### Requirement: Configuration edits
A configuration edit — a repo edit, a preset edit, an editor edit, a tab order edit or a host port assignment — SHALL read the current `config.json` (an absent file read as `{}`), change only the edited value — for a repo edit the `repos` of the edited host, the top-level `repos` for the local host, otherwise those of the host entry with the session's host name; for a preset edit the top-level `presets`, starting from the default presets when the file has none; for an editor edit the top-level `editor`, which a reset removes; for a tab order edit the top-level `tabOrder`, which an empty order removes; for a port assignment the `port` of the named host entry — keeping every other value as written, and replace the file atomically with an owner-only file holding the result as JSON indented by 2 spaces. It SHALL fail with `error{code: internal}` naming the problem when the current file is invalid, no longer lists the host of a repo edit, the result would hold more than 256 repos for the host, or a preset edit is refused. If the file changed between the read and the replacement, the edit SHALL start over from the changed file, recomputing its result, at most 3 times in all, and then fail with `error{code: internal}`. Edits of every kind SHALL be applied one at a time. After a repo edit, every open session whose snapshot lists that host SHALL have the host's repos replaced by those of the edited file, `~/` expanded, and receive `hosts`; after a preset edit that changed the file, every open session SHALL receive `presets` with the edited presets; after an editor edit that changed the file, every open session SHALL have its editor command replaced by the edited one and receive `editor`; after a tab order edit that changed the file, every open session SHALL have its tab order replaced by the edited one and receive `tabOrder`; nothing else in any session's snapshot SHALL change.

#### Scenario: Other entries kept as written
- **WHEN** `config.json` lists `~/a` for the local host and a repo is added for it
- **THEN** the file still lists `~/a` unexpanded, followed by the added path, and every other key is unchanged

#### Scenario: Invalid file not overwritten
- **WHEN** `config.json` is invalid and the browser adds a repo
- **THEN** it receives `error` with code `internal` naming the problem and the file is unchanged

#### Scenario: Concurrent hand edit kept
- **WHEN** `config.json` is changed by another writer after an edit read it and before the edit replaced it
- **THEN** the edit starts over from the changed file, and the result holds both the other writer's change and the added repo

#### Scenario: Host gone from the file
- **WHEN** a session's host `box` was removed from `config.json` and that session adds a repo for `box`
- **THEN** it receives `error` with code `internal` and the file is unchanged

#### Scenario: Repo and preset edits do not lose each other
- **WHEN** a repo is added and a preset removed at the same time
- **THEN** the file holds both changes

#### Scenario: Port assignment recomputed after a concurrent edit
- **WHEN** a port assignment for host `a` read a file where the highest held port is 7420, and before it replaced the file another writer gave host `b` the `port` 7421
- **THEN** the assignment starts over and gives `a` the `port` 7422, and `b` keeps 7421

#### Scenario: Editor reset removes the key
- **WHEN** `config.json` holds `editor`, `repos` and `presets` and a session resets the editor command
- **THEN** the file no longer holds `editor`, and `repos` and `presets` are unchanged as written

#### Scenario: Tab order edit keeps other keys
- **WHEN** `config.json` holds `repos` with `~/a`, `presets` and `editor`, and a session sets a tab order
- **THEN** the file holds that `tabOrder`, and `repos`, `presets` and `editor` are unchanged as written

#### Scenario: Tab order and preset edits do not lose each other
- **WHEN** a tab order is set and a preset removed at the same time
- **THEN** the file holds both changes

## ADDED Requirements

### Requirement: Editing the tab order
`setTabOrder{req, order}` SHALL replace the tab order with `order` exactly as given, as a configuration edit. The hub SHALL NOT interpret the keys: a key naming no host, repo or origin the hub knows SHALL be stored like any other. The requester SHALL receive `done`, and only then every open session `tabOrder` with the stored order. An `order` equal to the current tab order SHALL answer `done`, leave the file unchanged and send no `tabOrder`. A failed edit SHALL answer `error{req, host: null, code: internal}` naming the problem.

#### Scenario: Tab order set
- **WHEN** `config.json` has no `tabOrder`, two sessions are open and one sends `setTabOrder` with `order` [`origin:github.com/acme/api`, `origin:github.com/acme/app`]
- **THEN** the requester receives `done`, both sessions then receive `tabOrder` with those keys in that order, and `config.json` lists them in that order under `tabOrder`

#### Scenario: Tab order replaced whole
- **WHEN** `config.json` holds `tabOrder` [`a:/x`, `b:/y`, `c:/z`] and a session sends `setTabOrder` with `order` [`c:/z`, `a:/x`]
- **THEN** `config.json` holds `tabOrder` [`c:/z`, `a:/x`], and every open session receives exactly that order

#### Scenario: Same order changes nothing
- **WHEN** a session sends `setTabOrder` with the order `config.json` already holds, or with an empty `order` while `config.json` has no `tabOrder`
- **THEN** it receives `done`, no session receives `tabOrder`, and the file is unchanged, or still absent

#### Scenario: Empty order removes the key
- **WHEN** `config.json` holds `tabOrder` and `repos`, and a session sends `setTabOrder` with an empty `order`
- **THEN** the file no longer holds `tabOrder`, `repos` is unchanged as written, and every open session receives `tabOrder` with an empty `order`

#### Scenario: Unknown keys stored
- **WHEN** a session sends `setTabOrder` with a key naming no repo of any host
- **THEN** it receives `done` and `config.json` lists that key

#### Scenario: Invalid file not overwritten by a tab order
- **WHEN** `config.json` is invalid and a session sends `setTabOrder`
- **THEN** it receives `error` with code `internal` naming the problem, no session receives `tabOrder`, and the file is unchanged

#### Scenario: New session gets the stored order
- **WHEN** a session has set a tab order and a new session then starts
- **THEN** the new session's `tabOrder` holds that order
