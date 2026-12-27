## ADDED Requirements

### Requirement: Claude session status
The daemon SHALL report for each watched repo which of its worktrees have a Claude Code session that `claude --continue` can resume, derived only from its host's Claude config dir. The config dir SHALL be the daemon's `CLAUDE_CONFIG_DIR` when it is set to an absolute path, and `<home>/.claude` when it is unset or empty; when it is set to a relative path the daemon SHALL log that once on standard error and report no worktree as having a session. A path's project directory SHALL be `<config dir>/projects/<name>`, `<name>` being the path with every UTF-16 code unit outside `[A-Za-z0-9]` replaced by `-`, and, when that is longer than 200 characters, its first 200 characters followed by `-` and the base-36 digits of the absolute value of the 32-bit hash `h = (h·31 + c) mod 2^32` (as a signed integer, from 0, over the path's code units). A worktree's project directories SHALL be those of its listed path and, when it differs, of its real path. A **session log** SHALL be a regular file whose name ends in `.jsonl` directly in one of them, holding within its first 1 MiB a line that parses as a JSON object whose `type` is `"user"` or `"assistant"`; files in subdirectories SHALL NOT count. A worktree SHALL have an entry exactly when it is listed, is neither bare nor prunable, and has at least one session log, its `last` being the greatest modification time among its session logs in milliseconds since the epoch, truncated to the minute. A computation SHALL read a log no further than its first such line, and SHALL NOT read again a log that counted unless its file identity changed or its size dropped.

The daemon SHALL compute every worktree's entry when the repo's watch starts, and recompute it, observed through file-system events rather than polling, within 1 s of a session log of its appearing, being modified, or being removed, of a file in its project directories gaining its first qualifying line, and of a project directory, `<config dir>/projects/` or the config dir appearing or disappearing, also when they did not exist when the watch started; the daemon SHALL NOT watch above the config dir's parent. A worktree added to, or removed from, the repo's list SHALL be computed, or dropped, on that change. At most one computation per worktree SHALL run at a time, one asked for meanwhile running once after it, and at most 4 per daemon, the others waiting in the order asked. A computation that fails SHALL keep that worktree's last entry while the worktree stays eligible, a worktree without a computation that succeeded counting as having none; a failure, or a watch the daemon cannot install, SHALL be logged on standard error and SHALL send no `error`.

The daemon SHALL keep each watched repo's entries in memory while it is watched. Once every worktree of the repo has been computed, or failed, after the watch started, and then whenever the list of entries changes, the daemon SHALL send every watcher of the repo `claudeSessions{repo, sessions}` listing every worktree that has an entry, in path order. On `watchRepo` of a repo whose list it keeps, the daemon SHALL send `claudeSessions` from it after `repoState`, after `changeStatus` when that is sent, and before `done`; a repo whose list is not complete yet SHALL send its first `claudeSessions` once it is. No reply or event other than `claudeSessions` SHALL wait for a computation. Unwatching a repo, its watch failing, and `shutdown` SHALL stop that repo's file-system watches and computations.

#### Scenario: Session found
- **WHEN** a watched repo's worktree `/r/a` has `~/.claude/projects/-r-a/s1.jsonl` holding a line `{"type":"user",…}`, last modified at 2026-12-27 11:09:42 UTC
- **THEN** watchers receive `claudeSessions` listing `{worktree: "/r/a", last: <2026-12-27 11:09:00 UTC in ms>}`

#### Scenario: Newest log gives the time
- **WHEN** a worktree's project directory holds two session logs modified at 10:00:30 and 11:09:42
- **THEN** its entry's `last` is 11:09:00 of that day

#### Scenario: Name encoding
- **WHEN** a worktree is at `/home/u/GitHub/app.worktrees/egor__dev-1_x`
- **THEN** its project directory is `~/.claude/projects/-home-u-GitHub-app-worktrees-egor--dev-1-x`

#### Scenario: Non-ASCII path
- **WHEN** a worktree is at `/r/café`
- **THEN** its project directory is `~/.claude/projects/-r-caf-`

#### Scenario: Long path hashed
- **WHEN** a worktree's path gives a name longer than 200 characters
- **THEN** its project directory's name is the first 200 characters, `-`, and the base-36 hash of the path

#### Scenario: Real path counts too
- **WHEN** a worktree listed at `/link/a`, whose real path is `/real/a`, has a session log only under `~/.claude/projects/-real-a/`
- **THEN** it has an entry

#### Scenario: Config dir from the environment
- **WHEN** the daemon runs with `CLAUDE_CONFIG_DIR=/cfg` and a worktree `/r/a` has a session log under `/cfg/projects/-r-a/` and another under `~/.claude/projects/-r-a/`
- **THEN** its entry's `last` comes from the log under `/cfg`, and the other is ignored

#### Scenario: Empty config variable
- **WHEN** the daemon runs with `CLAUDE_CONFIG_DIR` set to the empty string
- **THEN** it reads `~/.claude`

#### Scenario: Relative config variable
- **WHEN** the daemon runs with `CLAUDE_CONFIG_DIR=cfg`
- **THEN** it logs that once on standard error, sends `claudeSessions` with `sessions` empty, and sends no `error`

#### Scenario: Log without a conversation
- **WHEN** a worktree's only `.jsonl` file holds only lines whose `type` is `summary` or `file-history-snapshot`, lines that are not JSON, or its first qualifying line starts after its first 1 MiB
- **THEN** it has no entry

#### Scenario: Subdirectories and other files ignored
- **WHEN** a worktree's project directory holds only `memory/notes.md` and `<uuid>/sub.jsonl`, the latter with a `user` line
- **THEN** it has no entry

#### Scenario: Bare and prunable worktrees
- **WHEN** a bare worktree and a prunable worktree each have a session log
- **THEN** neither has an entry

#### Scenario: Session appears later
- **WHEN** a watched worktree has no project directory and Claude Code then creates it and writes its first `user` line
- **THEN** within 1 s watchers receive `claudeSessions` listing it

#### Scenario: Claude Code installed later
- **WHEN** the repo's watch starts while the config dir does not exist, and a session log for one of its worktrees is then created
- **THEN** within 1 s watchers receive `claudeSessions` listing that worktree

#### Scenario: Time follows the log
- **WHEN** a listed worktree's session log is appended to a minute later
- **THEN** within 1 s watchers receive `claudeSessions` whose entry has the new minute

#### Scenario: Same minute sends nothing
- **WHEN** a listed worktree's session log is appended to within the minute its `last` already holds
- **THEN** no `claudeSessions` is sent

#### Scenario: Log removed
- **WHEN** a worktree's only session log is deleted
- **THEN** within 1 s watchers receive `claudeSessions` without it

#### Scenario: Replaced log read again
- **WHEN** a counted session log is replaced by a new file of the same size holding no qualifying line
- **THEN** within 1 s watchers receive `claudeSessions` without that worktree

#### Scenario: Kept list sent on watch
- **WHEN** a second client sends `watchRepo` for a repo whose list the daemon keeps
- **THEN** it receives `claudeSessions` after `repoState` and `changeStatus` and before `done`

#### Scenario: Fresh watch does not wait
- **WHEN** the first client sends `watchRepo` for a repo and a computation is still running
- **THEN** it receives `done` without waiting, and `claudeSessions` once every worktree has been computed

#### Scenario: Worktree removed from the list
- **WHEN** a worktree with an entry is removed with `git worktree remove`
- **THEN** watchers receive `claudeSessions` without it

#### Scenario: Unreadable directory
- **WHEN** a worktree's project directory cannot be read
- **THEN** the failure is logged on standard error, the worktree keeps its last entry, and no `error` is sent

#### Scenario: Watches end with the repo
- **WHEN** the last watcher unwatches a repo, or the daemon shuts down
- **THEN** none of that repo's session watches or computations remain
