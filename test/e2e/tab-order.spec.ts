import type { Locator, Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { HubHost } from '../support/hub-host.js';
import { byTestId, repoTab, TID, worktreeEntry } from './contract.js';
import { expect, focusBody, LOCAL, makeRepoWith, openPage, openUi, selectRepo, selectWorktree, test } from './fixture.js';
import { cloneAt, localName, plainPath } from './origins.js';
import type { WireRecorder } from './wire.js';

/** Repo tabs carrying a drop-gap mark. */
const MARKED = `${byTestId(TID.repoTab)}.drop-before, ${byTestId(TID.repoTab)}.drop-after`;

const configSchema = z.looseObject({ repos: z.array(z.string()), tabOrder: z.array(z.string()).optional() });
const configOf = (hub: HubHost): z.infer<typeof configSchema> => configSchema.parse(JSON.parse(readFileSync(hub.configPath, 'utf8')));

/** The orders of the `setTabOrder` requests the page sent since `from`. */
const ordersSent = (wire: WireRecorder, from = 0): string[][] =>
  wire.sentMessages(from).flatMap((m) => (m.t === 'setTabOrder' ? [m.order] : []));

/** The repo tabs' titles, in the order shown. */
const tabTitles = (page: Page): Promise<string[]> =>
  page.locator(byTestId(TID.repoTab)).evaluateAll((tabs: HTMLElement[]) => tabs.map((t) => t.title));

const tab = (page: Page, path: string): Locator => page.locator(repoTab(path));

/** Waits until the tabs show `titles` in that order and no host status, which would still resize them. */
const settled = async (page: Page, titles: readonly string[]): Promise<void> => {
  await expect.poll(() => tabTitles(page)).toEqual(titles);
  await expect(page.locator(`${byTestId(TID.repoTab)} ${byTestId(TID.hostStatus)}`)).toHaveCount(0);
};

/** A point over the middle of the left or right half of the tab at `path`, relative to it. */
const halfOf = async (page: Page, path: string, half: 'left' | 'right'): Promise<{ x: number; y: number }> => {
  const box = await tab(page, path).boundingBox();
  if (box === null) throw new Error(`no tab ${path}`);
  return { x: box.width * (half === 'left' ? 0.25 : 0.75), y: box.height / 2 };
};

/** Drags the tab at `from` and drops it over `half` of the tab at `onto`. */
const dragTab = async (page: Page, from: string, onto: string, half: 'left' | 'right'): Promise<void> => {
  await tab(page, from).dragTo(tab(page, onto), { targetPosition: await halfOf(page, onto, half) });
};

/** Presses the pointer on the tab at `from`, starting a drag at the first move. */
const pressOn = async (page: Page, from: string): Promise<void> => {
  await tab(page, from).hover();
  await page.mouse.down();
};

/** Moves the pressed pointer over `half` of the tab at `onto`. */
const moveOver = async (page: Page, onto: string, half: 'left' | 'right'): Promise<void> => {
  const box = await tab(page, onto).boundingBox();
  if (box === null) throw new Error(`no tab ${onto}`);
  const at = await halfOf(page, onto, half);
  await page.mouse.move(box.x + at.x, box.y + at.y, { steps: 8 });
};

/** Dispatches each of the drag events `types` on the tab at `path`, over the middle of its left half. */
const dispatchDrag = (page: Page, path: string, types: readonly string[]): Promise<void> =>
  page.evaluate(
    ({ selector, types }) => {
      const target = document.querySelector(selector);
      if (target === null) throw new Error(`no ${selector}`);
      const box = target.getBoundingClientRect();
      for (const type of types) {
        const init = {
          bubbles: true,
          cancelable: true,
          dataTransfer: new DataTransfer(),
          clientX: box.left + box.width / 4,
          clientY: box.top + box.height / 2,
        };
        target.dispatchEvent(new DragEvent(type, init));
      }
    },
    { selector: repoTab(path), types },
  );

/** Three origin-less repos `a`, `b`, `c` listed in that order, `a` with a linked worktree `feat`; returns their paths. */
const threeRepos = (hub: HubHost): { a: string; b: string; c: string; feat: string } => {
  const { repo: a, worktrees } = makeRepoWith(hub, 'a', ['feat']);
  const { repo: b } = makeRepoWith(hub, 'b', []);
  const { repo: c } = makeRepoWith(hub, 'c', []);
  hub.writeRepos([a, b, c]);
  return { a, b, c, feat: worktrees[0] ?? '' };
};

test.describe('repo tab order', () => {
  test('dragging a tab onto the left half of the first sends the new order once, and every page and config.json follow it', async ({
    hub,
    page,
    wire,
    context,
  }) => {
    const { a, b, c } = threeRepos(hub);
    await openUi(hub, page);
    const other = await openPage(hub, context);
    await settled(page, [a, b, c]);
    await settled(other.page, [a, b, c]);
    const local = await localName(wire);
    const mark = wire.markSent();

    await dragTab(page, c, a, 'left');
    await expect.poll(() => tabTitles(page)).toEqual([c, a, b]);
    expect(ordersSent(wire, mark)).toEqual([[`${local}:${c}`, `${local}:${a}`, `${local}:${b}`]]);
    await expect.poll(() => tabTitles(other.page)).toEqual([c, a, b]);
    expect(configOf(hub).tabOrder).toEqual([`${local}:${c}`, `${local}:${a}`, `${local}:${b}`]);
    await expect(page.locator(MARKED)).toHaveCount(0);
  });

  test('dragging a tab onto the right half of the last moves it to the end', async ({ hub, page }) => {
    const { a, b, c } = threeRepos(hub);
    await openUi(hub, page);
    await settled(page, [a, b, c]);

    await dragTab(page, a, c, 'right');
    await expect.poll(() => tabTitles(page)).toEqual([b, c, a]);
  });

  test('the order survives a reload, origin groups included', async ({ hub, page, wire }) => {
    plainPath(hub);
    const paths = ['a', 'b', 'c'].map((name) => cloneAt(join(hub.dir, 'repos', name), name).repo);
    const [a = '', b = '', c = ''] = paths;
    hub.writeRepos(paths);
    await openUi(hub, page);
    // Until its repoState arrives a tab is keyed by its repo, not its origin.
    await expect.poll(() => new Set(wire.receivedFromHost(LOCAL).flatMap((m) => (m.t === 'repoState' ? [m.repo] : []))).size).toBe(3);
    await settled(page, [a, b, c]);

    await dragTab(page, c, a, 'left');
    await expect.poll(() => tabTitles(page)).toEqual([c, a, b]);
    expect(configOf(hub).tabOrder).toEqual(['origin:git.invalid/acme/c', 'origin:git.invalid/acme/a', 'origin:git.invalid/acme/b']);
    await page.reload();
    await expect.poll(() => tabTitles(page)).toEqual([c, a, b]);
  });

  test('a tab held over the right half of another marks only the gap after it and sends nothing', async ({ hub, page, wire }) => {
    const { a, b, c } = threeRepos(hub);
    await openUi(hub, page);
    await settled(page, [a, b, c]);
    const mark = wire.markSent();

    await pressOn(page, a);
    await moveOver(page, b, 'right');
    await expect(tab(page, b)).toHaveClass(/\bdrop-after\b/);
    await expect(page.locator(MARKED)).toHaveCount(1);
    await moveOver(page, b, 'left');
    await expect(tab(page, b)).toHaveClass(/\bdrop-before\b/);
    await expect(page.locator(MARKED)).toHaveCount(1);
    expect(ordersSent(wire, mark)).toEqual([]);
    await page.mouse.up();
  });

  test('dropping a tab into a gap beside it sends nothing and leaves no mark', async ({ hub, page, wire }) => {
    const { a, b, c } = threeRepos(hub);
    await openUi(hub, page);
    await settled(page, [a, b, c]);
    const mark = wire.markSent();

    await dragTab(page, b, a, 'right');
    await expect(page.locator(MARKED)).toHaveCount(0);
    await dragTab(page, b, c, 'left');
    await expect(page.locator(MARKED)).toHaveCount(0);
    await page.waitForTimeout(300); // NOSONAR(S2925) — absence check: nothing to synchronise on
    expect(ordersSent(wire, mark)).toEqual([]);
    expect(await tabTitles(page)).toEqual([a, b, c]);
  });

  test('a drag released outside the tab bar sends nothing and leaves no mark', async ({ hub, page, wire }) => {
    const { a, b, c } = threeRepos(hub);
    await openUi(hub, page);
    await settled(page, [a, b, c]);
    const mark = wire.markSent();

    await pressOn(page, c);
    await moveOver(page, a, 'left');
    await expect(tab(page, a)).toHaveClass(/\bdrop-before\b/);
    const viewport = page.viewportSize();
    if (viewport === null) throw new Error('no viewport');
    await page.mouse.move(viewport.width / 2, viewport.height - 20, { steps: 8 });
    await page.mouse.up();
    await expect(page.locator(MARKED)).toHaveCount(0);
    await page.waitForTimeout(300); // NOSONAR(S2925) — absence check: nothing to synchronise on
    expect(ordersSent(wire, mark)).toEqual([]);
    expect(await tabTitles(page)).toEqual([a, b, c]);
  });

  test('a drag cancelled with Escape sends nothing and leaves no mark', async ({ hub, page, wire }) => {
    const { a, b, c } = threeRepos(hub);
    await openUi(hub, page);
    await settled(page, [a, b, c]);
    const mark = wire.markSent();

    // Escape ends a native drag with these events: dragleave on the target, dragend on the source, and no drop.
    await dispatchDrag(page, c, ['dragstart']);
    await dispatchDrag(page, a, ['dragenter', 'dragover']);
    await expect(tab(page, a)).toHaveClass(/\bdrop-before\b/);
    await dispatchDrag(page, a, ['dragleave']);
    await dispatchDrag(page, c, ['dragend']);
    await expect(page.locator(MARKED)).toHaveCount(0);
    await page.waitForTimeout(300); // NOSONAR(S2925) — absence check: nothing to synchronise on
    expect(ordersSent(wire, mark)).toEqual([]);
    expect(await tabTitles(page)).toEqual([a, b, c]);
  });

  test('dragging a tab selects neither it nor another, keeping the selected worktree', async ({ hub, page }) => {
    const { a, b, c, feat } = threeRepos(hub);
    await openUi(hub, page);
    await settled(page, [a, b, c]);
    await selectRepo(page, a);
    await selectWorktree(page, feat);

    await dragTab(page, c, a, 'left');
    await expect.poll(() => tabTitles(page)).toEqual([c, a, b]);
    await expect(tab(page, a)).toHaveAttribute('aria-selected', 'true');
    await expect(tab(page, c)).toHaveAttribute('aria-selected', 'false');
    await expect(page.locator(worktreeEntry(feat))).toHaveAttribute('aria-selected', 'true');
  });

  test('the remove control of a draggable tab still asks for the removal and sends no order', async ({ hub, page, wire }) => {
    const { a, b, c } = threeRepos(hub);
    await openUi(hub, page);
    await settled(page, [a, b, c]);
    await expect(tab(page, b)).toHaveAttribute('draggable', 'true');
    const mark = wire.markSent();

    await tab(page, b).locator(byTestId(TID.removeRepo)).click();
    const dialog = page.locator(byTestId(TID.confirmDialog));
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText(b);
    await dialog.locator(byTestId(TID.confirmCancel)).click();
    expect(ordersSent(wire, mark)).toEqual([]);
  });

  test('a single tab is not draggable', async ({ hub, page }) => {
    const { repo } = makeRepoWith(hub, 'only', []);
    hub.writeRepos([repo]);
    await openUi(hub, page);
    await expect(tab(page, repo)).toBeVisible();
    await expect(tab(page, repo)).not.toHaveAttribute('draggable', 'true');
  });

  test('Alt+Left and Alt+Right follow the order shown after a drag', async ({ hub, page }) => {
    const { a, b, c } = threeRepos(hub);
    await openUi(hub, page);
    await settled(page, [a, b, c]);
    await selectRepo(page, a);

    await dragTab(page, c, a, 'left');
    await expect.poll(() => tabTitles(page)).toEqual([c, a, b]);
    await focusBody(page);
    await page.keyboard.press('Alt+ArrowLeft');
    await expect(tab(page, c)).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Alt+ArrowRight');
    await expect(tab(page, a)).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Alt+ArrowRight');
    await expect(tab(page, b)).toHaveAttribute('aria-selected', 'true');
  });

  test('a repo added to config.json before every other trails the ordered tabs', async ({ hub, page }) => {
    const { a, b, c } = threeRepos(hub);
    await openUi(hub, page);
    await settled(page, [a, b, c]);
    await dragTab(page, c, a, 'left');
    await expect.poll(() => tabTitles(page)).toEqual([c, a, b]);
    await expect.poll(() => configOf(hub).tabOrder?.length).toBe(3);

    const { repo: d } = makeRepoWith(hub, 'd', []);
    const config = configOf(hub);
    hub.writeConfig({ ...config, repos: [d, ...config.repos] });
    await page.reload();
    await expect.poll(() => tabTitles(page)).toEqual([c, a, b, d]);
  });

  test('a refused reorder is reported on the page and the tabs keep their order', async ({ hub, page }) => {
    const { a, b, c } = threeRepos(hub);
    await openUi(hub, page);
    await settled(page, [a, b, c]);
    hub.writeConfig({ ...configOf(hub), theme: 'dark' });

    await dragTab(page, c, a, 'left');
    const notice = page.locator(byTestId(TID.notice));
    await expect(notice).toContainText('Reordering the tabs failed');
    await expect(notice).toContainText('theme');
    expect(await tabTitles(page)).toEqual([a, b, c]);
  });

  test('a page follows an order another page sets, without a reload, keeping its selection', async ({ hub, page, context }) => {
    const { a, b, c, feat } = threeRepos(hub);
    await openUi(hub, page);
    const other = await openPage(hub, context);
    await settled(page, [a, b, c]);
    await settled(other.page, [a, b, c]);
    await selectRepo(page, a);
    await selectWorktree(page, feat);

    await dragTab(other.page, a, c, 'right');
    await expect.poll(() => tabTitles(page)).toEqual([b, c, a]);
    await expect(tab(page, a)).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator(worktreeEntry(feat))).toHaveAttribute('aria-selected', 'true');
  });
});
