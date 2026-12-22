import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { waitUntil } from '../../../test/support/daemon-host.js';
import { bind, FakeDocker, volume, type DockerCommand } from '../../../test/support/fake-docker.js';
import { containerRoots, removeContainersMounting, type ContainerRemoval } from './index.js';

const UNREACHABLE = 'Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?';

let dir: string;
let docker: FakeDocker;

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'wtd-containers-')));
  docker = new FakeDocker(join(dir, 'docker'));
  vi.stubEnv('WTD_DOCKER', docker.program);
});

afterEach(() => {
  for (const pid of docker.live()) process.kill(pid, 'SIGKILL');
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const sorted = (ids: readonly string[]): string[] => [...ids].sort((a, b) => a.localeCompare(b));

/** The ids `result` removed, sorted; throws when the removal failed. */
const removedIds = (result: ContainerRemoval): string[] => {
  if (!result.ok) throw new Error(`the removal failed: ${result.reason}`);
  return sorted(result.removed);
};

/** The ids the last `rm` call was given, sorted; empty without one. */
const rmIds = (): string[] =>
  sorted(
    docker
      .calls()
      .filter((c) => c.args[0] === 'rm')
      .flatMap((c) => c.args.slice(1).filter((a) => !a.startsWith('-'))),
  );

describe('removeContainersMounting', () => {
  it('removes the containers bind-mounting a root or a path inside it, and no sibling sharing its prefix', async () => {
    const exact = docker.run([bind('/w/a')]);
    const inside = docker.run([bind('/w/a/sub')]);
    const slashed = docker.run([bind('/w/a/')]);
    const sibling = docker.run([bind('/w/ab')]);
    expect(removedIds(await removeContainersMounting(['/w/a']))).toEqual(sorted([exact, inside, slashed]));
    expect(docker.running()).toEqual([sibling]);
    expect(rmIds()).toEqual(sorted([exact, inside, slashed]));
  });

  it('matches by any one of several bind mounts of a container', async () => {
    const mixed = docker.run([bind('/srv/cache', '/cache'), volume('data', '/data'), bind('/w/a/sub', '/work')]);
    const result = await removeContainersMounting(['/w/a']);
    expect(result).toEqual({ ok: true, removed: [mixed] });
  });

  it('removes nothing for a destination, a named volume or a parent of the root', async () => {
    docker.run([bind('/other', '/w/a')]);
    docker.run([volume('a', '/w/a')]);
    docker.run([volume('inside', '/data', '/w/a/vol/_data')]);
    docker.run([bind('/w')]);
    docker.run([bind('/')]);
    expect(await removeContainersMounting(['/w/a'])).toEqual({ ok: true, removed: [] });
    expect(docker.running()).toHaveLength(5);
    expect(docker.commands()).not.toContain('rm');
  });

  it('never removes a stopped container', async () => {
    docker.run([bind('/w/a')], false);
    expect(await removeContainersMounting(['/w/a'])).toEqual({ ok: true, removed: [] });
    expect(docker.containers()).toHaveLength(1);
    expect(docker.commands()).not.toContain('rm');
  });

  it('removes a container mounting any of several roots', async () => {
    const real = docker.run([bind('/data/w/a')]);
    const lexical = docker.run([bind('/home/u/w/a/x')]);
    const other = docker.run([bind('/data/w/b')]);
    expect(removedIds(await removeContainersMounting(['/home/u/w/a', '/data/w/a']))).toEqual(sorted([real, lexical]));
    expect(docker.running()).toEqual([other]);
  });

  it('normalises roots and sources before matching', async () => {
    const dotted = docker.run([bind('/w/./a/sub')]);
    const doubled = docker.run([bind('/w//a')]);
    const escaping = docker.run([bind('/w/a/../ab')]);
    expect(removedIds(await removeContainersMounting(['/w/a/']))).toEqual(sorted([dotted, doubled]));
    expect(docker.running()).toEqual([escaping]);
  });

  it('never matches an empty or relative source, whatever the working directory', async () => {
    vi.spyOn(process, 'cwd').mockReturnValue('/w/a');
    docker.run([bind('')]);
    docker.run([bind('sub')]);
    docker.run([bind('./w/a')]);
    expect(await removeContainersMounting(['/w/a'])).toEqual({ ok: true, removed: [] });
    expect(docker.running()).toHaveLength(3);
  });

  it('lists the running containers by full id, inspects them, then force-removes the matches', async () => {
    const match = docker.run([bind('/w/a')]);
    const other = docker.run([bind('/w/b')]);
    await removeContainersMounting(['/w/a']);
    const calls = docker.calls();
    expect(calls.map((c) => c.args[0])).toEqual(['ps', 'inspect', 'rm']);
    expect(calls[0]?.args).toEqual(['ps', '-q', '--no-trunc']);
    expect(sorted(calls[1]?.args.filter((a) => !a.startsWith('-') && a !== 'container' && a !== 'inspect') ?? [])).toEqual(
      sorted([match, other]),
    );
    expect(calls[2]?.args).toContain('-f');
  });

  it('only lists when no container is running', async () => {
    expect(await removeContainersMounting(['/w/a'])).toEqual({ ok: true, removed: [] });
    expect(docker.commands()).toEqual(['ps']);
  });

  it.each([
    ['as Docker 29 reports them', false],
    ['as older Docker reports them', true],
  ])('skips containers gone before they are inspected or removed, %s', async (_name, oldMessages) => {
    const kept = docker.run([bind('/w/a')]);
    const goneEarly = docker.run([bind('/w/a')]);
    const goneLate = docker.run([bind('/w/a/sub')]);
    docker.behave({ goneBeforeInspect: [goneEarly], goneBeforeRm: [goneLate], oldMessages });
    expect(await removeContainersMounting(['/w/a'])).toEqual({ ok: true, removed: [kept] });
  });

  it('succeeds with nothing removed when every listed container is gone before it is inspected', async () => {
    const gone = docker.run([bind('/w/a')]);
    docker.behave({ goneBeforeInspect: [gone] });
    expect(await removeContainersMounting(['/w/a'])).toEqual({ ok: true, removed: [] });
    expect(docker.commands()).not.toContain('rm');
  });

  it.each([
    ['text that is not JSON', 'Template parsing error: nope\n'],
    ['JSON that is not a list', '{"Id": "x"}\n'],
    ['an entry without mounts', '[{"Id": "abc", "State": {"Running": true}}]\n'],
    ['a mount without a source', '[{"Id": "abc", "Mounts": [{"Type": "bind", "Destination": "/w/a"}]}]\n'],
  ])('removes nothing and fails when the inspection prints %s', async (_name, output) => {
    docker.run([bind('/w/a')]);
    docker.behave({ inspectOutput: output });
    expect(await removeContainersMounting(['/w/a'])).toMatchObject({ ok: false, failure: 'failed' });
    expect(docker.commands()).not.toContain('rm');
    expect(docker.running()).toHaveLength(1);
  });

  it('fails with the last error line when the Docker daemon cannot be reached', async () => {
    docker.behave({ fail: { ps: { code: 1, stderr: `\n${UNREACHABLE}\n\n` } } });
    expect(await removeContainersMounting(['/w/a'])).toEqual({ ok: false, failure: 'failed', reason: UNREACHABLE });
  });

  it.each([
    ['inspect', 'Error response from daemon: inspect broke'],
    ['rm', 'Error response from daemon: driver failed programming external connectivity'],
  ] as const)('fails with the last error line when %s exits with another error', async (command, line) => {
    docker.run([bind('/w/a')]);
    docker.behave({ fail: { [command]: { code: 1, stderr: `${line}\n` } } });
    expect(await removeContainersMounting(['/w/a'])).toEqual({ ok: false, failure: 'failed', reason: line });
  });

  it('fails naming a missing Docker program', async () => {
    const missing = join(dir, 'nowhere', 'docker');
    vi.stubEnv('WTD_DOCKER', missing);
    const naming: unknown = expect.stringContaining(missing);
    expect(await removeContainersMounting(['/w/a'])).toEqual({ ok: false, failure: 'missing', reason: naming });
  });

  it.each(['ps', 'inspect', 'rm'] satisfies DockerCommand[])(
    'kills %s once it outlives the time limit and fails timed out',
    async (command) => {
      docker.run([bind('/w/a')]);
      docker.behave({ hang: [command] });
      const started = Date.now();
      expect(await removeContainersMounting(['/w/a'], 300)).toEqual({ ok: false, failure: 'timed-out', reason: 'timed out' });
      expect(Date.now() - started).toBeLessThan(5000);
      await waitUntil(() => docker.live().length === 0, 'the hung docker to be killed');
    },
  );

  it('fails timed out at the time limit even while a child of docker holds its output open', async () => {
    const helperPid = join(dir, 'helper.pid');
    const wrapper = join(dir, 'wrapper');
    writeFileSync(wrapper, `#!/bin/sh\nsleep 30 &\necho $! > '${helperPid}'\nwait\n`, { mode: 0o755 });
    vi.stubEnv('WTD_DOCKER', wrapper);
    const started = Date.now();
    try {
      // 1500 ms leaves a loaded shell time to fork the helper before the kill.
      expect(await removeContainersMounting(['/w/a'], 1500)).toEqual({ ok: false, failure: 'timed-out', reason: 'timed out' });
      expect(Date.now() - started).toBeLessThan(4000);
    } finally {
      process.kill(Number(readFileSync(helperPid, 'utf8')), 'SIGKILL');
    }
  });

  it.each([
    ['unset', undefined],
    ['empty', ''],
  ])('runs docker from PATH when WTD_DOCKER is %s', async (_name, value) => {
    vi.stubEnv('WTD_DOCKER', value);
    vi.stubEnv('PATH', docker.path);
    const id = docker.run([bind('/w/a')]);
    expect(await removeContainersMounting(['/w/a'])).toEqual({ ok: true, removed: [id] });
  });

  it('runs docker with the environment of the process', async () => {
    vi.stubEnv('DOCKER_HOST', 'tcp://docker.example:2376');
    await removeContainersMounting(['/w/a']);
    expect(docker.calls().map((c) => c.dockerHost)).toEqual(['tcp://docker.example:2376']);
  });
});

describe('containerRoots', () => {
  it('is the path alone when it is its real path', async () => {
    const path = join(dir, 'wt');
    mkdirSync(path);
    expect(await containerRoots(path)).toEqual([path]);
  });

  it('is the path and then its real path when a symbolic link leads there', async () => {
    const real = join(dir, 'real');
    mkdirSync(join(real, 'wt'), { recursive: true });
    symlinkSync(real, join(dir, 'link'));
    expect(await containerRoots(join(dir, 'link', 'wt'))).toEqual([join(dir, 'link', 'wt'), join(real, 'wt')]);
  });

  it('is the path alone when it does not exist', async () => {
    const gone = join(dir, 'gone');
    expect(await containerRoots(gone)).toEqual([gone]);
  });
});
