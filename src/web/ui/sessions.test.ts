import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ClaudeSession, Preset, Terminal, Worktree } from '../../protocol/index.js';
import { hasSessionLog, resumeCommand, rowSession, sessionHover } from './sessions.js';

const PATH = '/r.wt/a';
const OTHER = '/r.wt/b';
const LAST = Date.UTC(2026, 11, 27, 11, 9);

const worktree = (path = PATH, fields: Partial<Worktree> = {}): Worktree => ({
  path,
  head: null,
  branch: 'b',
  detached: false,
  locked: false,
  prunable: false,
  bare: false,
  main: false,
  ...fields,
});

const terminal = (path = PATH, fields: Partial<Terminal> = {}): Terminal => ({
  termId: 1,
  worktree: path,
  preset: 'shell',
  cols: 80,
  rows: 24,
  exit: null,
  unseen: false,
  state: 'idle',
  ...fields,
});

const session = (path = PATH, last = LAST): ClaudeSession => ({ worktree: path, last });

interface State {
  worktrees: readonly Worktree[];
  terminals: readonly Terminal[];
  sessions: readonly ClaudeSession[];
}

const member = (host: number, state: Partial<State> = {}): { host: number; state: State } => ({
  host,
  state: { worktrees: [worktree(), worktree(OTHER)], terminals: [], sessions: [session()], ...state },
});

const row = (fields: Partial<{ host: number; path: string; gone: boolean; prunable: boolean }> = {}) => ({
  host: 0,
  path: PATH,
  gone: false,
  prunable: false,
  ...fields,
});

describe('rowSession', () => {
  it('gives the entry of a worktree without terminals', () => {
    expect(rowSession([member(0)], row())).toEqual(session());
  });

  it('gives none for a worktree without an entry', () => {
    expect(rowSession([member(0)], row({ path: OTHER }))).toBeNull();
  });

  it.each([
    ['a running terminal', terminal()],
    ['an exited terminal', terminal(PATH, { exit: { code: 0, signal: null, oom: false } })],
    ['a terminal needing input', terminal(PATH, { state: 'input' })],
  ])('gives none for a worktree with %s, which shows its mark or ring instead', (_name, t) => {
    expect(rowSession([member(0, { terminals: [t] })], row())).toBeNull();
  });

  it('ignores terminals of other worktrees', () => {
    expect(rowSession([member(0, { terminals: [terminal(OTHER)] })], row())).toEqual(session());
  });

  it('gives none for a gone row or a prunable one', () => {
    expect(rowSession([member(0)], row({ gone: true }))).toBeNull();
    expect(rowSession([member(0, { worktrees: [worktree(PATH, { prunable: true })] })], row({ prunable: true }))).toBeNull();
  });

  it('gives each of two rows at the same path its own host’s entry', () => {
    const members = [member(0, { sessions: [] }), member(1, { sessions: [session(PATH, LAST + 60_000)] })];
    expect(rowSession(members, row())).toBeNull();
    expect(rowSession(members, row({ host: 1 }))).toEqual(session(PATH, LAST + 60_000));
  });

  it('gives none for an unknown host', () => {
    expect(rowSession([member(0)], row({ host: 2 }))).toBeNull();
  });
});

describe('hasSessionLog', () => {
  const at = (host: number, path = PATH) => ({ host, path });

  it('is true for a worktree with an entry and no terminals', () => {
    expect(hasSessionLog([member(0)], at(0))).toBe(true);
  });

  it('is true for a worktree with an entry and a terminal', () => {
    expect(hasSessionLog([member(0, { terminals: [terminal()] })], at(0))).toBe(true);
  });

  it('is true for a prunable worktree with an entry', () => {
    expect(hasSessionLog([member(0, { worktrees: [worktree(PATH, { prunable: true })] })], at(0))).toBe(true);
  });

  it('is true for a gone worktree, held by its terminal, with an entry', () => {
    expect(hasSessionLog([member(0, { worktrees: [worktree(OTHER)], terminals: [terminal()] })], at(0))).toBe(true);
  });

  it('is false for a worktree without an entry', () => {
    expect(hasSessionLog([member(0)], at(0, OTHER))).toBe(false);
  });

  it('is false while the repo has no entries, as before its first claudeSessions', () => {
    expect(hasSessionLog([member(0, { sessions: [] })], at(0))).toBe(false);
  });

  it('looks up each of two rows at the same path on its own host', () => {
    const members = [member(0, { sessions: [] }), member(1)];
    expect(hasSessionLog(members, at(0))).toBe(false);
    expect(hasSessionLog(members, at(1))).toBe(true);
  });

  it('looks only in the repo holding the row', () => {
    const members = [member(0, { sessions: [] }), member(0, { worktrees: [worktree(OTHER)], sessions: [session()] })];
    expect(hasSessionLog(members, at(0))).toBe(false);
  });

  it('prefers the repo listing the worktree over one holding only a terminal at its path', () => {
    const members = [member(0, { worktrees: [], terminals: [terminal()], sessions: [] }), member(0)];
    expect(hasSessionLog(members, at(0))).toBe(true);
  });

  it('is false for an unknown host', () => {
    expect(hasSessionLog([member(0)], at(2))).toBe(false);
  });
});

describe('sessionHover', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    ['UTC', LAST, '2026-12-27 11:09'],
    ['Asia/Kolkata', LAST, '2026-12-27 16:39'],
    ['America/Los_Angeles', LAST, '2026-12-27 03:09'],
    ['Asia/Tokyo', Date.UTC(2026, 11, 31, 23, 30), '2027-01-01 08:30'],
    ['UTC', Date.UTC(2026, 0, 5, 3, 4), '2026-01-05 03:04'],
  ])('in %s gives the local time of %s as %s', (zone, last, shown) => {
    vi.stubEnv('TZ', zone);
    expect(sessionHover(last)).toBe(`Claude session · last ${shown} · click to resume with claude --continue`);
  });
});

describe('resumeCommand', () => {
  const claude = (fields: Partial<Preset> = {}): Preset => ({ name: 'claude', command: 'claude --model opus', ...fields });
  const shell: Preset = { name: 'shell', command: null };

  it('appends --continue to the claude preset’s command, with its memory limits', () => {
    expect(resumeCommand([shell, claude({ memory: { max: '4G' } })])).toEqual({
      command: 'claude --model opus --continue',
      memory: { max: '4G' },
    });
  });

  it('gives no memory limits for a claude preset without any', () => {
    expect(resumeCommand([claude()])).toEqual({ command: 'claude --model opus --continue', memory: {} });
  });

  it('keeps the longest preset command whole', () => {
    const long = `claude ${'x'.repeat(4089)}`;
    expect(resumeCommand([claude({ command: long })]).command).toBe(`${long} --continue`);
  });

  it.each([
    ['no claude preset', [shell]],
    ['a claude preset without a command', [claude({ command: null, memory: { max: '4G' } })]],
    ['only a preset named Claude', [claude({ name: 'Claude' })]],
    ['no presets yet', null],
  ])('falls back to claude --continue without memory limits for %s', (_name, presets) => {
    expect(resumeCommand(presets)).toEqual({ command: 'claude --continue', memory: {} });
  });
});
