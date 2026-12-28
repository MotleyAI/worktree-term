import { readdir, realpath, stat } from 'node:fs/promises';
import { inspect } from 'node:util';
import { join } from 'node:path';
import type { Worktree } from '../../protocol/index.js';
import type { Derived as Result } from '../derivations/index.js';
import { createLogReader } from './logs.js';
import { projectDirName } from './paths.js';

const MINUTE_MS = 60_000;

/** A directory and its identity (device and inode), which changes when it is replaced. */
export interface Dir {
  path: string;
  id: string;
}

/** A worktree's newest session time (to the minute) and the project directories that exist for it, or a failure. */
export type Derived = Result<number | null, Dir>;

export type Derive = (worktree: Worktree, signal: AbortSignal) => Promise<Derived>;

const codeOf = (error: unknown): unknown => (error instanceof Error && 'code' in error ? error.code : undefined);

const isGone = (error: unknown): boolean => codeOf(error) === 'ENOENT' || codeOf(error) === 'ENOTDIR';

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : inspect(error));

/** The directory at `path`, or null when there is none. */
export const dirAt = async (path: string): Promise<Dir | null> => {
  try {
    // BigInt statistics: inode numbers can exceed Number's exact range.
    const info = await stat(path, { bigint: true });
    return info.isDirectory() ? { path, id: `${String(info.dev)}:${String(info.ino)}` } : null;
  } catch (error) {
    if (isGone(error)) return null;
    throw error;
  }
};

/** The worktree's listed path and, when it differs, its real path. */
const pathsOf = async (path: string): Promise<string[]> => {
  try {
    const real = await realpath(path);
    return real === path ? [path] : [path, real];
  } catch (error) {
    if (isGone(error)) return [path];
    throw error;
  }
};

/** The session log names directly in `dir`, or null when it does not exist. */
const logsIn = async (dir: string): Promise<string[] | null> => {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries.filter((e) => e.isFile() && e.name.endsWith('.jsonl')).map((e) => e.name);
  } catch (error) {
    if (isGone(error)) return null;
    throw error;
  }
};

/** Derives worktrees' Claude sessions from the logs under `<configDir>/projects`. */
export const createDerive = (configDir: string): Derive => {
  const reader = createLogReader();
  const projects = join(configDir, 'projects');

  /** The worktree's existing project directories and their log names, or the failure naming what could not be read. */
  const found = async (worktree: Worktree): Promise<{ dir: Dir; logs: string[] }[] | string> => {
    let at = worktree.path;
    try {
      const all: { dir: Dir; logs: string[] }[] = [];
      for (const path of await pathsOf(worktree.path)) {
        at = join(projects, projectDirName(path));
        const dir = await dirAt(at);
        const logs = dir === null ? null : await logsIn(at);
        if (dir !== null && logs !== null) all.push({ dir, logs });
      }
      return all;
    } catch (error) {
      return `cannot read ${at}: ${messageOf(error)}`;
    }
  };

  /** The newest counted log's time across `dirs`, or the failure naming what could not be read or that `signal` aborted. */
  const newestIn = async (dirs: readonly { dir: Dir; logs: string[] }[], signal: AbortSignal): Promise<{ newest: number | null } | string> => {
    let newest: number | null = null;
    for (const { dir, logs } of dirs) {
      reader.keep(dir.path, new Set(logs));
      try {
        for (const name of logs) {
          if (signal.aborted) return 'aborted';
          const mtime = await reader.check(join(dir.path, name));
          if (mtime !== null && (newest === null || mtime > newest)) newest = mtime;
        }
      } catch (error) {
        return `cannot read ${dir.path}: ${messageOf(error)}`;
      }
    }
    return signal.aborted ? 'aborted' : { newest };
  };

  return async (worktree, signal) => {
    const dirs = await found(worktree);
    if (typeof dirs === 'string') return { ok: false, error: dirs };
    const targets = dirs.map((d) => d.dir);
    const result = await newestIn(dirs, signal);
    if (typeof result === 'string') return { ok: false, error: result, targets };
    const { newest } = result;
    // A time before the epoch is reported as 0, the earliest the wire carries.
    return { ok: true, value: newest === null ? null : Math.max(0, Math.floor(newest / MINUTE_MS) * MINUTE_MS), targets };
  };
};
