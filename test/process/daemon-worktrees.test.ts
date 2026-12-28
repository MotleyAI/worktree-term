import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Worktree } from '../../src/protocol/index.js';
import type { DaemonClient, EventOf } from '../support/daemon-client.js';
import {
  addWorktree,
  alive,
  DaemonHost,
  failingOrigin,
  fakeWorktrees,
  git,
  makeRepo,
  sleep,
  waitUntil,
  type WtdProcess,
} from '../support/daemon-host.js';
import { bind, FakeDocker } from '../support/fake-docker.js';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 30_000 });

const ANY_REQ: unknown = expect.any(Number);

/** The issue's end-to-end budget for a worktree change to reach watchers. */
const BUDGET_MS = 250;

const DOCKER_HOST = 'unix:///nonexistent/wtd-test-docker.sock';

let host: DaemonHost;
let repo: string;
let docker: FakeDocker;
let daemon: WtdProcess;

beforeEach(async () => {
  host = DaemonHost.create();
  repo = makeRepo(join(host.dir, 'repo'));
  docker = new FakeDocker(join(host.dir, 'docker'));
  daemon = await host.start({ ...docker.env, DOCKER_HOST });
});

afterEach(async () => {
  await host.cleanup();
});

const find = (worktrees: readonly Worktree[], path: string): Worktree | undefined => worktrees.find((w) => w.path === path);

/**
 * Runs `change` and resolves with the first worktreesChanged satisfying `done`, asserting it
 * arrived within the budget; logs the measured latency.
 */
const expectEvent = async (
  client: DaemonClient,
  what: string,
  change: () => void,
  done: (worktrees: readonly Worktree[]) => boolean,
): Promise<EventOf<'worktreesChanged'>> => {
  const from = client.mark();
  change();
  const changedAt = Date.now();
  const event = await client.waitFor('worktreesChanged', (m) => m.repo === repo && done(m.worktrees), { from, timeout: 3000 });
  const latency = Date.now() - changedAt;
  console.log(`worktree event latency (${what}): ${String(latency)} ms`);
  expect(latency).toBeLessThanOrEqual(BUDGET_MS);
  return event;
};

describe('watchRepo', () => {
  it('sends repoState listing every worktree, main first, then done', async () => {
    const wt = addWorktree(repo, join(host.dir, 'wt'), 'feature/x');
    const client = await host.client();
    const from = client.mark();
    const state = await client.watch(repo);
    const head = git(repo, 'rev-parse', 'HEAD');
    expect(state).toEqual({
      t: 'repoState',
      repo,
      origin: null,
      worktrees: [
        { path: repo, head, branch: 'main', detached: false, locked: false, prunable: false, bare: false, main: true },
        { path: wt, head, branch: 'feature/x', detached: false, locked: false, prunable: false, bare: false, main: false },
      ],
      terminals: [],
      checked: [],
      layouts: [],
    });
    expect(
      client.messages
        .slice(from)
        .map((m) => m.t)
        .filter((t) => t !== 'prStatus' && t !== 'changeStatus'),
    ).toEqual(['repoState', 'done']);
  });

  it('sends repoState and done again when watched again', async () => {
    const client = await host.client();
    await client.watch(repo);
    const from = client.mark();
    await client.watch(repo);
    expect(
      client.messages
        .slice(from)
        .map((m) => m.t)
        .filter((t) => t !== 'prStatus' && t !== 'changeStatus' && t !== 'claudeSessions'),
    ).toEqual(['repoState', 'done']);
  });

  it('reports a bare repository with a null head and branch', async () => {
    const bare = join(host.dir, 'bare.git');
    git(host.dir, 'init', '-q', '--bare', bare);
    const client = await host.client();
    const state = await client.watch(bare);
    expect(state.worktrees).toEqual([
      { path: bare, head: null, branch: null, detached: false, locked: false, prunable: false, bare: true, main: true },
    ]);
  });

  it('reports an unborn branch with a null head', async () => {
    const empty = join(host.dir, 'empty');
    mkdirSync(empty);
    git(empty, 'init', '-q', '-b', 'trunk');
    const state = await (await host.client()).watch(empty);
    expect(state.worktrees[0]).toMatchObject({ path: empty, head: null, branch: 'trunk', main: true });
  });

  it('reports detached, locked and prunable worktrees', async () => {
    const detached = join(host.dir, 'detached');
    git(repo, 'worktree', 'add', '-q', '--detach', detached);
    const locked = addWorktree(repo, join(host.dir, 'locked'), 'locked');
    git(repo, 'worktree', 'lock', '--reason', 'on a stick', locked);
    const gone = addWorktree(repo, join(host.dir, 'gone'), 'gone');
    rmSync(gone, { recursive: true });
    const state = await (await host.client()).watch(repo);
    expect(find(state.worktrees, detached)).toMatchObject({ detached: true, branch: null, locked: false, prunable: false });
    expect(find(state.worktrees, locked)).toMatchObject({ detached: false, locked: true, prunable: false });
    expect(find(state.worktrees, gone)).toMatchObject({ prunable: true, locked: false });
  });

  it.each([
    ['spaces', 'with space'],
    ['a newline', 'new\nline'],
  ])('reports a worktree path with %s exactly', async (_name, dirName) => {
    const path = addWorktree(repo, join(host.dir, dirName), 'odd');
    const state = await (await host.client()).watch(repo);
    expect(state.worktrees.map((w) => w.path)).toContain(path);
  });

  it('fails with not-a-repo for a directory that is not a repository', async () => {
    const plain = join(host.dir, 'plain');
    mkdirSync(plain);
    expect(await (await host.client()).fails({ t: 'watchRepo', repo: plain })).toBe('not-a-repo');
  });

  it('fails with not-a-repo for a missing directory', async () => {
    expect(await (await host.client()).fails({ t: 'watchRepo', repo: join(host.dir, 'missing') })).toBe('not-a-repo');
  });

  it('fails with not-a-repo for the path of a linked worktree', async () => {
    const wt = addWorktree(repo, join(host.dir, 'wt'), 'wt');
    expect(await (await host.client()).fails({ t: 'watchRepo', repo: wt })).toBe('not-a-repo');
  });

  it.each([
    [
      'a symbolic link',
      (): string => {
        const link = join(host.dir, 'link');
        symlinkSync(repo, link);
        return link;
      },
    ],
    ['a "." segment', (): string => `${repo}/.`],
  ])('fails with not-a-repo for a repo named through %s', async (_name, alias) => {
    const client = await host.client();
    expect(await client.fails({ t: 'watchRepo', repo: alias() })).toBe('not-a-repo');
    expect((await client.watch(repo)).repo).toBe(repo);
  });

  it('fails with not-a-repo for a subdirectory of a repository', async () => {
    const sub = join(repo, 'sub');
    mkdirSync(sub);
    expect(await (await host.client()).fails({ t: 'watchRepo', repo: sub })).toBe('not-a-repo');
  });

  it('fails with internal for a repo with more than 1024 worktrees', async () => {
    fakeWorktrees(repo, 1024);
    expect(await (await host.client()).fails({ t: 'watchRepo', repo })).toBe('internal');
  });

  it('accepts a repo with exactly 1024 worktrees', async () => {
    fakeWorktrees(repo, 1023);
    expect((await (await host.client()).watch(repo)).worktrees).toHaveLength(1024);
  });

  describe('origin', () => {
    it('names the normalized origin in repoState', async () => {
      git(repo, 'remote', 'add', 'origin', 'git@github.com:Acme/App.git');
      expect(await (await host.client()).watch(repo)).toMatchObject({ t: 'repoState', repo, origin: 'github.com/Acme/App' });
    });

    it('gives a null origin for a repo without an origin remote', async () => {
      expect(await (await host.client()).watch(repo)).toMatchObject({ t: 'repoState', repo, origin: null });
    });

    it('gives a null origin for a local origin', async () => {
      git(repo, 'remote', 'add', 'origin', join(host.dir, 'elsewhere.git'));
      expect(await (await host.client()).watch(repo)).toMatchObject({ origin: null });
    });

    it('names the origin of a bare repository', async () => {
      const bare = join(host.dir, 'bare.git');
      git(host.dir, 'init', '-q', '--bare', bare);
      git(bare, 'remote', 'add', 'origin', 'ssh://git@host:2222/srv/bare.git');
      expect(await (await host.client()).watch(bare)).toMatchObject({ repo: bare, origin: 'host:2222/srv/bare' });
    });

    it('carries a changed origin when the repo is watched again', async () => {
      git(repo, 'remote', 'add', 'origin', 'https://github.com/acme/old.git');
      const client = await host.client();
      expect(await client.watch(repo)).toMatchObject({ origin: 'github.com/acme/old' });
      git(repo, 'remote', 'set-url', 'origin', 'https://github.com/acme/new.git');
      expect(await client.watch(repo)).toMatchObject({ origin: 'github.com/acme/new' });
    });

    it('reads the origin anew for a second connection while the repo stays watched', async () => {
      git(repo, 'remote', 'add', 'origin', 'https://github.com/acme/old.git');
      expect(await (await host.client()).watch(repo)).toMatchObject({ origin: 'github.com/acme/old' });
      git(repo, 'remote', 'set-url', 'origin', 'https://github.com/acme/new.git');
      expect(await (await host.client()).watch(repo)).toMatchObject({ origin: 'github.com/acme/new' });
    });
  });
});

describe('unwatchRepo', () => {
  it('fails with not-watched for a repo this connection does not watch', async () => {
    const a = await host.client();
    const b = await host.client();
    await a.watch(repo);
    expect(await b.fails({ t: 'unwatchRepo', repo })).toBe('not-watched');
  });

  it('ends the subscription', async () => {
    const client = await host.client();
    await client.watch(repo);
    await client.ok({ t: 'unwatchRepo', repo });
    git(repo, 'worktree', 'add', '-q', '-b', 'later', join(host.dir, 'later'));
    await client.expectNone('worktreesChanged', () => true, 600);
    expect(await client.fails({ t: 'unwatchRepo', repo })).toBe('not-watched');
  });

  it('keeps reporting to the remaining watchers', async () => {
    const a = await host.client();
    const b = await host.client();
    await a.watch(repo);
    await b.watch(repo);
    await a.ok({ t: 'unwatchRepo', repo });
    const path = join(host.dir, 'after-unwatch');
    await expectEvent(
      b,
      'add after another watcher left',
      () => git(repo, 'worktree', 'add', '-q', '-b', 'after-unwatch', path),
      (wts) => find(wts, path) !== undefined,
    );
  });
});

describe('worktree change events', () => {
  let a: DaemonClient;
  let b: DaemonClient;

  beforeEach(async () => {
    a = await host.client();
    b = await host.client();
    await a.watch(repo);
    await b.watch(repo);
  });

  it('reports an added worktree to every watcher', async () => {
    const path = join(host.dir, 'added');
    const from = b.mark();
    await expectEvent(
      a,
      'add',
      () => git(repo, 'worktree', 'add', '-q', '-b', 'added', path),
      (wts) => wts.some((w) => w.path.endsWith('/added')),
    );
    const event = await b.waitFor('worktreesChanged', () => true, { from });
    expect(event.worktrees.map((w) => w.path)).toEqual([repo, join(host.dir, 'added')]);
  });

  it('reports a removed worktree', async () => {
    const wt = addWorktree(repo, join(host.dir, 'wt'), 'wt');
    await a.waitFor('worktreesChanged', (m) => find(m.worktrees, wt) !== undefined);
    await expectEvent(
      a,
      'remove',
      () => git(repo, 'worktree', 'remove', wt),
      (wts) => find(wts, wt) === undefined,
    );
  });

  it('reports a branch switch', async () => {
    const wt = addWorktree(repo, join(host.dir, 'wt'), 'wt');
    await a.waitFor('worktreesChanged', (m) => find(m.worktrees, wt) !== undefined);
    await expectEvent(
      a,
      'switch',
      () => git(wt, 'switch', '-q', '-c', 'other'),
      (wts) => find(wts, wt)?.branch === 'other',
    );
  });

  it('reports a commit in the main worktree', async () => {
    let head = '';
    await expectEvent(
      a,
      'commit main',
      () => {
        git(repo, 'commit', '-q', '--allow-empty', '-m', 'next');
        head = git(repo, 'rev-parse', 'HEAD');
      },
      (wts) => find(wts, repo)?.head === head,
    );
  });

  it('reports a commit on a nested branch whose ref was packed', async () => {
    const wt = addWorktree(repo, join(host.dir, 'wt'), 'feature/deep/x');
    git(repo, 'pack-refs', '--all');
    await a.waitFor('worktreesChanged', (m) => find(m.worktrees, wt) !== undefined);
    await sleep(300);
    let head = '';
    await expectEvent(
      a,
      'commit packed nested',
      () => {
        git(wt, 'commit', '-q', '--allow-empty', '-m', 'next');
        head = git(wt, 'rev-parse', 'HEAD');
      },
      (wts) => find(wts, wt)?.head === head,
    );
  });

  it('reports locking and unlocking', async () => {
    const wt = addWorktree(repo, join(host.dir, 'wt'), 'wt');
    await a.waitFor('worktreesChanged', (m) => find(m.worktrees, wt) !== undefined);
    await expectEvent(
      a,
      'lock',
      () => git(repo, 'worktree', 'lock', wt),
      (wts) => find(wts, wt)?.locked === true,
    );
    await expectEvent(
      a,
      'unlock',
      () => git(repo, 'worktree', 'unlock', wt),
      (wts) => find(wts, wt)?.locked === false,
    );
  });

  it('reports a deleted worktree directory as prunable', async () => {
    const wt = addWorktree(repo, join(host.dir, 'wt'), 'wt');
    await a.waitFor('worktreesChanged', (m) => find(m.worktrees, wt) !== undefined);
    await expectEvent(
      a,
      'delete dir',
      () => {
        rmSync(wt, { recursive: true });
      },
      (wts) => find(wts, wt)?.prunable === true,
    );
  });

  it('keeps watching after git removes and recreates the worktrees admin directory', async () => {
    const first = addWorktree(repo, join(host.dir, 'first'), 'first');
    await a.waitFor('worktreesChanged', (m) => find(m.worktrees, first) !== undefined);
    git(repo, 'worktree', 'remove', first);
    await a.waitFor('worktreesChanged', (m) => find(m.worktrees, first) === undefined);
    expect(existsSync(join(repo, '.git', 'worktrees'))).toBe(false);
    const second = join(host.dir, 'second');
    await expectEvent(
      a,
      'add after admin dir recreated',
      () => git(repo, 'worktree', 'add', '-q', '-b', 'second', second),
      (wts) => find(wts, second) !== undefined,
    );
  });

  it('keeps watching commits after a nested branch ref directory is removed and recreated', async () => {
    const wt = addWorktree(repo, join(host.dir, 'wt'), 'feature/a/x');
    await a.waitFor('worktreesChanged', (m) => find(m.worktrees, wt) !== undefined);
    git(wt, 'switch', '-q', '-c', 'plain');
    git(repo, 'branch', '-D', 'feature/a/x');
    await a.waitFor('worktreesChanged', (m) => find(m.worktrees, wt)?.branch === 'plain');
    expect(existsSync(join(repo, '.git', 'refs', 'heads', 'feature'))).toBe(false);
    await expectEvent(
      a,
      'switch to recreated nested',
      () => git(wt, 'switch', '-q', '-c', 'feature/a/y'),
      (wts) => find(wts, wt)?.branch === 'feature/a/y',
    );
    await sleep(300);
    let head = '';
    await expectEvent(
      a,
      'commit in recreated nested',
      () => {
        git(wt, 'commit', '-q', '--allow-empty', '-m', 'nested');
        head = git(wt, 'rev-parse', 'HEAD');
      },
      (wts) => find(wts, wt)?.head === head,
    );
  });

  it('sends nothing when a file inside a worktree is edited or staged', async () => {
    writeFileSync(join(repo, 'file.txt'), 'one');
    git(repo, 'add', 'file.txt');
    writeFileSync(join(repo, 'file.txt'), 'two');
    await expect(a.expectNone('worktreesChanged', () => true, 800)).resolves.toBeUndefined();
  });

  it('ends every subscription with internal when the repo directory is deleted', async () => {
    rmSync(repo, { recursive: true, force: true });
    for (const client of [a, b]) {
      expect(await client.waitFor('error', (m) => m.req === null, { timeout: 3000 })).toMatchObject({ code: 'internal' });
      expect(await client.fails({ t: 'unwatchRepo', repo })).toBe('not-watched');
    }
  });

  it('ends every subscription with internal when the list grows past 1024 worktrees', async () => {
    fakeWorktrees(repo, 1024);
    for (const client of [a, b]) {
      expect(await client.waitFor('error', (m) => m.req === null, { timeout: 3000 })).toMatchObject({ code: 'internal' });
      expect(await client.fails({ t: 'unwatchRepo', repo })).toBe('not-watched');
    }
  });
});

describe('discoverRepos', () => {
  it('reports repositories below the roots, sorted', async () => {
    const root = join(host.dir, 'roots');
    const one = makeRepo(join(root, 'b-one'));
    const two = makeRepo(join(root, 'a', 'two'));
    makeRepo(join(root, 'x', 'y', 'too-deep'));
    const client = await host.client();
    const reply = await client.request({ t: 'discoverRepos', roots: [root, join(host.dir, 'missing')], depth: 2 });
    expect(reply).toEqual({
      t: 'reposDiscovered',
      req: ANY_REQ,
      repos: [
        { path: two, origin: null },
        { path: one, origin: null },
      ],
    });
  });

  it('expands ~ and ~/… roots against the daemon home and reports each repo once', async () => {
    const app = makeRepo(join(host.home, 'GitHub', 'app'));
    const client = await host.client();
    const reply = await client.request({ t: 'discoverRepos', roots: ['~', '~/GitHub'], depth: 3 });
    expect(reply).toEqual({ t: 'reposDiscovered', req: ANY_REQ, repos: [{ path: app, origin: null }] });
  });

  it('reports each repository with its origin, null without one', async () => {
    const root = join(host.dir, 'roots');
    const app = makeRepo(join(root, 'app'));
    git(app, 'remote', 'add', 'origin', 'https://github.com/acme/app.git');
    const plain = makeRepo(join(root, 'plain'));
    const client = await host.client();
    const reply = await client.request({ t: 'discoverRepos', roots: [root], depth: 1 });
    expect(reply).toEqual({
      t: 'reposDiscovered',
      req: ANY_REQ,
      repos: [
        { path: app, origin: 'github.com/acme/app' },
        { path: plain, origin: null },
      ],
    });
  });
});

describe('removeWorktree', () => {
  /** Gives the repo a bare `origin` holding its `main`, with `origin/HEAD` pointing at it; returns the origin's path. */
  const withOrigin = (): string => {
    const origin = join(host.dir, 'origin.git');
    git(host.dir, 'init', '-q', '--bare', '-b', 'main', origin);
    git(repo, 'remote', 'add', 'origin', origin);
    git(repo, 'push', '-q', 'origin', 'main');
    git(repo, 'remote', 'set-head', 'origin', 'main');
    return origin;
  };

  /** Commits a new file and returns the commit. */
  const commit = (cwd: string, file: string): string => {
    writeFileSync(join(cwd, file), file);
    git(cwd, 'add', file);
    git(cwd, 'commit', '-q', '-m', file);
    return git(cwd, 'rev-parse', 'HEAD');
  };

  const remove = async (wt: string, force = false): Promise<unknown> => {
    const client = await host.client();
    await client.watch(repo);
    return client.request({ t: 'removeWorktree', worktree: wt, force });
  };

  const DONE = { t: 'done', req: ANY_REQ };

  it('removes a clean worktree in the local main at once, closing its exited terminals and keeping its branch', async () => {
    const wt = addWorktree(repo, join(host.dir, 'wt'), 'feat');
    const client = await host.client();
    await client.watch(repo);
    const exited = await client.create(wt, { command: 'exit 1' });
    await client.waitFor('termExited', (m) => m.termId === exited.termId);
    const from = client.mark();
    expect(await client.request({ t: 'removeWorktree', worktree: wt, force: false })).toEqual(DONE);
    expect(existsSync(wt)).toBe(false);
    await client.waitFor('termClosed', (m) => m.termId === exited.termId, { from });
    await client.waitFor('worktreesChanged', (m) => find(m.worktrees, wt) === undefined, { from });
    expect(git(repo, 'branch', '--list', 'feat')).toContain('feat');
  });

  it('removes a worktree merged into the local main without trying the unreachable remote', async () => {
    withOrigin();
    const wt = addWorktree(repo, join(host.dir, 'wt'), 'feat');
    git(repo, 'merge', '-q', '--ff-only', commit(wt, 'a'));
    const reached = failingOrigin(repo, host.dir);
    expect(await remove(wt)).toEqual(DONE);
    expect(existsSync(wt)).toBe(false);
    expect(reached()).toBe(false);
  });

  it('removes a worktree in origin/main as last fetched without trying the remote', async () => {
    withOrigin();
    const wt = addWorktree(repo, join(host.dir, 'wt'), 'feat');
    git(repo, 'update-ref', 'refs/remotes/origin/main', commit(wt, 'a'));
    const reached = failingOrigin(repo, host.dir);
    expect(await remove(wt)).toEqual(DONE);
    expect(existsSync(wt)).toBe(false);
    expect(reached()).toBe(false);
  });

  it('counts only the merge of a commit in main and a commit in origin/main', async () => {
    const origin = withOrigin();
    const wt = addWorktree(repo, join(host.dir, 'wt'), 'feat');
    const other = addWorktree(repo, join(host.dir, 'other'), 'other');
    const a = commit(wt, 'a');
    const b = commit(other, 'b');
    git(wt, 'merge', '-q', '--no-ff', '-m', 'merge', 'other');
    git(repo, 'merge', '-q', '--ff-only', a);
    git(repo, 'update-ref', 'refs/remotes/origin/main', b);
    rmSync(origin, { recursive: true });
    expect(await remove(wt)).toMatchObject({ t: 'worktreeAtRisk', bases: ['main', 'origin/main'], ahead: 1 });
    expect(existsSync(wt)).toBe(true);
  });

  it('fetches main and removes a worktree merged on the remote since the last fetch', async () => {
    withOrigin();
    const stale = git(repo, 'rev-parse', 'refs/remotes/origin/main');
    const wt = addWorktree(repo, join(host.dir, 'wt'), 'feat');
    commit(wt, 'a');
    git(wt, 'push', '-q', 'origin', 'feat:main');
    git(repo, 'update-ref', 'refs/remotes/origin/main', stale);
    expect(await remove(wt)).toEqual(DONE);
    expect(existsSync(wt)).toBe(false);
  });

  it('keeps a worktree at risk and reports every risk: commits ahead, changes and running terminals', async () => {
    withOrigin();
    const wt = addWorktree(repo, join(host.dir, 'wt'), 'feat');
    commit(wt, 'a');
    writeFileSync(join(wt, 'untracked'), 'new');
    const client = await host.client();
    await client.watch(repo);
    const running = await client.create(wt, { command: 'exec sleep 60' });
    expect(await client.request({ t: 'removeWorktree', worktree: wt, force: false })).toEqual({
      t: 'worktreeAtRisk',
      req: ANY_REQ,
      worktree: wt,
      bases: ['main', 'origin/main'],
      ahead: 1,
      fetchFailed: [],
      changes: 1,
      running: [running.termId],
    });
    expect(existsSync(wt)).toBe(true);
    await client.expectNone('termClosed', () => true, 300);
  });

  it('reports a failed fetch when the remote cannot be reached', async () => {
    const origin = withOrigin();
    const wt = addWorktree(repo, join(host.dir, 'wt'), 'feat');
    commit(wt, 'a');
    rmSync(origin, { recursive: true });
    expect(await remove(wt)).toMatchObject({
      t: 'worktreeAtRisk',
      bases: ['main', 'origin/main'],
      ahead: 1,
      fetchFailed: [{ ref: 'origin/main', reason: `fatal: '${origin}' does not appear to be a git repository` }],
    });
    expect(existsSync(wt)).toBe(true);
  });

  it('compares a worktree of a repo without an origin with the local main alone', async () => {
    const wt = addWorktree(repo, join(host.dir, 'wt'), 'feat');
    commit(wt, 'a');
    expect(await remove(wt)).toMatchObject({ t: 'worktreeAtRisk', bases: ['main'], ahead: 1, fetchFailed: [] });
    expect(existsSync(wt)).toBe(true);
  });

  it('reports a worktree of a repo without an origin, main or master as at risk', async () => {
    git(repo, 'branch', '-m', 'main', 'trunk');
    const wt = addWorktree(repo, join(host.dir, 'wt'), 'feat');
    expect(await remove(wt)).toMatchObject({
      t: 'worktreeAtRisk',
      bases: [],
      ahead: null,
      fetchFailed: [],
      changes: 0,
      running: [],
    });
    expect(existsSync(wt)).toBe(true);
  });

  describe('of a worktree branched off feature-x', () => {
    const FOUR = ['feature-x', 'origin/feature-x', 'main', 'origin/main'];
    const notARepo = (path: string): string => `fatal: '${path}' does not appear to be a git repository`;

    /** Creates `feature-x`, pushed to `origin`, and a worktree on `feat` created from it; returns its path. */
    const stacked = (): string => {
      git(repo, 'branch', 'feature-x');
      git(repo, 'push', '-q', 'origin', 'feature-x');
      git(repo, 'worktree', 'add', '-q', '-b', 'feat', join(host.dir, 'wt'), 'feature-x');
      return join(host.dir, 'wt');
    };

    it('removes it when its commits are merged into feature-x, without trying the remote', async () => {
      withOrigin();
      const wt = stacked();
      git(repo, 'branch', '-f', 'feature-x', commit(wt, 'a'));
      const reached = failingOrigin(repo, host.dir);
      expect(await remove(wt)).toEqual(DONE);
      expect(existsSync(wt)).toBe(false);
      expect(reached()).toBe(false);
    });

    it('names feature-x first among the bases of unmerged commits', async () => {
      const origin = withOrigin();
      const wt = stacked();
      commit(wt, 'a');
      rmSync(origin, { recursive: true });
      expect(await remove(wt)).toEqual({
        t: 'worktreeAtRisk',
        req: ANY_REQ,
        worktree: wt,
        bases: FOUR,
        ahead: 1,
        fetchFailed: [
          { ref: 'origin/feature-x', reason: notARepo(origin) },
          { ref: 'origin/main', reason: notARepo(origin) },
        ],
        changes: 0,
        running: [],
      });
      expect(existsSync(wt)).toBe(true);
    });

    it('fetches feature-x and removes it once merged there on the remote since the last fetch', async () => {
      withOrigin();
      const wt = stacked();
      git(repo, 'config', 'remote.origin.fetch', '+refs/heads/other:refs/remotes/origin/other');
      const stale = git(repo, 'rev-parse', 'refs/remotes/origin/feature-x');
      commit(wt, 'a');
      git(wt, 'push', '-q', 'origin', 'feat:feature-x');
      git(repo, 'update-ref', 'refs/remotes/origin/feature-x', stale);
      expect(await remove(wt)).toEqual(DONE);
      expect(existsSync(wt)).toBe(false);
    });

    it('reports only the failed fetch of feature-x when main fetches', async () => {
      const origin = withOrigin();
      const wt = stacked();
      commit(wt, 'a');
      git(origin, 'branch', '-D', 'feature-x');
      expect(await remove(wt)).toMatchObject({
        t: 'worktreeAtRisk',
        bases: FOUR,
        ahead: 1,
        fetchFailed: [{ ref: 'origin/feature-x', reason: "fatal: couldn't find remote ref refs/heads/feature-x" }],
      });
      expect(existsSync(wt)).toBe(true);
    });
  });

  it('removes a worktree at risk when forced, closing its running terminals without trying the remote', async () => {
    withOrigin();
    const wt = addWorktree(repo, join(host.dir, 'wt'), 'feat');
    commit(wt, 'a');
    writeFileSync(join(wt, 'untracked'), 'new');
    const reached = failingOrigin(repo, host.dir);
    const client = await host.client();
    await client.watch(repo);
    const running = await client.create(wt, { command: 'exec sleep 60' });
    const from = client.mark();
    expect(await client.request({ t: 'removeWorktree', worktree: wt, force: true })).toEqual(DONE);
    expect(existsSync(wt)).toBe(false);
    await client.waitFor('termClosed', (m) => m.termId === running.termId, { from });
    expect(git(repo, 'rev-parse', 'feat')).toMatch(/^[0-9a-f]{40}$/);
    expect(reached()).toBe(false);
  });

  it('refuses the main worktree, a locked one and a path that is not a worktree', async () => {
    const wt = addWorktree(repo, join(host.dir, 'wt'), 'feat');
    git(repo, 'worktree', 'lock', wt);
    const client = await host.client();
    await client.watch(repo);
    expect(await client.fails({ t: 'removeWorktree', worktree: repo, force: true })).toBe('busy');
    expect(await client.fails({ t: 'removeWorktree', worktree: wt, force: true })).toBe('busy');
    expect(await client.fails({ t: 'removeWorktree', worktree: join(host.dir, 'nope'), force: true })).toBe('unknown-worktree');
    expect(existsSync(repo)).toBe(true);
    expect(existsSync(wt)).toBe(true);
  });

  describe('container removal', () => {
    const UNREACHABLE = 'Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?';

    /** Waits until none of `ids` runs any more. */
    const removedAll = (ids: readonly string[]): Promise<true> =>
      waitUntil(() => ids.every((id) => !docker.running().includes(id)), 'the containers to be removed', 10_000);

    /** The daemon's standard error lines naming `worktree`. */
    const logLines = (worktree: string): string[] => daemon.stderr.split('\n').filter((line) => line.includes(worktree));

    it.each([
      ['without force or terminals', false, null],
      ['without force, with an exited terminal', false, 'exit 1'],
      ['with force and a running terminal', true, 'exec sleep 60'],
      ['with force and no terminals', true, null],
    ])('removes the containers mounting the worktree or a directory inside it, %s, keeping the others', async (_name, force, command) => {
      const wt = addWorktree(repo, join(host.dir, 'wt'), 'feat');
      const other = addWorktree(repo, join(host.dir, 'other'), 'other');
      const client = await host.client();
      await client.watch(repo);
      if (command !== null) {
        const term = await client.create(wt, { command });
        if (command === 'exit 1') await client.waitFor('termExited', (m) => m.termId === term.termId);
      }
      const mounting = docker.run([bind(wt)]);
      const inside = docker.run([bind(join(wt, 'data'), '/data')]);
      const ofOther = docker.run([bind(other)]);
      const ofMain = docker.run([bind(repo)]);
      expect(await client.request({ t: 'removeWorktree', worktree: wt, force })).toEqual(DONE);
      await removedAll([mounting, inside]);
      expect(docker.running()).toEqual([ofOther, ofMain]);
      expect(docker.calls().every((c) => c.dockerHost === DOCKER_HOST)).toBe(true);
    });

    it('removes no container before a terminal ignoring SIGHUP has been reaped', async () => {
      const wt = addWorktree(repo, join(host.dir, 'wt'), 'feat');
      const client = await host.client();
      await client.watch(repo);
      const pidFile = join(host.dir, 'sh.pid');
      await client.create(wt, { command: `trap '' HUP; echo $$ > '${pidFile}'; while :; do sleep 0.2; done` });
      const shell = Number(await waitUntil(() => existsSync(pidFile) && readFileSync(pidFile, 'utf8').trim(), 'the shell pid'));
      docker.watchPids([shell]);
      const mounting = docker.run([bind(wt)]);
      expect(await client.request({ t: 'removeWorktree', worktree: wt, force: true })).toEqual(DONE);
      // Calls counted before the shell is seen alive were made while it was alive.
      for (;;) {
        const calls = docker.calls().length;
        if (!alive(shell)) break;
        expect(calls).toBe(0);
        await sleep(20); // NOSONAR(S9382) — polling loop
      }
      await removedAll([mounting]);
      expect(docker.calls().map((c) => c.unreaped)).toEqual(docker.calls().map(() => []));
    });

    it('answers busy for createTerm and removeWorktree until the container removal has ended', async () => {
      const wt = addWorktree(repo, join(host.dir, 'wt'), 'feat');
      const client = await host.client();
      await client.watch(repo);
      const mounting = docker.run([bind(wt)]);
      docker.hold();
      expect(await client.request({ t: 'removeWorktree', worktree: wt, force: true })).toEqual(DONE);
      await waitUntil(() => docker.calls().length > 0, 'the container listing to start');
      expect(await client.fails({ t: 'createTerm', worktree: wt, preset: 'shell', command: null, cols: 80, rows: 24, memory: {} })).toBe(
        'busy',
      );
      expect(await client.fails({ t: 'removeWorktree', worktree: wt, force: true })).toBe('busy');
      docker.release();
      await removedAll([mounting]);
    });

    it('removes no container when the removal answers worktreeAtRisk', async () => {
      const wt = addWorktree(repo, join(host.dir, 'wt'), 'feat');
      commit(wt, 'a');
      const mounting = docker.run([bind(wt)]);
      expect(await remove(wt)).toMatchObject({ t: 'worktreeAtRisk', ahead: 1 });
      await sleep(500);
      expect(docker.calls()).toEqual([]);
      expect(docker.running()).toEqual([mounting]);
    });

    it.each([
      [
        'is missing',
        (): string => {
          docker.uninstall();
          return docker.program;
        },
      ],
      [
        'cannot reach the Docker daemon',
        (): string => {
          docker.behave({ fail: { ps: { code: 1, stderr: `${UNREACHABLE}\n` } } });
          return UNREACHABLE;
        },
      ],
      [
        'fails to inspect',
        (): string => {
          docker.behave({ fail: { inspect: { code: 1, stderr: 'Error response from daemon: inspect broke\n' } } });
          return 'inspect broke';
        },
      ],
      [
        'fails to remove',
        (): string => {
          docker.behave({ fail: { rm: { code: 1, stderr: 'Error response from daemon: removal of container is already in progress\n' } } });
          return 'removal of container is already in progress';
        },
      ],
    ])('answers done and logs one line naming the worktree and the reason when docker %s', async (_name, breakDocker) => {
      const reason = breakDocker();
      const wt = addWorktree(repo, join(host.dir, 'wt'), 'feat');
      const client = await host.client();
      await client.watch(repo);
      const running = await client.create(wt, { command: 'exec sleep 60' });
      docker.run([bind(wt)]);
      const ofMain = docker.run([bind(repo)]);
      const from = client.mark();
      expect(await client.request({ t: 'removeWorktree', worktree: wt, force: true })).toEqual(DONE);
      expect(existsSync(wt)).toBe(false);
      await client.waitFor('termClosed', (m) => m.termId === running.termId, { from });
      await waitUntil(() => logLines(wt).length > 0, 'the failure to be logged', 10_000);
      await sleep(300);
      expect(logLines(wt)).toEqual([expect.stringContaining(reason)]);
      expect(docker.running()).toContain(ofMain);
    });

    it('logs no failure for a container gone before it is removed, and removes the rest', async () => {
      const wt = addWorktree(repo, join(host.dir, 'wt'), 'feat');
      const gone = docker.run([bind(wt)]);
      const mounting = docker.run([bind(join(wt, 'sub'))]);
      docker.behave({ goneBeforeRm: [gone] });
      expect(await remove(wt, true)).toEqual(DONE);
      await removedAll([mounting]);
      await sleep(300);
      expect(logLines(wt).filter((line) => line.includes('No such container'))).toEqual([]);
    });

    it('removes the containers of a worktree whose directory was already deleted', async () => {
      const wt = addWorktree(repo, join(host.dir, 'wt'), 'feat');
      rmSync(wt, { recursive: true });
      const mounting = docker.run([bind(wt)]);
      expect(await remove(wt, true)).toEqual(DONE);
      await removedAll([mounting]);
    });

    it('removes the containers mounting the real path of a worktree listed through a symbolic link', async () => {
      const real = join(host.dir, 'real');
      mkdirSync(real);
      const link = join(host.dir, 'link');
      symlinkSync(real, link);
      const wtReal = addWorktree(repo, join(real, 'wt'), 'feat');
      const wtLink = join(link, 'wt');
      writeFileSync(join(repo, '.git', 'worktrees', 'wt', 'gitdir'), `${join(wtLink, '.git')}\n`);
      const client = await host.client();
      expect(find((await client.watch(repo)).worktrees, wtLink)).toBeDefined();
      const ofReal = docker.run([bind(wtReal)]);
      const ofLink = docker.run([bind(join(wtLink, 'sub'))]);
      expect(await client.request({ t: 'removeWorktree', worktree: wtLink, force: true })).toEqual(DONE);
      expect(existsSync(wtReal)).toBe(false);
      await removedAll([ofReal, ofLink]);
    });

    it('lets shutdown wait for a container removal still running', async () => {
      const wt = addWorktree(repo, join(host.dir, 'wt'), 'feat');
      const client = await host.client();
      await client.watch(repo);
      const mounting = docker.run([bind(wt)]);
      docker.hold();
      expect(await client.request({ t: 'removeWorktree', worktree: wt, force: true })).toEqual(DONE);
      await waitUntil(() => docker.calls().length > 0, 'the container listing to start');
      let exited = false;
      void daemon.exited.then(() => (exited = true));
      client.send({ t: 'shutdown' });
      await sleep(500);
      expect(exited).toBe(false);
      docker.release();
      expect(await daemon.exited).toEqual({ code: 0, signal: null });
      expect(docker.running()).not.toContain(mounting);
    });
  });
});
