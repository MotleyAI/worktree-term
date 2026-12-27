import { readdir, realpath } from 'node:fs/promises';
import { inspect } from 'node:util';
import { join } from 'node:path';
import type { Worktree } from '../../protocol/index.js';
import { createLogReader } from './logs.js';
import { projectDirName } from './paths.js';

const MINUTE_MS = 60_000;

/** A worktree's newest session time (to the minute) and the project directories that exist for it, or a failure. */
export type Derived = { ok: true; last: number | null; targets: readonly string[] } | { ok: false; error: string };

export type Derive = (worktree: Worktree, signal: AbortSignal) => Promise<Derived>;

const codeOf = (error: unknown): unknown => (error instanceof Error && 'code' in error ? error.code : undefined);

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : inspect(error));

/** The worktree's listed path and, when it differs, its real path. */
const pathsOf = async (path: string): Promise<string[]> => {
  try {
    const real = await realpath(path);
    return real === path ? [path] : [path, real];
  } catch (error) {
    const code = codeOf(error);
    if (code === 'ENOENT' || code === 'ENOTDIR') return [path];
    throw error;
  }
};

/** Derives worktrees' Claude sessions from the logs under `<configDir>/projects`. */
export const createDerive = (configDir: string): Derive => {
  const reader = createLogReader();
  const projects = join(configDir, 'projects');

  return async (worktree, signal) => {
    let dir = '';
    try {
      const targets: string[] = [];
      let newest: number | null = null;
      for (const path of await pathsOf(worktree.path)) {
        dir = join(projects, projectDirName(path));
        let entries;
        try {
          entries = await readdir(dir, { withFileTypes: true });
        } catch (error) {
          if (codeOf(error) === 'ENOENT' || codeOf(error) === 'ENOTDIR') continue;
          throw error;
        }
        targets.push(dir);
        const logs = entries.filter((e) => e.isFile() && e.name.endsWith('.jsonl')).map((e) => e.name);
        reader.keep(dir, new Set(logs));
        for (const name of logs) {
          if (signal.aborted) return { ok: false, error: 'aborted' };
          const mtime = await reader.check(join(dir, name));
          if (mtime !== null && (newest === null || mtime > newest)) newest = mtime;
        }
      }
      const last = newest === null ? null : Math.floor(newest / MINUTE_MS) * MINUTE_MS;
      return { ok: true, last, targets };
    } catch (error) {
      return { ok: false, error: `cannot read ${dir === '' ? worktree.path : dir}: ${messageOf(error)}` };
    }
  };
};
