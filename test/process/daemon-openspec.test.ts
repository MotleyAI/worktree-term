import { createHash } from 'node:crypto';
import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChangeStatus } from '../../src/protocol/index.js';
import type { DaemonClient, EventOf } from '../support/daemon-client.js';
import { addWorktree, DaemonHost, git, sleep, waitUntil, type WtdProcess } from '../support/daemon-host.js';
import { GitShim } from '../support/git-shim.js';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 30_000 });

/** How soon a change must reach watchers. */
const BUDGET_MS = 1000;
/** How long the first list may take. */
const FIRST_MS = 5000;
const ID = 'dev-1-foo';
const BRANCH = `egor/${ID}`;
const DATE = '2026-12-16';
const SPEC = 'openspec/specs/web/spec.md';
const TASKS = `${'- [x] done\n'.repeat(7)}- [ ] open\n- [ ] open\n`;

let host: DaemonHost;
let shim: GitShim;
let daemon: WtdProcess;
let repo: string;

const write = (path: string, content: string): void => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
};

const commit = (cwd: string, message: string, ...paths: string[]): void => {
  git(cwd, 'add', '-A', '--', ...(paths.length > 0 ? paths : ['.']));
  git(cwd, 'commit', '-q', '-m', message);
};

/** A bare repo at `<host>/<name>.git`, added to `cwd` as remote `name`. */
const remote = (cwd: string, name: string): string => {
  const bare = join(host.dir, `${name}.git`);
  git(host.dir, 'init', '-q', '--bare', '-b', 'main', bare);
  git(cwd, 'remote', 'add', name, bare);
  return bare;
};

/** Makes `repo`: specs committed on `main`, pushed to the bare `origin`, whose `origin/HEAD` names `main`. */
const makeOpenspecRepo = (refFormat?: 'reftable'): void => {
  const path = join(host.dir, 'repo');
  mkdirSync(path, { recursive: true });
  git(path, 'init', '-q', '-b', 'main', ...(refFormat === undefined ? [] : [`--ref-format=${refFormat}`]));
  write(join(path, SPEC), '# Web\n');
  commit(path, 'specs');
  remote(path, 'origin');
  git(path, 'push', '-q', 'origin', 'main');
  git(path, 'remote', 'set-head', 'origin', 'main');
  repo = realpathSync(path);
};

/** Makes `repo` a repo without `openspec/`, with one commit on `main`. */
const makePlainRepo = (): void => {
  const path = join(host.dir, 'plain');
  mkdirSync(path, { recursive: true });
  git(path, 'init', '-q', '-b', 'main');
  write(join(path, 'README.md'), '# Plain\n');
  commit(path, 'readme');
  repo = realpathSync(path);
};

const detachedWorktree = (path: string): string => {
  git(repo, 'worktree', 'add', '-q', '--detach', path);
  return realpathSync(path);
};

const activeDir = (wt: string, id = ID): string => join(wt, 'openspec', 'changes', id);
const archivedDir = (wt: string, id = ID, date = DATE): string => join(wt, 'openspec', 'changes', 'archive', `${date}-${id}`);

/** A linked worktree on `branch` whose committed active change `id` has `tasks`. */
const changeWorktree = (branch = BRANCH, id = ID, tasks = TASKS): string => {
  const wt = addWorktree(repo, join(host.dir, `wt-${id}`), branch);
  write(join(activeDir(wt, id), 'tasks.md'), tasks);
  write(join(activeDir(wt, id), 'proposal.md'), '## Why\n');
  commit(wt, 'plan', 'openspec');
  return wt;
};

/** What `openspec archive` does: moves the active folder under the archive and merges into the specs. */
const archive = (wt: string, id = ID, date = DATE): void => {
  mkdirSync(dirname(archivedDir(wt, id, date)), { recursive: true });
  renameSync(activeDir(wt, id), archivedDir(wt, id, date));
  appendFileSync(join(wt, SPEC), `\n## ${id}\n`);
};

/** A worktree whose archived change is committed and pushed to `origin`, which tracks it. */
const pushedArchive = (): string => {
  const wt = changeWorktree();
  archive(wt);
  commit(wt, 'archive', 'openspec');
  git(wt, 'push', '-q', '-u', 'origin', BRANCH);
  return wt;
};

const start = async (env: Record<string, string> = {}): Promise<void> => {
  daemon = await host.start({ PATH: shim.path, ...env });
};

const entry = (changes: readonly ChangeStatus[], wt: string): ChangeStatus | undefined => changes.find((c) => c.worktree === wt);

/** The next changeStatus of `repo` from message `from` on that satisfies `done`. */
const statuses = (
  client: DaemonClient,
  from: number,
  done: (changes: readonly ChangeStatus[]) => boolean = () => true,
  timeout = FIRST_MS,
): Promise<EventOf<'changeStatus'>> => client.waitFor('changeStatus', (m) => m.repo === repo && done(m.changes), { from, timeout });

/** The next changeStatus of `repo` from message `from` on whose `openspec` is `openspec`. */
const flagged = (client: DaemonClient, from: number, openspec: boolean, timeout = FIRST_MS): Promise<EventOf<'changeStatus'>> =>
  client.waitFor('changeStatus', (m) => m.repo === repo && m.openspec === openspec, { from, timeout });

/** Waits for `wt`'s entry to reach `state`. */
const becomes = async (
  client: DaemonClient,
  from: number,
  wt: string,
  state: ChangeStatus['state'],
  timeout = BUDGET_MS,
): Promise<ChangeStatus | undefined> => entry((await statuses(client, from, (cs) => entry(cs, wt)?.state === state, timeout)).changes, wt);

/** A client watching `repo` that received the first list. */
const watched = async (): Promise<DaemonClient> => {
  const client = await host.client();
  await client.watch(repo);
  await statuses(client, 0);
  return client;
};

/** `wt`'s state in the latest list `client` received. */
const latest = (client: DaemonClient, wt: string): ChangeStatus['state'] | undefined => {
  const lists = client.messages.filter((m): m is EventOf<'changeStatus'> => m.t === 'changeStatus' && m.repo === repo);
  const last = lists.at(-1);
  return last === undefined ? undefined : entry(last.changes, wt)?.state;
};

/** The entry of `worktree` once its change is archived, in `state`. */
const settled = (worktree: string, state: ChangeStatus['state'], id = ID): ChangeStatus => ({ worktree, id, state, tasks: null });

const typesSince = (client: DaemonClient, from: number): string[] => client.messages.slice(from).map((m) => m.t);

/** Waits until the daemon ran a lockless `git status` in `cwd` beyond the `seen` it had run. */
const recomputed = async (cwd: string, seen: number, timeout = BUDGET_MS): Promise<void> => {
  await waitUntil(() => shim.lockless('status', cwd).length > seen, `a recomputation in ${cwd}`, timeout);
};

beforeEach(() => {
  host = DaemonHost.create();
  shim = new GitShim(join(host.dir, 'git-shim'));
  makeOpenspecRepo();
});

afterEach(async () => {
  shim.cleanup();
  await host.cleanup();
});

describe('active changes', () => {
  it('sends the active change of a worktree with its task progress', async () => {
    const wt = changeWorktree();
    await start();
    const client = await host.client();
    await client.watch(repo);
    const first = await statuses(client, 0, (cs) => entry(cs, wt) !== undefined);
    expect(first.changes).toEqual([{ worktree: wt, id: ID, state: 'active', tasks: { done: 7, total: 9 } }]);
    expect(first.openspec).toBe(true);
  });

  it('sends the new progress within 1 s of a tasks.md edit', async () => {
    const wt = changeWorktree();
    await start();
    const client = await watched();
    const from = client.mark();
    writeFileSync(join(activeDir(wt), 'tasks.md'), TASKS.replace('- [ ] open', '- [x] open'));
    const m = await statuses(client, from, (cs) => entry(cs, wt)?.tasks?.done === 8, BUDGET_MS);
    expect(entry(m.changes, wt)).toEqual({ worktree: wt, id: ID, state: 'active', tasks: { done: 8, total: 9 } });
  });

  it.each([
    ['a branch without a user segment', 'dev_2_bar', 'dev-2-bar'],
    ['a branch with runs of separators', 'egor/dev-4-with-__x_-y', 'dev-4-with-x-y'],
  ])('takes the id of %s', async (_label, branch, id) => {
    const wt = changeWorktree(branch, id, '- [ ] a\n');
    await start();
    const client = await host.client();
    await client.watch(repo);
    const m = await statuses(client, 0, (cs) => entry(cs, wt) !== undefined);
    expect(entry(m.changes, wt)).toEqual({ worktree: wt, id, state: 'active', tasks: { done: 0, total: 1 } });
  });

  it('lists no entry without openspec, without a folder, detached, or for an id not looked up', async () => {
    write(join(archivedDir(repo, 'dev-9-old'), 'tasks.md'), '- [x] a\n');
    commit(repo, 'old change', 'openspec');
    git(repo, 'push', '-q', 'origin', 'main');
    const wt = changeWorktree();
    const noFolder = addWorktree(repo, join(host.dir, 'wt-none'), 'egor/dev-4-none');
    const noOpenspec = changeWorktree('egor/dev-5-gone', 'dev-5-gone');
    rmSync(join(noOpenspec, 'openspec'), { recursive: true });
    const detached = join(host.dir, 'wt-detached');
    git(repo, 'worktree', 'add', '-q', '--detach', detached, BRANCH);
    const invalid = addWorktree(repo, join(host.dir, 'wt-invalid'), 'egor/DEV-3-Baz');
    write(join(activeDir(invalid, 'DEV-3-Baz'), 'tasks.md'), '- [ ] a\n');
    const reserved = addWorktree(repo, join(host.dir, 'wt-archive'), 'egor/archive');
    await start();
    const client = await host.client();
    await client.watch(repo);
    const m = await statuses(client, 0, (cs) => entry(cs, wt) !== undefined);
    expect(m.changes.map((c) => c.worktree)).toEqual([wt]);
    expect(m.openspec).toBe(true);
    expect([noFolder, noOpenspec, realpathSync(detached), invalid, reserved].every((p) => entry(m.changes, p) === undefined)).toBe(true);
  });

  it('reports a conflict when both the active and an archived folder exist', async () => {
    const wt = changeWorktree();
    write(join(archivedDir(wt), 'tasks.md'), TASKS);
    await start();
    const client = await host.client();
    await client.watch(repo);
    const m = await statuses(client, 0, (cs) => entry(cs, wt) !== undefined);
    expect(entry(m.changes, wt)).toEqual({ worktree: wt, id: ID, state: 'conflict', tasks: null });
  });
});

describe('archived changes', () => {
  it('reports uncommitted within 1 s of an archive', async () => {
    const wt = changeWorktree();
    await start();
    const client = await watched();
    const from = client.mark();
    archive(wt);
    expect(await becomes(client, from, wt, 'uncommitted')).toEqual({ worktree: wt, id: ID, state: 'uncommitted', tasks: null });
  });

  it('reports uncommitted while the merged specs are not committed, then unpushed once they are', async () => {
    const wt = changeWorktree();
    archive(wt);
    commit(wt, 'move the change', 'openspec/changes');
    await start();
    const client = await host.client();
    await client.watch(repo);
    await becomes(client, 0, wt, 'uncommitted', FIRST_MS);
    const from = client.mark();
    commit(wt, 'merge the specs', 'openspec/specs');
    expect(await becomes(client, from, wt, 'unpushed')).toEqual(settled(wt, 'unpushed'));
  });

  it('reports unpushed within 1 s of committing the archive, and archived within 1 s of the push', async () => {
    const wt = changeWorktree();
    git(wt, 'push', '-q', '-u', 'origin', BRANCH);
    await start();
    const client = await watched();
    let from = client.mark();
    archive(wt);
    await becomes(client, from, wt, 'uncommitted');
    from = client.mark();
    commit(wt, 'archive', 'openspec');
    await becomes(client, from, wt, 'unpushed');
    from = client.mark();
    git(wt, 'push', '-q', 'origin', BRANCH);
    expect(await becomes(client, from, wt, 'archived')).toEqual(settled(wt, 'archived'));
  });

  it('stays archived after an unrelated commit that is not pushed', async () => {
    const wt = pushedArchive();
    await start();
    const client = await watched();
    expect(latest(client, wt)).toBe('archived');
    const seen = shim.lockless('status', wt).length;
    const from = client.mark();
    write(join(wt, 'src', 'x.ts'), 'export {};\n');
    commit(wt, 'code', 'src');
    await recomputed(wt, seen);
    await sleep(300);
    expect(typesSince(client, from)).not.toContain('changeStatus');
    expect(latest(client, wt)).toBe('archived');
  });

  it('reports uncommitted within 1 s of an edit inside the archived folder', async () => {
    const wt = pushedArchive();
    await start();
    const client = await watched();
    const from = client.mark();
    appendFileSync(join(archivedDir(wt), 'tasks.md'), '- [x] late\n');
    expect(await becomes(client, from, wt, 'uncommitted')).toEqual(settled(wt, 'uncommitted'));
  });

  it('reports archived when pushed to its push remote while origin is behind', async () => {
    const wt = changeWorktree();
    git(wt, 'push', '-q', '-u', 'origin', BRANCH);
    archive(wt);
    commit(wt, 'archive', 'openspec');
    remote(repo, 'fork');
    git(repo, 'config', `branch.${BRANCH}.pushRemote`, 'fork');
    git(wt, 'push', '-q', 'fork', BRANCH);
    await start();
    const client = await host.client();
    await client.watch(repo);
    expect(await becomes(client, 0, wt, 'archived', FIRST_MS)).toEqual(settled(wt, 'archived'));
  });

  it.each(['fork', 'origin'])('follows a push to %s by name, without an upstream, and a later commit to the change', async (to) => {
    const wt = changeWorktree();
    archive(wt);
    commit(wt, 'archive', 'openspec');
    if (to === 'fork') remote(repo, 'fork');
    await start();
    const client = await host.client();
    await client.watch(repo);
    await becomes(client, 0, wt, 'unpushed', FIRST_MS);
    let from = client.mark();
    git(wt, 'push', '-q', to, BRANCH);
    expect(await becomes(client, from, wt, 'archived')).toEqual(settled(wt, 'archived'));
    from = client.mark();
    appendFileSync(join(archivedDir(wt), 'tasks.md'), '- [x] late\n');
    commit(wt, 'late', 'openspec');
    expect(await becomes(client, from, wt, 'unpushed')).toEqual(settled(wt, 'unpushed'));
  });

  it('reports archived for a merged branch deleted on its remote and pruned', async () => {
    const wt = pushedArchive();
    git(wt, 'push', '-q', 'origin', 'HEAD:main');
    git(wt, 'push', '-q', 'origin', '--delete', BRANCH);
    git(repo, 'fetch', '-q', '--prune', 'origin');
    await start();
    const client = await host.client();
    await client.watch(repo);
    expect(await becomes(client, 0, wt, 'archived', FIRST_MS)).toEqual(settled(wt, 'archived'));
  });

  it('reports unpushed for a branch never pushed', async () => {
    const wt = changeWorktree();
    archive(wt);
    commit(wt, 'archive', 'openspec');
    await start();
    const client = await host.client();
    await client.watch(repo);
    expect(await becomes(client, 0, wt, 'unpushed', FIRST_MS)).toEqual(settled(wt, 'unpushed'));
  });

  it('derives the state from the newest archive', async () => {
    const wt = changeWorktree();
    write(join(archivedDir(wt, ID, '2026-11-01'), 'tasks.md'), '- [x] old\n');
    archive(wt);
    commit(wt, 'archive', 'openspec');
    git(wt, 'push', '-q', '-u', 'origin', BRANCH);
    appendFileSync(join(archivedDir(wt, ID, '2026-11-01'), 'tasks.md'), '- [x] edited\n');
    await start();
    const client = await host.client();
    await client.watch(repo);
    expect(await becomes(client, 0, wt, 'archived', FIRST_MS)).toEqual(settled(wt, 'archived'));
  });

  it('follows commit and push in a reftable repository', async () => {
    rmSync(join(host.dir, 'repo'), { recursive: true, force: true });
    rmSync(join(host.dir, 'origin.git'), { recursive: true, force: true });
    makeOpenspecRepo('reftable');
    expect(git(repo, 'rev-parse', '--show-ref-format')).toBe('reftable');
    const wt = changeWorktree();
    git(wt, 'push', '-q', '-u', 'origin', BRANCH);
    archive(wt);
    await start();
    const client = await host.client();
    await client.watch(repo);
    await becomes(client, 0, wt, 'uncommitted', FIRST_MS);
    let from = client.mark();
    commit(wt, 'archive', 'openspec');
    await becomes(client, from, wt, 'unpushed');
    from = client.mark();
    git(wt, 'push', '-q', 'origin', BRANCH);
    await becomes(client, from, wt, 'archived');
  });
});

describe('a change named unlike its branch', () => {
  const FORK_BRANCH = 'anismiles/cli-format-box';
  const ADDED = 'cli-box-table';

  /** The next list from message `from` on in which `wt`'s entry has `id`, or none for null. */
  const identified = (client: DaemonClient, from: number, wt: string, id: string | null): Promise<EventOf<'changeStatus'>> =>
    statuses(client, from, (cs) => (entry(cs, wt)?.id ?? null) === id, BUDGET_MS);

  it('lists the change a branch adds within 1 s, follows its replacement, and drops it when the branch adds two', async () => {
    const wt = addWorktree(repo, join(host.dir, 'wt-fork'), FORK_BRANCH);
    await start();
    const client = await watched();
    let from = client.mark();
    write(join(activeDir(wt, ADDED), 'tasks.md'), '- [x] a\n- [ ] b\n- [ ] c\n');
    const added = await statuses(client, from, (cs) => entry(cs, wt)?.tasks?.total === 3, BUDGET_MS);
    expect(entry(added.changes, wt)).toEqual({ worktree: wt, id: ADDED, state: 'active', tasks: { done: 1, total: 3 } });
    from = client.mark();
    rmSync(activeDir(wt, ADDED), { recursive: true });
    write(join(activeDir(wt, 'other-change'), 'tasks.md'), '- [ ] a\n');
    expect(entry((await identified(client, from, wt, 'other-change')).changes, wt)).toMatchObject({ id: 'other-change', state: 'active' });
    from = client.mark();
    write(join(activeDir(wt, 'second-change'), 'tasks.md'), '- [ ] a\n');
    expect(entry((await identified(client, from, wt, null)).changes, wt)).toBeUndefined();
  });

  it('reports it archived once archived, committed and pushed to a fork without an upstream', async () => {
    const wt = addWorktree(repo, join(host.dir, 'wt-fork'), FORK_BRANCH);
    write(join(activeDir(wt, ADDED), 'tasks.md'), '- [x] a\n');
    commit(wt, 'plan', 'openspec');
    remote(repo, 'fork');
    await start();
    const client = await host.client();
    await client.watch(repo);
    await becomes(client, 0, wt, 'active', FIRST_MS);
    let from = client.mark();
    archive(wt, ADDED);
    await becomes(client, from, wt, 'uncommitted');
    from = client.mark();
    commit(wt, 'archive', 'openspec');
    await becomes(client, from, wt, 'unpushed');
    from = client.mark();
    git(wt, 'push', '-q', 'fork', FORK_BRANCH);
    expect(await becomes(client, from, wt, 'archived')).toEqual(settled(wt, 'archived', ADDED));
  });
});

describe('git state', () => {
  it('recomputes within 1 s of git add in the main and in a linked worktree', async () => {
    git(repo, 'checkout', '-q', '-b', 'egor/dev-6-main');
    write(join(activeDir(repo, 'dev-6-main'), 'tasks.md'), '- [x] a\n');
    commit(repo, 'plan', 'openspec');
    archive(repo, 'dev-6-main');
    commit(repo, 'archive', 'openspec');
    const wt = changeWorktree();
    archive(wt);
    commit(wt, 'archive', 'openspec');
    await start();
    const client = await host.client();
    await client.watch(repo);
    expect(await becomes(client, 0, repo, 'unpushed', FIRST_MS)).toEqual(settled(repo, 'unpushed', 'dev-6-main'));
    for (const cwd of [repo, wt]) {
      const from = client.mark();
      write(join(cwd, 'openspec', 'specs', 'new', 'spec.md'), '# New\n');
      await becomes(client, from, cwd, 'uncommitted');
      await sleep(300);
      const seen = shim.lockless('status', cwd).length;
      git(cwd, 'add', '--', 'openspec/specs/new/spec.md');
      await recomputed(cwd, seen);
    }
  });

  it('leaves the main and the linked index untouched and computes nothing further from its own runs', async () => {
    git(repo, 'checkout', '-q', '-b', 'egor/dev-6-main');
    write(join(activeDir(repo, 'dev-6-main'), 'tasks.md'), '- [x] a\n');
    commit(repo, 'plan', 'openspec');
    archive(repo, 'dev-6-main');
    commit(repo, 'archive', 'openspec');
    const wt = pushedArchive();
    const later = new Date(Date.now() + 2000);
    utimesSync(join(archivedDir(repo, 'dev-6-main'), 'tasks.md'), later, later);
    utimesSync(join(archivedDir(wt), 'tasks.md'), later, later);
    const indexes = [repo, wt].map((cwd) => git(cwd, 'rev-parse', '--path-format=absolute', '--git-path', 'index'));
    const snapshot = (): { mtime: number; hash: string }[] =>
      indexes.map((index) => ({ mtime: statSync(index).mtimeMs, hash: createHash('sha256').update(readFileSync(index)).digest('hex') }));
    const before = snapshot();
    await start();
    const client = await host.client();
    await client.watch(repo);
    await becomes(client, 0, repo, 'unpushed', FIRST_MS);
    expect(latest(client, wt)).toBe('archived');
    await sleep(300);
    const seen = [repo, wt].map((cwd) => shim.lockless('status', cwd).length);
    expect(seen.every((n) => n > 0)).toBe(true);
    await sleep(1500);
    expect([repo, wt].map((cwd) => shim.lockless('status', cwd).length)).toEqual(seen);
    expect(snapshot()).toEqual(before);
  });

  it('reports unpushed within 1 s of deleting a push ref kept only in packed-refs', async () => {
    const wt = pushedArchive();
    git(repo, 'pack-refs', '--all');
    expect(git(repo, 'for-each-ref', '--format=%(refname)', `refs/remotes/origin/${BRANCH}`)).toBe(`refs/remotes/origin/${BRANCH}`);
    await start();
    const client = await host.client();
    await client.watch(repo);
    await becomes(client, 0, wt, 'archived', FIRST_MS);
    const from = client.mark();
    git(repo, 'update-ref', '-d', `refs/remotes/origin/${BRANCH}`);
    await becomes(client, from, wt, 'unpushed');
  });

  it('sends nothing when a recomputation yields the same list', async () => {
    const wt = pushedArchive();
    await start();
    const client = await watched();
    await sleep(300);
    const seen = shim.lockless('status', wt).length;
    const from = client.mark();
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'more');
    await recomputed(wt, seen);
    await sleep(300);
    expect(typesSince(client, from)).not.toContain('changeStatus');
  });
});

describe('connections', () => {
  it('serves a second connection from memory after repoState and before done', async () => {
    const wt = changeWorktree();
    await start();
    const first = await watched();
    const kept = first.messages.filter((m) => m.t === 'changeStatus').at(-1);
    expect(kept).toMatchObject({ openspec: true });
    const second = await host.client();
    const from = second.mark();
    await second.watch(repo);
    const types = typesSince(second, from);
    expect(types[0]).toBe('repoState');
    expect(types.at(-1)).toBe('done');
    expect(types).toContain('changeStatus');
    expect(await statuses(second, from)).toEqual(kept);
    expect(entry((await statuses(second, from)).changes, wt)?.state).toBe('active');
  });
});

describe('openspec flag', () => {
  const KINDS: readonly (readonly [string, (path: string) => string])[] = [
    ['on a branch', (path) => addWorktree(repo, path, 'egor/dev-7-new')],
    ['detached', (path) => detachedWorktree(path)],
    ['on egor/DEV-3-Baz', (path) => addWorktree(repo, path, 'egor/DEV-3-Baz')],
  ];

  const first = async (): Promise<EventOf<'changeStatus'>> => {
    await start();
    const client = await host.client();
    await client.watch(repo);
    return statuses(client, 0);
  };

  it('is true for a repo with openspec/ and no change', async () => {
    expect(await first()).toEqual({ t: 'changeStatus', repo, changes: [], openspec: true });
  });

  it('is false for a repo without openspec/', async () => {
    makePlainRepo();
    expect(await first()).toEqual({ t: 'changeStatus', repo, changes: [], openspec: false });
  });

  it.each(KINDS.slice(1))('counts the only worktree with openspec/ when it is %s, listing no entry for it', async (_name, make) => {
    makePlainRepo();
    const wt = make(join(host.dir, 'wt-kind'));
    mkdirSync(join(wt, 'openspec', 'changes', 'DEV-3-Baz'), { recursive: true });
    expect(await first()).toEqual({ t: 'changeStatus', repo, changes: [], openspec: true });
  });

  it("does not count a bare repository's openspec/", async () => {
    makePlainRepo();
    const bare = join(host.dir, 'plain.git');
    git(host.dir, 'clone', '-q', '--bare', repo, bare);
    mkdirSync(join(bare, 'openspec'));
    repo = realpathSync(bare);
    addWorktree(repo, join(host.dir, 'wt-bare'), 'egor/dev-8-b');
    expect(await first()).toEqual({ t: 'changeStatus', repo, changes: [], openspec: false });
  });

  it.each(KINDS)('follows openspec/ created and removed within 1 s in a worktree %s', async (_name, make) => {
    makePlainRepo();
    const wt = make(join(host.dir, 'wt-kind'));
    await start();
    const client = await watched();
    expect(client.messages.filter((m) => m.t === 'changeStatus').at(-1)).toMatchObject({ openspec: false });
    let from = client.mark();
    mkdirSync(join(wt, 'openspec'));
    expect(await flagged(client, from, true, BUDGET_MS)).toEqual({ t: 'changeStatus', repo, changes: [], openspec: true });
    from = client.mark();
    rmSync(join(wt, 'openspec'), { recursive: true });
    expect(await flagged(client, from, false, BUDGET_MS)).toEqual({ t: 'changeStatus', repo, changes: [], openspec: false });
  });

  it('stays true, sending nothing, when one of two worktrees with openspec/ loses it', async () => {
    const wt = addWorktree(repo, join(host.dir, 'wt-second'), 'egor/dev-7-new');
    await start();
    const client = await watched();
    const from = client.mark();
    rmSync(join(wt, 'openspec'), { recursive: true });
    await sleep(BUDGET_MS + 500);
    expect(typesSince(client, from)).not.toContain('changeStatus');
    rmSync(join(repo, 'openspec'), { recursive: true });
    await flagged(client, from, false, BUDGET_MS);
    await sleep(300);
    expect(client.messages.slice(from).filter((m) => m.t === 'changeStatus')).toEqual([
      { t: 'changeStatus', repo, changes: [], openspec: false },
    ]);
  });

  it('gives a second watcher the kept flag after repoState and before done', async () => {
    makePlainRepo();
    const wt = detachedWorktree(join(host.dir, 'wt-detached'));
    mkdirSync(join(wt, 'openspec'));
    await start();
    await watched();
    const second = await host.client();
    const from = second.mark();
    await second.watch(repo);
    const types = typesSince(second, from);
    expect(types[0]).toBe('repoState');
    expect(types.at(-1)).toBe('done');
    expect(types).toContain('changeStatus');
    expect(await statuses(second, from)).toEqual({ t: 'changeStatus', repo, changes: [], openspec: true });
  });
});

describe('bounds and failures', () => {
  it('runs at most 4 computations while git hangs, kills each git after 5 s, and delays neither repoState nor done', async () => {
    for (let i = 0; i < 40; i++) {
      const id = `dev-${String(100 + i)}-x`;
      const wt = addWorktree(repo, join(host.dir, `wt-${id}`), `egor/${id}`);
      mkdirSync(archivedDir(wt, id), { recursive: true });
    }
    shim.behave('hang', repo);
    await start();
    const client = await host.client();
    const asked = Date.now();
    const from = client.mark();
    await client.watch(repo);
    expect(Date.now() - asked).toBeLessThan(1000);
    expect(typesSince(client, from)).toEqual(expect.arrayContaining(['repoState', 'done']));
    await waitUntil(() => shim.running().length >= 4, '4 hung git runs');
    const [first] = shim.hung();
    if (first === undefined) throw new Error('no hung git run');
    let most = 0;
    await waitUntil(
      () => {
        most = Math.max(most, shim.running().length);
        return !shim.running().includes(first.pid);
      },
      'the first hung git to be killed',
      15_000,
    );
    const lived = Date.now() - first.startedAt;
    expect(most).toBeLessThanOrEqual(4);
    // The shim starts after the daemon's 5 s clock; a loaded runner delays it by up to about 1 s.
    expect(lived).toBeGreaterThanOrEqual(4000);
    expect(lived).toBeLessThanOrEqual(7500);
    await sleep(500);
    expect(shim.running().length).toBeLessThanOrEqual(4);
  });

  it('keeps the state through a failed computation, sending neither changeStatus nor error, and gives it to a later watcher', async () => {
    const wt = pushedArchive();
    await start();
    const client = await watched();
    expect(latest(client, wt)).toBe('archived');
    shim.behave('fail');
    const seen = shim.lockless('status', wt).length;
    const from = client.mark();
    appendFileSync(join(archivedDir(wt), 'tasks.md'), '- [x] late\n');
    await recomputed(wt, seen);
    await sleep(500);
    expect(typesSince(client, from)).not.toContain('changeStatus');
    expect(typesSince(client, from)).not.toContain('error');
    const later = await host.client();
    const at = later.mark();
    await later.watch(repo);
    const kept = await statuses(later, at);
    expect(entry(kept.changes, wt)?.state).toBe('archived');
    expect(kept.openspec).toBe(true);
  });

  it.skipIf(process.getuid?.() === 0)('logs a watch it cannot install and keeps the others working', async () => {
    const blocked = changeWorktree();
    const other = changeWorktree('egor/dev-2-bar', 'dev-2-bar', '- [ ] a\n');
    chmodSync(activeDir(blocked), 0o300);
    try {
      await start();
      const client = await host.client();
      await client.watch(repo);
      const m = await statuses(client, 0, (cs) => entry(cs, blocked) !== undefined && entry(cs, other) !== undefined);
      expect(entry(m.changes, blocked)?.tasks).toEqual({ done: 7, total: 9 });
      await waitUntil(() => daemon.stderr.includes(activeDir(blocked)), 'the failed watch to be logged');
      const from = client.mark();
      writeFileSync(join(activeDir(other, 'dev-2-bar'), 'tasks.md'), '- [x] a\n');
      await statuses(client, from, (cs) => entry(cs, other)?.tasks?.done === 1, BUDGET_MS);
      expect(typesSince(client, 0)).not.toContain('error');
    } finally {
      chmodSync(activeDir(blocked), 0o755);
    }
  });
});
