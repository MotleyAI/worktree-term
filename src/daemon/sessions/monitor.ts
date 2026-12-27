import { inspect } from 'node:util';
import type { ClaudeSession, Worktree } from '../../protocol/index.js';
import type { Derive, Derived } from './derive.js';

/** Most computations running at a time across every repo. */
const MAX_RUNNING = 4;

export interface Watch {
  close: () => void;
}

export interface SessionWatch {
  /** The repo's current worktrees; an added one is derived at once, a removed one dropped. */
  update: (worktrees: readonly Worktree[]) => void;
  close: () => void;
}

export interface Sessions {
  /** Derives every worktree of `repo` now and on file-system events until closed; `changed` gets each new list. */
  watch: (repo: string, worktrees: readonly Worktree[], changed: (sessions: ClaudeSession[]) => void) => SessionWatch;
  /** The last list sent for `repo`, or null before one. */
  cached: (repo: string) => ClaudeSession[] | null;
  /** Stops every watch and computation and settles once the computations ended. */
  close: () => Promise<void>;
}

export interface SessionsOptions {
  derive: Derive;
  /** The nearest existing ancestor of the projects directory, itself included, or null. */
  ancestor: () => Promise<string | null>;
  /** Installs a watch, throwing when it cannot; `failed` reports a watch that broke later. */
  watch: (path: string, changed: () => void, failed: (error: Error) => void) => Watch;
  log: (line: string) => void;
  debounceMs: number;
}

interface Tree {
  repo: RepoState;
  worktree: Worktree;
  /** The last successful result's entry. */
  entry: ClaudeSession | null;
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
  changed: (sessions: ClaudeSession[]) => void;
  trees: Map<string, Tree>;
  /** The watch of the projects directory or its nearest existing ancestor. */
  ancestor: { path: string; watch: Watch } | null;
  /** The first ancestor watch was installed, or could not be; worktrees are derived only after it. */
  ready: boolean;
  /** The last list sent, null before the first. */
  list: ClaudeSession[] | null;
  sent: string;
  logged: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  closed: boolean;
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : inspect(error));

const isMissing = (error: unknown): boolean => error instanceof Error && 'code' in error && error.code === 'ENOENT';

const eligible = (w: Worktree): boolean => !w.bare && !w.prunable;

/** Claude sessions per watched repo, recomputed on file-system events, at most MAX_RUNNING at a time. */
export const createSessions = ({ derive, ancestor, watch, log, debounceMs }: SessionsOptions): Sessions => {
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

  /** Installs a watch of `path`; null when it cannot be, after logging or, when `path` is gone, calling `changed`. */
  const install = (repo: RepoState, path: string, changed: () => void, failed: (error: Error) => void): Watch | null => {
    try {
      return watch(path, changed, failed);
    } catch (error) {
      if (isMissing(error)) changed();
      else logOnce(repo, `cannot watch ${path} for ${repo.repo}: ${messageOf(error)}`);
      return null;
    }
  };

  /** Makes `tree`'s watches cover exactly `targets`. */
  const reconcile = (tree: Tree, targets: readonly string[]): void => {
    const wanted = new Set(targets);
    for (const [path, w] of tree.watches) {
      if (wanted.has(path)) continue;
      w.close();
      tree.watches.delete(path);
    }
    for (const path of wanted) {
      if (tree.watches.has(path)) continue;
      const changed = (): void => {
        event(tree);
      };
      const installed = install(tree.repo, path, changed, (error) => {
        if (tree.watches.get(path) !== installed) return;
        installed.close();
        tree.watches.delete(path);
        logOnce(tree.repo, `watching ${path} for ${tree.repo.repo} failed: ${error.message}`);
        changed();
      });
      if (installed !== null) tree.watches.set(path, installed);
    }
  };

  const publish = (repo: RepoState): void => {
    if (repo.closed) return;
    const trees = [...repo.trees.values()];
    if (repo.list === null && trees.some((t) => !t.derived)) return;
    const list = trees
      .filter((t) => eligible(t.worktree))
      .map((t) => t.entry)
      .filter((e): e is ClaudeSession => e !== null)
      .sort((a, b) => (a.worktree < b.worktree ? -1 : Number(a.worktree > b.worktree)));
    const sent = JSON.stringify(list);
    if (repo.list !== null && sent === repo.sent) return;
    repo.list = list;
    repo.sent = sent;
    repo.changed(list);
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
    if (!result.ok) {
      log(`Claude sessions of ${tree.worktree.path} in ${tree.repo.repo} failed: ${result.error}`);
      tree.derived = true;
    } else if (generation === tree.generation) {
      tree.entry = result.last === null ? null : { worktree: tree.worktree.path, last: result.last };
      tree.derived = true;
      reconcile(tree, result.targets);
    } else return;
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

  const closeAncestor = (repo: RepoState): void => {
    repo.ancestor?.watch.close();
    repo.ancestor = null;
  };

  /** Points the repo's ancestor watch at the nearest existing ancestor of the projects directory, then derives every worktree. */
  const refreshAncestor = (repo: RepoState): void => {
    void ancestor()
      .then(
        (path) => {
          if (repo.closed || path === repo.ancestor?.path) return;
          closeAncestor(repo);
          if (path === null) return;
          const changed = (): void => {
            repoEvent(repo);
          };
          const installed = install(repo, path, changed, (error) => {
            if (repo.ancestor?.watch !== installed) return;
            closeAncestor(repo);
            logOnce(repo, `watching ${path} for ${repo.repo} failed: ${error.message}`);
            changed();
          });
          if (installed !== null) repo.ancestor = { path, watch: installed };
        },
        (error: unknown) => {
          if (!repo.closed) logOnce(repo, `cannot find the Claude projects directory for ${repo.repo}: ${messageOf(error)}`);
        },
      )
      .then(() => {
        if (repo.closed) return;
        repo.ready = true;
        for (const tree of repo.trees.values()) request(tree);
      });
  };

  /** Supersedes every worktree's computation and derives them again once the ancestor watch is current. */
  const repoEvent = (repo: RepoState): void => {
    for (const tree of repo.trees.values()) {
      tree.generation++;
      if (tree.timer !== null) clearTimeout(tree.timer);
      tree.timer = null;
    }
    if (repo.timer !== null) clearTimeout(repo.timer);
    repo.timer = setTimeout(() => {
      repo.timer = null;
      refreshAncestor(repo);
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
    if (repo.ready) request(tree);
  };

  const closeRepo = (repo: RepoState): void => {
    if (repo.closed) return;
    repo.closed = true;
    if (repo.timer !== null) clearTimeout(repo.timer);
    for (const tree of repo.trees.values()) drop(tree);
    closeAncestor(repo);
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
        ancestor: null,
        ready: false,
        list: null,
        sent: '',
        logged: false,
        timer: null,
        closed: false,
      };
      repos.set(path, repo);
      refreshAncestor(repo);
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
            else tree.worktree = w;
          }
          publish(repo);
        },
        close: () => {
          closeRepo(repo);
        },
      };
    },
    cached: (repo) => repos.get(repo)?.list ?? null,
    close: async () => {
      closed = true;
      queue.length = 0;
      for (const repo of repos.values()) closeRepo(repo);
      await Promise.all(inFlight);
    },
  };
};
