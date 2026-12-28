import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClaudeSession, Worktree } from '../../protocol/index.js';
import type { Derived, Dir } from './derive.js';
import { createSessions, type Sessions, type SessionsOptions } from './monitor.js';

const DEBOUNCE_MS = 100;
const REPO = '/r';
const OTHER = '/o';
const CONFIG_PARENT = '/home/u';
const PROJECTS = '/home/u/.claude/projects';
const MINUTE = 60_000;
const T1 = 1798369740000;
const T2 = T1 + MINUTE;

interface DeriveCall {
  worktree: Worktree;
  signal: AbortSignal;
  settle: (derived: Derived) => void;
  fail: (error: Error) => void;
}

interface Installed {
  path: string;
  changed: () => void;
  closed: boolean;
}

const worktree = (path: string, fields: Partial<Worktree> = {}): Worktree => ({
  path,
  head: null,
  branch: `egor/${path.slice(path.lastIndexOf('/') + 1)}`,
  detached: false,
  locked: false,
  prunable: false,
  bare: false,
  main: false,
  ...fields,
});

const A = worktree('/r.wt/a');
const B = worktree('/r.wt/b');
const C = worktree('/r.wt/c');

const dirOf = (path: string): string => `${PROJECTS}/${path.replaceAll(/[^A-Za-z0-9]/g, '-')}`;
/** The directory at `path`; `id` changes when it is replaced. */
const dir = (path: string, id = '1:1'): Dir => ({ path, id });
const targetsOf = (path: string): Dir[] => [dir(dirOf(path))];
const ok = (last: number | null, targets: readonly Dir[] = []): Derived => ({ ok: true, value: last, targets });
const session = (path: string, last = T1): ClaudeSession => ({ worktree: path, last });

let derives: DeriveCall[];
let installed: Installed[];
/** Paths whose watch cannot be installed. */
let failing: Set<string>;
/** What the nearest existing ancestor of the projects directory currently is. */
let ancestor: string | null;
/** The identity of the ancestor directory. */
let ancestorId: string;
let ancestorCalls: number;
let logged: string[];
let sent: { repo: string; sessions: ClaudeSession[] }[];
let sessions: Sessions;

const options = (): SessionsOptions => ({
  derive: (w, signal) =>
    new Promise((resolve, reject) => {
      derives.push({ worktree: w, signal, settle: resolve, fail: reject });
    }),
  ancestor: () => {
    ancestorCalls++;
    return Promise.resolve(ancestor === null ? null : dir(ancestor, ancestorId));
  },
  watch: ({ path }, changed) => {
    if (failing.has(path)) throw Object.assign(new Error('ENOSPC: System limit for number of file watchers reached'), { code: 'ENOSPC' });
    const entry: Installed = { path, changed, closed: false };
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
  const live = installed.filter((w) => w.path === path && !w.closed);
  if (live.length === 0) throw new Error(`no live watch of ${path}`);
  for (const w of live) w.changed();
};

const liveWatches = (path: string): Installed[] => installed.filter((w) => w.path === path && !w.closed);

const sentLists = (repo = REPO): ClaudeSession[][] => sent.filter((s) => s.repo === repo).map((s) => s.sessions);

const watchRepo = (repo: string, worktrees: readonly Worktree[]) =>
  sessions.watch(repo, worktrees, (list) => {
    sent.push({ repo, sessions: list });
  });

/** Watches REPO with A and B, both derived, A with a session at T1 and B without one. */
const started = async () => {
  const watch = watchRepo(REPO, [A, B]);
  await flush();
  await settle(A.path, ok(T1, targetsOf(A.path)));
  await settle(B.path, ok(null, targetsOf(B.path)));
  return watch;
};

/** Fires an event on `path`'s project directory, waits out the debounce and settles the recomputation. */
const recompute = async (path: string, derived: Derived): Promise<void> => {
  fire(dirOf(path));
  await flush(DEBOUNCE_MS);
  await settle(path, derived);
};

beforeEach(() => {
  vi.useFakeTimers();
  derives = [];
  installed = [];
  failing = new Set();
  ancestor = PROJECTS;
  ancestorId = '1:1';
  ancestorCalls = 0;
  logged = [];
  sent = [];
  sessions = createSessions(options());
});

afterEach(async () => {
  const closing = sessions.close();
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

  it('sends the first list once every worktree was derived, listing those with a session', async () => {
    watchRepo(REPO, [A, B]);
    await flush();
    await settle(A.path, ok(T1));
    expect(sentLists()).toEqual([]);
    await settle(B.path, ok(null));
    expect(sentLists()).toEqual([[session(A.path)]]);
  });

  it('sends the first list even when it is empty', async () => {
    watchRepo(REPO, [A]);
    await flush();
    await settle(A.path, ok(null));
    expect(sentLists()).toEqual([[]]);
  });

  it('lists entries in path order', async () => {
    watchRepo(REPO, [C, A, B]);
    await flush();
    await settle(C.path, ok(T2));
    await settle(A.path, ok(T1));
    await settle(B.path, ok(T1));
    expect(sentLists()).toEqual([[session(A.path), session(B.path), session(C.path, T2)]]);
  });

  it('sends a changed list', async () => {
    await started();
    await recompute(A.path, ok(T2, targetsOf(A.path)));
    expect(sentLists()).toEqual([[session(A.path)], [session(A.path, T2)]]);
  });

  it('sends nothing when the minute is unchanged', async () => {
    await started();
    await recompute(A.path, ok(T1, targetsOf(A.path)));
    expect(sentLists()).toHaveLength(1);
  });

  it('sends a list without a worktree whose last log went', async () => {
    await started();
    await recompute(A.path, ok(null, targetsOf(A.path)));
    expect(sentLists()).toEqual([[session(A.path)], []]);
  });

  it('keeps the list in memory while watched', async () => {
    expect(sessions.cached(REPO)).toBeNull();
    const watch = await started();
    expect(sessions.cached(REPO)).toEqual([session(A.path)]);
    watch.close();
    expect(sessions.cached(REPO)).toBeNull();
  });

  it('keeps nothing before the first list is complete', async () => {
    watchRepo(REPO, [A, B]);
    await flush();
    await settle(A.path, ok(T1));
    expect(sessions.cached(REPO)).toBeNull();
  });
});

describe('eligibility', () => {
  it('lists no bare or prunable worktree', async () => {
    const bare = worktree('/r.wt/bare', { bare: true, branch: null });
    const prunable = worktree('/r.wt/prunable', { prunable: true });
    watchRepo(REPO, [A, bare, prunable]);
    await flush();
    for (const w of [A, bare, prunable]) await settle(w.path, ok(T1));
    expect(sentLists()).toEqual([[session(A.path)]]);
  });

  it('drops a worktree that turned prunable', async () => {
    const watch = await started();
    watch.update([{ ...A, prunable: true }, B]);
    await flush();
    expect(sentLists().at(-1)).toEqual([]);
    expect(sessions.cached(REPO)).toEqual([]);
  });
});

describe('events', () => {
  it('recompute only the worktree whose project directory changed, after the debounce', async () => {
    await started();
    fire(dirOf(B.path));
    await flush(DEBOUNCE_MS - 10);
    expect(derivesOf(B.path)).toHaveLength(2);
    await flush(10);
    expect(derivesOf(B.path)).toHaveLength(3);
    expect(derivesOf(A.path)).toHaveLength(2);
  });

  it('coalesce within the debounce', async () => {
    await started();
    for (let i = 0; i < 5; i++) {
      fire(dirOf(A.path));
      await flush(20);
    }
    await flush(DEBOUNCE_MS);
    expect(derivesOf(A.path)).toHaveLength(3);
  });

  it('on the projects directory recompute every worktree', async () => {
    await started();
    fire(PROJECTS);
    await flush(DEBOUNCE_MS);
    expect(derivesOf(A.path)).toHaveLength(3);
    expect(derivesOf(B.path)).toHaveLength(3);
  });

  it('watch the project directories the latest computation found, one watch each', async () => {
    watchRepo(REPO, [A]);
    await flush();
    await settle(A.path, ok(null, []));
    expect(liveWatches(dirOf(A.path))).toHaveLength(0);
    fire(PROJECTS);
    await flush(DEBOUNCE_MS);
    await settle(A.path, ok(T1, targetsOf(A.path)));
    expect(sentLists()).toEqual([[], [session(A.path)]]);
    await recompute(A.path, ok(T1, targetsOf(A.path)));
    expect(installed.filter((w) => w.path === dirOf(A.path))).toHaveLength(1);
  });

  it('close the watch of a project directory gone from the latest computation', async () => {
    await started();
    await recompute(A.path, ok(null, []));
    expect(liveWatches(dirOf(A.path))).toHaveLength(0);
  });

  it('replace the watch of a project directory replaced at its path', async () => {
    await started();
    await recompute(A.path, ok(T1, [dir(dirOf(A.path), '2:2')]));
    expect(installed.filter((w) => w.path === dirOf(A.path))).toHaveLength(2);
    expect(liveWatches(dirOf(A.path))).toHaveLength(1);
  });
});

describe('the projects directory', () => {
  it('is watched once per repo when it exists', async () => {
    await started();
    expect(liveWatches(PROJECTS)).toHaveLength(1);
  });

  it('is waited for at its nearest existing ancestor, re-targeted when that changes', async () => {
    ancestor = CONFIG_PARENT;
    watchRepo(REPO, [A, B]);
    await flush();
    await settle(A.path, ok(null));
    await settle(B.path, ok(null));
    expect(liveWatches(CONFIG_PARENT)).toHaveLength(1);
    expect(liveWatches(PROJECTS)).toHaveLength(0);
    ancestor = PROJECTS;
    fire(CONFIG_PARENT);
    await flush(DEBOUNCE_MS);
    expect(ancestorCalls).toBeGreaterThanOrEqual(2);
    expect(liveWatches(CONFIG_PARENT)).toHaveLength(0);
    expect(liveWatches(PROJECTS)).toHaveLength(1);
    expect(derivesOf(A.path)).toHaveLength(2);
    expect(derivesOf(B.path)).toHaveLength(2);
    await settle(A.path, ok(T1, targetsOf(A.path)));
    await settle(B.path, ok(null));
    expect(sentLists()).toEqual([[], [session(A.path)]]);
  });

  it('is waited for again at an ancestor once it is removed', async () => {
    await started();
    ancestor = CONFIG_PARENT;
    fire(PROJECTS);
    await flush(DEBOUNCE_MS);
    expect(liveWatches(PROJECTS)).toHaveLength(0);
    expect(liveWatches(CONFIG_PARENT)).toHaveLength(1);
  });

  it('is watched anew once replaced at its path', async () => {
    await started();
    ancestorId = '2:2';
    fire(PROJECTS);
    await flush(DEBOUNCE_MS);
    expect(installed.filter((w) => w.path === PROJECTS)).toHaveLength(2);
    expect(liveWatches(PROJECTS)).toHaveLength(1);
  });

  it('is not watched when no ancestor exists, and the worktrees are still derived', async () => {
    ancestor = null;
    watchRepo(REPO, [A]);
    await flush();
    await settle(A.path, ok(null));
    expect(installed).toEqual([]);
    expect(sentLists()).toEqual([[]]);
  });
});

describe('scheduling', () => {
  it('runs one computation per worktree at a time, with one rerun for any events meanwhile', async () => {
    await started();
    fire(dirOf(A.path));
    await flush(DEBOUNCE_MS);
    expect(derivesOf(A.path)).toHaveLength(3);
    for (let i = 0; i < 3; i++) {
      fire(dirOf(A.path));
      await flush(DEBOUNCE_MS);
    }
    expect(derivesOf(A.path)).toHaveLength(3);
    await settle(A.path, ok(T1, targetsOf(A.path)));
    await flush(DEBOUNCE_MS);
    expect(derivesOf(A.path)).toHaveLength(4);
    await settle(A.path, ok(T1, targetsOf(A.path)));
    await flush(DEBOUNCE_MS);
    expect(derivesOf(A.path)).toHaveLength(4);
  });

  it('never publishes the result of a computation superseded by an event', async () => {
    await started();
    fire(dirOf(A.path));
    await flush(DEBOUNCE_MS);
    fire(dirOf(A.path));
    await flush(DEBOUNCE_MS);
    await settle(A.path, ok(null, targetsOf(A.path)));
    expect(sentLists()).toEqual([[session(A.path)]]);
    await flush(DEBOUNCE_MS);
    await settle(A.path, ok(T2, targetsOf(A.path)));
    expect(sentLists()).toEqual([[session(A.path)], [session(A.path, T2)]]);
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
  it('keep the last entry, log, and send nothing', async () => {
    await started();
    await recompute(A.path, { ok: false, error: `EACCES: permission denied, scandir '${dirOf(A.path)}'` });
    expect(sentLists()).toEqual([[session(A.path)]]);
    expect(sessions.cached(REPO)).toEqual([session(A.path)]);
    expect(logged.some((line) => line.includes(A.path) && line.includes('EACCES'))).toBe(true);
  });

  it('keep the last entry on a rejected derivation, logged', async () => {
    await started();
    fire(dirOf(A.path));
    await flush(DEBOUNCE_MS);
    derivesOf(A.path).at(-1)?.fail(new Error('EIO: i/o error'));
    await flush();
    expect(sessions.cached(REPO)).toEqual([session(A.path)]);
    expect(logged.some((line) => line.includes('EIO: i/o error'))).toBe(true);
  });

  it('count a worktree whose first computation failed as without a session', async () => {
    watchRepo(REPO, [A, B]);
    await flush();
    await settle(A.path, { ok: false, error: 'EACCES' });
    await settle(B.path, ok(T1));
    expect(sentLists()).toEqual([[session(B.path)]]);
  });

  it('keep no entry of a worktree no longer eligible', async () => {
    const watch = await started();
    watch.update([{ ...A, prunable: true }, B]);
    await flush();
    await recompute(A.path, { ok: false, error: 'EACCES' });
    expect(sessions.cached(REPO)).toEqual([]);
  });

  it('keep the watches of a failed computation', async () => {
    await started();
    await recompute(A.path, { ok: false, error: 'boom' });
    fire(dirOf(A.path));
    await flush(DEBOUNCE_MS);
    expect(derivesOf(A.path)).toHaveLength(4);
  });

  it('log a watch that cannot be installed once per repo, the others working', async () => {
    failing = new Set([dirOf(A.path), dirOf(B.path)]);
    watchRepo(REPO, [A, B, C]);
    await flush();
    await settle(A.path, ok(T1, targetsOf(A.path)));
    await settle(B.path, ok(null, targetsOf(B.path)));
    await settle(C.path, ok(null, targetsOf(C.path)));
    expect(sentLists()).toEqual([[session(A.path)]]);
    expect(logged).toHaveLength(1);
    expect(logged[0]).toContain(REPO);
    fire(dirOf(C.path));
    await flush(DEBOUNCE_MS);
    expect(derivesOf(C.path)).toHaveLength(3);
  });

  it('log a projects directory that cannot be watched and still derive the worktrees', async () => {
    failing = new Set([PROJECTS]);
    watchRepo(REPO, [A]);
    await flush();
    await settle(A.path, ok(T1));
    expect(sentLists()).toEqual([[session(A.path)]]);
    expect(logged).toHaveLength(1);
    expect(logged[0]).toContain(PROJECTS);
  });
});

describe('worktree list updates', () => {
  it('derive an added worktree', async () => {
    const watch = await started();
    watch.update([A, B, C]);
    await flush();
    expect(derivesOf(C.path)).toHaveLength(1);
    await settle(C.path, ok(T2));
    expect(sentLists().at(-1)).toEqual([session(A.path), session(C.path, T2)]);
  });

  it('drop a removed worktree, close its watches and never publish its pending result', async () => {
    const watch = await started();
    fire(dirOf(A.path));
    await flush(DEBOUNCE_MS);
    watch.update([B]);
    await flush();
    expect(sentLists().at(-1)).toEqual([]);
    expect(liveWatches(dirOf(A.path))).toHaveLength(0);
    await settle(A.path, ok(T2));
    expect(sentLists().at(-1)).toEqual([]);
    expect(sessions.cached(REPO)).toEqual([]);
  });

  it('derive nothing for an identical list', async () => {
    const watch = await started();
    watch.update([A, B]);
    await flush(DEBOUNCE_MS);
    expect(derives).toHaveLength(4);
    expect(sentLists()).toHaveLength(1);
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
    fire(dirOf(A.path));
    await flush(DEBOUNCE_MS);
    watch.close();
    await settle(A.path, ok(T2));
    expect(sentLists()).toEqual([[session(A.path)]]);
  });

  it('a second watch of a repo replaces the first', async () => {
    await started();
    const before = installed.length;
    watchRepo(REPO, [A]);
    expect(installed.slice(0, before).every((w) => w.closed)).toBe(true);
    await flush();
    expect(derivesOf(A.path)).toHaveLength(3);
  });

  it('closing all aborts computations, suppresses callbacks and settles once they ended', async () => {
    watchRepo(REPO, [A, B]);
    await flush();
    let closed = false;
    const closing = sessions.close().then(() => (closed = true));
    expect(derives.every((d) => d.signal.aborted)).toBe(true);
    expect(installed.every((w) => w.closed)).toBe(true);
    await settle(A.path, ok(T1));
    expect(closed).toBe(false);
    await settle(B.path, ok(null));
    await closing;
    expect(closed).toBe(true);
    expect(sentLists()).toEqual([]);
  });

  it('a closed service watches nothing', async () => {
    await sessions.close();
    watchRepo(REPO, [A]);
    await flush(DEBOUNCE_MS);
    expect(derives).toEqual([]);
    expect(installed).toEqual([]);
  });
});
