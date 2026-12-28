import { inspect } from 'node:util';
import type { Worktree } from '../../protocol/index.js';

/** Most computations running at a time across every repo of one scheduler. */
const MAX_RUNNING = 4;

export interface Watch {
  close: () => void;
}

/** A worktree's value and the targets to watch for it; a failure carries `targets` when all were found before it. */
export type Derived<V, T> = { ok: true; value: V; targets: readonly T[] } | { ok: false; error: string; targets?: readonly T[] };

export interface RepoWatch {
  /** The repo's current worktrees; an added one, or one `differs` reports changed, is derived at once. */
  update: (worktrees: readonly Worktree[]) => void;
  close: () => void;
}

export interface Derivations<R> {
  /** Derives every worktree of `repo` once the repo's targets are watched, and on file-system events, until closed. */
  watch: (repo: string, worktrees: readonly Worktree[], changed: (report: R) => void) => RepoWatch;
  /** The last report sent for `repo`, or null before one. */
  cached: (repo: string) => R | null;
  /** Stops every watch and computation and settles once the computations ended. */
  close: () => Promise<void>;
}

export interface DerivationsOptions<V, T, R> {
  /** Names the value in log lines. */
  what: string;
  derive: (worktree: Worktree, signal: AbortSignal) => Promise<Derived<V, T>>;
  /** The repo's own targets; an event on one re-derives every worktree. */
  repoTargets: (repo: string, signal: AbortSignal) => Promise<readonly T[]>;
  /** A watch is kept while its target's key is wanted. */
  keyOf: (target: T) => string;
  pathOf: (target: T) => string;
  /** Installs a watch, throwing when it cannot; `failed` reports a watch that broke later. */
  watch: (target: T, changed: () => void, failed: (error: Error) => void) => Watch;
  /** The report of a repo's worktrees, each with its last successful value or null. */
  report: (values: readonly { worktree: Worktree; value: V | null }[]) => R;
  /** Whether a worktree's value may change when its listing changes from `a` to `b`. */
  differs: (a: Worktree, b: Worktree) => boolean;
  log: (line: string) => void;
  debounceMs: number;
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : inspect(error));

const isMissing = (error: unknown): boolean => error instanceof Error && 'code' in error && error.code === 'ENOENT';

/** Per-worktree values of watched repos, recomputed on file-system events, at most MAX_RUNNING at a time. */
export const createDerivations = <V, T, R>(options: DerivationsOptions<V, T, R>): Derivations<R> => {
  const { what, derive, repoTargets, keyOf, pathOf, watch, report, differs, log, debounceMs } = options;

  interface Tree {
    repo: Repo;
    worktree: Worktree;
    value: V | null;
    /** A current result, or failure, came in since the watch started. */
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

  interface Repo {
    repo: string;
    changed: (report: R) => void;
    trees: Map<string, Tree>;
    watches: Map<string, Watch>;
    /** The first refresh of the repo's targets ended; worktrees are derived only after it. */
    ready: boolean;
    /** Raised by every refresh; an older one's result is dropped. */
    refresh: number;
    report: R | null;
    sent: string;
    logged: boolean;
    timer: ReturnType<typeof setTimeout> | null;
    abort: AbortController;
    closed: boolean;
  }

  const repos = new Map<string, Repo>();
  const queue: Tree[] = [];
  const inFlight = new Set<Promise<void>>();
  let running = 0;
  let closed = false;

  const logOnce = (repo: Repo, line: string): void => {
    if (repo.logged) return;
    repo.logged = true;
    log(line);
  };

  /** Makes `watches` hold exactly `targets`, logging the first that cannot be installed; true when one was installed. */
  const reconcile = (repo: Repo, watches: Map<string, Watch>, targets: readonly T[], changed: () => void): boolean => {
    const wanted = new Map(targets.map((t) => [keyOf(t), t]));
    for (const [key, w] of watches) {
      if (wanted.has(key)) continue;
      w.close();
      watches.delete(key);
    }
    let added = false;
    for (const [key, target] of wanted) {
      if (watches.has(key)) continue;
      try {
        const installed = watch(target, changed, (error) => {
          if (watches.get(key) !== installed) return;
          installed.close();
          watches.delete(key);
          logOnce(repo, `watching ${pathOf(target)} for ${repo.repo} failed: ${error.message}`);
          changed();
        });
        watches.set(key, installed);
        added = true;
      } catch (error) {
        // A target gone since it was found: recompute, which drops or re-adds it.
        if (isMissing(error)) changed();
        else logOnce(repo, `cannot watch ${pathOf(target)} for ${repo.repo}: ${messageOf(error)}`);
      }
    }
    return added;
  };

  const publish = (repo: Repo): void => {
    if (repo.closed) return;
    const trees = [...repo.trees.values()];
    if (repo.report === null && trees.some((t) => !t.derived)) return;
    const next = report(trees.map((t) => ({ worktree: t.worktree, value: t.value })));
    const sent = JSON.stringify(next);
    if (repo.report !== null && sent === repo.sent) return;
    repo.report = next;
    repo.sent = sent;
    repo.changed(next);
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
    if (closed || tree.gone || !tree.repo.ready) return;
    if (tree.running !== null) tree.again = true;
    else if (!tree.queued) {
      tree.queued = true;
      queue.push(tree);
      pump();
    }
  };

  const finish = (tree: Tree, generation: number, result: Derived<V, T>): void => {
    if (closed || tree.gone) return;
    if (!result.ok) log(`${what} of ${tree.worktree.path} in ${tree.repo.repo} failed: ${result.error}`);
    // Superseded: the newer computation, already asked for, decides.
    if (generation !== tree.generation) return;
    if (result.ok) tree.value = result.value;
    tree.derived = true;
    const added =
      result.targets !== undefined &&
      reconcile(tree.repo, tree.watches, result.targets, () => {
        event(tree);
      });
    // A change made before the new watch existed went unseen: derive once more under it.
    if (added) request(tree);
    publish(tree.repo);
  };

  const start = (tree: Tree): void => {
    running++;
    const { generation } = tree;
    const abort = new AbortController();
    tree.running = abort;
    const done = derive(tree.worktree, abort.signal)
      .catch((error: unknown): Derived<V, T> => ({ ok: false, error: messageOf(error) }))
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

  const supersede = (tree: Tree): void => {
    tree.generation++;
    if (tree.timer !== null) clearTimeout(tree.timer);
    tree.timer = null;
  };

  const event = (tree: Tree): void => {
    if (tree.gone) return;
    supersede(tree);
    tree.timer = setTimeout(() => {
      tree.timer = null;
      request(tree);
    }, debounceMs);
  };

  /** Watches the repo's current targets, then derives every worktree; a newer refresh supersedes it. */
  const refresh = (repo: Repo): void => {
    const id = ++repo.refresh;
    const current = (): boolean => !repo.closed && id === repo.refresh;
    void repoTargets(repo.repo, repo.abort.signal)
      .then(
        (targets) => {
          if (current()) {
            reconcile(repo, repo.watches, targets, () => {
              repoEvent(repo);
            });
          }
        },
        (error: unknown) => {
          if (current()) logOnce(repo, `cannot watch ${repo.repo}: ${messageOf(error)}`);
        },
      )
      .then(() => {
        if (!current()) return;
        repo.ready = true;
        for (const tree of repo.trees.values()) request(tree);
      });
  };

  /** Supersedes every worktree's computation and derives them again once the repo's targets are current. */
  const repoEvent = (repo: Repo): void => {
    for (const tree of repo.trees.values()) supersede(tree);
    if (repo.timer !== null) clearTimeout(repo.timer);
    repo.timer = setTimeout(() => {
      repo.timer = null;
      refresh(repo);
    }, debounceMs);
  };

  const drop = (tree: Tree): void => {
    tree.gone = true;
    if (tree.timer !== null) clearTimeout(tree.timer);
    tree.running?.abort();
    for (const w of tree.watches.values()) w.close();
    tree.watches.clear();
  };

  const add = (repo: Repo, worktree: Worktree): void => {
    const tree: Tree = {
      repo,
      worktree,
      value: null,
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

  const closeRepo = (repo: Repo): void => {
    if (repo.closed) return;
    repo.closed = true;
    repo.abort.abort();
    if (repo.timer !== null) clearTimeout(repo.timer);
    for (const tree of repo.trees.values()) drop(tree);
    for (const w of repo.watches.values()) w.close();
    repo.watches.clear();
    if (repos.get(repo.repo) === repo) repos.delete(repo.repo);
  };

  const update = (repo: Repo, next: readonly Worktree[]): void => {
    if (repo.closed) return;
    const paths = new Set(next.map((w) => w.path));
    for (const [p, tree] of repo.trees) {
      if (paths.has(p)) continue;
      drop(tree);
      repo.trees.delete(p);
    }
    for (const w of next) {
      const tree = repo.trees.get(w.path);
      if (tree === undefined) {
        add(repo, w);
        continue;
      }
      const changed = differs(tree.worktree, w);
      tree.worktree = w;
      if (!changed) continue;
      supersede(tree);
      request(tree);
    }
    publish(repo);
  };

  return {
    watch: (path, worktrees, changed) => {
      if (closed) return { update: () => undefined, close: () => undefined };
      const existing = repos.get(path);
      if (existing !== undefined) closeRepo(existing);
      const repo: Repo = {
        repo: path,
        changed,
        trees: new Map(),
        watches: new Map(),
        ready: false,
        refresh: 0,
        report: null,
        sent: '',
        logged: false,
        timer: null,
        abort: new AbortController(),
        closed: false,
      };
      repos.set(path, repo);
      refresh(repo);
      for (const w of worktrees) add(repo, w);
      return {
        update: (next) => {
          update(repo, next);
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
