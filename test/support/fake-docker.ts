import { randomBytes } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { z } from 'zod';
import { livePidsWhere } from './daemon-host.js';

/** A mount as `docker inspect` reports it. */
export interface FakeMount {
  readonly Type: 'bind' | 'volume' | 'tmpfs';
  readonly Source: string;
  readonly Destination: string;
  readonly Name?: string | undefined;
}

/** One container the fake daemon knows. */
export interface FakeContainer {
  readonly id: string;
  readonly running: boolean;
  readonly mounts: readonly FakeMount[];
}

export type DockerCommand = 'ps' | 'inspect' | 'rm';

/** How later calls misbehave; everything else answers from the containers. */
export interface DockerBehaviour {
  /** Commands that exit with `code` after printing `stderr`, doing nothing. */
  readonly fail?: Partial<Record<DockerCommand, { code: number; stderr: string }>>;
  /** Commands that never end. */
  readonly hang?: readonly DockerCommand[];
  /** Ids `ps` lists but that are gone by the time `inspect` runs. */
  readonly goneBeforeInspect?: readonly string[];
  /** Ids `inspect` finds but that are gone by the time `rm` runs. */
  readonly goneBeforeRm?: readonly string[];
  /** Replaces what `inspect` prints on standard output, exiting 0. */
  readonly inspectOutput?: string;
  /** `inspect` reports a missing id as Docker before 29 did (`Error: No such object:`), not as 29 does. */
  readonly oldMessages?: boolean;
}

const fakeContainers = z.array(
  z.object({
    id: z.string(),
    running: z.boolean(),
    mounts: z.array(
      z.object({
        Type: z.enum(['bind', 'volume', 'tmpfs']),
        Source: z.string(),
        Destination: z.string(),
        Name: z.string().optional(),
      }),
    ),
  }),
);

const dockerCall = z.object({
  pid: z.number(),
  args: z.array(z.string()),
  /** `DOCKER_HOST` as the call saw it, null when unset. */
  dockerHost: z.string().nullable(),
  /** The watched pids whose process had not been reaped when the call started. */
  unreaped: z.array(z.number()),
});

/** One run of the fake `docker`. */
export type DockerCall = z.infer<typeof dockerCall>;

const SCRIPT = (dir: string): string => String.raw`#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const dir = ${JSON.stringify(dir)};
const read = (name, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
  } catch {
    return fallback;
  }
};
const write = (name, value) => {
  const file = path.join(dir, name);
  fs.writeFileSync(file + '.tmp', JSON.stringify(value));
  fs.renameSync(file + '.tmp', file);
};
const args = process.argv.slice(2);
const watched = read('watch.json', []);
const call = path.join(dir, 'calls', String(process.hrtime.bigint()).padStart(24, '0') + '-' + process.pid);
fs.writeFileSync(call + '.tmp', JSON.stringify({
  pid: process.pid,
  args,
  dockerHost: process.env.DOCKER_HOST ?? null,
  unreaped: watched.filter((pid) => fs.existsSync('/proc/' + pid)),
}));
fs.renameSync(call + '.tmp', call + '.json');
const finish = () => {
  const command = args[0];
  const behaviour = read('behaviour.json', {});
  if ((behaviour.hang ?? []).includes(command)) {
    setInterval(() => undefined, 1 << 30);
    return;
  }
  const failure = (behaviour.fail ?? {})[command];
  if (failure !== undefined) {
    process.stderr.write(failure.stderr);
    process.exit(failure.code);
  }
  const containers = read('containers.json', []);
  const rest = args.slice(1);
  const unknownFlag = (flag) => {
    process.stderr.write('unknown flag: ' + flag + "\nSee 'docker " + command + " --help'.\n");
    process.exit(125);
  };
  const find = (ref, gone) =>
    gone.some((id) => id === ref || id.startsWith(ref))
      ? undefined
      : containers.find((c) => c.id === ref || (ref.length >= 1 && c.id.startsWith(ref)));
  if (command === 'ps') {
    let quiet = false;
    let all = false;
    let full = false;
    for (const flag of rest) {
      if (flag === '-q' || flag === '--quiet') quiet = true;
      else if (flag === '-a' || flag === '--all') all = true;
      else if (flag === '--no-trunc') full = true;
      else if (flag === '-qa' || flag === '-aq') quiet = all = true;
      else unknownFlag(flag);
    }
    const listed = containers.filter((c) => all || c.running).map((c) => (full ? c.id : c.id.slice(0, 12)));
    if (!quiet) process.stdout.write('CONTAINER ID   IMAGE     COMMAND   CREATED   STATUS    PORTS     NAMES\n');
    for (const id of listed) process.stdout.write(quiet ? id + '\n' : id + '   busybox   "sleep"   now   Up   -   c' + id.slice(0, 4) + '\n');
    return;
  }
  if (command === 'inspect') {
    const refs = [];
    for (let i = 0; i < rest.length; i++) {
      const a = rest[i];
      if (a === '--type' && rest[i + 1] === 'container') i++;
      else if (a === '--type=container') continue;
      else if (a.startsWith('-')) unknownFlag(a);
      else refs.push(a);
    }
    if (refs.length === 0) {
      process.stderr.write("docker: 'docker inspect' requires at least 1 argument\n");
      process.exit(1);
    }
    if (behaviour.inspectOutput !== undefined) {
      process.stdout.write(behaviour.inspectOutput);
      return;
    }
    const found = [];
    let missing = false;
    for (const ref of refs) {
      const c = find(ref, behaviour.goneBeforeInspect ?? []);
      if (c === undefined) {
        process.stderr.write((behaviour.oldMessages === true ? 'Error: No such object: ' : 'error: no such object: ') + ref + '\n');
        missing = true;
        continue;
      }
      found.push({
        Id: c.id,
        Created: '2026-12-17T10:00:00.000000000Z',
        Path: 'sleep',
        Args: ['300'],
        State: { Status: c.running ? 'running' : 'exited', Running: c.running, Paused: false, Pid: c.running ? 4242 : 0, ExitCode: 0 },
        Image: 'sha256:' + '0'.repeat(64),
        Name: '/c' + c.id.slice(0, 4),
        Mounts: c.mounts.map((m) =>
          m.Type === 'volume'
            ? { Type: 'volume', Name: m.Name, Source: m.Source, Destination: m.Destination, Driver: 'local', Mode: 'z', RW: true, Propagation: '' }
            : { Type: m.Type, Source: m.Source, Destination: m.Destination, Mode: '', RW: true, Propagation: 'rprivate' },
        ),
        Config: { Hostname: c.id.slice(0, 12), Image: 'busybox', Labels: {} },
      });
    }
    process.stdout.write(JSON.stringify(found, null, 4) + '\n');
    if (missing) process.exitCode = 1;
    return;
  }
  if (command === 'rm') {
    let force = false;
    const refs = [];
    for (const a of rest) {
      if (a === '-f' || a === '--force') force = true;
      else if (a.startsWith('-')) unknownFlag(a);
      else refs.push(a);
    }
    if (refs.length === 0) {
      process.stderr.write("docker: 'docker rm' requires at least 1 argument\n");
      process.exit(1);
    }
    let failed = false;
    let left = containers;
    for (const ref of refs) {
      const c = find(ref, behaviour.goneBeforeRm ?? []);
      if (c === undefined) {
        process.stderr.write('Error response from daemon: No such container: ' + ref + '\n');
        failed = true;
        continue;
      }
      if (c.running && !force) {
        process.stderr.write('Error response from daemon: cannot remove container "/c' + c.id.slice(0, 4) + '": container is running: stop the container before removing or force remove\n');
        failed = true;
        continue;
      }
      left = left.filter((x) => x.id !== c.id);
      process.stdout.write(ref + '\n');
    }
    write('containers.json', left);
    if (failed) process.exitCode = 1;
    return;
  }
  process.stderr.write('docker: unknown command: docker ' + String(command) + '\n');
  process.exit(1);
};
const held = () => fs.existsSync(path.join(dir, 'hold'));
const wait = () => (held() ? setTimeout(wait, 50) : finish());
wait();
`;

/** A fake `docker` CLI answering `ps`, `inspect` and `rm` from a state file instead of a Docker daemon. */
export class FakeDocker {
  readonly bin: string;
  /** The fake's path, for `WTD_DOCKER`. */
  readonly program: string;

  constructor(readonly dir: string) {
    this.bin = join(dir, 'bin');
    this.program = join(this.bin, 'docker');
    mkdirSync(this.bin, { recursive: true });
    mkdirSync(join(dir, 'calls'), { recursive: true });
    writeFileSync(this.program, SCRIPT(dir), { mode: 0o755 });
    this.write('containers.json', []);
    this.behave({});
  }

  /** Environment pointing the daemon's container removal at this fake. */
  get env(): { WTD_DOCKER: string } {
    return { WTD_DOCKER: this.program };
  }

  /** A PATH finding this fake as `docker` before any other. */
  get path(): string {
    return `${this.bin}${delimiter}${process.env['PATH'] ?? ''}`;
  }

  /** Adds a container with `mounts`, running unless said otherwise; returns its 64-digit id. */
  run(mounts: readonly FakeMount[], running = true): string {
    const id = randomBytes(32).toString('hex');
    this.write('containers.json', [...this.containers(), { id, running, mounts }]);
    return id;
  }

  /** Every container the fake knows, removed ones excluded. */
  containers(): FakeContainer[] {
    return fakeContainers.parse(JSON.parse(readFileSync(join(this.dir, 'containers.json'), 'utf8')));
  }

  /** Ids of the running containers, in the order added. */
  running(): string[] {
    return this.containers()
      .filter((c) => c.running)
      .map((c) => c.id);
  }

  /** Sets how every later call misbehaves. */
  behave(behaviour: DockerBehaviour): void {
    this.write('behaviour.json', behaviour);
  }

  /** Every call so far, in the order started. */
  calls(): DockerCall[] {
    const dir = join(this.dir, 'calls');
    return readdirSync(dir)
      .filter((name) => name.endsWith('.json'))
      .sort((a, b) => a.localeCompare(b))
      .map((name) => dockerCall.parse(JSON.parse(readFileSync(join(dir, name), 'utf8'))));
  }

  /** The subcommands called so far, in order. */
  commands(): string[] {
    return this.calls().map((c) => c.args[0] ?? '');
  }

  /** Makes each later call record which of `pids` had not been reaped yet. */
  watchPids(pids: readonly number[]): void {
    this.write('watch.json', pids);
  }

  /** Later calls wait, after recording themselves, until `release`. */
  hold(): void {
    writeFileSync(join(this.dir, 'hold'), '');
  }

  release(): void {
    rmSync(join(this.dir, 'hold'), { force: true });
  }

  /** Deletes the program, so starting it fails as a missing program. */
  uninstall(): void {
    rmSync(this.program);
  }

  /** Pids of the runs of this fake that are still alive. */
  live(): number[] {
    return livePidsWhere((cmdline) => cmdline[1] === this.program);
  }

  private write(name: string, value: unknown): void {
    const file = join(this.dir, name);
    writeFileSync(`${file}.tmp`, JSON.stringify(value));
    renameSync(`${file}.tmp`, file);
  }
}

/** A bind mount of `source` at `destination`. */
export const bind = (source: string, destination = '/app/mcp-workspace'): FakeMount => ({
  Type: 'bind',
  Source: source,
  Destination: destination,
});

/** A named volume `name` at `destination`, stored at `source`. */
export const volume = (name: string, destination: string, source = `/var/lib/docker/volumes/${name}/_data`): FakeMount => ({
  Type: 'volume',
  Name: name,
  Source: source,
  Destination: destination,
});
