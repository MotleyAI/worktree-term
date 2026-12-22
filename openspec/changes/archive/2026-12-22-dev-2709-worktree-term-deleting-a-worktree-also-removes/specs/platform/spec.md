## ADDED Requirements

### Requirement: Container removal by mount
Removing the containers that mount a set of absolute directory paths, the roots, SHALL run the Docker program — `$WTD_DOCKER` when set and non-empty, else `docker` — with the environment of the process: first listing the ids of the running containers, then, when there are any, inspecting them, then force-removing every container that has a mount of type `bind` whose source matches a root. A source SHALL match a root exactly when, after normalising both and removing trailing separators, it equals the root or starts with the root followed by `/`; an empty or relative source SHALL match no root. Mount destinations, named volumes and stopped containers SHALL never cause a removal. The containers are those running when they are listed; one listing is taken.
An id listed but gone by the time it is inspected or removed SHALL be skipped without failing. When the inspection's output cannot be parsed, nothing SHALL be removed and the removal SHALL fail. Each command SHALL be killed with `SIGKILL` when it has not ended within 20 seconds, and the removal SHALL then fail with `timed out`. A missing Docker program SHALL fail naming it. Any other command that exits with a non-zero status SHALL fail the removal with its last non-empty error line. A successful removal SHALL return the ids it removed.

#### Scenario: Path and paths inside it matched
- **WHEN** running containers bind-mount `/w/a`, `/w/a/sub`, `/w/a/` and `/w/ab`, and the containers mounting `/w/a` are removed
- **THEN** the first three are removed and the one mounting `/w/ab` keeps running

#### Scenario: Destination, volume and parent not matched
- **WHEN** running containers bind-mount `/other` at the destination `/w/a`, mount a named volume `a` at `/w/a`, and bind-mount `/w`, and the containers mounting `/w/a` are removed
- **THEN** none of them is removed

#### Scenario: Several roots
- **WHEN** the roots are `/home/u/w/a` and its real path `/data/w/a`, and a running container bind-mounts `/data/w/a`
- **THEN** it is removed

#### Scenario: Nothing running
- **WHEN** no container is running
- **THEN** only the listing runs and the removal returns no ids

#### Scenario: Container gone meanwhile
- **WHEN** a listed container is gone before it is inspected, or another before it is removed
- **THEN** the removal succeeds, and the gone containers are not among the ids it returns

#### Scenario: Unparsable inspection
- **WHEN** the inspection prints output that is not the expected JSON
- **THEN** no container is removed and the removal fails

#### Scenario: Docker unreachable
- **WHEN** listing the containers exits with status 1 after printing `Cannot connect to the Docker daemon`
- **THEN** the removal fails with that line

#### Scenario: Missing Docker program
- **WHEN** `$WTD_DOCKER` names a program that does not exist
- **THEN** the removal fails naming that program

#### Scenario: Command timed out
- **WHEN** a Docker command has not ended after 20 seconds
- **THEN** it is killed and the removal fails with `timed out`
