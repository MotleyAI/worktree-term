// What the page exposes to the e2e suite; the web implementation must honour every item here.

/** Read-only inspection hook set by `web.terminals` on `window.__wtdInspect`. */
export interface WtdInspect {
  /** The terminal's active buffer (scrollback and screen), rows `translateToString(true)` joined by '\n', trimEnd()'d; null without such a terminal object. */
  screen: (host: number, termId: number) => string | null;
}

declare global {
  interface Window {
    __wtdInspect?: WtdInspect;
  }
}

/** `data-testid` values of the page. */
export const TID = {
  /** Shown alone when the page has no usable credential; text names `wtd ui`. */
  authMessage: 'auth-message',
  /** Shown when the bundle still differs from the hub after one reload; text says outdated and names `wtd ui`. */
  outdatedUi: 'outdated-ui',
  /** Visible while the WebSocket is closed and the page reconnects. */
  reconnecting: 'reconnecting',
  /** One per repo group, in the shown order: those the hub's tab order names first, in its order, then the rest by each group's first listed member; `draggable="true"` while more than one is shown; while a dragged repo tab is over it, class `drop-before` over its left half or `drop-after` over its right half, on it alone; text starts with that member's label (`<host>:` prefixed for a remote host); `title` = one line per repo of the group, `<host>:<path>` for a remote host's; `aria-selected="true"` when selected. */
  repoTab: 'repo-tab',
  /** Inside the repo tab of a host that is not `connected`: text = the host's status; absent while connected. */
  hostStatus: 'host-status',
  /** Button inside each repo tab; opens the confirmation dialog naming every listed repo of the tab's group (`<host>:` prefixed for a remote host), then sends one `removeRepos` with all of them. */
  removeRepo: 'remove-repo',
  /** In the selected repo's area when its watch failed; text holds the error code and the path. */
  repoError: 'repo-error',
  /** One per `down`, `outdated` or `needs-login` host, none for other statuses; `data-host` = host index; text names the host, its status and its reason when present. */
  hostBanner: 'host-banner',
  /** "Open login link" inside a `needs-login` host's banner: `href` = the host's login URL, `target="_blank"`, `rel` with `noopener` and `noreferrer`. */
  hostLogin: 'host-login',
  /** Button inside a host banner: "Restart daemon" (outdated local), "Reinstall & restart" (outdated remote) or "Install" (down remote); opens the confirmation dialog, then sends `restartDaemon` or `reinstallDaemon`. */
  hostAction: 'host-action',
  /** In-page confirmation of a host action or a repo removal; nothing is sent before it is confirmed; text says every running terminal on the host will be killed when it lists none; for a worktree deletion only, framed 3px in red. */
  confirmDialog: 'confirm-dialog',
  /** One running terminal the page last saw on the daemon instance the host reports; text holds its worktree label and preset. */
  confirmTarget: 'confirm-target',
  /** Present when the dialog lists terminals; text says when the page last saw them. */
  confirmSeen: 'confirm-seen',
  /** Confirms the confirmation dialog. */
  confirmOk: 'confirm-ok',
  /** Cancels the confirmation dialog, sending nothing. */
  confirmCancel: 'confirm-cancel',
  /** Last control of the repo tab bar; opens the add-repo dialog. */
  addRepo: 'add-repo',
  /** The add-repo dialog; Escape closes it without sending anything. */
  addRepoDialog: 'add-repo-dialog',
  /** `<select>` in the add-repo dialog: one `<option>` per host, `value` = host index, text holds the host name and its status, `disabled` unless `connected`; preselects the selected tab's host. */
  addRepoHost: 'add-repo-host',
  /** A repo discovered on the selected host and not listed for it by the hub; `title` = its path; clicking it sends `addRepo`. */
  addRepoOption: 'add-repo-option',
  /** Text input narrowing the discovered repos to those whose path contains its value. */
  addRepoFilter: 'add-repo-filter',
  /** Text input for a typed absolute path; Enter sends `addRepo` for it. */
  addRepoPath: 'add-repo-path',
  /** In the add-repo dialog after a failed `addRepo`; text holds the error code. */
  addRepoError: 'add-repo-error',
  /** Sidebar entry, identified by host and path: `data-host` = host index, `data-path` = path, `title` = path (`<host>:<path>` for a remote host's worktree) then `<preset> <id>: <status>` per terminal (or "no terminals"), `aria-selected`, `data-prunable="true"`, `data-gone="true"`; holds a checkbox input unless gone, toggling which sends `setChecked` to its host; a primary click anywhere in it but on the checkbox selects it; right-click opens the worktree menu without selecting, except on the main worktree, which has none. */
  worktree: 'worktree',
  /** The label inside a sidebar entry; Enter or Space on it selects the worktree. */
  worktreeLabel: 'worktree-label',
  /** "Starred": a `<button>`, the next control after `filterOpen`, showing an SVG star and no text; `title` and `aria-label` "Show starred worktrees only"; `aria-pressed` = show checked worktrees only, in the selected repo; its computed `color` is the glyph's colour; each repo keeps its own, across reloads. */
  filterChecked: 'filter-checked',
  /** Checkbox input in a label, the next control after `worktreeSearch`, the label's text "Open" and its `title` and the input's `aria-label` "Show only worktrees with open terminals": checked = show only worktrees with at least one terminal, in the selected repo; each repo keeps its own, across reloads. */
  filterOpen: 'filter-open',
  /** Session log filter: a `<button>`, the element directly after `filterChecked`, showing the SVG speech bubble of `sessionGlyph` and no text; `title` and `aria-label` "Show only worktrees with a Claude session log"; `aria-pressed` = show only worktrees with a session log, in the selected tab; its computed `color` is the glyph's colour; each tab keeps its own, across reloads. */
  filterSession: 'filter-session',
  /** Text input, the sidebar header's first control (the header has no title), before `filterOpen`: lists only worktrees whose label contains its trimmed text, ignoring case, plus the selected one; each repo keeps its own, across reloads. */
  worktreeSearch: 'worktree-search',
  /** "In progress" change filter: a `<button>`, the next control after `filterSession`, present only while a repo of the selected tab uses OpenSpec; shows an SVG glyph and no text; `title` and `aria-label` = its hover text; `aria-pressed` = on; its computed `color` is the glyph's colour. The next four follow it in order. */
  changeFilterActive: 'change-filter-active',
  /** "Archived locally" change filter (`uncommitted`, `unpushed`); as `changeFilterActive`. */
  changeFilterLocal: 'change-filter-local',
  /** "Archived" change filter (`archived`); as `changeFilterActive`. */
  changeFilterArchived: 'change-filter-archived',
  /** "Conflict" change filter (`conflict`); as `changeFilterActive`. */
  changeFilterConflict: 'change-filter-conflict',
  /** "No icon" change filter (rows without a change icon); as `changeFilterActive`. */
  changeFilterNone: 'change-filter-none',
  /** Button beside `worktreeSearch`, present only while it holds text; empties it. */
  worktreeSearchClear: 'worktree-search-clear',
  /** Context menu of a worktree entry; Escape or a press outside closes it. */
  worktreeMenu: 'worktree-menu',
  /** Menu item: deletes the worktree, at once when nothing would be lost, else after the confirmation; `disabled` for the main worktree, a locked or gone one, or an unconnected host. */
  deleteWorktree: 'delete-worktree',
  /** One reason in the confirmation of a worktree deletion. */
  confirmReason: 'confirm-reason',
  /** In the confirmation of a worktree deletion: whether its branch is kept, or that a detached worktree's commits become unreachable. */
  confirmNote: 'confirm-note',
  /** Separator on the sidebar's right edge; dragging or ArrowLeft/ArrowRight resizes the sidebar; `aria-valuenow` = its width in px, kept across reloads. */
  sidebarResizer: 'sidebar-resizer',
  /** Terminal tab; `data-term` = its first live terminal's id, `aria-selected`; text starts with its name, else `<preset> <termId>`, and contains "exited" once that terminal exited. */
  termTab: 'term-tab',
  /** Close button inside a terminal tab; closes every terminal of the tab, confirming first when any is running. */
  termTabClose: 'term-tab-close',
  /** Text field replacing a terminal tab's label while it is renamed; opened by double-clicking the tab outside its close button. */
  termTabName: 'term-tab-name',
  /** Tab-bar button: new tab through the preset picker; `title` names Ctrl+Shift+T; `disabled` when not possible; the next element after the last `termTab`. */
  newTab: 'new-tab',
  /** Tab-bar button: split the focused pane right; `title` names Ctrl+Shift+D; `disabled` when not possible. */
  splitRight: 'split-right',
  /** Tab-bar button: split the focused pane down; `title` names Ctrl+Shift+E; `disabled` when not possible. */
  splitDown: 'split-down',
  /** Tab-bar button, the bar's last control, after `splitDown`; `title` = "Open in editor (right-click to change the command)" while enabled, else the reason it is `disabled`; shows a code-window SVG icon in `currentColor` and no text; a click sends `openEditor` with the selected worktree's host and path; disabled while the selected worktree's host is not `connected` and on a remote page; a right-click on it, enabled or disabled, opens `editorForm` except on a remote page. */
  openEditor: 'open-editor',
  /** Dialog after a failed `openEditor`; text says what failed, markup shown as text. */
  editorDialog: 'editor-dialog',
  /** Closes `editorDialog`. */
  editorDialogClose: 'editor-dialog-close',
  /** Form beside `openEditor` editing the editor command; text holds its hint; Escape or a press outside closes it without sending anything. */
  editorForm: 'editor-form',
  /** Text input of `editorForm`, opened holding the shown command, focused and selected; Enter saves. */
  editorCommand: 'editor-command',
  /** Saves `editorForm`: sends `setEditor` with the trimmed command when it is valid and changed. */
  editorSave: 'editor-save',
  /** Sends `setEditor` with a null command. */
  editorReset: 'editor-reset',
  /** Closes `editorForm` without sending anything. */
  editorCancel: 'editor-cancel',
  /** In `editorForm` after a refused command or a failed `setEditor`; text says why. */
  editorError: 'editor-error',
  /** Hollow ring in a worktree entry with terminals and no mark, in the mark's place; `title` = `open: <N>`; absent elsewhere. */
  ring: 'ring',
  /** Pull request icon in a worktree entry whose branch has a pull request, the element directly before its mark or ring, absent (taking no space) otherwise: an `<a>` with `href` = the pull request URL, `target="_blank"`, `rel` with `noopener` and `noreferrer`; `data-state` = open|draft|merged|closed; its computed `color` is the glyph's colour; `title` and `aria-label` = the hover line; a primary click does not select the worktree. */
  prIcon: 'pr-icon',
  /** Badge inside `prIcon` of an open or draft pull request: `data-badge` = alert (red ✕: checks failing or conflicts) or pending (amber dot: checks pending), its computed `color` being the badge's colour; absent otherwise. */
  prBadge: 'pr-badge',
  /** OpenSpec change icon in a worktree entry whose worktree has a change entry, the element directly before its `prIcon`, else directly before its mark or ring, absent (taking no space) otherwise: not a link, a primary click on it selects its worktree; `data-state` = active|uncommitted|unpushed|archived|conflict; `data-glyph` = tasklist|archive|alert; its computed `color` is the glyph's colour; `title` and `aria-label` = the hover line. */
  changeIcon: 'change-icon',
  /** Claude session glyph in a worktree entry that is neither gone nor prunable, has no terminals and has a resumable session, in the mark/ring place, directly after its `prIcon` or `changeIcon`, absent otherwise: a `<button>` holding an SVG, its computed `color` = `--muted`; `title` and `aria-label` = its hover text; clicking it or Enter/Space on it resumes the session in a new active tab. */
  sessionGlyph: 'session-glyph',
  /** Pane frame of the shown tab, placed over its terminal; `data-term`, `data-focused="true"` on the focused pane. */
  pane: 'pane',
  /** Close button in the header of a pane of a split (a lone pane has no header); closes its terminal, confirming first when it is running. */
  paneClose: 'pane-close',
  /** Divider between the two sides of a split; `data-split` = right|down, `data-path` = path from the tab root, e.g. "", "b", "b.a". */
  divider: 'divider',
  /** The preset picker over the terminal area. */
  presetPicker: 'preset-picker',
  /** The preset list a worktree without terminals shows in its terminal area; each showing highlights its first option and focuses it unless a text field other than a terminal has the focus. */
  presetChoices: 'preset-choices',
  /** One preset in a picker or in the choices, in configured order; text = preset name; `aria-selected="true"` on the highlighted one. */
  presetOption: 'preset-option',
  /** Button beside each preset while more than one exists; sends `removePreset` for it. */
  presetRemove: 'preset-remove',
  /** Row holding a preset option and its remove button; draggable while more than one preset exists, a drop sends `movePreset`. */
  presetRow: 'preset-row',
  /** Button under a preset list; opens the add-preset form. */
  presetAdd: 'preset-add',
  /** The add-preset form; Escape closes it without sending anything. */
  presetForm: 'preset-form',
  /** Name input of the add-preset form. */
  presetName: 'preset-name',
  /** Command input of the add-preset form; empty means the login shell. */
  presetCommand: 'preset-command',
  /** Submits the add-preset form; sends `addPreset` when the form is valid. */
  presetSubmit: 'preset-submit',
  /** In the add-preset form after a refused preset; text says why. */
  presetError: 'preset-error',
  /** Dialog confirming the close of running terminals. */
  closeDialog: 'close-dialog',
  /** One running terminal listed in the close dialog; text holds its preset and its id. */
  closeTarget: 'close-target',
  /** Confirms the close dialog. */
  closeConfirm: 'close-confirm',
  /** Cancels the close dialog. */
  closeCancel: 'close-cancel',
  /** Attention mark inside a pane, terminal tab, worktree entry or repo tab, absent without a mark; `data-mark` = input|failed|done|output; `title` gives the number of terminals per mark, one line `<mark>: <count>` per mark present, in rank order. */
  mark: 'mark',
  /** Banner for problems reported on the page, such as a failed copy, a failed host action or a repo that cannot be removed. */
  notice: 'notice',
  /** Terminal container, `data-host` and `data-term`; holds the `.xterm` element; hidden ones are not visible. */
  terminal: 'terminal',
  /** Header button labelled with the page's own hub: the local host's name as the hub lists it on a home page, its `host` on a remote page; present only while there is a remote host; opens the list of `hubsEntry`; coloured like the selected repo tab, hovered or not. */
  hubsMenu: 'hubs-menu',
  /** The open Hubs menu holding the `hubsEntry` items, with a thin border; Escape or a pointer press outside it and the Hubs button closes it. */
  hubsList: 'hubs-list',
  /** One per hub in the open Hubs menu, in order: text = "This machine" or the host name; `aria-current="true"` on the page's own hub. */
  hubsEntry: 'hubs-entry',
  /** Status line beside the Hubs menu for the latest hub opening: `Opening <host>…`, `<host> needs Tailscale login`, `<host>: <message>`, `Installing on <host>…` or `no host named <name>`. */
  hubStatus: 'hub-status',
  /** "Open login link" anchor inside the status line: `href` = the login URL, `target="_blank"`, `rel` with `noopener` and `noreferrer`. */
  hubLogin: 'hub-login',
  /** "Reinstall on <host>" button inside the status line of an outdated remote; sends `installHub`, then opens the hub again. */
  hubReinstall: 'hub-reinstall',
  /** × inside the status line of a failed opening; clears the line. */
  hubDismiss: 'hub-dismiss',
  /** Pill after a worktree row's label: text `<host>`, `<host> · <clone>`, or `<clone>` on a local row of a tab with several local clones; absent on a local row otherwise; `title` = `<host name>: <status>`; opacity below 1 while its host is connecting or reconnecting; `--danger` as its colour, background or border colour while down, outdated or needs-login; its background, colour and border colour depend only on the host name otherwise. */
  hostPill: 'host-pill',
} as const;

/** Mark names in rank order, as `data-mark` values. */
export const MARKS = ['input', 'failed', 'done', 'output'] as const;

/** Performance mark at the start of the worktree-switch input handler (design D13). */
export const SWITCH_START = 'wtd:switch-start';
/** Performance mark just after the first frame painted with the switch applied (design D13). */
export const SWITCH_END = 'wtd:switch-end';

/** Performance mark at the start of a divider-drag pointer-move handler. */
export const DRAG_MOVE = 'wtd:drag-move';
/** Performance mark just after the first frame painted with that move's pane sizes. */
export const DRAG_PAINT = 'wtd:drag-paint';

export const byTestId = (id: string): string => `[data-testid="${id}"]`;

export const repoTab = (path: string): string => `${byTestId(TID.repoTab)}[title="${path}"]`;

export const hostBanner = (host: number): string => `${byTestId(TID.hostBanner)}[data-host="${String(host)}"]`;

export const worktreeEntry = (path: string): string => `${byTestId(TID.worktree)}[data-path="${path}"]`;

/** The repo tab whose `title` holds `entry` on a line of its own: one line per repo of its group, `<host>:<path>` for a remote host's. */
export const groupTab = (entry: string): string => {
  const line = xpathLiteral('\n' + entry + '\n');
  return `xpath=//*[@data-testid="${TID.repoTab}" and contains(concat("\n", @title, "\n"), ${line})]`;
};

/** `text` as an XPath string expression: quoted, or a `concat()` of quoted parts when it holds both quote types. */
export const xpathLiteral = (text: string): string => {
  if (!text.includes('"')) return `"${text}"`;
  if (!text.includes("'")) return `'${text}'`;
  const parts = text
    .split('"')
    .map((part) => `"${part}"`)
    .join(`, '"', `);
  return `concat(${parts})`;
};

/** The sidebar row of `host`'s worktree at `path`: every row carries `data-host` = its host index. */
export const worktreeAt = (host: number, path: string): string => `${worktreeEntry(path)}[data-host="${String(host)}"]`;

export const termTab = (termId: number): string => `${byTestId(TID.termTab)}[data-term="${String(termId)}"]`;

export const pane = (termId: number): string => `${byTestId(TID.pane)}[data-term="${String(termId)}"]`;

export const hubsEntry = (label: string): string => `${byTestId(TID.hubsEntry)}:text-is("${label}")`;

export const terminalBox = (host: number, termId: number): string =>
  `${byTestId(TID.terminal)}[data-host="${String(host)}"][data-term="${String(termId)}"]`;
