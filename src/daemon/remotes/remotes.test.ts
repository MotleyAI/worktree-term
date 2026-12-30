import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { git, makeRepo } from '../../../test/support/daemon-host.js';
import { CONFIG, FOR_EACH_REF, parseConfig, parseRefs, pushTarget } from './index.js';

let root: string;
let repo: string;

beforeEach(() => {
  vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null');
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
  root = realpathSync(mkdtempSync(join(tmpdir(), 'wtd-remotes-')));
  repo = makeRepo(join(root, 'repo'));
  git(repo, 'remote', 'add', 'origin', 'https://github.com/acme/app.git');
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

/** Git's untrimmed output in `repo`; `git config` exits 1 when nothing matches. */
const read = (args: readonly string[]): string => {
  const done = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
  if (done.status !== 0 && done.status !== 1) throw new Error(`git ${args.join(' ')} failed: ${done.stderr}`);
  return done.stdout;
};

const parsed = (): { refs: NonNullable<ReturnType<typeof parseRefs>>; config: NonNullable<ReturnType<typeof parseConfig>> } => {
  const refs = parseRefs(read(FOR_EACH_REF));
  const config = parseConfig(read(CONFIG));
  if (refs === null || config === null) throw new Error('git output did not parse');
  return { refs, config };
};

const target = (branch: string): { remote: string; branch: string } => pushTarget(branch, parsed());

const addRemote = (name: string): void => {
  git(repo, 'remote', 'add', name, `https://github.com/${name.replaceAll('/', '-')}/app.git`);
};

/** Creates the remote-tracking branch `branch` of `remote`. */
const tracked = (remote: string, branch: string): void => {
  git(repo, 'update-ref', `refs/remotes/${remote}/${branch}`, 'HEAD');
};

/** Creates `branch` with `branch.<branch>.*` set from `config`. */
const branchWith = (branch: string, config: Readonly<Record<string, string>> = {}): void => {
  git(repo, 'branch', branch);
  for (const [key, value] of Object.entries(config)) git(repo, 'config', `branch.${branch}.${key}`, value);
};

describe('the git reads', () => {
  it('list local and remote-tracking branches in one run, and the configuration in another', () => {
    expect(FOR_EACH_REF[0]).toBe('for-each-ref');
    expect(FOR_EACH_REF).toEqual(expect.arrayContaining(['refs/heads', 'refs/remotes']));
    expect(CONFIG[0]).toBe('config');
    expect(CONFIG).toContain('--get-regexp');
  });

  it('parse what git prints for a repo with remotes, branches and push settings', () => {
    addRemote('fork');
    tracked('fork', 'feature/x');
    git(repo, 'config', 'push.default', 'upstream');
    branchWith('feature/x', { remote: 'fork', merge: 'refs/heads/feature/x' });
    expect(parseRefs(read(FOR_EACH_REF))).not.toBeNull();
    expect(parseConfig(read(CONFIG))).not.toBeNull();
  });

  it('parse empty output', () => {
    expect(parseRefs('')).not.toBeNull();
    expect(parseConfig('')).not.toBeNull();
  });

  it.each(['garbage\n', 'refs/tags/v1\0\n'])('yield null for the malformed ref listing %j', (output) => {
    expect(parseRefs(output)).toBeNull();
  });

  it.each(['garbage\0', 'user.name\nme\0'])('yield null for the malformed configuration %j', (output) => {
    expect(parseConfig(output)).toBeNull();
  });
});

describe('pushTarget: a branch with nothing configured', () => {
  beforeEach(() => {
    addRemote('fork');
    git(repo, 'branch', 'feature/x');
  });

  it('is pushed to the one other remote that has its remote-tracking branch', () => {
    tracked('fork', 'feature/x');
    expect(target('feature/x')).toEqual({ remote: 'fork', branch: 'feature/x' });
  });

  it('is pushed to origin when only origin has its remote-tracking branch', () => {
    tracked('origin', 'feature/x');
    expect(target('feature/x')).toEqual({ remote: 'origin', branch: 'feature/x' });
  });

  it('is pushed to origin when origin and another remote have it', () => {
    tracked('origin', 'feature/x');
    tracked('fork', 'feature/x');
    expect(target('feature/x')).toEqual({ remote: 'origin', branch: 'feature/x' });
  });

  it('is pushed to origin when two other remotes have it', () => {
    addRemote('fork2');
    tracked('fork', 'feature/x');
    tracked('fork2', 'feature/x');
    expect(target('feature/x')).toEqual({ remote: 'origin', branch: 'feature/x' });
  });

  it('is pushed to origin when no remote has it', () => {
    tracked('fork', 'feature/other');
    expect(target('feature/x')).toEqual({ remote: 'origin', branch: 'feature/x' });
  });

  it('is pushed to origin when only a remote that is not configured has it', () => {
    tracked('gone', 'feature/x');
    expect(target('feature/x')).toEqual({ remote: 'origin', branch: 'feature/x' });
  });

  it.each(['upstream', 'tracking'])('keeps its own name on the remote found, with push.default %s', (mode) => {
    git(repo, 'config', 'push.default', mode);
    tracked('fork', 'feature/x');
    expect(target('feature/x')).toEqual({ remote: 'fork', branch: 'feature/x' });
  });
});

describe('pushTarget: remote names', () => {
  it('gives a remote-tracking branch of a longer name to the configured remote, never to a remote that is not', () => {
    addRemote('a');
    tracked('a', 'x/b');
    git(repo, 'branch', 'b');
    git(repo, 'branch', 'x/b');
    expect(target('b')).toEqual({ remote: 'origin', branch: 'b' });
    expect(target('x/b')).toEqual({ remote: 'a', branch: 'x/b' });
  });

  it('finds a branch on a remote whose name contains a slash', () => {
    addRemote('a/x');
    tracked('a/x', 'b');
    git(repo, 'branch', 'b');
    expect(target('b')).toEqual({ remote: 'a/x', branch: 'b' });
  });
});

describe('pushTarget: a configured push remote', () => {
  beforeEach(() => {
    addRemote('fork');
    addRemote('up');
    tracked('fork', 'feature/x');
  });

  it.each([
    ['branch.<b>.remote origin', { remote: 'origin', merge: 'refs/heads/feature/x' }, {}, 'origin'],
    ['branch.<b>.remote of a third remote', { remote: 'up', merge: 'refs/heads/feature/x' }, {}, 'up'],
    ['branch.<b>.pushRemote', { pushRemote: 'up' }, {}, 'up'],
    ['remote.pushDefault', {}, { 'remote.pushDefault': 'up' }, 'up'],
    ['a push remote that is not configured', { pushRemote: 'nosuch' }, {}, 'nosuch'],
  ] as const)('wins over another remote that has the branch: %s', (_name, branch, settings, remote) => {
    branchWith('feature/x', branch);
    for (const [key, value] of Object.entries(settings)) git(repo, 'config', key, value);
    expect(target('feature/x')).toEqual({ remote, branch: 'feature/x' });
  });
});

describe('pushTarget: the pushed branch', () => {
  beforeEach(() => {
    addRemote('fork');
  });

  it.each(['upstream', 'tracking'])("is the upstream's name with push.default %s and one merge value on the push remote", (mode) => {
    git(repo, 'config', 'push.default', mode);
    branchWith('wip', { remote: 'fork', merge: 'refs/heads/feature/x' });
    expect(target('wip')).toEqual({ remote: 'fork', branch: 'feature/x' });
  });

  it('is its own name with push.default upstream and two merge values', () => {
    git(repo, 'config', 'push.default', 'upstream');
    branchWith('multi', { remote: 'origin', merge: 'refs/heads/one' });
    git(repo, 'config', '--add', 'branch.multi.merge', 'refs/heads/two');
    expect(target('multi')).toEqual({ remote: 'origin', branch: 'multi' });
  });

  it('is its own name with push.default upstream when the upstream is on another remote than the push remote', () => {
    git(repo, 'config', 'push.default', 'upstream');
    branchWith('wip', { remote: 'origin', merge: 'refs/heads/feature/x', pushRemote: 'fork' });
    expect(target('wip')).toEqual({ remote: 'fork', branch: 'wip' });
  });

  it.each(['unset', 'simple', 'current'])('is its own name with push.default %s, whatever it tracks', (mode) => {
    if (mode !== 'unset') git(repo, 'config', 'push.default', mode);
    branchWith('wip', { remote: 'origin', merge: 'refs/heads/main' });
    expect(target('wip')).toEqual({ remote: 'origin', branch: 'wip' });
  });
});
