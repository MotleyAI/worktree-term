import { describe, expect, it } from 'vitest';
import type { Terminal, Worktree } from '../../protocol/index.js';
import type { ChangeKind } from './changes.js';
import {
  changeFilterOf,
  clampSidebarWidth,
  defaultRow,
  defaultWorktree,
  groupRows,
  isFilterOn,
  keptNote,
  matchesSearch,
  parseChangeFilters,
  parseSidebarWidth,
  removalReasons,
  rowHolder,
  rowKey,
  searchOf,
  SIDEBAR_WIDTH,
  sidebarEntries,
  visibleRows,
  visibleWorktrees,
  withChangeFilter,
  withFilter,
  withSearch,
  worktreeLabel,
  type ChangeFilter,
  type RowId,
  type SessionFilter,
  type SidebarEntry,
  type SidebarRow,
  type WorktreeFilter,
} from './sidebar.js';

const REPO = '/home/u/repo';
const HEAD = '0123456789abcdef0123456789abcdef01234567';

const worktree = (path: string, fields: Partial<Worktree> = {}): Worktree => ({
  path,
  head: HEAD,
  branch: null,
  detached: false,
  locked: false,
  prunable: false,
  bare: false,
  main: false,
  ...fields,
});

const terminal = (termId: number, path: string, exit: Terminal['exit'] = null, fields: Partial<Terminal> = {}): Terminal => ({
  termId,
  worktree: path,
  preset: 'shell',
  cols: 80,
  rows: 24,
  exit,
  unseen: false,
  state: 'idle',
  ...fields,
});

const NONE: WorktreeFilter = { checked: false, open: false };
const STARRED: WorktreeFilter = { checked: true, open: false };
const OPEN: WorktreeFilter = { checked: false, open: true };
const STARRED_OPEN: WorktreeFilter = { checked: true, open: true };

const main = worktree(REPO, { branch: 'main', main: true });
const feature = worktree(`${REPO}.worktrees/x`, { branch: 'feature/x' });
const detached = worktree(`${REPO}.worktrees/wt2`, { detached: true });
const prunable = worktree('/gone/wt3', { branch: 'old', prunable: true });

describe('worktreeLabel', () => {
  it.each([
    ['its branch', feature, 'feature/x'],
    ['its directory and short head when detached', detached, 'wt2 @ 0123456'],
    ['its directory without a head', worktree(`${REPO}.worktrees/new`, { head: null }), 'new'],
    ['its directory when detached without a head', worktree(`${REPO}.worktrees/odd`, { head: null, detached: true }), 'odd'],
  ])('labels a worktree by %s', (_name, w, label) => {
    expect(worktreeLabel(w)).toBe(label);
  });
});

describe('sidebarEntries', () => {
  const entry = (w: Worktree, fields: Partial<SidebarEntry> = {}): SidebarEntry => ({
    path: w.path,
    label: worktreeLabel(w),
    prunable: w.prunable,
    gone: false,
    checked: false,
    hasTerminals: false,
    ...fields,
  });

  it('lists worktrees without bare entries', () => {
    const bare = worktree('/srv/repo.git', { bare: true, head: null });
    expect(sidebarEntries({ worktrees: [main, bare, feature, detached], terminals: [], checked: [] })).toEqual([
      entry(main),
      entry(feature),
      entry(detached),
    ]);
  });

  it('reflects the checked state and marks prunable worktrees', () => {
    expect(sidebarEntries({ worktrees: [main, prunable], terminals: [], checked: [prunable.path] })).toEqual([
      entry(main),
      entry(prunable, { prunable: true, checked: true }),
    ]);
  });

  it('lists a vanished worktree with live terminals after the others, as gone and unchecked', () => {
    const vanished = `${REPO}.worktrees/vanished`;
    const entries = sidebarEntries({
      worktrees: [main, feature],
      terminals: [terminal(1, vanished), terminal(2, feature.path), terminal(3, vanished, { code: 0, signal: null, oom: false })],
      checked: [vanished],
    });
    expect(entries.map((e) => e.path)).toEqual([main.path, feature.path, vanished]);
    expect(entries[2]).toEqual({ path: vanished, label: 'vanished', prunable: false, gone: true, checked: false, hasTerminals: true });
  });

  it('keeps a vanished worktree while only an exited terminal remains', () => {
    const vanished = '/x/old';
    const entries = sidebarEntries({
      worktrees: [main],
      terminals: [terminal(3, vanished, { code: 1, signal: null, oom: false })],
      checked: [],
    });
    expect(entries.map((e) => e.path)).toEqual([main.path, vanished]);
  });

  it('drops a vanished worktree once its last terminal is closed', () => {
    expect(sidebarEntries({ worktrees: [main], terminals: [], checked: ['/x/old'] }).map((e) => e.path)).toEqual([main.path]);
  });

  const FAILED_EXIT = { code: 1, signal: null, oom: false };

  it.each<[string, Terminal]>([
    ['waiting for input', terminal(1, feature.path, null, { state: 'input' })],
    ['working', terminal(1, feature.path, null, { state: 'working' })],
    ['idle with unseen output', terminal(1, feature.path, null, { unseen: true })],
    ['idle and seen', terminal(1, feature.path)],
    ['exited with an error and unseen', terminal(1, feature.path, FAILED_EXIT, { unseen: true })],
    ['exited with an error and seen', terminal(1, feature.path, FAILED_EXIT)],
  ])('has terminals for a worktree whose only terminal is %s', (_name, term) => {
    const entries = sidebarEntries({ worktrees: [main, feature], terminals: [term], checked: [] });
    expect(entries.map((e) => [e.path, e.hasTerminals])).toEqual([
      [main.path, false],
      [feature.path, true],
    ]);
  });

  it('has terminals for every worktree with some, gone ones included, and none for the others', () => {
    const entries = sidebarEntries({
      worktrees: [main, feature, detached],
      terminals: [terminal(1, detached.path), terminal(2, '/x/gone'), terminal(3, detached.path)],
      checked: [],
    });
    expect(entries.map((e) => [e.path, e.hasTerminals])).toEqual([
      [main.path, false],
      [feature.path, false],
      [detached.path, true],
      ['/x/gone', true],
    ]);
  });

  it('lists each vanished worktree once', () => {
    const entries = sidebarEntries({
      worktrees: [],
      terminals: [terminal(1, '/x/a'), terminal(2, '/x/a'), terminal(3, '/x/b')],
      checked: [],
    });
    expect(entries.map((e) => e.path).sort()).toEqual(['/x/a', '/x/b']);
  });

  describe('order', () => {
    const labels = (worktrees: readonly Worktree[], terminals: readonly Terminal[] = []): string[] =>
      sidebarEntries({ worktrees, terminals, checked: [] }).map((e) => e.label);
    const paths = (worktrees: readonly Worktree[]): string[] =>
      sidebarEntries({ worktrees, terminals: [], checked: [] }).map((e) => e.path);
    const on = (path: string, branch: string): Worktree => worktree(path, { branch });
    const appMain = worktree('/r/app', { branch: 'main', main: true });

    it('orders by label wherever the worktree is on disk', () => {
      const outside = on('/r/app.worktrees/b', 'egor/dev-2808');
      const inside = on('/r/app/app.worktrees/a', 'egor/dev-2692');
      expect(labels([appMain, outside, inside])).toEqual(['main', 'egor/dev-2692', 'egor/dev-2808']);
    });

    it('lists the main worktree first whatever its label and wherever the daemon lists it', () => {
      const zz = worktree('/r/app', { branch: 'zz-feature', main: true });
      const aa = on('/r/app.worktrees/aa', 'aa-fix');
      expect(labels([zz, aa])).toEqual(['zz-feature', 'aa-fix']);
      expect(labels([aa, zz])).toEqual(['zz-feature', 'aa-fix']);
    });

    it('orders a bare main entry’s worktrees purely by label', () => {
      const bare = worktree('/srv/app.git', { bare: true, main: true, head: null });
      expect(labels([bare, on('/srv/app.w/zed', 'zed'), on('/srv/app.w/abc', 'abc')])).toEqual(['abc', 'zed']);
    });

    it('compares runs of digits as numbers', () => {
      expect(labels([appMain, on('/r/w/a', 'dev-1000'), on('/r/w/b', 'dev-999')])).toEqual(['main', 'dev-999', 'dev-1000']);
    });

    it('ignores case, putting lowercase first on a case tie', () => {
      expect(labels([appMain, on('/r/w/a', 'beta'), on('/r/w/b', 'Alpha'), on('/r/w/c', 'alpha')])).toEqual([
        'main',
        'alpha',
        'Alpha',
        'beta',
      ]);
    });

    it('orders equal labels by path', () => {
      const b = worktree('/r/b/wt', { detached: true });
      const a = worktree('/r/a/wt', { detached: true });
      expect(paths([appMain, b, a])).toEqual([appMain.path, '/r/a/wt', '/r/b/wt']);
    });

    it('treats leading zeros as equal labels, ordered by path', () => {
      expect(paths([appMain, on('/r/b', 'dev-07'), on('/r/a', 'dev-7')])).toEqual([appMain.path, '/r/a', '/r/b']);
      expect(paths([appMain, on('/r/b', 'dev-7'), on('/r/a', 'dev-07')])).toEqual([appMain.path, '/r/a', '/r/b']);
    });

    it('puts a hyphen before a slash', () => {
      expect(labels([appMain, on('/r/w/a', 'egor/x'), on('/r/w/b', 'egor-x')])).toEqual(['main', 'egor-x', 'egor/x']);
    });

    it('lists gone worktrees after the listed ones, in label order', () => {
      const feat = on('/r/app.worktrees/feat', 'feat');
      expect(labels([appMain, feat], [terminal(1, '/r/wt-b'), terminal(2, '/r/wt-a')])).toEqual(['main', 'feat', 'wt-a', 'wt-b']);
    });

    it('lists a gone worktree after a listed one whose label sorts later', () => {
      const zed = on('/r/app.worktrees/zed', 'zed');
      expect(labels([appMain, zed], [terminal(1, '/r/aaa')])).toEqual(['main', 'zed', 'aaa']);
    });
  });
});

describe('visibleWorktrees', () => {
  const entries: SidebarEntry[] = [
    { path: '/a', label: 'a', prunable: false, gone: false, checked: true, hasTerminals: true },
    { path: '/b', label: 'b', prunable: false, gone: false, checked: false, hasTerminals: false },
    { path: '/c', label: 'c', prunable: true, gone: false, checked: true, hasTerminals: false },
    { path: '/d', label: 'd', prunable: false, gone: true, checked: false, hasTerminals: true },
  ];
  const listed = (filter: WorktreeFilter, selected: string | null = null): string[] =>
    visibleWorktrees(entries, filter, '', selected).map((e) => e.path);

  it('lists every entry with both switches off', () => {
    expect(visibleWorktrees(entries, NONE, '', null)).toEqual(entries);
  });

  it('lists only checked entries with "Starred" on', () => {
    expect(visibleWorktrees(entries, STARRED, '', null).map((e) => e.path)).toEqual(['/a', '/c']);
  });

  it('keeps the selected entry listed with "Starred" on', () => {
    expect(visibleWorktrees(entries, STARRED, '', '/b').map((e) => e.path)).toEqual(['/a', '/b', '/c']);
    expect(visibleWorktrees(entries, STARRED, '', '/d').map((e) => e.path)).toEqual(['/a', '/c', '/d']);
  });

  it('lists only entries with terminals, gone ones included, with "Open" on', () => {
    expect(listed(OPEN)).toEqual(['/a', '/d']);
  });

  it('lists only checked entries with terminals with both switches on', () => {
    expect(listed(STARRED_OPEN)).toEqual(['/a']);
  });

  it('keeps the selected entry listed with "Open" on, alone or with "Starred"', () => {
    expect(listed(OPEN, '/b')).toEqual(['/a', '/b', '/d']);
    expect(listed(STARRED_OPEN, '/c')).toEqual(['/a', '/c']);
    expect(listed(STARRED_OPEN, '/b')).toEqual(['/a', '/b']);
  });

  describe('with a name search', () => {
    const named: SidebarEntry[] = [
      { path: '/m', label: 'main', prunable: false, gone: false, checked: false, hasTerminals: false },
      { path: '/f', label: 'feature/Login', prunable: false, gone: false, checked: true, hasTerminals: false },
      { path: '/g', label: 'fix/logout', prunable: false, gone: false, checked: false, hasTerminals: true },
      { path: '/h', label: 'wt2 @ 0123456', prunable: false, gone: false, checked: true, hasTerminals: true },
    ];
    const paths = (filter: WorktreeFilter, search: string, selected: string | null = null): string[] =>
      visibleWorktrees(named, filter, search, selected).map((e) => e.path);

    it('lists the entries whose label contains the search, ignoring case', () => {
      expect(paths(NONE, 'log')).toEqual(['/f', '/g']);
      expect(paths(NONE, 'LOGIN')).toEqual(['/f']);
      expect(paths(NONE, '@ 0123')).toEqual(['/h']);
    });

    it('searches the directory labels of detached and gone worktrees', () => {
      const built = sidebarEntries({ worktrees: [main, detached], terminals: [terminal(1, '/gone/wt3')], checked: [] });
      expect(visibleWorktrees(built, NONE, 'WT2 @', null).map((e) => e.path)).toEqual([detached.path]);
      expect(visibleWorktrees(built, NONE, 'wt3', null).map((e) => e.path)).toEqual(['/gone/wt3']);
    });

    it('ignores surrounding whitespace, and a blank search lists every entry', () => {
      expect(paths(NONE, '  fix ')).toEqual(['/g']);
      expect(paths(NONE, '   ')).toEqual(['/m', '/f', '/g', '/h']);
    });

    it('lists nothing when no label matches', () => {
      expect(paths(NONE, 'nope')).toEqual([]);
    });

    it('applies together with the checked filter', () => {
      expect(paths(STARRED, 'log')).toEqual(['/f']);
    });

    it('keeps the selected entry listed when it does not match', () => {
      expect(paths(NONE, 'log', '/m')).toEqual(['/m', '/f', '/g']);
      expect(paths(STARRED, 'log', '/g')).toEqual(['/f', '/g']);
    });

    it('applies together with "Open", alone or with "Starred"', () => {
      expect(paths(OPEN, 'o')).toEqual(['/g']);
      expect(paths(OPEN, '0123')).toEqual(['/h']);
      expect(paths(STARRED_OPEN, 'log')).toEqual([]);
      expect(paths(STARRED_OPEN, 'log', '/f')).toEqual(['/f']);
      expect(paths(STARRED_OPEN, '')).toEqual(['/h']);
    });
  });
});

describe('defaultWorktree', () => {
  const entry = (path: string, checked: boolean, hasTerminals = false): SidebarEntry => ({
    path,
    label: path,
    prunable: false,
    gone: false,
    checked,
    hasTerminals,
  });

  it('selects the first entry the filter shows', () => {
    const entries = [entry('/a', false), entry('/b', true)];
    expect(defaultWorktree(entries, NONE)).toBe('/a');
    expect(defaultWorktree(entries, STARRED)).toBe('/b');
  });

  it('selects the first entry when the checked filter shows none', () => {
    expect(defaultWorktree([entry('/a', false), entry('/b', false)], STARRED)).toBe('/a');
  });

  it('selects nothing without entries', () => {
    expect(defaultWorktree([], STARRED)).toBeNull();
  });

  it('selects the first entry with terminals with "Open" on', () => {
    const entries = [entry('/a', true), entry('/b', false, true), entry('/c', true, true)];
    expect(defaultWorktree(entries, OPEN)).toBe('/b');
    expect(defaultWorktree(entries, STARRED_OPEN)).toBe('/c');
  });

  it('selects the first entry when "Open" shows none, alone or with "Starred"', () => {
    const entries = [entry('/a', false), entry('/b', true), entry('/c', false, true)];
    expect(defaultWorktree(entries.slice(0, 2), OPEN)).toBe('/a');
    expect(defaultWorktree(entries, STARRED_OPEN)).toBe('/a');
  });
});

describe('rowHolder', () => {
  const holding = (name: string, host: number, worktrees: readonly Worktree[], terminals: readonly Terminal[] = []) => ({
    name,
    host,
    state: { worktrees, terminals },
  });

  it('gives the member on the row’s host listing its worktree', () => {
    const members = [holding('remote', 1, [feature]), holding('local', 0, [feature])];
    expect(rowHolder(members, { host: 0, path: feature.path })?.name).toBe('local');
  });

  it('prefers the member listing the worktree over an earlier one with only a terminal there', () => {
    const members = [holding('stale', 0, [main], [terminal(1, feature.path)]), holding('live', 0, [feature])];
    expect(rowHolder(members, { host: 0, path: feature.path })?.name).toBe('live');
  });

  it('gives the member with a terminal at a gone row’s path', () => {
    const members = [holding('other', 0, [main]), holding('gone', 0, [main], [terminal(1, '/r/gone')])];
    expect(rowHolder(members, { host: 0, path: '/r/gone' })?.name).toBe('gone');
  });

  it('gives none when no member on the host holds the path', () => {
    expect(rowHolder([holding('remote', 1, [feature])], { host: 0, path: feature.path })).toBeUndefined();
  });
});

describe('groupRows', () => {
  const SRV = '/srv/app';
  const boxMain = worktree(SRV, { branch: 'main', main: true });
  const boxFix = worktree(`${SRV}.w/fix`, { branch: 'fix' });

  it('lists every member’s worktrees in member order, each row with its host', () => {
    const rows = groupRows([
      { host: 0, state: { worktrees: [main, feature], terminals: [], checked: [] } },
      { host: 1, state: { worktrees: [boxMain, boxFix], terminals: [], checked: [] } },
    ]);
    expect(rows.map((r) => [r.host, r.path, r.label])).toEqual([
      [0, REPO, 'main'],
      [0, feature.path, 'feature/x'],
      [1, SRV, 'main'],
      [1, boxFix.path, 'fix'],
    ]);
  });

  it('keeps the same path on two hosts as two rows, each with its own checked state and terminals', () => {
    const rows = groupRows([
      { host: 0, state: { worktrees: [boxMain], terminals: [], checked: [] } },
      { host: 1, state: { worktrees: [boxMain], terminals: [terminal(4, SRV)], checked: [SRV] } },
    ]);
    expect(rows.map((r) => [r.host, r.path, r.checked, r.hasTerminals])).toEqual([
      [0, SRV, false, false],
      [1, SRV, true, true],
    ]);
  });

  it('lists a member’s gone worktrees after that member’s others', () => {
    const rows = groupRows([
      { host: 0, state: { worktrees: [main], terminals: [terminal(1, '/r/gone')], checked: [] } },
      { host: 1, state: { worktrees: [boxMain], terminals: [], checked: [] } },
    ]);
    expect(rows.map((r) => [r.host, r.path, r.gone])).toEqual([
      [0, REPO, false],
      [0, '/r/gone', true],
      [1, SRV, false],
    ]);
  });

  it('sorts each member’s worktrees within its own block', () => {
    const state = (repo: string, branches: readonly string[]) => ({
      worktrees: [worktree(repo, { branch: 'main', main: true }), ...branches.map((b) => worktree(`${repo}.w/${b}`, { branch: b }))],
      terminals: [],
      checked: [],
    });
    const rows = groupRows([
      { host: 0, state: state('/r/app', ['zed', 'feat']) },
      { host: 1, state: state(SRV, ['fix', 'abc']) },
    ]);
    expect(rows.map((r) => [r.host, r.label])).toEqual([
      [0, 'main'],
      [0, 'feat'],
      [0, 'zed'],
      [1, 'main'],
      [1, 'abc'],
      [1, 'fix'],
    ]);
  });
});

describe('visibleRows', () => {
  const row = (host: number, path: string, checked: boolean, label = 'main') => ({
    host,
    path,
    label,
    prunable: false,
    gone: false,
    checked,
    hasTerminals: false,
  });
  const SAME = [row(0, '/srv/app', false), row(1, '/srv/app', false), row(1, '/srv/b', true)];
  const shown = (rows: ReturnType<typeof visibleRows>): [number, string][] => rows.map((r) => [r.host, r.path]);

  it('keeps only the selected host’s row listed when two hosts share its path', () => {
    expect(shown(visibleRows(SAME, STARRED, '', { host: 1, path: '/srv/app' }))).toEqual([
      [1, '/srv/app'],
      [1, '/srv/b'],
    ]);
  });

  it('matches the name search against labels only, never the host', () => {
    expect(shown(visibleRows(SAME, NONE, '1', null))).toEqual([]);
    expect(shown(visibleRows([row(1, '/srv/box', false, 'box')], NONE, 'box', null))).toEqual([[1, '/srv/box']]);
  });

  describe('with change filters', () => {
    const entry = (path: string, fields: Partial<SidebarRow> = {}): SidebarRow => ({
      host: 0,
      path,
      label: path,
      prunable: false,
      gone: false,
      checked: false,
      hasTerminals: false,
      ...fields,
    });
    /** A change filter with the kinds `on`, each row's kind looked up in `kinds`, `none` by default. */
    const changes = (on: readonly ChangeKind[], kinds: Readonly<Record<string, ChangeKind>>): ChangeFilter => ({
      on,
      kindOf: (r: RowId) => kinds[r.path] ?? 'none',
    });
    const paths = (rows: readonly SidebarRow[]): string[] => rows.map((r) => r.path);

    const ROWS = ['main', 'active', 'uncommitted', 'unpushed', 'archived', 'conflict', 'detached', 'gone'].map((p) =>
      entry(p, { gone: p === 'gone', hasTerminals: p === 'gone' }),
    );
    const KINDS: Record<string, ChangeKind> = {
      active: 'active',
      uncommitted: 'local',
      unpushed: 'local',
      archived: 'archived',
      conflict: 'conflict',
    };
    const MAIN: RowId = { host: 0, path: 'main' };

    it('lists every row while no kind is on', () => {
      expect(paths(visibleRows(ROWS, NONE, '', MAIN, { changes: changes([], KINDS) }))).toEqual(paths(ROWS));
    });

    it.each<[ChangeKind, string[]]>([
      ['active', ['main', 'active']],
      ['local', ['main', 'uncommitted', 'unpushed']],
      ['archived', ['main', 'archived']],
      ['conflict', ['main', 'conflict']],
      ['none', ['main', 'detached', 'gone']],
    ])('lists with only %s on the rows of that kind and the selected one', (kind, expected) => {
      expect(paths(visibleRows(ROWS, NONE, '', MAIN, { changes: changes([kind], KINDS) }))).toEqual(expected);
    });

    it('lists the rows matching any kind that is on', () => {
      expect(paths(visibleRows(ROWS, NONE, '', MAIN, { changes: changes(['active', 'archived'], KINDS) }))).toEqual([
        'main',
        'active',
        'archived',
      ]);
    });

    it('combines with "Starred" and the name search', () => {
      const rows = [
        entry('feat/a', { checked: true }),
        entry('feat/b'),
        entry('feat/c', { checked: true }),
        entry('fix/d', { checked: true }),
        entry('main'),
      ];
      const kinds: Record<string, ChangeKind> = { 'feat/a': 'archived', 'feat/b': 'archived', 'feat/c': 'active', 'fix/d': 'archived' };
      expect(paths(visibleRows(rows, STARRED, 'feat', MAIN, { changes: changes(['archived'], kinds) }))).toEqual(['feat/a', 'main']);
    });

    it('combines with "Open"', () => {
      const rows = [entry('a', { hasTerminals: true }), entry('b'), entry('c', { hasTerminals: true }), entry('d')];
      const kinds: Record<string, ChangeKind> = { a: 'active', b: 'active', c: 'archived' };
      expect(paths(visibleRows(rows, OPEN, '', { host: 0, path: 'd' }, { changes: changes(['active'], kinds) }))).toEqual(['a', 'd']);
    });

    it('keeps the selected row listed whatever its kind', () => {
      expect(paths(visibleRows(ROWS, NONE, '', { host: 0, path: 'active' }, { changes: changes(['archived'], KINDS) }))).toEqual([
        'active',
        'archived',
      ]);
    });

    it('asks the kind of a row by its host and path', () => {
      const rows = [entry('/srv/app'), { ...entry('/srv/app'), host: 1 }];
      const filter: ChangeFilter = { on: ['archived'], kindOf: (r) => (r.host === 1 ? 'archived' : 'active') };
      expect(visibleRows(rows, NONE, '', null, { changes: filter }).map((r) => [r.host, r.path])).toEqual([[1, '/srv/app']]);
    });
  });

  describe('with the session log filter', () => {
    const entry = (path: string, fields: Partial<SidebarRow> = {}): SidebarRow => ({
      host: 0,
      path,
      label: path,
      prunable: false,
      gone: false,
      checked: false,
      hasTerminals: false,
      ...fields,
    });
    /** A session log filter, `on` or off, accepting the rows of host 0 whose path is in `logged`. */
    const session = (on: boolean, logged: readonly string[]): SessionFilter => ({
      on,
      has: (r: RowId) => r.host === 0 && logged.includes(r.path),
    });
    const changes = (on: readonly ChangeKind[], kinds: Readonly<Record<string, ChangeKind>>): ChangeFilter => ({
      on,
      kindOf: (r: RowId) => kinds[r.path] ?? 'none',
    });
    const paths = (rows: readonly SidebarRow[]): string[] => rows.map((r) => r.path);

    it('lists every row while off', () => {
      const rows = [entry('a'), entry('b'), entry('c')];
      expect(paths(visibleRows(rows, NONE, '', null, { session: session(false, ['a']) }))).toEqual(['a', 'b', 'c']);
    });

    it('lists, while on, the rows with a session log, terminals or not, and the selected one', () => {
      const rows = [entry('a', { hasTerminals: true }), entry('b'), entry('c', { hasTerminals: true }), entry('d'), entry('e')];
      expect(paths(visibleRows(rows, NONE, '', { host: 0, path: 'e' }, { session: session(true, ['a', 'b']) }))).toEqual(['a', 'b', 'e']);
    });

    it('lists gone and prunable rows with a session log', () => {
      const rows = [entry('main'), entry('gone', { gone: true, hasTerminals: true }), entry('old', { prunable: true })];
      expect(paths(visibleRows(rows, NONE, '', null, { session: session(true, ['gone', 'old']) }))).toEqual(['gone', 'old']);
    });

    it('combines with "Open"', () => {
      const rows = [entry('a', { hasTerminals: true }), entry('b'), entry('c', { hasTerminals: true }), entry('d')];
      expect(paths(visibleRows(rows, OPEN, '', { host: 0, path: 'd' }, { session: session(true, ['a', 'b']) }))).toEqual(['a', 'd']);
    });

    it('combines with "Starred", a change filter and the name search', () => {
      const rows = [
        entry('feat/a', { checked: true }),
        entry('feat/b', { checked: true }),
        entry('feat/c', { checked: true }),
        entry('feat/d'),
        entry('fix/e', { checked: true }),
        entry('main'),
      ];
      const kinds: Record<string, ChangeKind> = {
        'feat/a': 'active',
        'feat/b': 'active',
        'feat/c': 'archived',
        'feat/d': 'active',
        'fix/e': 'active',
      };
      const filters = { changes: changes(['active'], kinds), session: session(true, ['feat/a', 'feat/c', 'feat/d', 'fix/e']) };
      expect(paths(visibleRows(rows, STARRED, 'feat', { host: 0, path: 'main' }, filters))).toEqual(['feat/a', 'main']);
    });

    it('asks for a row’s session log by its host and path', () => {
      const rows = [entry('/srv/app'), { ...entry('/srv/app'), host: 1 }];
      const filter: SessionFilter = { on: true, has: (r) => r.host === 1 };
      expect(visibleRows(rows, NONE, '', null, { session: filter }).map((r) => [r.host, r.path])).toEqual([[1, '/srv/app']]);
    });
  });
});

describe('rowKey', () => {
  it('keys two rows at the same path on two hosts apart', () => {
    expect(rowKey({ host: 0, path: '/srv/app' })).not.toBe(rowKey({ host: 1, path: '/srv/app' }));
  });

  it('keys a row the same every time', () => {
    expect(rowKey({ host: 1, path: '/srv/app' })).toBe(rowKey({ host: 1, path: '/srv/app' }));
  });
});

describe('defaultRow', () => {
  const row = (host: number, path: string, checked: boolean) => ({
    host,
    path,
    label: path,
    prunable: false,
    gone: false,
    checked,
    hasTerminals: false,
  });

  it('selects the host and path of the first row the switches show, else of the first row', () => {
    const rows = [row(0, '/srv/app', false), row(1, '/srv/app', true)];
    expect(defaultRow(rows, STARRED)).toEqual({ host: 1, path: '/srv/app' });
    expect(defaultRow(rows, NONE)).toEqual({ host: 0, path: '/srv/app' });
    expect(defaultRow([row(1, '/a', false)], STARRED)).toEqual({ host: 1, path: '/a' });
  });

  it('selects nothing without rows', () => {
    expect(defaultRow([], NONE)).toBeNull();
  });

  it('selects the main worktree of sorted rows when its label sorts after another', () => {
    const zz = worktree('/r/app', { branch: 'zz-feature', main: true });
    const aa = worktree('/r/app.w/aa', { branch: 'aa-fix' });
    expect(defaultRow(groupRows([{ host: 0, state: { worktrees: [aa, zz], terminals: [], checked: [] } }]), NONE)).toEqual({
      host: 0,
      path: zz.path,
    });
  });

  it('selects the first label of sorted rows under a bare main entry', () => {
    const bare = worktree('/srv/app.git', { bare: true, main: true, head: null });
    const zed = worktree('/srv/app.w/zed', { branch: 'zed' });
    const abc = worktree('/srv/app.w/abc', { branch: 'abc' });
    expect(defaultRow(groupRows([{ host: 0, state: { worktrees: [bare, zed, abc], terminals: [], checked: [] } }]), NONE)).toEqual({
      host: 0,
      path: abc.path,
    });
  });
});

describe('clampSidebarWidth', () => {
  it.each([
    ['keeps a width within bounds', 300, 300],
    ['rounds to a whole pixel', 300.6, 301],
    ['raises a width below the minimum', 20, SIDEBAR_WIDTH.min],
    ['lowers a width above the maximum', 5000, SIDEBAR_WIDTH.max],
    ['raises a negative width', -50, SIDEBAR_WIDTH.min],
  ])('%s', (_name, width, expected) => {
    expect(clampSidebarWidth(width)).toBe(expected);
  });
});

describe('parseSidebarWidth', () => {
  it.each([
    ['a stored width', '320', 320],
    ['the default when nothing is stored', null, SIDEBAR_WIDTH.initial],
    ['the default for an empty value', '', SIDEBAR_WIDTH.initial],
    ['the default for a non-number', 'wide', SIDEBAR_WIDTH.initial],
    ['the default for a fraction', '300.5', SIDEBAR_WIDTH.initial],
    ['the default for a negative number', '-300', SIDEBAR_WIDTH.initial],
    ['the default for an overlong number', '1e999', SIDEBAR_WIDTH.initial],
    ['a stored width held within bounds', '9999', SIDEBAR_WIDTH.max],
  ])('reads %s', (_name, stored, expected) => {
    expect(parseSidebarWidth(stored)).toBe(expected);
  });
});

describe('repo filters', () => {
  it('shows all in a repo without an entry or with an unknown value', () => {
    expect(isFilterOn({}, '0:/a', 'checked')).toBe(false);
    expect(isFilterOn({ '0:/a': 'odd' }, '0:/a', 'checked')).toBe(false);
  });

  it('sets one repo to checked without touching the others', () => {
    const filters = withFilter({ '0:/b': 'checked' }, '0:/a', 'checked', true);
    expect(filters).toEqual({ '0:/a': 'checked', '0:/b': 'checked' });
    expect(isFilterOn(filters, '0:/a', 'checked')).toBe(true);
    expect(isFilterOn(filters, '1:/a', 'checked')).toBe(false);
  });

  it('drops the entry of a repo set back to all', () => {
    expect(withFilter({ '0:/a': 'checked', '0:/b': 'checked' }, '0:/a', 'checked', false)).toEqual({ '0:/b': 'checked' });
  });

  describe('"Open"', () => {
    it('reads on only for the stored value "open"', () => {
      expect(isFilterOn({ '0:/a': 'open' }, '0:/a', 'open')).toBe(true);
      for (const value of ['checked', 'on', 'true', 'Open', '']) expect(isFilterOn({ '0:/a': value }, '0:/a', 'open')).toBe(false);
      expect(isFilterOn({}, '0:/a', 'open')).toBe(false);
    });

    it('never reads a stored "Starred" value as on', () => {
      expect(isFilterOn({ '0:/a': 'open' }, '0:/a', 'checked')).toBe(false);
    });

    it('sets one repo on without touching the others, and off drops its entry', () => {
      const filters = withFilter({ '0:/b': 'open' }, '0:/a', 'open', true);
      expect(filters).toEqual({ '0:/a': 'open', '0:/b': 'open' });
      expect(withFilter(filters, '0:/a', 'open', false)).toEqual({ '0:/b': 'open' });
      expect(withFilter({}, '0:/a', 'open', false)).toEqual({});
    });
  });

  describe('the session log filter', () => {
    it('reads on only for the stored value "session"', () => {
      expect(isFilterOn({ '0:/a': 'session' }, '0:/a', 'session')).toBe(true);
      for (const value of ['checked', 'open', 'on', 'Session', '']) expect(isFilterOn({ '0:/a': value }, '0:/a', 'session')).toBe(false);
      expect(isFilterOn({}, '0:/a', 'session')).toBe(false);
    });

    it('never reads a stored "session" value as another switch', () => {
      expect(isFilterOn({ '0:/a': 'session' }, '0:/a', 'checked')).toBe(false);
      expect(isFilterOn({ '0:/a': 'session' }, '0:/a', 'open')).toBe(false);
    });

    it('sets one tab on without touching the others, and off drops its entry', () => {
      const filters = withFilter({ '0:/b': 'session' }, '0:/a', 'session', true);
      expect(filters).toEqual({ '0:/a': 'session', '0:/b': 'session' });
      expect(withFilter(filters, '0:/a', 'session', false)).toEqual({ '0:/b': 'session' });
    });
  });
});

describe('change filter settings', () => {
  it('has every kind off in a tab without an entry', () => {
    expect(changeFilterOf({ 'local:/b': ['archived'] }, 'local:/a')).toEqual([]);
  });

  it('turns kinds of one tab on without touching the others, keeping toggle order', () => {
    const once = withChangeFilter({ 'local:/b': ['active'] }, 'local:/a', 'none', true);
    const twice = withChangeFilter(once, 'local:/a', 'active', true);
    expect(twice).toEqual({ 'local:/a': ['active', 'none'], 'local:/b': ['active'] });
    expect(changeFilterOf(twice, 'local:/a')).toEqual(['active', 'none']);
    expect(changeFilterOf(twice, 'box:/a')).toEqual([]);
  });

  it('keeps a kind on once when turned on twice', () => {
    const filters = withChangeFilter({ 'local:/a': ['archived'] }, 'local:/a', 'archived', true);
    expect(filters).toEqual({ 'local:/a': ['archived'] });
  });

  it('turns a kind off, dropping the tab’s entry with its last kind', () => {
    const filters = withChangeFilter({ 'local:/a': ['active', 'archived'], 'local:/b': ['none'] }, 'local:/a', 'active', false);
    expect(filters).toEqual({ 'local:/a': ['archived'], 'local:/b': ['none'] });
    expect(withChangeFilter(filters, 'local:/a', 'archived', false)).toEqual({ 'local:/b': ['none'] });
    expect(withChangeFilter({}, 'local:/a', 'archived', false)).toEqual({});
  });

  it('reads every tab’s stored kinds', () => {
    const stored = JSON.stringify({ 'local:/a': ['active', 'none'], 'origin:github.com/acme/app': ['local'] });
    expect(parseChangeFilters(stored)).toEqual({ 'local:/a': ['active', 'none'], 'origin:github.com/acme/app': ['local'] });
  });

  it.each([
    ['nothing stored', null],
    ['not json', 'not json'],
    ['an array', '["archived"]'],
    ['null', 'null'],
    ['a string', '"archived"'],
  ])('reads all off from %s', (_name, stored) => {
    expect(parseChangeFilters(stored)).toEqual({});
  });

  it.each([
    ['a string', '"archived"'],
    ['true', 'true'],
    ['an unknown kind', '["done"]'],
    ['a known and an unknown kind', '["archived", "done"]'],
    ['a number', '[1]'],
    ['an object', '{"archived": true}'],
  ])('reads a tab whose stored value is %s as all off, keeping the other tabs', (_name, value) => {
    const stored = `{"local:/a": ${value}, "local:/b": ["archived"]}`;
    expect(parseChangeFilters(stored)).toEqual({ 'local:/b': ['archived'] });
  });
});

describe('repo searches', () => {
  it('searches nothing in a repo without an entry', () => {
    expect(searchOf({ '0:/b': 'x' }, '0:/a')).toBe('');
  });

  it('sets one repo’s search without touching the others, keeping the text as typed', () => {
    const searches = withSearch({ '0:/b': 'x' }, '0:/a', ' Feat ');
    expect(searches).toEqual({ '0:/a': ' Feat ', '0:/b': 'x' });
    expect(searchOf(searches, '0:/a')).toBe(' Feat ');
    expect(searchOf(searches, '1:/a')).toBe('');
  });

  it('replaces a repo’s search and drops its entry when emptied', () => {
    expect(withSearch({ '0:/a': 'x', '0:/b': 'y' }, '0:/a', 'z')).toEqual({ '0:/a': 'z', '0:/b': 'y' });
    expect(withSearch({ '0:/a': 'x', '0:/b': 'y' }, '0:/a', '')).toEqual({ '0:/b': 'y' });
  });
});

describe('matchesSearch', () => {
  it.each([
    ['a substring', 'feature/login', 'ture/lo', true],
    ['the whole label', 'main', 'main', true],
    ['another case', 'Feature/Login', 'feature/LOGIN', true],
    ['a trimmed search', 'main', ' ain\t', true],
    ['an empty search', 'main', '', true],
    ['a non-substring', 'main', 'mian', false],
    ['a search longer than the label', 'main', 'mains', false],
  ])('%s', (_name, label, search, expected) => {
    expect(matchesSearch(label, search)).toBe(expected);
  });
});

const REASON = 'ssh: connect to host github.com port 22: No route to host';
const FOUR = ['feature-x', 'origin/feature-x', 'main', 'origin/main'];
const BOTH = { bases: ['main', 'origin/main'], fetchFailed: [] };
const LOCAL_ONLY = { bases: ['main'], fetchFailed: [] };
const REMOTE_ONLY = { bases: ['origin/master'], fetchFailed: [] };
const THREE = { bases: ['feature-x', 'main', 'origin/main'], fetchFailed: [] };
const STACKED = { bases: FOUR, fetchFailed: [] };
const NO_BASE = { bases: [], fetchFailed: [] };
const FAILED = { ...BOTH, fetchFailed: [{ ref: 'origin/main', reason: REASON }] };
const FAILED_NO_REMOTE = { ...LOCAL_ONLY, fetchFailed: [{ ref: 'origin/main', reason: REASON }] };
const BASE_FAILED = { bases: FOUR, fetchFailed: [{ ref: 'origin/feature-x', reason: 'r1' }] };
const TWO_FAILED = {
  bases: FOUR,
  fetchFailed: [
    { ref: 'origin/feature-x', reason: 'r1' },
    { ref: 'origin/main', reason: 'r2' },
  ],
};

describe('removalReasons', () => {
  const safe = { ...BOTH, ahead: 0, changes: 0, running: [] };

  it('gives no reason for a merged, clean worktree without running terminals', () => {
    expect(removalReasons(safe)).toEqual([]);
  });

  it('names every reason that applies, in order', () => {
    expect(removalReasons({ ...BOTH, ahead: 3, changes: 2, running: ['claude 3', 'shell 4'] })).toEqual([
      'It has 3 commits not in main or origin/main.',
      'It has 2 uncommitted changes, untracked files included.',
      'Running terminals will be closed: claude 3, shell 4.',
    ]);
  });

  it('uses the singular for one commit or change', () => {
    expect(removalReasons({ ...safe, ahead: 1, changes: 1 })).toEqual([
      'It has 1 commit not in main or origin/main.',
      'It has 1 uncommitted change, untracked files included.',
    ]);
  });

  it.each([
    ['the local branch', LOCAL_ONLY, 'It has 2 commits not in main.'],
    ['the remote-tracking ref', REMOTE_ONLY, 'It has 2 commits not in origin/master.'],
  ])('names only %s when it is the only base', (_name, bases, reason) => {
    expect(removalReasons({ ...safe, ...bases, ahead: 2 })).toEqual([reason]);
  });

  it.each([
    ['three bases', THREE, 'It has 3 commits not in feature-x, main or origin/main.'],
    ['four bases', STACKED, 'It has 3 commits not in feature-x, origin/feature-x, main or origin/main.'],
  ])('joins %s with commas and a final "or"', (_name, bases, reason) => {
    expect(removalReasons({ ...safe, ...bases, ahead: 3 })).toEqual([reason]);
  });

  it('says the remote is as last fetched and why the fetch failed', () => {
    expect(removalReasons({ ...safe, ...FAILED, ahead: 1 })).toEqual([
      `It has 1 commit not in main or origin/main as last fetched; couldn't compare with a fresh origin/main because the fetch failed: ${REASON}.`,
    ]);
  });

  it('names the ref it failed to fetch when there was none before', () => {
    expect(removalReasons({ ...safe, ...FAILED_NO_REMOTE, ahead: 1 })).toEqual([
      `It has 1 commit not in main; couldn't compare with a fresh origin/main because the fetch failed: ${REASON}.`,
    ]);
  });

  it("marks only the base's remote as last fetched when only its fetch failed", () => {
    expect(removalReasons({ ...safe, ...BASE_FAILED, ahead: 2 })).toEqual([
      "It has 2 commits not in feature-x, origin/feature-x as last fetched, main or origin/main; couldn't compare with a fresh origin/feature-x because the fetch failed: r1.",
    ]);
  });

  it('gives one clause per failed fetch, in order', () => {
    expect(removalReasons({ ...safe, ...TWO_FAILED, ahead: 1 })).toEqual([
      "It has 1 commit not in feature-x, origin/feature-x as last fetched, main or origin/main as last fetched; couldn't compare with a fresh origin/feature-x because the fetch failed: r1; couldn't compare with a fresh origin/main because the fetch failed: r2.",
    ]);
  });

  it('says when there is no base branch to compare with', () => {
    expect(removalReasons({ ...safe, ...NO_BASE, ahead: null })).toEqual(['There is no base branch to check that its commits are merged.']);
  });

  it('keeps the no-base sentence before the other reasons', () => {
    expect(removalReasons({ ...NO_BASE, ahead: null, changes: 1, running: ['shell 1'] })).toEqual([
      'There is no base branch to check that its commits are merged.',
      'It has 1 uncommitted change, untracked files included.',
      'Running terminals will be closed: shell 1.',
    ]);
  });
});

describe('keptNote', () => {
  const HEAD = '0123456789abcdef0123456789abcdef01234567';
  const detached = { detached: true, head: HEAD };

  it('says the branch is kept', () => {
    expect(keptNote({ detached: false, head: HEAD }, BOTH)).toBe('Its branch is kept.');
    expect(keptNote({ detached: false, head: HEAD }, NO_BASE)).toBe('Its branch is kept.');
  });

  it.each([
    ['both bases', BOTH, 'its commits not in main or origin/main become unreachable'],
    ['only the local branch', LOCAL_ONLY, 'its commits not in main become unreachable'],
    ['only the remote-tracking ref', REMOTE_ONLY, 'its commits not in origin/master become unreachable'],
    ['three bases', THREE, 'its commits not in feature-x, main or origin/main become unreachable'],
    ['four bases', STACKED, 'its commits not in feature-x, origin/feature-x, main or origin/main become unreachable'],
    ['a failed fetch', FAILED, 'its commits not in main or origin/main as last fetched become unreachable'],
    ['a failed fetch without a remote-tracking ref', FAILED_NO_REMOTE, 'its commits not in main become unreachable'],
    [
      'two failed fetches',
      TWO_FAILED,
      'its commits not in feature-x, origin/feature-x as last fetched, main or origin/main as last fetched become unreachable',
    ],
    ['no base', NO_BASE, 'its commits become unreachable'],
  ])('says a detached worktree leaves its commits unreachable, naming its head, with %s', (_name, bases, lost) => {
    expect(keptNote(detached, bases)).toBe(`It has no branch: once it is deleted, ${lost}; its head is 0123456.`);
  });

  it('ends the note without a head', () => {
    expect(keptNote({ detached: true, head: null }, NO_BASE)).toBe('It has no branch: once it is deleted, its commits become unreachable.');
  });
});
