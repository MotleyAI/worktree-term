import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { inspect } from 'node:util';
import type { ChangeStatus, Worktree } from '../../protocol/index.js';
import { CONFIG, FOR_EACH_REF, parseConfig, parseRefs, pushTarget, type PushTarget } from '../remotes/index.js';
import { addedIdOf } from './added.js';
import { findFolders, isDirectory, type Folders } from './folders.js';
import { codeOf, GitFailure, gitIn, MAX_LISTING_OUTPUT, outputOf, type Git } from './git.js';
import { changeIdOf } from './id.js';
import type { Runner } from './run.js';
import { countTasks } from './tasks.js';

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

/** Those of `candidates` that are directories, and the worktree's git dir. */
const presentWith = async (wt: string, candidates: readonly WatchTarget[]): Promise<WatchTarget[]> => {
  const present = await Promise.all(candidates.map((t) => isDirectory(t.path)));
  return [...candidates.filter((_t, i) => present[i] === true), { path: await gitDirOf(wt), recursive: false }];
};

const FLAT = ['openspec', 'openspec/changes', 'openspec/changes/archive'];

const targetsOf = (wt: string, id: string | null, folders: Folders | null): Promise<WatchTarget[]> => {
  const flat = [...FLAT, ...(id === null ? [] : [`openspec/changes/${id}`])];
  const archived = folders?.archived ?? null;
  const deep = id === null ? [] : ['openspec/specs', ...(archived === null ? [] : [`openspec/changes/archive/${archived}`])];
  return presentWith(wt, [...flat.map((p) => ({ path: join(wt, p), recursive: false })), ...deep.map((p) => ({ path: join(wt, p), recursive: true }))]);
};

/** Where `branch` is pushed, from the repo's refs and configuration. */
const pushTargetOf = async (listing: Git, branch: string): Promise<PushTarget> => {
  const refs = parseRefs((await outputOf(listing, FOR_EACH_REF)).stdout);
  const config = parseConfig((await outputOf(listing, CONFIG, [0, 1])).stdout);
  if (refs === null || config === null) throw new GitFailure('git printed refs or configuration that do not parse');
  return pushTarget(branch, { refs, config });
};

interface Gits {
  git: Git;
  /** Git with the output cap of a listing. */
  listing: Git;
}

/** The state of an archived change from what git knows of the worktree. */
const archivedState = async ({ git, listing }: Gits, branch: string, id: string, archived: string): Promise<ArchivedState> => {
  const paths = changePaths(id, archived);
  const statusArgs = ['status', '--porcelain', '-z', '--untracked-files=all', '--', ...paths];
  const status = await git(...statusArgs);
  if (status.kind === 'overflow') return 'uncommitted';
  codeOf(statusArgs, status, [0]);
  if (status.kind === 'exit' && status.stdout !== '') return 'uncommitted';

  const exists = async (rev: string): Promise<boolean> =>
    (await outputOf(git, ['rev-parse', '--verify', '--quiet', `${rev}^{commit}`], [0, 1])).code === 0;
  const pushedState = async (push: string): Promise<ArchivedState> =>
    (await outputOf(git, ['diff', '--quiet', push, 'HEAD', '--', ...paths], [0, 1])).code === 0 ? 'archived' : 'unpushed';

  const resolved = (await outputOf(git, ['for-each-ref', '--format=%(push)', `refs/heads/${branch}`])).stdout.split('\n')[0] ?? '';
  if (resolved !== '' && (await exists(resolved))) return pushedState(resolved);
  const target = await pushTargetOf(listing, branch);
  const found = `refs/remotes/${target.remote}/${target.branch}`;
  if (resolved === '' && (await exists(found))) return pushedState(found);

  const remoteHead = `refs/remotes/${target.remote}/HEAD`;
  if (!(await exists(remoteHead))) return 'unpushed';
  const active = `openspec/changes/${id}`;
  const archivedPath = `openspec/changes/archive/${archived}`;
  const tree = await outputOf(git, ['ls-tree', '--full-tree', '--name-only', '-z', remoteHead, '--', archivedPath, active]);
  const names = new Set(tree.stdout.split('\0'));
  return names.has(archivedPath) && !names.has(active) ? 'archived' : 'unpushed';
};

/** Change `id`'s entry in worktree `wt`, which has an `openspec/` directory, on `branch`. */
const deriveChange = async (gits: Gits, wt: string, branch: string, id: string, folders: Folders): Promise<Derived> => {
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
    return entry(await archivedState(gits, branch, id, folders.archived));
  } catch (error) {
    if (error instanceof GitFailure) return { ok: false, error: error.message, targets };
    throw error;
  }
};

const hasFolder = (folders: Folders | null): folders is Folders => folders !== null && (folders.active || folders.archived !== null);

/** Derives a worktree's change entry, whether it has `openspec/`, and what to watch for both, from its files and local git data only. */
export const createDerive =
  (run: Runner): Derive =>
  async (worktree, signal) => {
    const { path: wt, branch } = worktree;
    if (worktree.bare) return { ok: true, change: null, openspec: false, targets: [] };
    const root: WatchTarget = { path: wt, recursive: false };
    if (!(await isDirectory(join(wt, 'openspec')))) return { ok: true, change: null, openspec: false, targets: [root] };
    if (worktree.detached || branch === null) return { ok: true, change: null, openspec: true, targets: [root] };
    const gits: Gits = { git: gitIn(run, wt, signal), listing: gitIn(run, wt, signal, MAX_LISTING_OUTPUT) };
    const named = changeIdOf(branch);
    const namedFolders = named === null ? null : await findFolders(wt, named);
    if (named !== null && hasFolder(namedFolders)) return deriveChange(gits, wt, branch, named, namedFolders);
    let added: string | null;
    try {
      added = await addedIdOf(gits, wt);
    } catch (error) {
      if (error instanceof GitFailure) return { ok: false, error: error.message, targets: await targetsOf(wt, named, namedFolders) };
      throw error;
    }
    const addedFolders = added === null ? null : await findFolders(wt, added);
    if (added !== null && addedFolders !== null) return deriveChange(gits, wt, branch, added, addedFolders);
    return { ok: true, change: null, openspec: true, targets: [...(named === null ? [root] : []), ...(await targetsOf(wt, named, namedFolders))] };
  };

/** What to watch of `repo` for every worktree: its common dir, local and remote-tracking refs, packed and reftable refs. */
export const createRepoTargets =
  (run: Runner) =>
  async (repo: string, signal: AbortSignal): Promise<readonly WatchTarget[]> => {
    const common = (await outputOf(gitIn(run, repo, signal), ['rev-parse', '--path-format=absolute', '--git-common-dir'])).stdout.trim();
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
