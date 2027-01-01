import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

export interface Folders {
  active: boolean;
  /** The newest dated archive folder's name, or null. */
  archived: string | null;
}

const DATED = /^\d{4}-\d{2}-\d{2}-/;

export const isMissing = (error: unknown): boolean =>
  error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR');

/** Whether `path` is a directory; false when it does not exist. */
export const isDirectory = async (path: string): Promise<boolean> => {
  try {
    return (await stat(path)).isDirectory();
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
};

const newestArchive = async (archive: string, id: string): Promise<string | null> => {
  let entries;
  try {
    entries = await readdir(archive, { withFileTypes: true });
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
  const names = entries
    .filter((e) => e.isDirectory() && e.name.length === id.length + 11 && DATED.test(e.name) && e.name.endsWith(`-${id}`))
    .map((e) => e.name)
    .sort();
  return names.at(-1) ?? null;
};

/** Change `id`'s folders in worktree `wt`, or null without an `openspec/` directory. */
export const findFolders = async (wt: string, id: string): Promise<Folders | null> => {
  const changes = join(wt, 'openspec', 'changes');
  if (!(await isDirectory(join(wt, 'openspec')))) return null;
  const [active, archived] = await Promise.all([isDirectory(join(changes, id)), newestArchive(join(changes, 'archive'), id)]);
  return { active, archived };
};
