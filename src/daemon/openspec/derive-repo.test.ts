import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { git } from '../../../test/support/daemon-host.js';
import type { ChangeStatus, Worktree } from '../../protocol/index.js';
import { createDerive, type Derived } from './derive.js';
import { runBounded, type RunOptions, type Runner } from './run.js';

const SPEC = 'openspec/specs/web/spec.md';
const CHANGES = 'openspec/changes';
const ARCHIVE = `${CHANGES}/archive`;
const DATE = '2026-12-30';

interface Call {
  args: readonly string[];
  options: RunOptions;
}

let root: string;
/** The main worktree of a repo whose `main` is pushed to the bare `origin`, with `origin/HEAD` naming it. */
let repo: string;
let calls: Call[];

const run: Runner = (command, args, options) => {
  calls.push({ args, options });
  return runBounded(command, args, options);
};

const write = (path: string, content = ''): void => {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), content);
};

const commit = (message = 'more'): void => {
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', message);
};

/** Commits what `make` writes on `main` and pushes it to `origin`, so it is in every later branch's base commit. */
const inBase = (make: () => void): void => {
  make();
  commit('base');
  git(repo, 'push', '-q', 'origin', 'main');
};

const bareRemote = (name: string): void => {
  const bare = join(root, `${name}.git`);
  git(root, 'init', '-q', '--bare', '-b', 'main', bare);
  git(repo, 'remote', 'add', name, bare);
};

const checkout = (branch: string, ...more: string[]): void => {
  git(repo, 'checkout', '-q', '-b', branch, ...more);
};

const active = (id: string, tasks = '- [ ] a\n'): void => {
  write(`${CHANGES}/${id}/tasks.md`, tasks);
};

const archived = (id: string, date = DATE): void => {
  write(`${ARCHIVE}/${date}-${id}/tasks.md`, '- [x] a\n');
};

/** What `openspec archive` does: moves the active folder under the archive and merges into the specs. */
const archive = (id: string, date = DATE): void => {
  mkdirSync(join(repo, ARCHIVE), { recursive: true });
  renameSync(join(repo, CHANGES, id), join(repo, ARCHIVE, `${date}-${id}`));
  appendFileSync(join(repo, SPEC), `\n## ${id}\n`);
};

const worktree = (branch: string | null): Worktree => ({
  path: repo,
  head: null,
  branch,
  detached: branch === null,
  locked: false,
  prunable: false,
  bare: false,
  main: true,
});

const derived = async (branch: string | null): Promise<Extract<Derived, { ok: true }>> => {
  const result = await createDerive(run)(worktree(branch), new AbortController().signal);
  if (!result.ok) throw new Error(`derive failed: ${result.error}`);
  return result;
};

const changeOf = async (branch: string | null): Promise<ChangeStatus | null> => (await derived(branch)).change;

const stateOf = async (branch: string): Promise<ChangeStatus['state'] | null> => (await changeOf(branch))?.state ?? null;

const callsOf = (subcommand: string): Call[] => calls.filter((c) => c.args.includes(subcommand));

beforeEach(() => {
  vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null');
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
  root = realpathSync(mkdtempSync(join(tmpdir(), 'wtd-derive-repo-')));
  repo = join(root, 'repo');
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  write(SPEC, '# Web\n');
  commit('specs');
  bareRemote('origin');
  git(repo, 'push', '-q', 'origin', 'main');
  git(repo, 'remote', 'set-head', 'origin', 'main');
  calls = [];
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe('the push ref of an archived change', () => {
  const ID = 'dev-1-foo';
  const BRANCH = `egor/${ID}`;

  /** Commits change `ID`, archived, on `BRANCH`. */
  const archivedBranch = (...more: string[]): void => {
    checkout(BRANCH, ...more);
    active(ID);
    commit('plan');
    archive(ID);
    commit('archive');
  };

  const editArchive = (): void => {
    appendFileSync(join(repo, ARCHIVE, `${DATE}-${ID}`, 'tasks.md'), '- [x] late\n');
    commit('late');
  };

  it("is the one other remote's remote-tracking branch for a branch with nothing configured", async () => {
    bareRemote('fork');
    archivedBranch();
    expect(await stateOf(BRANCH)).toBe('unpushed');
    git(repo, 'push', '-q', 'fork', BRANCH);
    expect(await stateOf(BRANCH)).toBe('archived');
    editArchive();
    expect(await stateOf(BRANCH)).toBe('unpushed');
  });

  it("is origin's remote-tracking branch for a branch with nothing configured pushed to origin", async () => {
    archivedBranch();
    git(repo, 'push', '-q', 'origin', BRANCH);
    expect(await stateOf(BRANCH)).toBe('archived');
    editArchive();
    expect(await stateOf(BRANCH)).toBe('unpushed');
  });

  it("is origin's remote-tracking branch of its own name for a branch tracking origin/main", async () => {
    archivedBranch('--track', 'origin/main');
    git(repo, 'push', '-q', 'origin', BRANCH);
    expect(await stateOf(BRANCH)).toBe('archived');
    editArchive();
    expect(await stateOf(BRANCH)).toBe('unpushed');
  });

  it('is none for a branch tracking origin/main that was never pushed', async () => {
    archivedBranch('--track', 'origin/main');
    expect(await stateOf(BRANCH)).toBe('unpushed');
  });

  it("is origin's when origin and another remote have the remote-tracking branch", async () => {
    bareRemote('fork');
    archivedBranch();
    git(repo, 'push', '-q', 'origin', BRANCH);
    editArchive();
    git(repo, 'push', '-q', 'fork', BRANCH);
    expect(await stateOf(BRANCH)).toBe('unpushed');
  });

  it('reads the refs and the configuration once more only when git resolves no push ref', async () => {
    archivedBranch();
    git(repo, 'push', '-q', '-u', 'origin', BRANCH);
    expect(await stateOf(BRANCH)).toBe('archived');
    expect(callsOf('for-each-ref')).toHaveLength(1);
    expect(callsOf('config')).toEqual([]);
  });
});

describe('the change a branch adds', () => {
  const BRANCH = 'anismiles/cli-format-box';
  const ADDED = 'cli-box-table';

  /** Puts an active and an archived change of other ids in the base commit. */
  const otherChangesInBase = (): void => {
    inBase(() => {
      active('other-active');
      archived('old-one', '2026-11-01');
    });
  };

  it('is the one active folder that is not in the base commit, uncommitted, with its task counts', async () => {
    otherChangesInBase();
    checkout(BRANCH);
    active(ADDED, '- [x] a\n- [ ] b\n- [ ] c\n');
    expect(await changeOf(BRANCH)).toEqual({ worktree: repo, id: ADDED, state: 'active', tasks: { done: 1, total: 3 } });
  });

  it('is the one archived folder that is not in the base commit, with the state of that change', async () => {
    otherChangesInBase();
    checkout(BRANCH);
    archived(ADDED);
    commit('archive');
    expect(await changeOf(BRANCH)).toEqual({ worktree: repo, id: ADDED, state: 'unpushed', tasks: null });
    bareRemote('fork');
    git(repo, 'push', '-q', 'fork', BRANCH);
    expect(await stateOf(BRANCH)).toBe('archived');
  });

  it('is watched like a named change', async () => {
    checkout(BRANCH);
    active(ADDED);
    expect((await derived(BRANCH)).targets).toContainEqual({ path: join(repo, CHANGES, ADDED), recursive: false });
  });

  it('is none when the branch adds two ids', async () => {
    checkout(BRANCH);
    active('one');
    active('two');
    expect(await changeOf(BRANCH)).toBeNull();
  });

  it('is none when every change folder is a directory in the base commit', async () => {
    otherChangesInBase();
    checkout(BRANCH);
    write('src/x.ts', 'export {};\n');
    commit('code');
    expect(await changeOf(BRANCH)).toBeNull();
  });

  it.each([
    [
      'a file',
      (): void => {
        write(`${CHANGES}/${ADDED}`, 'not a folder\n');
      },
    ],
    [
      'a symbolic link',
      (): void => {
        mkdirSync(join(repo, CHANGES), { recursive: true });
        symlinkSync('../specs', join(repo, CHANGES, ADDED));
      },
    ],
  ])('counts a folder as added where the base commit holds %s', async (_name, make) => {
    inBase(make);
    checkout(BRANCH);
    rmSync(join(repo, CHANGES, ADDED));
    active(ADDED);
    expect(await changeOf(BRANCH)).toMatchObject({ id: ADDED, state: 'active' });
  });

  it('ignores a folder whose name is no valid id', async () => {
    checkout(BRANCH);
    active('Bad_Name');
    expect(await changeOf(BRANCH)).toBeNull();
    active(ADDED);
    expect(await changeOf(BRANCH)).toMatchObject({ id: ADDED });
  });

  it('ignores the archive folder itself and its undated folders', async () => {
    checkout(BRANCH);
    write(`${ARCHIVE}/notes/readme.md`, '# Notes\n');
    expect(await changeOf(BRANCH)).toBeNull();
    active(ADDED);
    expect(await changeOf(BRANCH)).toMatchObject({ id: ADDED });
  });

  it('is none for a branch named archive whose archived changes are in the base commit', async () => {
    otherChangesInBase();
    checkout('egor/archive');
    expect(await changeOf('egor/archive')).toBeNull();
  });

  it("is none without origin's default branch", async () => {
    git(repo, 'remote', 'set-head', 'origin', '-d');
    checkout(BRANCH);
    active(ADDED);
    expect(await changeOf(BRANCH)).toBeNull();
  });

  it("is none when HEAD shares no commit with origin's default branch", async () => {
    git(repo, 'checkout', '-q', '--orphan', BRANCH);
    active(ADDED);
    commit('unrelated');
    expect(await changeOf(BRANCH)).toBeNull();
  });

  it('runs no git when the worktree has no change folder', async () => {
    checkout(BRANCH);
    expect(await derived(BRANCH)).toMatchObject({ change: null, openspec: true });
    active('Bad_Name');
    expect(await changeOf(BRANCH)).toBeNull();
    expect(calls).toEqual([]);
  });

  it("loses to the branch's named change", async () => {
    checkout('egor/dev-1-foo');
    active('dev-1-foo');
    active('other');
    expect(await changeOf('egor/dev-1-foo')).toMatchObject({ id: 'dev-1-foo', state: 'active' });
  });

  it('is found on a branch whose name gives no valid id', async () => {
    otherChangesInBase();
    checkout('egor/DEV-3-Baz');
    active('fix-baz');
    expect(await changeOf('egor/DEV-3-Baz')).toMatchObject({ id: 'fix-baz', state: 'active' });
  });

  it('is in conflict when it has both its active and an archived folder', async () => {
    checkout(BRANCH);
    active(ADDED);
    archived(ADDED);
    expect(await changeOf(BRANCH)).toEqual({ worktree: repo, id: ADDED, state: 'conflict', tasks: null });
  });

  it('takes its state from its newest archive', async () => {
    checkout(BRANCH);
    archived(ADDED, '2026-11-01');
    archived(ADDED, '2026-12-16');
    commit('archive');
    git(repo, 'push', '-q', '-u', 'origin', BRANCH);
    appendFileSync(join(repo, ARCHIVE, `2026-11-01-${ADDED}`, 'tasks.md'), '- [x] edited\n');
    expect(await changeOf(BRANCH)).toEqual({ worktree: repo, id: ADDED, state: 'archived', tasks: null });
    appendFileSync(join(repo, ARCHIVE, `2026-12-16-${ADDED}`, 'tasks.md'), '- [x] edited\n');
    expect(await stateOf(BRANCH)).toBe('uncommitted');
  });

  it('is none for a detached worktree, without git', async () => {
    checkout(BRANCH);
    active(ADDED);
    expect(await derived(null)).toMatchObject({ change: null, openspec: true });
    expect(calls).toEqual([]);
  });

  it('is found past a base commit whose change folders take about 90 KiB to list', async () => {
    inBase(() => {
      for (let i = 0; i < 340; i++) archived(`c${String(i).padStart(4, '0')}-${'x'.repeat(183)}`, '2026-01-01');
    });
    checkout(BRANCH);
    active(ADDED);
    expect(await changeOf(BRANCH)).toMatchObject({ id: ADDED });
  });
});

describe('watch targets of a worktree with openspec/ and no change', () => {
  it.each(['anismiles/cli-format-box', 'egor/DEV-3-Baz'])('on %s are the flat openspec directories and its git dir', async (branch) => {
    inBase(() => {
      active('other-active');
      archived('old-one', '2026-11-01');
    });
    checkout(branch);
    const { change, targets } = await derived(branch);
    expect(change).toBeNull();
    expect(targets).toEqual(
      expect.arrayContaining([
        { path: join(repo, 'openspec'), recursive: false },
        { path: join(repo, CHANGES), recursive: false },
        { path: join(repo, ARCHIVE), recursive: false },
        { path: join(repo, '.git'), recursive: false },
      ]),
    );
  });
});
