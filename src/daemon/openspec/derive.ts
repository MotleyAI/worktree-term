import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { inspect } from 'node:util';
import type { ChangeStatus, Worktree } from '../../protocol/index.js';
import { findFolders, isDirectory, type Folders } from './folders.js';
import { changeIdOf } from './id.js';
import type { RunOutcome, Runner } from './run.js';
import { countTasks } from './tasks.js';

const GIT_TIMEOUT_MS = 5000;
/** Most output of a git query; any status output at all means uncommitted, so it may overflow. */
const MAX_GIT_OUTPUT = 64 * 1024;

export interface WatchTarget {
  path: string;
  recursive: boolean;
}

/** A failure carries `targets` when they were found before it. */
export type Derived =
  | { ok: true; change: ChangeStatus | null; openspec: boolean; targets: readonly WatchTarget[] }
  | { ok: false; error: string; targets?: readonly WatchTarget[] };

export type Derive = (worktree: Worktree, signal: AbortSignal) => Promise<Derived>;

type ArchivedState = Exclude<ChangeStatus['state'], 'active' | 'conflict'>;

/** A git query that did not answer. */
class GitFailure extends Error {
  override readonly name = 'GitFailure';
}

const describe = (args: readonly string[], outcome: RunOutcome): string => {
  const command = `git ${args.join(' ')}`;
  switch (outcome.kind) {
    case 'exit':
      return `${command} exited ${String(outcome.code)}: ${outcome.stderr.trim()}`;
    case 'missing':
      return 'git is not on PATH';
    case 'error':
      return `${command} failed: ${outcome.message}`;
    case 'timeout':
      return `${command} timed out`;
    case 'aborted':
      return `${command} aborted`;
    case 'overflow':
      return `${command} printed too much`;
  }
};

const gitIn =
  (run: Runner, cwd: string, signal: AbortSignal) =>
  (...args: string[]): Promise<RunOutcome> =>
    run('git', ['--no-optional-locks', ...args], { cwd, timeoutMs: GIT_TIMEOUT_MS, maxOutput: MAX_GIT_OUTPUT, signal });

/** The exit code of `outcome` when it is one of `codes`; otherwise a GitFailure. */
const codeOf = (args: readonly string[], outcome: RunOutcome, codes: readonly number[]): number => {
  if (outcome.kind === 'exit' && codes.includes(outcome.code)) return outcome.code;
  throw new GitFailure(describe(args, outcome));
};

/** Worktree `wt`'s git dir: `.git` itself, or the admin dir a `.git` file names. */
const gitDirOf = async (wt: string): Promise<string> => {
  const dotGit = join(wt, '.git');
  if (await isDirectory(dotGit)) return dotGit;
  const match = /^gitdir: (.+)$/m.exec(await readFile(dotGit, 'utf8'));
  if (match?.[1] === undefined) throw new Error(`${dotGit} names no git dir`);
  return resolve(wt, match[1].trim());
};

const changePaths = (id: string, archived: string | null): string[] => [
  'openspec/specs',
  `openspec/changes/${id}`,
  ...(archived === null ? [] : [`openspec/changes/archive/${archived}`]),
];

const targetsOf = async (wt: string, id: string, folders: Folders): Promise<WatchTarget[]> => {
  const flat = ['openspec', 'openspec/changes', 'openspec/changes/archive', `openspec/changes/${id}`];
  const deep = ['openspec/specs', ...(folders.archived === null ? [] : [`openspec/changes/archive/${folders.archived}`])];
  const candidates = [...flat.map((p) => ({ path: join(wt, p), recursive: false })), ...deep.map((p) => ({ path: join(wt, p), recursive: true }))];
  const present = await Promise.all(candidates.map((t) => isDirectory(t.path)));
  return [...candidates.filter((_t, i) => present[i] === true), { path: await gitDirOf(wt), recursive: false }];
};

/** The state of an archived change from what git knows of the worktree. */
const archivedState = async (git: ReturnType<typeof gitIn>, branch: string, id: string, archived: string): Promise<ArchivedState> => {
  const paths = changePaths(id, archived);
  const statusArgs = ['status', '--porcelain', '-z', '--untracked-files=all', '--', ...paths];
  const status = await git(...statusArgs);
  if (status.kind === 'overflow') return 'uncommitted';
  codeOf(statusArgs, status, [0]);
  if (status.kind === 'exit' && status.stdout !== '') return 'uncommitted';

  const refArgs = ['for-each-ref', '--format=%(push)\t%(push:remotename)\t%(upstream:remotename)', `refs/heads/${branch}`];
  const ref = await git(...refArgs);
  codeOf(refArgs, ref, [0]);
  const [resolved = '', remoteName = '', upstreamRemote = ''] = (ref.kind === 'exit' ? ref.stdout : '').split('\n')[0]?.split('\t') ?? [];
  const exists = async (rev: string): Promise<boolean> => {
    const args = ['rev-parse', '--verify', '--quiet', `${rev}^{commit}`];
    return codeOf(args, await git(...args), [0, 1]) === 0;
  };
  // git resolves no push ref for `simple` in a triangular setup, though `git push` then pushes as `current`.
  const triangular = async (): Promise<boolean> => {
    if (remoteName === '' || remoteName === upstreamRemote) return false;
    const args = ['config', '--get', 'push.default'];
    const outcome = await git(...args);
    if (codeOf(args, outcome, [0, 1]) === 1) return true;
    return outcome.kind === 'exit' && outcome.stdout.trim() === 'simple';
  };
  const push = resolved === '' && (await triangular()) ? `refs/remotes/${remoteName}/${branch}` : resolved;

  if (push !== '' && (await exists(push))) {
    const args = ['diff', '--quiet', push, 'HEAD', '--', ...paths];
    return codeOf(args, await git(...args), [0, 1]) === 0 ? 'archived' : 'unpushed';
  }
  const remoteHead = `refs/remotes/${remoteName === '' ? 'origin' : remoteName}/HEAD`;
  if (!(await exists(remoteHead))) return 'unpushed';
  const active = `openspec/changes/${id}`;
  const archivedPath = `openspec/changes/archive/${archived}`;
  const treeArgs = ['ls-tree', '--full-tree', '--name-only', '-z', remoteHead, '--', archivedPath, active];
  const tree = await git(...treeArgs);
  codeOf(treeArgs, tree, [0]);
  const names = new Set((tree.kind === 'exit' ? tree.stdout : '').split('\0'));
  return names.has(archivedPath) && !names.has(active) ? 'archived' : 'unpushed';
};

/** Change `id`'s entry in worktree `wt`, which has an `openspec/` directory, on `branch`. */
const deriveChange = async (git: ReturnType<typeof gitIn>, wt: string, branch: string, id: string, folders: Folders): Promise<Derived> => {
  const targets = await targetsOf(wt, id, folders);
  const entry = (state: ChangeStatus['state'], tasks: ChangeStatus['tasks'] = null): Derived => ({
    ok: true,
    change: { worktree: wt, id, state, tasks },
    openspec: true,
    targets,
  });
  if (folders.active && folders.archived !== null) return entry('conflict');
  if (folders.active) {
    try {
      return entry('active', await countTasks(join(wt, 'openspec', 'changes', id, 'tasks.md')));
    } catch (error) {
      return { ok: false, error: `cannot read tasks.md: ${error instanceof Error ? error.message : inspect(error)}`, targets };
    }
  }
  if (folders.archived === null) return { ok: true, change: null, openspec: true, targets };
  try {
    return entry(await archivedState(git, branch, id, folders.archived));
  } catch (error) {
    if (error instanceof GitFailure) return { ok: false, error: error.message, targets };
    throw error;
  }
};

/** Derives a worktree's change entry, whether it has `openspec/`, and what to watch for both, from its files and local git data only. */
export const createDerive =
  (run: Runner): Derive =>
  async (worktree, signal) => {
    const { path: wt, branch } = worktree;
    if (worktree.bare) return { ok: true, change: null, openspec: false, targets: [] };
    const root: WatchTarget = { path: wt, recursive: false };
    const id = worktree.detached ? null : changeIdOf(branch);
    if (id === null || branch === null) return { ok: true, change: null, openspec: await isDirectory(join(wt, 'openspec')), targets: [root] };
    const folders = await findFolders(wt, id);
    if (folders === null) return { ok: true, change: null, openspec: false, targets: [root] };
    return deriveChange(gitIn(run, wt, signal), wt, branch, id, folders);
  };

/** What to watch of `repo` for every worktree: its common dir, local and remote-tracking refs, packed and reftable refs. */
export const createRepoTargets =
  (run: Runner) =>
  async (repo: string, signal: AbortSignal): Promise<readonly WatchTarget[]> => {
    const args = ['rev-parse', '--path-format=absolute', '--git-common-dir'];
    const outcome = await gitIn(run, repo, signal)(...args);
    codeOf(args, outcome, [0]);
    const common = (outcome.kind === 'exit' ? outcome.stdout : '').trim();
    const candidates: WatchTarget[] = [
      { path: common, recursive: false },
      { path: join(common, 'refs'), recursive: false },
      { path: join(common, 'refs', 'heads'), recursive: true },
      { path: join(common, 'refs', 'remotes'), recursive: true },
      { path: join(common, 'reftable'), recursive: false },
    ];
    const present = await Promise.all(candidates.map((t) => isDirectory(t.path)));
    return candidates.filter((_t, i) => present[i] === true);
  };
