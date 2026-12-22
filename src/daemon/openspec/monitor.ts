import { inspect } from 'node:util';
import type { ChangeStatus, Worktree } from '../../protocol/index.js';
import type { Derive, Derived, WatchTarget } from './derive.js';

/** Most computations running at a time across every repo. */
const MAX_RUNNING = 4;

export interface Watch {
  close: () => void;
}

export interface ChangeWatch {
  /** The repo's current worktrees; an added one, or one whose branch changed, is derived at once. */
  update: (worktrees: readonly Worktree[]) => void;
  close: () => void;
}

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

interface Tree {
  repo: RepoState;
  worktree: Worktree;
  entry: ChangeStatus | null;
  /** The last successful result found an `openspec/` directory. */
  openspec: boolean;
  /** A result, or a failure, came in since the watch started. */
  derived: boolean;
  /** Raised by every event; a computation started at an older one is superseded. */
  generation: number;
  running: AbortController | null;
  queued: boolean;
  /** A computation was asked for while one ran. */
  again: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  watches: Map<string, Watch>;
  gone: boolean;
}

interface RepoState {
  repo: string;
  changed: (changes: ChangeStatus[], openspec: boolean) => void;
  trees: Map<string, Tree>;
  watches: Map<string, Watch>;
  /** The last report sent, null before the first. */
  report: ChangeReport | null;
  sent: string;
  logged: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  abort: AbortController;
  closed: boolean;
}

const keyOf = (t: WatchTarget): string => `${t.recursive ? 'r' : 'f'}:${t.path}`;

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : inspect(error));

const isMissing = (error: unknown): boolean => error instanceof Error && 'code' in error && error.code === 'ENOENT';

/** Whether the change entry of `a` may differ from that of `b`. */
const differs = (a: Worktree, b: Worktree): boolean =>
  a.branch !== b.branch || a.detached !== b.detached || a.bare !== b.bare || a.main !== b.main;

/** OpenSpec change statuses per watched repo, recomputed on file-system events, at most MAX_RUNNING at a time. */
export const createChanges = ({ derive, repoTargets, watch, log, debounceMs }: ChangesOptions): Changes => {
  const repos = new Map<string, RepoState>();
  const queue: Tree[] = [];
  const inFlight = new Set<Promise<void>>();
  let running = 0;
  let closed = false;

  const logOnce = (repo: RepoState, line: string): void => {
    if (repo.logged) return;
    repo.logged = true;
    log(line);
  };

  /** Makes `watches` hold exactly `targets`, logging the first that cannot be installed. */
  const reconcile = (repo: RepoState, watches: Map<string, Watch>, targets: readonly WatchTarget[], changed: () => void): void => {
    const wanted = new Map(targets.map((t) => [keyOf(t), t]));
    for (const [key, w] of watches) {
      if (wanted.has(key)) continue;
      w.close();
      watches.delete(key);
    }
    for (const [key, target] of wanted) {
      if (watches.has(key)) continue;
      try {
        const installed = watch(target, changed, (error) => {
          if (watches.get(key) !== installed) return;
          installed.close();
          watches.delete(key);
          logOnce(repo, `watching ${target.path} for ${repo.repo} failed: ${error.message}`);
          changed();
        });
        watches.set(key, installed);
      } catch (error) {
        // A directory gone since it was found: recompute, which drops or re-adds it.
        if (isMissing(error)) changed();
        else logOnce(repo, `cannot watch ${target.path} for ${repo.repo}: ${messageOf(error)}`);
      }
    }
  };

  const publish = (repo: RepoState): void => {
    if (repo.closed) return;
    const trees = [...repo.trees.values()];
    if (repo.report === null && trees.some((t) => !t.derived)) return;
    const changes = trees
      .map((t) => t.entry)
      .filter((e): e is ChangeStatus => e !== null)
      .sort((a, b) => (a.worktree < b.worktree ? -1 : Number(a.worktree > b.worktree)));
    const report = { changes, openspec: trees.some((t) => t.openspec) };
    const sent = JSON.stringify(report);
    if (repo.report !== null && sent === repo.sent) return;
    repo.report = report;
    repo.sent = sent;
    repo.changed(changes, report.openspec);
  };

  const pump = (): void => {
    while (!closed && running < MAX_RUNNING) {
      const tree = queue.shift();
      if (tree === undefined) return;
      tree.queued = false;
      if (!tree.gone) start(tree);
    }
  };

  const request = (tree: Tree): void => {
    if (closed || tree.gone) return;
    if (tree.running !== null) tree.again = true;
    else if (!tree.queued) {
      tree.queued = true;
      queue.push(tree);
      pump();
    }
  };

  const finish = (tree: Tree, generation: number, result: Derived): void => {
    if (closed || tree.gone) return;
    const current = generation === tree.generation;
    if (!result.ok) {
      log(`change status of ${tree.worktree.path} in ${tree.repo.repo} failed: ${result.error}`);
      tree.derived = true;
    } else if (current) {
      tree.entry = result.change;
      tree.openspec = result.openspec;
      tree.derived = true;
    } else return;
    if (current && result.targets !== undefined) {
      reconcile(tree.repo, tree.watches, result.targets, () => {
        event(tree);
      });
    }
    publish(tree.repo);
  };

  const start = (tree: Tree): void => {
    running++;
    const { generation } = tree;
    const abort = new AbortController();
    tree.running = abort;
    const done = derive(tree.worktree, abort.signal)
      .catch((error: unknown): Derived => ({ ok: false, error: messageOf(error) }))
      .then((result) => {
        running--;
        tree.running = null;
        finish(tree, generation, result);
        if (tree.again) {
          tree.again = false;
          request(tree);
        }
        pump();
      })
      .finally(() => inFlight.delete(done));
    inFlight.add(done);
  };

  const event = (tree: Tree): void => {
    if (tree.gone) return;
    tree.generation++;
    if (tree.timer !== null) clearTimeout(tree.timer);
    tree.timer = setTimeout(() => {
      tree.timer = null;
      request(tree);
    }, debounceMs);
  };

  const refreshRepoTargets = (repo: RepoState): void => {
    repoTargets(repo.repo, repo.abort.signal).then(
      (targets) => {
        if (!repo.closed) reconcile(repo, repo.watches, targets, () => {
          repoEvent(repo);
        });
      },
      (error: unknown) => {
        if (!repo.closed) logOnce(repo, `cannot watch ${repo.repo}: ${messageOf(error)}`);
      },
    );
  };

  const repoEvent = (repo: RepoState): void => {
    for (const tree of repo.trees.values()) event(tree);
    if (repo.timer !== null) clearTimeout(repo.timer);
    repo.timer = setTimeout(() => {
      repo.timer = null;
      refreshRepoTargets(repo);
    }, debounceMs);
  };

  const drop = (tree: Tree): void => {
    tree.gone = true;
    if (tree.timer !== null) clearTimeout(tree.timer);
    tree.running?.abort();
    for (const w of tree.watches.values()) w.close();
    tree.watches.clear();
  };

  const add = (repo: RepoState, worktree: Worktree): void => {
    const tree: Tree = {
      repo,
      worktree,
      entry: null,
      openspec: false,
      derived: false,
      generation: 0,
      running: null,
      queued: false,
      again: false,
      timer: null,
      watches: new Map(),
      gone: false,
    };
    repo.trees.set(worktree.path, tree);
    request(tree);
  };

  const closeRepo = (repo: RepoState): void => {
    if (repo.closed) return;
    repo.closed = true;
    repo.abort.abort();
    if (repo.timer !== null) clearTimeout(repo.timer);
    for (const tree of repo.trees.values()) drop(tree);
    for (const w of repo.watches.values()) w.close();
    repo.watches.clear();
    if (repos.get(repo.repo) === repo) repos.delete(repo.repo);
  };

  return {
    watch: (path, worktrees, changed) => {
      if (closed) return { update: () => undefined, close: () => undefined };
      const existing = repos.get(path);
      if (existing !== undefined) closeRepo(existing);
      const repo: RepoState = {
        repo: path,
        changed,
        trees: new Map(),
        watches: new Map(),
        report: null,
        sent: '',
        logged: false,
        timer: null,
        abort: new AbortController(),
        closed: false,
      };
      repos.set(path, repo);
      refreshRepoTargets(repo);
      for (const w of worktrees) add(repo, w);
      return {
        update: (next) => {
          if (repo.closed) return;
          const paths = new Set(next.map((w) => w.path));
          for (const [p, tree] of repo.trees) {
            if (paths.has(p)) continue;
            drop(tree);
            repo.trees.delete(p);
          }
          for (const w of next) {
            const tree = repo.trees.get(w.path);
            if (tree === undefined) add(repo, w);
            else {
              const changedTree = differs(tree.worktree, w);
              tree.worktree = w;
              if (!changedTree) continue;
              tree.generation++;
              if (tree.timer !== null) clearTimeout(tree.timer);
              tree.timer = null;
              request(tree);
            }
          }
          publish(repo);
        },
        close: () => {
          closeRepo(repo);
        },
      };
    },
    cached: (repo) => repos.get(repo)?.report ?? null,
    close: async () => {
      closed = true;
      queue.length = 0;
      for (const repo of repos.values()) closeRepo(repo);
      await Promise.all(inFlight);
    },
  };
};
