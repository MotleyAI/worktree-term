import { chmodSync, mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { addWorktree, git, makeRepo } from '../support/daemon-host.js';
import { currentNodeDir, installRemote } from '../support/fake-ssh.js';
import type { HubHost } from '../support/hub-host.js';
import { byTestId, TID, worktreeAt, worktreeEntry } from './contract.js';
import {
  createShells,
  expect,
  LOCAL,
  listedWorktrees,
  makeRepoWith,
  openUi,
  PRESETS,
  REMOTE,
  selectWorktree,
  test,
  waitScreen,
  watcher,
  writeHubConfig,
} from './fixture.js';
import { changeIcon, changeWorktree, MUTED, openspecRepo } from './openspec.js';
import { selectGroup } from './origins.js';
import type { WireRecorder } from './wire.js';

const USER = '{"type":"user","message":{"role":"user","content":"hi"}}\n';
/** 2026-12-27 11:09:42 in Asia/Kolkata. */
const LAST_MS = Date.UTC(2026, 11, 27, 5, 39, 42);
const HOVER = 'Claude session · last 2026-12-27 11:09 · click to resume with claude --continue';
const CLAUDE = { name: 'claude', command: 'claude --model opus', memory: { max: '4G' } } as const;
const GITHUB = 'https://github.com/acme/app.git';

/** Claude Code's project directory name for `path` (paths here are short, so never hashed). */
const nameOf = (path: string): string => path.replaceAll(/[^A-Za-z0-9]/g, '-');

/** Writes a session log for `path` under `home`'s `~/.claude`; returns the file. */
const sessionLog = (home: string, path: string, name = 's1.jsonl'): string => {
  const dir = join(home, '.claude', 'projects', nameOf(path));
  mkdirSync(dir, { recursive: true });
  const file = join(dir, name);
  writeFileSync(file, USER);
  utimesSync(file, LAST_MS / 1000, LAST_MS / 1000);
  return file;
};

/** Makes `dir` hold a `claude` that prints its arguments, then waits; returns `dir`. */
const claudeBin = (dir: string): string => {
  mkdirSync(dir, { recursive: true });
  const program = join(dir, 'claude');
  writeFileSync(program, '#!/bin/sh\necho "FAKE-CLAUDE $*"\nexec cat\n');
  chmodSync(program, 0o755);
  return dir;
};

/** Puts the fake `claude` first on the PATH of the hub and its daemon. */
const fakeClaude = (hub: HubHost): void => {
  const bin = claudeBin(join(hub.dir, 'fake-claude'));
  hub.extraEnv = { ...hub.extraEnv, PATH: `${bin}:${process.env['PATH'] ?? '/usr/bin:/bin'}` };
};

const writeConfig = (hub: HubHost, repos: readonly string[], presets: readonly unknown[] = [...PRESETS, CLAUDE]): void => {
  hub.writeConfig({ port: hub.port, repos, presets });
};

const glyphAt = (page: Page, path: string, host = LOCAL): Locator =>
  page.locator(worktreeAt(host, path)).locator(byTestId(TID.sessionGlyph));

const attention = `${byTestId(TID.mark)}, ${byTestId(TID.ring)}`;
const attentionOf = (page: Page, path: string): Locator => page.locator(worktreeEntry(path)).locator(attention);

type Create = Extract<ReturnType<WireRecorder['sentToHost']>[number], { t: 'createTerm' }>;

/** `createTerm` requests the page sent to `host` since `from`. */
const createsSent = (wire: WireRecorder, from: number, host = LOCAL): Create[] =>
  wire.sentToHost(host, from).flatMap((m) => (m.t === 'createTerm' ? [m] : []));

const rightEdge = async (locator: Locator): Promise<number> => {
  const box = await locator.boundingBox();
  if (box === null) throw new Error('the element is not shown');
  return box.x + box.width;
};

/** Whether the element after `locator` matches `selector`. */
const followedBy = (locator: Locator, selector: string): Promise<boolean> =>
  locator.evaluate((el, s) => el.nextElementSibling?.matches(s) === true, selector);

const activeTab = (page: Page): Locator => page.locator(`${byTestId(TID.termTab)}[aria-selected="true"]`);

test.use({ timezoneId: 'Asia/Kolkata' });

test.describe('Claude session glyphs', () => {
  test('show on an idle worktree with a session, muted, and nothing on one without', async ({ hub, page }) => {
    const { repo, worktrees } = makeRepoWith(hub, 'app', ['egor/a', 'egor/b']);
    const [a = '', b = ''] = worktrees;
    sessionLog(hub.home, a);
    writeConfig(hub, [repo]);
    await openUi(hub, page);
    await expect(glyphAt(page, a)).toBeVisible();
    expect(await glyphAt(page, a).evaluate((el) => el.tagName === 'BUTTON' && el.querySelector('svg') !== null)).toBe(true);
    expect(await glyphAt(page, a).evaluate((el) => getComputedStyle(el).color)).toBe(MUTED);
    expect(await glyphAt(page, a).evaluate((el) => el.nextElementSibling === null)).toBe(true);
    await expect(page.locator(worktreeEntry(b))).toBeVisible();
    await expect(glyphAt(page, b)).toHaveCount(0);
    await expect(attentionOf(page, b)).toHaveCount(0);
  });

  test('give the last session’s local time on hover', async ({ hub, page }) => {
    const { repo, worktrees } = makeRepoWith(hub, 'app', ['egor/a']);
    const [a = ''] = worktrees;
    sessionLog(hub.home, a);
    writeConfig(hub, [repo]);
    await openUi(hub, page);
    await expect(glyphAt(page, a)).toHaveAttribute('title', HOVER);
    await expect(glyphAt(page, a)).toHaveAttribute('aria-label', HOVER);
  });

  test('give way to the ring while the worktree has a terminal, and return once it closed', async ({ hub, page }) => {
    const { repo, worktrees } = makeRepoWith(hub, 'app', ['egor/a']);
    const [a = ''] = worktrees;
    sessionLog(hub.home, a);
    writeConfig(hub, [repo]);
    await openUi(hub, page);
    await expect(glyphAt(page, a)).toBeVisible();
    const client = await watcher(hub, repo);
    const [[termId = 0] = []] = await createShells(client, [a]);
    await expect(attentionOf(page, a)).toBeVisible();
    await expect(glyphAt(page, a)).toHaveCount(0);
    await client.ok({ t: 'closeTerm', termId });
    await expect(glyphAt(page, a)).toBeVisible();
    await expect(attentionOf(page, a)).toHaveCount(0);
  });

  test('sit after the change and pull request icons, lined up with the other rows’ rings', async ({ hub, gh, page }) => {
    const repo = openspecRepo(join(hub.dir, 'repos'), 'app');
    const idle = changeWorktree(repo, 'egor/dev-1-pr');
    const busy = changeWorktree(repo, 'egor/dev-2-busy');
    git(repo, 'remote', 'set-url', 'origin', GITHUB);
    gh.behave({ kind: 'answer', prs: { 'egor/dev-1-pr': { number: 5 } } });
    sessionLog(hub.home, idle);
    writeConfig(hub, [repo]);
    await openUi(hub, page);
    const client = await watcher(hub, repo);
    await createShells(client, [busy]);
    const pr = page.locator(worktreeEntry(idle)).locator(byTestId(TID.prIcon));
    await expect(pr).toBeVisible();
    await expect(glyphAt(page, idle)).toBeVisible();
    await expect(attentionOf(page, busy)).toBeVisible();
    expect(await followedBy(changeIcon(page, idle), byTestId(TID.prIcon))).toBe(true);
    expect(await followedBy(pr, byTestId(TID.sessionGlyph))).toBe(true);
    expect(await rightEdge(glyphAt(page, idle))).toBeCloseTo(await rightEdge(attentionOf(page, busy)), 0);
  });

  test('resume with the claude preset’s command on a click, selecting the row and opening an active tab', async ({ hub, page, wire }) => {
    fakeClaude(hub);
    const { repo, worktrees } = makeRepoWith(hub, 'app', ['egor/a']);
    const [a = ''] = worktrees;
    sessionLog(hub.home, a);
    writeConfig(hub, [repo]);
    await openUi(hub, page);
    await selectWorktree(page, repo);
    await expect(glyphAt(page, a)).toBeVisible();
    const from = wire.markSent();
    await glyphAt(page, a).click();
    await expect(page.locator(worktreeEntry(a))).toHaveAttribute('aria-selected', 'true');
    await expect
      .poll(() => createsSent(wire, from))
      .toEqual([
        expect.objectContaining({ worktree: a, preset: 'claude', command: 'claude --model opus --continue', memory: { max: '4G' } }),
      ]);
    await expect(activeTab(page)).toHaveCount(1);
    const termId = Number(await activeTab(page).getAttribute('data-term'));
    await waitScreen(page, termId, 'FAKE-CLAUDE --model opus --continue');
    await expect(glyphAt(page, a)).toHaveCount(0);
  });

  test('resume with claude --continue and no memory limits without a claude preset', async ({ hub, page, wire }) => {
    fakeClaude(hub);
    const { repo, worktrees } = makeRepoWith(hub, 'app', ['egor/a']);
    const [a = ''] = worktrees;
    sessionLog(hub.home, a);
    writeConfig(hub, [repo], PRESETS);
    await openUi(hub, page);
    await expect(glyphAt(page, a)).toBeVisible();
    const from = wire.markSent();
    await glyphAt(page, a).click();
    await expect
      .poll(() => createsSent(wire, from))
      .toEqual([expect.objectContaining({ worktree: a, preset: 'claude', command: 'claude --continue', memory: {} })]);
    const termId = Number(await activeTab(page).getAttribute('data-term'));
    await waitScreen(page, termId, 'FAKE-CLAUDE --continue');
  });

  test('resume on Enter and on Space, once each', async ({ hub, page, wire }) => {
    fakeClaude(hub);
    const { repo, worktrees } = makeRepoWith(hub, 'app', ['egor/a', 'egor/b']);
    const [a = '', b = ''] = worktrees;
    sessionLog(hub.home, a);
    sessionLog(hub.home, b);
    writeConfig(hub, [repo]);
    await openUi(hub, page);
    await expect(glyphAt(page, a)).toBeVisible();
    await expect(glyphAt(page, b)).toBeVisible();
    let from = wire.markSent();
    await glyphAt(page, a).focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => createsSent(wire, from).map((c) => c.worktree)).toEqual([a]);
    await expect(glyphAt(page, a)).toHaveCount(0);
    from = wire.markSent();
    await glyphAt(page, b).focus();
    await page.keyboard.press('Space');
    await expect.poll(() => createsSent(wire, from).map((c) => c.worktree)).toEqual([b]);
    await expect(glyphAt(page, b)).toHaveCount(0);
  });

  test('send one createTerm for repeated clicks before the terminal comes', async ({ hub, page, wire }) => {
    fakeClaude(hub);
    const { repo, worktrees } = makeRepoWith(hub, 'app', ['egor/a']);
    const [a = ''] = worktrees;
    sessionLog(hub.home, a);
    writeConfig(hub, [repo]);
    await openUi(hub, page);
    await expect(glyphAt(page, a)).toBeVisible();
    const from = wire.markSent();
    await glyphAt(page, a).click({ clickCount: 3 });
    await expect(glyphAt(page, a)).toHaveCount(0);
    // The tab exists once the reply came, after every click was handled.
    await expect(activeTab(page)).toHaveCount(1);
    expect(createsSent(wire, from)).toHaveLength(1);
  });

  test('show a failed resume, keep the glyph and send again on the next click', async ({ hub, page, wire }) => {
    hub.extraEnv = { ...hub.extraEnv, SHELL: join(hub.dir, 'no-such-shell') };
    const { repo, worktrees } = makeRepoWith(hub, 'app', ['egor/a']);
    const [a = ''] = worktrees;
    sessionLog(hub.home, a);
    writeConfig(hub, [repo]);
    await openUi(hub, page);
    await expect(glyphAt(page, a)).toBeVisible();
    const from = wire.markSent();
    await glyphAt(page, a).click();
    await expect(page.locator(byTestId(TID.notice))).toContainText('Creating a terminal failed:');
    await expect(glyphAt(page, a)).toBeVisible();
    await glyphAt(page, a).click();
    await expect.poll(() => createsSent(wire, from)).toHaveLength(2);
  });

  test('appear and disappear with the session log, without a reload', async ({ hub, page }) => {
    const { repo, worktrees } = makeRepoWith(hub, 'app', ['egor/a']);
    const [a = ''] = worktrees;
    writeConfig(hub, [repo]);
    await openUi(hub, page);
    await expect(page.locator(worktreeEntry(a))).toBeVisible();
    await expect(glyphAt(page, a)).toHaveCount(0);
    const file = sessionLog(hub.home, a);
    await expect(glyphAt(page, a)).toBeVisible({ timeout: 3000 });
    rmSync(file);
    await expect(glyphAt(page, a)).toHaveCount(0, { timeout: 3000 });
  });

  test('do not show on a prunable worktree', async ({ hub, page }) => {
    const { repo, worktrees } = makeRepoWith(hub, 'app', ['egor/a', 'egor/gone']);
    const [a = '', gone = ''] = worktrees;
    sessionLog(hub.home, a);
    sessionLog(hub.home, gone);
    rmSync(gone, { recursive: true, force: true });
    writeConfig(hub, [repo]);
    await openUi(hub, page);
    await expect(glyphAt(page, a)).toBeVisible();
    await expect(page.locator(worktreeEntry(gone))).toHaveAttribute('data-prunable', 'true');
    await expect(glyphAt(page, gone)).toHaveCount(0);
  });

  test('do not count for the Open switch', async ({ hub, page }) => {
    const { repo, worktrees } = makeRepoWith(hub, 'app', ['egor/a', 'egor/b']);
    const [a = '', b = ''] = worktrees;
    sessionLog(hub.home, a);
    writeConfig(hub, [repo]);
    await openUi(hub, page);
    await expect(glyphAt(page, a)).toBeVisible();
    const client = await watcher(hub, repo);
    await createShells(client, [b]);
    await selectWorktree(page, b);
    await page.locator(byTestId(TID.filterOpen)).click();
    await expect.poll(() => listedWorktrees(page)).toEqual([b]);
  });

  test('show on a remote host row and resume on that host', async ({ hub, page, ssh, wire }) => {
    test.setTimeout(120_000);
    const nodeDir = currentNodeDir(join(ssh.dir, 'node-box'));
    const remote = ssh.addHost('box', { path: `${claudeBin(join(ssh.dir, 'claude-box'))}:${nodeDir}:${ssh.pathWithoutNode}` });
    const app = makeRepo(join(remote.home, 'app'));
    const wt = addWorktree(app, join(remote.home, 'app.worktrees', 'a'), 'egor/a');
    sessionLog(remote.home, wt);
    await installRemote(hub, ssh, 'box');
    writeHubConfig(hub, { hosts: [{ name: 'box', ssh: 'box', repos: [app] }] });
    await openUi(hub, page);
    await selectGroup(page, `box:${app}`);
    await expect(glyphAt(page, wt, REMOTE)).toBeVisible({ timeout: 15_000 });
    await expect(glyphAt(page, wt, REMOTE)).toHaveAttribute('title', HOVER);
    const from = wire.markSent();
    await glyphAt(page, wt, REMOTE).click();
    await expect.poll(() => createsSent(wire, from, REMOTE).map((c) => c.worktree)).toEqual([wt]);
    expect(createsSent(wire, from, LOCAL)).toEqual([]);
  });
});
