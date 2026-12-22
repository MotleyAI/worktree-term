import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { addWorktree, git, makeRepo, waitUntil } from '../support/daemon-host.js';
import { installRemote } from '../support/fake-ssh.js';
import { GitShim } from '../support/git-shim.js';
import { byTestId, TID, worktreeAt, worktreeEntry } from './contract.js';
import {
  createShells,
  expect,
  listedWorktrees,
  LOCAL,
  nodeRemote,
  openUi,
  REMOTE,
  selectWorktree,
  test,
  watcher,
  writeHubConfig,
} from './fixture.js';
import {
  activeDir,
  archive,
  archivedDir,
  changeFilter,
  changeFilters,
  changeIcon,
  changeWorktree,
  colourOf,
  COLOURS,
  commitOpenspec,
  idOf,
  openspecRepo,
  push,
  removeOpenspecDir,
} from './openspec.js';
import { selectGroup } from './origins.js';

const GITHUB = 'https://github.com/acme/app.git';
const TASKS = `${'- [x] done\n'.repeat(7)}- [ ] open\n- [ ] open\n`;

const rightEdge = async (locator: Locator): Promise<number> => {
  const box = await locator.boundingBox();
  if (box === null) throw new Error('the element is not shown');
  return box.x + box.width;
};

const prIconOf = (page: Page, path: string): Locator => page.locator(worktreeEntry(path)).locator(byTestId(TID.prIcon));

const attention = `${byTestId(TID.mark)}, ${byTestId(TID.ring)}`;
const attentionOf = (page: Page, path: string): Locator => page.locator(worktreeEntry(path)).locator(attention);

/** Whether the element after `locator` matches `selector`. */
const followedBy = (locator: Locator, selector: string): Promise<boolean> =>
  locator.evaluate((el, s) => el.nextElementSibling?.matches(s) === true, selector);

test.describe('OpenSpec change icons', () => {
  test('show each state as its glyph in its colour, and nothing for a worktree without a change', async ({ hub, page }) => {
    const repo = openspecRepo(join(hub.dir, 'repos'), 'app');
    const active = changeWorktree(repo, 'egor/dev-1-active', TASKS);
    const uncommitted = changeWorktree(repo, 'egor/dev-2-uncommitted');
    archive(uncommitted, 'dev-2-uncommitted');
    const unpushed = changeWorktree(repo, 'egor/dev-3-unpushed');
    archive(unpushed, 'dev-3-unpushed');
    commitOpenspec(unpushed, 'archive');
    const archived = changeWorktree(repo, 'egor/dev-4-archived');
    archive(archived, 'dev-4-archived');
    commitOpenspec(archived, 'archive');
    push(archived, 'egor/dev-4-archived');
    const conflict = changeWorktree(repo, 'egor/dev-5-conflict');
    archive(conflict, 'dev-5-conflict');
    git(conflict, 'checkout', '-q', 'HEAD', '--', 'openspec/changes/dev-5-conflict');
    const none = changeWorktree(repo, 'egor/dev-6-none');
    git(none, 'checkout', '-q', '-b', 'egor/dev-7-other');
    hub.writeRepos([repo]);
    await openUi(hub, page);
    const expected = [
      [active, 'active', 'tasklist', 'blue'],
      [uncommitted, 'uncommitted', 'archive', 'amber'],
      [unpushed, 'unpushed', 'archive', 'amber'],
      [archived, 'archived', 'archive', 'purple'],
      [conflict, 'conflict', 'alert', 'red'],
    ] as const;
    for (const [path, state, glyph, hue] of expected) {
      await expect(changeIcon(page, path)).toHaveAttribute('data-state', state);
      await expect(changeIcon(page, path)).toHaveAttribute('data-glyph', glyph);
      expect(await colourOf(changeIcon(page, path))).toBe(COLOURS[hue]);
    }
    await expect(page.locator(worktreeEntry(none))).toBeVisible();
    await expect(changeIcon(page, none)).toHaveCount(0);
    await expect(changeIcon(page, repo)).toHaveCount(0);
  });

  test('give one line on hover', async ({ hub, page }) => {
    const repo = openspecRepo(join(hub.dir, 'repos'), 'app');
    const progress = changeWorktree(repo, 'egor/dev-1-foo', TASKS);
    const empty = changeWorktree(repo, 'egor/dev-8-empty', null);
    const uncommitted = changeWorktree(repo, 'egor/dev-9-moved');
    archive(uncommitted, 'dev-9-moved');
    const unpushed = changeWorktree(repo, 'egor/dev-2-bar');
    archive(unpushed, 'dev-2-bar');
    commitOpenspec(unpushed, 'archive');
    hub.writeRepos([repo]);
    await openUi(hub, page);
    for (const [path, line] of [
      [progress, 'dev-1-foo · in progress · 7/9 tasks'],
      [empty, 'dev-8-empty · in progress · no tasks'],
      [uncommitted, 'dev-9-moved · archived · not committed'],
      [unpushed, 'dev-2-bar · archived · not pushed'],
    ] as const) {
      await expect(changeIcon(page, path)).toHaveAttribute('title', line);
      await expect(changeIcon(page, path)).toHaveAttribute('aria-label', line);
    }
  });

  test('sit directly left of the pull request icon, or of the mark or ring without one', async ({ hub, gh, page }) => {
    const repo = openspecRepo(join(hub.dir, 'repos'), 'app');
    const withPr = changeWorktree(repo, 'egor/dev-1-pr');
    const withoutPr = changeWorktree(repo, 'egor/dev-2-nopr');
    git(repo, 'remote', 'set-url', 'origin', GITHUB);
    gh.behave({ kind: 'answer', prs: { 'egor/dev-1-pr': { number: 5 } } });
    hub.writeRepos([repo]);
    await openUi(hub, page);
    const client = await watcher(hub, repo);
    await createShells(client, [withPr, withoutPr]);
    await expect(prIconOf(page, withPr)).toBeVisible();
    await expect(changeIcon(page, withPr)).toBeVisible();
    await expect(changeIcon(page, withoutPr)).toBeVisible();
    await expect(attentionOf(page, withPr)).toBeVisible();
    await expect(attentionOf(page, withoutPr)).toBeVisible();
    expect(await followedBy(changeIcon(page, withPr), byTestId(TID.prIcon))).toBe(true);
    expect(await followedBy(prIconOf(page, withPr), attention)).toBe(true);
    expect(await followedBy(changeIcon(page, withoutPr), attention)).toBe(true);
    const prBox = await prIconOf(page, withPr).boundingBox();
    expect(await rightEdge(changeIcon(page, withPr))).toBeLessThanOrEqual(prBox?.x ?? 0);
    const markBox = await attentionOf(page, withoutPr).boundingBox();
    expect(await rightEdge(changeIcon(page, withoutPr))).toBeLessThanOrEqual(markBox?.x ?? 0);
  });

  test('a row without a change reserves no space, its pull request icon, mark and ring aligned with the others', async ({
    hub,
    gh,
    page,
  }) => {
    const repo = openspecRepo(join(hub.dir, 'repos'), 'app');
    const withChange = changeWorktree(repo, 'egor/dev-1-change');
    const withoutChange = changeWorktree(repo, 'egor/dev-2-none');
    git(withoutChange, 'checkout', '-q', '-b', 'egor/dev-3-plain');
    git(repo, 'remote', 'set-url', 'origin', GITHUB);
    gh.behave({ kind: 'answer', prs: { 'egor/dev-1-change': { number: 1 }, 'egor/dev-3-plain': { number: 2 } } });
    hub.writeRepos([repo]);
    await openUi(hub, page);
    const client = await watcher(hub, repo);
    await createShells(client, [withChange, withoutChange]);
    await expect(changeIcon(page, withChange)).toBeVisible();
    await expect(prIconOf(page, withoutChange)).toBeVisible();
    await expect(attentionOf(page, withoutChange)).toBeVisible();
    await expect(changeIcon(page, withoutChange)).toHaveCount(0);
    expect(await rightEdge(prIconOf(page, withChange))).toBeCloseTo(await rightEdge(prIconOf(page, withoutChange)), 0);
    expect(await rightEdge(attentionOf(page, withChange))).toBeCloseTo(await rightEdge(attentionOf(page, withoutChange)), 0);
    const beforeLabelOrPill = `${byTestId(TID.worktreeLabel)}, ${byTestId(TID.hostPill)}`;
    expect(await prIconOf(page, withoutChange).evaluate((el, s) => el.previousElementSibling?.matches(s) === true, beforeLabelOrPill)).toBe(
      true,
    );
  });

  test('a click on the icon selects its row and opens no window', async ({ hub, page, context }) => {
    const repo = openspecRepo(join(hub.dir, 'repos'), 'app');
    const wt = changeWorktree(repo, 'egor/dev-1-foo');
    hub.writeRepos([repo]);
    await openUi(hub, page);
    await selectWorktree(page, repo);
    await expect(changeIcon(page, wt)).toBeVisible();
    expect(await changeIcon(page, wt).evaluate((el) => el.closest('a') === null && !el.hasAttribute('href'))).toBe(true);
    const opened: Page[] = [];
    context.on('page', (p) => opened.push(p));
    await changeIcon(page, wt).click();
    await expect(page.locator(worktreeEntry(wt))).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator(worktreeEntry(repo))).toHaveAttribute('aria-selected', 'false');
    await page.waitForTimeout(300); // NOSONAR(S2925) — absence check: nothing to synchronise on
    expect(opened).toEqual([]);
  });

  test('follows archive, commit and push, and goes once the branch has no change, without a reload', async ({ hub, page }) => {
    const repo = openspecRepo(join(hub.dir, 'repos'), 'app');
    const branch = 'egor/dev-1-foo';
    const wt = changeWorktree(repo, branch, TASKS);
    push(wt, branch);
    hub.writeRepos([repo]);
    await openUi(hub, page);
    await expect(changeIcon(page, wt)).toHaveAttribute('data-glyph', 'tasklist');
    writeFileSync(join(activeDir(wt, idOf(branch)), 'tasks.md'), TASKS.replace('- [ ] open', '- [x] open'));
    await expect(changeIcon(page, wt)).toHaveAttribute('title', 'dev-1-foo · in progress · 8/9 tasks');
    archive(wt, idOf(branch));
    await expect(changeIcon(page, wt)).toHaveAttribute('data-state', 'uncommitted');
    await expect(changeIcon(page, wt)).toHaveAttribute('data-glyph', 'archive');
    expect(await colourOf(changeIcon(page, wt))).toBe(COLOURS.amber);
    commitOpenspec(wt, 'archive');
    await expect(changeIcon(page, wt)).toHaveAttribute('data-state', 'unpushed');
    git(wt, 'push', '-q', 'origin', branch);
    await expect(changeIcon(page, wt)).toHaveAttribute('data-state', 'archived');
    expect(await colourOf(changeIcon(page, wt))).toBe(COLOURS.purple);
    git(wt, 'checkout', '-q', '-b', 'egor/dev-9-other');
    await expect(changeIcon(page, wt)).toHaveCount(0);
  });

  test('rows show at once while change computations hang', async ({ hub, page }) => {
    const repo = openspecRepo(join(hub.dir, 'repos'), 'app');
    const wt = changeWorktree(repo, 'egor/dev-1-foo');
    archive(wt, 'dev-1-foo');
    const shim = new GitShim(join(hub.dir, 'git-shim'));
    shim.behave('hang', repo);
    hub.extraEnv = { ...hub.extraEnv, PATH: shim.path };
    hub.writeRepos([repo]);
    try {
      await openUi(hub, page);
      await expect(page.locator(worktreeEntry(repo))).toBeVisible();
      await expect(page.locator(worktreeEntry(wt))).toBeVisible();
      await waitUntil(() => shim.running().length > 0, 'a hung git run');
      await expect(page.locator(byTestId(TID.changeIcon))).toHaveCount(0);
    } finally {
      shim.cleanup();
    }
  });

  test('the change filters appear and go with the openspec/ directory, a stored setting applying again, without a reload', async ({
    hub,
    page,
  }) => {
    const repo = makeRepo(join(hub.dir, 'repos', 'app'));
    const bare = join(hub.dir, 'repos', 'app.origin.git');
    git(hub.dir, 'init', '-q', '--bare', '-b', 'main', bare);
    git(repo, 'remote', 'add', 'origin', bare);
    git(repo, 'push', '-q', 'origin', 'main');
    git(repo, 'remote', 'set-head', 'origin', 'main');
    const plain = addWorktree(repo, `${repo}.worktrees/plain`, 'plain');
    const branch = 'egor/dev-1-foo';
    const wt = addWorktree(repo, `${repo}.worktrees/foo`, branch);
    mkdirSync(archivedDir(wt, idOf(branch)), { recursive: true });
    writeFileSync(join(archivedDir(wt, idOf(branch)), 'proposal.md'), '## Why\n');
    commitOpenspec(wt, 'archived');
    push(wt, branch);
    removeOpenspecDir(wt);
    hub.writeRepos([repo]);
    await openUi(hub, page);
    await selectWorktree(page, repo);
    await expect(page.locator(worktreeEntry(plain))).toBeVisible();
    await expect(changeFilters(page)).toHaveCount(0);

    git(wt, 'checkout', '-q', '--', 'openspec');
    await expect(changeFilters(page)).toHaveCount(5);
    await expect(changeIcon(page, wt)).toHaveAttribute('data-state', 'archived');
    await changeFilter(page, 'archived').click();
    await expect.poll(async () => (await listedWorktrees(page)).sort()).toEqual([repo, wt].sort());

    removeOpenspecDir(wt);
    await expect(changeFilters(page)).toHaveCount(0);
    await expect.poll(async () => (await listedWorktrees(page)).sort()).toEqual([repo, plain, wt].sort());

    git(wt, 'checkout', '-q', '--', 'openspec');
    await expect(changeFilter(page, 'archived')).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(async () => (await listedWorktrees(page)).sort()).toEqual([repo, wt].sort());
  });

  test('under "Archived", a worktree whose change is archived, committed and pushed joins the list only once archived, without a reload', async ({
    hub,
    page,
    wire,
  }) => {
    const repo = openspecRepo(join(hub.dir, 'repos'), 'app');
    const branch = 'egor/dev-1-foo';
    const wt = changeWorktree(repo, branch);
    push(wt, branch);
    hub.writeRepos([repo]);
    await openUi(hub, page);
    await selectWorktree(page, repo);
    await expect(changeIcon(page, wt)).toHaveAttribute('data-state', 'active');
    await changeFilter(page, 'archived').click();
    await expect.poll(() => listedWorktrees(page)).toEqual([repo]);

    const reached = (state: string, from: number): boolean =>
      wire
        .receivedFromHost(LOCAL, from)
        .some((m) => m.t === 'changeStatus' && m.changes.some((c) => c.worktree === wt && c.state === state));
    let from = wire.markReceived();
    archive(wt, idOf(branch));
    await expect.poll(() => reached('uncommitted', from)).toBe(true);
    await expect(page.locator(worktreeEntry(wt))).toHaveCount(0);
    from = wire.markReceived();
    commitOpenspec(wt, 'archive');
    await expect.poll(() => reached('unpushed', from)).toBe(true);
    await expect(page.locator(worktreeEntry(wt))).toHaveCount(0);
    git(wt, 'push', '-q', 'origin', branch);
    await expect(changeIcon(page, wt)).toHaveAttribute('data-state', 'archived');
    await expect.poll(async () => (await listedWorktrees(page)).sort()).toEqual([repo, wt].sort());
  });

  test('show on a remote host row as on a local one', async ({ hub, page, ssh }) => {
    test.setTimeout(120_000);
    const remote = nodeRemote(ssh, 'box');
    const app = openspecRepo(remote.home, 'app');
    const wt = changeWorktree(app, 'egor/dev-1-foo', TASKS);
    await installRemote(hub, ssh, 'box');
    writeHubConfig(hub, { hosts: [{ name: 'box', ssh: 'box', repos: [app] }] });
    await openUi(hub, page);
    await selectGroup(page, `box:${app}`);
    await expect(page.locator(worktreeAt(REMOTE, wt))).toBeVisible({ timeout: 15_000 });
    await expect(changeIcon(page, wt, REMOTE)).toHaveAttribute('data-state', 'active');
    await expect(changeIcon(page, wt, REMOTE)).toHaveAttribute('title', 'dev-1-foo · in progress · 7/9 tasks');
  });
});
