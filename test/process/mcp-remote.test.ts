import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { addWorktree, waitUntil } from '../support/daemon-host.js';
import type { HubClient } from '../support/hub-client.js';
import { configure, connectedHost, fx, installedBox, REMOTE_TIMEOUT, useHubRouterHost } from '../support/hub-router.js';
import { asList, asSession, asStar, callError, callOk } from '../support/mcp-client.js';
import { startMcp, type McpServer } from '../support/mcp-host.js';

vi.setConfig({ testTimeout: 90_000, hookTimeout: 30_000 });
useHubRouterHost();

const servers: McpServer[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.process.kill('SIGKILL');
    await server.process.exited;
  }
});

const mcp = async (env: Record<string, string | undefined> = {}): Promise<McpServer> => {
  const server = await startMcp(fx.host, env);
  servers.push(server);
  return server;
};

const containing = (text: string): unknown => expect.stringContaining(text);
const matching = (pattern: RegExp): unknown => expect.stringMatching(pattern);

/** `box` installed with a worktree on `feature/x`, and a page with it connected, watching its repo. */
const boxWithPage = async (): Promise<{ remoteRepo: string; remoteWt: string; client: HubClient }> => {
  const { remote, remoteRepo } = await installedBox();
  const remoteWt = addWorktree(remoteRepo, join(remote.home, 'src', 'app-x'), 'feature/x');
  const client = await fx.host.session();
  await connectedHost(client, 0);
  await connectedHost(client, 1);
  await client.watch(1, remoteRepo);
  return { remoteRepo, remoteWt, client };
};

/** A page with host 1 `down`. */
const downBox = async (): Promise<HubClient> => {
  fx.ssh.failHost('box', 'ssh: Could not resolve hostname box');
  configure([{ name: 'box', ssh: 'box' }]);
  const client = await fx.host.session();
  await client.waitHost(1, (h) => h.status === 'down', { timeout: REMOTE_TIMEOUT });
  return client;
};

describe('remote hosts', () => {
  it('lists a remote host’s worktrees under its name', async () => {
    const { remoteRepo, remoteWt } = await boxWithPage();
    const server = await mcp();
    const result = asList(await callOk(server.client, 'list_worktrees', {}, REMOTE_TIMEOUT));
    expect(result.worktrees.filter((w) => w.host === 'box').map((w) => [w.repo, w.path, w.branch])).toEqual([
      [remoteRepo, remoteRepo, 'main'],
      [remoteRepo, remoteWt, 'feature/x'],
    ]);
    expect(result.unread).toEqual([]);
  });

  it('stars a remote worktree an open page sees under that host', async () => {
    const { remoteRepo, remoteWt, client } = await boxWithPage();
    const from = client.mark();
    const server = await mcp();
    const result = asStar(
      await callOk(server.client, 'star_worktree', { branch: 'feature/x', host: 'box', starred: true }, REMOTE_TIMEOUT),
    );
    expect(result).toEqual({ host: 'box', repo: remoteRepo, path: remoteWt, branch: 'feature/x', starred: true, unread: [] });
    await client.waitEvent(1, 'checkedChanged', (m) => m.worktree === remoteWt && m.checked, { from });
  });

  it('starts a session on the remote host, shown under that host', async () => {
    const { remoteWt, client } = await boxWithPage();
    const from = client.mark();
    const server = await mcp();
    const result = asSession(await callOk(server.client, 'start_session', { branch: 'feature/x', preset: 'shell' }, REMOTE_TIMEOUT));
    expect(result).toMatchObject({ host: 'box', path: remoteWt, preset: 'shell' });
    await client.waitEvent(1, 'termCreated', (m) => m.term.termId === result.termId && m.term.worktree === remoteWt, { from });
    expect(client.daemonEvents(0, 'termCreated', from)).toEqual([]);
  });

  it('refuses a branch on two hosts, listing both, and acts on the one the host names', async () => {
    const local = addWorktree(fx.repo, join(fx.host.dir, 'feat'), 'feature/x');
    const { remoteWt } = await boxWithPage();
    const server = await mcp();
    const error = await callError(server.client, 'star_worktree', { branch: 'feature/x', starred: true }, REMOTE_TIMEOUT);
    for (const part of ['box', local, remoteWt]) expect(error).toContain(part);
    const result = asStar(
      await callOk(server.client, 'star_worktree', { branch: 'feature/x', host: 'box', starred: true }, REMOTE_TIMEOUT),
    );
    expect(result.path).toBe(remoteWt);
    const listed = asList(await callOk(server.client, 'list_worktrees', {}, REMOTE_TIMEOUT));
    expect(listed.worktrees.find((w) => w.path === local)?.starred).toBe(false);
  });

  it('leaves no SSH link of its own behind once a call has answered', async () => {
    await boxWithPage();
    const before = fx.ssh.livePids('box').length;
    const server = await mcp();
    await callOk(server.client, 'list_worktrees', {}, REMOTE_TIMEOUT);
    await waitUntil(() => fx.ssh.livePids('box').length === before, 'the call’s SSH link to exit', 10_000);
  });
});

describe('unread hosts', () => {
  it('names a down host as unread with its reason, without waiting for the time limit', async () => {
    await downBox();
    const server = await mcp({ WTD_MCP_READ_MS: undefined });
    const started = Date.now();
    const result = asList(await callOk(server.client, 'list_worktrees'));
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(result.unread).toEqual([{ host: 'box', repo: null, cause: containing('ssh: Could not resolve hostname box') }]);
    expect(result.unread[0]?.cause).toContain('down');
    expect(result.worktrees.map((w) => w.path)).toContain(fx.wt);
  });

  it('acts on a unique match while a host is down, naming the down host', async () => {
    await downBox();
    const server = await mcp();
    const result = asStar(await callOk(server.client, 'star_worktree', { branch: 'wt', starred: true }));
    expect(result.path).toBe(fx.wt);
    expect(result.unread).toEqual([{ host: 'box', repo: null, cause: containing('ssh: Could not resolve hostname box') }]);
  });

  it('names the down host when no worktree matches', async () => {
    await downBox();
    const server = await mcp();
    const error = await callError(server.client, 'star_worktree', { branch: 'nope', starred: true });
    expect(error).toMatch(/no worktree/i);
    expect(error).toContain('box');
  });

  it('refuses a named host that is down, giving its status and reason', async () => {
    await downBox();
    const server = await mcp();
    const error = await callError(server.client, 'star_worktree', { branch: 'wt', host: 'box', starred: true });
    expect(error).toContain('down');
    expect(error).toContain('ssh: Could not resolve hostname box');
  });

  it('names a host that never connects as unread after WTD_MCP_READ_MS', async () => {
    fx.ssh.addHost('box');
    fx.ssh.hangHost('box');
    configure([{ name: 'box', ssh: 'box' }]);
    const server = await mcp({ WTD_MCP_READ_MS: '1500' });
    const started = Date.now();
    const result = asList(await callOk(server.client, 'list_worktrees'));
    const elapsed = Date.now() - started;
    expect(elapsed).toBeGreaterThanOrEqual(1400);
    expect(elapsed).toBeLessThan(10_000);
    expect(result.unread).toEqual([{ host: 'box', repo: null, cause: matching(/timed out/i) }]);
    expect(result.worktrees.map((w) => w.path)).toContain(fx.wt);
  });
});
