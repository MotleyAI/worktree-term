import { batch, computed, effect, signal, untracked } from '@preact/signals';
import type { DiscoveredRepo, HostEntry, Layout, Preset, Terminal, Worktree } from '../../protocol/index.js';
import { hostKey, repoKey, RequestError, type HubClient, type Recalled, type RepoState } from '../client/index.js';
import {
  canAddTab,
  canSplit,
  dividers,
  nameTab,
  neighbour,
  paneRects,
  pruneTo,
  ratioAt,
  selectTab,
  setRatio,
  split,
  successor,
  tabOf,
  terminalTabs,
  termsOf,
  type Divider,
  type Pane,
  type PaneRect,
  type Rect,
  type TerminalTab,
} from '../layout/index.js';
import type { Box, TerminalManager } from '../terminals/index.js';
import { rowKind, usesOpenSpec, type ChangeKind } from './changes.js';
import { cloneStep, initialCloneState, type CloneAction, type CloneState } from './clones.js';
import { closeTargets, needsConfirm } from './closing.js';
import type { EditorFailure } from './editor.js';
import { terminalTakesFocus, type ClaimTrigger, type PageFocus } from './focus.js';
import { hostAction, Latest, offeredRepos, type HostAction } from './hosts.js';
import { keymap, type Action } from './keymap.js';
import { pickerValid, type PickerContext, type PickerOp, type PickerWorld } from './picker.js';
import { hasSessionLog, resumeCommand } from './sessions.js';
import { groupRemoval, orderedGroups, repoGroups, sentTabOrder, type GroupMember, type RepoGroup } from './groups.js';
import {
  changeFilterOf,
  clampSidebarWidth,
  defaultRow,
  groupRows,
  isFilterOn,
  keptNote,
  parseChangeFilters,
  parseSidebarWidth,
  removalReasons,
  searchOf,
  visibleRows,
  withChangeFilter,
  withFilter,
  withSearch,
  type FilterSwitch,
  type RepoChangeFilters,
  type RepoFilters,
  type RepoSearches,
  type RowId,
  type SidebarRow,
  type WorktreeFilter,
} from './sidebar.js';

/** Performance marks around a worktree switch (design D13). */
export const SWITCH_START = 'wtd:switch-start';
export const SWITCH_END = 'wtd:switch-end';
/** Performance marks around one divider-drag pointer move. */
export const DRAG_MOVE = 'wtd:drag-move';
export const DRAG_PAINT = 'wtd:drag-paint';

/** Height of a pane's header above its terminal, in pixels. */
export const PANE_HEADER = 20;

const REPO_KEY = 'wtd.repo';
const WORKTREES_KEY = 'wtd.worktrees';
const FILTER_KEYS: Readonly<Record<FilterSwitch, string>> = { checked: 'wtd.filters', open: 'wtd.openFilters' };
const SEARCHES_KEY = 'wtd.searches';
const CHANGE_FILTERS_KEY = 'wtd.changeFilters';
const SESSION_FILTERS_KEY = 'wtd.sessionFilters';
const SIDEBAR_WIDTH_KEY = 'wtd.sidebarWidth';

const load = (key: string): string | null => localStorage.getItem(key);

/** The string-valued entries of the object stored at `key`. */
const loadRecord = (key: string): Readonly<Record<string, string>> => {
  try {
    const value: unknown = JSON.parse(load(key) ?? '{}');
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
  } catch (error) {
    if (error instanceof SyntaxError) return {};
    throw error;
  }
};

/** Marks `name` just after the first frame painted from now. */
const markAfterPaint = (name: string): void => {
  requestAnimationFrame(() => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      performance.mark(name);
      channel.port1.close();
    };
    channel.port2.postMessage(null);
  });
};

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** An error as the add-repo dialog shows it: the code of a refused request, then its message. */
const describe = (error: unknown): string => (error instanceof RequestError ? `${error.code}: ${error.message}` : message(error));

const sameRow = (a: RowId | null, b: RowId | null): boolean => a !== null && b !== null && a.host === b.host && a.path === b.path;

/** A row shown selected: the worktree, the repo holding it and the key of the tab it was shown in. */
interface MemberRow extends RowId {
  repo: string;
  key: string;
}

/** The `<host>:<repo>` a `busy` group removal names, from its message. */
const busyRepo = (text: string): string | null => /^(\S+) has terminals/.exec(text)?.[1] ?? null;

/** Whether panes show headers: only in a split, where they tell the panes apart. */
export const hasPaneHeaders = (paneCount: number): boolean => paneCount > 1;

/** The box of a pane's terminal: the pane below its header, if it has one. */
export const terminalBoxOf = (rect: Rect, header: boolean): Box => {
  const height = header ? PANE_HEADER : 0;
  return { left: rect.left, top: rect.top + height, width: rect.width, height: Math.max(0, rect.height - height) };
};

/**
 * The focused pane of `tab`: the one last chosen, else the one that took its place, else the first.
 * Records the answer in `records`, so a later close finds its heir.
 */
const resolveFocus = (records: Map<string, { termId: number; root: Pane }>, tab: ShownTab): number | null => {
  const terms = termsOf(tab.root);
  const record = records.get(tab.key);
  let termId = terms[0] ?? null;
  if (record !== undefined) {
    const heir = successor(record.root, record.termId);
    if (terms.includes(record.termId)) termId = record.termId;
    else if (heir !== null && terms.includes(heir)) termId = heir;
  }
  if (termId !== null) records.set(tab.key, { termId, root: tab.root });
  return termId;
};

/** A terminal tab with what its label, marks and panes need. */
export interface ShownTab extends TerminalTab {
  /** The stored name; null labels the tab by `terminal`. */
  name: string | null;
  /** The terminal the tab is labelled by. */
  terminal: Terminal | null;
  /** The tab's live terminals in tab order. */
  terminals: Terminal[];
  /** Index of the tab in the layout; null for a terminal the layout misses. */
  index: number | null;
  /** Identifies the tab for its focused pane. */
  key: string;
  root: Pane;
}

/** Longest tab name. */
export const MAX_TAB_NAME = 64;

/** A tab's label without its exit note and marks: its name, else its terminal's preset and id. */
export const tabLabel = (tab: ShownTab): string => tab.name ?? `${tab.terminal?.preset ?? 'terminal'} ${String(tab.termId)}`;

/** A pane of the shown tab. */
export interface ShownPane extends PaneRect {
  terminal: Terminal | null;
}

export interface CloseRequest {
  host: number;
  repo: string;
  termIds: readonly number[];
}

interface Drag {
  host: number;
  repo: string;
  worktree: string;
  tab: number;
  divider: Divider;
  layout: Layout;
  /** The stored layout the drag started from, as JSON. */
  base: string;
}

interface Picker {
  context: PickerContext;
  index: number;
}

/** What the in-page confirmation asks about. */
export type Confirmation =
  | { t: 'host'; host: HostEntry; action: HostAction; recalled: Recalled | null }
  | {
      t: 'removeRepo';
      label: string;
      names: readonly string[];
      members: readonly { host: number; repo: string }[];
      /** Said instead of asking, for a group holding no listed repo; null otherwise. */
      note: string | null;
    }
  | { t: 'removeWorktree'; host: number; worktree: string; label: string; reasons: readonly string[]; note: string };

/** The worktree context menu, at its viewport position. */
export interface WorktreeMenu {
  host: number;
  worktree: string;
  x: number;
  y: number;
}

/** The add-repo dialog. */
export interface AddRepoDialog {
  host: number;
  /** Repos discovered on the host; null until discovery answers. */
  discovered: readonly DiscoveredRepo[] | null;
  /** Whether discovery runs once the host is connected: none has run yet, or the last one failed. */
  pending: boolean;
  filter: string;
  path: string;
  error: string | null;
}

/** The terminal manager calls the view makes. */
export type ViewTerminals = Pick<
  TerminalManager,
  'has' | 'open' | 'focus' | 'forwardKey' | 'show' | 'sizeFor' | 'selection' | 'paste' | 'onFocus'
>;

/** The page's selection, stored per browser, and what it shows; keeps the terminal manager in step. */
export class View {
  readonly selectedRepo = signal<string | null>(load(REPO_KEY));
  readonly selections = signal<Readonly<Record<string, string>>>(loadRecord(WORKTREES_KEY));
  readonly filters = signal<RepoFilters>(loadRecord(FILTER_KEYS.checked));
  readonly openFilters = signal<RepoFilters>(loadRecord(FILTER_KEYS.open));
  readonly searches = signal<RepoSearches>(loadRecord(SEARCHES_KEY));
  readonly changeFilters = signal<RepoChangeFilters>(parseChangeFilters(load(CHANGE_FILTERS_KEY)));
  readonly sessionFilters = signal<RepoFilters>(loadRecord(SESSION_FILTERS_KEY));
  readonly sidebarWidth = signal<number>(parseSidebarWidth(load(SIDEBAR_WIDTH_KEY)));
  /** The terminal area in client coordinates. */
  readonly area = signal<Rect>({ left: 0, top: 0, width: 0, height: 0 });
  readonly picker = signal<Picker | null>(null);
  readonly closing = signal<CloseRequest | null>(null);
  /** A problem of the page itself, such as a failed copy. */
  readonly notice = signal<string | null>(null);
  readonly confirmation = signal<Confirmation | null>(null);
  readonly worktreeMenu = signal<WorktreeMenu | null>(null);
  readonly addRepo = signal<AddRepoDialog | null>(null);
  /** The failed editor launch the editor dialog shows. */
  readonly editorFailure = signal<EditorFailure | null>(null);
  private readonly drag = signal<Drag | null>(null);
  /** The focused pane per tab key, with the tab's panes when it was last resolved; replaced when the user chooses a pane. */
  private readonly focusRecords = signal(new Map<string, { termId: number; root: Pane }>());
  /** Per host and worktree, a terminal its full layout misses that the page shows anyway. */
  private readonly outside = signal(new Map<string, number>());
  /** Per group key, the default selection derived in this page, kept until a switch toggles or it is no longer a row. */
  private readonly heldDefaults = signal<Readonly<Record<string, RowId>>>({});
  /** The row last shown selected, with its repo: when groups merge or split, its tab is selected. */
  private readonly anchor = signal<MemberRow | null>(null);
  /** The page session's clone discovery. */
  private clones: CloneState = initialCloneState;

  /** The repo tabs in the order shown: the hub's tab order first, then hub order. */
  readonly tabs = computed<RepoGroup[]>(() => {
    const { kept, clones, origins, tabOrder } = this.client.store;
    const originOf = (host: number, repo: string): string | null => origins.value.get(repoKey(host, repo)) ?? null;
    const groups = repoGroups(
      this.client.store.hosts.value.map((h) => ({
        ...h,
        repos: h.repos.map((path) => ({ path, origin: originOf(h.idx, path) })),
        kept: (kept.value.get(h.idx) ?? []).map((path) => ({ path, origin: originOf(h.idx, path) })),
        clones: (clones.value.get(h.idx) ?? []).map((c) => ({
          path: c.path,
          origin: origins.value.has(repoKey(h.idx, c.path)) ? originOf(h.idx, c.path) : c.origin,
        })),
      })),
    );
    return orderedGroups(groups, tabOrder.value);
  });
  /** Whether a repo a host lists, or the page keeps, has no `repoState` yet, so its origin is unknown. */
  private readonly unknownOrigin = computed<boolean>(() => {
    const { hosts, kept, origins } = this.client.store;
    return hosts.value.some((h) => [...h.repos, ...(kept.value.get(h.idx) ?? [])].some((path) => !origins.value.has(repoKey(h.idx, path))));
  });
  /** The repos the add-repo dialog offers. */
  readonly offered = computed<string[]>(() => {
    const dialog = this.addRepo.value;
    if (dialog?.discovered == null) return [];
    const listed = this.client.store.hosts.value.find((h) => h.idx === dialog.host)?.repos ?? [];
    return offeredRepos(
      dialog.discovered.map((r) => r.path),
      listed,
      dialog.filter,
    );
  });
  /**
   * The selected tab: the stored one, unless the row last shown there left it; else the tab now holding the stored
   * repo of its own or that row; else the first. `followed` marks a tab reached through that repo or row.
   */
  private readonly tabChoice = computed<{ tab: RepoGroup | null; followed: boolean }>(() => {
    const tabs = this.tabs.value;
    const anchor = this.anchor.value;
    const holding = (host: number, repo: string): RepoGroup | undefined =>
      tabs.find((t) => t.members.some((m) => m.host === host && m.repo === repo));
    const moved = anchor === null ? undefined : holding(anchor.host, anchor.repo);
    const selected = tabs.find((t) => t.key === this.selectedRepo.value);
    if (selected !== undefined) {
      const left = anchor !== null && anchor.key === selected.key && moved !== undefined && moved !== selected;
      return left ? { tab: moved, followed: true } : { tab: selected, followed: false };
    }
    const own = this.decodeRow(this.selectedRepo.value ?? undefined);
    const owning = own === null ? undefined : holding(own.host, own.path);
    if (owning !== undefined) return { tab: owning, followed: true };
    // The selected tab's group merged away: follow the row last shown there.
    if (moved !== undefined && anchor?.key === this.selectedRepo.value) return { tab: moved, followed: true };
    // Nothing selected: the first tab shown, unless the row last shown moved to another group.
    const regrouped = moved !== undefined && moved.key !== anchor?.key;
    return { tab: (regrouped ? moved : tabs[0]) ?? null, followed: false };
  });
  readonly tab = computed<RepoGroup | null>(() => this.tabChoice.value.tab);
  /** The selected tab's members that the page has a state of. */
  readonly memberStates = computed<{ member: GroupMember; host: number; state: RepoState }[]>(() => {
    const repos = this.client.store.repos.value;
    return (this.tab.value?.members ?? []).flatMap((member) => {
      const state = repos.get(repoKey(member.host, member.repo));
      return state === undefined ? [] : [{ member, host: member.host, state }];
    });
  });
  /** The selected tab's rows, its members' in member order. */
  readonly rows = computed<SidebarRow[]>(() => groupRows(this.memberStates.value));
  /** The selected tab's filter switches. */
  readonly filter = computed<WorktreeFilter>(() => {
    const key = this.tab.value?.key ?? null;
    return {
      checked: key !== null && isFilterOn(this.filters.value, key, 'checked'),
      open: key !== null && isFilterOn(this.openFilters.value, key, 'open'),
    };
  });
  /** Whether the selected tab shows the change filter toggles: a member reports an `openspec/` directory. */
  readonly changeFiltersShown = computed<boolean>(() => usesOpenSpec(this.memberStates.value));
  /** The selected tab's change filter kinds that are on; none while the toggles are hidden. */
  readonly changeFilter = computed<readonly ChangeKind[]>(() => {
    const key = this.tab.value?.key;
    return key === undefined || !this.changeFiltersShown.value ? [] : changeFilterOf(this.changeFilters.value, key);
  });
  /** Whether the selected tab's session log filter is on. */
  readonly sessionFilter = computed<boolean>(() => {
    const key = this.tab.value?.key;
    return key !== undefined && isFilterOn(this.sessionFilters.value, key, 'session');
  });
  /** The selected tab's name search. */
  readonly search = computed<string>(() => {
    const tab = this.tab.value;
    return tab === null ? '' : searchOf(this.searches.value, tab.key);
  });
  /** The selected row: the held default, else the stored one, else the row last shown, else a freshly derived one, which `derived` flags. */
  private readonly selection = computed<{ key: string; row: RowId | null; derived: boolean } | null>(() => {
    const tab = this.tab.value;
    if (tab === null) return null;
    const { key } = tab;
    const rows = this.rows.value;
    const isRow = (row: RowId | null | undefined): boolean => row != null && rows.some((r) => sameRow(r, row));
    // The row shown in another tab now belongs to this one: its group merged or split.
    const anchor = this.anchor.value;
    if (anchor !== null && anchor.key !== '' && anchor.key !== key && isRow(anchor))
      return { key, row: { host: anchor.host, path: anchor.path }, derived: false };
    // A held default is newer than the stored selection: selecting a worktree releases it.
    const held = this.heldDefaults.value[key];
    if (held !== undefined && isRow(held)) return { key, row: held, derived: false };
    const stored = this.decodeRow(this.selections.value[key]);
    if (stored !== null && isRow(stored)) return { key, row: stored, derived: false };
    // The stored row's host has no rows yet, as while it connects: show a default without holding it.
    if (stored !== null && !rows.some((r) => r.host === stored.host))
      return { key, row: defaultRow(rows, this.filter.value), derived: false };
    // The repo just added: its main worktree.
    if (anchor !== null && anchor.key === '' && isRow(anchor))
      return { key, row: { host: anchor.host, path: anchor.path }, derived: false };
    return { key, row: defaultRow(rows, this.filter.value), derived: true };
  });
  /** The selected worktree, by host and path. */
  readonly worktree = computed<RowId | null>(() => this.selection.value?.row ?? null);
  /** The member holding the selected worktree, else the tab's first member with a state. */
  readonly current = computed<{ host: number; repo: string } | null>(() => {
    const row = this.worktree.value;
    const states = this.memberStates.value;
    const holding =
      row === null
        ? undefined
        : states.find(
            ({ host, state }) =>
              host === row.host &&
              (state.worktrees.some((w) => w.path === row.path) || state.terminals.some((t) => t.worktree === row.path)),
          );
    const member = (holding ?? states[0])?.member ?? this.tab.value?.members[0];
    return member === undefined ? null : { host: member.host, repo: member.repo };
  });
  readonly host = computed<HostEntry | null>(() => {
    const current = this.current.value;
    return current === null ? null : (this.client.store.hosts.value.find((h) => h.idx === current.host) ?? null);
  });
  readonly repo = computed<RepoState | null>(() => {
    const current = this.current.value;
    return current === null ? null : (this.client.store.repos.value.get(repoKey(current.host, current.repo)) ?? null);
  });
  /** The selected worktree's path. */
  private readonly path = computed<string | null>(() => this.worktree.value?.path ?? null);
  readonly listed = computed<SidebarRow[]>(() => {
    const members = this.memberStates.value;
    return visibleRows(this.rows.value, this.filter.value, this.search.value, this.worktree.value, {
      changes: { on: this.changeFilter.value, kindOf: (row) => rowKind(members, row) },
      session: { on: this.sessionFilter.value, has: (row) => hasSessionLog(members, row) },
    });
  });
  readonly terminals = computed<Terminal[]>(() => {
    const path = this.path.value;
    return (this.repo.value?.terminals ?? []).filter((t) => t.worktree === path);
  });
  /** The selected worktree's layout as shown: the one being dragged, else the stored one. */
  readonly layout = computed<Layout | null>(() => {
    const worktree = this.worktree.value;
    if (worktree === null) return null;
    const drag = this.drag.value;
    if (drag?.host === worktree.host && drag.worktree === worktree.path) return drag.layout;
    return this.repo.value?.layouts.get(worktree.path) ?? null;
  });
  readonly termTabs = computed<{ tabs: ShownTab[]; active: number | null }>(() => {
    const tab = this.current.value;
    const worktree = this.path.value ?? '';
    const terminals = this.terminals.value;
    const layout = this.layout.value;
    const live = new Set(terminals.map((t) => t.termId));
    const byId = (termId: number): Terminal | null => terminals.find((t) => t.termId === termId) ?? null;
    const { tabs, active } = terminalTabs(layout, [...live], this.outside.value.get(`${String(tab?.host)}:${worktree}`) ?? null);
    const prefix = `${String(tab?.host)}:${worktree}:`;
    return {
      tabs: tabs.map((t) => {
        const index = t.inLayout ? tabOf(layout, t.termId) : -1;
        const stored = layout?.tabs[index];
        const root = (stored === undefined ? null : pruneTo(stored.root, live)) ?? { term: t.termId };
        const terminalsOfTab = termsOf(root).flatMap((id) => byId(id) ?? []);
        return {
          ...t,
          name: stored?.name ?? null,
          terminal: byId(t.termId),
          terminals: terminalsOfTab,
          index: stored === undefined ? null : index,
          key: stored === undefined ? `${prefix}term:${String(t.termId)}` : `${prefix}${stored.id}`,
          root,
        };
      }),
      active,
    };
  });
  readonly activeTab = computed<ShownTab | null>(() => {
    const { tabs, active } = this.termTabs.value;
    return tabs.find((t) => t.termId === active) ?? null;
  });
  /** The local terminal area, the origin of pane rectangles. */
  readonly localArea = computed<Rect>(() => ({ left: 0, top: 0, width: this.area.value.width, height: this.area.value.height }));
  readonly panes = computed<ShownPane[]>(() => {
    const tab = this.activeTab.value;
    if (tab === null) return [];
    return paneRects(tab.root, this.localArea.value).map((p) => ({
      ...p,
      terminal: tab.terminals.find((t) => t.termId === p.termId) ?? null,
    }));
  });
  readonly dividers = computed<Divider[]>(() => {
    const tab = this.activeTab.value;
    return tab === null ? [] : dividers(tab.root, this.localArea.value);
  });
  readonly focused = computed<number | null>(() => {
    const records = this.focusRecords.value;
    const tab = this.activeTab.value;
    return tab === null ? null : resolveFocus(records, tab);
  });
  /** Whether a terminal may be created in the selected worktree now. */
  readonly canCreate = computed<boolean>(() => {
    const selected = this.worktree.value;
    const entry = this.rows.value.find((r) => sameRow(r, selected));
    return (
      entry !== undefined &&
      !entry.prunable &&
      !entry.gone &&
      this.host.value?.status === 'connected' &&
      this.client.store.presets.value !== null
    );
  });
  readonly canNewTab = computed<boolean>(() => this.canCreate.value && canAddTab(this.layout.value));
  readonly canSplit = computed<boolean>(() => {
    const focused = this.focused.value;
    return this.canCreate.value && focused !== null && canSplit(this.layout.value, focused);
  });
  /** Whether a picker or dialog owns the keys. */
  readonly modal = computed<boolean>(
    () =>
      this.picker.value !== null ||
      this.closing.value !== null ||
      this.confirmation.value !== null ||
      this.addRepo.value !== null ||
      this.worktreeMenu.value !== null ||
      this.editorFailure.value !== null,
  );

  private shownKey = '';
  private focusKey = '';
  /** Whether the add-repo dialog discovered since its host last became connected. */
  private discoveredSinceConnect = false;
  /** The add-repo discovery whose answer the dialog shows. */
  private readonly discovery = new Latest();
  /** Rows whose session resume awaits its `createTerm` reply, by `host:path`, with the host and a token of the request. */
  private readonly resuming = new Map<string, { host: number; token: symbol }>();

  constructor(
    private readonly client: HubClient,
    private readonly manager: ViewTerminals,
  ) {
    effect(() => {
      this.holdDefault();
    });
    effect(() => {
      this.sync();
    });
    effect(() => {
      this.checkPicker();
    });
    effect(() => {
      this.checkClosing();
    });
    effect(() => {
      this.checkDrag();
    });
    effect(() => {
      this.checkAddRepo();
    });
    effect(() => {
      this.followSelection();
    });
    effect(() => {
      this.followTab();
    });
    effect(() => {
      this.discoverClones();
    });
    effect(() => {
      this.forgetResumes();
    });
    manager.onFocus((host, termId) => {
      if (host === this.current.peek()?.host) this.focusPane(termId);
    });
  }

  selectRepo(tab: RepoGroup): void {
    this.selectedRepo.value = tab.key;
    this.store(REPO_KEY, tab.key);
  }

  /** Selects the worktree `row` in the selected tab, timing the switch. */
  selectWorktree(row: RowId): void {
    performance.mark(SWITCH_START);
    const tab = this.tab.value;
    const encoded = this.encodeRow(row);
    if (tab === null || encoded === null) return;
    const { key } = tab;
    const selections = { ...this.selections.value, [key]: encoded };
    batch(() => {
      this.selections.value = selections;
      this.releaseDefault(key);
      if (this.selectedRepo.value !== key) this.selectRepo(tab);
    });
    this.store(WORKTREES_KEY, JSON.stringify(selections));
    markAfterPaint(SWITCH_END);
  }

  /** `row` as stored: its host's name and its path. */
  private encodeRow(row: RowId): string | null {
    const name = this.client.store.hosts.peek().find((h) => h.idx === row.host)?.name;
    return name === undefined ? null : `${name}:${row.path}`;
  }

  /** The row a stored selection names, while its host is listed. */
  private decodeRow(stored: string | undefined): RowId | null {
    const at = stored?.indexOf(':/') ?? -1;
    if (stored === undefined || at < 0) return null;
    const name = stored.slice(0, at);
    const host = this.client.store.hosts.value.find((h) => h.name === name);
    return host === undefined ? null : { host: host.idx, path: stored.slice(at + 1) };
  }

  /** Remembers the row shown selected, with its repo, so a merge or split keeps it selected. */
  private followSelection(): void {
    const selection = this.selection.value;
    const row = selection?.row ?? null;
    const current = this.current.value;
    if (selection === null || row === null || current?.host !== row.host) return;
    const anchor = this.anchor.peek();
    if (anchor !== null && sameRow(anchor, row) && anchor.repo === current.repo && anchor.key === selection.key) return;
    const migrated = anchor !== null && anchor.key !== '' && anchor.key !== selection.key && sameRow(anchor, row);
    batch(() => {
      this.followTab();
      // Keep a row that moved in with its repo selected in its new tab.
      if (migrated) this.keepSelection(selection.key, row);
      this.anchor.value = { ...row, repo: current.repo, key: selection.key };
    });
  }

  /** Stores `row` as group `key`'s selection, releasing its held default. */
  private keepSelection(key: string, row: RowId): void {
    const encoded = this.encodeRow(row);
    if (encoded === null) return;
    const selections = { ...this.selections.peek(), [key]: encoded };
    this.selections.value = selections;
    this.releaseDefault(key);
    this.store(WORKTREES_KEY, JSON.stringify(selections));
  }

  /** Stores the tab reached through the stored repo of its own or the row last shown, as when groups merge or split. */
  private followTab(): void {
    const { tab, followed } = this.tabChoice.value;
    if (followed && tab !== null) {
      untracked(() => {
        this.selectRepo(tab);
      });
    }
  }

  /** Feeds the hosts and listed repos' origins to clone discovery, running its effects. */
  private discoverClones(): void {
    const hosts = this.client.store.hosts.value;
    const origins = this.client.store.origins.value;
    if (this.client.store.status.value !== 'open') return;
    untracked(() => {
      this.cloneStep({ t: 'hosts', hosts });
      for (const host of hosts) {
        for (const repo of host.repos) {
          const key = repoKey(host.idx, repo);
          if (origins.has(key)) this.cloneStep({ t: 'origin', host: host.idx, repo, origin: origins.get(key) ?? null });
        }
      }
    });
  }

  private cloneStep(action: CloneAction): void {
    const { state, effects } = cloneStep(this.clones, action);
    this.clones = state;
    for (const effect of effects) {
      if (effect.t === 'watch') {
        const origin = state.watched.find((w) => w.host === effect.host && w.path === effect.path)?.origin ?? null;
        this.client.watchClone(effect.host, effect.path, origin);
        continue;
      }
      const { host } = effect;
      const name = state.names.get(host) ?? '';
      this.client.discoverRepos(host).then(
        (repos) => {
          this.cloneStep({ t: 'discovered', host, name, repos });
        },
        (error: unknown) => {
          console.warn(`discovering clones on host ${String(host)} failed`, error);
          this.cloneStep({ t: 'failed', host, name });
        },
      );
    }
  }

  /** Sets the selected tab's switch `which`, deriving its default selection afresh. */
  setFilter(which: FilterSwitch, on: boolean): void {
    const tab = this.tab.value;
    if (tab === null) return;
    const { key } = tab;
    const target = which === 'checked' ? this.filters : this.openFilters;
    const filters = withFilter(target.value, key, which, on);
    batch(() => {
      target.value = filters;
      this.releaseDefault(key);
    });
    this.store(FILTER_KEYS[which], JSON.stringify(filters));
  }

  /** Drops group `key`'s held default, so the next default is derived afresh. */
  private releaseDefault(key: string): void {
    this.heldDefaults.value = Object.fromEntries(Object.entries(this.heldDefaults.peek()).filter(([k]) => k !== key));
  }

  /** Holds a freshly derived default selection, so data changes do not move it. */
  private holdDefault(): void {
    const selection = this.selection.value;
    if (selection?.derived !== true || selection.row === null) return;
    this.heldDefaults.value = { ...this.heldDefaults.peek(), [selection.key]: selection.row };
  }

  /** Turns the selected tab's change filter `kind` on or off, leaving its default selection held. */
  setChangeFilter(kind: ChangeKind, on: boolean): void {
    const tab = this.tab.value;
    if (tab === null) return;
    const filters = withChangeFilter(this.changeFilters.value, tab.key, kind, on);
    this.changeFilters.value = filters;
    this.store(CHANGE_FILTERS_KEY, JSON.stringify(filters));
  }

  /** Turns the selected tab's session log filter on or off, leaving its default selection held. */
  setSessionFilter(on: boolean): void {
    const tab = this.tab.value;
    if (tab === null) return;
    const filters = withFilter(this.sessionFilters.value, tab.key, 'session', on);
    this.sessionFilters.value = filters;
    this.store(SESSION_FILTERS_KEY, JSON.stringify(filters));
  }

  /** Sets the selected repo's name search; empty shows every worktree. */
  setSearch(search: string): void {
    const tab = this.tab.value;
    if (tab === null) return;
    const searches = withSearch(this.searches.value, tab.key, search);
    this.searches.value = searches;
    this.store(SEARCHES_KEY, JSON.stringify(searches));
  }

  /** Stores `value` at `key`, reporting a refused write (storage full or blocked) on the page. */
  private store(key: string, value: string): void {
    try {
      localStorage.setItem(key, value);
    } catch (error) {
      if (!(error instanceof DOMException)) throw error;
      this.notice.value = `Saving the page's settings failed: ${error.message}`;
    }
  }

  /** Sets the sidebar width, within its bounds, without storing it. */
  resizeSidebar(width: number): void {
    this.sidebarWidth.value = clampSidebarWidth(width);
  }

  /** Stores the sidebar width for later sessions. */
  storeSidebarWidth(): void {
    this.store(SIDEBAR_WIDTH_KEY, String(this.sidebarWidth.value));
  }

  /** Shows the tab of `termId` at once, then stores it as the worktree's active tab. */
  chooseTab(termId: number): void {
    const tab = this.current.value;
    const worktree = this.path.value;
    if (tab === null || worktree === null) return;
    const layout = this.storedLayout(tab.host, tab.repo, worktree);
    // A full layout cannot take the tab, so it is only shown.
    const full = tabOf(layout, termId) < 0 && !canAddTab(layout);
    this.showOutside(tab.host, worktree, full ? termId : null);
    if (!full) this.storeLayout(tab.host, worktree, selectTab(layout, termId));
  }

  /** Whether the tab of `termId` can be named: the layout holds it or can take it. */
  canRename(termId: number): boolean {
    const tab = this.current.value;
    const worktree = this.path.value;
    if (tab === null || worktree === null) return false;
    const layout = this.storedLayout(tab.host, tab.repo, worktree);
    return tabOf(layout, termId) >= 0 || canAddTab(layout);
  }

  /** Stores the trimmed `text` as the name of `termId`'s tab, empty removing it; its unchanged label stores nothing. */
  renameTab(termId: number, text: string): void {
    const tab = this.current.value;
    const worktree = this.path.value;
    const shown = this.termTabs.value.tabs.find((t) => t.termId === termId);
    if (tab === null || worktree === null || shown === undefined || !this.canRename(termId)) return;
    const trimmed = text.slice(0, MAX_TAB_NAME).trim();
    const name = trimmed === '' ? null : trimmed;
    if (trimmed === tabLabel(shown) || name === shown.name) return;
    this.storeLayout(tab.host, worktree, nameTab(this.storedLayout(tab.host, tab.repo, worktree), termId, name));
  }

  /** Shows `termId` in the worktree although its layout misses it; null shows the layout's active tab. */
  private showOutside(host: number, worktree: string, termId: number | null): void {
    const key = `${String(host)}:${worktree}`;
    const current = this.outside.peek();
    if (termId === null ? !current.has(key) : current.get(key) === termId) return;
    const outside = new Map(current);
    if (termId === null) outside.delete(key);
    else outside.set(key, termId);
    this.outside.value = outside;
  }

  /** Makes the pane of `termId` in the shown tab the focused one. */
  focusPane(termId: number): void {
    const tab = this.activeTab.peek();
    if (tab === null || !termsOf(tab.root).includes(termId)) return;
    this.focusRecords.value = new Map(this.focusRecords.peek()).set(tab.key, { termId, root: tab.root });
  }

  /** Checks or unchecks `row` on its host. */
  async setChecked(row: RowId, checked: boolean): Promise<void> {
    await this.client.request(row.host, { t: 'setChecked', worktree: row.path, checked });
  }

  /** Starts a new terminal for `op` in the selected worktree, through the picker unless there is one preset. */
  startCreate(op: PickerOp): void {
    const tab = this.current.value;
    const worktree = this.path.value;
    const presets = this.client.store.presets.value;
    if (tab === null || worktree === null || presets === null || !this.canCreate.value) return;
    const context: PickerContext = { host: tab.host, repo: tab.repo, worktree, op };
    if (!pickerValid(context, this.world())) return;
    const [only] = presets;
    if (presets.length === 1 && only !== undefined) this.create(context, only);
    else this.picker.value = { context, index: 0 };
  }

  movePicker(index: number): void {
    const picker = this.picker.value;
    if (picker !== null) this.picker.value = { ...picker, index };
  }

  /** Chooses the preset at `index` in the open picker. */
  choosePreset(index: number): void {
    const picker = this.picker.value;
    const preset = this.client.store.presets.value?.[index];
    this.picker.value = null;
    if (picker !== null && preset !== undefined) this.create(picker.context, preset);
  }

  cancelPicker(): void {
    this.picker.value = null;
  }

  /** Adds a preset; rejects with the hub's refusal. */
  addPreset(preset: Preset): Promise<void> {
    return this.client.addPreset(preset);
  }

  /** Moves the preset named `name` to position `to`, reporting a failure on the page; resolves with whether the hub did. */
  movePreset(name: string, to: number): Promise<boolean> {
    return this.client.movePreset(name, to).then(
      () => true,
      (error: unknown) => {
        this.notice.value = `Moving preset ${name} failed: ${message(error)}`;
        return false;
      },
    );
  }

  /** Asks the hub to store `shown` as the tab order, reporting a failure on the page; resolves with whether the hub did. */
  reorderTabs(shown: readonly string[]): Promise<boolean> {
    const order = sentTabOrder(this.client.store.tabOrder.value, shown, this.unknownOrigin.value);
    return this.client.setTabOrder(order).then(
      () => true,
      (error: unknown) => {
        this.notice.value = `Reordering the tabs failed: ${message(error)}`;
        return false;
      },
    );
  }

  /** Removes the preset named `name`, reporting a refusal on the page. */
  removePreset(name: string): void {
    this.client.removePreset(name).catch((error: unknown) => {
      this.notice.value = `Removing preset ${name} failed: ${message(error)}`;
    });
  }

  /** Runs `preset` as a new tab of the selected worktree, which has no terminals. */
  choose(preset: Preset): void {
    const tab = this.current.value;
    const worktree = this.path.value;
    if (tab === null || worktree === null || !this.canCreate.value) return;
    this.create({ host: tab.host, repo: tab.repo, worktree, op: { t: 'newTab' } }, preset);
  }

  /** Selects `row` and resumes its worktree's latest Claude session in a new active tab, once until the reply. */
  resumeSession(row: RowId): void {
    const key = `${String(row.host)}:${row.path}`;
    if (this.resuming.has(key)) return;
    if (this.client.store.hosts.peek().find((h) => h.idx === row.host)?.status !== 'connected') return;
    const holder = this.memberStates.peek().find((m) => m.host === row.host && m.state.worktrees.some((w) => w.path === row.path));
    if (holder === undefined) return;
    const { repo } = holder.member;
    this.selectWorktree(row);
    const { command, memory } = resumeCommand(this.client.store.presets.peek());
    const op: PickerOp = { t: 'newTab' };
    const { cols, rows } = this.manager.sizeFor(this.newPaneBox(op));
    const token = Symbol(key);
    this.resuming.set(key, { host: row.host, token });
    this.client
      .request(row.host, { t: 'createTerm', worktree: row.path, preset: 'claude', command, cols, rows, memory })
      .then((reply) => {
        if (reply.t === 'termCreated') this.place(row.host, repo, row.path, op, reply.term.termId);
      })
      .catch((error: unknown) => {
        this.notice.value = `Creating a terminal failed: ${message(error)}`;
      })
      .finally(() => {
        if (this.resuming.get(key)?.token === token) this.resuming.delete(key);
      });
  }

  /** Drops the pending resumes of hosts no longer connected, so activating a glyph again sends anew. */
  private forgetResumes(): void {
    const connected = new Set(this.client.store.hosts.value.filter((h) => h.status === 'connected').map((h) => h.idx));
    for (const [key, { host }] of this.resuming) if (!connected.has(host)) this.resuming.delete(key);
  }

  /** Closes `termIds` of the selected repo, asking first when any of them is running. */
  requestClose(termIds: readonly number[]): void {
    const tab = this.current.value;
    if (tab === null || termIds.length === 0) return;
    const request: CloseRequest = { host: tab.host, repo: tab.repo, termIds };
    if (needsConfirm(this.liveTerminals(request)).length === 0) this.close(request);
    else this.closing.value = request;
  }

  /** The running terminals the close dialog lists. */
  closingTargets(request: CloseRequest): Terminal[] {
    return needsConfirm(this.liveTerminals(request));
  }

  confirmClose(): void {
    const request = this.closing.value;
    this.closing.value = null;
    if (request !== null) this.close(request);
  }

  cancelClose(): void {
    this.closing.value = null;
  }

  /** Asks to confirm the banner action of `host`, naming the terminals last seen on its daemon instance. */
  requestHostAction(host: HostEntry): void {
    const action = hostAction(host);
    if (action === null) return;
    this.confirmation.value = { t: 'host', host, action, recalled: this.client.memory.recall(hostKey(host), host.instance) };
  }

  /** Asks to confirm removing every listed repo of `tab`'s group. */
  requestRemoveRepo(tab: RepoGroup): void {
    const removal = groupRemoval(tab);
    const note = removal.members.length === 0 ? `${tab.label} is no longer configured; its tab goes once its terminals close.` : null;
    this.confirmation.value = { t: 'removeRepo', label: tab.label, ...removal, note };
  }

  cancelConfirmation(): void {
    this.confirmation.value = null;
  }

  /** Opens the worktree menu of `row` at `x`, `y`; the main worktree has none, its only item being deletion. */
  openWorktreeMenu(row: RowId, x: number, y: number): void {
    const main = this.listedWorktree(row)?.main === true;
    this.worktreeMenu.value = main ? null : { host: row.host, worktree: row.path, x, y };
  }

  /** The worktree git lists for `row` in the selected tab, and the repo holding it. */
  private listedWorktree(row: RowId): (Worktree & { repo: string }) | null {
    for (const { member, host, state } of this.memberStates.value) {
      const worktree = host === row.host ? state.worktrees.find((w) => w.path === row.path) : undefined;
      if (worktree !== undefined) return { ...worktree, repo: member.repo };
    }
    return null;
  }

  closeWorktreeMenu(): void {
    this.worktreeMenu.value = null;
  }

  /** Why the worktree `row` of the selected tab cannot be deleted now, or null when it can. */
  deleteBlocker(row: RowId): string | null {
    const entry = this.rows.value.find((r) => sameRow(r, row));
    const listed = this.listedWorktree(row);
    if (entry === undefined || entry.gone || listed === null) return 'It is no longer a worktree';
    if (listed.main) return 'The main worktree cannot be deleted';
    if (listed.locked) return 'It is locked';
    if (this.client.store.hosts.value.find((h) => h.idx === row.host)?.status !== 'connected') return 'Its host is not connected';
    return null;
  }

  /** Deletes the worktree `row` on its host; when the daemon reports what that would lose, asks to confirm first. */
  deleteWorktree(row: RowId): void {
    this.worktreeMenu.value = null;
    const listedWorktree = this.listedWorktree(row);
    if (listedWorktree === null || this.deleteBlocker(row) !== null) return;
    const { host, path: worktree } = row;
    const label = this.rows.value.find((r) => sameRow(r, row))?.label ?? worktree;
    const tab = { repo: listedWorktree.repo };
    this.client
      .request(host, { t: 'removeWorktree', worktree, force: false })
      .then((reply) => {
        if (reply.t !== 'worktreeAtRisk') return;
        const terminals = this.client.store.repo(host, tab.repo)?.terminals ?? [];
        const running = reply.running.map((id) => {
          const term = terminals.find((t) => t.termId === id);
          return term === undefined ? `terminal ${String(id)}` : `${term.preset} ${String(id)}`;
        });
        const listed = listedWorktree;
        this.confirmation.value = {
          t: 'removeWorktree',
          host,
          worktree,
          label,
          reasons: removalReasons({ ...reply, running }),
          note: keptNote(listed, reply),
        };
      })
      .catch((error: unknown) => {
        this.notice.value = `Deleting ${label} failed: ${message(error)}`;
      });
  }

  /** Runs the confirmed action, showing its failure on the page. */
  confirm(): void {
    const confirmation = this.confirmation.value;
    this.confirmation.value = null;
    if (confirmation === null) return;
    if (confirmation.t === 'removeWorktree') {
      this.client
        .request(confirmation.host, { t: 'removeWorktree', worktree: confirmation.worktree, force: true })
        .catch((error: unknown) => {
          this.notice.value = `Deleting ${confirmation.label} failed: ${message(error)}`;
        });
      return;
    }
    if (confirmation.t === 'removeRepo') {
      if (confirmation.members.length === 0) return;
      this.client.removeRepos(confirmation.members).catch((error: unknown) => {
        this.notice.value =
          error instanceof RequestError && error.code === 'busy'
            ? `${busyRepo(error.message) ?? confirmation.label} has terminals: close them first, then remove the repo.`
            : `Removing ${confirmation.label} failed: ${message(error)}`;
      });
      return;
    }
    const { host, action } = confirmation;
    const run = action.kind === 'restart' ? this.client.restartDaemon(host.idx) : this.client.reinstallDaemon(host.idx);
    run.catch((error: unknown) => {
      this.notice.value = `${action.label} on ${host.name} failed: ${message(error)}`;
    });
  }

  /** Opens the add-repo dialog for the selected tab's host and discovers its repos. */
  openAddRepo(): void {
    this.changeAddRepoHost(this.current.value?.host ?? 0);
  }

  /** Shows the add-repo dialog for `host`, discovering its repos once it is connected. */
  changeAddRepoHost(host: number): void {
    const dialog = this.addRepo.peek();
    this.discoveredSinceConnect = false;
    this.discovery.drop();
    this.addRepo.value = { host, discovered: null, pending: true, filter: dialog?.filter ?? '', path: dialog?.path ?? '', error: null };
  }

  setAddRepoField(field: 'filter' | 'path', value: string): void {
    const dialog = this.addRepo.value;
    if (dialog !== null) this.addRepo.value = { ...dialog, [field]: value };
  }

  closeAddRepo(): void {
    this.discovery.drop();
    this.addRepo.value = null;
  }

  /** Adds `repo` to the dialog's host; on success closes the dialog and selects the repo's tab once the hub lists it. */
  chooseRepo(repo: string): void {
    const dialog = this.addRepo.value;
    if (dialog === null || repo === '') return;
    const { host } = dialog;
    this.updateAddRepo(host, { error: null });
    this.client
      .addRepo(host, repo)
      .then(() => {
        if (this.addRepo.peek()?.host === host) this.addRepo.value = null;
        const name = this.client.store.hosts.peek().find((h) => h.idx === host)?.name ?? '';
        batch(() => {
          this.selectedRepo.value = `${name}:${repo}`;
          this.anchor.value = { host, repo, path: repo, key: '' };
        });
        this.store(REPO_KEY, `${name}:${repo}`);
      })
      .catch((error: unknown) => {
        this.updateAddRepo(host, { error: describe(error) });
      });
  }

  /** Runs the dialog's pending discovery once its host is connected; a failed one again only after a reconnect. */
  private checkAddRepo(): void {
    const dialog = this.addRepo.value;
    const hosts = this.client.store.hosts.value;
    if (dialog === null || !hosts.some((h) => h.idx === dialog.host && h.status === 'connected')) {
      this.discoveredSinceConnect = false;
      return;
    }
    if (!dialog.pending || this.discoveredSinceConnect) return;
    this.discoveredSinceConnect = true;
    const { host } = dialog;
    const discovery = this.discovery.start();
    this.addRepo.value = { ...dialog, pending: false };
    this.client
      .discoverRepos(host)
      .then((repos) => {
        if (this.discovery.isLatest(discovery)) this.updateAddRepo(host, { discovered: repos, error: null });
      })
      .catch((error: unknown) => {
        if (this.discovery.isLatest(discovery)) this.updateAddRepo(host, { discovered: [], pending: true, error: describe(error) });
      });
  }

  private updateAddRepo(host: number, change: Partial<AddRepoDialog>): void {
    const dialog = this.addRepo.peek();
    if (dialog?.host === host) this.addRepo.value = { ...dialog, ...change };
  }

  /** Starts dragging `divider` of the shown tab. */
  startDrag(divider: Divider): void {
    const tab = this.current.value;
    const worktree = this.path.value;
    const shown = this.activeTab.value;
    const layout = this.layout.value;
    const index = shown?.index ?? null;
    if (tab === null || worktree === null || index === null || layout === null) return;
    this.drag.value = { host: tab.host, repo: tab.repo, worktree, tab: index, divider, layout, base: JSON.stringify(layout) };
  }

  /** Moves the dragged divider to the client point `x`, `y`. */
  moveDrag(x: number, y: number): void {
    performance.mark(DRAG_MOVE);
    const drag = this.drag.value;
    if (drag === null) return;
    const area = this.area.value;
    const ratio = ratioAt(drag.divider, { x: x - area.left, y: y - area.top });
    this.drag.value = { ...drag, layout: setRatio(drag.layout, drag.tab, drag.divider.path, ratio) };
    markAfterPaint(DRAG_PAINT);
  }

  /** Ends the drag, storing its layout. */
  endDrag(): void {
    const drag = this.drag.value;
    if (drag === null) return;
    this.drag.value = null;
    this.storeLayout(drag.host, drag.worktree, drag.layout);
  }

  /** Handles a key event; true when it is a shortcut, which then reaches nothing else. */
  handleKey(event: KeyboardEvent, inTerminal: boolean): boolean {
    const shortcut = keymap(event);
    if (shortcut === null) return false;
    if (event.type !== 'keydown') return true;
    // A terminal pastes on the browser's own paste event; acting too would paste twice.
    const nativePaste = inTerminal && shortcut.action.t === 'paste';
    if (!nativePaste) event.preventDefault();
    if (shortcut.act && !nativePaste && !this.modal.peek()) this.act(shortcut.action);
    return true;
  }

  /** Gives the current terminal the keyboard focus after a pointer click or the window regaining the focus, if the rule allows. */
  claimFocus(trigger: 'click' | 'windowFocus', page: PageFocus): void {
    const target = this.claimTarget({ t: trigger }, page);
    if (target !== null) this.manager.focus(target.host, target.termId);
  }

  /** Delivers a key pressed outside the terminals to the current terminal, if the rule allows; run after `handleKey`. */
  claimKey(event: KeyboardEvent, page: PageFocus): void {
    if (event.defaultPrevented) return;
    const target = this.claimTarget({ t: 'key', key: event }, page);
    if (target !== null) this.manager.forwardKey(target.host, target.termId, event);
  }

  /** The current terminal, when `trigger` gives it the keyboard focus. */
  private claimTarget(trigger: ClaimTrigger, page: PageFocus): { host: number; termId: number } | null {
    const host = this.current.peek()?.host;
    const termId = this.focused.peek();
    const current = host !== undefined && termId !== null && this.manager.has(host, termId);
    const modal = this.modal.peek();
    if (!terminalTakesFocus(trigger, { ...page, modal, currentTerminal: current }) || host === undefined || termId === null) return null;
    return { host, termId };
  }

  private act(action: Action): void {
    switch (action.t) {
      case 'worktree':
        this.stepWorktree(action.dir);
        return;
      case 'repo':
        this.stepRepo(action.dir);
        return;
      case 'tab':
        this.stepTab(action.dir);
        return;
      case 'pane':
        this.stepPane(action.dir);
        return;
      case 'newTab':
        if (this.canNewTab.value) this.startCreate({ t: 'newTab' });
        return;
      case 'split': {
        const target = this.focused.value;
        if (this.canSplit.value && target !== null) this.startCreate({ t: 'split', dir: action.dir, target });
        return;
      }
      case 'close': {
        const focused = this.focused.value;
        if (focused !== null) this.requestClose([focused]);
        return;
      }
      case 'copy':
        this.copy();
        return;
      case 'paste':
        this.paste();
        return;
    }
  }

  private stepWorktree(dir: -1 | 1): void {
    const listed = this.listed.value;
    const selected = this.worktree.value;
    const next = listed[listed.findIndex((r) => sameRow(r, selected)) + dir];
    if (next !== undefined && !sameRow(next, selected)) this.selectWorktree({ host: next.host, path: next.path });
  }

  private stepRepo(dir: -1 | 1): void {
    const tabs = this.tabs.value;
    const current = this.tab.value;
    const index = current === null ? -1 : tabs.findIndex((t) => t.key === current.key);
    const next = index < 0 ? undefined : tabs[index + dir];
    if (next !== undefined) this.selectRepo(next);
  }

  private stepTab(dir: -1 | 1): void {
    const { tabs, active } = this.termTabs.value;
    const index = tabs.findIndex((t) => t.termId === active);
    const next = index < 0 ? undefined : tabs[index + dir];
    if (next !== undefined) this.chooseTab(next.termId);
  }

  private stepPane(dir: Parameters<typeof neighbour>[2]): void {
    const focused = this.focused.value;
    if (focused === null) return;
    const next = neighbour(this.panes.value, focused, dir);
    if (next !== null) this.focusPane(next);
  }

  private copy(): void {
    const host = this.current.value?.host;
    const focused = this.focused.value;
    if (host === undefined || focused === null) return;
    const text = this.manager.selection(host, focused);
    if (text === '') return;
    navigator.clipboard.writeText(text).catch((error: unknown) => {
      this.notice.value = `Copying failed: ${message(error)}`;
    });
  }

  private paste(): void {
    const host = this.current.value?.host;
    const focused = this.focused.value;
    if (host === undefined || focused === null) return;
    navigator.clipboard
      .readText()
      .then((text) => {
        this.manager.paste(host, focused, text);
      })
      .catch((error: unknown) => {
        this.notice.value = `Pasting failed: ${message(error)}`;
      });
  }

  private world(): PickerWorld {
    const tab = this.current.value;
    return {
      host: tab?.host ?? null,
      repo: tab?.repo ?? null,
      worktree: this.path.value,
      hostStatus: this.host.value?.status ?? null,
      live: this.terminals.value.map((t) => t.termId),
      layout: this.layout.value,
    };
  }

  /** Closes the picker once its operation is no longer possible. */
  private checkPicker(): void {
    const picker = this.picker.value;
    if (picker === null) return;
    if (this.client.store.presets.value === null || !pickerValid(picker.context, this.world())) this.picker.value = null;
  }

  /** Closes the close dialog once all its targets are gone. */
  private checkClosing(): void {
    const request = this.closing.value;
    if (request !== null && this.liveTerminals(request).length === 0) this.closing.value = null;
  }

  private liveTerminals(request: CloseRequest): Terminal[] {
    const terminals = this.client.store.repo(request.host, request.repo)?.terminals ?? [];
    return request.termIds.flatMap((id) => terminals.find((t) => t.termId === id) ?? []);
  }

  private close(request: CloseRequest): void {
    const live = this.liveTerminals(request).map((t) => t.termId);
    closeTargets(request.termIds, live, async (termId) => {
      await this.client.request(request.host, { t: 'closeTerm', termId });
    }).catch((error: unknown) => {
      this.notice.value = `Closing failed: ${message(error)}`;
    });
  }

  private create(context: PickerContext, preset: Preset): void {
    if (!pickerValid(context, this.world())) return;
    const { host, repo, worktree, op } = context;
    const { cols, rows } = this.manager.sizeFor(this.newPaneBox(op));
    this.client
      .request(host, { t: 'createTerm', worktree, preset: preset.name, command: preset.command, cols, rows, memory: preset.memory ?? {} })
      .then((reply) => {
        if (reply.t === 'termCreated') this.place(host, repo, worktree, op, reply.term.termId);
      })
      .catch((error: unknown) => {
        this.notice.value = `Creating a terminal failed: ${message(error)}`;
      });
  }

  /** The box the terminal `op` creates will have. */
  private newPaneBox(op: PickerOp): Box {
    const area = this.localArea.value;
    if (op.t === 'newTab') return terminalBoxOf(area, false);
    const layout = split(this.layout.value, op.target, op.dir, 0);
    const root = layout.tabs[layout.active]?.root;
    const rect = root === undefined ? undefined : paneRects(root, area).find((p) => p.termId === 0)?.rect;
    return terminalBoxOf(rect ?? area, rect !== undefined);
  }

  /** Adds the created terminal `termId` to the latest layout, as `op` asked if still possible, and focuses it. */
  private place(host: number, repo: string, worktree: string, op: PickerOp, termId: number): void {
    const latest = this.storedLayout(host, repo, worktree);
    const terminals = this.client.store.repo(host, repo)?.terminals ?? [];
    let next: Layout;
    if (op.t === 'split' && terminals.some((t) => t.termId === op.target) && canSplit(latest, op.target)) {
      next = split(latest, op.target, op.dir, termId);
    } else if (canAddTab(latest)) next = selectTab(latest, termId);
    else {
      this.showOutside(host, worktree, termId);
      return;
    }
    const tab = next.tabs[next.active];
    batch(() => {
      if (tab !== undefined) {
        this.focusRecords.value = new Map(this.focusRecords.peek()).set(`${String(host)}:${worktree}:${tab.id}`, {
          termId,
          root: tab.root,
        });
      }
      this.storeLayout(host, worktree, next);
    });
  }

  private storedLayout(host: number, repo: string, worktree: string): Layout | null {
    return this.client.store.repo(host, repo)?.layouts.get(worktree) ?? null;
  }

  private storeLayout(host: number, worktree: string, layout: Layout): void {
    this.client.store.writeLayout(host, worktree, layout);
    this.client.request(host, { t: 'setLayout', worktree, layout }).then(
      () => {
        this.client.store.layoutWritten(host, worktree);
      },
      (error: unknown) => {
        this.client.store.layoutWritten(host, worktree);
        console.warn('storing the layout failed', error);
      },
    );
  }

  /** Ends a drag once its worktree's stored layout changes underneath it, as when another page closes a pane. */
  private checkDrag(): void {
    const repos = this.client.store.repos.value;
    const drag = this.drag.peek();
    if (drag === null) return;
    const layout = repos.get(repoKey(drag.host, drag.repo))?.layouts.get(drag.worktree) ?? null;
    if (JSON.stringify(layout) !== drag.base) this.drag.value = null;
  }

  /** Opens the selected worktree's terminals on their first view, shows the panes of its active tab and focuses one. */
  private sync(): void {
    const status = this.client.store.status.value;
    const tab = this.current.value;
    const worktree = this.path.value;
    const terminals = this.terminals.value;
    const panes = this.panes.value;
    const focused = this.focused.value;
    const modal = this.modal.value;
    if ((status !== 'open' && status !== 'reconnecting') || tab === null || worktree === null) {
      this.showOnly(null, [], false);
      return;
    }
    if (this.host.value?.status === 'connected' && status === 'open') {
      for (const t of terminals) {
        if (!this.manager.has(tab.host, t.termId)) this.manager.open(tab.host, t.termId, tab.repo, { cols: t.cols, rows: t.rows });
      }
    }
    const shown = panes.filter((p) => this.manager.has(tab.host, p.termId));
    this.showOnly(tab.host, shown, hasPaneHeaders(panes.length), this.drag.value !== null);
    const focusKey = `${String(tab.host)}:${shown.map((p) => p.termId).join(',')}:${String(focused)}:${String(modal)}`;
    if (focusKey === this.focusKey) return;
    this.focusKey = focusKey;
    if (!modal && focused !== null && this.manager.has(tab.host, focused)) this.manager.focus(tab.host, focused);
  }

  private showOnly(host: number | null, panes: readonly PaneRect[], headers: boolean, dragging = false): void {
    const key = `${String(host)}:${String(headers)}:${JSON.stringify(panes.map((p) => [p.termId, p.rect]))}`;
    if (key === this.shownKey) return;
    this.shownKey = key;
    this.manager.show(
      host,
      panes.map((p) => ({ termId: p.termId, box: terminalBoxOf(p.rect, headers) })),
      dragging,
    );
  }
}
