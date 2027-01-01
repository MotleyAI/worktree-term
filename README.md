# worktree-term

A fast, worktree-centric terminal manager for coding agents. One tab per repo (local or over SSH), every git worktree in a sidebar, and persistent terminals per worktree that outlive the UI.

The CLI is `wtd`: a daemon per host owns the PTYs and git watches, and a local hub serves the browser UI and reaches every daemon over one protocol. See `architecture/` for the structure and its principles.

## Architecture

Three running components, all started from the one `wtd` binary:

| Component                            | Runs                                         | Owns                                                                                                                                                                   |
| ------------------------------------ | -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Daemon (`wtd daemon`)                | One per host, independent of any page or hub | The PTYs and their screen mirrors, git worktree watches, and `~/.local/state/worktree-term/state.json`: each worktree's terminal tabs, splits, active tab and checkbox |
| Hub (`wtd hub`, started by `wtd ui`) | One on the machine you browse from           | `~/.config/worktree-term/config.json` (repos, roots, presets, hosts and their hub ports); nothing else                                                                 |
| Page                                 | The browser                                  | Rendering (xterm.js) and view preferences in `localStorage`: selected repo, selected worktree per repo, "checked only" filter, name search, sidebar width              |

- **The browser talks only to the hub**: the hub serves the page and one WebSocket per page, on `127.0.0.1` only.
- **The daemon manages the terminals.** A terminal lives until it is closed, its worktree is removed, or its program exits cleanly; one that fails stays open, marked, until closed. Closing the page or restarting the hub does not end it.
- **Tabs and splits are persisted by the daemon** of the host the worktree is on, so every page sees the same layout. View preferences stay in each browser.
- For each page, the hub holds one link per host: the daemon's owner-only unix socket locally, `ssh <alias> "$HOME/.local/bin/wtd" connect` remotely. `wtd connect` only bridges SSH's stdio to the remote daemon's socket, starting the daemon if needed.

### One machine

```mermaid
flowchart LR
  subgraph machine["Your machine"]
    page["Page (browser)<br/>xterm.js<br/>localStorage: selection, filters, sidebar width"]
    hub["Hub<br/>config.json: repos, roots, presets, hosts"]
    daemon["Daemon<br/>PTYs + screen mirrors, git watches<br/>state.json: tabs, splits, checkboxes"]
    ptys["Shells and agents in PTYs"]
    repos[("Repos and worktrees")]
    page -- "WebSocket, 127.0.0.1:7417" --> hub
    hub -- "unix socket run/HOST.sock" --> daemon
    daemon --> ptys
    daemon -. "watches" .-> repos
  end
```

### Two machines over SSH

The browser and hub run on your laptop; for the laptop's page, the remote host `devbox` contributes only its daemon. A hub's repo tabs, including a remote host's, come from its own `config.json`; every clone of a tab's repo found on any host joins that tab. Picking `devbox` in the hub menu shows `devbox`'s own hub instead, with its own `config.json`: the laptop's hub forwards a loopback port of its own for `devbox` to that hub, one `ssh -W` per connection.

```mermaid
flowchart LR
  subgraph laptop["laptop (where you browse)"]
    page["Page (browser)<br/>localStorage: selection, filters, sidebar width"]
    hub["Hub<br/>config.json: hosts: devbox + its repos<br/>sshfs mounts for the editor"]
    localDaemon["Daemon<br/>the laptop's terminals<br/>state.json"]
    page -- "WebSocket, 127.0.0.1:7417" --> hub
    hub -- "unix socket" --> localDaemon
  end
  subgraph devbox["devbox"]
    connect["wtd connect<br/>stdio bridge"]
    remoteDaemon["Daemon<br/>devbox's terminals, git watches<br/>state.json: tabs, splits, checkboxes"]
    remoteHub["Its own hub<br/>config.json: devbox's repos"]
    connect -- "unix socket" --> remoteDaemon
    remoteHub -- "unix socket" --> remoteDaemon
  end
  hub -- "ssh devbox wtd connect<br/>one control master per host;<br/>a Tailscale check's login link is shown on the page" --> connect
  page -. "hub menu: 127.0.0.1:7418,<br/>devbox's port on the laptop" .-> hub
  hub -. "ssh -W 127.0.0.1:<devbox hub port> devbox<br/>per connection, over the same master" .-> remoteHub
```

## Installation

Requires Linux and Node 20 or later. From a checkout, `pnpm build`, then:

```sh
node dist/wtd.mjs install-local            # this machine
node dist/wtd.mjs install-local --systemd  # also run the daemon as a systemd user unit
```

An installed `wtd` reinstalls itself the same way: `wtd install-local` or `wtd install-local --systemd`.

`wtd install-local` copies the bundle into a new release under `~/.local/share/worktree-term/versions/`, points `~/.local/share/worktree-term/current` at it, writes the shim `~/.local/bin/wtd` (bound to the Node that ran the installer) and a desktop launcher, `~/.local/share/applications/worktree-term.desktop`, that runs `wtd ui`. Reinstalling keeps the previous release, so running daemons and hubs keep working; older releases are removed. Run it again after moving Node.

With `--systemd` it also writes `~/.config/systemd/user/worktree-term-daemon.service`, enables it and starts it unless a daemon already runs; from then on every auto-start of the daemon goes through `systemctl --user start`. A unit's daemon stops when your last session ends unless lingering is on: `loginctl enable-linger`.

## Configuration

The hub reads `$XDG_CONFIG_HOME/worktree-term/config.json` (by default `~/.config/worktree-term/config.json`); every key is optional, and a new browser session picks up edits. `presets` lists the terminals a new tab or split can start, in order: `command` runs as `$SHELL -l -i -c <command>`, and `null` starts the plain login shell. Without `presets`, they are `shell` (the login shell), `claude` and `codex`. "+ Add preset" and the × beside each preset in the picker edit `presets` here, starting from those defaults; every open page shows the change.

`repos` and `roots` belong to this machine: `repos` are the repo tabs (absolute or `~/…`), `roots` are where "Add repo" looks for repositories, 3 levels deep (default `["~"]`). `hosts` lists remote hosts: `name` labels the tabs of its repos (`name:repo`) and the pills of its worktrees, `ssh` is the SSH alias, `repos` must be absolute paths on that host, and its `roots` (`~` meaning the remote home) default to `["~"]`. "Add repo" and "Remove repo" on the page edit `repos` here, keeping everything else as written.

A repo tab holds every listed repo with the same `origin` remote, whatever host lists it: `git@github.com:acme/app.git` and `https://github.com/acme/app` are one origin, and repos without an `origin`, or with a local one, each keep a tab of their own. Tabs come in the order of each tab's first listed repo, this machine's first, and are labelled like it. When the page opens, it looks for repositories below each connected host's `roots`, this machine's included, and adds every clone of a tab's origin it finds there to that tab, once per page; a host connecting later is searched once it connects. A clone made later appears after the page is reloaded. The sidebar lists the worktrees of every repo in the tab, this machine's first; a remote host's worktrees carry a pill with its name, in a colour of its own, dimmed while it reconnects and red while it is down. When a tab holds several clones on one host, the pill also names the clone. "Remove repo" removes every listed repo of the tab, all or none.

A host's `port` is the loopback port on this machine through which its own hub is shown (see [Remote hubs](#remote-hubs)). The hub writes it the first time the host's hub is opened: one above the highest of `port` and every host's `port`. Once present it is never changed by the hub, and it keeps the host's page on the same origin, so that page's preferences survive. You may set it by hand; it must differ from `port` and from every other host's.

```json
{
  "port": 7417,
  "repos": ["~/src/app", "/srv/lib"],
  "roots": ["~/src"],
  "presets": [
    { "name": "claude", "command": "claude" },
    { "name": "shell", "command": null }
  ],
  "hosts": [{ "name": "devbox", "ssh": "devbox", "port": 7418, "repos": ["/home/me/src/api"], "roots": ["~/src"] }]
}
```

`terminalMemory` and a preset's `memory` set memory limits for its terminals: `high` (throttled above it, `MemoryHigh`), `max` (killed above it, `MemoryMax`) and `swapMax` (`MemorySwapMax`), each a size such as `512M`, `16G` or `17179869184`, or a percentage of RAM such as `50%`; `swapMax` may also be `0`. A preset's `memory` replaces `terminalMemory` key by key. Without swap limits, `max` swaps before it kills. Limits apply only while terminal scopes are on (see [Memory and out-of-memory kills](#memory-and-out-of-memory-kills)), and the page does not edit them.

```json
{
  "terminalMemory": { "high": "16G", "max": "32G" },
  "presets": [
    { "name": "shell", "command": null },
    { "name": "tests", "command": "pytest -n auto", "memory": { "max": "24G", "swapMax": "0" } }
  ]
}
```

`editor` is the command the "Open in editor" button at the right end of the tab bar runs to open the selected worktree; the default is `kate`. `{path}` stands for the worktree path, as one argument however it is spelled; without `{path}`, the path is added at the end. The command is split into words like a shell would, with `'…'`, `"…"` and `\` quoting, but nothing is expanded (`~`, `$VAR`) and no shell runs. The hub starts it on this machine, in the worktree. A remote host's worktree is mounted first with `sshfs` (and later unmounted with `fusermount3`) under `run/mounts` in the hub's state directory, over the host's SSH control master, and the editor runs on the mount; the mount stays until the worktree is removed, the host leaves `hosts`, or the hub stops. Both programs must be on the hub's `PATH`; `WTD_SSHFS` and `WTD_FUSERMOUNT` replace them. Editors open only from this machine's page, not from a remote hub's. Right-clicking the button edits `editor` here, and "Reset to default" removes it; every open page shows the change.

```json
{
  "editor": "code --new-window {path}"
}
```

## Memory and out-of-memory kills

With a systemd user manager that outlives your session (the process runs under `user@<uid>.service`, as anything started from a desktop session does, or lingering is on), every process worktree-term starts gets a cgroup of its own in the slice `app-wtd.slice`: the daemon `wtd-<h>-daemon-<r>.scope`, the hub `wtd-<h>-hub-<r>.scope`, and each terminal, with everything it starts, `wtd-<h>-term-<instance>-<id>.scope` in `app-wtd-terminals.slice` within it, where `<h>` hashes the state directory. The daemon caps that slice at two thirds of physical memory (`MemoryMax`, until the user manager stops), so all terminals together use at most that share; the cap reserves nothing for the rest of the desktop, which can still run short if it needs more than the remaining third. At the cap, when the kernel cannot reclaim enough, it kills the terminal with the highest OOM score, not the browser, and then the next while the terminals still exceed it. A failure to set the cap is reported on the daemon's standard error, and the daemon runs on without it. A terminal that ran out of memory is killed whole, with everything it started, but never the daemon or the hub, and at its own limit no other terminal; its tab says `killed: out of memory`, and `memory.log` gets an `oom-kill` line and each terminal's cgroup figures. A daemon run as `worktree-term-daemon.service` stays in that unit. Terminal shells also get an `oom_score_adj` of at least 500, so a system-wide OOM picks a terminal before the daemon or hub.

Without such a user manager (no systemd, an SSH session without lingering, `systemd-run` failing), everything runs in the cgroup it was started in, as before, and memory limits are ignored. The daemon says which on its standard error at start: `terminal scopes: on`, or `terminal scopes: off (<reason>)`.

## Remote hosts

A remote host needs only Linux, Node 20 or later and an SSH alias that logs in without a prompt (keys or an agent: the hub runs SSH with `BatchMode=yes`). Install wtd there with

```sh
wtd install-remote devbox                 # finds Node on the remote PATH or in its login shell
wtd install-remote devbox --node /opt/node22/bin/node
```

or with "Install" on the page while the host is down. The remote gets the same layout as `wtd install-local`, without launcher or unit. Its shim runs the Node found at install time, so `"$HOME/.local/bin/wtd" connect` works over plain `ssh` with no dotfile changes.

Each browser session holds one `ssh <alias> "$HOME/.local/bin/wtd" connect` per remote host, multiplexed over one SSH control master per host (`ControlPersist=10m`); a lost link reconnects to the same daemon and keeps its terminals. A host that keeps failing shows as down with SSH's last error line. A host reached over Tailscale SSH whose check has expired shows "needs Tailscale login" with an "Open login link" button; approving the check there connects every open page. sshd's `MaxSessions` (default 10) caps the sessions of one master: each open page uses one per host, plus a brief one for each "Add repo" or "Remove repo". When a host's running daemon speaks an older daemon protocol than its installed `wtd` (whose protocol `wtd --version` prints; it does not ask the running daemon), the page offers "Restart daemon" (this machine) or "Reinstall & restart" (a remote host), naming the terminals that will be killed. `WTD_SSH` replaces the `ssh` program.

## Remote hubs

The hub menu in the page header, shown while `hosts` lists a remote host, is labelled with the name of the hub the page shows, this machine's name on a home page. It lists "This machine" and every remote host. Picking a host shows that host's own hub in the same tab: its own repos, worktrees and terminals, as if you were browsing on it, and "Add repo" and "Remove repo" there edit its `config.json`. Nothing needs configuring beyond the `hosts` entry. Picking "This machine" goes back. `wtd ui <host>` opens a window that does the same:

```sh
wtd ui devbox
```

To open it, this machine's hub runs `wtd ui --print-code` on the host over its SSH control master. That makes a hub of the host's version serve there and prints one line holding its port and a one-time code, instead of opening a browser:

```sh
wtd ui --print-code   # {"port":7417,"code":"…"}
```

This machine's hub then listens on the host's `port` on `127.0.0.1` and relays each connection to the remote hub with `ssh -W`, so sshd on the host must allow it (`AllowTcpForwarding yes`, the default). The header shows "Opening <host>…" meanwhile, an "Open login link" button while a Tailscale check waits, and the error otherwise. A host whose `wtd` is missing or too old offers "Reinstall on <host>", which installs this machine's `wtd` there without restarting its daemon. Closing the page ends its forwards; the remote terminals keep running. After this machine's hub restarts, pick the host again.

## MCP server for coding agents

`wtd mcp` is a stdio MCP server that lets a coding agent star a worktree and start a session in one without the page. Register it with Claude Code:

```sh
claude mcp add wtd -- wtd mcp
```

It offers three tools, each picking worktrees on every host the hub is configured with:

| Tool             | Arguments                                                   | Does                                                                                                          |
| ---------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `list_worktrees` | `repo?`, `host?`                                            | Lists each worktree's host, repo, path, branch, star, saved Claude session and terminals                      |
| `star_worktree`  | `branch`, `starred`, `repo?`, `host?`                       | Sets or clears the worktree's star, as the sidebar's star does                                                |
| `start_session`  | `branch`, `repo?`, `host?`, `preset?`, `prompt?`, `resume?` | Opens a terminal in the worktree running `preset` (default `claude`), with `prompt` and `--continue` appended |

A worktree is picked by its branch; `repo` (a path or its last segment) and `host` narrow the match. When no worktree or several match, the tool fails and lists the candidates. Each call makes a hub of the same version serve, as `wtd ui` does, acts through it as a page does and then closes its session, so open pages update live and new terminals outlive the call. An agent running on a remote host uses that host's own `wtd mcp`.

## Keyboard

| Keys                               | Action                                                    |
| ---------------------------------- | --------------------------------------------------------- |
| Alt+Up / Alt+Down                  | Previous / next worktree in the sidebar, under its filter |
| Alt+Left / Alt+Right               | Previous / next repo tab                                  |
| Ctrl+Shift+Left / Ctrl+Shift+Right | Previous / next terminal tab                              |
| Alt+Shift+arrows                   | Focus the pane in that direction                          |
| Ctrl+Shift+T                       | New tab                                                   |
| Ctrl+Shift+D / Ctrl+Shift+E        | Split the focused pane right / down                       |
| Ctrl+Shift+W                       | Close the focused pane                                    |
| Ctrl+Shift+C / Ctrl+Shift+V        | Copy the selection / paste                                |

The preset picker takes 1–9, the arrow keys and Enter, and Escape cancels it.

## Attention marks

Panes, terminal tabs, worktree rows and repo tabs show the most urgent mark of their terminals: needs input, exited with failure, done (quiet after unseen output) and new output. A terminal needs input when its program rings the bell or sends a desktop notification (OSC 9, OSC 777 `notify` or OSC 99). Claude Code does so only when told to; put this in `~/.claude/settings.json`:

```json
{ "preferredNotifChannel": "terminal_bell" }
```

## Development

Requires Node 22 (`.nvmrc`), pnpm, and the `la-*` architecture tools on `PATH` (`npm install -g living-architecture@0.14.0`), which `pnpm test` runs.

```sh
pnpm install
pnpm build              # dist/wtd.mjs and dist/web
pnpm dev                # the page through Vite with hot reload, at http://127.0.0.1:5173/login; needs a running hub
pnpm test               # unit, process, architecture and e2e tiers
pnpm test:integration   # opt-in real-SSH tests
pnpm lint               # tsc -b and ESLint
pnpm format             # Prettier
```

`scripts/wtd-dev-restart` runs the app from the checkout: it rebuilds, restarts the hub and the daemon, starts Vite and opens the page in a Chrome app window. Restarting the daemon kills its terminals; `--keep-daemon` restarts only the hub and Vite. To run it from anywhere, link it onto `PATH`:

```sh
ln -s "$PWD/scripts/wtd-dev-restart" ~/.local/bin/wtd-dev-restart
```

The dev window gets its own taskbar icon only from a launcher that claims its window class. Chrome names an app window's class after the opened URL's host and path, without the port: `wtd ui` opens `/`, so its window is `chrome-127.0.0.1__-Default`, the class the installed launcher claims, while the script opens `/login`, so its window is `chrome-127.0.0.1__login-Default`. Without a launcher claiming that class, the window is grouped under Chrome. Save this as `~/.local/share/applications/worktree-term-dev.desktop`, with your checkout's path:

```ini
[Desktop Entry]
Type=Application
Name=worktree-term (dev)
Exec=/home/you/.local/bin/wtd-dev-restart --keep-daemon
Icon=/path/to/worktree-term/src/web/public/icon.svg
Terminal=false
StartupWMClass=chrome-127.0.0.1__login-Default
Categories=Development;
```

The window opened next gets the icon, which can then be pinned; clicking it when no window is open runs the script and keeps the terminals.
