import type { ChangeStatus, Worktree } from '../../protocol/index.js';
import { createDerivations, type RepoWatch, type Watch } from '../derivations/index.js';
import type { Derive, WatchTarget } from './derive.js';

export type { Watch } from '../derivations/index.js';

export type ChangeWatch = RepoWatch;

/** A repo's change entries and whether any of its non-bare worktrees has an `openspec/` directory. */
export interface ChangeReport {
  changes: ChangeStatus[];
  openspec: boolean;
}

export interface Changes {
  /** Derives every worktree of `repo` now and on file-system events until closed; `changed` gets each new report. */
  watch: (repo: string, worktrees: readonly Worktree[], changed: (changes: ChangeStatus[], openspec: boolean) => void) => ChangeWatch;
  /** The last report sent for `repo`, or null before one. */
  cached: (repo: string) => ChangeReport | null;
  /** Stops every watch and computation and settles once the computations ended. */
  close: () => Promise<void>;
}

export interface ChangesOptions {
  derive: Derive;
  repoTargets: (repo: string, signal: AbortSignal) => Promise<readonly WatchTarget[]>;
  /** Installs a watch, throwing when it cannot; `failed` reports a watch that broke later. */
  watch: (target: WatchTarget, changed: () => void, failed: (error: Error) => void) => Watch;
  log: (line: string) => void;
  debounceMs: number;
}

interface Value {
  change: ChangeStatus | null;
  /** The worktree has an `openspec/` directory. */
  openspec: boolean;
}

/** Whether the change entry of `a` may differ from that of `b`. */
const differs = (a: Worktree, b: Worktree): boolean =>
  a.branch !== b.branch || a.detached !== b.detached || a.bare !== b.bare || a.main !== b.main;

const report = (values: readonly { value: Value | null }[]): ChangeReport => ({
  changes: values
    .map((v) => v.value?.change ?? null)
    .filter((e): e is ChangeStatus => e !== null)
    .sort((a, b) => (a.worktree < b.worktree ? -1 : Number(a.worktree > b.worktree))),
  openspec: values.some((v) => v.value?.openspec === true),
});

/** OpenSpec change statuses per watched repo, recomputed on file-system events. */
export const createChanges = ({ derive, repoTargets, watch, log, debounceMs }: ChangesOptions): Changes => {
  const derivations = createDerivations<Value, WatchTarget, ChangeReport>({
    what: 'change status',
    derive: async (worktree, signal) => {
      const result = await derive(worktree, signal);
      return result.ok ? { ok: true, value: { change: result.change, openspec: result.openspec }, targets: result.targets } : result;
    },
    repoTargets,
    keyOf: (t) => `${t.recursive ? 'r' : 'f'}:${t.path}`,
    pathOf: (t) => t.path,
    watch,
    report,
    differs,
    log,
    debounceMs,
  });
  return {
    watch: (repo, worktrees, changed) =>
      derivations.watch(repo, worktrees, (r) => {
        changed(r.changes, r.openspec);
      }),
    cached: derivations.cached,
    close: derivations.close,
  };
};
