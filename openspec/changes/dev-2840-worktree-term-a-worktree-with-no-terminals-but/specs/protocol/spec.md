## MODIFIED Requirements

### Requirement: Protocol version and frozen handshake messages
The protocol SHALL define two integer versions: `DAEMON_PROTOCOL_VERSION`, equal to 16, for the daemon link (client ↔ daemon), and `BROWSER_PROTOCOL_VERSION`, equal to 21, for the browser link (browser ↔ hub). A change to the messages of one link SHALL raise that link's version; a change to the shared constants SHALL raise both. The `hello` message SHALL be `{t: "hello", protocol, version, instance}` where `protocol` is an integer ≥ 1 carrying the sender's version of the link it is sent on, `version` is a string of 1–64 characters, and `instance` is a string of 1–64 characters from `[A-Za-z0-9_-]`. The `shutdown` message SHALL be `{t: "shutdown"}`. The shapes of `hello` and `shutdown` and the stream frame header SHALL be identical in every version of either link, so that peers of different versions can always exchange them. The print-code line and the page fragments, exchanged between `wtd` installations of any versions, SHALL likewise never change shape.

#### Scenario: Hello round-trips
- **WHEN** a `hello` with `protocol` 1, `version` "0.1.0" and `instance` "a1B2_c3" is encoded and decoded
- **THEN** the decoded value equals the original

#### Scenario: Hello from another protocol version is still decodable
- **WHEN** a `hello` carrying `protocol` 99 is decoded
- **THEN** decoding succeeds and yields `protocol` 99

#### Scenario: Invalid instance rejected
- **WHEN** a `hello` whose `instance` contains a space is decoded
- **THEN** decoding fails with a protocol error

#### Scenario: Browser-link change leaves the daemon version
- **WHEN** a message is added to the browser-to-hub catalogue and only `BROWSER_PROTOCOL_VERSION` is raised
- **THEN** the wire golden check passes, and it fails if a daemon-link schema changed as well

#### Scenario: Shared constant needs both versions
- **WHEN** `MAX_FRAME` changes and only one of the two versions is raised
- **THEN** the wire golden check fails

#### Scenario: Frozen print-code and fragment shapes
- **WHEN** the print-code line or a page fragment schema accepts or rejects a sample differently from the frozen golden
- **THEN** the frozen golden check fails

### Requirement: Daemon-link message catalogue
Client-to-daemon messages SHALL be exactly: `hello`; `shutdown`; `watchRepo{req, repo}`; `unwatchRepo{req, repo}`; `discoverRepos{req, roots, depth}`; `createTerm{req, worktree, preset, command, cols, rows, memory}`; `attach{req, termId}`; `detach{req, termId}`; `resize{termId, cols, rows}`; `closeTerm{req, termId}`; `ack{termId, offset}`; `setVisible{termIds}`; `setChecked{req, worktree, checked}`; `setLayout{req, worktree, layout}`; `removeWorktree{req, worktree, force}` with `force` a boolean.
Daemon-to-client messages SHALL be exactly: `hello`; `done{req}`; `error{req, code, message}`; `repoState{repo, origin, worktrees, terminals, checked, layouts}`; `worktreesChanged{repo, worktrees}`; `termCreated{req, term}` with `req` a request id or null; `termExited{termId, code, signal, oom}`; `termClosed{termId}`; `detached{termId, reason}`; `activity{termId, unseen, state}`; `checkedChanged{worktree, checked}`; `layoutChanged{worktree, layout}`; `reposDiscovered{req, repos}` where `repos` is a list of `{path, origin}` with distinct `path`s; `worktreeAtRisk{req, worktree, bases, ahead, fetchFailed, changes, running}` where `bases` is a list of at most 4 distinct strings of 1–4096 characters, `ahead` is null or an integer from 0 to 2^32−1 and is null exactly when `bases` is empty, `fetchFailed` is a list of at most 2 `{ref, reason}` with distinct `ref`s, each `ref` of 1–4096 characters and `reason` at most 1024 characters, `changes` is an integer from 0 to 2^32−1 and `running` is at most 1024 terminal ids; `prStatus{repo, prs}` where `prs` is a list of at most 1024 PR statuses with distinct `branch`es; `changeStatus{repo, changes, openspec}` where `changes` is a list of at most 1024 change statuses with distinct `worktree`s and `openspec` is a boolean; `claudeSessions{repo, sessions}` where `sessions` is a list of at most 1024 Claude sessions with distinct `worktree`s.
A PR status SHALL be `{branch, number, url, state, checks, conflicts, review}` where `branch` is a string of 1–4096 characters, `number` is an integer from 1 to 2^32−1, `url` is an `https:` URL of at most 2048 characters, `state` is one of `open`, `draft`, `merged`, `closed`, `checks` is one of `passing`, `failing`, `pending`, `none`, `conflicts` is a boolean, and `review` is null or one of `approved`, `changes-requested`, `review-required`.
A change status SHALL be `{worktree, id, state, tasks}` where `worktree` is a path, `id` is 1–255 characters matching `^[a-z0-9]+(-[a-z0-9]+)*$`, `state` is one of `active`, `uncommitted`, `unpushed`, `archived`, `conflict`, and `tasks` is `{done, total}`, two integers from 0 to 2^32−1 with `done` at most `total`, exactly when `state` is `active`, else null.
A Claude session SHALL be `{worktree, last}` where `worktree` is a path and `last` is an integer from 0 to 2^53−1 that is a multiple of 60000 (a time in milliseconds since the epoch, truncated to the minute).
A worktree SHALL be `{path, head, branch, detached, locked, prunable, bare, main}`; every `origin` SHALL be null or a normalized origin; a terminal SHALL be `{termId, worktree, preset, cols, rows, exit, unseen, state}` where `exit` is null or `{code, signal, oom}`; `state` SHALL be one of `working`, `idle`, `input`; a `layouts` entry SHALL be `{worktree, layout}`; `reason` SHALL be `"lagging"`; `detached`, `locked`, `prunable`, `bare`, `main`, `checked`, `unseen`, `oom` and a host entry's `remote` SHALL be booleans; `code` SHALL be an integer; `error.req` SHALL be a request id or null; `memory` SHALL be memory limits: an object with optional keys `high`, `max` and `swapMax`, each a memory size, and no other key.

#### Scenario: Broadcast termCreated carries a null req
- **WHEN** a `termCreated` with `req` null is decoded as a daemon-to-client message
- **THEN** decoding succeeds and yields `req` null

#### Scenario: Every daemon-link message round-trips
- **WHEN** a valid instance of each daemon-link message is encoded and decoded
- **THEN** each decoded value equals its original

#### Scenario: Detached carries a known reason
- **WHEN** a `detached` message with `reason` "closed" is decoded
- **THEN** decoding fails with a protocol error

#### Scenario: Activity carries an attention state
- **WHEN** an `activity` with `state` "input" is decoded
- **THEN** decoding succeeds and yields `state` "input"

#### Scenario: Bell flag no longer accepted
- **WHEN** an `activity` carrying `bell` instead of `state`, or a terminal entry carrying `bell`, is decoded
- **THEN** decoding fails with a protocol error

#### Scenario: Unknown attention state rejected
- **WHEN** an `activity` with `state` "busy" is decoded
- **THEN** decoding fails with a protocol error

#### Scenario: Worktree removal needs force
- **WHEN** a `removeWorktree` without `force` is decoded
- **THEN** decoding fails with a protocol error

#### Scenario: Worktree risks are counts
- **WHEN** a `worktreeAtRisk` with `ahead` −1 or `changes` 0.5 is decoded
- **THEN** decoding fails with a protocol error

#### Scenario: Commit count present exactly with a base
- **WHEN** a `worktreeAtRisk` with `ahead` null and `bases` ["main"], or with `ahead` 0 and `bases` empty, is encoded or decoded
- **THEN** it fails with a protocol error

#### Scenario: Four bases round-trip
- **WHEN** a `worktreeAtRisk` with `bases` ["feature-x", "origin/feature-x", "main", "origin/main"] and `ahead` 3 is encoded and decoded
- **THEN** the decoded value equals the original

#### Scenario: Failed fetch carries its ref and reason
- **WHEN** a `worktreeAtRisk` with `fetchFailed` [`{ref: "origin/feature-x", reason: "fatal: couldn't find remote ref feature-x"}`, `{ref: "origin/main", reason: "ssh: connect to host github.com port 22: No route to host"}`] is encoded and decoded
- **THEN** the decoded value equals the original

#### Scenario: Worktree risks are bounded and complete
- **WHEN** a `worktreeAtRisk` without `bases` or `fetchFailed`, with 5 bases or 3 fetch failures, with an empty base or `ref`, or whose base or `fetchFailed.ref` exceeds 4096 characters, or whose `fetchFailed.reason` exceeds 1024 characters, is encoded or decoded
- **THEN** it fails with a protocol error

#### Scenario: Duplicates rejected
- **WHEN** a `worktreeAtRisk` whose `bases` lists "main" twice, or whose `fetchFailed` has two entries with `ref` "origin/main", is encoded or decoded
- **THEN** it fails with a protocol error

#### Scenario: Old risk shape rejected
- **WHEN** a `worktreeAtRisk` carrying `local` and `remote` instead of `bases`, carrying `base`, or with `fetchFailed` null or a single `{ref, reason}` object, is decoded
- **THEN** decoding fails with a protocol error

#### Scenario: Out-of-memory flag required
- **WHEN** a `termExited` without `oom`, or a terminal entry whose `exit` lacks `oom`, is decoded
- **THEN** decoding fails with a protocol error

#### Scenario: Memory limits carried by createTerm
- **WHEN** a `createTerm` with `memory` `{max: "64M", swapMax: "0"}` is encoded and decoded, and one with `memory` `{}`
- **THEN** each decoded value equals its original

#### Scenario: Memory limits required and closed
- **WHEN** a `createTerm` without `memory`, or with `memory` `{min: "1G"}`, is decoded
- **THEN** decoding fails with a protocol error

#### Scenario: PR status round-trips
- **WHEN** a `prStatus` with `prs` [`{branch: "feature/x", number: 123, url: "https://github.com/acme/app/pull/123", state: "open", checks: "failing", conflicts: false, review: "changes-requested"}`, `{branch: "fix/y", number: 7, url: "https://github.example.com/acme/app/pull/7", state: "merged", checks: "none", conflicts: false, review: null}`] is encoded and decoded, and one with `prs` empty
- **THEN** each decoded value equals its original

#### Scenario: PR status values are closed sets
- **WHEN** a PR status with `state` "OPEN", `checks` "success", `review` "commented", `number` 0, or without `conflicts` is decoded
- **THEN** decoding fails with a protocol error

#### Scenario: PR URL is https and bounded
- **WHEN** a PR status whose `url` is "http://github.com/acme/app/pull/1", "javascript:alert(1)", "/acme/app/pull/1" or an `https:` URL of 2049 characters is decoded
- **THEN** decoding fails with a protocol error

#### Scenario: PR branches are distinct and bounded
- **WHEN** a `prStatus` whose `prs` has two entries with `branch` "main", an entry with an empty `branch`, or 1025 entries is encoded or decoded
- **THEN** it fails with a protocol error

#### Scenario: Repo state carries its origin
- **WHEN** a `repoState` with `origin` "github.com/acme/app", and one with `origin` null, is encoded and decoded
- **THEN** each decoded value equals its original

#### Scenario: Origin required in repo state
- **WHEN** a `repoState` without `origin` is decoded
- **THEN** decoding fails with a protocol error

#### Scenario: Discovered repos carry origins
- **WHEN** a `reposDiscovered` with `repos` [`{path: "/r/a", origin: "github.com/acme/a"}`, `{path: "/r/b", origin: null}`] is encoded and decoded
- **THEN** the decoded value equals the original

#### Scenario: Discovered repos as bare paths rejected
- **WHEN** a `reposDiscovered` whose `repos` is ["/r/a"], or lists `path` "/r/a" twice, is decoded
- **THEN** decoding fails with a protocol error

#### Scenario: Change status round-trips
- **WHEN** a `changeStatus` with `changes` [`{worktree: "/r/a", id: "dev-1-foo", state: "active", tasks: {done: 7, total: 9}}`, `{worktree: "/r/b", id: "dev-2-bar", state: "unpushed", tasks: null}`] and `openspec` true is encoded and decoded, and one with `changes` empty and `openspec` false, and one with `changes` empty and `openspec` true
- **THEN** each decoded value equals its original

#### Scenario: Change status values are closed sets
- **WHEN** a change status with `state` "done", an `id` "Dev-1" or "dev--1" or of 256 characters, or a relative `worktree` is decoded
- **THEN** decoding fails with a protocol error

#### Scenario: Tasks present exactly when active
- **WHEN** a change status with `state` "active" and `tasks` null, `state` "archived" and `tasks` {done: 0, total: 0}, or `tasks` {done: 3, total: 2} is encoded or decoded
- **THEN** it fails with a protocol error

#### Scenario: Change worktrees are distinct and bounded
- **WHEN** a `changeStatus` whose `changes` has two entries with `worktree` "/r/a", or 1025 entries, is encoded or decoded
- **THEN** it fails with a protocol error

#### Scenario: OpenSpec flag is a required boolean
- **WHEN** a `changeStatus` without `openspec`, or with `openspec` null or "true", is encoded or decoded
- **THEN** it fails with a protocol error

#### Scenario: Claude sessions round-trip
- **WHEN** a `claudeSessions` with `sessions` [`{worktree: "/r/a", last: 1798369740000}`, `{worktree: "/r/b", last: 0}`] is encoded and decoded, and one with `sessions` empty
- **THEN** each decoded value equals its original

#### Scenario: Session time is a whole minute
- **WHEN** a `claudeSessions` whose entry has `last` 1798369740001, -60000, 1.5, 2^53 or "1798369740000" is encoded or decoded
- **THEN** it fails with a protocol error

#### Scenario: Session worktrees are distinct and bounded
- **WHEN** a `claudeSessions` whose `sessions` has two entries with `worktree` "/r/a", an entry with a relative `worktree`, or 1025 entries is encoded or decoded
- **THEN** it fails with a protocol error

#### Scenario: Session entry is closed
- **WHEN** a `claudeSessions` whose entry lacks `last` or carries an extra field is decoded
- **THEN** decoding fails with a protocol error

### Requirement: Shared constants
The protocol SHALL export: `DAEMON_PROTOCOL_VERSION` = 16; `BROWSER_PROTOCOL_VERSION` = 21; `MAX_FRAME` = 16 MiB; `MAX_INPUT` = 64 KiB; `FLOW_HIGH` = 512 KiB; `FLOW_LOW` = 128 KiB; `ACK_EVERY` = 64 KiB; `LAG_EVICT_MS` = 2000.

#### Scenario: Constants hold their values
- **WHEN** the exported constants are read
- **THEN** each equals the value stated above
