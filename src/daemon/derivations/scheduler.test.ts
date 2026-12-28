import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Worktree } from '../../protocol/index.js';
import { createDerivations, type Derivations, type Derived, type DerivationsOptions } from './scheduler.js';

const DEBOUNCE_MS = 100;
const REPO = '/r';
const REPO_TARGET = '/r/.git';

type Result = Derived<number, string>;

interface Deferred<T> {
  resolve: (value: T) => void;
  reject: (error: Error) => void;
}

interface DeriveCall extends Deferred<Result> {
  worktree: Worktree;
}

interface Installed {
  path: string;
  changed: () => void;
  closed: boolean;
}

const worktree = (path: string): Worktree => ({
  path,
  head: null,
  branch: 'b',
  detached: false,
  locked: false,
  prunable: false,
  bare: false,
  main: false,
});

const A = worktree('/r.wt/a');
const B = worktree('/r.wt/b');

let derives: DeriveCall[];
let refreshes: Deferred<readonly string[]>[];
let installed: Installed[];
let logged: string[];
let sent: number[][];
let derivations: Derivations<number[]>;

const options = (): DerivationsOptions<number, string, number[]> => ({
  what: 'value',
  derive: (w) =>
    new Promise((resolve, reject) => {
      derives.push({ worktree: w, resolve, reject });
    }),
  repoTargets: () =>
    new Promise((resolve, reject) => {
      refreshes.push({ resolve, reject });
    }),
  keyOf: (t) => t,
  pathOf: (t) => t,
  watch: (path, changed) => {
    const entry: Installed = { path, changed, closed: false };
    installed.push(entry);
    return {
      close: () => {
        entry.closed = true;
      },
    };
  },
  report: (values) => values.flatMap((v) => (v.value === null ? [] : [v.value])),
  differs: () => false,
  log: (line) => {
    logged.push(line);
  },
  debounceMs: DEBOUNCE_MS,
});

const flush = async (ms = 0): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms);
};

const derivesOf = (path: string): DeriveCall[] => derives.filter((d) => d.worktree.path === path);

const latest = (path: string): DeriveCall => {
  const call = derives.findLast((d) => d.worktree.path === path);
  if (call === undefined) throw new Error(`no derivation of ${path}`);
  return call;
};

const live = (path: string): Installed[] => installed.filter((w) => w.path === path && !w.closed);

const fire = (path: string): void => {
  for (const w of live(path)) w.changed();
};

/** Watches REPO with `worktrees` and resolves its first refresh to REPO_TARGET. */
const watchRepo = async (worktrees: readonly Worktree[]) => {
  const watch = derivations.watch(REPO, worktrees, (list) => {
    sent.push(list);
  });
  refreshes[0]?.resolve([REPO_TARGET]);
  await flush();
  return watch;
};

beforeEach(() => {
  vi.useFakeTimers();
  derives = [];
  refreshes = [];
  installed = [];
  logged = [];
  sent = [];
  derivations = createDerivations(options());
});

afterEach(async () => {
  const closing = derivations.close();
  for (const call of derives) call.resolve({ ok: false, error: 'closed' });
  await closing;
  vi.useRealTimers();
});

describe('createDerivations', () => {
  it('derives the worktrees only once the repo targets are watched', async () => {
    derivations.watch(REPO, [A], () => undefined);
    await flush();
    expect(derives).toHaveLength(0);
    refreshes[0]?.resolve([REPO_TARGET]);
    await flush();
    expect(live(REPO_TARGET)).toHaveLength(1);
    expect(derivesOf(A.path)).toHaveLength(1);
  });

  it('derives once more under a newly installed watch, sending what that sees', async () => {
    await watchRepo([A]);
    latest(A.path).resolve({ ok: true, value: 1, targets: ['/t/a'] });
    await flush();
    expect(derivesOf(A.path)).toHaveLength(2);
    latest(A.path).resolve({ ok: true, value: 2, targets: ['/t/a'] });
    await flush();
    expect(derivesOf(A.path)).toHaveLength(2);
    expect(sent).toEqual([[1], [2]]);
  });

  it('does not derive again when no watch was installed', async () => {
    await watchRepo([A]);
    latest(A.path).resolve({ ok: true, value: 1, targets: [] });
    await flush();
    expect(derivesOf(A.path)).toHaveLength(1);
  });

  it('logs a superseded failure but neither counts nor sends it', async () => {
    await watchRepo([A]);
    fire(REPO_TARGET);
    latest(A.path).resolve({ ok: false, error: 'aborted' });
    await flush();
    expect(logged.some((line) => line.includes('aborted'))).toBe(true);
    expect(sent).toEqual([]);
    await flush(DEBOUNCE_MS);
    refreshes[1]?.resolve([REPO_TARGET]);
    await flush();
    latest(A.path).resolve({ ok: true, value: 2, targets: [] });
    await flush();
    expect(sent).toEqual([[2]]);
  });

  it('installs the watches a failure carries and recomputes on their events', async () => {
    await watchRepo([A]);
    latest(A.path).resolve({ ok: false, error: 'EACCES', targets: ['/t/a'] });
    await flush();
    expect(live('/t/a')).toHaveLength(1);
    latest(A.path).resolve({ ok: false, error: 'EACCES', targets: ['/t/a'] });
    await flush();
    fire('/t/a');
    await flush(DEBOUNCE_MS);
    latest(A.path).resolve({ ok: true, value: 3, targets: ['/t/a'] });
    await flush();
    expect(sent).toEqual([[], [3]]);
  });

  it('drops a refresh that a newer one superseded', async () => {
    await watchRepo([A, B]);
    fire(REPO_TARGET);
    await flush(DEBOUNCE_MS);
    fire(REPO_TARGET);
    await flush(DEBOUNCE_MS);
    expect(refreshes).toHaveLength(3);
    refreshes[2]?.resolve(['/new']);
    await flush();
    refreshes[1]?.resolve(['/stale']);
    await flush();
    expect(live('/new')).toHaveLength(1);
    expect(installed.some((w) => w.path === '/stale')).toBe(false);
  });

  it('logs a refresh that fails and still derives the worktrees', async () => {
    derivations.watch(REPO, [A], () => undefined);
    refreshes[0]?.reject(new Error('EIO'));
    await flush();
    expect(logged).toEqual([`cannot watch ${REPO}: EIO`]);
    expect(derivesOf(A.path)).toHaveLength(1);
  });
});
