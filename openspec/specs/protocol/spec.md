# protocol Specification

## Purpose
The wire contract between the browser UI, the hub and every daemon: which messages exist, how they are framed on each transport, and which values are valid, so that every peer encodes and decodes identically.

## Requirements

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

### Requirement: Strict control-message decoding
A control message SHALL be one UTF-8 JSON object whose `t` names a message of the decoding direction and whose fields are exactly those of that message. Decoding SHALL reject, with a protocol error and without coercion or repair: invalid UTF-8, invalid JSON, a non-object, an unknown `t`, a message of the opposite direction, a missing field, an extra field, a value of the wrong type, and a value outside its bounds. Encoding SHALL reject any value that would not decode.

#### Scenario: Extra field rejected
- **WHEN** an `attach` message carrying an additional field `x` is decoded
- **THEN** decoding fails with a protocol error

#### Scenario: No numeric coercion
- **WHEN** a `resize` message whose `cols` is the string "80" is decoded
- **THEN** decoding fails with a protocol error

#### Scenario: Wrong direction rejected
- **WHEN** a `repoState` message is decoded as a client-to-daemon message
- **THEN** decoding fails with a protocol error

#### Scenario: Invalid UTF-8 rejected
- **WHEN** a control payload containing the byte 0xFF is decoded
- **THEN** decoding fails with a protocol error

#### Scenario: Encoder refuses invalid values
- **WHEN** a `resize` message with `cols` 0 is encoded
- **THEN** encoding fails with a protocol error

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

### Requirement: Browser-link message catalogue
Browser-to-hub messages SHALL be exactly: `hello`; `host{host, m}` where `m` is any client-to-daemon message except `hello` and `shutdown`; `addRepo{req, host, repo}`; `removeRepo{req, host, repo}`; `removeRepos{req, members}` where `members` is a list of 1–1024 distinct `{host, repo}` with `repo` a path; `discoverRepos{req, host}`; `restartDaemon{req, host}`; `reinstallDaemon{req, host}`; `openHub{req, host}`; `installHub{req, host}`; `addPreset{req, preset}`; `removePreset{req, name}` where `name` is a preset name; `movePreset{req, name, to}` where `name` is a preset name and `to` an integer from 0 to 63; `openEditor{req, host, worktree}` where `host` is a host index and `worktree` is a path; `setEditor{req, command}` where `command` is an editor command or null; `setTabOrder{req, order}` where `order` is a list of at most 1024 distinct tab keys.
Hub-to-browser messages SHALL be exactly: `hello`; `token{token}`; `host{host, m}` where `m` is any daemon-to-client message except `hello`; `hosts{hosts}`; `presets{presets}`; `editor{command}` where `command` is an editor command; `tabOrder{order}` where `order` is a list of at most 1024 distinct tab keys; `done{req}`; `error{req, host, code, message}` with `req` and `host` each nullable and `code` a hub error code; `reposDiscovered{req, host, repos}` with `repos` as in the daemon's `reposDiscovered`; `hubLogin{req, login}` with `login` a login URL as in a host entry; `hubOpened{req, url}`.
A host entry SHALL be `{idx, name, remote, status, reason, daemonVersion, instance, login, repos}` with `status` one of `connecting`, `connected`, `reconnecting`, `down`, `outdated`, `needs-login`, and `reason`, `daemonVersion`, `instance` and `login` nullable; `instance` SHALL be the `hello.instance` of the daemon the host is `connected` to or found `outdated`, and null in every other status. `login` SHALL be a string of at most 1024 characters starting with `https://login.tailscale.com/`, non-null exactly when `status` is `needs-login`; decoding SHALL reject any other `login`. A preset SHALL be `{name, command, memory}` with `command` nullable and `memory` optional memory limits. A `hubOpened` `url` SHALL be `http://127.0.0.1:<port>/#` with `<port>` from 1024 to 65535 without leading zeros, followed by a remote page fragment; decoding SHALL reject any other `url`.

#### Scenario: Envelope cannot carry a handshake message
- **WHEN** a browser `host` envelope whose `m` is a `hello` or a `shutdown` is decoded
- **THEN** decoding fails with a protocol error

#### Scenario: Every browser-link message round-trips
- **WHEN** a valid instance of each browser-link message is encoded and decoded
- **THEN** each decoded value equals its original

#### Scenario: Host entry without instance rejected
- **WHEN** a `hosts` message whose entry lacks `instance` is decoded
- **THEN** decoding fails with a protocol error

#### Scenario: Host entry without reason rejected
- **WHEN** a `hosts` message whose entry lacks `reason` is decoded
- **THEN** decoding fails with a protocol error

#### Scenario: Outdated host carries its instance
- **WHEN** a `hosts` entry with `status` "outdated" and a non-null `instance` is decoded
- **THEN** decoding succeeds and yields that instance

#### Scenario: Token message only from the hub
- **WHEN** a `token` message is decoded as a browser-to-hub message
- **THEN** decoding fails with a protocol error

#### Scenario: Preset edits only from the browser
- **WHEN** a `removePreset` message is decoded as a hub-to-browser message, or an `addPreset` as a client-to-daemon message
- **THEN** decoding fails with a protocol error

#### Scenario: Invalid preset edit rejected
- **WHEN** an `addPreset` whose preset has a blank name or an empty command, or a `removePreset` with an empty name, is decoded
- **THEN** decoding fails with a protocol error

#### Scenario: Preset position bounded
- **WHEN** a `movePreset` with `to` −1, 64 or 0.5 is decoded
- **THEN** decoding fails with a protocol error

#### Scenario: Needs-login host carries its login URL
- **WHEN** a `hosts` entry with `status` "needs-login" and `login` "https://login.tailscale.com/a/abc123" is decoded
- **THEN** decoding succeeds and yields that URL

#### Scenario: Login URL outside Tailscale rejected
- **WHEN** a `hosts` entry with `status` "needs-login" whose `login` is "http://login.tailscale.com/a/x", "https://login.tailscale.com.evil/a/x", "javascript:alert(1)" or 1025 characters long is decoded
- **THEN** decoding fails with a protocol error

#### Scenario: Login present exactly while needs-login
- **WHEN** a `hosts` entry with `status` "needs-login" and a null `login`, or with `status` "connecting" and a non-null `login`, is decoded
- **THEN** decoding fails with a protocol error

#### Scenario: Hub opening messages only in their direction
- **WHEN** an `openHub` is decoded as a hub-to-browser message, or a `hubOpened` as a browser-to-hub message
- **THEN** decoding fails with a protocol error

#### Scenario: Opened URL must be a loopback page
- **WHEN** a `hubOpened` whose `url` is "http://evil.example:7418/#code=…", "https://127.0.0.1:7418/#…", "http://127.0.0.1:80/#…", "http://127.0.0.1:7418/x#…" or "javascript:alert(1)" is decoded
- **THEN** decoding fails with a protocol error

#### Scenario: Hub login URL outside Tailscale rejected
- **WHEN** a `hubLogin` whose `login` is "https://login.tailscale.com.evil/a/x" is decoded
- **THEN** decoding fails with a protocol error

#### Scenario: Preset carries memory limits
- **WHEN** a `presets` message whose preset has `memory` `{high: "8G", max: "50%"}` is encoded and decoded
- **THEN** the decoded value equals the original

#### Scenario: Preset without memory limits
- **WHEN** a `presets` message whose preset has no `memory` is decoded
- **THEN** decoding succeeds and the preset has no `memory`

#### Scenario: Editor messages only in their direction
- **WHEN** an `editor` is decoded as a browser-to-hub message, or an `openEditor` or `setEditor` as a hub-to-browser or client-to-daemon message
- **THEN** decoding fails with a protocol error

#### Scenario: Editor reset carries null
- **WHEN** a `setEditor` with `command` null is decoded
- **THEN** decoding succeeds and yields `command` null

#### Scenario: Open request needs an absolute path
- **WHEN** an `openEditor` whose `worktree` is "repo/a" is decoded
- **THEN** decoding fails with a protocol error

#### Scenario: Open request names its host
- **WHEN** an `openEditor` with `host` 1 and `worktree` "/srv/app" is encoded and decoded, and an `openEditor` without `host` is decoded
- **THEN** the first decoded value equals its original and the second decoding fails with a protocol error

#### Scenario: Group removal names distinct members
- **WHEN** a `removeRepos` with `members` [`{host: 0, repo: "/r/app"}`, `{host: 1, repo: "/srv/app"}`] is encoded and decoded
- **THEN** the decoded value equals the original

#### Scenario: Group removal bounded and distinct
- **WHEN** a `removeRepos` whose `members` is empty, lists `{host: 0, repo: "/r/app"}` twice, holds 1025 members, or has a relative `repo`, is decoded
- **THEN** decoding fails with a protocol error

#### Scenario: Group removal only from the browser
- **WHEN** a `removeRepos` is decoded as a hub-to-browser or client-to-daemon message
- **THEN** decoding fails with a protocol error

#### Scenario: Tab order round-trips
- **WHEN** a `setTabOrder` and a `tabOrder`, each with `order` [`origin:github.com/acme/app`, `box:/srv/api`], and each again with an empty `order`, are encoded and decoded
- **THEN** each decoded value equals its original

#### Scenario: Tab order bounded and distinct
- **WHEN** a `setTabOrder` or a `tabOrder` whose `order` holds 1025 keys, lists `origin:github.com/acme/app` twice, or holds an empty key or a key of 4162 characters, is decoded
- **THEN** decoding fails with a protocol error

#### Scenario: Tab order messages only in their direction
- **WHEN** a `setTabOrder` is decoded as a hub-to-browser or client-to-daemon message, or a `tabOrder` as a browser-to-hub message
- **THEN** decoding fails with a protocol error

### Requirement: Request correlation
Every message that asks a peer to act and can fail SHALL carry `req`, an integer from 1 to 2^32−1, and its outcome SHALL be correlated by that `req`: `termCreated` for `createTerm`, `reposDiscovered` for `discoverRepos`, `worktreeAtRisk` or `done` for `removeWorktree`, `done` for every other request, `error` for any failed request. A `termCreated` or `error` with `req` null SHALL correlate with no request. `resize`, `ack`, `setVisible`, input frames, `hello` and `shutdown` SHALL carry no `req`.

#### Scenario: Request without req rejected
- **WHEN** a `closeTerm` message without `req` is decoded
- **THEN** decoding fails with a protocol error

#### Scenario: Fire-and-forget with req rejected
- **WHEN** an `ack` message carrying `req` is decoded
- **THEN** decoding fails with a protocol error

#### Scenario: Uncorrelated error allowed
- **WHEN** a daemon `error` with `req` null is decoded
- **THEN** decoding succeeds

#### Scenario: Risk report needs its request
- **WHEN** a `worktreeAtRisk` without `req` is decoded
- **THEN** decoding fails with a protocol error

### Requirement: Value limits
Decoding and encoding SHALL enforce: paths are absolute, at most 4096 characters, without NUL; discovery roots are absolute paths, `~`, or `~/` followed by at least one character, at most 4096 characters, without NUL; terminal ids are integers from 1 to 2^32−1; offsets are integers from 0 to 2^53−1; `cols` and `rows` are integers from 1 to 1000; host indices are integers from 0 to 65535; `depth` is 1–6; `head` is null or 40 or 64 lowercase hex digits; host names and tab ids are 1–64 characters; preset names are 1–64 characters with at least one non-whitespace character; `branch` is null or at most 4096 characters; a `createTerm`'s `command` is null or at most 8192 characters, so a preset's command with added arguments fits; a preset's `command` is null or 1–4096 characters; an editor command is 1–4096 characters forming a valid editor command; `signal` is null or at most 32 characters; a memory size is a positive integer of at most 16 digits without a leading zero, optionally followed by `K`, `M`, `G` or `T`, or an integer from 1 to 100 followed by `%`, and a `swapMax` may also be `0`; `version` is 1–64 characters; tokens and one-time codes are exactly 64 lowercase hex digits; error messages and host reasons are at most 1024 characters; a normalized origin is 1–4096 characters without whitespace or control characters; a tab key is 1–4161 characters; daemon error codes are one of `bad-message`, `unknown-host`, `unknown-term`, `unknown-worktree`, `not-watched`, `busy`, `spawn-failed`, `version-mismatch`, `not-a-repo`, `host-unavailable`, `internal`; hub error codes, used only by the hub-to-browser `error`, are the daemon error codes and `hub-outdated`, `hub-failed`, `editor-missing`, `editor-failed` and `not-a-worktree`. Collections SHALL hold at most: 1024 worktrees, terminals, checked paths or layout entries per message; 32 discovery roots (at least 1); 4096 discovered repos; 4096 visible terminal ids; 64 hosts; 256 repos per host; 64 presets; 1024 tab keys.

#### Scenario: Relative path rejected
- **WHEN** a `watchRepo` whose `repo` is "repo/a" is decoded
- **THEN** decoding fails with a protocol error

#### Scenario: Home-relative discovery roots accepted
- **WHEN** a `discoverRepos` whose `roots` are "~" and "~/GitHub" is decoded
- **THEN** decoding succeeds and yields both roots unchanged

#### Scenario: Other relative discovery roots rejected
- **WHEN** a `discoverRepos` whose `roots` hold "GitHub", "~user/x" or "~/" is decoded
- **THEN** decoding fails with a protocol error

#### Scenario: Home-relative repo rejected
- **WHEN** a `watchRepo` or `addRepo` whose `repo` is "~/x" is decoded
- **THEN** decoding fails with a protocol error

#### Scenario: Overlong host reason rejected
- **WHEN** a `hosts` entry whose `reason` has 1025 characters is decoded
- **THEN** decoding fails with a protocol error

#### Scenario: Collection over limit rejected
- **WHEN** a `worktreesChanged` with 1025 worktrees is decoded
- **THEN** decoding fails with a protocol error

#### Scenario: Not-a-repo error code accepted
- **WHEN** an `error` whose `code` is "not-a-repo" is decoded
- **THEN** decoding succeeds

#### Scenario: Host-unavailable error code accepted
- **WHEN** a hub `error` whose `code` is "host-unavailable" is decoded
- **THEN** decoding succeeds

#### Scenario: Hub error codes only from the hub
- **WHEN** a hub `error` whose `code` is "hub-outdated", "hub-failed", "editor-missing" or "editor-failed" is decoded, and a daemon `error` with any of those codes is decoded
- **THEN** the hub error decodes, and the daemon error fails with a protocol error

#### Scenario: Malformed token rejected
- **WHEN** a `token` message whose `token` has 63 hex digits, or contains an uppercase digit, is decoded
- **THEN** decoding fails with a protocol error

#### Scenario: Unknown error code rejected
- **WHEN** an `error` whose `code` is "oops" is decoded
- **THEN** decoding fails with a protocol error

#### Scenario: Blank preset name rejected
- **WHEN** a `presets` message with a preset named "   " is decoded
- **THEN** decoding fails with a protocol error

#### Scenario: Empty preset command rejected
- **WHEN** a `presets` message with a preset whose `command` is "" is decoded
- **THEN** decoding fails with a protocol error

#### Scenario: Memory sizes accepted
- **WHEN** memory limits `{high: "512M", max: "100%", swapMax: "0"}` and `{max: "17179869184"}` are decoded
- **THEN** decoding succeeds

#### Scenario: Malformed memory sizes rejected
- **WHEN** memory limits whose `max` is "0", "1.5G", "64m", "64MB", "101%", "0%" or "064M" are decoded
- **THEN** decoding fails with a protocol error

#### Scenario: Invalid editor commands rejected
- **WHEN** an `editor` message whose `command` is "", "   ", `code "{path}`, `code \` or 4097 characters long is decoded
- **THEN** decoding fails with a protocol error

#### Scenario: Origin bounded and without whitespace
- **WHEN** a `repoState` whose `origin` is empty, holds a space or a newline, or has 4097 characters is decoded
- **THEN** decoding fails with a protocol error

#### Scenario: Not-a-worktree is a hub code only
- **WHEN** a hub `error` with code "not-a-worktree" is decoded, and a daemon `error` with that code is decoded
- **THEN** the hub error decodes and the daemon error fails with a protocol error

#### Scenario: Longest tab key accepted
- **WHEN** a `tabOrder` whose `order` holds one key of 4161 characters is decoded
- **THEN** decoding succeeds

#### Scenario: Command beyond a preset's limit accepted
- **WHEN** a `createTerm` whose `command` is a 4096-character preset command followed by " --continue" is decoded, and one whose `command` is 8193 characters long is decoded
- **THEN** the first decoding succeeds and the second fails with a protocol error

### Requirement: Layout validity
A layout SHALL be `{tabs, active}` with at most 64 tabs, each `{id, root}` with an optional `name` of 1–64 characters containing at least one non-whitespace character. A pane SHALL be either `{term}` or `{split, ratio, a, b}` with `split` one of `right` or `down` and `ratio` from 0.05 to 0.95. Pane nesting SHALL be at most 16 levels deep, a lone terminal pane counting as one level, a tab SHALL hold at most 8 terminal panes, each terminal id SHALL appear at most once in a layout, tab ids SHALL be unique, and `active` SHALL index an existing tab, or be 0 when there are no tabs.

#### Scenario: Duplicate terminal rejected
- **WHEN** a layout whose split has the same `term` in both children is decoded
- **THEN** decoding fails with a protocol error

#### Scenario: Depth limit enforced
- **WHEN** a layout nested 17 levels deep is decoded
- **THEN** decoding fails with a protocol error

#### Scenario: Pane limit enforced
- **WHEN** a layout whose tab holds 9 terminal panes is decoded
- **THEN** decoding fails with a protocol error

#### Scenario: Eight panes accepted
- **WHEN** a layout whose tab holds 8 terminal panes is decoded
- **THEN** decoding succeeds

#### Scenario: Active index out of range
- **WHEN** a layout with 2 tabs and `active` 2 is decoded
- **THEN** decoding fails with a protocol error

#### Scenario: Empty layout accepted
- **WHEN** a layout with no tabs and `active` 0 is decoded
- **THEN** decoding succeeds

#### Scenario: Named tab accepted
- **WHEN** a layout whose tab has `name` "build" is decoded
- **THEN** decoding succeeds and the tab keeps its name

#### Scenario: Blank tab name rejected
- **WHEN** a layout whose tab has `name` "" or "   " is decoded
- **THEN** decoding fails with a protocol error

#### Scenario: Overlong tab name rejected
- **WHEN** a layout whose tab has a `name` of 65 characters is decoded
- **THEN** decoding fails with a protocol error

### Requirement: Stream framing
On a byte stream (unix socket, SSH stdio) every frame SHALL be a 4-byte big-endian payload length, a 1-byte kind, and the payload. Kinds SHALL be 0 control (UTF-8 JSON), 1 output, 2 snapshot, 3 input. The payload SHALL be at most `MAX_FRAME` bytes. A stream decoder SHALL yield exactly the sent frames, in order, for any split of the stream into chunks. It SHALL fail on a length above `MAX_FRAME`, an unknown kind, or a partial frame at end of stream, and SHALL stay failed once it has failed.

#### Scenario: Arbitrary chunking
- **WHEN** three frames are fed to the decoder one byte at a time, and again as one chunk
- **THEN** both runs yield the same three frames in order

#### Scenario: Oversize frame
- **WHEN** a header announcing `MAX_FRAME` + 1 bytes is fed
- **THEN** the decoder fails with a protocol error before the payload arrives

#### Scenario: Truncated at end of stream
- **WHEN** the stream ends after half of a frame's payload
- **THEN** ending the decoder fails with a protocol error

#### Scenario: Failed decoder stays failed
- **WHEN** a decoder that has failed is fed a valid frame
- **THEN** it fails again and yields no frame

### Requirement: Data frames
On a stream, an output or snapshot payload SHALL be a 4-byte terminal id, an 8-byte big-endian offset and the bytes; an input payload SHALL be a 4-byte terminal id and the bytes. On a WebSocket, control messages SHALL be text messages and data frames binary messages of a 1-byte kind, a 2-byte host index, a 4-byte terminal id, for output and snapshot an 8-byte offset, and the bytes. An output frame's offset SHALL be the terminal output position of its first byte; a snapshot's offset SHALL be the output position it reflects, at which the next output frame begins; `ack.offset` SHALL be the position up to which output was consumed (exclusive). Offsets above 2^53−1 SHALL be rejected. Input bytes SHALL be at most `MAX_INPUT` per frame. All multi-byte integers SHALL be big-endian.

#### Scenario: Output frame round-trips on both transports
- **WHEN** an output frame for terminal 7 at offset 2^40 with 3 bytes is encoded and decoded for a stream and, with host 2, for a WebSocket
- **THEN** both decode to terminal 7, offset 2^40 and the same bytes, and the WebSocket frame also yields host 2

#### Scenario: Unsafe offset rejected
- **WHEN** a data frame whose offset is 2^53 is decoded
- **THEN** decoding fails with a protocol error

#### Scenario: Oversized input refused
- **WHEN** an input frame with `MAX_INPUT` + 1 bytes is encoded
- **THEN** encoding fails with a protocol error

#### Scenario: Terminal id zero rejected
- **WHEN** a data frame with terminal id 0 is decoded
- **THEN** decoding fails with a protocol error

### Requirement: Shared constants
The protocol SHALL export: `DAEMON_PROTOCOL_VERSION` = 16; `BROWSER_PROTOCOL_VERSION` = 21; `MAX_FRAME` = 16 MiB; `MAX_INPUT` = 64 KiB; `FLOW_HIGH` = 512 KiB; `FLOW_LOW` = 128 KiB; `ACK_EVERY` = 64 KiB; `LAG_EVICT_MS` = 2000.

#### Scenario: Constants hold their values
- **WHEN** the exported constants are read
- **THEN** each equals the value stated above

### Requirement: Hub code response
The protocol SHALL define the hub's one-time code response as the JSON object `{code}`, `code` being a one-time code, decoded strictly like a control message.

#### Scenario: Code response round-trips
- **WHEN** a code response with a valid code is encoded and decoded
- **THEN** the decoded value equals the original

#### Scenario: Extra field rejected
- **WHEN** a code response carrying an additional field `token` is decoded
- **THEN** decoding fails with a protocol error

### Requirement: Print-code line
The protocol SHALL define the print-code line as the JSON object `{port, code}` — `port` an integer from 1024 to 65535, `code` a one-time code — followed by one newline, decoded strictly like a control message from text that SHALL hold nothing else but optional trailing whitespace.

#### Scenario: Print-code line round-trips
- **WHEN** a print-code line with `port` 7417 and a valid code is encoded and decoded
- **THEN** the decoded value equals the original and the encoded text ends with exactly one newline

#### Scenario: Extra field or text rejected
- **WHEN** a print-code line carrying an additional field `token`, or preceded by a line `motd`, is decoded
- **THEN** decoding fails with a protocol error

#### Scenario: Port out of range rejected
- **WHEN** a print-code line with `port` 80 or 7417.5 is decoded
- **THEN** decoding fails with a protocol error

### Requirement: Page fragments
The protocol SHALL define two page fragments, each the text after `#` in a page URL, written as `application/x-www-form-urlencoded` parameters with no parameter repeated and no other parameter. A home fragment SHALL hold `code` (a one-time code), `hub` (a host name of 1–64 characters from `[A-Za-z0-9._-]`), or both. A remote fragment SHALL hold all of `code`, `host` (a host name), `home` (an integer port from 1024 to 65535 without leading zeros) and `hubs` (1 to 63 distinct host names joined by `,`, one of which is `host`). Decoding SHALL reject any other text.

#### Scenario: Home fragment forms
- **WHEN** `code=<64 hex>`, `hub=box` and `code=<64 hex>&hub=box` are decoded as home fragments
- **THEN** each decodes to the given values

#### Scenario: Remote fragment decoded
- **WHEN** `code=<64 hex>&host=box&home=7417&hubs=box,gpu` is decoded as a remote fragment
- **THEN** it yields that code, host `box`, home 7417 and hubs `box` and `gpu` in that order

#### Scenario: Malformed fragments rejected
- **WHEN** a home fragment `hub=a b`, `hub=box&hub=gpu` or `code=x`, or a remote fragment lacking `home`, with `home=0080`, with `hubs=gpu` while `host=box`, or with an extra parameter `token`, is decoded
- **THEN** decoding fails with a protocol error

### Requirement: Editor command syntax
An editor command SHALL be split into words as follows: unquoted whitespace separates words; text between single quotes is taken literally; between double quotes, `\"` and `\\` stand for `"` and `\` and every other character is taken literally; outside quotes, a backslash takes the next character literally; quoted and unquoted text that touch form one word, and `''` or `""` alone forms an empty word. A command with an unclosed quote, a trailing backslash outside quotes, or no word SHALL be invalid. The arguments a command yields for a path SHALL be its words with every `{path}` in them replaced by the path, or, when no word holds `{path}`, its words followed by the path; the path SHALL never be split, quoted or expanded. The first argument SHALL name the program.

#### Scenario: Quoted words
- **WHEN** the command `my-ed --title 'a b' "c \"d\"" e\ f` yields arguments for `/w`
- **THEN** the arguments are `my-ed`, `--title`, `a b`, `c "d"`, `e f` and `/w`

#### Scenario: Placeholder inside a word
- **WHEN** the command `code --folder-uri=file://{path} {path}` yields arguments for `/w x`
- **THEN** the arguments are `code`, `--folder-uri=file:///w x` and `/w x`

#### Scenario: Path is never expanded
- **WHEN** the command `kate` yields arguments for `/w/$HOME/~/{path}`
- **THEN** the arguments are `kate` and `/w/$HOME/~/{path}`

#### Scenario: Invalid commands
- **WHEN** the command is `code "{path}`, `code 'x`, `code \` or `   `
- **THEN** it is invalid
