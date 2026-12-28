import { describe, expect, it } from 'vitest';
import { configDirOf, projectDirName } from './paths.js';

const HOME = '/home/u';

describe('projectDirName', () => {
  it.each([
    ['/home/u/GitHub/app.worktrees/egor__dev-1_x', '-home-u-GitHub-app-worktrees-egor--dev-1-x'],
    ['/r/a', '-r-a'],
    ['/r/café', '-r-caf-'],
    ['/r/A9 z~', '-r-A9-z-'],
  ])('names %s %s', (path, name) => {
    expect(projectDirName(path)).toBe(name);
  });

  it('replaces each UTF-16 code unit, so a character outside the BMP gives two dashes', () => {
    expect(projectDirName('/r/\u{1F600}')).toBe('-r---');
  });

  it('keeps a name of exactly 200 characters whole', () => {
    const path = `/${'a'.repeat(199)}`;
    expect(projectDirName(path)).toBe(`-${'a'.repeat(199)}`);
  });

  // Expected names computed with Claude Code 2.1.322's own function.
  it('hashes a name of 201 characters', () => {
    expect(projectDirName(`/${'a'.repeat(200)}`)).toBe(`-${'a'.repeat(199)}-b6ymvl`);
  });

  it('takes the absolute value of a negative hash', () => {
    expect(projectDirName(`/${'b'.repeat(200)}`)).toBe(`-${'b'.repeat(199)}-86ms41`);
  });

  it('matches Claude Code for a real long worktree path', () => {
    const path =
      '/home/james/GitHub/worktree-term.worktrees/egor__dev-2840-worktree-term-a-worktree-with-no-terminals-but-a-saved-claude-session-shows-a-glyph-where-the-terminals-ring-would-be-so-claude-continue-will-pick-it-up';
    expect(projectDirName(path)).toBe(
      '-home-james-GitHub-worktree-term-worktrees-egor--dev-2840-worktree-term-a-worktree-with-no-terminals-but-a-saved-claude-session-shows-a-glyph-where-the-terminals-ring-would-be-so-claude-continue-will--10588e',
    );
  });

  it('hashes the path, not the replaced name', () => {
    const dots = `/${'.'.repeat(200)}`;
    const dashes = `/${'-'.repeat(200)}`;
    expect(projectDirName(dots).slice(0, 200)).toBe(projectDirName(dashes).slice(0, 200));
    expect(projectDirName(dots)).not.toBe(projectDirName(dashes));
  });
});

describe('configDirOf', () => {
  it('takes an absolute CLAUDE_CONFIG_DIR', () => {
    expect(configDirOf({ CLAUDE_CONFIG_DIR: '/cfg' }, HOME)).toEqual({ ok: true, dir: '/cfg' });
  });

  it('falls back to <home>/.claude when unset', () => {
    expect(configDirOf({}, HOME)).toEqual({ ok: true, dir: '/home/u/.claude' });
    expect(configDirOf({ CLAUDE_CONFIG_DIR: undefined }, HOME)).toEqual({ ok: true, dir: '/home/u/.claude' });
  });

  it('falls back to <home>/.claude when empty', () => {
    expect(configDirOf({ CLAUDE_CONFIG_DIR: '' }, HOME)).toEqual({ ok: true, dir: '/home/u/.claude' });
  });

  it.each(['cfg', './cfg', '~/cfg'])('refuses the relative CLAUDE_CONFIG_DIR %s, naming it', (value) => {
    const result = configDirOf({ CLAUDE_CONFIG_DIR: value }, HOME);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain('CLAUDE_CONFIG_DIR');
      expect(result.error).toContain(value);
    }
  });
});
