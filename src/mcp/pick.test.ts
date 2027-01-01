import { describe, expect, it } from 'vitest';
import type { Worktree } from '../protocol/index.js';
import { worktree } from '../../test/support/fake-hub-socket.js';
import { filterWorktrees, pickWorktree, type Found, type Survey, type Unread } from './pick.js';

const HOSTS = [
  { idx: 0, name: 'laptop' },
  { idx: 1, name: 'box' },
];

const found = (host: number, repo: string, wt: Worktree): Found => ({
  hostIdx: host,
  host: HOSTS[host]?.name ?? 'unknown',
  repo,
  worktree: wt,
  starred: false,
  saved: null,
  terminals: [],
});

const survey = (entries: Found[], unread: Unread[] = []): Survey => ({ hosts: HOSTS, found: entries, unread });

const APP = found(0, '/src/app', worktree('/src/app-x', 'feature/x'));
const APP_MAIN = found(0, '/src/app', worktree('/src/app', 'main', { main: true }));
const LIB_MAIN = found(0, '/src/lib', worktree('/src/lib', 'main', { main: true }));
const BOX_X = found(1, '/home/u/app', worktree('/home/u/app-x', 'feature/x'));
const DOWN: Unread = { host: 'box', repo: null, cause: 'down: ssh: Could not resolve hostname box' };

describe('pickWorktree', () => {
  it('picks the one worktree on the branch', () => {
    expect(pickWorktree(survey([APP, APP_MAIN, LIB_MAIN]), { branch: 'feature/x' })).toEqual({ found: APP, unread: [] });
  });

  it('picks a main worktree', () => {
    expect(pickWorktree(survey([APP, APP_MAIN]), { branch: 'main' }).found).toBe(APP_MAIN);
  });

  it.each(['feature', 'Feature/X', 'feature/x ', 'x'])('matches the branch exactly, never %j', (branch) => {
    const read = survey([APP]);
    expect(() => pickWorktree(read, { branch })).toThrow(/no worktree/i);
  });

  it('says no worktree has the branch, naming it', () => {
    const read = survey([APP]);
    expect(() => pickWorktree(read, { branch: 'nope' })).toThrow(/no worktree.*nope|nope.*no worktree/i);
  });

  it('never picks a detached worktree', () => {
    const detached = found(0, '/src/app', worktree('/src/app-d', null));
    const read = survey([detached]);
    expect(() => pickWorktree(read, { branch: 'feature/x' })).toThrow(/no worktree/i);
  });

  it.each([
    ['bare', { bare: true }],
    ['prunable', { prunable: true }],
  ] as const)('never picks a %s worktree', (_what, flags) => {
    const odd = found(0, '/src/app', worktree('/src/app-o', 'feature/x', flags));
    const read = survey([odd]);
    expect(() => pickWorktree(read, { branch: 'feature/x' })).toThrow(/no worktree/i);
  });

  it('refuses a branch in two repos, listing each candidate with host, repo and path', () => {
    const error = catchError(() => pickWorktree(survey([APP_MAIN, LIB_MAIN]), { branch: 'main' }));
    for (const part of ['laptop', '/src/app', '/src/lib']) expect(error).toContain(part);
    expect(error).not.toContain('\n');
  });

  it('narrows by the last segment of the repo path', () => {
    expect(pickWorktree(survey([APP_MAIN, LIB_MAIN]), { branch: 'main', repo: 'lib' }).found).toBe(LIB_MAIN);
  });

  it('narrows by the absolute repo path', () => {
    expect(pickWorktree(survey([APP_MAIN, LIB_MAIN]), { branch: 'main', repo: '/src/app' }).found).toBe(APP_MAIN);
  });

  it('matches a repo segment exactly', () => {
    const read = survey([APP_MAIN, LIB_MAIN]);
    expect(() => pickWorktree(read, { branch: 'main', repo: 'li' })).toThrow(/no worktree/i);
  });

  it('refuses a branch on two hosts, listing both', () => {
    const error = catchError(() => pickWorktree(survey([APP, BOX_X]), { branch: 'feature/x' }));
    for (const part of ['laptop', 'box', '/src/app-x', '/home/u/app-x']) expect(error).toContain(part);
  });

  it('narrows by host name', () => {
    expect(pickWorktree(survey([APP, BOX_X]), { branch: 'feature/x', host: 'box' }).found).toBe(BOX_X);
  });

  it('refuses an unknown host, listing the host names', () => {
    const error = catchError(() => pickWorktree(survey([APP]), { branch: 'feature/x', host: 'nope' }));
    expect(error).toContain('nope');
    expect(error).toContain('laptop');
    expect(error).toContain('box');
  });

  it('refuses a named host that is unread, giving its cause', () => {
    const read = survey([APP], [DOWN]);
    expect(() => pickWorktree(read, { branch: 'feature/x', host: 'box' })).toThrow(/ssh: Could not resolve hostname box/);
  });

  it('acts on a unique match while a host is unread, naming it', () => {
    expect(pickWorktree(survey([APP], [DOWN]), { branch: 'feature/x' })).toEqual({ found: APP, unread: [DOWN] });
  });

  it('names no unread host when the host was given', () => {
    expect(pickWorktree(survey([APP], [DOWN]), { branch: 'feature/x', host: 'laptop' })).toEqual({ found: APP, unread: [] });
  });

  it('names unread hosts when no worktree matches', () => {
    const read = survey([APP], [DOWN]);
    expect(() => pickWorktree(read, { branch: 'nope' })).toThrow(/no worktree.*box.*Could not resolve/i);
  });

  it('names an unread repo of a host it otherwise read', () => {
    const failed: Unread = { host: 'laptop', repo: '/src/gone', cause: '/src/gone is not a git repository' };
    expect(pickWorktree(survey([APP], [failed]), { branch: 'feature/x' }).unread).toEqual([failed]);
  });
});

describe('filterWorktrees', () => {
  it('keeps every worktree without a filter, detached ones included', () => {
    const detached = found(0, '/src/app', worktree('/src/app-d', null));
    expect(filterWorktrees(survey([APP, detached, BOX_X]), {})).toEqual([APP, detached, BOX_X]);
  });

  it('keeps one repo', () => {
    expect(filterWorktrees(survey([APP, APP_MAIN, LIB_MAIN]), { repo: 'app' })).toEqual([APP, APP_MAIN]);
  });

  it('keeps one host', () => {
    expect(filterWorktrees(survey([APP, BOX_X]), { host: 'box' })).toEqual([BOX_X]);
  });

  it('refuses an unknown host, listing the host names', () => {
    const read = survey([APP]);
    expect(() => filterWorktrees(read, { host: 'nope' })).toThrow(/laptop.*box|box.*laptop/);
  });
});

const catchError = (run: () => unknown): string => {
  try {
    run();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error('did not throw');
};
