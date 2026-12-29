import { rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { git } from '../support/daemon-host.js';
import { byTestId, repoTab, TID, worktreeEntry } from './contract.js';
import {
  createShells,
  expect,
  listedWorktrees,
  LOCAL,
  makeRepoWith,
  openUi,
  REMOTE,
  selectRepo,
  selectWorktree,
  test,
  watcher,
  writeHubConfig,
} from './fixture.js';
import { changeFilter, colourOf, MUTED, openspecRepo, settled, stateWorktree, TEXT } from './openspec.js';
import { cloneAt, installedRemote, listedRows, plainPath, row, selectRow } from './origins.js';
import { routeSessions, sessionLog } from './session-logs.js';

const HOVER = 'Show only worktrees with a Claude session log';

const sessionToggle = (page: Page): Locator => page.locator(byTestId(TID.filterSession));
const starred = (page: Page): Locator => page.locator(byTestId(TID.filterChecked));
const openSwitch = (page: Page): Locator => page.locator(byTestId(TID.filterOpen));
const rowGlyph = (page: Page, path: string): Locator => page.locator(worktreeEntry(path)).locator(byTestId(TID.sessionGlyph));
const checkbox = (path: string): string => `${worktreeEntry(path)} input[type="checkbox"]`;
const sortedListed = async (page: Page): Promise<string[]> => (await listedWorktrees(page)).sort();
const selected = (page: Page, path: string): Promise<void> =>
  expect(page.locator(worktreeEntry(path))).toHaveAttribute('aria-selected', 'true');

/** The `d` of every path of `locator`'s glyph. */
const glyphOf = (locator: Locator): Promise<string> =>
  locator.evaluate((el) => [...el.querySelectorAll('svg path')].map((p) => p.getAttribute('d') ?? '').join(' '));

const boxOf = async (locator: Locator): Promise<{ x: number; width: number }> => {
  const box = await locator.boundingBox();
  if (box === null) throw new Error('the element is not shown');
  return box;
};

/** The horizontal gap from `left`'s right edge to `right`'s left edge. */
const gapBetween = async (left: Locator, right: Locator): Promise<number> => {
  const a = await boxOf(left);
  const b = await boxOf(right);
  return b.x - (a.x + a.width);
};

const setPressed = async (toggle: Locator, on: boolean): Promise<void> => {
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', String(on));
};

const turnOn = (page: Page): Promise<void> => setPressed(sessionToggle(page), true);

test.describe('session log filter', () => {
  test('is a glyph-only button with hover text directly after "Starred", sitting closer to it than "Open" does, in a repo without OpenSpec', async ({
    hub,
    page,
  }) => {
    const { repo, worktrees } = makeRepoWith(hub, 'app', ['a']);
    const [a = ''] = worktrees;
    sessionLog(hub.home, a);
    hub.writeRepos([repo]);
    await openUi(hub, page);
    await expect(rowGlyph(page, a)).toBeVisible();
    const toggle = sessionToggle(page);
    expect(await toggle.evaluate((el) => el.tagName)).toBe('BUTTON');
    expect((await toggle.innerText()).trim()).toBe('');
    await expect(toggle.locator('svg')).toHaveCount(1);
    await expect(toggle).toHaveAttribute('title', HOVER);
    await expect(toggle).toHaveAttribute('aria-label', HOVER);
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect(await glyphOf(toggle)).toBe(await glyphOf(rowGlyph(page, a)));
    expect(await starred(page).evaluate((el, session) => el.nextElementSibling === session, await toggle.elementHandle())).toBe(true);
    const openLabel = page.locator('label', { has: openSwitch(page) });
    expect(await gapBetween(starred(page), toggle)).toBeLessThan(await gapBetween(openLabel, starred(page)));
  });

  test('turned on, shows its glyph in the text colour instead of the muted one, on another background, pressed', async ({ hub, page }) => {
    const { repo } = makeRepoWith(hub, 'app', []);
    hub.writeRepos([repo]);
    await openUi(hub, page);
    const toggle = sessionToggle(page);
    const background = (): Promise<string> => toggle.evaluate((el) => getComputedStyle(el).backgroundColor);
    await expect.poll(() => colourOf(toggle)).toBe(MUTED);
    const off = await background();
    await turnOn(page);
    await expect.poll(() => colourOf(toggle)).toBe(TEXT);
    await expect.poll(background).not.toBe(off);
  });

  test('lists the worktrees with a session log, terminals or not, and the selected one, sending nothing', async ({ hub, page, wire }) => {
    const { repo, worktrees } = makeRepoWith(hub, 'app', ['a', 'b', 'c', 'd', 'e']);
    const [a = '', b = '', c = '', , e = ''] = worktrees;
    sessionLog(hub.home, a);
    sessionLog(hub.home, b);
    hub.writeRepos([repo]);
    await openUi(hub, page);
    await createShells(await watcher(hub, repo), [a, c]);
    await selectWorktree(page, e);
    await expect(rowGlyph(page, b)).toBeVisible();

    const from = wire.markSent();
    await turnOn(page);
    await expect.poll(() => sortedListed(page)).toEqual([a, b, e].sort());
    expect(wire.sentMessages(from)).toEqual([]);
  });

  test('lists gone and prunable worktrees with a session log', async ({ hub, page }) => {
    const route = await routeSessions(page);
    const { repo, worktrees } = makeRepoWith(hub, 'app', ['gone', 'old', 'plain']);
    const [gone = '', old = ''] = worktrees;
    // The daemon gives no entry to an unlisted or prunable worktree; the page counts any entry it receives.
    route.add(LOCAL, repo, [gone, old]);
    rmSync(old, { recursive: true, force: true });
    hub.writeRepos([repo]);
    await openUi(hub, page);
    await createShells(await watcher(hub, repo), [gone]);
    git(repo, 'worktree', 'remove', '--force', gone);
    await expect(page.locator(worktreeEntry(gone))).toHaveAttribute('data-gone', 'true');
    await expect(page.locator(worktreeEntry(old))).toHaveAttribute('data-prunable', 'true');
    await selected(page, repo);

    await turnOn(page);
    await expect.poll(() => sortedListed(page)).toEqual([repo, gone, old].sort());
  });

  test('combines with "Open"', async ({ hub, page }) => {
    const { repo, worktrees } = makeRepoWith(hub, 'app', ['a', 'b', 'c', 'd']);
    const [a = '', b = '', c = '', d = ''] = worktrees;
    sessionLog(hub.home, a);
    sessionLog(hub.home, b);
    hub.writeRepos([repo]);
    await openUi(hub, page);
    await createShells(await watcher(hub, repo), [a, c]);
    await selectWorktree(page, d);
    await expect(rowGlyph(page, b)).toBeVisible();

    await turnOn(page);
    await openSwitch(page).check();
    await expect.poll(() => sortedListed(page)).toEqual([a, d].sort());
  });

  test('combines with "Starred", a change filter and the name search', async ({ hub, page }) => {
    const repo = openspecRepo(join(hub.dir, 'repos'), 'app');
    const a = stateWorktree(repo, 'feat/a', 'active');
    const b = stateWorktree(repo, 'feat/b', 'active');
    const c = stateWorktree(repo, 'feat/c', 'archived');
    const d = stateWorktree(repo, 'feat/d', 'active');
    const e = stateWorktree(repo, 'fix/e', 'active');
    for (const path of [a, c, d, e]) sessionLog(hub.home, path);
    hub.writeRepos([repo]);
    await openUi(hub, page);
    const client = await watcher(hub, repo);
    for (const path of [a, b, c, e]) await client.ok({ t: 'setChecked', worktree: path, checked: true });
    for (const path of [a, b, c, e]) await expect(page.locator(checkbox(path))).toBeChecked();
    await selectWorktree(page, repo);
    await settled(page, [
      [a, 'active'],
      [b, 'active'],
      [c, 'archived'],
      [d, 'active'],
      [e, 'active'],
    ]);

    await turnOn(page);
    await setPressed(starred(page), true);
    await setPressed(changeFilter(page, 'active'), true);
    await page.locator(byTestId(TID.worktreeSearch)).fill('feat');
    await expect.poll(() => sortedListed(page)).toEqual([repo, a].sort());
  });

  test('keeps the selected worktree listed and selected without a session log', async ({ hub, page }) => {
    const { repo, worktrees } = makeRepoWith(hub, 'app', ['a', 'b']);
    const [a = '', b = ''] = worktrees;
    sessionLog(hub.home, a);
    hub.writeRepos([repo]);
    await openUi(hub, page);
    await selectWorktree(page, b);
    await expect(rowGlyph(page, a)).toBeVisible();

    await turnOn(page);
    await expect.poll(() => sortedListed(page)).toEqual([a, b].sort());
    await selected(page, b);
  });

  test('stored as on, lists only the selected worktree until the first claudeSessions, then the logged ones without user action', async ({
    hub,
    page,
  }) => {
    const route = await routeSessions(page);
    const { repo, worktrees } = makeRepoWith(hub, 'app', ['a', 'b']);
    const [, b = ''] = worktrees;
    sessionLog(hub.home, b);
    hub.writeRepos([repo]);
    await openUi(hub, page);
    await turnOn(page);
    await expect.poll(() => sortedListed(page)).toEqual([repo, b].sort());

    route.hold();
    await page.reload();
    await expect(sessionToggle(page)).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => route.held()).toBeGreaterThan(0);
    await expect(page.locator(worktreeEntry(repo))).toBeVisible();
    expect(await listedWorktrees(page)).toEqual([repo]);

    route.release();
    await expect.poll(() => sortedListed(page)).toEqual([repo, b].sort());
  });

  test('follows the daemon: a worktree joins when its log is written and leaves when it goes, without a reload', async ({ hub, page }) => {
    const { repo, worktrees } = makeRepoWith(hub, 'app', ['b']);
    const [b = ''] = worktrees;
    hub.writeRepos([repo]);
    await openUi(hub, page);
    await turnOn(page);
    await expect.poll(() => listedWorktrees(page)).toEqual([repo]);

    const file = sessionLog(hub.home, b);
    await expect.poll(() => sortedListed(page), { timeout: 3000 }).toEqual([repo, b].sort());
    rmSync(file);
    await expect.poll(() => listedWorktrees(page), { timeout: 3000 }).toEqual([repo]);
  });

  test('a new repoState forgets the entries until a claudeSessions lists them again', async ({ hub, page }) => {
    const route = await routeSessions(page);
    const { repo, worktrees } = makeRepoWith(hub, 'app', ['b']);
    const [b = ''] = worktrees;
    sessionLog(hub.home, b);
    hub.writeRepos([repo]);
    await openUi(hub, page);
    await turnOn(page);
    await expect.poll(() => sortedListed(page)).toEqual([repo, b].sort());

    route.replayState(LOCAL, repo);
    await expect.poll(() => listedWorktrees(page)).toEqual([repo]);
    route.replaySessions(LOCAL, repo);
    await expect.poll(() => sortedListed(page)).toEqual([repo, b].sort());
  });

  test('with the same path on this machine and box, lists only the row of the host whose log it is', async ({ hub, page, ssh }) => {
    test.setTimeout(120_000);
    plainPath(hub);
    const remote = await installedRemote(hub, ssh, 'box');
    const { repo, worktrees } = cloneAt(join(remote.home, 'app'), 'app', ['feat']);
    const [feat = ''] = worktrees;
    sessionLog(remote.home, repo);
    writeHubConfig(hub, { repos: [repo], hosts: [{ name: 'box', ssh: 'box', repos: [repo] }] });
    await openUi(hub, page);
    await expect
      .poll(() => listedRows(page), { timeout: 20_000 })
      .toEqual([row(LOCAL, repo), row(LOCAL, feat), row(REMOTE, repo), row(REMOTE, feat)]);
    await selectRow(page, LOCAL, feat);

    await turnOn(page);
    await expect.poll(() => listedRows(page), { timeout: 15_000 }).toEqual([row(LOCAL, feat), row(REMOTE, repo)]);
  });

  test('persists per tab across a reload, leaving the tab’s other settings and the other tab alone', async ({ hub, page }) => {
    const repo = openspecRepo(join(hub.dir, 'repos'), 'app');
    const x = stateWorktree(repo, 'feat/x', 'archived');
    const y = stateWorktree(repo, 'feat/y', 'archived');
    const second = makeRepoWith(hub, 'second', ['s']);
    const [s = ''] = second.worktrees;
    sessionLog(hub.home, x);
    hub.writeRepos([repo, second.repo]);
    await openUi(hub, page);
    const client = await watcher(hub, repo);
    await createShells(client, [x, y]);
    for (const path of [x, y]) await client.ok({ t: 'setChecked', worktree: path, checked: true });
    for (const path of [x, y]) await expect(page.locator(checkbox(path))).toBeChecked();
    await selectRepo(page, repo);
    await selectWorktree(page, repo);
    await settled(page, [
      [x, 'archived'],
      [y, 'archived'],
    ]);
    await setPressed(starred(page), true);
    await openSwitch(page).check();
    await setPressed(changeFilter(page, 'archived'), true);
    await page.locator(byTestId(TID.worktreeSearch)).fill('feat');
    await expect.poll(() => sortedListed(page)).toEqual([repo, x, y].sort());
    await turnOn(page);
    await expect.poll(() => sortedListed(page)).toEqual([repo, x].sort());

    await selectRepo(page, second.repo);
    await expect(sessionToggle(page)).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(() => sortedListed(page)).toEqual([second.repo, s].sort());

    await page.reload();
    await expect(page.locator(repoTab(second.repo))).toHaveAttribute('aria-selected', 'true');
    await expect(sessionToggle(page)).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(() => sortedListed(page)).toEqual([second.repo, s].sort());
    await selectRepo(page, repo);
    await expect(sessionToggle(page)).toHaveAttribute('aria-pressed', 'true');
    await expect(starred(page)).toHaveAttribute('aria-pressed', 'true');
    await expect(openSwitch(page)).toBeChecked();
    await expect(changeFilter(page, 'archived')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator(byTestId(TID.worktreeSearch))).toHaveValue('feat');
    await expect.poll(() => sortedListed(page)).toEqual([repo, x].sort());
  });

  test('switching to a tab with another setting shows it without a transition', async ({ hub, page }) => {
    const { repo } = makeRepoWith(hub, 'app', []);
    const second = makeRepoWith(hub, 'second', []);
    hub.writeRepos([repo, second.repo]);
    await openUi(hub, page);
    await selectRepo(page, repo);
    await page.addStyleTag({ content: '* , *::before, *::after { transition-duration: 10s !important; }' });
    const animating = (): Promise<boolean> =>
      sessionToggle(page).evaluate((el) => el.getAnimations({ subtree: true }).some((a) => a.playState === 'running'));
    await turnOn(page);

    await selectRepo(page, second.repo);
    await expect(sessionToggle(page)).toHaveAttribute('aria-pressed', 'false');
    expect(await animating()).toBe(false);
    await selectRepo(page, repo);
    await expect(sessionToggle(page)).toHaveAttribute('aria-pressed', 'true');
    expect(await animating()).toBe(false);
  });

  test('a refused storage write still narrows the list and is reported on the page', async ({ hub, page }) => {
    const { repo, worktrees } = makeRepoWith(hub, 'app', ['b', 'c']);
    const [b = ''] = worktrees;
    sessionLog(hub.home, b);
    hub.writeRepos([repo]);
    await page.addInitScript(() => {
      // eslint-disable-next-line @typescript-eslint/unbound-method -- called below with each storage as `this`
      const setItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function (this: Storage, key: string, value: string): void {
        if (key === 'wtd.sessionFilters') throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
        setItem.call(this, key, value);
      };
    });
    await openUi(hub, page);
    await expect(rowGlyph(page, b)).toBeVisible();
    await expect(page.locator(byTestId(TID.notice))).toHaveCount(0);
    await turnOn(page);
    await expect.poll(() => sortedListed(page)).toEqual([repo, b].sort());
    await expect(page.locator(byTestId(TID.notice))).toContainText("Saving the page's settings failed: The quota has been exceeded.");
  });
});

test.describe('session log filter and the default selection', () => {
  test('toggling it on and off leaves the default selection', async ({ hub, page }) => {
    const { repo, worktrees } = makeRepoWith(hub, 'app', ['a', 'b']);
    const [a = '', b = ''] = worktrees;
    sessionLog(hub.home, b);
    hub.writeRepos([repo]);
    await openUi(hub, page);
    await selected(page, repo);
    await expect(rowGlyph(page, b)).toBeVisible();

    await turnOn(page);
    await expect.poll(() => sortedListed(page)).toEqual([repo, b].sort());
    await selected(page, repo);
    await setPressed(sessionToggle(page), false);
    await expect.poll(() => sortedListed(page)).toEqual([repo, a, b].sort());
    await selected(page, repo);
    expect(await page.evaluate(() => localStorage.getItem('wtd.worktrees'))).toBeNull();
  });

  test('at first show ignores it when stored as on', async ({ hub, page }) => {
    const { repo, worktrees } = makeRepoWith(hub, 'app', ['a', 'b']);
    const [, b = ''] = worktrees;
    sessionLog(hub.home, b);
    hub.writeRepos([repo]);
    await openUi(hub, page);
    await expect(rowGlyph(page, b)).toBeVisible();
    await turnOn(page);
    await page.evaluate(() => {
      localStorage.removeItem('wtd.worktrees');
    });

    await page.reload();
    await expect(sessionToggle(page)).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => sortedListed(page)).toEqual([repo, b].sort());
    await selected(page, repo);
  });
});

test.describe('session log filter and worktree navigation', () => {
  test('Alt+Down and Alt+Up move through the worktrees with a session log, stopping at the end', async ({ hub, page }) => {
    const { repo, worktrees } = makeRepoWith(hub, 'app', ['a', 'b', 'c', 'd']);
    const [, b = '', , d = ''] = worktrees;
    sessionLog(hub.home, b);
    sessionLog(hub.home, d);
    hub.writeRepos([repo]);
    await openUi(hub, page);
    await selected(page, repo);
    await turnOn(page);
    await expect.poll(() => sortedListed(page)).toEqual([repo, b, d].sort());

    await page.keyboard.press('Alt+ArrowDown');
    await selected(page, b);
    await page.keyboard.press('Alt+ArrowDown');
    await selected(page, d);
    await page.keyboard.press('Alt+ArrowDown');
    await selected(page, d);
    await page.keyboard.press('Alt+ArrowUp');
    await selected(page, b);
  });
});
