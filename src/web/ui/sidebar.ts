import type { Terminal, Worktree } from '../../protocol/index.js';
import { SHORT_HEAD, worktreeLabel } from '../client/index.js';
import { CHANGE_KINDS, type ChangeKind } from './changes.js';

export { worktreeLabel };

/** One sidebar entry. */
export interface SidebarEntry {
  path: string;
  label: string;
  prunable: boolean;
  /** No longer listed by git, kept while it has terminals. */
  gone: boolean;
  checked: boolean;
  /** Has at least one terminal, in any state. */
  hasTerminals: boolean;
}

/** The sidebar's filter switches: "Starred" shows checked worktrees, "Open" worktrees with terminals. */
export interface WorktreeFilter {
  checked: boolean;
  open: boolean;
}

export type FilterSwitch = keyof WorktreeFilter;

/** A stored per-tab on/off setting: a filter switch or the session log filter. */
export type StoredSwitch = FilterSwitch | 'session';

/** One switch's setting per repo key, stored as the switch's name; a repo without an entry has it off. */
export type RepoFilters = Readonly<Record<string, string>>;

/** Each repo's name search by repo key; a repo without an entry searches nothing. */
export type RepoSearches = Readonly<Record<string, string>>;

/** Each tab's change filter kinds that are on, in toggle order, by tab key; a tab without an entry has every kind off. */
export type RepoChangeFilters = Readonly<Record<string, readonly ChangeKind[]>>;

/** The change filter kinds that are on and how to tell a row's kind; no kind on lists every row. */
export interface ChangeFilter {
  on: readonly ChangeKind[];
  kindOf: (row: RowId) => ChangeKind;
}

/** Whether the session log filter is on and how to tell whether a row has a session log. */
export interface SessionFilter {
  on: boolean;
  has: (row: RowId) => boolean;
}

/** The filters that play no part in the default selection. */
export interface ListFilters {
  changes?: ChangeFilter;
  session?: SessionFilter;
}

/** `record` with the repo `key` set to `value`; null drops its entry. */
const withEntry = (record: Readonly<Record<string, string>>, key: string, value: string | null): Readonly<Record<string, string>> => {
  const rest = Object.fromEntries(Object.entries(record).filter(([k]) => k !== key));
  return value === null ? rest : { ...rest, [key]: value };
};

/** Whether the switch `which` is on in the repo `key`, given that switch's settings. */
export const isFilterOn = (filters: RepoFilters, key: string, which: StoredSwitch): boolean => filters[key] === which;

/** `filters` of the switch `which` with the repo `key` set to `on`; off drops its entry. */
export const withFilter = (filters: RepoFilters, key: string, which: StoredSwitch, on: boolean): RepoFilters =>
  withEntry(filters, key, on ? which : null);

/** The name search of the repo `key`. */
export const searchOf = (searches: RepoSearches, key: string): string => searches[key] ?? '';

/** `searches` with the repo `key` set to `search`; an empty search drops its entry. */
export const withSearch = (searches: RepoSearches, key: string, search: string): RepoSearches =>
  withEntry(searches, key, search === '' ? null : search);

/** The change filter kinds that are on in the tab `key`. */
export const changeFilterOf = (filters: RepoChangeFilters, key: string): readonly ChangeKind[] => filters[key] ?? [];

/** `filters` with `kind` turned `on` in the tab `key`; a tab left with no kind on loses its entry. */
export const withChangeFilter = (filters: RepoChangeFilters, key: string, kind: ChangeKind, on: boolean): RepoChangeFilters => {
  const current = changeFilterOf(filters, key);
  const kinds = CHANGE_KINDS.filter((k) => (k === kind ? on : current.includes(k)));
  const rest = Object.fromEntries(Object.entries(filters).filter(([k]) => k !== key));
  return kinds.length === 0 ? rest : { ...rest, [key]: kinds };
};

const KIND_SET: ReadonlySet<unknown> = new Set(CHANGE_KINDS);

const isKindList = (value: unknown): value is ChangeKind[] => Array.isArray(value) && value.every((v) => KIND_SET.has(v));

/** The stored change filters; a malformed value reads as all off, a malformed tab entry as that tab's kinds all off. */
export const parseChangeFilters = (stored: string | null): RepoChangeFilters => {
  let value: unknown;
  try {
    value = JSON.parse(stored ?? '{}');
  } catch (error) {
    if (error instanceof SyntaxError) return {};
    throw error;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, kinds]: [string, unknown]) =>
      isKindList(kinds) && kinds.length > 0 ? [[key, CHANGE_KINDS.filter((k) => kinds.includes(k))]] : [],
    ),
  );
};

/** Whether `label` contains `search`, trimmed, ignoring case; a blank search matches every label. */
export const matchesSearch = (label: string, search: string): boolean => label.toLowerCase().includes(search.trim().toLowerCase());

/** Sidebar width bounds and default, in pixels. */
export const SIDEBAR_WIDTH = { min: 160, max: 640, initial: 260 } as const;

/** `width` rounded and held within the sidebar's bounds. */
export const clampSidebarWidth = (width: number): number => Math.round(Math.min(SIDEBAR_WIDTH.max, Math.max(SIDEBAR_WIDTH.min, width)));

/** A stored sidebar width, or the default when missing or malformed. */
export const parseSidebarWidth = (stored: string | null): number =>
  stored !== null && /^\d{1,5}$/.test(stored) ? clampSidebarWidth(Number(stored)) : SIDEBAR_WIDTH.initial;

const directoryName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

const LABEL_COLLATOR = new Intl.Collator('en', { numeric: true, caseFirst: 'lower' });

/** Label order: natural collation, then plain path comparison. */
const byLabel = (a: SidebarEntry, b: SidebarEntry): number => {
  const labels = LABEL_COLLATOR.compare(a.label, b.label);
  if (labels !== 0) return labels;
  if (a.path === b.path) return 0;
  return a.path < b.path ? -1 : 1;
};

/** The main worktree, then the other listed non-bare worktrees in label order, then vanished ones with terminals in label order. */
export const sidebarEntries = (state: {
  worktrees: readonly Worktree[];
  terminals: readonly Terminal[];
  checked: readonly string[];
}): SidebarEntry[] => {
  const checked = new Set(state.checked);
  const withTerminals = new Set(state.terminals.map((t) => t.worktree));
  const toEntry = (w: Worktree): SidebarEntry => ({
    path: w.path,
    label: worktreeLabel(w),
    prunable: w.prunable,
    gone: false,
    checked: checked.has(w.path),
    hasTerminals: withTerminals.has(w.path),
  });
  const shown = state.worktrees.filter((w) => !w.bare);
  const main = shown.filter((w) => w.main).map(toEntry);
  const others = shown
    .filter((w) => !w.main)
    .map(toEntry)
    .sort(byLabel);
  const listed = new Set(state.worktrees.map((w) => w.path));
  const gone = [...withTerminals]
    .filter((path) => !listed.has(path))
    .map((path): SidebarEntry => ({ path, label: directoryName(path), prunable: false, gone: true, checked: false, hasTerminals: true }))
    .sort(byLabel);
  return [...main, ...others, ...gone];
};

/** Whether every switch that is on shows `entry`. */
const passesFilter = (entry: SidebarEntry, filter: WorktreeFilter): boolean =>
  (!filter.checked || entry.checked) && (!filter.open || entry.hasTerminals);

/** The entries the switches and the name search show; the selected entry is always shown. */
export const visibleWorktrees = (
  entries: readonly SidebarEntry[],
  filter: WorktreeFilter,
  search: string,
  selected: string | null,
): SidebarEntry[] => entries.filter((e) => e.path === selected || (passesFilter(e, filter) && matchesSearch(e.label, search)));

/** The worktree selected without a stored selection: the first the switches show, else the first entry; the search plays no part. */
export const defaultWorktree = (entries: readonly SidebarEntry[], filter: WorktreeFilter): string | null =>
  (visibleWorktrees(entries, filter, '', null)[0] ?? entries[0])?.path ?? null;

/** A worktree identified by its host and path. */
export interface RowId {
  host: number;
  path: string;
}

/** A sidebar entry of one host's worktree. */
export interface SidebarRow extends SidebarEntry {
  host: number;
}

/** A key telling rows of the same path on two hosts apart. */
export const rowKey = (row: RowId): string => `${String(row.host)}\n${row.path}`;

const sameRow = (a: RowId, b: RowId | null): boolean => b !== null && a.host === b.host && a.path === b.path;

/** The member holding a row: on its host, the one listing its worktree, else (a gone row) one with a terminal there. */
export const rowHolder = <M extends { host: number; state: { worktrees: readonly Worktree[]; terminals: readonly Terminal[] } }>(
  members: readonly M[],
  row: RowId,
): M | undefined => {
  const onHost = members.filter(({ host }) => host === row.host);
  return (
    onHost.find(({ state }) => state.worktrees.some((w) => w.path === row.path)) ??
    onHost.find(({ state }) => state.terminals.some((t) => t.worktree === row.path))
  );
};

/** The rows of a group's members in member order, each member's entries in `sidebarEntries` order. */
export const groupRows = (members: readonly { host: number; state: Parameters<typeof sidebarEntries>[0] }[]): SidebarRow[] =>
  members.flatMap(({ host, state }) => sidebarEntries(state).map((entry) => ({ ...entry, host })));

const passesChanges = (row: RowId, changes: ChangeFilter | undefined): boolean =>
  changes === undefined || changes.on.length === 0 || changes.on.includes(changes.kindOf(row));

const passesSession = (row: RowId, session: SessionFilter | undefined): boolean => session === undefined || !session.on || session.has(row);

/** The rows every sidebar filter shows; the selected row is always shown. */
export const visibleRows = <R extends SidebarRow>(
  rows: readonly R[],
  filter: WorktreeFilter,
  search: string,
  selected: RowId | null,
  { changes, session }: ListFilters = {},
): R[] =>
  rows.filter(
    (r) =>
      sameRow(r, selected) ||
      (passesFilter(r, filter) && passesChanges(r, changes) && passesSession(r, session) && matchesSearch(r.label, search)),
  );

/** The row selected without a stored selection: the first the switches show, else the first row; `ListFilters` never reach it. */
export const defaultRow = (rows: readonly SidebarRow[], filter: WorktreeFilter): RowId | null => {
  const row = visibleRows(rows, filter, '', null)[0] ?? rows[0];
  return row === undefined ? null : { host: row.host, path: row.path };
};

/** The refs the daemon compared a worktree's commits with, in order, and the fetches that failed. */
export interface RemovalBases {
  bases: readonly string[];
  fetchFailed: readonly { ref: string; reason: string }[];
}

/** What the daemon reported deleting a worktree would lose. */
export interface RemovalRisks extends RemovalBases {
  ahead: number | null;
  changes: number;
  /** Labels of the running terminals that would be closed. */
  running: readonly string[];
}

const plural = (n: number, one: string, many: string): string => `${String(n)} ${n === 1 ? one : many}`;

/** The bases as "a, b, c or d", each whose fetch failed marked as last fetched; null without any. */
const basesPhrase = ({ bases, fetchFailed }: RemovalBases): string | null => {
  const names = bases.map((base) => (fetchFailed.some((f) => f.ref === base) ? `${base} as last fetched` : base));
  const last = names.pop();
  if (last === undefined) return null;
  return names.length === 0 ? last : `${names.join(', ')} or ${last}`;
};

/** Every reason to confirm deleting a worktree, one sentence each. */
export const removalReasons = (risks: RemovalRisks): string[] => {
  const reasons: string[] = [];
  const bases = basesPhrase(risks);
  if (risks.ahead === null || bases === null) reasons.push('There is no base branch to check that its commits are merged.');
  else if (risks.ahead > 0) {
    const why = risks.fetchFailed.map((f) => `; couldn't compare with a fresh ${f.ref} because the fetch failed: ${f.reason}`).join('');
    reasons.push(`It has ${plural(risks.ahead, 'commit', 'commits')} not in ${bases}${why}.`);
  }
  if (risks.changes > 0)
    reasons.push(`It has ${plural(risks.changes, 'uncommitted change', 'uncommitted changes')}, untracked files included.`);
  if (risks.running.length > 0) reasons.push(`Running terminals will be closed: ${risks.running.join(', ')}.`);
  return reasons;
};

/** What happens to a deleted worktree's commits: kept on its branch, or, detached, unreachable. */
export const keptNote = (worktree: Pick<Worktree, 'detached' | 'head'>, bases: RemovalBases): string => {
  if (!worktree.detached) return 'Its branch is kept.';
  const phrase = basesPhrase(bases);
  const missing = phrase === null ? '' : `not in ${phrase} `;
  const lost = `It has no branch: once it is deleted, its commits ${missing}become unreachable`;
  return worktree.head === null ? `${lost}.` : `${lost}; its head is ${worktree.head.slice(0, SHORT_HEAD)}.`;
};
