import { describe, expect, it } from 'vitest';
import type { ChangeStatus, Worktree } from '../../protocol/index.js';
import {
  CHANGE_FILTERS,
  CHANGE_GLYPHS,
  CHANGE_KINDS,
  CIRCLE_SLASH,
  changeHover,
  changeIcon,
  changeKind,
  rowChange,
  rowKind,
  usesOpenSpec,
  type ChangeKind,
} from './changes.js';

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

describe('changeKind', () => {
  it.each([
    [change(), 'active'],
    [settled('uncommitted'), 'local'],
    [settled('unpushed'), 'local'],
    [settled('archived'), 'archived'],
    [settled('conflict'), 'conflict'],
    [null, 'none'],
  ] as const)('gives %o the kind %s', (status, kind) => {
    expect(changeKind(status)).toBe(kind);
  });
});

describe('rowKind', () => {
  const OTHER = '/r.wt/y';
  const DETACHED = '/r.wt/d';
  const BOX = '/srv/app.w/fix';
  const members = [
    {
      host: 0,
      state: {
        worktrees: [worktree(), worktree({ path: OTHER }), worktree({ path: DETACHED, branch: null, detached: true })],
        changes: [settled('archived'), change({ worktree: DETACHED })],
      },
    },
    { host: 1, state: { worktrees: [worktree({ path: BOX, branch: 'fix' })], changes: [] } },
  ];

  it('is the kind of the row’s change icon', () => {
    expect(rowKind(members, { host: 0, path: PATH })).toBe('archived');
  });

  it.each([
    ['a row without an entry', { host: 0, path: OTHER }],
    ['a detached row', { host: 0, path: DETACHED }],
    ['a gone row', { host: 0, path: '/r.wt/gone' }],
    ['a row of a clone without OpenSpec', { host: 1, path: BOX }],
    ['a row of a host the tab does not hold', { host: 2, path: PATH }],
  ])('is none for %s', (_name, row) => {
    expect(rowKind(members, row)).toBe('none');
  });
});

describe('usesOpenSpec', () => {
  const member = (openspec: boolean) => ({ host: 0, state: { openspec } });

  it('holds while any member has openspec true', () => {
    expect(usesOpenSpec([member(false), member(true)])).toBe(true);
    expect(usesOpenSpec([member(true)])).toBe(true);
  });

  it('does not hold while no member has it, or without members', () => {
    expect(usesOpenSpec([member(false), member(false)])).toBe(false);
    expect(usesOpenSpec([])).toBe(false);
  });
});

describe('CHANGE_FILTERS', () => {
  it('lists the five kinds in toggle order', () => {
    expect(CHANGE_KINDS).toEqual(['active', 'local', 'archived', 'conflict', 'none']);
    expect(Object.keys(CHANGE_FILTERS).sort()).toEqual([...CHANGE_KINDS].sort());
  });

  it.each<[ChangeKind, string, string, string]>([
    ['active', 'tasklist', 'blue', 'Show only worktrees whose change is in progress'],
    ['local', 'archive', 'amber', 'Show only worktrees whose change is archived but not committed or not pushed'],
    ['archived', 'archive', 'purple', 'Show only worktrees whose change is archived'],
    ['conflict', 'alert', 'red', 'Show only worktrees whose change is both active and archived'],
    ['none', 'circleSlash', 'text', 'Show only worktrees without a change icon'],
  ])('shows %s with the %s glyph, %s when on, and its hover text', (kind, glyph, tone, hover) => {
    expect(CHANGE_FILTERS[kind]).toEqual({ glyph, tone, hover });
  });

  it('matches each icon’s glyph and colour to the icon of the states it lists', () => {
    for (const state of ['active', 'uncommitted', 'unpushed', 'archived', 'conflict'] as const) {
      const status = state === 'active' ? change() : settled(state);
      const { glyph, tone } = CHANGE_FILTERS[changeKind(status)];
      expect({ glyph, tone }).toEqual(changeIcon(status));
    }
  });

  it('has a 16 px Octicons path for the circle-slash glyph', () => {
    expect(CIRCLE_SLASH).toMatch(/^M[\d.]/);
    expect(Object.values(CHANGE_GLYPHS)).not.toContain(CIRCLE_SLASH);
  });
});
