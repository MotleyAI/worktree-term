import type { ClaudeSession, MemoryLimits, Preset, Terminal, Worktree } from '../../protocol/index.js';

const RESUME = '--continue';

/** The session a row's glyph resumes: its own host's entry, only for a live, non-prunable worktree without terminals. */
export const rowSession = (
  members: readonly {
    host: number;
    state: { worktrees: readonly Worktree[]; terminals: readonly Terminal[]; sessions: readonly ClaudeSession[] };
  }[],
  row: { host: number; path: string; gone: boolean; prunable: boolean },
): ClaudeSession | null => {
  if (row.gone || row.prunable) return null;
  for (const { host, state } of members) {
    if (host !== row.host || !state.worktrees.some((w) => w.path === row.path)) continue;
    if (state.terminals.some((t) => t.worktree === row.path)) return null;
    return state.sessions.find((s) => s.worktree === row.path) ?? null;
  }
  return null;
};

/** Whether the repo holding the row on its host has a `claudeSessions` entry for its path, terminals, gone and prunable rows included. */
export const hasSessionLog = (
  members: readonly {
    host: number;
    state: { worktrees: readonly Worktree[]; terminals: readonly Terminal[]; sessions: readonly ClaudeSession[] };
  }[],
  row: { host: number; path: string },
): boolean => {
  const holder = members.find(
    ({ host, state }) =>
      host === row.host && (state.worktrees.some((w) => w.path === row.path) || state.terminals.some((t) => t.worktree === row.path)),
  );
  return holder?.state.sessions.some((s) => s.worktree === row.path) ?? false;
};

const pad = (n: number): string => String(n).padStart(2, '0');

/** The glyph's hover text, giving `last` as local `YYYY-MM-DD HH:MM`. */
export const sessionHover = (last: number): string => {
  const d = new Date(last);
  const when = `${String(d.getFullYear())}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return `Claude session · last ${when} · click to resume with claude ${RESUME}`;
};

/** The command resuming a session: the `claude` preset's with ` --continue` and its limits, else `claude --continue`. */
export const resumeCommand = (presets: readonly Preset[] | null): { command: string; memory: MemoryLimits } => {
  const claude = presets?.find((p) => p.name === 'claude');
  const command = claude?.command ?? null;
  if (command === null) return { command: `claude ${RESUME}`, memory: {} };
  return { command: `${command} ${RESUME}`, memory: claude?.memory ?? {} };
};
