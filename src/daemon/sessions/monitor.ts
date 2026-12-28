import type { ClaudeSession, Worktree } from '../../protocol/index.js';
import { createDerivations, type Derivations, type RepoWatch, type Watch } from '../derivations/index.js';
import type { Derive, Dir } from './derive.js';

export type { Watch } from '../derivations/index.js';

export type SessionWatch = RepoWatch;

/** Claude sessions per watched repo; `cached` gives the last list sent. */
export type Sessions = Derivations<ClaudeSession[]>;

export interface SessionsOptions {
  derive: Derive;
  /** The nearest existing ancestor of the projects directory, itself included, or null. */
  ancestor: () => Promise<Dir | null>;
  /** Installs a watch, throwing when it cannot; `failed` reports a watch that broke later. */
  watch: (dir: Dir, changed: () => void, failed: (error: Error) => void) => Watch;
  log: (line: string) => void;
  debounceMs: number;
}

const eligible = (w: Worktree): boolean => !w.bare && !w.prunable;

const report = (values: readonly { worktree: Worktree; value: number | null }[]): ClaudeSession[] =>
  values
    .filter((v) => eligible(v.worktree))
    .flatMap((v) => (v.value === null ? [] : [{ worktree: v.worktree.path, last: v.value }]))
    .sort((a, b) => (a.worktree < b.worktree ? -1 : Number(a.worktree > b.worktree)));

/** Claude sessions per watched repo, recomputed on file-system events; the projects directory's nearest ancestor is the repo's target. */
export const createSessions = ({ derive, ancestor, watch, log, debounceMs }: SessionsOptions): Sessions =>
  createDerivations<number | null, Dir, ClaudeSession[]>({
    what: 'Claude sessions',
    derive,
    repoTargets: async () => {
      const dir = await ancestor();
      return dir === null ? [] : [dir];
    },
    keyOf: (dir) => `${dir.id}:${dir.path}`,
    pathOf: (dir) => dir.path,
    watch,
    report,
    differs: () => false,
    log,
    debounceMs,
  });
