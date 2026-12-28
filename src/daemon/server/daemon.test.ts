import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DaemonClient } from '../../../test/support/daemon-client.js';
import { sleep } from '../../../test/support/daemon-host.js';
import { writeFileAtomic } from '../../platform/files/index.js';
import type { ChangeStatus, ClaudeSession, Layout, PrStatus, Worktree } from '../../protocol/index.js';
import { StateStore } from '../state/index.js';
import { SpawnError, TerminalProcess, type TerminalEvents, type TerminalLauncher, type TerminalSpec } from '../terminals/index.js';
import { NotARepoError, type WorktreeHandlers, type WorktreeRisks, type WorktreeWatch } from '../worktrees/index.js';
import { Daemon, type DaemonServices } from './daemon.js';

const REPO = '/r';
const MAX_TERMINALS = 1024;
const WT = '/r.worktrees/feat';
const worktrees: Worktree[] = [
  { path: REPO, head: null, branch: 'main', detached: false, locked: false, prunable: false, bare: false, main: true },
  { path: WT, head: null, branch: 'feat', detached: false, locked: false, prunable: false, bare: false, main: false },
];
const ANY_REQ: unknown = expect.any(Number);
const NO_RISK: WorktreeRisks = { bases: ['main', 'origin/main'], ahead: 0, fetchFailed: [], changes: 0 };

type ContainerOutcome = Awaited<ReturnType<DaemonServices['removeContainers']>>;

/** A promise settled only by its `release`. */
const held = <T>(): { promise: Promise<T>; release: (value: T) => void } => {
  let release: (value: T) => void = () => undefined;
  const promise = new Promise<T>((resolve) => {
    release = resolve;
  });
  return { promise, release };
};

interface FakePrWatch {
  repo: string;
  worktrees: readonly Worktree[];
  changed: (prs: PrStatus[]) => void;
  updates: (readonly Worktree[])[];
  closed: boolean;
}

interface FakeChangeWatch {
  repo: string;
  worktrees: readonly Worktree[];
  changed: (changes: ChangeStatus[], openspec: boolean) => void;
  updates: (readonly Worktree[])[];
  closed: boolean;
}

interface FakeSessionWatch {
  repo: string;
  worktrees: readonly Worktree[];
  changed: (sessions: ClaudeSession[]) => void;
  updates: (readonly Worktree[])[];
  closed: boolean;
}

interface PendingSpawn {
  spec: TerminalSpec;
  events: TerminalEvents;
  resolve: (process: TerminalProcess) => void;
  reject: (error: Error) => void;
}

let dir: string;
let socketPath: string;
let server: Server;
let daemon: Daemon;
let store: StateStore;
let clients: DaemonClient[];
/** Spawns that have not finished; they finish only when a test settles them. */
let spawns: PendingSpawn[];
/** Watch starts held back until released, when set. */
let heldWatches: (() => void)[] | null;
/** State writes held back until released, when set. */
let heldWrites: (() => void)[] | null;
let watchHandlers: WorktreeHandlers[];
/** What the risk check answers; a held promise keeps a removal in progress. */
let risks: Promise<WorktreeRisks>;
let riskChecks: number;
let removed: string[];
/** What `git worktree remove` fails with, if anything. */
let removeError: Error | null;
/** What reading a worktree's container roots answers. */
let containerRoots: (path: string) => Promise<string[]>;
/** What a container removal answers; a held promise keeps it running. */
let containerOutcome: () => Promise<ContainerOutcome>;
/** The roots of each container removal, in order. */
let containerRemovals: (readonly string[])[];
/** The worktree services in the order called. */
let calls: ('roots' | 'git' | 'containers')[];
let logged: string[];
let reported: unknown[];
let prWatches: FakePrWatch[];
/** Pull request statuses the fake keeps per repo. */
let prCache: Map<string, PrStatus[]>;
/** What closing pull requests waits for. */
let prsClosed: Promise<void>;
let prsCloses: number;
let changeWatches: FakeChangeWatch[];
/** Change statuses the fake keeps per repo. */
let changeCache: Map<string, { changes: ChangeStatus[]; openspec: boolean }>;
/** What closing change statuses waits for. */
let changesClosed: Promise<void>;
let changesCloses: number;
let sessionWatches: FakeSessionWatch[];
/** Claude sessions the fake keeps per repo. */
let sessionCache: Map<string, ClaudeSession[]>;
/** What closing Claude sessions waits for. */
let sessionsClosed: Promise<void>;
let sessionsCloses: number;
/** What starting a repo watch and reading a repo's origin fail with, if anything. */
let watchError: Error | null;
let originError: Error | null;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'wtd-daemon-'));
  socketPath = join(dir, 'd.sock');
  clients = [];
  spawns = [];
  heldWatches = null;
  heldWrites = null;
  watchHandlers = [];
  risks = Promise.resolve(NO_RISK);
  riskChecks = 0;
  removed = [];
  removeError = null;
  containerRoots = (path) => Promise.resolve([path]);
  containerOutcome = () => Promise.resolve({ ok: true, removed: [] });
  containerRemovals = [];
  calls = [];
  logged = [];
  reported = [];
  prWatches = [];
  prCache = new Map();
  prsClosed = Promise.resolve();
  prsCloses = 0;
  changeWatches = [];
  changeCache = new Map();
  changesClosed = Promise.resolve();
  changesCloses = 0;
  sessionWatches = [];
  sessionCache = new Map();
  sessionsClosed = Promise.resolve();
  sessionsCloses = 0;
  watchError = null;
  originError = null;
  const changes: DaemonServices['changes'] = {
    watch: (repo, list, changed) => {
      const watch: FakeChangeWatch = { repo, worktrees: list, changed, updates: [], closed: false };
      changeWatches.push(watch);
      return {
        update: (next) => {
          watch.updates.push(next);
        },
        close: () => {
          watch.closed = true;
        },
      };
    },
    cached: (repo) => changeCache.get(repo) ?? null,
    close: () => {
      changesCloses++;
      return changesClosed;
    },
  };
  const sessions: DaemonServices['sessions'] = {
    watch: (repo, list, changed) => {
      const watch: FakeSessionWatch = { repo, worktrees: list, changed, updates: [], closed: false };
      sessionWatches.push(watch);
      return {
        update: (next) => {
          watch.updates.push(next);
        },
        close: () => {
          watch.closed = true;
        },
      };
    },
    cached: (repo) => sessionCache.get(repo) ?? null,
    close: () => {
      sessionsCloses++;
      return sessionsClosed;
    },
  };
  const prs: DaemonServices['prs'] = {
    watch: (repo, list, changed) => {
      const watch: FakePrWatch = { repo, worktrees: list, changed, updates: [], closed: false };
      prWatches.push(watch);
      return {
        update: (next) => {
          watch.updates.push(next);
        },
        close: () => {
          watch.closed = true;
        },
      };
    },
    cached: (repo) => prCache.get(repo) ?? null,
    close: () => {
      prsCloses++;
      return prsClosed;
    },
  };
  const services: DaemonServices = {
    prs,
    changes,
    sessions,
    watchWorktrees: async (_repo, handlers) => {
      if (watchError !== null) throw watchError;
      watchHandlers.push(handlers);
      if (heldWatches !== null) {
        const held = heldWatches;
        await new Promise<void>((resolve) => held.push(resolve));
      }
      const watch: WorktreeWatch = { worktrees, close: () => undefined };
      return watch;
    },
    listWorktrees: () => Promise.resolve(worktrees),
    discoverRepos: () => Promise.resolve([]),
    readOrigin: () => (originError === null ? Promise.resolve(null) : Promise.reject(originError)),
    worktreeRisks: () => {
      riskChecks++;
      return risks;
    },
    removeWorktree: (_repo, worktree) => {
      calls.push('git');
      if (removeError !== null) return Promise.reject(removeError);
      removed.push(worktree.path);
      return Promise.resolve();
    },
    containerRoots: (path) => {
      calls.push('roots');
      return containerRoots(path);
    },
    removeContainers: (roots) => {
      calls.push('containers');
      containerRemovals.push(roots);
      return containerOutcome();
    },
    spawnTerminal: (spec, events) =>
      new Promise((resolve, reject) => {
        spawns.push({ spec, events, resolve, reject });
      }),
  };
  store = await StateStore.load(join(dir, 'state.json'), {
    write: async (path, data) => {
      if (heldWrites !== null) {
        const held = heldWrites;
        await new Promise<void>((resolve) => held.push(resolve));
      }
      await writeFileAtomic(path, data);
    },
  });
  daemon = new Daemon({
    services,
    version: '0.0.0-test',
    instance: 'test_daemon',
    store,
    env: process.env,
    shutdown: () => undefined,
    report: (error) => {
      reported.push(error);
    },
    log: (line) => {
      logged.push(line);
    },
  });
  server = createServer((socket) => {
    daemon.accept(socket);
  });
  await new Promise<void>((resolve) => server.listen(socketPath, resolve));
});

afterEach(async () => {
  for (const client of clients) client.close();
  await new Promise((resolve) => server.close(resolve));
  // A state write still in flight would add a file while the directory is removed.
  await store.flush();
  rmSync(dir, { recursive: true, force: true });
});

const connected = async (): Promise<DaemonClient> => {
  const client = await DaemonClient.connect(socketPath);
  clients.push(client);
  await client.handshake();
  return client;
};

const create = (client: DaemonClient, req: number): void => {
  client.send({ t: 'createTerm', req, worktree: REPO, preset: 'shell', command: null, cols: 80, rows: 24, memory: {} });
};

it('counts terminals still starting against the per-repo limit, and frees the slot of a failed start', async () => {
  const client = await connected();
  await client.watch(REPO);
  const from = client.mark();
  for (let req = 1; req <= MAX_TERMINALS + 1; req++) create(client, req);
  expect(await client.waitFor('error', (m) => m.code === 'busy', { from })).toMatchObject({ req: MAX_TERMINALS + 1 });
  expect(spawns).toHaveLength(MAX_TERMINALS);

  spawns[0]?.reject(new SpawnError('no shell'));
  expect(await client.waitFor('error', (m) => m.req === 1, { from })).toMatchObject({ code: 'spawn-failed' });
  create(client, MAX_TERMINALS + 2);
  await sleep(100);
  expect(spawns).toHaveLength(MAX_TERMINALS + 1);
});

it('closes a terminal whose start was in flight when shutdown began', async () => {
  const client = await connected();
  await client.watch(REPO);
  create(client, 1);
  await vi.waitFor(() => {
    expect(spawns).toHaveLength(1);
  });
  const pending = spawns[0];
  if (pending === undefined) throw new Error('no spawn');
  const process = await TerminalProcess.spawn({ ...pending.spec, cwd: dir, command: 'exec sleep 60' }, pending.events);
  const close = vi.spyOn(process, 'close');
  const stopped = daemon.shutdown();
  pending.resolve(process);
  await stopped;
  expect(close).toHaveBeenCalledTimes(1);
});

it('refuses requests once shutting down', async () => {
  const client = await connected();
  await client.watch(REPO);
  create(client, 1);
  await vi.waitFor(() => {
    expect(spawns).toHaveLength(1);
  });
  // The start in flight holds shutdown open while the request arrives.
  const stopped = daemon.shutdown();
  expect(await client.fails({ t: 'watchRepo', repo: REPO })).toBe('internal');
  spawns[0]?.reject(new SpawnError('no shell'));
  await stopped;
});

it('keeps a starting watch for a connection still waiting when another one left', async () => {
  heldWatches = [];
  const leaving = await connected();
  const staying = await connected();
  leaving.send({ t: 'watchRepo', req: 1, repo: REPO });
  await vi.waitFor(() => {
    expect(heldWatches).toHaveLength(1);
  });
  const watched = staying.watch(REPO);
  leaving.close();
  await sleep(100);
  for (const release of heldWatches) release();
  await watched;
  const from = staying.mark();
  watchHandlers[0]?.changed(worktrees);
  expect(await staying.waitFor('worktreesChanged', () => true, { from })).toMatchObject({ repo: REPO });
});

it('prunes state of vanished worktrees before the first repoState', async () => {
  await store.setChecked(REPO, '/r.worktrees/gone', true);
  await store.setChecked(REPO, REPO, true);
  const client = await connected();
  expect((await client.watch(REPO)).checked).toEqual([REPO]);
});

it('waits for a terminal still starting in a worktree being removed, and reports it as running', async () => {
  const client = await connected();
  await client.watch(REPO);
  client.send({ t: 'createTerm', req: 1, worktree: WT, preset: 'shell', command: null, cols: 80, rows: 24, memory: {} });
  await vi.waitFor(() => {
    expect(spawns).toHaveLength(1);
  });
  const from = client.mark();
  client.send({ t: 'removeWorktree', req: 2, worktree: WT, force: false });
  await client.expectNone('worktreeAtRisk', () => true, 200);
  const pending = spawns[0];
  if (pending === undefined) throw new Error('no spawn');
  const process = await TerminalProcess.spawn({ ...pending.spec, cwd: dir, command: 'exec sleep 60' }, pending.events);
  pending.resolve(process);
  const created = await client.waitFor('termCreated', (m) => m.req === 1, { from });
  expect(await client.waitFor('worktreeAtRisk', (m) => m.req === 2, { from })).toMatchObject({ running: [created.term.termId] });
  expect(removed).toEqual([]);
  await process.close();
});

it('prunes state of unlisted worktrees when removing a worktree without terminals', async () => {
  const client = await connected();
  await client.watch(REPO);
  await store.setChecked(REPO, '/r.worktrees/gone', true);
  await client.ok({ t: 'removeWorktree', worktree: WT, force: true });
  await vi.waitFor(() => {
    expect(store.paths(REPO)).not.toContain('/r.worktrees/gone');
  });
  expect(removed).toEqual([WT]);
});

it('refuses to start a terminal in a worktree while it is being removed', async () => {
  const client = await connected();
  await client.watch(REPO);
  let release: (value: WorktreeRisks) => void = () => undefined;
  risks = new Promise((resolve) => {
    release = resolve;
  });
  const from = client.mark();
  client.send({ t: 'removeWorktree', req: 1, worktree: WT, force: false });
  await sleep(50);
  expect(await client.fails({ t: 'createTerm', worktree: WT, preset: 'shell', command: null, cols: 80, rows: 24, memory: {} })).toBe(
    'busy',
  );
  expect(spawns).toHaveLength(0);
  release(NO_RISK);
  await client.waitFor('done', (m) => m.req === 1, { from });
  expect(removed).toEqual([WT]);
});

it('sends the risks it was given unchanged, failed fetches included', async () => {
  const at: WorktreeRisks = {
    bases: ['feature-x', 'origin/feature-x', 'main'],
    ahead: 1,
    fetchFailed: [
      { ref: 'origin/feature-x', reason: "fatal: couldn't find remote ref feature-x" },
      { ref: 'origin/main', reason: "fatal: 'origin' does not appear to be a git repository" },
    ],
    changes: 0,
  };
  risks = Promise.resolve(at);
  const client = await connected();
  await client.watch(REPO);
  expect(await client.request({ t: 'removeWorktree', worktree: WT, force: false })).toEqual({
    t: 'worktreeAtRisk',
    req: ANY_REQ,
    worktree: WT,
    ...at,
    running: [],
  });
  expect(removed).toEqual([]);
});

it('neither counts commits nor fetches for a forced removal', async () => {
  const client = await connected();
  await client.watch(REPO);
  expect(await client.request({ t: 'removeWorktree', worktree: WT, force: true })).toMatchObject({ t: 'done' });
  expect(riskChecks).toBe(0);
  expect(removed).toEqual([WT]);
});

describe('terminal tags and memory view', () => {
  afterEach(async () => {
    await daemon.shutdown();
  });

  /** Creates a terminal in `worktree` whose spawn runs `command`; resolves with its id and process. */
  const launch = async (
    client: DaemonClient,
    command: string,
    { worktree = WT, preset = 'shell', shell = '/bin/bash' }: { worktree?: string; preset?: string; shell?: string } = {},
  ): Promise<{ termId: number; process: TerminalProcess }> => {
    const count = spawns.length;
    const reply = client.request({ t: 'createTerm', worktree, preset, command: null, cols: 80, rows: 24, memory: {} });
    await vi.waitFor(() => {
      expect(spawns).toHaveLength(count + 1);
    });
    const pending = spawns[count];
    if (pending === undefined) throw new Error('no spawn');
    const env = { ...process.env, HOME: dir, SHELL: shell };
    const spawned = await TerminalProcess.spawn({ ...pending.spec, cwd: dir, command, env }, pending.events);
    pending.resolve(spawned);
    const created = await reply;
    if (created.t !== 'termCreated') throw new Error(`createTerm failed: ${JSON.stringify(created)}`);
    return { termId: created.term.termId, process: spawned };
  };

  it("starts each terminal with WTD_TERMINAL naming the daemon's pid, its instance and the terminal id", async () => {
    const client = await connected();
    await client.watch(REPO);
    const { termId } = await launch(client, 'exec sleep 60');
    expect(spawns[0]?.spec.env).toMatchObject({
      PATH: process.env['PATH'],
      WTD_TERMINAL: `${String(process.pid)}/test_daemon/${String(termId)}`,
    });
  });

  it('takes the id before starting, so a failed start leaves a gap', async () => {
    const client = await connected();
    await client.watch(REPO);
    expect((await launch(client, 'exec sleep 60')).termId).toBe(1);
    create(client, 2);
    await vi.waitFor(() => {
      expect(spawns).toHaveLength(2);
    });
    const tag = spawns[1]?.spec.env['WTD_TERMINAL'];
    spawns[1]?.reject(new SpawnError('no shell'));
    expect(tag).toBe(`${String(process.pid)}/test_daemon/2`);
    expect(await client.waitFor('error', (m) => m.req === 2)).toMatchObject({ code: 'spawn-failed' });
    expect((await launch(client, 'exec sleep 60')).termId).toBe(3);
    expect(spawns[2]?.spec.env['WTD_TERMINAL']).toBe(`${String(process.pid)}/test_daemon/3`);
  });

  it('lists live terminals with their shell pid and mirror, and closed ones with their shell pid', async () => {
    const client = await connected();
    await client.watch(REPO);
    const kept = await launch(client, 'exec sleep 60', { preset: 'claude' });
    const closed = await launch(client, 'exec sleep 60', { worktree: REPO });
    expect(daemon.memoryView()).toEqual({
      terminals: [
        { termId: kept.termId, repo: REPO, worktree: WT, preset: 'claude', pid: kept.process.pid, mirror: kept.process.mirrorStats() },
        {
          termId: closed.termId,
          repo: REPO,
          worktree: REPO,
          preset: 'shell',
          pid: closed.process.pid,
          mirror: closed.process.mirrorStats(),
        },
      ],
      closed: [],
    });
    await client.ok({ t: 'closeTerm', termId: closed.termId });
    expect(daemon.memoryView()).toEqual({
      terminals: [expect.objectContaining({ termId: kept.termId })],
      closed: [{ termId: closed.termId, pid: closed.process.pid, worktree: REPO, preset: 'shell' }],
    });
  });

  it('remembers a cleanly exited terminal as closed, and forgets it when asked', async () => {
    const client = await connected();
    await client.watch(REPO);
    const from = client.mark();
    const leaving = await launch(client, 'read -r _; exit 0');
    client.sendInput(leaving.termId, '\r');
    await client.waitFor('termClosed', (m) => m.termId === leaving.termId, { from, timeout: 3000 });
    expect(daemon.memoryView().closed).toEqual([{ termId: leaving.termId, pid: leaving.process.pid, worktree: WT, preset: 'shell' }]);
    daemon.forgetClosed([leaving.termId, 99]);
    expect(daemon.memoryView().closed).toEqual([]);
  });

  it('remembers the last 256 closed terminals', async () => {
    const client = await connected();
    await client.watch(REPO);
    for (let req = 1; req <= 257; req++) create(client, req);
    await vi.waitFor(() => {
      expect(spawns).toHaveLength(257);
    });
    const env = { ...process.env, HOME: dir, SHELL: '/bin/sh' };
    /** Starts the shells of `pending`, lets them exit cleanly and waits until their terminals closed; resolves with their ids. */
    const closeAll = async (pending: readonly PendingSpawn[]): Promise<number[]> => {
      const mark = client.mark();
      await Promise.all(
        pending.map(async (p) => {
          p.resolve(await TerminalProcess.spawn({ ...p.spec, cwd: dir, command: 'read -r _; exit 0', env }, p.events));
        }),
      );
      const ids = await vi.waitFor(() => {
        const created = client.messages.slice(mark).flatMap((m) => (m.t === 'termCreated' ? [m.term.termId] : []));
        expect(created).toHaveLength(pending.length);
        return created;
      });
      for (const termId of ids) client.sendInput(termId, '\r');
      await vi.waitFor(() => {
        expect(client.messages.slice(mark).filter((m) => m.t === 'termClosed')).toHaveLength(pending.length);
      });
      return ids;
    };
    // The first closes alone, so it is the oldest; at most 32 shells run at a time.
    await closeAll(spawns.slice(0, 1));
    const rest: number[] = [];
    for (let i = 1; i < spawns.length; i += 32) rest.push(...(await closeAll(spawns.slice(i, i + 32)))); // NOSONAR(S9382) — batches in order
    rest.sort((a, b) => a - b);
    expect(
      daemon
        .memoryView()
        .closed.map((t) => t.termId)
        .sort((a, b) => a - b),
    ).toEqual(rest);
  }, 60_000);
});

describe('ending terminals', () => {
  afterEach(async () => {
    await daemon.shutdown();
  });

  const twoPanes = (a: number, b: number): Layout => ({
    tabs: [{ id: 'main', root: { split: 'right', ratio: 0.5, a: { term: a }, b: { term: b } } }],
    active: 0,
  });

  /** Creates a terminal in `worktree` whose spawn runs `command` in bash; resolves with its id. */
  const start = async (client: DaemonClient, worktree: string, command: string): Promise<number> => {
    const count = spawns.length;
    const reply = client.request({ t: 'createTerm', worktree, preset: 'shell', command: null, cols: 80, rows: 24, memory: {} });
    await vi.waitFor(() => {
      expect(spawns).toHaveLength(count + 1);
    });
    const pending = spawns[count];
    if (pending === undefined) throw new Error('no spawn');
    const env = { ...process.env, HOME: dir, SHELL: '/bin/bash' };
    pending.resolve(await TerminalProcess.spawn({ ...pending.spec, cwd: dir, command, env }, pending.events));
    const created = await reply;
    if (created.t !== 'termCreated') throw new Error(`createTerm failed: ${JSON.stringify(created)}`);
    return created.term.termId;
  };

  it('closes a cleanly exited terminal: its split gives way to the other half, then termClosed, and no termExited', async () => {
    const client = await connected();
    await client.watch(REPO);
    const leaving = await start(client, WT, 'read -r _; exit 0');
    const staying = await start(client, WT, 'exec sleep 60');
    await client.ok({ t: 'setLayout', worktree: WT, layout: twoPanes(leaving, staying) });
    const from = client.mark();
    client.sendInput(leaving, '\r');
    await client.waitFor('termClosed', (m) => m.termId === leaving, { from, timeout: 3000 });
    await client.expectNone('termExited', () => true, 300);
    expect(client.messages.slice(from).filter((m) => m.t !== 'activity')).toEqual([
      { t: 'layoutChanged', worktree: WT, layout: { tabs: [{ id: 'main', root: { term: staying } }], active: 0 } },
      { t: 'termClosed', termId: leaving },
    ]);
    expect((await (await connected()).watch(REPO)).terminals.map((t) => t.termId)).toEqual([staying]);
  });

  it.each([
    ['a non-zero code', 'read -r _; exit 1', { code: 1, signal: null }],
    ['a signal', 'read -r _; kill -KILL $$', { signal: 'SIGKILL' }],
  ])('keeps a terminal that exited with %s, sending termExited', async (_name, command, exit) => {
    const client = await connected();
    await client.watch(REPO);
    const term = await start(client, WT, command);
    const from = client.mark();
    client.sendInput(term, '\r');
    expect(await client.waitFor('termExited', (m) => m.termId === term, { from })).toMatchObject(exit);
    await client.expectNone('termClosed', () => true, 300);
    expect((await (await connected()).watch(REPO)).terminals.find((t) => t.termId === term)?.exit).toMatchObject(exit);
  });

  it('sends termClosed for a cleanly exited terminal whose layout cannot be saved, and reports the failure', async () => {
    const client = await connected();
    await client.watch(REPO);
    const leaving = await start(client, WT, 'read -r _; exit 0');
    const staying = await start(client, WT, 'exec sleep 60');
    await client.ok({ t: 'setLayout', worktree: WT, layout: twoPanes(leaving, staying) });
    const failure = new Error('disk full');
    vi.spyOn(store, 'setLayout').mockRejectedValue(failure);
    const from = client.mark();
    client.sendInput(leaving, '\r');
    await client.waitFor('termClosed', (m) => m.termId === leaving, { from, timeout: 3000 });
    expect(client.messages.slice(from).filter((m) => m.t === 'layoutChanged' || m.t === 'termExited')).toEqual([]);
    expect(store.layout(REPO, WT)).toEqual(twoPanes(leaving, staying));
    expect(reported).toContain(failure);
  });

  it('closes a terminal on closeTerm whose layout cannot be saved, answering with the failure', async () => {
    const client = await connected();
    await client.watch(REPO);
    const term = await start(client, WT, 'exec sleep 60');
    const staying = await start(client, WT, 'exec sleep 60');
    await client.ok({ t: 'setLayout', worktree: WT, layout: twoPanes(term, staying) });
    const failure = new Error('disk full');
    vi.spyOn(store, 'setLayout').mockRejectedValue(failure);
    const from = client.mark();
    expect(await client.request({ t: 'closeTerm', termId: term })).toEqual({
      t: 'error',
      req: ANY_REQ,
      code: 'internal',
      message: 'terminal closed, but its layout could not be saved: disk full',
    });
    expect(client.messages.slice(from).filter((m) => m.t === 'termClosed')).toEqual([{ t: 'termClosed', termId: term }]);
    expect(reported).toContain(failure);
  });

  it('sends layout changes written in one batch in the order they were made', async () => {
    const client = await connected();
    await client.watch(REPO);
    const left = await start(client, WT, 'exec sleep 60');
    const right = await start(client, WT, 'exec sleep 60');
    await client.ok({ t: 'setLayout', worktree: WT, layout: twoPanes(left, right) });
    const held: (() => void)[] = [];
    heldWrites = held;
    const checked = client.request({ t: 'setChecked', worktree: WT, checked: true });
    await vi.waitFor(() => {
      expect(held).toHaveLength(1);
    });
    const from = client.mark();
    const named: Layout = {
      tabs: [{ id: 'main', name: 'build', root: { split: 'right', ratio: 0.5, a: { term: left }, b: { term: right } } }],
      active: 0,
    };
    const renamed = client.request({ t: 'setLayout', worktree: WT, layout: named });
    const closed = client.request({ t: 'closeTerm', termId: right });
    const leaf: Layout = { tabs: [{ id: 'main', name: 'build', root: { term: left } }], active: 0 };
    await vi.waitFor(() => {
      expect(store.layout(REPO, WT)).toEqual(leaf);
    });
    heldWrites = null;
    for (const release of held.splice(0)) release();
    await Promise.all([checked, renamed, closed]);
    expect(client.messages.slice(from).filter((m) => m.t === 'layoutChanged')).toEqual([
      { t: 'layoutChanged', worktree: WT, layout: named },
      { t: 'layoutChanged', worktree: WT, layout: leaf },
    ]);
  });

  it('writes the layout of a removed worktree once, then sends termClosed for each of its terminals', async () => {
    const client = await connected();
    await client.watch(REPO);
    const one = await start(client, WT, 'exec sleep 60');
    const two = await start(client, WT, 'exec sleep 60');
    await client.ok({ t: 'setLayout', worktree: WT, layout: twoPanes(one, two) });
    const write = vi.spyOn(store, 'setLayout');
    const from = client.mark();
    await client.ok({ t: 'removeWorktree', worktree: WT, force: true });
    const empty: Layout = { tabs: [], active: 0 };
    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith(REPO, WT, empty);
    expect(client.messages.slice(from).filter((m) => m.t !== 'activity')).toEqual([
      { t: 'layoutChanged', worktree: WT, layout: empty },
      { t: 'termClosed', termId: one },
      { t: 'termClosed', termId: two },
      { t: 'done', req: ANY_REQ },
    ]);
    expect(removed).toEqual([WT]);
  });
});

describe('memory limits and out-of-memory exits', () => {
  afterEach(async () => {
    await daemon.shutdown();
  });

  /** Reports every SIGKILL as out of memory. */
  const oomLauncher: TerminalLauncher = {
    command: (_termId, _memory, shell, args) => [shell, ...args],
    outOfMemory: () => Promise.resolve(true),
  };

  /** Creates a terminal in WT with `memory` whose spawn runs `command` in bash through `launcher`; resolves with its id. */
  const start = async (
    client: DaemonClient,
    command: string,
    memory: Record<string, string>,
    launcher?: TerminalLauncher,
  ): Promise<number> => {
    const count = spawns.length;
    const reply = client.request({ t: 'createTerm', worktree: WT, preset: 'tests', command: null, cols: 80, rows: 24, memory });
    await vi.waitFor(() => {
      expect(spawns).toHaveLength(count + 1);
    });
    const pending = spawns[count];
    if (pending === undefined) throw new Error('no spawn');
    const spec = { ...pending.spec, cwd: dir, command, env: { ...process.env, HOME: dir, SHELL: '/bin/bash' } };
    pending.resolve(
      await (launcher === undefined ? TerminalProcess.spawn(spec, pending.events) : TerminalProcess.spawn(spec, pending.events, launcher)),
    );
    const created = await reply;
    if (created.t !== 'termCreated') throw new Error(`createTerm failed: ${JSON.stringify(created)}`);
    return created.term.termId;
  };

  it("starts a terminal with its createTerm's memory limits and its terminal id", async () => {
    const client = await connected();
    await client.watch(REPO);
    client.send({
      t: 'createTerm',
      req: 1,
      worktree: WT,
      preset: 'tests',
      command: null,
      cols: 80,
      rows: 24,
      memory: { max: '64M', swapMax: '0' },
    });
    await vi.waitFor(() => {
      expect(spawns).toHaveLength(1);
    });
    expect(spawns[0]?.spec).toMatchObject({ termId: 1, memory: { max: '64M', swapMax: '0' } });
    spawns[0]?.reject(new SpawnError('not started'));
  });

  it('sends termExited with oom true to every watcher for an out-of-memory exit, and tells later watchers', async () => {
    const client = await connected();
    const other = await connected();
    await client.watch(REPO);
    await other.watch(REPO);
    const term = await start(client, 'read -r _; kill -KILL $$', { max: '64M' }, oomLauncher);
    const from = client.mark();
    const fromOther = other.mark();
    client.sendInput(term, '\r');
    const expected = { t: 'termExited', termId: term, code: ANY_REQ, signal: 'SIGKILL', oom: true };
    expect(await client.waitFor('termExited', (m) => m.termId === term, { from })).toEqual(expected);
    expect(await other.waitFor('termExited', (m) => m.termId === term, { from: fromOther })).toEqual(expected);
    const later = (await (await connected()).watch(REPO)).terminals.find((t) => t.termId === term);
    expect(later?.exit).toMatchObject({ signal: 'SIGKILL', oom: true });
  });

  it.each([
    ['a non-zero code', 'read -r _; exit 3', { code: 3, signal: null, oom: false }],
    ['SIGKILL that is no out-of-memory kill', 'read -r _; kill -KILL $$', { signal: 'SIGKILL', oom: false }],
  ])('sends termExited with oom false for %s', async (_name, command, exit) => {
    const client = await connected();
    await client.watch(REPO);
    const term = await start(client, command, {});
    const from = client.mark();
    client.sendInput(term, '\r');
    expect(await client.waitFor('termExited', (m) => m.termId === term, { from })).toMatchObject(exit);
    expect((await (await connected()).watch(REPO)).terminals.find((t) => t.termId === term)?.exit).toMatchObject(exit);
  });
});

describe('pull request status', () => {
  const PR: PrStatus = {
    branch: 'feat',
    number: 12,
    url: 'https://github.com/acme/app/pull/12',
    state: 'open',
    checks: 'failing',
    conflicts: false,
    review: null,
  };

  it('starts one pull request watch with the repo watch, with its worktrees', async () => {
    await (await connected()).watch(REPO);
    await (await connected()).watch(REPO);
    expect(prWatches.map((w) => [w.repo, w.worktrees])).toEqual([[REPO, worktrees]]);
  });

  it('sends kept statuses after repoState and before done', async () => {
    prCache.set(REPO, [PR]);
    const client = await connected();
    const from = client.mark();
    await client.watch(REPO);
    expect(client.messages.slice(from).map((m) => m.t)).toEqual(['repoState', 'prStatus', 'done']);
    expect(await client.waitFor('prStatus', () => true, { from })).toEqual({ t: 'prStatus', repo: REPO, prs: [PR] });
  });

  it('sends kept empty statuses too, and none when nothing is kept', async () => {
    const client = await connected();
    let from = client.mark();
    await client.watch(REPO);
    expect(client.messages.slice(from).map((m) => m.t)).toEqual(['repoState', 'done']);
    prCache.set(REPO, []);
    from = client.mark();
    await client.watch(REPO);
    expect(client.messages.slice(from).map((m) => m.t)).toEqual(['repoState', 'prStatus', 'done']);
  });

  it('sends changed statuses to every watcher of the repo', async () => {
    const a = await connected();
    const b = await connected();
    await a.watch(REPO);
    await b.watch(REPO);
    const [fromA, fromB] = [a.mark(), b.mark()];
    prWatches[0]?.changed([PR]);
    for (const [client, from] of [
      [a, fromA],
      [b, fromB],
    ] as const) {
      expect(await client.waitFor('prStatus', () => true, { from })).toEqual({ t: 'prStatus', repo: REPO, prs: [PR] });
    }
  });

  it('feeds every worktree change to the pull request watch', async () => {
    await (await connected()).watch(REPO);
    const next = worktrees.slice(0, 1);
    watchHandlers[0]?.changed(next);
    expect(prWatches[0]?.updates).toEqual([next]);
  });

  it('closes the pull request watch with the repo watch', async () => {
    const client = await connected();
    await client.watch(REPO);
    await client.ok({ t: 'unwatchRepo', repo: REPO });
    expect(prWatches[0]?.closed).toBe(true);
  });

  it('answers not-a-repo for a path that is no repository even when reading its config fails too', async () => {
    const client = await connected();
    watchError = new NotARepoError(`${REPO} is not a git repository`);
    originError = Object.assign(new Error('EIO: i/o error'), { code: 'EIO' });
    expect(await client.fails({ t: 'watchRepo', repo: REPO })).toBe('not-a-repo');
  });

  it('stops the repo watch it started when reading the origin fails', async () => {
    const client = await connected();
    originError = Object.assign(new Error('EIO: i/o error'), { code: 'EIO' });
    expect(await client.fails({ t: 'watchRepo', repo: REPO })).toBe('internal');
    expect(prWatches[0]?.closed).toBe(true);
  });

  it('closes the pull request watch when watching the repo fails', async () => {
    const client = await connected();
    await client.watch(REPO);
    const from = client.mark();
    watchHandlers[0]?.failed(new Error('gone'));
    await client.waitFor('error', () => true, { from });
    expect(prWatches[0]?.closed).toBe(true);
  });

  it('waits on shutdown until pull requests closed', async () => {
    let release = (): void => undefined;
    prsClosed = new Promise((resolve) => {
      release = resolve;
    });
    let stopped = false;
    const stopping = daemon.shutdown().then(() => (stopped = true));
    await vi.waitFor(() => {
      expect(prsCloses).toBe(1);
    });
    await sleep(50);
    expect(stopped).toBe(false);
    release();
    await stopping;
    expect(stopped).toBe(true);
  });
});

describe('OpenSpec change status', () => {
  const CHANGE: ChangeStatus = { worktree: WT, id: 'dev-1-feat', state: 'active', tasks: { done: 7, total: 9 } };
  const PR: PrStatus = {
    branch: 'feat',
    number: 12,
    url: 'https://github.com/acme/app/pull/12',
    state: 'open',
    checks: 'passing',
    conflicts: false,
    review: null,
  };

  it('starts one change watch with the repo watch, with its worktrees', async () => {
    await (await connected()).watch(REPO);
    await (await connected()).watch(REPO);
    expect(changeWatches.map((w) => [w.repo, w.worktrees])).toEqual([[REPO, worktrees]]);
  });

  it('sends kept statuses after repoState and before done', async () => {
    changeCache.set(REPO, { changes: [CHANGE], openspec: true });
    const client = await connected();
    const from = client.mark();
    await client.watch(REPO);
    expect(client.messages.slice(from).map((m) => m.t)).toEqual(['repoState', 'changeStatus', 'done']);
    expect(await client.waitFor('changeStatus', () => true, { from })).toEqual({
      t: 'changeStatus',
      repo: REPO,
      changes: [CHANGE],
      openspec: true,
    });
  });

  it('sends kept pull request and change statuses both before done', async () => {
    changeCache.set(REPO, { changes: [CHANGE], openspec: true });
    prCache.set(REPO, [PR]);
    const client = await connected();
    const from = client.mark();
    await client.watch(REPO);
    const types = client.messages.slice(from).map((m) => m.t);
    expect(types[0]).toBe('repoState');
    expect(types.at(-1)).toBe('done');
    expect([...types].sort()).toEqual(['changeStatus', 'done', 'prStatus', 'repoState']);
  });

  it('sends kept empty statuses too, and none when nothing is kept', async () => {
    const client = await connected();
    let from = client.mark();
    await client.watch(REPO);
    expect(client.messages.slice(from).map((m) => m.t)).toEqual(['repoState', 'done']);
    changeCache.set(REPO, { changes: [], openspec: true });
    from = client.mark();
    await client.watch(REPO);
    expect(client.messages.slice(from).map((m) => m.t)).toEqual(['repoState', 'changeStatus', 'done']);
  });

  it('sends changed statuses to every watcher of the repo', async () => {
    const a = await connected();
    const b = await connected();
    await a.watch(REPO);
    await b.watch(REPO);
    const [fromA, fromB] = [a.mark(), b.mark()];
    changeWatches[0]?.changed([CHANGE], true);
    for (const [client, from] of [
      [a, fromA],
      [b, fromB],
    ] as const) {
      expect(await client.waitFor('changeStatus', () => true, { from })).toEqual({
        t: 'changeStatus',
        repo: REPO,
        changes: [CHANGE],
        openspec: true,
      });
    }
  });

  it.each([true, false])('sends the kept flag %s from memory with the kept list', async (openspec) => {
    changeCache.set(REPO, { changes: [], openspec });
    const client = await connected();
    const from = client.mark();
    await client.watch(REPO);
    expect(client.messages.slice(from).map((m) => m.t)).toEqual(['repoState', 'changeStatus', 'done']);
    expect(await client.waitFor('changeStatus', () => true, { from })).toEqual({ t: 'changeStatus', repo: REPO, changes: [], openspec });
  });

  it("sends the service's flag with each changed list", async () => {
    const client = await connected();
    await client.watch(REPO);
    let from = client.mark();
    changeWatches[0]?.changed([], true);
    expect(await client.waitFor('changeStatus', () => true, { from })).toEqual({
      t: 'changeStatus',
      repo: REPO,
      changes: [],
      openspec: true,
    });
    from = client.mark();
    changeWatches[0]?.changed([CHANGE], false);
    expect(await client.waitFor('changeStatus', () => true, { from })).toEqual({
      t: 'changeStatus',
      repo: REPO,
      changes: [CHANGE],
      openspec: false,
    });
  });

  it('feeds every worktree change to the change watch', async () => {
    await (await connected()).watch(REPO);
    const next = worktrees.slice(0, 1);
    watchHandlers[0]?.changed(next);
    expect(changeWatches[0]?.updates).toEqual([next]);
  });

  it('closes the change watch with the repo watch', async () => {
    const client = await connected();
    await client.watch(REPO);
    await client.ok({ t: 'unwatchRepo', repo: REPO });
    expect(changeWatches[0]?.closed).toBe(true);
  });

  it('stops the change watch it started when reading the origin fails', async () => {
    const client = await connected();
    originError = Object.assign(new Error('EIO: i/o error'), { code: 'EIO' });
    expect(await client.fails({ t: 'watchRepo', repo: REPO })).toBe('internal');
    expect(changeWatches[0]?.closed).toBe(true);
  });

  it('closes the change watch when watching the repo fails', async () => {
    const client = await connected();
    await client.watch(REPO);
    const from = client.mark();
    watchHandlers[0]?.failed(new Error('gone'));
    await client.waitFor('error', () => true, { from });
    expect(changeWatches[0]?.closed).toBe(true);
  });

  it('waits on shutdown until change statuses closed', async () => {
    let release = (): void => undefined;
    changesClosed = new Promise((resolve) => {
      release = resolve;
    });
    let stopped = false;
    const stopping = daemon.shutdown().then(() => (stopped = true));
    await vi.waitFor(() => {
      expect(changesCloses).toBe(1);
    });
    await sleep(50);
    expect(stopped).toBe(false);
    release();
    await stopping;
    expect(stopped).toBe(true);
  });
});

describe('Claude sessions', () => {
  const SESSION: ClaudeSession = { worktree: WT, last: 1798369740000 };
  const CHANGE: ChangeStatus = { worktree: WT, id: 'dev-1-feat', state: 'active', tasks: { done: 7, total: 9 } };
  const PR: PrStatus = {
    branch: 'feat',
    number: 12,
    url: 'https://github.com/acme/app/pull/12',
    state: 'open',
    checks: 'passing',
    conflicts: false,
    review: null,
  };

  it('starts one session watch with the repo watch, with its worktrees', async () => {
    await (await connected()).watch(REPO);
    await (await connected()).watch(REPO);
    expect(sessionWatches.map((w) => [w.repo, w.worktrees])).toEqual([[REPO, worktrees]]);
  });

  it('sends a kept list after repoState and before done', async () => {
    sessionCache.set(REPO, [SESSION]);
    const client = await connected();
    const from = client.mark();
    await client.watch(REPO);
    expect(client.messages.slice(from).map((m) => m.t)).toEqual(['repoState', 'claudeSessions', 'done']);
    expect(await client.waitFor('claudeSessions', () => true, { from })).toEqual({ t: 'claudeSessions', repo: REPO, sessions: [SESSION] });
  });

  it('sends a kept list after the pull request and change statuses', async () => {
    sessionCache.set(REPO, [SESSION]);
    changeCache.set(REPO, { changes: [CHANGE], openspec: true });
    prCache.set(REPO, [PR]);
    const client = await connected();
    const from = client.mark();
    await client.watch(REPO);
    const types = client.messages.slice(from).map((m) => m.t);
    expect(types[0]).toBe('repoState');
    expect(types.slice(-2)).toEqual(['claudeSessions', 'done']);
    expect(types.indexOf('changeStatus')).toBeLessThan(types.indexOf('claudeSessions'));
    expect([...types].sort()).toEqual(['changeStatus', 'claudeSessions', 'done', 'prStatus', 'repoState']);
  });

  it('sends a kept empty list too, and none when nothing is kept', async () => {
    const client = await connected();
    let from = client.mark();
    await client.watch(REPO);
    expect(client.messages.slice(from).map((m) => m.t)).toEqual(['repoState', 'done']);
    sessionCache.set(REPO, []);
    from = client.mark();
    await client.watch(REPO);
    expect(client.messages.slice(from).map((m) => m.t)).toEqual(['repoState', 'claudeSessions', 'done']);
  });

  it('answers a fresh watch without waiting, and sends the first list once it comes', async () => {
    const client = await connected();
    const from = client.mark();
    await client.watch(REPO);
    expect(client.messages.slice(from).map((m) => m.t)).toEqual(['repoState', 'done']);
    sessionWatches[0]?.changed([SESSION]);
    expect(await client.waitFor('claudeSessions', () => true, { from })).toEqual({ t: 'claudeSessions', repo: REPO, sessions: [SESSION] });
  });

  it('sends a changed list to every watcher of the repo', async () => {
    const a = await connected();
    const b = await connected();
    await a.watch(REPO);
    await b.watch(REPO);
    const [fromA, fromB] = [a.mark(), b.mark()];
    sessionWatches[0]?.changed([SESSION]);
    for (const [client, from] of [
      [a, fromA],
      [b, fromB],
    ] as const) {
      expect(await client.waitFor('claudeSessions', () => true, { from })).toEqual({
        t: 'claudeSessions',
        repo: REPO,
        sessions: [SESSION],
      });
    }
  });

  it('feeds every worktree change to the session watch', async () => {
    await (await connected()).watch(REPO);
    const next = worktrees.slice(0, 1);
    watchHandlers[0]?.changed(next);
    expect(sessionWatches[0]?.updates).toEqual([next]);
  });

  it('closes the session watch with the repo watch', async () => {
    const client = await connected();
    await client.watch(REPO);
    await client.ok({ t: 'unwatchRepo', repo: REPO });
    expect(sessionWatches[0]?.closed).toBe(true);
  });

  it('stops the session watch it started when reading the origin fails', async () => {
    const client = await connected();
    originError = Object.assign(new Error('EIO: i/o error'), { code: 'EIO' });
    expect(await client.fails({ t: 'watchRepo', repo: REPO })).toBe('internal');
    expect(sessionWatches[0]?.closed).toBe(true);
  });

  it('closes the session watch when watching the repo fails', async () => {
    const client = await connected();
    await client.watch(REPO);
    const from = client.mark();
    watchHandlers[0]?.failed(new Error('gone'));
    await client.waitFor('error', () => true, { from });
    expect(sessionWatches[0]?.closed).toBe(true);
  });

  it('closes the session watch on shutdown and waits until sessions closed', async () => {
    await (await connected()).watch(REPO);
    let release = (): void => undefined;
    sessionsClosed = new Promise((resolve) => {
      release = resolve;
    });
    let stopped = false;
    const stopping = daemon.shutdown().then(() => (stopped = true));
    await vi.waitFor(() => {
      expect(sessionsCloses).toBe(1);
    });
    expect(sessionWatches[0]?.closed).toBe(true);
    await sleep(50);
    expect(stopped).toBe(false);
    release();
    await stopping;
    expect(stopped).toBe(true);
  });
});

describe('container removal after a worktree removal', () => {
  afterEach(async () => {
    await daemon.shutdown();
  });

  /** Creates a terminal in WT running `command` in bash; resolves with its id and process. */
  const launch = async (client: DaemonClient, command: string): Promise<{ termId: number; process: TerminalProcess }> => {
    const count = spawns.length;
    const reply = client.request({ t: 'createTerm', worktree: WT, preset: 'shell', command: null, cols: 80, rows: 24, memory: {} });
    await vi.waitFor(() => {
      expect(spawns).toHaveLength(count + 1);
    });
    const pending = spawns[count];
    if (pending === undefined) throw new Error('no spawn');
    const env = { ...process.env, HOME: dir, SHELL: '/bin/bash' };
    const spawned = await TerminalProcess.spawn({ ...pending.spec, cwd: dir, command, env }, pending.events);
    pending.resolve(spawned);
    const created = await reply;
    if (created.t !== 'termCreated') throw new Error(`createTerm failed: ${JSON.stringify(created)}`);
    return { termId: created.term.termId, process: spawned };
  };

  const watching = async (): Promise<DaemonClient> => {
    const client = await connected();
    await client.watch(REPO);
    return client;
  };

  it.each([false, true])('removes the containers mounting the worktree once removed, force %s', async (force) => {
    const client = await watching();
    expect(await client.request({ t: 'removeWorktree', worktree: WT, force })).toEqual({ t: 'done', req: ANY_REQ });
    await vi.waitFor(() => {
      expect(containerRemovals).toEqual([[WT]]);
    });
    expect(calls).toEqual(['roots', 'git', 'containers']);
  });

  it('answers done while the container removal is still running', async () => {
    const outcome = held<ContainerOutcome>();
    containerOutcome = () => outcome.promise;
    const client = await watching();
    expect(await client.request({ t: 'removeWorktree', worktree: WT, force: true })).toEqual({ t: 'done', req: ANY_REQ });
    expect(containerRemovals).toEqual([[WT]]);
    outcome.release({ ok: true, removed: [] });
  });

  it('reads the container roots before git removes the worktree and passes every one', async () => {
    containerRoots = (path) => Promise.resolve([path, '/data/feat']);
    const client = await watching();
    await client.ok({ t: 'removeWorktree', worktree: WT, force: true });
    await vi.waitFor(() => {
      expect(containerRemovals).toEqual([[WT, '/data/feat']]);
    });
    expect(calls.indexOf('roots')).toBeLessThan(calls.indexOf('git'));
  });

  it('removes the containers mounting the path alone when its roots cannot be read, and reports why', async () => {
    const failure = new Error('EIO: i/o error');
    containerRoots = () => Promise.reject(failure);
    const client = await watching();
    expect(await client.request({ t: 'removeWorktree', worktree: WT, force: true })).toEqual({ t: 'done', req: ANY_REQ });
    await vi.waitFor(() => {
      expect(containerRemovals).toEqual([[WT]]);
    });
    expect(removed).toEqual([WT]);
    expect(reported).toContain(failure);
  });

  it('removes no container before every terminal it closed has been reaped', async () => {
    const client = await watching();
    const quick = await launch(client, 'exec sleep 60');
    const stubborn = await launch(client, "trap '' HUP; while :; do sleep 0.2; done");
    const unreaped: number[][] = [];
    containerOutcome = () => {
      unreaped.push([quick.process.pid, stubborn.process.pid].filter((pid) => existsSync(`/proc/${String(pid)}`)));
      return Promise.resolve({ ok: true, removed: [] });
    };
    const from = client.mark();
    await client.ok({ t: 'removeWorktree', worktree: WT, force: true });
    await client.waitFor('termClosed', (m) => m.termId === stubborn.termId, { from });
    // Removals counted before the shell is seen unreaped were made while it was unreaped.
    for (;;) {
      const count = containerRemovals.length;
      if (!existsSync(`/proc/${String(stubborn.process.pid)}`)) break;
      expect(count).toBe(0);
      await sleep(20); // NOSONAR(S9382) — polling loop
    }
    await vi.waitFor(
      () => {
        expect(containerRemovals).toEqual([[WT]]);
      },
      { timeout: 5000 },
    );
    expect(unreaped).toEqual([[]]);
  }, 15_000);

  it('removes no container when the worktree is at risk', async () => {
    risks = Promise.resolve({ ...NO_RISK, ahead: 1 });
    const client = await watching();
    expect(await client.request({ t: 'removeWorktree', worktree: WT, force: false })).toMatchObject({ t: 'worktreeAtRisk' });
    await sleep(100);
    expect(containerRemovals).toEqual([]);
  });

  it('removes no container when git fails to remove the worktree', async () => {
    removeError = new Error("fatal: '/r.worktrees/feat' is not a working tree");
    const client = await watching();
    expect(await client.request({ t: 'removeWorktree', worktree: WT, force: true })).toMatchObject({ t: 'error' });
    await sleep(100);
    expect(containerRemovals).toEqual([]);
  });

  it('answers busy for createTerm and removeWorktree until the container removal has ended', async () => {
    const outcome = held<ContainerOutcome>();
    containerOutcome = () => outcome.promise;
    const client = await watching();
    await client.ok({ t: 'removeWorktree', worktree: WT, force: true });
    expect(await client.fails({ t: 'createTerm', worktree: WT, preset: 'shell', command: null, cols: 80, rows: 24, memory: {} })).toBe(
      'busy',
    );
    expect(await client.fails({ t: 'removeWorktree', worktree: WT, force: true })).toBe('busy');
    expect(spawns).toHaveLength(0);
    outcome.release({ ok: true, removed: [] });
    containerOutcome = () => Promise.resolve({ ok: true, removed: [] });
    await vi.waitFor(async () => {
      expect(await client.request({ t: 'removeWorktree', worktree: WT, force: true })).toMatchObject({ t: 'done' });
    });
  });

  it('logs one line naming the worktree and the reason when the container removal fails, still answering done', async () => {
    containerOutcome = () => Promise.resolve({ ok: false, reason: 'cannot find docker' });
    const client = await watching();
    const { termId } = await launch(client, 'exec sleep 60');
    const from = client.mark();
    expect(await client.request({ t: 'removeWorktree', worktree: WT, force: true })).toEqual({ t: 'done', req: ANY_REQ });
    expect(client.messages.slice(from).filter((m) => m.t === 'termClosed')).toEqual([{ t: 'termClosed', termId }]);
    await vi.waitFor(() => {
      expect(logged).toHaveLength(1);
    });
    expect(logged[0]).toContain(WT);
    expect(logged[0]).toContain('cannot find docker');
    expect(logged[0]).not.toContain('\n');
    expect(removed).toEqual([WT]);
  });

  it('reports a container removal that throws, still answering done and freeing the worktree', async () => {
    const failure = new Error('spawn EAGAIN');
    containerOutcome = () => Promise.reject(failure);
    const client = await watching();
    expect(await client.request({ t: 'removeWorktree', worktree: WT, force: true })).toEqual({ t: 'done', req: ANY_REQ });
    await vi.waitFor(() => {
      expect(reported).toContain(failure);
    });
    containerOutcome = () => Promise.resolve({ ok: true, removed: [] });
    await vi.waitFor(async () => {
      expect(await client.request({ t: 'removeWorktree', worktree: WT, force: true })).toMatchObject({ t: 'done' });
    });
  });

  it('waits on shutdown for a container removal still running', async () => {
    const outcome = held<ContainerOutcome>();
    containerOutcome = () => outcome.promise;
    const client = await watching();
    await client.ok({ t: 'removeWorktree', worktree: WT, force: true });
    let stopped = false;
    const stopping = daemon.shutdown().then(() => (stopped = true));
    await sleep(100);
    expect(stopped).toBe(false);
    outcome.release({ ok: true, removed: [] });
    await stopping;
    expect(stopped).toBe(true);
  });

  it('waits on shutdown for a removal still checking its risks, its container removal included', async () => {
    const checked = held<WorktreeRisks>();
    risks = checked.promise;
    const client = await watching();
    const answer = client.request({ t: 'removeWorktree', worktree: WT, force: false });
    await vi.waitFor(() => {
      expect(riskChecks).toBe(1);
    });
    let stopped = false;
    const stopping = daemon.shutdown().then(() => (stopped = true));
    await sleep(100);
    expect(stopped).toBe(false);
    checked.release(NO_RISK);
    await stopping;
    expect(await answer).toEqual({ t: 'done', req: ANY_REQ });
    expect(containerRemovals).toEqual([[WT]]);
  });
});
