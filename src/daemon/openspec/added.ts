import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { isMissing } from './folders.js';
import { GitFailure, outputOf, type Git } from './git.js';
import { isChangeId } from './id.js';

const CHANGES = 'openspec/changes';
const ARCHIVE = `${CHANGES}/archive`;
const ORIGIN_HEAD = 'refs/remotes/origin/HEAD';
const DATE = /^\d{4}-\d{2}-\d{2}-/;
const DATE_LENGTH = 11;
const TREE_ENTRY = /^\d+ (\w+) [0-9a-f]+\t(.+)$/s;

/** A change folder: its path from the worktree root and the id it belongs to. */
interface ChangeFolder {
  path: string;
  id: string;
}

const directoriesIn = async (path: string): Promise<string[]> => {
  try {
    return (await readdir(path, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch (error) {
    if (isMissing(error)) return [];
    throw error;
  }
};

/** The active and dated archive folders of valid ids in worktree `wt`. */
const changeFolders = async (wt: string): Promise<ChangeFolder[]> => {
  const [active, archived] = await Promise.all([directoriesIn(join(wt, CHANGES)), directoriesIn(join(wt, ARCHIVE))]);
  return [
    ...active.map((name) => ({ path: `${CHANGES}/${name}`, id: name })),
    ...archived.filter((name) => DATE.test(name)).map((name) => ({ path: `${ARCHIVE}/${name}`, id: name.slice(DATE_LENGTH) })),
  ].filter(({ id }) => isChangeId(id));
};

/** The merge base of HEAD and origin's default branch, or null without one. */
const baseCommit = async (git: Git): Promise<string | null> => {
  if ((await outputOf(git, ['rev-parse', '--verify', '--quiet', `${ORIGIN_HEAD}^{commit}`], [0, 1])).code === 1) return null;
  const base = await outputOf(git, ['merge-base', 'HEAD', ORIGIN_HEAD], [0, 1]);
  return base.code === 1 ? null : base.stdout.trim();
};

/** The paths that are directories directly under the change and archive folders of commit `base`. */
const directoriesAt = async (listing: Git, base: string): Promise<Set<string>> => {
  const args = ['ls-tree', '--full-tree', '-z', base, '--', `${CHANGES}/`, `${ARCHIVE}/`];
  const directories = new Set<string>();
  for (const entry of (await outputOf(listing, args)).stdout.split('\0')) {
    if (entry === '') continue;
    const [, type, path] = TREE_ENTRY.exec(entry) ?? [];
    if (type === undefined || path === undefined) throw new GitFailure(`git ${args.join(' ')} printed an entry that does not parse`);
    if (type === 'tree') directories.add(path);
  }
  return directories;
};

/** The one change id whose folder in worktree `wt` is not a directory in the base commit, or null. */
export const addedIdOf = async ({ git, listing }: { git: Git; listing: Git }, wt: string): Promise<string | null> => {
  const folders = await changeFolders(wt);
  if (folders.length === 0) return null;
  const base = await baseCommit(git);
  if (base === null) return null;
  const inBase = await directoriesAt(listing, base);
  const ids = new Set(folders.filter(({ path }) => !inBase.has(path)).map(({ id }) => id));
  const [only] = ids;
  return ids.size === 1 && only !== undefined ? only : null;
};
