import { describe, expect, it } from 'vitest';
import type { Preset, Terminal } from '../protocol/index.js';
import { DEFAULT_PRESETS, terminal } from '../../test/support/fake-hub-socket.js';
import { sessionCommand, type SessionTarget } from './command.js';

const WT = '/r/wt';
const SAVED: SessionTarget = { saved: true, terminals: [] };
const UNSAVED: SessionTarget = { saved: false, terminals: [] };

const command = (
  options: Parameters<typeof sessionCommand>[2],
  target: SessionTarget = UNSAVED,
  presets: readonly Preset[] = DEFAULT_PRESETS,
): string | null => sessionCommand(presets, target, options).command;

const withTerminals = (...terminals: Terminal[]): SessionTarget => ({ saved: true, terminals });

describe('sessionCommand', () => {
  it('runs the claude preset by default, with its memory limits', () => {
    expect(sessionCommand(DEFAULT_PRESETS, UNSAVED, {})).toEqual({
      preset: { name: 'claude', command: 'claude', memory: { high: '2G', max: '3G' } },
      command: 'claude',
    });
  });

  it('runs a named preset', () => {
    expect(sessionCommand(DEFAULT_PRESETS, UNSAVED, { preset: 'codex' })).toEqual({
      preset: { name: 'codex', command: 'codex' },
      command: 'codex',
    });
  });

  it('runs a preset without a command as no command', () => {
    expect(command({ preset: 'shell' })).toBeNull();
  });

  it('refuses an unknown preset, listing the presets', () => {
    expect(() => command({ preset: 'nope' })).toThrow(/nope.*shell.*claude.*codex|shell.*claude.*codex.*nope/);
  });

  it('appends the prompt as one single-quoted argument', () => {
    expect(command({ prompt: "fix it's bug" })).toBe(String.raw`claude 'fix it'\''s bug'`);
  });

  it('quotes shell metacharacters in the prompt', () => {
    expect(command({ prompt: '$(rm -rf ~); `x` "y" \\z' })).toBe(`claude '$(rm -rf ~); \`x\` "y" \\z'`);
  });

  it('appends --continue, then the prompt, to resume', () => {
    expect(command({ resume: true, prompt: 'go on' }, SAVED)).toBe("claude --continue 'go on'");
  });

  it('resumes without a prompt', () => {
    expect(command({ resume: true }, SAVED)).toBe('claude --continue');
  });

  it('treats resume false like no resume', () => {
    expect(command({ resume: false }, UNSAVED)).toBe('claude');
  });

  it('refuses to resume without a saved session', () => {
    expect(() => command({ resume: true }, UNSAVED)).toThrow(/no saved session/i);
  });

  it('refuses to resume while saved sessions are not known yet', () => {
    expect(() => command({ resume: true }, { saved: null, terminals: [] })).toThrow(/not known yet/i);
  });

  it('refuses to resume beside a running claude terminal, naming it', () => {
    const target = withTerminals(terminal(7, WT, 'claude'));
    expect(() => command({ resume: true }, target)).toThrow(/\b7\b/);
  });

  it('resumes beside a claude terminal that has exited', () => {
    expect(command({ resume: true }, withTerminals(terminal(7, WT, 'claude', true)))).toBe('claude --continue');
  });

  it('resumes beside a running shell', () => {
    expect(command({ resume: true }, withTerminals(terminal(3, WT, 'shell')))).toBe('claude --continue');
  });

  it('refuses to resume with another preset', () => {
    expect(() => command({ resume: true, preset: 'codex' }, SAVED)).toThrow(/resume|claude/i);
  });

  it.each([
    ['a prompt', { preset: 'shell', prompt: 'hi' }],
    ['resume', { preset: 'shell', resume: true }],
  ])('refuses %s for a preset without a command', (_what, options) => {
    expect(() => command(options, SAVED)).toThrow(/shell/);
  });

  it('refuses a prompt for a custom preset without a command', () => {
    expect(() => command({ preset: 'bare', prompt: 'hi' }, UNSAVED, [{ name: 'bare', command: null }, ...DEFAULT_PRESETS])).toThrow(/bare/);
  });

  it('accepts a command of exactly 8192 characters', () => {
    const prompt = 'p'.repeat(8192 - "claude ''".length);
    expect(command({ prompt })).toHaveLength(8192);
  });

  it('refuses a command longer than 8192 characters', () => {
    const justOver = 'p'.repeat(8192 - "claude ''".length + 1);
    const long = 'p'.repeat(9000);
    expect(() => command({ prompt: justOver })).toThrow(/8192/);
    expect(() => command({ prompt: long })).toThrow(/8192/);
  });

  it("counts each quoted ' towards the limit", () => {
    const quotes = "'".repeat(2048);
    expect(() => command({ prompt: quotes })).toThrow(/8192/);
  });
});
