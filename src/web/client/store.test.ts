import { describe, expect, it } from 'vitest';
import type { ChangeStatus, ClaudeSession, HostEntry, Layout, PrStatus, Preset, Terminal, Worktree } from '../../protocol/index.js';
import { HubStore, repoKey } from './store.js';

const REPO = '/r/app';
const WT = '/r/app.worktrees/feat';

const worktree = (path: string): Worktree => ({
  path,
  head: null,
  branch: 'b',
  detached: false,
  locked: false,
  prunable: false,
  bare: false,
  main: path === REPO,
});

const terminal = (termId: number, path = WT): Terminal => ({
  termId,
  worktree: path,
  preset: 'shell',
  cols: 80,
  rows: 24,
  exit: null,
  unseen: false,
  state: 'idle',
});

const layout: Layout = { tabs: [{ id: 't1', root: { term: 1 } }], active: 0 };

const watched = (): HubStore => {
  const store = new HubStore();
  store.apply(0, {
    t: 'repoState',
    repo: REPO,
    origin: null,
    worktrees: [worktree(REPO), worktree(WT)],
    terminals: [terminal(1)],
    checked: [],
    layouts: [{ worktree: WT, layout }],
  });
  return store;
};

describe('HubStore', () => {
  it('keeps the repo state of a watch', () => {
    const state = watched().repo(0, REPO);
    expect(state?.worktrees.map((w) => w.path)).toEqual([REPO, WT]);
    expect(state?.layouts.get(WT)).toEqual(layout);
    expect(state?.error).toBeNull();
  });

  it('adds a created terminal to the repo of its worktree once', () => {
    const store = watched();
    store.apply(0, { t: 'termCreated', req: null, term: terminal(2) });
    store.apply(0, { t: 'termCreated', req: 7, term: terminal(2) });
    expect(store.terminalIds(0, REPO)).toEqual([1, 2]);
  });

  it('records an exit and drops a closed terminal', () => {
    const store = watched();
    store.apply(0, { t: 'termExited', termId: 1, code: 3, signal: null, oom: false });
    expect(store.repo(0, REPO)?.terminals[0]?.exit).toEqual({ code: 3, signal: null, oom: false });
    store.apply(0, { t: 'termClosed', termId: 1 });
    expect(store.terminalIds(0, REPO)).toEqual([]);
  });

  it('records an out-of-memory exit', () => {
    const store = watched();
    store.apply(0, { t: 'termExited', termId: 1, code: 0, signal: 'SIGKILL', oom: true });
    expect(store.repo(0, REPO)?.terminals[0]?.exit).toEqual({ code: 0, signal: 'SIGKILL', oom: true });
  });

  it('follows worktree, checked and layout changes', () => {
    const store = watched();
    store.apply(0, { t: 'worktreesChanged', repo: REPO, worktrees: [worktree(REPO)] });
    expect(store.repo(0, REPO)?.worktrees.map((w) => w.path)).toEqual([REPO]);
    store.apply(0, { t: 'checkedChanged', worktree: REPO, checked: true });
    store.apply(0, { t: 'checkedChanged', worktree: REPO, checked: true });
    expect(store.repo(0, REPO)?.checked).toEqual([REPO]);
    store.apply(0, { t: 'checkedChanged', worktree: REPO, checked: false });
    expect(store.repo(0, REPO)?.checked).toEqual([]);
    const next: Layout = { tabs: [], active: 0 };
    store.apply(0, { t: 'layoutChanged', worktree: WT, layout: next });
    expect(store.repo(0, REPO)?.layouts.get(WT)).toEqual(next);
  });

  it('finds the repo of a vanished worktree through its terminals', () => {
    const store = watched();
    store.apply(0, { t: 'worktreesChanged', repo: REPO, worktrees: [worktree(REPO)] });
    expect(store.repoOf(0, WT)).toBe(REPO);
    expect(store.repoOf(0, '/elsewhere')).toBeNull();
    expect(store.repoOf(1, WT)).toBeNull();
  });

  it('keeps a watch error until the next repo state', () => {
    const store = new HubStore();
    store.repoError(0, '/plain', { code: 'not-a-repo', message: 'no' });
    expect(store.repo(0, '/plain')?.error).toEqual({ code: 'not-a-repo', message: 'no' });
    store.apply(0, { t: 'repoState', repo: '/plain', origin: null, worktrees: [], terminals: [], checked: [], layouts: [] });
    expect(store.repo(0, '/plain')?.error).toBeNull();
  });

  it('applies activity to the terminal', () => {
    const store = watched();
    store.apply(0, { t: 'activity', termId: 1, unseen: true, state: 'input' });
    expect(store.repo(0, REPO)?.terminals[0]).toEqual({ ...terminal(1), unseen: true, state: 'input' });
    store.apply(0, { t: 'activity', termId: 1, unseen: false, state: 'working' });
    expect(store.repo(0, REPO)?.terminals[0]).toEqual({ ...terminal(1), unseen: false, state: 'working' });
  });

  it('shows a local layout at once and reverts to the one reported by repoState', () => {
    const store = watched();
    const local: Layout = { tabs: [{ id: 't1', root: { split: 'right', ratio: 0.5, a: { term: 1 }, b: { term: 2 } } }], active: 0 };
    store.writeLayout(0, WT, local);
    expect(store.repo(0, REPO)?.layouts.get(WT)).toEqual(local);
    store.layoutWritten(0, WT);
    expect(store.repo(0, REPO)?.layouts.get(WT)).toEqual(layout);
  });

  it('reverts to the layout last reported by layoutChanged', () => {
    const store = watched();
    const reported: Layout = { tabs: [{ id: 't2', root: { term: 2 } }], active: 0 };
    store.apply(0, { t: 'layoutChanged', worktree: WT, layout: reported });
    store.writeLayout(0, WT, layout);
    store.writeLayout(0, WT, { tabs: [], active: 0 });
    store.layoutWritten(0, WT);
    store.layoutWritten(0, WT);
    expect(store.repo(0, REPO)?.layouts.get(WT)).toEqual(reported);
  });

  it('removes a local layout when the daemon reported none', () => {
    const store = watched();
    store.writeLayout(0, REPO, layout);
    store.layoutWritten(0, REPO);
    expect(store.repo(0, REPO)?.layouts.has(REPO)).toBe(false);
    expect(store.repo(0, REPO)?.layouts.get(WT)).toEqual(layout);
  });

  it('forgets a reported layout that a later repoState no longer lists', () => {
    const store = watched();
    store.apply(0, {
      t: 'repoState',
      repo: REPO,
      origin: null,
      worktrees: [worktree(REPO), worktree(WT)],
      terminals: [terminal(1)],
      checked: [],
      layouts: [],
    });
    store.writeLayout(0, WT, layout);
    store.layoutWritten(0, WT);
    expect(store.repo(0, REPO)?.layouts.has(WT)).toBe(false);
  });

  it('keeps its newest layout while echoes of its earlier writes arrive', () => {
    const store = watched();
    const first: Layout = { tabs: [{ id: 't1', root: { term: 1 } }], active: 0 };
    const second: Layout = {
      tabs: [
        { id: 't1', root: { term: 1 } },
        { id: 't2', root: { term: 2 } },
      ],
      active: 1,
    };
    store.writeLayout(0, WT, first);
    store.writeLayout(0, WT, second);
    store.apply(0, { t: 'layoutChanged', worktree: WT, layout: first });
    expect(store.repo(0, REPO)?.layouts.get(WT)).toEqual(second);
    store.layoutWritten(0, WT);
    expect(store.repo(0, REPO)?.layouts.get(WT)).toEqual(second);
    store.apply(0, { t: 'layoutChanged', worktree: WT, layout: second });
    store.layoutWritten(0, WT);
    expect(store.repo(0, REPO)?.layouts.get(WT)).toEqual(second);
  });

  it('shows a layout another page stored meanwhile once its own writes are answered', () => {
    const store = watched();
    const ours: Layout = { tabs: [{ id: 't1', root: { term: 1 } }], active: 0 };
    const theirs: Layout = { tabs: [{ id: 't9', root: { term: 9 } }], active: 0 };
    store.writeLayout(0, WT, ours);
    store.apply(0, { t: 'layoutChanged', worktree: WT, layout: ours });
    store.apply(0, { t: 'layoutChanged', worktree: WT, layout: theirs });
    expect(store.repo(0, REPO)?.layouts.get(WT)).toEqual(ours);
    store.layoutWritten(0, WT);
    expect(store.repo(0, REPO)?.layouts.get(WT)).toEqual(theirs);
    const next: Layout = { tabs: [], active: 0 };
    store.apply(0, { t: 'layoutChanged', worktree: WT, layout: next });
    expect(store.repo(0, REPO)?.layouts.get(WT)).toEqual(next);
  });

  it('forgets writes under way when the host is cleared', () => {
    const store = watched();
    store.writeLayout(0, WT, { tabs: [], active: 0 });
    store.clearHost(0);
    store.apply(0, {
      t: 'repoState',
      repo: REPO,
      origin: null,
      worktrees: [worktree(REPO), worktree(WT)],
      terminals: [terminal(1)],
      checked: [],
      layouts: [],
    });
    store.apply(0, { t: 'layoutChanged', worktree: WT, layout });
    expect(store.repo(0, REPO)?.layouts.get(WT)).toEqual(layout);
  });

  it('keeps the session’s presets until the session closes', () => {
    const store = new HubStore();
    expect(store.presets.value).toBeNull();
    const presets: Preset[] = [
      { name: 'shell', command: null },
      { name: 'claude', command: 'claude' },
    ];
    store.setPresets(presets);
    expect(store.presets.value).toEqual(presets);
    store.apply(0, { t: 'repoState', repo: REPO, origin: null, worktrees: [], terminals: [], checked: [], layouts: [] });
    expect(store.presets.value).toEqual(presets);
    store.sessionClosed();
    expect(store.presets.value).toBeNull();
  });

  it('keeps the editor command the hub last sent until the session closes', () => {
    const store = new HubStore();
    expect(store.editor.value).toBeNull();
    store.setEditor('kate');
    store.setEditor('code {path}');
    expect(store.editor.value).toBe('code {path}');
    store.apply(0, { t: 'repoState', repo: REPO, origin: null, worktrees: [], terminals: [], checked: [], layouts: [] });
    expect(store.editor.value).toBe('code {path}');
    store.sessionClosed();
    expect(store.editor.value).toBeNull();
  });

  it('holds an empty tab order until the hub sends one, then the last one it sent, across a session close', () => {
    const store = new HubStore();
    expect(store.tabOrder.value).toEqual([]);
    store.setTabOrder(['origin:o/b', 'origin:o/a']);
    store.setTabOrder(['origin:o/a']);
    expect(store.tabOrder.value).toEqual(['origin:o/a']);
    store.apply(0, { t: 'repoState', repo: REPO, origin: null, worktrees: [], terminals: [], checked: [], layouts: [] });
    store.sessionClosed();
    expect(store.tabOrder.value).toEqual(['origin:o/a']);
    store.setTabOrder([]);
    expect(store.tabOrder.value).toEqual([]);
  });

  it('forgets only the repos of a cleared host', () => {
    const store = watched();
    store.apply(1, { t: 'repoState', repo: REPO, origin: null, worktrees: [], terminals: [], checked: [], layouts: [] });
    store.clearHost(0);
    expect(store.repo(0, REPO)).toBeNull();
    expect(store.repo(1, REPO)).not.toBeNull();
  });

  it('tells whether a repo has a terminal whose process runs', () => {
    const store = watched();
    expect(store.hasRunning(0, REPO)).toBe(true);
    store.apply(0, { t: 'termExited', termId: 1, code: 0, signal: null, oom: false });
    expect(store.hasRunning(0, REPO)).toBe(false);
    expect(store.hasRunning(0, '/r/other')).toBe(false);
  });

  it('lists the running terminals of a host with their worktree labels', () => {
    const store = new HubStore();
    const gone = '/r/app.worktrees/gone';
    const terminals = [terminal(1), { ...terminal(2, REPO), preset: 'claude' }, terminal(3, gone)];
    store.apply(0, {
      t: 'repoState',
      repo: REPO,
      origin: null,
      worktrees: [worktree(REPO), worktree(WT)],
      terminals,
      checked: [],
      layouts: [],
    });
    store.apply(0, { t: 'termExited', termId: 1, code: 0, signal: null, oom: false });
    expect(store.running(0)).toEqual([
      { worktree: 'b', preset: 'claude' },
      { worktree: 'gone', preset: 'shell' },
    ]);
    expect(store.running(1)).toEqual([]);
  });

  it('keeps repos per host until told otherwise, and forgets them with the host', () => {
    const store = watched();
    store.keep(0, REPO, true);
    store.keep(0, REPO, true);
    store.keep(1, '/x', true);
    expect(store.kept.value.get(0)).toEqual([REPO]);
    store.keep(0, REPO, false);
    expect(store.kept.value.get(0)).toEqual([]);
    store.keep(0, REPO, true);
    store.clearHost(0);
    expect(store.kept.value.has(0)).toBe(false);
    expect(store.kept.value.get(1)).toEqual(['/x']);
  });

  it('drops one repo’s state and stops keeping it', () => {
    const store = watched();
    store.apply(0, { t: 'repoState', repo: '/r/b', origin: null, worktrees: [], terminals: [], checked: [], layouts: [] });
    store.keep(0, REPO, true);
    store.dropRepo(0, REPO);
    expect(store.repo(0, REPO)).toBeNull();
    expect(store.repo(0, '/r/b')).not.toBeNull();
    expect(store.kept.value.get(0)).toEqual([]);
  });
});

describe('HubStore pull request statuses', () => {
  const PR: PrStatus = {
    branch: 'b',
    number: 12,
    url: 'https://github.com/acme/app/pull/12',
    state: 'open',
    checks: 'failing',
    conflicts: false,
    review: null,
  };
  const prStatus = (prs: PrStatus[], repo = REPO) => ({ t: 'prStatus', repo, prs }) as const;

  it('has none before a prStatus', () => {
    expect(watched().repo(0, REPO)?.prs).toEqual([]);
  });

  it('keeps the latest prStatus of a repo', () => {
    const store = watched();
    store.apply(0, prStatus([PR]));
    expect(store.repo(0, REPO)?.prs).toEqual([PR]);
    store.apply(0, prStatus([{ ...PR, state: 'merged' }]));
    expect(store.repo(0, REPO)?.prs).toEqual([{ ...PR, state: 'merged' }]);
    store.apply(0, prStatus([]));
    expect(store.repo(0, REPO)?.prs).toEqual([]);
  });

  it('keeps statuses through worktree changes and resets them on repoState', () => {
    const store = watched();
    store.apply(0, prStatus([PR]));
    store.apply(0, { t: 'worktreesChanged', repo: REPO, worktrees: [worktree(REPO)] });
    expect(store.repo(0, REPO)?.prs).toEqual([PR]);
    store.apply(0, { t: 'repoState', repo: REPO, origin: null, worktrees: [worktree(REPO)], terminals: [], checked: [], layouts: [] });
    expect(store.repo(0, REPO)?.prs).toEqual([]);
  });

  it('keeps statuses per host', () => {
    const store = watched();
    store.apply(1, { t: 'repoState', repo: REPO, origin: null, worktrees: [], terminals: [], checked: [], layouts: [] });
    store.apply(1, prStatus([PR]));
    expect(store.repo(0, REPO)?.prs).toEqual([]);
    expect(store.repo(1, REPO)?.prs).toEqual([PR]);
  });

  it('ignores a prStatus for a repo it does not hold', () => {
    const store = watched();
    store.apply(0, prStatus([PR], '/r/other'));
    store.apply(1, prStatus([PR]));
    expect(store.repo(0, '/r/other')).toBeNull();
    expect(store.repo(1, REPO)).toBeNull();
  });

  it('forgets statuses with a dropped repo and ignores later ones for it', () => {
    const store = watched();
    store.apply(0, prStatus([PR]));
    store.dropRepo(0, REPO);
    store.apply(0, prStatus([PR]));
    expect(store.repo(0, REPO)).toBeNull();
  });

  it('forgets statuses with a cleared host and ignores later ones for it', () => {
    const store = watched();
    store.apply(0, prStatus([PR]));
    store.clearHost(0);
    store.apply(0, prStatus([PR]));
    expect(store.repo(0, REPO)).toBeNull();
  });
});

describe('HubStore change statuses', () => {
  const CHANGE: ChangeStatus = { worktree: WT, id: 'dev-1-foo', state: 'active', tasks: { done: 7, total: 9 } };
  const changeStatus = (changes: ChangeStatus[], repo = REPO, openspec = true) => ({ t: 'changeStatus', repo, changes, openspec }) as const;
  const repoState = (worktrees: Worktree[] = [worktree(REPO)]) => ({
    t: 'repoState' as const,
    repo: REPO,
    origin: null,
    worktrees,
    terminals: [],
    checked: [],
    layouts: [],
  });

  it('has none before a changeStatus', () => {
    expect(watched().repo(0, REPO)?.changes).toEqual([]);
  });

  it('keeps the latest changeStatus of a repo', () => {
    const store = watched();
    store.apply(0, changeStatus([CHANGE]));
    expect(store.repo(0, REPO)?.changes).toEqual([CHANGE]);
    store.apply(0, changeStatus([{ ...CHANGE, state: 'archived', tasks: null }]));
    expect(store.repo(0, REPO)?.changes).toEqual([{ ...CHANGE, state: 'archived', tasks: null }]);
    store.apply(0, changeStatus([]));
    expect(store.repo(0, REPO)?.changes).toEqual([]);
  });

  it('keeps statuses through worktree and pull request changes and resets them on repoState', () => {
    const store = watched();
    store.apply(0, changeStatus([CHANGE]));
    store.apply(0, { t: 'worktreesChanged', repo: REPO, worktrees: [worktree(REPO)] });
    store.apply(0, { t: 'prStatus', repo: REPO, prs: [] });
    expect(store.repo(0, REPO)?.changes).toEqual([CHANGE]);
    store.apply(0, { t: 'repoState', repo: REPO, origin: null, worktrees: [worktree(REPO)], terminals: [], checked: [], layouts: [] });
    expect(store.repo(0, REPO)?.changes).toEqual([]);
  });

  it('keeps pull request statuses through a changeStatus', () => {
    const store = watched();
    const pr: PrStatus = {
      branch: 'b',
      number: 1,
      url: 'https://github.com/acme/app/pull/1',
      state: 'open',
      checks: 'none',
      conflicts: false,
      review: null,
    };
    store.apply(0, { t: 'prStatus', repo: REPO, prs: [pr] });
    store.apply(0, changeStatus([CHANGE]));
    expect(store.repo(0, REPO)?.prs).toEqual([pr]);
  });

  it('keeps statuses per host', () => {
    const store = watched();
    store.apply(1, { t: 'repoState', repo: REPO, origin: null, worktrees: [], terminals: [], checked: [], layouts: [] });
    store.apply(1, changeStatus([CHANGE]));
    expect(store.repo(0, REPO)?.changes).toEqual([]);
    expect(store.repo(1, REPO)?.changes).toEqual([CHANGE]);
  });

  it('ignores a changeStatus for a repo it does not hold', () => {
    const store = watched();
    store.apply(0, changeStatus([CHANGE], '/r/other'));
    store.apply(1, changeStatus([CHANGE]));
    expect(store.repo(0, '/r/other')).toBeNull();
    expect(store.repo(1, REPO)).toBeNull();
  });

  it('forgets statuses with a dropped repo and ignores later ones for it', () => {
    const store = watched();
    store.apply(0, changeStatus([CHANGE]));
    store.dropRepo(0, REPO);
    store.apply(0, changeStatus([CHANGE]));
    expect(store.repo(0, REPO)).toBeNull();
  });

  it('forgets statuses with a cleared host and ignores later ones for it', () => {
    const store = watched();
    store.apply(0, changeStatus([CHANGE]));
    store.clearHost(0);
    store.apply(0, changeStatus([CHANGE]));
    expect(store.repo(0, REPO)).toBeNull();
  });

  describe('openspec', () => {
    it('is false before a changeStatus', () => {
      expect(watched().repo(0, REPO)?.openspec).toBe(false);
    });

    it('follows the latest changeStatus, also with no change listed', () => {
      const store = watched();
      store.apply(0, changeStatus([], REPO, true));
      expect(store.repo(0, REPO)?.openspec).toBe(true);
      store.apply(0, changeStatus([CHANGE], REPO, true));
      expect(store.repo(0, REPO)?.openspec).toBe(true);
      store.apply(0, changeStatus([], REPO, false));
      expect(store.repo(0, REPO)?.openspec).toBe(false);
    });

    it('is kept through worktree and pull request changes and reset to false by repoState', () => {
      const store = watched();
      store.apply(0, changeStatus([], REPO, true));
      store.apply(0, { t: 'worktreesChanged', repo: REPO, worktrees: [worktree(REPO)] });
      store.apply(0, { t: 'prStatus', repo: REPO, prs: [] });
      expect(store.repo(0, REPO)?.openspec).toBe(true);
      store.apply(0, repoState());
      expect(store.repo(0, REPO)?.openspec).toBe(false);
    });

    it('is kept per host and repo', () => {
      const store = watched();
      store.apply(1, repoState());
      store.apply(0, { ...repoState(), repo: '/r/other' });
      store.apply(1, changeStatus([], REPO, true));
      expect(store.repo(1, REPO)?.openspec).toBe(true);
      expect(store.repo(0, REPO)?.openspec).toBe(false);
      expect(store.repo(0, '/r/other')?.openspec).toBe(false);
    });

    it('is false again once a dropped repo is watched again', () => {
      const store = watched();
      store.apply(0, changeStatus([], REPO, true));
      store.dropRepo(0, REPO);
      store.apply(0, repoState());
      expect(store.repo(0, REPO)?.openspec).toBe(false);
    });

    it('is false again once a cleared host’s repo is watched again', () => {
      const store = watched();
      store.apply(0, changeStatus([], REPO, true));
      store.clearHost(0);
      store.apply(0, repoState());
      expect(store.repo(0, REPO)?.openspec).toBe(false);
    });
  });
});

describe('HubStore Claude sessions', () => {
  const SESSION: ClaudeSession = { worktree: WT, last: 1798369740000 };
  const claudeSessions = (sessions: ClaudeSession[], repo = REPO) => ({ t: 'claudeSessions', repo, sessions }) as const;
  const repoState = () => ({
    t: 'repoState' as const,
    repo: REPO,
    origin: null,
    worktrees: [worktree(REPO), worktree(WT)],
    terminals: [],
    checked: [],
    layouts: [],
  });

  it('has none before a claudeSessions', () => {
    expect(watched().repo(0, REPO)?.sessions).toEqual([]);
  });

  it('keeps the latest claudeSessions of a repo', () => {
    const store = watched();
    store.apply(0, claudeSessions([SESSION]));
    expect(store.repo(0, REPO)?.sessions).toEqual([SESSION]);
    store.apply(0, claudeSessions([{ ...SESSION, last: SESSION.last + 60_000 }]));
    expect(store.repo(0, REPO)?.sessions).toEqual([{ ...SESSION, last: SESSION.last + 60_000 }]);
    store.apply(0, claudeSessions([]));
    expect(store.repo(0, REPO)?.sessions).toEqual([]);
  });

  it('keeps sessions through worktree, terminal, pull request and change events and resets them on repoState', () => {
    const store = watched();
    store.apply(0, claudeSessions([SESSION]));
    store.apply(0, { t: 'worktreesChanged', repo: REPO, worktrees: [worktree(REPO), worktree(WT)] });
    store.apply(0, { t: 'prStatus', repo: REPO, prs: [] });
    store.apply(0, { t: 'changeStatus', repo: REPO, changes: [], openspec: false });
    store.apply(0, { t: 'termCreated', req: null, term: terminal(5) });
    expect(store.repo(0, REPO)?.sessions).toEqual([SESSION]);
    store.apply(0, repoState());
    expect(store.repo(0, REPO)?.sessions).toEqual([]);
  });

  it('keeps the other statuses through a claudeSessions', () => {
    const store = watched();
    const change: ChangeStatus = { worktree: WT, id: 'dev-1-foo', state: 'active', tasks: { done: 1, total: 2 } };
    store.apply(0, { t: 'changeStatus', repo: REPO, changes: [change], openspec: true });
    store.apply(0, claudeSessions([SESSION]));
    expect(store.repo(0, REPO)?.changes).toEqual([change]);
    expect(store.repo(0, REPO)?.openspec).toBe(true);
  });

  it('keeps sessions per host', () => {
    const store = watched();
    store.apply(1, repoState());
    store.apply(1, claudeSessions([SESSION]));
    expect(store.repo(0, REPO)?.sessions).toEqual([]);
    expect(store.repo(1, REPO)?.sessions).toEqual([SESSION]);
  });

  it('ignores a claudeSessions for a repo it does not hold', () => {
    const store = watched();
    store.apply(0, claudeSessions([SESSION], '/r/other'));
    store.apply(1, claudeSessions([SESSION]));
    expect(store.repo(0, '/r/other')).toBeNull();
    expect(store.repo(1, REPO)).toBeNull();
  });

  it('forgets sessions with a dropped repo or a cleared host', () => {
    const store = watched();
    store.apply(0, claudeSessions([SESSION]));
    store.dropRepo(0, REPO);
    store.apply(0, claudeSessions([SESSION]));
    expect(store.repo(0, REPO)).toBeNull();
    store.apply(0, repoState());
    expect(store.repo(0, REPO)?.sessions).toEqual([]);
    store.apply(0, claudeSessions([SESSION]));
    store.clearHost(0);
    store.apply(0, claudeSessions([SESSION]));
    expect(store.repo(0, REPO)).toBeNull();
  });
});

describe('HubStore origins', () => {
  const APP = 'github.com/acme/app';
  const SRV = '/srv/app';
  const stated = (store: HubStore, host: number, repo: string, origin: string | null): void => {
    store.apply(host, { t: 'repoState', repo, origin, worktrees: [], terminals: [], checked: [], layouts: [] });
  };

  it('knows no origin of a repo before its repoState', () => {
    expect(new HubStore().origins.value.has(repoKey(1, SRV))).toBe(false);
  });

  it('knows a repo’s origin from its latest repoState, a null one included', () => {
    const store = new HubStore();
    stated(store, 1, SRV, APP);
    expect(store.origins.value.get(repoKey(1, SRV))).toBe(APP);
    stated(store, 1, SRV, null);
    expect(store.origins.value.has(repoKey(1, SRV))).toBe(true);
    expect(store.origins.value.get(repoKey(1, SRV))).toBeNull();
  });

  it('keeps origins per host', () => {
    const store = new HubStore();
    stated(store, 0, SRV, APP);
    stated(store, 1, SRV, 'github.com/acme/fork');
    expect(store.origins.value.get(repoKey(0, SRV))).toBe(APP);
    expect(store.origins.value.get(repoKey(1, SRV))).toBe('github.com/acme/fork');
  });

  it('keeps a host’s origins while it is cleared, as when it reconnects', () => {
    const store = new HubStore();
    stated(store, 1, SRV, APP);
    store.clearHost(1);
    expect(store.repo(1, SRV)).toBeNull();
    expect(store.origins.value.get(repoKey(1, SRV))).toBe(APP);
  });
});

describe('HubStore clones', () => {
  it('keeps each watched clone of a host once, with its discovered origin', () => {
    const store = new HubStore();
    store.addClone(1, '/srv/app', 'github.com/acme/app');
    store.addClone(1, '/srv/app', 'github.com/acme/app');
    store.addClone(0, '/r/app-2', null);
    expect(store.clones.value.get(1)).toEqual([{ path: '/srv/app', origin: 'github.com/acme/app' }]);
    expect(store.clones.value.get(0)).toEqual([{ path: '/r/app-2', origin: null }]);
  });

  it('forgets the repos, origins and clones of an index once it names another host, keeping them across a daemon restart', () => {
    const store = new HubStore();
    const entry = (idx: number, name: string, instance: string): HostEntry => ({
      idx,
      name,
      remote: idx > 0,
      status: 'connected',
      reason: null,
      daemonVersion: null,
      instance,
      login: null,
      repos: [],
    });
    store.setHosts([entry(0, 'local', 'a'), entry(1, 'box', 'b')]);
    store.apply(0, {
      t: 'repoState',
      repo: '/r/app',
      origin: 'github.com/acme/app',
      worktrees: [],
      terminals: [],
      checked: [],
      layouts: [],
    });
    store.apply(1, {
      t: 'repoState',
      repo: '/srv/app',
      origin: 'github.com/acme/app',
      worktrees: [],
      terminals: [],
      checked: [],
      layouts: [],
    });
    store.addClone(1, '/srv/app-2', 'github.com/acme/app');
    store.setHosts([entry(0, 'local', 'a'), entry(1, 'box', 'c')]);
    expect(store.origins.value.get(repoKey(1, '/srv/app'))).toBe('github.com/acme/app');
    expect(store.clones.value.get(1)).toHaveLength(1);
    expect(store.repo(1, '/srv/app')).not.toBeNull();
    store.setHosts([entry(0, 'local', 'a'), entry(1, 'vm', 'd')]);
    expect(store.origins.value.has(repoKey(1, '/srv/app'))).toBe(false);
    expect(store.clones.value.has(1)).toBe(false);
    expect(store.repo(1, '/srv/app')).toBeNull();
    expect(store.origins.value.get(repoKey(0, '/r/app'))).toBe('github.com/acme/app');
  });

  it('keeps a host’s clones while it is cleared, as when it reconnects', () => {
    const store = new HubStore();
    store.addClone(1, '/srv/app', null);
    store.clearHost(1);
    expect(store.clones.value.get(1)).toEqual([{ path: '/srv/app', origin: null }]);
  });
});
