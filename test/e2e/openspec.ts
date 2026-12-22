import { appendFileSync, mkdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { addWorktree, git } from '../support/daemon-host.js';
import { byTestId, TID, worktreeAt } from './contract.js';
import { expect } from './fixture.js';

export const SPEC = 'openspec/specs/web/spec.md';
export const DATE = '2026-12-16';

const write = (path: string, content: string): void => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
};

/** Stages everything under `openspec/` in `wt` and commits it. */
export const commitOpenspec = (wt: string, message: string): void => {
  git(wt, 'add', '-A', '--', 'openspec');
  git(wt, 'commit', '-q', '-m', message);
};

/** Makes `<dir>/<name>` with specs committed on `main`, pushed to a bare `origin` beside it whose HEAD names `main`; returns its real path. */
export const openspecRepo = (dir: string, name: string): string => {
  const path = join(dir, name);
  mkdirSync(path, { recursive: true });
  git(path, 'init', '-q', '-b', 'main');
  write(join(path, SPEC), '# Web\n');
  git(path, 'add', '-A');
  git(path, 'commit', '-q', '-m', 'specs');
  const bare = join(dir, `${name}.origin.git`);
  git(dir, 'init', '-q', '--bare', '-b', 'main', bare);
  git(path, 'remote', 'add', 'origin', bare);
  git(path, 'push', '-q', 'origin', 'main');
  git(path, 'remote', 'set-head', 'origin', 'main');
  return realpathSync(path);
};

/** The change id `branch` maps to. */
export const idOf = (branch: string): string =>
  (branch.includes('/') ? branch.slice(branch.indexOf('/') + 1) : branch).replaceAll('_', '-');

export const activeDir = (wt: string, id: string): string => join(wt, 'openspec', 'changes', id);
export const archivedDir = (wt: string, id: string): string => join(wt, 'openspec', 'changes', 'archive', `${DATE}-${id}`);

/** A linked worktree of `repo` on `branch` with a committed active change; `tasks` is its tasks.md, none when null. */
export const changeWorktree = (repo: string, branch: string, tasks: string | null = '- [ ] a\n'): string => {
  const wt = addWorktree(repo, `${repo}.worktrees/${branch.replaceAll('/', '-')}`, branch);
  const id = idOf(branch);
  write(join(activeDir(wt, id), 'proposal.md'), '## Why\n');
  if (tasks !== null) write(join(activeDir(wt, id), 'tasks.md'), tasks);
  commitOpenspec(wt, 'plan');
  return wt;
};

/** What `openspec archive` does: moves the active folder under the archive and merges into the specs. */
export const archive = (wt: string, id: string): void => {
  mkdirSync(dirname(archivedDir(wt, id)), { recursive: true });
  renameSync(activeDir(wt, id), archivedDir(wt, id));
  appendFileSync(join(wt, SPEC), `\n## ${id}\n`);
};

/** Pushes `branch` from `wt` to `origin`, tracking it. */
export const push = (wt: string, branch: string): void => {
  git(wt, 'push', '-q', '-u', 'origin', branch);
};

/** The change icon of the row of `path` on `host`. */
export const changeIcon = (page: Page, path: string, host = 0): Locator =>
  page.locator(worktreeAt(host, path)).locator(byTestId(TID.changeIcon));

/** The computed `color` of each glyph colour. */
export const COLOURS = {
  blue: 'rgb(88, 166, 255)',
  amber: 'rgb(210, 153, 34)',
  purple: 'rgb(163, 113, 247)',
  red: 'rgb(248, 81, 73)',
} as const;

/** `locator`'s computed `color`. */
export const colourOf = (locator: Locator): Promise<string> => locator.evaluate((el) => getComputedStyle(el).color);

/** `--muted` and `--text`, as computed. */
export const MUTED = 'rgb(146, 153, 166)';
export const TEXT = 'rgb(231, 233, 237)';

export type ChangeKind = 'active' | 'local' | 'archived' | 'conflict' | 'none';

/** The change filter toggles in their order: test id, hover text, glyph colour when on. */
export const CHANGE_FILTERS: readonly { kind: ChangeKind; tid: string; hover: string; on: string }[] = [
  { kind: 'active', tid: TID.changeFilterActive, hover: 'Show only worktrees whose change is in progress', on: COLOURS.blue },
  {
    kind: 'local',
    tid: TID.changeFilterLocal,
    hover: 'Show only worktrees whose change is archived but not committed or not pushed',
    on: COLOURS.amber,
  },
  { kind: 'archived', tid: TID.changeFilterArchived, hover: 'Show only worktrees whose change is archived', on: COLOURS.purple },
  {
    kind: 'conflict',
    tid: TID.changeFilterConflict,
    hover: 'Show only worktrees whose change is both active and archived',
    on: COLOURS.red,
  },
  { kind: 'none', tid: TID.changeFilterNone, hover: 'Show only worktrees without a change icon', on: TEXT },
];

/** The change filter toggle of `kind`. */
export const changeFilter = (page: Page, kind: ChangeKind): Locator =>
  page.locator(byTestId(CHANGE_FILTERS.find((f) => f.kind === kind)?.tid ?? ''));

/** Every change filter toggle shown. */
export const changeFilters = (page: Page): Locator => page.locator(CHANGE_FILTERS.map((f) => byTestId(f.tid)).join(', '));

/** Gives `wt` an empty `openspec/` directory. */
export const addOpenspecDir = (wt: string): void => {
  mkdirSync(join(wt, 'openspec'), { recursive: true });
};

/** Removes `wt`'s `openspec/` directory. */
export const removeOpenspecDir = (wt: string): void => {
  rmSync(join(wt, 'openspec'), { recursive: true, force: true });
};

export type ChangeState = 'active' | 'uncommitted' | 'unpushed' | 'archived' | 'conflict';

/** A linked worktree of an `openspecRepo` on `branch` whose change is in `state`. */
export const stateWorktree = (repo: string, branch: string, state: ChangeState): string => {
  const wt = changeWorktree(repo, branch);
  const id = idOf(branch);
  if (state === 'active') return wt;
  archive(wt, id);
  if (state === 'conflict') git(wt, 'checkout', '-q', 'HEAD', '--', `openspec/changes/${id}`);
  if (state === 'uncommitted' || state === 'conflict') return wt;
  commitOpenspec(wt, 'archive');
  if (state === 'archived') push(wt, branch);
  return wt;
};

/** Waits until each `[path, state]` row shows its change icon in that state. */
export const settled = async (page: Page, rows: readonly (readonly [string, ChangeState])[], host = 0): Promise<void> => {
  for (const [path, state] of rows) await expect(changeIcon(page, path, host)).toHaveAttribute('data-state', state, { timeout: 10_000 });
};
