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

/** The session log names directly in `dir`, or null when it does not exist. */
const logsIn = async (dir: string): Promise<string[] | null> => {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries.filter((e) => e.isFile() && e.name.endsWith('.jsonl')).map((e) => e.name);
  } catch (error) {
    if (codeOf(error) === 'ENOENT' || codeOf(error) === 'ENOTDIR') return null;
    throw error;
  }
};

/** Derives worktrees' Claude sessions from the logs under `<configDir>/projects`. */
export const createDerive = (configDir: string): Derive => {
  const reader = createLogReader();
  const projects = join(configDir, 'projects');

  /** The newest counted log's time in `dir` (`logs` naming its logs), or null; null too once `signal` aborted. */
  const newestIn = async (dir: string, logs: readonly string[], signal: AbortSignal): Promise<number | null> => {
    let newest: number | null = null;
    for (const name of logs) {
      if (signal.aborted) return null;
      const mtime = await reader.check(join(dir, name));
      if (mtime !== null && (newest === null || mtime > newest)) newest = mtime;
    }
    return newest;
  };

  return async (worktree, signal) => {
    let dir = '';
    try {
      const targets: string[] = [];
      let newest: number | null = null;
      for (const path of await pathsOf(worktree.path)) {
        dir = join(projects, projectDirName(path));
        const logs = await logsIn(dir);
        if (logs === null) continue;
        targets.push(dir);
        reader.keep(dir, new Set(logs));
        const found = await newestIn(dir, logs, signal);
        if (found !== null && (newest === null || found > newest)) newest = found;
      }
      if (signal.aborted) return { ok: false, error: 'aborted' };
      const last = newest === null ? null : Math.floor(newest / MINUTE_MS) * MINUTE_MS;
      return { ok: true, last, targets };
    } catch (error) {
      return { ok: false, error: `cannot read ${dir === '' ? worktree.path : dir}: ${messageOf(error)}` };
    }
  };
};
