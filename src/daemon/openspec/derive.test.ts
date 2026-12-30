import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChangeStatus, Worktree } from '../../protocol/index.js';
import { createDerive, createRepoTargets, type Derived } from './derive.js';
import type { RunOptions, RunOutcome, Runner } from './run.js';

const ID = 'dev-1-foo';
const BRANCH = `egor/${ID}`;
const ARCHIVED = `2026-12-16-${ID}`;
const ACTIVE_PATH = `openspec/changes/${ID}`;
const ARCHIVED_PATH = `openspec/changes/archive/${ARCHIVED}`;
const CHANGE_PATHS = ['openspec/specs', ACTIVE_PATH, ARCHIVED_PATH];

/** What the scripted git knows of the repo. */
interface World {
  /** `git status --porcelain` output for the change paths. */
  status: string;
  /** How status ends instead of exiting 0. */
  statusFails: 'overflow' | 'timeout' | 'fail' | null;
  /** The branch's push ref as git names it, `''` without one. */
  push: string;
  /** Existing refs, each with the directories its tree holds. */
  refs: Map<string, readonly string[]>;
  /** Each remote's default branch, the target of `refs/remotes/<r>/HEAD`. */
  heads: Map<string, string>;
  config: Map<string, string>;
  /** The configured remotes' names. */
  remotes: string[];
  /** Paths whose content differs between HEAD and the push ref. */
  differs: string[];
  gitDir: string;
  commonDir: string;
}

interface Call {
  args: readonly string[];
  options: RunOptions;
}

let root: string;
let wt: string;
let world: World;
let calls: Call[];
/** Calls the script cannot answer or that break a rule every git call obeys. */
let violations: string[];
let signal: AbortSignal;

const shaOf = (ref: string): string => {
  let hash = 0;
  for (const c of ref) hash = (hash * 31 + c.charCodeAt(0)) >>> 0;
  return hash.toString(16).padStart(8, '0').repeat(5);
};

const exit = (code: number, stdout = '', stderr = ''): RunOutcome => ({ kind: 'exit', code, stdout, stderr });

/** Strips pathspec magic and a leading `./`. */
const plainPath = (path: string): string => path.replace(/^:\([^)]*\)/, '').replace(/^\.\//, '').replace(/\/$/, '');

/** The paths after `--`. */
const pathspec = (args: readonly string[]): string[] => {
  const at = args.indexOf('--');
  return at < 0 ? [] : args.slice(at + 1).map(plainPath);
};

/** The ref a revision names, `HEAD` for HEAD, or null when it names nothing. */
const resolve = (rev: string): string | null => {
  const name = rev.replace(/\^\{[a-z]*\}$/, '');
  if (name === 'HEAD' || name === `refs/heads/${BRANCH}` || name === BRANCH) return 'HEAD';
  const remoteHead = /^(?:refs\/remotes\/)?([^/]+)\/HEAD$/.exec(name);
  if (remoteHead !== null) {
    const target = world.heads.get(remoteHead[1] ?? '');
    return target !== undefined && world.refs.has(target) ? target : null;
  }
  for (const ref of world.refs.keys()) if (ref === name || shaOf(ref) === name || ref === `refs/remotes/${name}`) return ref;
  return null;
};

const treeOf = (ref: string): readonly string[] => world.refs.get(ref) ?? [];

/** Whether `rev:path` names a tree entry. */
const holds = (spec: string): boolean => {
  const at = spec.indexOf(':');
  const ref = resolve(spec.slice(0, at));
  return ref !== null && ref !== 'HEAD' && treeOf(ref).includes(plainPath(spec.slice(at + 1)));
};

const pushRemote = (): string =>
  world.config.get(`branch.${BRANCH}.pushRemote`) ?? world.config.get('remote.pushDefault') ?? world.config.get(`branch.${BRANCH}.remote`) ?? '';

/** The branch, every remote-tracking branch and every remote's HEAD, as `for-each-ref` lists those under its patterns. */
const forEachRef = (args: readonly string[]): RunOutcome => {
  const format = args.find((a) => a.startsWith('--format='))?.slice('--format='.length) ?? '%(refname)';
  const patterns = args.slice(1).filter((a) => !a.startsWith('-'));
  const local = `refs/heads/${BRANCH}`;
  const remoteHeads = [...world.heads].filter(([, target]) => world.refs.has(target)).map(([remote]) => `refs/remotes/${remote}/HEAD`);
  const refs = [local, ...[...world.refs.keys()].filter((ref) => ref.startsWith('refs/remotes/')), ...remoteHeads].filter(
    (ref) => patterns.length === 0 || patterns.some((p) => ref === p || ref.startsWith(`${p.replace(/\/$/, '')}/`)),
  );
  const line = (ref: string): string =>
    format
      .replaceAll('%00', '\0')
      .replaceAll('%(push:remotename)', ref === local ? pushRemote() : '')
      .replaceAll('%(upstream:remotename)', ref === local ? (world.config.get(`branch.${BRANCH}.remote`) ?? '') : '')
      .replaceAll('%(push)', ref === local ? world.push : '')
      .replaceAll('%(refname)', ref)
      .replaceAll('%(objectname)', shaOf(ref === local ? 'HEAD' : ref));
  return exit(0, refs.map((ref) => `${line(ref)}\n`).join(''));
};

/** A config key as git prints it: section and variable in lower case. */
const printedKey = (key: string): string => {
  const first = key.indexOf('.');
  const last = key.lastIndexOf('.');
  return key.slice(0, first).toLowerCase() + key.slice(first, last) + key.slice(last).toLowerCase();
};

/** Every entry whose key matches the pattern, each remote having a URL. */
const configRegexp = (args: readonly string[]): RunOutcome => {
  const pattern = new RegExp(args.filter((a) => !a.startsWith('-')).at(-1) ?? '');
  const entries = [...world.remotes.map((r): [string, string] => [`remote.${r}.url`, `https://example.com/${r}.git`]), ...world.config]
    .map(([key, value]): [string, string] => [printedKey(key), value])
    .filter(([key]) => pattern.test(key));
  if (entries.length === 0) return exit(1);
  const nul = args.includes('-z');
  return exit(0, entries.map(([key, value]) => (nul ? `${key}\n${value}\0` : `${key} ${value}\n`)).join(''));
};

const config = (args: readonly string[]): RunOutcome => {
  if (args.includes('--get-regexp')) return configRegexp(args);
  const key = args.find((a) => /^(branch|remote|push)\./.test(a));
  if (key === undefined) return unscripted(args);
  const value = world.config.get(key);
  return value === undefined ? exit(1) : exit(0, `${value}\n`);
};

const revParse = (args: readonly string[]): RunOutcome => {
  if (args.includes('--verify')) {
    const rev = args.filter((a) => !a.startsWith('-')).at(-1) ?? '';
    const ok = rev.includes(':') ? holds(rev) : resolve(rev) !== null;
    return ok ? exit(0, `${shaOf(rev)}\n`) : exit(args.includes('--quiet') || args.includes('-q') ? 1 : 128);
  }
  if (args.includes('--symbolic-full-name')) {
    const rev = args.filter((a) => !a.startsWith('-')).at(-1) ?? '';
    if (rev.endsWith('@{push}')) return world.push !== '' && world.refs.has(world.push) ? exit(0, `${world.push}\n`) : exit(128);
    return unscripted(args);
  }
  const lines: string[] = [];
  for (const arg of args) {
    if (arg === '--git-dir' || arg === '--absolute-git-dir') lines.push(world.gitDir);
    else if (arg === '--git-common-dir') lines.push(world.commonDir);
    else if (arg === '--show-toplevel') lines.push(wt);
  }
  return lines.length === 0 ? unscripted(args) : exit(0, `${lines.join('\n')}\n`);
};

const mergeBase = (args: readonly string[]): RunOutcome => {
  const revs = args.slice(1).filter((a) => !a.startsWith('-'));
  const resolved = revs.map(resolve);
  const base = resolved.find((ref) => ref !== null && ref !== 'HEAD');
  return revs.length < 2 || resolved.includes(null) ? exit(1) : exit(0, `${shaOf(base ?? 'HEAD')}\n`);
};

const symbolicRef = (args: readonly string[]): RunOutcome => {
  const name = args.filter((a) => !a.startsWith('-')).at(-1) ?? '';
  const remote = /^refs\/remotes\/([^/]+)\/HEAD$/.exec(name)?.[1];
  const target = remote === undefined ? undefined : world.heads.get(remote);
  return target === undefined ? exit(args.includes('-q') || args.includes('--quiet') ? 1 : 128) : exit(0, `${target}\n`);
};

const showRef = (args: readonly string[]): RunOutcome => {
  const refs = args.filter((a) => !a.startsWith('-'));
  const found = refs.filter((r) => resolve(r) !== null && resolve(r) !== 'HEAD');
  return found.length === refs.length ? exit(0, found.map((r) => `${shaOf(r)} ${r}\n`).join('')) : exit(args.includes('--quiet') || args.includes('-q') ? 1 : 128);
};

const lsTree = (args: readonly string[]): RunOutcome => {
  const at = args.indexOf('ls-tree');
  const operands = args.slice(at + 1).filter((a) => a !== '--' && !a.startsWith('-'));
  const [treeish = '', ...asked] = operands;
  const colon = treeish.indexOf(':');
  const ref = resolve(colon < 0 ? treeish : treeish.slice(0, colon));
  if (ref === null || ref === 'HEAD') return exit(128, '', `fatal: Not a valid object name ${treeish}\n`);
  const prefix = colon < 0 ? '' : plainPath(treeish.slice(colon + 1));
  const tree = treeOf(ref);
  const names = prefix === '' ? asked.map(plainPath).filter((p) => tree.includes(p)) : tree.filter((p) => p.startsWith(`${prefix}/`)).map((p) => p.slice(prefix.length + 1)).filter((p) => !p.includes('/'));
  const nameOnly = args.includes('--name-only') || args.includes('--name-status');
  const sep = args.includes('-z') ? '\0' : '\n';
  return exit(0, names.map((p) => (nameOnly ? `${p}${sep}` : `040000 tree ${shaOf(p)}\t${p}${sep}`)).join(''));
};

const catFile = (args: readonly string[]): RunOutcome => {
  const spec = args.filter((a) => !a.startsWith('-')).at(-1) ?? '';
  const ok = holds(spec);
  if (args.includes('-e')) return exit(ok ? 0 : 128);
  if (args.includes('-t')) return ok ? exit(0, 'tree\n') : exit(128);
  return unscripted(args);
};

const diff = (args: readonly string[]): RunOutcome => {
  const revs = args
    .slice(args.indexOf('diff') + 1, args.includes('--') ? args.indexOf('--') : undefined)
    .filter((a) => !a.startsWith('-'))
    .flatMap((a) => a.split(/\.{2,3}/));
  if (revs.length !== 2 || revs.some((r) => resolve(r) === null)) return exit(128, '', `fatal: bad revision '${revs.join(' ')}'\n`);
  if (!args.includes('--quiet') && !args.includes('--exit-code')) return unscripted(args);
  const asked = pathspec(args);
  const under = (path: string, spec: string): boolean => path === spec || path.startsWith(`${spec}/`) || spec.startsWith(`${path}/`);
  const differ = world.differs.some((path) => asked.length === 0 || asked.some((spec) => under(path, spec)));
  return exit(differ ? 1 : 0);
};

const status = (): RunOutcome => {
  switch (world.statusFails) {
    case 'overflow':
      return { kind: 'overflow' };
    case 'timeout':
      return { kind: 'timeout' };
    case 'fail':
      return exit(128, '', 'fatal: index file corrupt\n');
    case null:
      return exit(0, world.status);
  }
};

function unscripted(args: readonly string[]): RunOutcome {
  violations.push(`unscripted: git ${args.join(' ')}`);
  return { kind: 'error', message: 'unscripted' };
}

/** The subcommand's index after git's global options. */
const subcommandAt = (args: readonly string[]): number => {
  let i = 0;
  while (i < args.length && (args[i] ?? '').startsWith('-')) i += args[i] === '-c' || args[i] === '-C' ? 2 : 1;
  return i;
};

const run: Runner = (command, args, options) => {
  calls.push({ args, options });
  if (command !== 'git') violations.push(`ran ${command}`);
  const at = subcommandAt(args);
  if (!args.slice(0, at).includes('--no-optional-locks')) violations.push(`without --no-optional-locks: git ${args.join(' ')}`);
  const rest = args.slice(at);
  const answers: Record<string, () => RunOutcome> = {
    status,
    'for-each-ref': () => forEachRef(rest),
    config: () => config(rest),
    'rev-parse': () => revParse(rest),
    'merge-base': () => mergeBase(rest),
    'symbolic-ref': () => symbolicRef(rest),
    'show-ref': () => showRef(rest),
    'ls-tree': () => lsTree(rest),
    'cat-file': () => catFile(rest),
    diff: () => diff(rest),
  };
  const answer = answers[rest[0] ?? ''];
  return Promise.resolve(answer === undefined ? unscripted(args) : answer());
};

const worktree = (fields: Partial<Worktree> = {}): Worktree => ({
  path: wt,
  head: 'a'.repeat(40),
  branch: BRANCH,
  detached: false,
  locked: false,
  prunable: false,
  bare: false,
  main: false,
  ...fields,
});

const dir = (...parts: string[]): void => {
  mkdirSync(join(wt, ...parts), { recursive: true });
};

const activeFolder = (tasks?: string): void => {
  dir(ACTIVE_PATH);
  if (tasks !== undefined) writeFileSync(join(wt, ACTIVE_PATH, 'tasks.md'), tasks);
};

const archivedFolder = (name = ARCHIVED): void => {
  dir('openspec', 'changes', 'archive', name);
  dir('openspec', 'specs');
};

const derive = (w: Worktree = worktree()): Promise<Derived> => createDerive(run)(w, signal);

const changeOf = async (w?: Worktree): Promise<ChangeStatus | null> => {
  const derived = await derive(w);
  if (!derived.ok) throw new Error(`derive failed: ${derived.error}`);
  return derived.change;
};

const stateOf = async (w?: Worktree): Promise<ChangeStatus['state'] | null> => (await changeOf(w))?.state ?? null;

const callsOf = (subcommand: string): Call[] => calls.filter((c) => c.args[subcommandAt(c.args)] === subcommand);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'wtd-derive-'));
  wt = join(root, 'wt');
  mkdirSync(wt);
  const admin = join(root, 'repo', '.git', 'worktrees', 'wt');
  mkdirSync(admin, { recursive: true });
  writeFileSync(join(wt, '.git'), `gitdir: ${admin}\n`);
  world = {
    status: '',
    statusFails: null,
    push: `refs/remotes/origin/${BRANCH}`,
    refs: new Map([[`refs/remotes/origin/${BRANCH}`, [ARCHIVED_PATH]]]),
    heads: new Map(),
    config: new Map([
      [`branch.${BRANCH}.remote`, 'origin'],
      [`branch.${BRANCH}.merge`, `refs/heads/${BRANCH}`],
    ]),
    remotes: ['origin', 'fork', 'up', 'mine'],
    differs: [],
    gitDir: admin,
    commonDir: join(root, 'repo', '.git'),
  };
  calls = [];
  violations = [];
  signal = new AbortController().signal;
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  expect(violations).toEqual([]);
});

describe('no entry', () => {
  it('without an openspec directory', async () => {
    expect(await changeOf()).toBeNull();
  });

  it('without either folder', async () => {
    dir('openspec', 'changes', 'archive', '2026-12-16-dev-2-bar');
    expect(await changeOf()).toBeNull();
  });

  it.each([
    ['detached', { branch: null, detached: true }],
    ['bare', { bare: true }],
  ] as const)('when %s', async (_name, fields) => {
    activeFolder('- [x] a\n');
    expect(await changeOf(worktree(fields))).toBeNull();
  });

  it('for a branch whose id is not looked up', async () => {
    dir('openspec', 'changes', 'DEV-3-Baz');
    expect(await changeOf(worktree({ branch: 'egor/DEV-3-Baz' }))).toBeNull();
  });
});

describe('active and conflict', () => {
  it('counts the tasks of an active change', async () => {
    activeFolder(`${'- [x] done\n'.repeat(7)}- [ ] open\n- [ ] open\n`);
    expect(await changeOf()).toEqual({ worktree: wt, id: ID, state: 'active', tasks: { done: 7, total: 9 } });
  });

  it('counts 0 of 0 without a tasks.md', async () => {
    activeFolder();
    expect(await changeOf()).toEqual({ worktree: wt, id: ID, state: 'active', tasks: { done: 0, total: 0 } });
  });

  it('takes the id of a branch without a user segment', async () => {
    dir('openspec', 'changes', 'dev-2-bar');
    expect(await changeOf(worktree({ branch: 'dev_2_bar' }))).toEqual({
      worktree: wt,
      id: 'dev-2-bar',
      state: 'active',
      tasks: { done: 0, total: 0 },
    });
  });

  it('reports a conflict when both folders exist, whatever git says', async () => {
    activeFolder('- [x] a\n');
    archivedFolder();
    world.status = ' M openspec/specs/web/spec.md\0';
    expect(await changeOf()).toEqual({ worktree: wt, id: ID, state: 'conflict', tasks: null });
  });
});

describe('uncommitted', () => {
  beforeEach(() => {
    archivedFolder();
  });

  it.each([
    ['a modified spec', ' M openspec/specs/web/spec.md\0'],
    ['an untracked archived file', `?? ${ARCHIVED_PATH}/tasks.md\0`],
    ['a staged deletion of the active folder', `D  ${ACTIVE_PATH}/tasks.md\0`],
    ['a rename record', `R  ${ARCHIVED_PATH}/tasks.md\0${ACTIVE_PATH}/tasks.md\0`],
  ])('with %s', async (_name, output) => {
    world.status = output;
    expect(await changeOf()).toEqual({ worktree: wt, id: ID, state: 'uncommitted', tasks: null });
  });

  it('when status output overflows its cap', async () => {
    world.statusFails = 'overflow';
    expect(await stateOf()).toBe('uncommitted');
  });

  it('asks status about the change paths, untracked files included', async () => {
    await derive();
    const [call] = callsOf('status');
    expect(call?.args).toEqual(expect.arrayContaining(['--untracked-files=all']));
    expect(call?.args.some((a) => a.startsWith('--porcelain'))).toBe(true);
    expect(pathspec(call?.args ?? [])).toEqual(expect.arrayContaining(CHANGE_PATHS));
  });

  it('asks about the newest archive', async () => {
    archivedFolder('2026-11-01-dev-1-foo');
    await derive();
    const asked = pathspec(callsOf('status')[0]?.args ?? []);
    expect(asked).toContain(ARCHIVED_PATH);
    expect(asked).not.toContain('openspec/changes/archive/2026-11-01-dev-1-foo');
  });
});

describe('with a push ref', () => {
  beforeEach(() => {
    archivedFolder();
  });

  it('is archived when HEAD and the push ref hold the same change paths', async () => {
    expect(await changeOf()).toEqual({ worktree: wt, id: ID, state: 'archived', tasks: null });
  });

  it('is unpushed when they differ', async () => {
    world.differs = ['openspec/specs/web/spec.md'];
    expect(await stateOf()).toBe('unpushed');
  });

  it('is unpushed when only the archived folder differs', async () => {
    world.differs = [`${ARCHIVED_PATH}/tasks.md`];
    expect(await stateOf()).toBe('unpushed');
  });

  it('is archived when only paths outside the change differ', async () => {
    world.differs = ['src/x.ts', 'openspec/changes/archive/2026-11-01-dev-1-foo/tasks.md'];
    expect(await stateOf()).toBe('archived');
  });

  it('compares HEAD with the push ref at the change paths only', async () => {
    await derive();
    const [call] = callsOf('diff');
    expect(call?.args.some((a) => a.split(/\.{2,3}/).includes('HEAD'))).toBe(true);
    expect(call?.args.some((a) => a.split(/\.{2,3}/).some((r) => resolve(r) === world.push))).toBe(true);
    expect(pathspec(call?.args ?? [])).toEqual(expect.arrayContaining(CHANGE_PATHS));
    expect(pathspec(call?.args ?? []).every((p) => CHANGE_PATHS.includes(p))).toBe(true);
  });

  it("takes git's push ref on another remote", async () => {
    world.push = `refs/remotes/fork/${BRANCH}`;
    world.refs.set(world.push, [ARCHIVED_PATH]);
    world.config.set(`branch.${BRANCH}.pushRemote`, 'fork');
    expect(await stateOf()).toBe('archived');
    expect(callsOf('diff')[0]?.args.some((a) => a.split(/\.{2,3}/).some((r) => resolve(r) === world.push))).toBe(true);
  });
});

describe('a push ref git does not resolve', () => {
  const FORK_REF = `refs/remotes/fork/${BRANCH}`;

  beforeEach(() => {
    archivedFolder();
    world.push = '';
    world.refs.set(FORK_REF, [ARCHIVED_PATH]);
    world.config.set(`branch.${BRANCH}.pushRemote`, 'fork');
  });

  it.each([
    ['unset', undefined],
    ['simple', 'simple'],
  ])('takes the push remote’s branch with push.default %s', async (_name, mode) => {
    if (mode !== undefined) world.config.set('push.default', mode);
    expect(await stateOf()).toBe('archived');
    expect(callsOf('diff')[0]?.args.some((a) => a.split(/\.{2,3}/).some((r) => resolve(r) === FORK_REF))).toBe(true);
  });

  it('is unpushed when HEAD and the push remote’s branch differ', async () => {
    world.differs = ['openspec/specs/web/spec.md'];
    expect(await stateOf()).toBe('unpushed');
  });

  it.each(['nothing', 'upstream', 'current', 'matching'])('takes the push remote’s branch with push.default %s too', async (mode) => {
    world.config.set('push.default', mode);
    expect(await stateOf()).toBe('archived');
    expect(callsOf('diff')[0]?.args.some((a) => a.split(/\.{2,3}/).some((r) => resolve(r) === FORK_REF))).toBe(true);
  });

  it('takes the branch of its own name on the upstream’s remote when that is the push remote', async () => {
    const originRef = `refs/remotes/origin/${BRANCH}`;
    world.config.delete(`branch.${BRANCH}.pushRemote`);
    world.refs.set(originRef, [ARCHIVED_PATH]);
    expect(await stateOf()).toBe('archived');
    expect(callsOf('diff')[0]?.args.some((a) => a.split(/\.{2,3}/).some((r) => resolve(r) === originRef))).toBe(true);
  });
});

describe('without a push ref', () => {
  const remoteMain = (remote: string, tree: readonly string[]): void => {
    world.refs.set(`refs/remotes/${remote}/main`, tree);
    world.heads.set(remote, `refs/remotes/${remote}/main`);
  };

  beforeEach(() => {
    archivedFolder();
    world.push = '';
    world.refs.clear();
  });

  it("is archived when the remote's default branch holds the archive and lacks the active folder", async () => {
    remoteMain('origin', [ARCHIVED_PATH, 'openspec/specs']);
    expect(await changeOf()).toEqual({ worktree: wt, id: ID, state: 'archived', tasks: null });
  });

  it('is archived when git names a push ref that no longer exists, deleted after merge and pruned', async () => {
    world.push = `refs/remotes/origin/${BRANCH}`;
    remoteMain('origin', [ARCHIVED_PATH]);
    expect(await stateOf()).toBe('archived');
  });

  it('is unpushed when the default branch lacks the archive', async () => {
    remoteMain('origin', ['openspec/specs']);
    expect(await stateOf()).toBe('unpushed');
  });

  it('is unpushed when the default branch holds the active folder too', async () => {
    remoteMain('origin', [ARCHIVED_PATH, ACTIVE_PATH]);
    expect(await stateOf()).toBe('unpushed');
  });

  it("is unpushed when the remote's HEAD is not set", async () => {
    world.refs.set('refs/remotes/origin/main', [ARCHIVED_PATH]);
    expect(await stateOf()).toBe('unpushed');
  });

  it('is unpushed when the default branch holds only an older archive', async () => {
    remoteMain('origin', ['openspec/changes/archive/2026-11-01-dev-1-foo']);
    expect(await stateOf()).toBe('unpushed');
  });

  const remotes: readonly (readonly [string, Record<string, string>, string])[] = [
    ['branch.<b>.pushRemote', { [`branch.${BRANCH}.pushRemote`]: 'fork', 'remote.pushDefault': 'up', [`branch.${BRANCH}.remote`]: 'mine' }, 'fork'],
    ['remote.pushDefault', { 'remote.pushDefault': 'up', [`branch.${BRANCH}.remote`]: 'mine' }, 'up'],
    ['branch.<b>.remote', { [`branch.${BRANCH}.remote`]: 'mine' }, 'mine'],
    ['origin without any', {}, 'origin'],
  ];

  it.each(remotes)('takes the remote from %s', async (_name, settings, chosen) => {
    world.config = new Map(Object.entries(settings));
    for (const remote of ['origin', 'fork', 'up', 'mine']) remoteMain(remote, remote === chosen ? [ARCHIVED_PATH] : []);
    expect(await stateOf()).toBe('archived');
    for (const remote of ['origin', 'fork', 'up', 'mine']) remoteMain(remote, remote === chosen ? [] : [ARCHIVED_PATH]);
    expect(await stateOf()).toBe('unpushed');
  });
});

describe('git calls', () => {
  beforeEach(() => {
    archivedFolder();
  });

  it('run in the worktree with --no-optional-locks, bounded to 5 s and in output, with the signal', async () => {
    await derive();
    world.push = '';
    await derive();
    expect(calls.length).toBeGreaterThan(0);
    for (const { options } of calls) {
      expect(options.cwd).toBe(wt);
      expect(options.timeoutMs).toBe(5000);
      expect(Number.isFinite(options.maxOutput)).toBe(true);
      expect(options.maxOutput).toBeGreaterThan(0);
      expect(options.signal).toBe(signal);
    }
  });

  it('fail the derivation when tasks.md cannot be read, keeping its watch targets', async () => {
    rmSync(join(wt, 'openspec', 'changes', 'archive'), { recursive: true });
    activeFolder();
    dir(ACTIVE_PATH, 'tasks.md');
    const derived = await derive();
    expect(derived.ok).toBe(false);
    expect(derived.targets).toContainEqual({ path: join(wt, ACTIVE_PATH), recursive: false });
  });

  it('are not needed for an active change', async () => {
    rmSync(join(wt, 'openspec', 'changes', 'archive'), { recursive: true });
    activeFolder('- [ ] a\n');
    await derive();
    expect(callsOf('status')).toEqual([]);
    expect(callsOf('diff')).toEqual([]);
  });

  it.each(['fail', 'timeout'] as const)('fail the derivation when status ends in %s, keeping its watch targets', async (outcome) => {
    world.statusFails = outcome;
    const derived = await derive();
    expect(derived.ok).toBe(false);
    expect(derived.targets).toContainEqual({ path: join(wt, ARCHIVED_PATH), recursive: true });
  });
});

describe('watch targets', () => {
  const target = (path: string, recursive: boolean) => ({ path: join(wt, path), recursive });

  const targetsOf = async (): Promise<readonly { path: string; recursive: boolean }[]> => {
    const derived = await derive();
    if (!derived.ok) throw new Error(`derive failed: ${derived.error}`);
    return derived.targets;
  };

  it("include the openspec directories, the active folder, specs and the linked worktree's admin dir", async () => {
    activeFolder();
    dir('openspec', 'specs');
    dir('openspec', 'changes', 'archive');
    expect(await targetsOf()).toEqual(
      expect.arrayContaining([
        target('openspec', false),
        target('openspec/changes', false),
        target('openspec/changes/archive', false),
        target(ACTIVE_PATH, false),
        target('openspec/specs', true),
        { path: world.gitDir, recursive: false },
      ]),
    );
  });

  it('include the archived folder recursively, and no other archive', async () => {
    archivedFolder();
    archivedFolder('2026-11-01-dev-1-foo');
    const targets = await targetsOf();
    expect(targets).toContainEqual(target(ARCHIVED_PATH, true));
    expect(targets.some((t) => t.path.endsWith('2026-11-01-dev-1-foo'))).toBe(false);
    expect(targets.some((t) => t.path === join(wt, 'openspec/changes/archive') && t.recursive)).toBe(false);
  });

  it('watch nothing recursively but specs and the archived folder', async () => {
    activeFolder();
    archivedFolder();
    const recursive = (await targetsOf()).filter((t) => t.recursive).map((t) => t.path);
    expect(recursive.sort()).toEqual([join(wt, ARCHIVED_PATH), join(wt, 'openspec/specs')].sort());
  });

  it('include the common dir for a main worktree', async () => {
    rmSync(join(wt, '.git'));
    mkdirSync(join(wt, '.git'));
    world.gitDir = join(wt, '.git');
    world.commonDir = world.gitDir;
    activeFolder();
    const derived = await createDerive(run)(worktree({ main: true }), signal);
    if (!derived.ok) throw new Error(`derive failed: ${derived.error}`);
    expect(derived.targets).toContainEqual({ path: join(wt, '.git'), recursive: false });
  });
});

describe('repo watch targets', () => {
  const targets = (): Promise<readonly { path: string; recursive: boolean }[]> =>
    createRepoTargets(run)(join(root, 'repo'), signal);

  beforeEach(() => {
    for (const sub of ['refs/heads', 'refs/remotes']) mkdirSync(join(world.commonDir, sub), { recursive: true });
  });

  it("watch the common dir itself, for packed-refs and the main worktree's index and HEAD, and its refs recursively", async () => {
    expect(await targets()).toEqual(
      expect.arrayContaining([
        { path: world.commonDir, recursive: false },
        { path: join(world.commonDir, 'refs', 'heads'), recursive: true },
        { path: join(world.commonDir, 'refs', 'remotes'), recursive: true },
      ]),
    );
  });

  it('watch reftable/ of a reftable repository', async () => {
    mkdirSync(join(world.commonDir, 'reftable'));
    expect(await targets()).toContainEqual({ path: join(world.commonDir, 'reftable'), recursive: false });
  });

  it('watch nothing else recursively', async () => {
    const recursive = (await targets()).filter((t) => t.recursive).map((t) => t.path);
    expect(recursive.sort()).toEqual([join(world.commonDir, 'refs', 'heads'), join(world.commonDir, 'refs', 'remotes')].sort());
  });
});

describe('openspec directory', () => {
  const derived = async (w?: Worktree): Promise<Extract<Derived, { ok: true }>> => {
    const result = await derive(w);
    if (!result.ok) throw new Error(`derive failed: ${result.error}`);
    return result;
  };

  const UNLOOKED: readonly (readonly [string, Partial<Worktree>])[] = [
    ['detached', { branch: null, detached: true }],
    ['on egor/DEV-3-Baz', { branch: 'egor/DEV-3-Baz' }],
    ['on egor/archive', { branch: 'egor/archive' }],
  ];

  it('is reported for a worktree on a branch without a change', async () => {
    dir('openspec');
    expect(await derived()).toMatchObject({ change: null, openspec: true });
  });

  it('is not reported without one', async () => {
    expect(await derived()).toMatchObject({ change: null, openspec: false });
  });

  it('is reported beside an active change', async () => {
    activeFolder('- [x] a\n');
    expect(await derived()).toMatchObject({ change: { state: 'active' }, openspec: true });
  });

  it('is reported beside an archived change', async () => {
    archivedFolder();
    expect(await derived()).toMatchObject({ change: { state: 'archived' }, openspec: true });
  });

  it.each(UNLOOKED)('is reported for a worktree %s, without git and without an entry', async (_name, fields) => {
    dir('openspec', 'changes', 'DEV-3-Baz');
    expect(await derived(worktree(fields))).toMatchObject({ change: null, openspec: true });
    expect(calls).toEqual([]);
  });

  it.each(UNLOOKED)('is not reported for a worktree %s without one', async (_name, fields) => {
    expect(await derived(worktree(fields))).toMatchObject({ change: null, openspec: false });
  });

  it('is never reported for a bare worktree', async () => {
    activeFolder('- [x] a\n');
    expect(await derived(worktree({ bare: true, branch: null }))).toMatchObject({ change: null, openspec: false });
  });

  it.each(UNLOOKED)('watches the root of a worktree %s, with or without the directory', async (_name, fields) => {
    expect((await derived(worktree(fields))).targets).toContainEqual({ path: wt, recursive: false });
    dir('openspec');
    expect((await derived(worktree(fields))).targets).toContainEqual({ path: wt, recursive: false });
  });

  it('watches the root of a worktree on a branch without the directory', async () => {
    expect((await derived()).targets).toContainEqual({ path: wt, recursive: false });
  });
});
