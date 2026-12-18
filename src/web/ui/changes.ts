import type { ChangeStatus, Worktree } from '../../protocol/index.js';

export type ChangeGlyph = 'tasklist' | 'archive' | 'alert';
export type ChangeTone = 'blue' | 'amber' | 'purple' | 'red';

const ICONS: Record<ChangeStatus['state'], { glyph: ChangeGlyph; tone: ChangeTone }> = {
  active: { glyph: 'tasklist', tone: 'blue' },
  uncommitted: { glyph: 'archive', tone: 'amber' },
  unpushed: { glyph: 'archive', tone: 'amber' },
  archived: { glyph: 'archive', tone: 'purple' },
  conflict: { glyph: 'alert', tone: 'red' },
};

const SETTLED: Record<Exclude<ChangeStatus['state'], 'active'>, string> = {
  uncommitted: 'archived · not committed',
  unpushed: 'archived · not pushed',
  archived: 'archived',
  conflict: 'active and archived both present',
};

/** The icon's hover line, e.g. `dev-1-foo · in progress · 7/9 tasks`. */
export const changeHover = (change: ChangeStatus): string => {
  if (change.state !== 'active') return `${change.id} · ${SETTLED[change.state]}`;
  const { done, total } = change.tasks ?? { done: 0, total: 0 };
  const progress = total === 0 ? 'no tasks' : `${String(done)}/${String(total)} tasks`;
  return `${change.id} · in progress · ${progress}`;
};

/** The glyph and colour of a change icon. */
export const changeIcon = (change: ChangeStatus): { glyph: ChangeGlyph; tone: ChangeTone } => ICONS[change.state];

/** The change status of a row's worktree, from its own host's member holding it; null when detached, gone or without one. */
export const rowChange = (
  members: readonly { host: number; state: { worktrees: readonly Worktree[]; changes: readonly ChangeStatus[] } }[],
  row: { host: number; path: string },
): ChangeStatus | null => {
  for (const { host, state } of members) {
    const worktree = host === row.host ? state.worktrees.find((w) => w.path === row.path) : undefined;
    if (worktree === undefined) continue;
    if (worktree.detached) return null;
    return state.changes.find((c) => c.worktree === row.path) ?? null;
  }
  return null;
};

/** A row's change icon kind for the change filters; `local` is archived but not committed or not pushed. */
export type ChangeKind = 'active' | 'local' | 'archived' | 'conflict' | 'none';

/** The change filter toggles' order. */
export const CHANGE_KINDS: readonly ChangeKind[] = ['active', 'local', 'archived', 'conflict', 'none'];

const KINDS: Record<ChangeStatus['state'], Exclude<ChangeKind, 'none'>> = {
  active: 'active',
  uncommitted: 'local',
  unpushed: 'local',
  archived: 'archived',
  conflict: 'conflict',
};

/** The kind of a row showing `change`'s icon, `none` without one. */
export const changeKind = (change: ChangeStatus | null): ChangeKind => (change === null ? 'none' : KINDS[change.state]);

/** The kind of the icon a row shows. */
export const rowKind = (...args: Parameters<typeof rowChange>): ChangeKind => changeKind(rowChange(...args));

/** Whether a member of the tab reports a worktree with an `openspec/` directory. */
export const usesOpenSpec = (members: readonly { state: { openspec: boolean } }[]): boolean => members.some((m) => m.state.openspec);

export type FilterGlyph = ChangeGlyph | 'circleSlash';
export type FilterTone = ChangeTone | 'text';

/** Each change filter toggle's glyph, colour when on, and hover text. */
export const CHANGE_FILTERS: Record<ChangeKind, { glyph: FilterGlyph; tone: FilterTone; hover: string }> = {
  active: { glyph: 'tasklist', tone: 'blue', hover: 'Show only worktrees whose change is in progress' },
  local: { glyph: 'archive', tone: 'amber', hover: 'Show only worktrees whose change is archived but not committed or not pushed' },
  archived: { glyph: 'archive', tone: 'purple', hover: 'Show only worktrees whose change is archived' },
  conflict: { glyph: 'alert', tone: 'red', hover: 'Show only worktrees whose change is both active and archived' },
  none: { glyph: 'circleSlash', tone: 'text', hover: 'Show only worktrees without a change icon' },
};

/** Octicons (MIT) 16 px `circle-slash` path. */
export const CIRCLE_SLASH =
  'M8 0a8 8 0 1 1 0 16A8 8 0 0 1 8 0ZM3.965 13.096a6.5 6.5 0 0 0 9.131-9.131ZM1.5 8a6.474 6.474 0 0 0 1.404 4.035l9.131-9.131A6.499 6.499 0 0 0 1.5 8Z';

/** Octicons (MIT) 16 px paths of each glyph. */
export const CHANGE_GLYPHS: Record<ChangeGlyph, string> = {
  tasklist:
    'M2 2h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1H2a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1Zm4.655 8.595a.75.75 0 0 1 0 1.06L4.03 14.28a.75.75 0 0 1-1.06 0l-1.5-1.5a.749.749 0 0 1 .326-1.275.749.749 0 0 1 .734.215l.97.97 2.095-2.095a.75.75 0 0 1 1.06 0ZM9.75 2.5h5.5a.75.75 0 0 1 0 1.5h-5.5a.75.75 0 0 1 0-1.5Zm0 5h5.5a.75.75 0 0 1 0 1.5h-5.5a.75.75 0 0 1 0-1.5Zm0 5h5.5a.75.75 0 0 1 0 1.5h-5.5a.75.75 0 0 1 0-1.5Zm-7.25-9v3h3v-3Z',
  archive:
    'M0 2.75C0 1.784.784 1 1.75 1h12.5c.966 0 1.75.784 1.75 1.75v1.5A1.75 1.75 0 0 1 14.25 6H1.75A1.75 1.75 0 0 1 0 4.25ZM1.75 7a.75.75 0 0 1 .75.75v5.5c0 .138.112.25.25.25h10.5a.25.25 0 0 0 .25-.25v-5.5a.75.75 0 0 1 1.5 0v5.5A1.75 1.75 0 0 1 13.25 15H2.75A1.75 1.75 0 0 1 1 13.25v-5.5A.75.75 0 0 1 1.75 7Zm0-4.5a.25.25 0 0 0-.25.25v1.5c0 .138.112.25.25.25h12.5a.25.25 0 0 0 .25-.25v-1.5a.25.25 0 0 0-.25-.25ZM6.25 8h3.5a.75.75 0 0 1 0 1.5h-3.5a.75.75 0 0 1 0-1.5Z',
  alert:
    'M6.457 1.047c.659-1.234 2.427-1.234 3.086 0l6.082 11.378A1.75 1.75 0 0 1 14.082 15H1.918a1.75 1.75 0 0 1-1.543-2.575Zm1.763.707a.25.25 0 0 0-.44 0L1.698 13.132a.25.25 0 0 0 .22.368h12.164a.25.25 0 0 0 .22-.368Zm.53 3.996v2.5a.75.75 0 0 1-1.5 0v-2.5a.75.75 0 0 1 1.5 0ZM9 11a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z',
};
