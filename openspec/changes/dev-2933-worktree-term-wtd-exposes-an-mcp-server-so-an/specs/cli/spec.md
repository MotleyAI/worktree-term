## MODIFIED Requirements

### Requirement: Help output
`wtd --help` SHALL print usage to stdout and exit 0. Usage SHALL list the commands `ui [<host>] [--print-code]`, `hub`, `daemon`, `connect`, `mcp`, `install-local [--systemd]` and `install-remote <alias> [--node <path>]`, and the options `--help` and `--version`.

#### Scenario: Help
- **WHEN** the user runs `wtd --help`
- **THEN** stdout lists every command and option above, stderr is empty, and the exit code is 0

## ADDED Requirements

### Requirement: MCP command
`wtd mcp` SHALL serve the MCP server (see `mcp`) on its standard input and output until standard input ends, then exit 0. It SHALL take no argument and no command option; either SHALL be a usage error. It SHALL write nothing but MCP messages to stdout. Starting it SHALL neither start nor contact a hub.

#### Scenario: Serves until stdin ends
- **WHEN** a client starts `wtd mcp`, completes the MCP handshake and closes its standard input
- **THEN** the handshake names the server `wtd` with the package version, and the process exits 0

#### Scenario: No hub started by starting the server
- **WHEN** no hub is running and a client starts `wtd mcp` and lists its tools
- **THEN** the tools are listed and no hub is running

#### Scenario: Unexpected argument
- **WHEN** the user runs `wtd mcp extra`
- **THEN** stderr names `extra` as unexpected and contains the usage, stdout is empty, and the exit code is 2

#### Scenario: Option of another command
- **WHEN** the user runs `wtd mcp --systemd`
- **THEN** stderr names `--systemd` as unknown for `mcp` and contains the usage, and the exit code is 2
