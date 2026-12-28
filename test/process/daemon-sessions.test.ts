import { appendFileSync, chmodSync, mkdirSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClaudeSession } from '../../src/protocol/index.js';
import type { DaemonClient, EventOf } from '../support/daemon-client.js';
import { addWorktree, DaemonHost, git, makeRepo, sleep, waitUntil, type WtdProcess } from '../support/daemon-host.js';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 30_000 });

/** How soon a change must reach watchers. */
const BUDGET_MS = 1000;
/** How long the first list may take. */
const FIRST_MS = 5000;
const USER = '{"type":"user","message":{"role":"user","content":"hi"}}\n';
const ASSISTANT = '{"type":"assistant","message":{"role":"assistant","content":"ok"}}\n';
const SUMMARY = '{"type":"summary","summary":"Earlier work"}\n';
/** 2026-12-27 11:09:42 UTC and its minute. */
const AT_11_09_42 = Date.UTC(2026, 11, 27, 11, 9, 42);
const AT_11_09 = Date.UTC(2026, 11, 27, 11, 9);
const MINUTE = 60_000;

let host: DaemonHost;
let daemon: WtdProcess;
let repo: string;
let wt: string;

/** Claude Code's project directory name for `path` (paths here are short, so never hashed). */
const nameOf = (path: string): string => path.replaceAll(/[^A-Za-z0-9]/g, '-');

const defaultConfig = (): string => join(host.home, '.claude');

const projectDir = (path: string, config = defaultConfig()): string => join(config, 'projects', nameOf(path));

const touch = (file: string, mtimeMs: number): void => {
  utimesSync(file, mtimeMs / 1000, mtimeMs / 1000);
};

/** Writes the session log `name` of `path` under `config`, modified at `mtimeMs`. */
const log = (path: string, content = USER, { name = 's1.jsonl', mtimeMs = AT_11_09_42, config = defaultConfig() } = {}): string => {
  const dir = projectDir(path, config);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, name);
  writeFileSync(file, content);
  touch(file, mtimeMs);
  return file;
};

const start = async (env: Record<string, string> = {}): Promise<void> => {
  daemon = await host.start(env);
};

/** The next claudeSessions of `repo` from message `from` on that satisfies `done`. */
const sessionsOf = (
  client: DaemonClient,
  from: number,
  done: (sessions: readonly ClaudeSession[]) => boolean = () => true,
  timeout = FIRST_MS,
): Promise<EventOf<'claudeSessions'>> => client.waitFor('claudeSessions', (m) => m.repo === repo && done(m.sessions), { from, timeout });

const entry = (sessions: readonly ClaudeSession[], path: string): ClaudeSession | undefined => sessions.find((s) => s.worktree === path);

/** A client watching `repo` that received the first list. */
const watched = async (): Promise<DaemonClient> => {
  const client = await host.client();
  await client.watch(repo);
  await sessionsOf(client, 0);
  return client;
};

const typesSince = (client: DaemonClient, from: number): string[] => client.messages.slice(from).map((m) => m.t);

beforeEach(() => {
  host = DaemonHost.create();
  repo = makeRepo(join(host.dir, 'repo'));
  wt = addWorktree(repo, join(host.dir, 'wt-a'), 'egor/a');
});

afterEach(async () => {
  await host.cleanup();
});

describe('detection', () => {
  it('lists a worktree with a session log, its time truncated to the minute', async () => {
    log(wt);
    await start();
    const client = await host.client();
    await client.watch(repo);
    const m = await sessionsOf(client, 0, (s) => entry(s, wt) !== undefined);
    expect(m.sessions).toEqual([{ worktree: wt, last: AT_11_09 }]);
  });

  it('gives the newest log’s time', async () => {
    log(wt, USER, { name: 'old.jsonl', mtimeMs: Date.UTC(2026, 11, 27, 10, 0, 30) });
    log(wt, ASSISTANT, { name: 'new.jsonl', mtimeMs: AT_11_09_42 });
    await start();
    const client = await host.client();
    await client.watch(repo);
    expect(entry((await sessionsOf(client, 0, (s) => entry(s, wt) !== undefined)).sessions, wt)).toEqual({ worktree: wt, last: AT_11_09 });
  });

  it('lists neither a worktree without a conversation nor one without a project directory', async () => {
    log(repo, SUMMARY);
    await start();
    const client = await host.client();
    await client.watch(repo);
    expect((await sessionsOf(client, 0)).sessions).toEqual([]);
    expect(typesSince(client, 0)).not.toContain('error');
  });

  it('lists no prunable worktree', async () => {
    const gone = addWorktree(repo, join(host.dir, 'wt-gone'), 'egor/gone');
    log(gone);
    log(wt);
    rmSync(gone, { recursive: true, force: true });
    await start();
    const client = await host.client();
    const state = await client.watch(repo);
    expect(state.worktrees.find((w) => w.path === gone)?.prunable).toBe(true);
    const m = await sessionsOf(client, 0, (s) => entry(s, wt) !== undefined);
    expect(m.sessions.map((s) => s.worktree)).toEqual([wt]);
  });
});

describe('the config dir', () => {
  it('is CLAUDE_CONFIG_DIR when it is absolute, and ~/.claude is ignored', async () => {
    const config = join(host.dir, 'cfg');
    log(wt, USER, { config, mtimeMs: AT_11_09_42 });
    log(wt, USER, { mtimeMs: AT_11_09_42 + 10 * MINUTE });
    await start({ CLAUDE_CONFIG_DIR: config });
    const client = await host.client();
    await client.watch(repo);
    expect(entry((await sessionsOf(client, 0, (s) => entry(s, wt) !== undefined)).sessions, wt)).toEqual({ worktree: wt, last: AT_11_09 });
  });

  it('is ~/.claude when CLAUDE_CONFIG_DIR is empty', async () => {
    log(wt);
    await start({ CLAUDE_CONFIG_DIR: '' });
    const client = await host.client();
    await client.watch(repo);
    expect((await sessionsOf(client, 0, (s) => entry(s, wt) !== undefined)).sessions).toEqual([{ worktree: wt, last: AT_11_09 }]);
  });

  it('is refused when CLAUDE_CONFIG_DIR is relative: logged once, an empty list, no error', async () => {
    log(wt);
    await start({ CLAUDE_CONFIG_DIR: 'cfg' });
    const a = await host.client();
    await a.watch(repo);
    expect((await sessionsOf(a, 0)).sessions).toEqual([]);
    const b = await host.client();
    await b.watch(repo);
    await sessionsOf(b, 0);
    await sleep(300);
    expect(daemon.stderr.split('\n').filter((line) => line.includes('CLAUDE_CONFIG_DIR'))).toHaveLength(1);
    expect(typesSince(a, 0)).not.toContain('error');
    expect(typesSince(b, 0)).not.toContain('error');
  });
});

describe('changes', () => {
  it('lists a worktree within 1 s of Claude Code creating its project directory and first log', async () => {
    mkdirSync(join(defaultConfig(), 'projects'), { recursive: true });
    await start();
    const client = await watched();
    const from = client.mark();
    log(wt);
    const m = await sessionsOf(client, from, (s) => entry(s, wt) !== undefined, BUDGET_MS);
    expect(entry(m.sessions, wt)).toEqual({ worktree: wt, last: AT_11_09 });
  });

  it('lists a worktree within 1 s of its log gaining its first conversation line', async () => {
    const file = log(wt, SUMMARY);
    await start();
    const client = await watched();
    expect(typesSince(client, 0)).toContain('claudeSessions');
    const from = client.mark();
    appendFileSync(file, USER);
    const m = await sessionsOf(client, from, (s) => entry(s, wt) !== undefined, BUDGET_MS);
    expect(entry(m.sessions, wt)?.worktree).toBe(wt);
  });

  it('lists a worktree within 1 s once Claude Code is installed after the watch started', async () => {
    await start();
    const client = await watched();
    const from = client.mark();
    log(wt);
    const m = await sessionsOf(client, from, (s) => entry(s, wt) !== undefined, BUDGET_MS);
    expect(entry(m.sessions, wt)).toEqual({ worktree: wt, last: AT_11_09 });
  });

  it('lists a worktree within 1 s once a CLAUDE_CONFIG_DIR that did not exist appears', async () => {
    const config = join(host.dir, 'later', 'cfg');
    mkdirSync(join(host.dir, 'later'));
    await start({ CLAUDE_CONFIG_DIR: config });
    const client = await watched();
    const from = client.mark();
    log(wt, USER, { config });
    const m = await sessionsOf(client, from, (s) => entry(s, wt) !== undefined, BUDGET_MS);
    expect(entry(m.sessions, wt)).toEqual({ worktree: wt, last: AT_11_09 });
  });

  it('sends the new minute within 1 s of an append a minute later', async () => {
    const file = log(wt);
    await start();
    const client = await watched();
    const from = client.mark();
    appendFileSync(file, ASSISTANT);
    touch(file, AT_11_09_42 + MINUTE);
    const m = await sessionsOf(client, from, (s) => entry(s, wt)?.last === AT_11_09 + MINUTE, BUDGET_MS);
    expect(entry(m.sessions, wt)).toEqual({ worktree: wt, last: AT_11_09 + MINUTE });
  });

  it('sends nothing for an append within the same minute', async () => {
    const file = log(wt);
    await start();
    const client = await watched();
    const from = client.mark();
    appendFileSync(file, ASSISTANT);
    touch(file, AT_11_09_42 + 10_000);
    await sleep(BUDGET_MS + 500);
    expect(typesSince(client, from)).not.toContain('claudeSessions');
  });

  it('drops a worktree within 1 s of its only log being deleted', async () => {
    const file = log(wt);
    await start();
    const client = await watched();
    const from = client.mark();
    rmSync(file);
    const m = await sessionsOf(client, from, (s) => entry(s, wt) === undefined, BUDGET_MS);
    expect(m.sessions).toEqual([]);
  });

  it('drops a worktree within 1 s of its project directory being removed', async () => {
    log(wt);
    await start();
    const client = await watched();
    expect(typesSince(client, 0)).toContain('claudeSessions');
    const from = client.mark();
    rmSync(projectDir(wt), { recursive: true });
    const m = await sessionsOf(client, from, (s) => entry(s, wt) === undefined, BUDGET_MS);
    expect(m.sessions).toEqual([]);
  });

  it('drops a worktree within 1 s of the config dir being removed', async () => {
    log(wt);
    await start();
    const client = await watched();
    const from = client.mark();
    rmSync(defaultConfig(), { recursive: true });
    const m = await sessionsOf(client, from, (s) => entry(s, wt) === undefined, BUDGET_MS);
    expect(m.sessions).toEqual([]);
  });

  it('drops a worktree within 1 s of its log being replaced by one of the same size without a conversation', async () => {
    const file = log(wt);
    await start();
    const client = await watched();
    const from = client.mark();
    const replacement = join(projectDir(wt), 'replacement.tmp');
    writeFileSync(replacement, `${'{"type":"summary"}'.padEnd(USER.length - 1)}\n`);
    touch(replacement, AT_11_09_42);
    renameSync(replacement, file);
    const m = await sessionsOf(client, from, (s) => entry(s, wt) === undefined, BUDGET_MS);
    expect(m.sessions).toEqual([]);
  });

  it('drops a worktree removed with git worktree remove', async () => {
    log(wt);
    await start();
    const client = await host.client();
    await client.watch(repo);
    await sessionsOf(client, 0, (s) => entry(s, wt) !== undefined);
    const from = client.mark();
    git(repo, 'worktree', 'remove', wt);
    const m = await sessionsOf(client, from, (s) => entry(s, wt) === undefined);
    expect(m.sessions).toEqual([]);
  });
});

describe('watchRepo', () => {
  it('sends a kept list to a second client after repoState and changeStatus and before done', async () => {
    log(wt);
    await start();
    const first = await host.client();
    await first.watch(repo);
    await sessionsOf(first, 0, (s) => entry(s, wt) !== undefined);
    await first.waitFor('changeStatus', (m) => m.repo === repo, { timeout: FIRST_MS });
    const second = await host.client();
    const from = second.mark();
    await second.watch(repo);
    const types = typesSince(second, from).filter((t) => ['repoState', 'changeStatus', 'claudeSessions', 'done'].includes(t));
    expect(types).toEqual(['repoState', 'changeStatus', 'claudeSessions', 'done']);
    expect((await sessionsOf(second, from)).sessions).toEqual([{ worktree: wt, last: AT_11_09 }]);
  });
});

describe('failures', () => {
  it('log an unreadable project directory, keep its last entry and send no error', async () => {
    log(wt);
    await start();
    const client = await host.client();
    await client.watch(repo);
    await sessionsOf(client, 0, (s) => entry(s, wt) !== undefined);
    const from = client.mark();
    chmodSync(projectDir(wt), 0o000);
    try {
      // A new project directory beside it makes the daemon recompute every worktree.
      mkdirSync(projectDir(join(host.dir, 'elsewhere')));
      await waitUntil(() => daemon.stderr.includes(projectDir(wt)), 'the failed read to be logged', BUDGET_MS + 1000);
      await sleep(300);
      expect(typesSince(client, from)).not.toContain('error');
      const lists = client.messages.filter((m): m is EventOf<'claudeSessions'> => m.t === 'claudeSessions' && m.repo === repo);
      expect(lists.at(-1)?.sessions).toEqual([{ worktree: wt, last: AT_11_09 }]);
    } finally {
      chmodSync(projectDir(wt), 0o700);
    }
  });
});
