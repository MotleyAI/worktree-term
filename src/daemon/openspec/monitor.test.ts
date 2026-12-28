import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChangeStatus, Worktree } from '../../protocol/index.js';
import type { Derived, WatchTarget } from './derive.js';
import { createChanges, type Changes, type ChangesOptions } from './monitor.js';

const DEBOUNCE_MS = 100;
const REPO = '/r';
const OTHER = '/o';

interface DeriveCall {
  worktree: Worktree;
  signal: AbortSignal;
  settle: (derived: Derived) => void;
  fail: (error: Error) => void;
}

interface Installed {
  target: WatchTarget;
  changed: () => void;
  closed: boolean;
}

const worktree = (path: string, branch: string | null = `egor/${path.slice(path.lastIndexOf('/') + 1)}`): Worktree => ({
  path,
  head: null,
  branch,
  detached: branch === null,
  locked: false,
  prunable: false,
  bare: false,
  main: false,
});

const A = worktree('/r.wt/a');
const B = worktree('/r.wt/b');
const C = worktree('/r.wt/c');

const active = (path: string, done = 0, total = 9): ChangeStatus => ({
  worktree: path,
  id: path.slice(path.lastIndexOf('/') + 1),
  state: 'active',
  tasks: { done, total },
});

const targetsOf = (path: string): WatchTarget[] => [{ path: `${path}/openspec`, recursive: false }];

const ok = (change: ChangeStatus | null, targets: readonly WatchTarget[] = [], openspec = change !== null): Derived => ({
  ok: true,
  change,
  targets,
  openspec,
});

const REPO_TARGET: WatchTarget = { path: `${REPO}/.git/refs/heads`, recursive: true };

let derives: DeriveCall[];
let installed: Installed[];
/** Paths whose watch cannot be installed. */
let failing: Set<string>;
let logged: string[];
let sent: { repo: string; changes: ChangeStatus[]; openspec: boolean }[];
let changes: Changes;

const derive: ChangesOptions['derive'] = (w, signal) =>
  new Promise((resolve, reject) => {
    derives.push({ worktree: w, signal, settle: resolve, fail: reject });
  });

const options = (): ChangesOptions => ({
  derive,
  repoTargets: (repo) => Promise.resolve(repo === REPO ? [REPO_TARGET] : [{ path: `${repo}/.git/refs/heads`, recursive: true }]),
  watch: (target, changed) => {
    if (failing.has(target.path)) throw Object.assign(new Error('ENOSPC: System limit for number of file watchers reached'), { code: 'ENOSPC' });
    const entry: Installed = { target, changed, closed: false };
    installed.push(entry);
    return {
      close: () => {
        entry.closed = true;
      },
    };
  },
  log: (line) => {
    logged.push(line);
  },
  debounceMs: DEBOUNCE_MS,
});

const flush = async (ms = 0): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms);
};

/** Settles the latest pending derivation of `path`, and the confirmation a newly installed watch starts, with `derived`. */
const settle = async (path: string, derived: Derived): Promise<void> => {
  const call = derives.findLast((d) => d.worktree.path === path);
  if (call === undefined) throw new Error(`no derivation of ${path}`);
  const watches = installed.length;
  const count = derives.length;
  call.settle(derived);
  await flush();
  const confirmation = derives.findLast((d) => d.worktree.path === path);
  if (installed.length > watches && derives.length > count && confirmation !== undefined) {
    confirmation.settle(derived);
    await flush();
  }
};

const derivesOf = (path: string): DeriveCall[] => derives.filter((d) => d.worktree.path === path);

/** Fires a file-system event on every live watch of `path`. */
const fire = (path: string): void => {
  const live = installed.filter((w) => w.target.path === path && !w.closed);
  if (live.length === 0) throw new Error(`no live watch of ${path}`);
  for (const w of live) w.changed();
};

const byWorktree = (list: readonly ChangeStatus[]): ChangeStatus[] => [...list].sort((x, y) => x.worktree.localeCompare(y.worktree));

const sentLists = (repo = REPO): ChangeStatus[][] => sent.filter((s) => s.repo === repo).map((s) => byWorktree(s.changes));

const sentFlags = (repo = REPO): boolean[] => sent.filter((s) => s.repo === repo).map((s) => s.openspec);

const watchRepo = (repo: string, worktrees: readonly Worktree[]) =>
  changes.watch(repo, worktrees, (list, openspec) => {
    sent.push({ repo, changes: list, openspec });
  });

/** Watches REPO with A and B, both derived, A active and B without an entry. */
const started = async () => {
  const watch = watchRepo(REPO, [A, B]);
  await flush();
  await settle(A.path, ok(active(A.path), targetsOf(A.path)));
  await settle(B.path, ok(null, targetsOf(B.path)));
  return watch;
};

beforeEach(() => {
  vi.useFakeTimers();
  derives = [];
  installed = [];
  failing = new Set();
  logged = [];
  sent = [];
  changes = createChanges(options());
});

afterEach(async () => {
  const closing = changes.close();
  for (const call of derives) call.settle({ ok: false, error: 'closed' });
  await closing;
  vi.useRealTimers();
});

describe('computations', () => {
  it('derives every worktree when the watch starts', async () => {
    watchRepo(REPO, [A, B]);
    await flush();
    expect(derives.map((d) => d.worktree)).toEqual([A, B]);
  });

  it('sends the first list even when it is empty', async () => {
    watchRepo(REPO, [A]);
    await flush();
    await settle(A.path, ok(null));
    expect(sentLists()).toEqual([[]]);
  });

  it('sends the first list once every worktree was derived, listing those with an entry', async () => {
    watchRepo(REPO, [A, B]);
    await flush();
    await settle(A.path, ok(active(A.path)));
    expect(sentLists()).toEqual([]);
    await settle(B.path, ok(null));
    expect(sentLists()).toEqual([[active(A.path)]]);
  });

  it('sends a changed list and not an identical one', async () => {
    await started();
    fire(`${A.path}/openspec`);
    await flush(DEBOUNCE_MS);
    await settle(A.path, ok(active(A.path), targetsOf(A.path)));
    expect(sentLists()).toHaveLength(1);
    fire(`${A.path}/openspec`);
    await flush(DEBOUNCE_MS);
    await settle(A.path, ok(active(A.path, 1), targetsOf(A.path)));
    expect(sentLists()).toEqual([[active(A.path)], [active(A.path, 1)]]);
  });

  it('keeps the list in memory while watched', async () => {
    expect(changes.cached(REPO)).toBeNull();
    const watch = await started();
    expect(changes.cached(REPO)).toEqual({ changes: [active(A.path)], openspec: true });
    watch.close();
    expect(changes.cached(REPO)).toBeNull();
  });
});

describe('events', () => {
  it('recompute only the worktree whose target changed, after the debounce', async () => {
    await started();
    fire(`${B.path}/openspec`);
    await flush(DEBOUNCE_MS - 10);
    expect(derivesOf(B.path)).toHaveLength(2);
    await flush(10);
    expect(derivesOf(B.path)).toHaveLength(3);
    expect(derivesOf(A.path)).toHaveLength(2);
  });

  it('coalesce within the debounce', async () => {
    await started();
    for (let i = 0; i < 5; i++) {
      fire(`${A.path}/openspec`);
      await flush(20);
    }
    await flush(DEBOUNCE_MS);
    expect(derivesOf(A.path)).toHaveLength(3);
  });

  it('on a repo target recompute every worktree', async () => {
    await started();
    fire(REPO_TARGET.path);
    await flush(DEBOUNCE_MS);
    expect(derivesOf(A.path)).toHaveLength(3);
    expect(derivesOf(B.path)).toHaveLength(3);
  });

  it('follow the targets of the latest computation', async () => {
    await started();
    fire(`${A.path}/openspec`);
    await flush(DEBOUNCE_MS);
    const moved: WatchTarget = { path: `${A.path}/openspec/changes/archive/2026-12-16-a`, recursive: true };
    await settle(A.path, ok(active(A.path), [moved]));
    expect(installed.find((w) => w.target.path === `${A.path}/openspec`)?.closed).toBe(true);
    fire(moved.path);
    await flush(DEBOUNCE_MS);
    expect(derivesOf(A.path)).toHaveLength(5);
  });

  it('install one watch per target, kept across computations', async () => {
    await started();
    fire(`${A.path}/openspec`);
    await flush(DEBOUNCE_MS);
    await settle(A.path, ok(active(A.path), targetsOf(A.path)));
    expect(installed.filter((w) => w.target.path === `${A.path}/openspec`)).toHaveLength(1);
  });
});

describe('scheduling', () => {
  it('runs one computation per worktree at a time, with one rerun for any events meanwhile', async () => {
    await started();
    fire(`${A.path}/openspec`);
    await flush(DEBOUNCE_MS);
    expect(derivesOf(A.path)).toHaveLength(3);
    for (let i = 0; i < 3; i++) {
      fire(`${A.path}/openspec`);
      await flush(DEBOUNCE_MS);
    }
    expect(derivesOf(A.path)).toHaveLength(3);
    await settle(A.path, ok(active(A.path), targetsOf(A.path)));
    await flush(DEBOUNCE_MS);
    expect(derivesOf(A.path)).toHaveLength(4);
    await settle(A.path, ok(active(A.path), targetsOf(A.path)));
    await flush(DEBOUNCE_MS);
    expect(derivesOf(A.path)).toHaveLength(4);
  });

  it('never publishes the result of a computation superseded by an event', async () => {
    await started();
    fire(`${A.path}/openspec`);
    await flush(DEBOUNCE_MS);
    fire(`${A.path}/openspec`);
    await flush(DEBOUNCE_MS);
    await settle(A.path, ok(active(A.path, 1), targetsOf(A.path)));
    expect(sentLists()).toEqual([[active(A.path)]]);
    await flush(DEBOUNCE_MS);
    await settle(A.path, ok(active(A.path, 2), targetsOf(A.path)));
    expect(sentLists()).toEqual([[active(A.path)], [active(A.path, 2)]]);
  });

  it('runs at most 4 computations across repos, the others in the order asked', async () => {
    const [w, x, y] = ['/o.wt/w', '/o.wt/x', '/o.wt/y'].map((path) => worktree(path));
    watchRepo(REPO, [A, B, C]);
    watchRepo(OTHER, [w ?? A, x ?? A, y ?? A]);
    await flush();
    expect(derives.map((call) => call.worktree.path)).toEqual([A.path, B.path, C.path, '/o.wt/w']);
    await settle(B.path, ok(null));
    expect(derives.map((call) => call.worktree.path).slice(4)).toEqual(['/o.wt/x']);
    await settle(A.path, ok(null));
    await settle(C.path, ok(null));
    expect(derives.map((call) => call.worktree.path).slice(4)).toEqual(['/o.wt/x', '/o.wt/y']);
  });
});

describe('failures', () => {
  it('keep the last state, log, and send nothing', async () => {
    await started();
    fire(`${A.path}/openspec`);
    await flush(DEBOUNCE_MS);
    await settle(A.path, { ok: false, error: 'git status timed out' });
    expect(sentLists()).toEqual([[active(A.path)]]);
    expect(changes.cached(REPO)).toEqual({ changes: [active(A.path)], openspec: true });
    expect(logged.some((line) => line.includes(A.path) && line.includes('git status timed out'))).toBe(true);
  });

  it('keep the last state on a rejected derivation, logged', async () => {
    await started();
    fire(`${A.path}/openspec`);
    await flush(DEBOUNCE_MS);
    derivesOf(A.path).at(-1)?.fail(new Error('EIO: i/o error'));
    await flush();
    expect(changes.cached(REPO)).toEqual({ changes: [active(A.path)], openspec: true });
    expect(logged.some((line) => line.includes('EIO: i/o error'))).toBe(true);
  });

  it('keep the watches of a failed computation', async () => {
    await started();
    fire(`${A.path}/openspec`);
    await flush(DEBOUNCE_MS);
    await settle(A.path, { ok: false, error: 'boom' });
    fire(`${A.path}/openspec`);
    await flush(DEBOUNCE_MS);
    expect(derivesOf(A.path)).toHaveLength(4);
  });

  it('install the watches a failed first computation found, and recompute on their events', async () => {
    watchRepo(REPO, [A]);
    await flush();
    await settle(A.path, { ok: false, error: 'git status timed out', targets: targetsOf(A.path) });
    fire(`${A.path}/openspec`);
    await flush(DEBOUNCE_MS);
    await settle(A.path, ok(active(A.path), targetsOf(A.path)));
    expect(sentLists()).toEqual([[], [active(A.path)]]);
  });

  it('log a watch that cannot be installed once per repo, the others working', async () => {
    failing = new Set([`${A.path}/openspec`, `${B.path}/openspec`]);
    watchRepo(REPO, [A, B, C]);
    await flush();
    await settle(A.path, ok(active(A.path), targetsOf(A.path)));
    await settle(B.path, ok(null, targetsOf(B.path)));
    await settle(C.path, ok(null, targetsOf(C.path)));
    expect(sentLists()).toEqual([[active(A.path)]]);
    expect(logged).toHaveLength(1);
    expect(logged[0]).toContain(REPO);
    expect([`${A.path}/openspec`, `${B.path}/openspec`].some((path) => logged[0]?.includes(path))).toBe(true);
    fire(`${C.path}/openspec`);
    await flush(DEBOUNCE_MS);
    expect(derivesOf(C.path)).toHaveLength(3);
    fire(REPO_TARGET.path);
    await flush(DEBOUNCE_MS);
    await settle(A.path, ok(active(A.path), targetsOf(A.path)));
    expect(logged).toHaveLength(1);
  });

  it('log a repo that cannot be watched and still derive its worktrees', async () => {
    failing = new Set([REPO_TARGET.path]);
    watchRepo(REPO, [A]);
    await flush();
    await settle(A.path, ok(active(A.path)));
    expect(sentLists()).toEqual([[active(A.path)]]);
    expect(logged).toHaveLength(1);
  });
});

describe('worktree list updates', () => {
  it('derive an added worktree', async () => {
    const watch = await started();
    watch.update([A, B, C]);
    await flush();
    expect(derivesOf(C.path)).toHaveLength(1);
    await settle(C.path, ok(active(C.path)));
    expect(sentLists().at(-1)).toEqual([active(A.path), active(C.path)]);
  });

  it('drop a removed worktree, close its watches and never publish its pending result', async () => {
    const watch = await started();
    fire(`${A.path}/openspec`);
    await flush(DEBOUNCE_MS);
    watch.update([B]);
    await flush();
    expect(sentLists().at(-1)).toEqual([]);
    expect(installed.filter((w) => w.target.path === `${A.path}/openspec`).every((w) => w.closed)).toBe(true);
    await settle(A.path, ok(active(A.path, 5)));
    expect(sentLists().at(-1)).toEqual([]);
    expect(changes.cached(REPO)).toEqual({ changes: [], openspec: false });
  });

  it('recompute a worktree whose branch changed', async () => {
    const watch = await started();
    watch.update([A, { ...B, branch: 'egor/other' }]);
    await flush();
    expect(derivesOf(B.path)).toHaveLength(3);
    expect(derivesOf(B.path)[2]?.worktree.branch).toBe('egor/other');
    expect(derivesOf(A.path)).toHaveLength(2);
  });

  it('recompute a worktree that became detached', async () => {
    const watch = await started();
    watch.update([{ ...A, branch: null, detached: true }, B]);
    await flush();
    expect(derivesOf(A.path)).toHaveLength(3);
  });

  it('derive nothing for an identical list', async () => {
    const watch = await started();
    watch.update([A, B]);
    await flush(DEBOUNCE_MS);
    expect(derives).toHaveLength(4);
  });
});

describe('closing', () => {
  it('a watch closes its watches and stops its computations', async () => {
    const watch = await started();
    watch.close();
    expect(installed.every((w) => w.closed)).toBe(true);
    await flush(DEBOUNCE_MS);
    expect(derives).toHaveLength(4);
  });

  it('a watch drops its pending results', async () => {
    const watch = await started();
    fire(`${A.path}/openspec`);
    await flush(DEBOUNCE_MS);
    watch.close();
    await settle(A.path, ok(active(A.path, 3)));
    expect(sentLists()).toEqual([[active(A.path)]]);
  });

  it('closing all aborts computations, suppresses callbacks and settles once they ended', async () => {
    watchRepo(REPO, [A, B]);
    await flush();
    let closed = false;
    const closing = changes.close().then(() => (closed = true));
    expect(derives.every((d) => d.signal.aborted)).toBe(true);
    expect(installed.every((w) => w.closed)).toBe(true);
    await settle(A.path, ok(active(A.path)));
    expect(closed).toBe(false);
    await settle(B.path, ok(null));
    await closing;
    expect(closed).toBe(true);
    expect(sentLists()).toEqual([]);
  });

  it('a closed service watches nothing', async () => {
    await changes.close();
    watchRepo(REPO, [A]);
    await flush(DEBOUNCE_MS);
    expect(derives).toEqual([]);
    expect(installed).toEqual([]);
  });
});

describe('openspec flag', () => {
  const recompute = async (w: Worktree, derived: Derived): Promise<void> => {
    fire(`${w.path}/openspec`);
    await flush(DEBOUNCE_MS);
    await settle(w.path, derived);
  };

  /** Watches REPO with A and B, both without an entry, A with the directory as given. */
  const startedBare = async (aHas: boolean) => {
    const watch = watchRepo(REPO, [A, B]);
    await flush();
    await settle(A.path, ok(null, targetsOf(A.path), aHas));
    await settle(B.path, ok(null, targetsOf(B.path), false));
    return watch;
  };

  it('is sent with the first list, as the OR over worktrees', async () => {
    await startedBare(true);
    expect(sent).toEqual([{ repo: REPO, changes: [], openspec: true }]);
  });

  it('is false with the first list when no worktree has the directory', async () => {
    await startedBare(false);
    expect(sentFlags()).toEqual([false]);
  });

  it('is sent when only it changes', async () => {
    await startedBare(false);
    await recompute(B, ok(null, targetsOf(B.path), true));
    await recompute(B, ok(null, targetsOf(B.path), false));
    expect(sent.map((s) => [s.changes, s.openspec])).toEqual([
      [[], false],
      [[], true],
      [[], false],
    ]);
  });

  it('is not sent again when one of two worktrees with the directory loses it', async () => {
    await startedBare(true);
    await recompute(B, ok(null, targetsOf(B.path), true));
    expect(sentFlags()).toEqual([true]);
    await recompute(A, ok(null, targetsOf(A.path), false));
    expect(sentFlags()).toEqual([true]);
    expect(changes.cached(REPO)).toEqual({ changes: [], openspec: true });
  });

  it('is not sent when the list and the flag are unchanged', async () => {
    await startedBare(true);
    await recompute(A, ok(null, targetsOf(A.path), true));
    expect(sent).toHaveLength(1);
  });

  it.each([true, false])('keeps %s across a failure, sending nothing', async (has) => {
    await startedBare(has);
    await recompute(A, { ok: false, error: 'stat failed' });
    expect(sentFlags()).toEqual([has]);
    expect(changes.cached(REPO)).toEqual({ changes: [], openspec: has });
  });

  it('counts a worktree whose first computation failed as without the directory', async () => {
    watchRepo(REPO, [A]);
    await flush();
    await settle(A.path, { ok: false, error: 'stat failed', targets: targetsOf(A.path) });
    expect(sent).toEqual([{ repo: REPO, changes: [], openspec: false }]);
    await recompute(A, ok(null, targetsOf(A.path), true));
    expect(sentFlags()).toEqual([false, true]);
  });

  it('is kept in memory with the list', async () => {
    expect(changes.cached(REPO)).toBeNull();
    await startedBare(true);
    expect(changes.cached(REPO)).toEqual({ changes: [], openspec: true });
    await recompute(A, ok(active(A.path), targetsOf(A.path), true));
    expect(changes.cached(REPO)).toEqual({ changes: [active(A.path)], openspec: true });
  });

  it('stops counting a dropped worktree', async () => {
    const watch = await startedBare(true);
    watch.update([B]);
    await flush();
    expect(sentFlags()).toEqual([true, false]);
    expect(changes.cached(REPO)).toEqual({ changes: [], openspec: false });
  });

  it('counts a detached worktree', async () => {
    const D = worktree('/r.wt/d', null);
    watchRepo(REPO, [D]);
    await flush();
    await settle(D.path, ok(null, [{ path: D.path, recursive: false }], true));
    expect(sentFlags()).toEqual([true]);
  });
});
