import { describe, expect, it } from 'vitest';
import type { ChangeStatus, Worktree } from '../../protocol/index.js';
import { CHANGE_GLYPHS, changeHover, changeIcon, rowChange } from './changes.js';

const PATH = '/r.wt/x';

const change = (fields: Partial<ChangeStatus> = {}): ChangeStatus => ({
  worktree: PATH,
  id: 'dev-1-foo',
  state: 'active',
  tasks: { done: 7, total: 9 },
  ...fields,
});

const settled = (state: Exclude<ChangeStatus['state'], 'active'>, id = 'dev-1-foo'): ChangeStatus => change({ id, state, tasks: null });

const worktree = (fields: Partial<Worktree> = {}): Worktree => ({
  path: PATH,
  head: 'a'.repeat(40),
  branch: 'egor/dev-1-foo',
  detached: false,
  locked: false,
  prunable: false,
  bare: false,
  main: false,
  ...fields,
});

describe('changeHover', () => {
  it.each([
    [change(), 'dev-1-foo · in progress · 7/9 tasks'],
    [change({ tasks: { done: 0, total: 0 } }), 'dev-1-foo · in progress · no tasks'],
    [change({ tasks: { done: 0, total: 3 } }), 'dev-1-foo · in progress · 0/3 tasks'],
    [change({ tasks: { done: 1, total: 1 } }), 'dev-1-foo · in progress · 1/1 tasks'],
    [settled('uncommitted'), 'dev-1-foo · archived · not committed'],
    [settled('unpushed', 'dev-2-bar'), 'dev-2-bar · archived · not pushed'],
    [settled('archived'), 'dev-1-foo · archived'],
    [settled('conflict'), 'dev-1-foo · active and archived both present'],
  ])('shows %o as %j', (status, line) => {
    expect(changeHover(status)).toBe(line);
  });
});

describe('changeIcon', () => {
  it.each([
    [change(), 'tasklist', 'blue'],
    [settled('uncommitted'), 'archive', 'amber'],
    [settled('unpushed'), 'archive', 'amber'],
    [settled('archived'), 'archive', 'purple'],
    [settled('conflict'), 'alert', 'red'],
  ] as const)('shows %o as the %s glyph in %s', (status, glyph, tone) => {
    expect(changeIcon(status)).toEqual({ glyph, tone });
  });

  it('has a 16 px Octicons path for every glyph', () => {
    expect(Object.keys(CHANGE_GLYPHS).sort()).toEqual(['alert', 'archive', 'tasklist']);
    for (const path of Object.values(CHANGE_GLYPHS)) expect(path).toMatch(/^M[\d.]/);
  });
});

describe('rowChange', () => {
  const OTHER = '/r.wt/y';
  const members = [
    { host: 0, state: { worktrees: [worktree(), worktree({ path: OTHER })], changes: [change()] } },
    { host: 1, state: { worktrees: [worktree()], changes: [settled('archived')] } },
  ];

  it('gives each of two rows at the same path its own host’s status', () => {
    expect(rowChange(members, { host: 0, path: PATH })?.state).toBe('active');
    expect(rowChange(members, { host: 1, path: PATH })?.state).toBe('archived');
  });

  it('finds none for a worktree without an entry', () => {
    expect(rowChange(members, { host: 0, path: OTHER })).toBeNull();
  });

  it('finds none for a gone row or an unknown host', () => {
    expect(rowChange(members, { host: 0, path: '/r.wt/gone' })).toBeNull();
    expect(rowChange(members, { host: 2, path: PATH })).toBeNull();
  });

  it('finds none for a detached row, whatever the list holds', () => {
    const detached = [{ host: 0, state: { worktrees: [worktree({ branch: null, detached: true })], changes: [change()] } }];
    expect(rowChange(detached, { host: 0, path: PATH })).toBeNull();
  });
});
