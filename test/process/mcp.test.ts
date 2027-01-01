import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import { createServer, type Server } from 'node:net';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Layout } from '../../src/protocol/index.js';
import { addWorktree, alive, git, makeRepo, sleep, waitUntil, type Exit, type WtdProcess } from '../support/daemon-host.js';
import { REPO_ROOT } from '../support/exec.js';
import type { HubClient } from '../support/hub-client.js';
import { HubHost } from '../support/hub-host.js';
import { asList, asSession, asStar, callError, callOk, jsonRpcLines, type ListResult } from '../support/mcp-client.js';
import { claudeStub, saveClaudeSession, socketCount, startMcp, type McpServer } from '../support/mcp-host.js';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 30_000 });

let host: HubHost;
let repo: string;
let wt: string;
let lib: string;
let claudeConfig: string;
const ANY_TEXT: unknown = expect.any(String);
const servers: McpServer[] = [];
const cleanups: (() => Promise<void> | void)[] = [];

beforeEach(async () => {
  host = await HubHost.createHub();
  repo = makeRepo(join(host.dir, 'app'));
  wt = addWorktree(repo, join(host.dir, 'app-x'), 'feature/x');
  lib = makeRepo(join(host.dir, 'lib'));
  claudeConfig = join(host.dir, 'claude-config');
  mkdirSync(claudeConfig);
  host.extraEnv = { PATH: claudeStub(host), CLAUDE_CONFIG_DIR: claudeConfig, WTD_MCP_READ_MS: '10000' };
  host.writeRepos([repo, lib]);
});

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.process.kill('SIGKILL');
    await server.process.exited;
  }
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await host.cleanup();
});

const packageVersion = (): string => {
  const pkg: unknown = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'));
  if (typeof pkg !== 'object' || pkg === null || !('version' in pkg) || typeof pkg.version !== 'string') throw new Error('no version');
  return pkg.version;
};

const mcp = async (env: Record<string, string | undefined> = {}): Promise<McpServer> => {
  const server = await startMcp(host, env);
  servers.push(server);
  return server;
};

const waitExit = async (process_: WtdProcess, timeout = 15_000): Promise<Exit> => {
  const exit = await Promise.race([process_.exited, sleep(timeout).then(() => null)]);
  if (exit === null) throw new Error(`process did not exit: ${process_.stderr}`);
  return exit;
};

/** A page: a hub session with host 0 connected, watching `repo`. */
const page = async (): Promise<HubClient> => {
  const client = await host.session();
  await client.waitHost(0, (h) => h.status === 'connected', { timeout: 10_000 });
  await client.watch(0, repo);
  return client;
};

/** Starts the hub, then opens a page on it. */
const hubWithPage = async (): Promise<HubClient> => {
  await host.startHub();
  return page();
};

const entry = (result: ListResult, path: string): ListResult['worktrees'][number] => {
  const found = result.worktrees.find((w) => w.path === path);
  if (found === undefined) throw new Error(`${path} not listed: ${JSON.stringify(result)}`);
  return found;
};

const expectOneLine = (text: string): void => {
  expect(text.trim()).not.toBe('');
  expect(text).not.toContain('\n');
};

const usage = async (): Promise<string> => {
  const help = host.wtd(['--help']).captureStdout();
  await waitExit(help);
  return help.stdout;
};

/** Holds `port` on 127.0.0.1 with a plain TCP server until the test ends. */
const holdPort = async (port: number): Promise<Server> => {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      }),
  );
  return server;
};

/** A hub of another version answering on the host's port, as `wtd ui` tests fake one. */
const fakeOldHub = async (): Promise<{ shutdowns: string[] }> => {
  mkdirSync(host.runDir, { recursive: true, mode: 0o700 });
  chmodSync(host.stateDir, 0o700);
  const token = 'c'.repeat(64);
  writeFileSync(host.tokenPath, token, { mode: 0o600 });
  const shutdowns: string[] = [];
  const fake: HttpServer = createHttpServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(401).end();
      return;
    }
    if (req.method === 'GET' && req.url === '/api/identity') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ version: '0.0.0-old', instance: 'old_hub' }));
      return;
    }
    if (req.method === 'POST' && req.url === '/api/shutdown') {
      shutdowns.push(req.headers.authorization);
      res.writeHead(200).end('{}', () => {
        fake.close();
        fake.closeAllConnections();
      });
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => fake.listen(host.port, '127.0.0.1', resolve));
  cleanups.push(() => {
    fake.closeAllConnections();
    fake.close();
  });
  const holder = spawn('sleep', ['60'], { stdio: 'ignore' });
  cleanups.push(() => {
    holder.kill('SIGKILL');
  });
  writeFileSync(host.recordPath, JSON.stringify({ pid: holder.pid, port: host.port, instance: 'old_hub' }), { mode: 0o600 });
  return { shutdowns };
};

describe('wtd mcp', () => {
  it('serves until its standard input ends, naming itself wtd with the package version, then exits 0', async () => {
    const server = await mcp();
    expect(server.client.getServerVersion()).toMatchObject({ name: 'wtd', version: packageVersion() });
    expect(await server.stop()).toEqual({ code: 0, signal: null });
    expect(jsonRpcLines(server.transport.written).length).toBeGreaterThan(0);
    expect(server.process.stderr).toBe('');
  });

  it('writes only MCP messages to stdout across tool calls', async () => {
    const server = await mcp();
    await callOk(server.client, 'list_worktrees');
    await callError(server.client, 'star_worktree', { branch: 'nope', starred: true });
    expect(await server.stop()).toEqual({ code: 0, signal: null });
    expect(() => jsonRpcLines(server.transport.written)).not.toThrow();
    expect(server.process.stderr).toBe('');
  });

  it('neither starts nor contacts a hub to list its tools', async () => {
    const server = await mcp();
    const { tools } = await server.client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(['list_worktrees', 'start_session', 'star_worktree']);
    await sleep(500);
    expect(host.hubPids()).toEqual([]);
    expect(await host.serving()).toBe(false);
  });

  it('names an unexpected argument as a usage error', async () => {
    const run = host.wtd(['mcp', 'extra']).captureStdout();
    expect(await waitExit(run)).toEqual({ code: 2, signal: null });
    expect(run.stdout).toBe('');
    expect(run.stderr).toContain(await usage());
    expect(run.stderr.replace(await usage(), '')).toMatch(/extra/);
  });

  it('names an option of another command as unknown for mcp', async () => {
    const run = host.wtd(['mcp', '--systemd']).captureStdout();
    expect(await waitExit(run)).toEqual({ code: 2, signal: null });
    expect(run.stderr).toContain(await usage());
    expect(run.stderr.replace(await usage(), '')).toMatch(/mcp.*--systemd|--systemd.*mcp/);
  });
});

describe('hub use per call', () => {
  it('starts a hub of its own version when none runs', async () => {
    const server = await mcp();
    const result = asList(await callOk(server.client, 'list_worktrees'));
    expect(entry(result, wt).branch).toBe('feature/x');
    expect(await host.serving()).toBe(true);
    expect((await host.identity()).version).toBe(packageVersion());
    expect(host.hubPids()).toHaveLength(1);
  });

  it('replaces a running hub of another version', async () => {
    const { shutdowns } = await fakeOldHub();
    const server = await mcp();
    const result = asList(await callOk(server.client, 'list_worktrees'));
    expect(entry(result, wt).branch).toBe('feature/x');
    expect(shutdowns).toHaveLength(1);
    const identity = await host.identity();
    expect(identity.version).toBe(packageVersion());
    expect(identity.instance).not.toBe('old_hub');
  });

  it('reuses a running hub of the same version', async () => {
    const hub = await host.startHub();
    const before = host.record();
    const server = await mcp();
    await callOk(server.client, 'list_worktrees');
    expect(host.record()).toEqual(before);
    expect(host.hubPids()).toEqual([hub.pid]);
  });

  it('returns a hub that cannot start as a one-line error and keeps serving', async () => {
    await holdPort(host.port);
    const server = await mcp();
    const error = await callError(server.client, 'list_worktrees', {}, 30_000);
    expectOneLine(error);
    expect((await server.client.listTools()).tools).toHaveLength(3);
    expectOneLine(await callError(server.client, 'star_worktree', { branch: 'feature/x', starred: true }, 30_000));
    expect(alive(server.process.pid)).toBe(true);
  });

  it('leaves the hub’s link to the daemon as it was once a call has answered', async () => {
    await hubWithPage();
    const [daemon] = host.daemonPids();
    if (daemon === undefined) throw new Error('no daemon');
    await sleep(300);
    const before = socketCount(daemon);
    const server = await mcp();
    await callOk(server.client, 'list_worktrees');
    await waitUntil(() => socketCount(daemon) === before, 'the call’s daemon link to close', 10_000);
    await callOk(server.client, 'star_worktree', { branch: 'feature/x', starred: true });
    await waitUntil(() => socketCount(daemon) === before, 'the call’s daemon link to close', 10_000);
    await callError(server.client, 'star_worktree', { branch: 'nope', starred: true });
    await waitUntil(() => socketCount(daemon) === before, 'the call’s daemon link to close', 10_000);
  });
});

describe('star_worktree', () => {
  it('stars a worktree an open page sees without a reload, and the star survives a daemon restart', async () => {
    const client = await hubWithPage();
    const from = client.mark();
    const server = await mcp();
    expect(asStar(await callOk(server.client, 'star_worktree', { branch: 'feature/x', starred: true }))).toEqual({
      host: ANY_TEXT,
      repo,
      path: wt,
      branch: 'feature/x',
      starred: true,
      unread: [],
    });
    await client.waitEvent(0, 'checkedChanged', (m) => m.worktree === wt && m.checked, { from });
    expect((await client.hubRequest({ t: 'restartDaemon', host: 0 }, 20_000)).m).toMatchObject({ t: 'done' });
    expect(entry(asList(await callOk(server.client, 'list_worktrees')), wt).starred).toBe(true);
  });

  it('clears a star on every page', async () => {
    const client = await hubWithPage();
    const server = await mcp();
    await callOk(server.client, 'star_worktree', { branch: 'feature/x', starred: true });
    const from = client.mark();
    expect(asStar(await callOk(server.client, 'star_worktree', { branch: 'feature/x', starred: false })).starred).toBe(false);
    await client.waitEvent(0, 'checkedChanged', (m) => m.worktree === wt && !m.checked, { from });
    expect(entry(asList(await callOk(server.client, 'list_worktrees')), wt).starred).toBe(false);
  });

  it('succeeds starring a worktree already starred', async () => {
    const server = await mcp();
    await callOk(server.client, 'star_worktree', { branch: 'feature/x', starred: true });
    expect(asStar(await callOk(server.client, 'star_worktree', { branch: 'feature/x', starred: true })).starred).toBe(true);
    expect(entry(asList(await callOk(server.client, 'list_worktrees')), wt).starred).toBe(true);
  });

  it('refuses a branch in two repos, listing both, and stars nothing', async () => {
    const server = await mcp();
    const error = await callError(server.client, 'star_worktree', { branch: 'main', starred: true });
    expect(error).toContain(repo);
    expect(error).toContain(lib);
    const result = asList(await callOk(server.client, 'list_worktrees'));
    expect(result.worktrees.filter((w) => w.starred)).toEqual([]);
  });

  it('stars only the repo it is narrowed to', async () => {
    const server = await mcp();
    await callOk(server.client, 'star_worktree', { branch: 'main', repo: 'lib', starred: true });
    const result = asList(await callOk(server.client, 'list_worktrees'));
    expect(entry(result, lib).starred).toBe(true);
    expect(entry(result, repo).starred).toBe(false);
  });

  it('says no worktree has an unknown branch, and stars nothing', async () => {
    const server = await mcp();
    expect(await callError(server.client, 'star_worktree', { branch: 'nope', starred: true })).toMatch(
      /no worktree.*nope|nope.*no worktree/i,
    );
    expect(asList(await callOk(server.client, 'list_worktrees')).worktrees.filter((w) => w.starred)).toEqual([]);
  });

  it('never matches a detached worktree', async () => {
    const detached = join(host.dir, 'app-d');
    git(repo, 'worktree', 'add', '-q', '--detach', detached, 'feature/x');
    git(repo, 'worktree', 'remove', '--force', wt);
    const server = await mcp();
    expect(await callError(server.client, 'star_worktree', { branch: 'feature/x', starred: true })).toMatch(/no worktree/i);
  });
});

describe('start_session', () => {
  it('starts the claude preset in the worktree, shown on an open page without a reload', async () => {
    const client = await hubWithPage();
    const from = client.mark();
    const server = await mcp();
    const result = asSession(await callOk(server.client, 'start_session', { branch: 'feature/x' }));
    expect(result).toMatchObject({ repo, path: wt, branch: 'feature/x', preset: 'claude', command: 'claude', unread: [] });
    const created = await client.waitEvent(0, 'termCreated', (m) => m.term.termId === result.termId, { from });
    expect(created.term).toMatchObject({ worktree: wt, preset: 'claude', cols: 80, rows: 24, exit: null });
    await client.attach(0, result.termId);
    await client.waitOutput(0, result.termId, 'CLAUDE-ARGS:[]', 10_000);
  });

  it('leaves the terminal running after the server exits, for a page opened afterwards', async () => {
    const server = await mcp();
    const { termId } = asSession(await callOk(server.client, 'start_session', { branch: 'feature/x' }));
    expect(await server.stop()).toEqual({ code: 0, signal: null });
    const state = await (await page()).watch(0, repo);
    expect(state.terminals.find((t) => t.termId === termId)).toMatchObject({ worktree: wt, preset: 'claude', exit: null });
  });

  it('changes neither the stored layout nor a page’s tabs, the terminal showing as a further one', async () => {
    const client = await hubWithPage();
    const shell = await client.create(0, wt);
    const layout: Layout = { tabs: [{ id: 'one', root: { term: shell.termId } }], active: 0 };
    await client.ok(0, { t: 'setLayout', worktree: wt, layout });
    const from = client.mark();
    const server = await mcp();
    const { termId } = asSession(await callOk(server.client, 'start_session', { branch: 'feature/x' }));
    await client.waitEvent(0, 'termCreated', (m) => m.term.termId === termId, { from });
    await client.expectNone('host', (m) => m.m.t === 'layoutChanged', 500);
    const state = await (await page()).watch(0, repo);
    expect(state.layouts.find((l) => l.worktree === wt)?.layout).toEqual(layout);
    expect(state.terminals.map((t) => t.termId)).toEqual(expect.arrayContaining([shell.termId, termId]));
  });

  it('starts another preset', async () => {
    const client = await hubWithPage();
    const from = client.mark();
    const server = await mcp();
    const result = asSession(await callOk(server.client, 'start_session', { branch: 'feature/x', preset: 'shell' }));
    expect(result).toMatchObject({ preset: 'shell', command: null });
    expect((await client.waitEvent(0, 'termCreated', (m) => m.term.termId === result.termId, { from })).term.preset).toBe('shell');
  });

  it('refuses an unknown preset, listing the presets, and creates nothing', async () => {
    const client = await hubWithPage();
    const server = await mcp();
    const error = await callError(server.client, 'start_session', { branch: 'feature/x', preset: 'nope' });
    for (const name of ['shell', 'claude', 'codex']) expect(error).toContain(name);
    await client.expectNone('host', (m) => m.m.t === 'termCreated', 500);
  });

  it('creates the terminal with the preset’s memory limits', async () => {
    host.writeConfig({
      port: host.port,
      repos: [repo, lib],
      presets: [
        { name: 'shell', command: null },
        { name: 'claude', command: 'claude', memory: { max: '64M' } },
      ],
    });
    const server = await mcp();
    await callOk(server.client, 'start_session', { branch: 'feature/x', preset: 'shell' });
    await sleep(500);
    expect(readFileSync(host.logPath, 'utf8')).not.toContain('memory limits ignored');
    await callOk(server.client, 'start_session', { branch: 'feature/x' });
    await waitUntil(
      () => readFileSync(host.logPath, 'utf8').includes('memory limits ignored: terminal scopes are off'),
      'the daemon to receive the preset’s limits',
      10_000,
    );
  });

  it('passes the prompt as one quoted argument', async () => {
    const client = await hubWithPage();
    const server = await mcp();
    const result = asSession(await callOk(server.client, 'start_session', { branch: 'feature/x', prompt: "fix it's bug" }));
    expect(result.command).toBe(String.raw`claude 'fix it'\''s bug'`);
    await client.attach(0, result.termId);
    await client.waitOutput(0, result.termId, "CLAUDE-ARGS:[fix it's bug]", 10_000);
  });

  it('resumes the saved session with a prompt', async () => {
    saveClaudeSession(claudeConfig, wt);
    const client = await hubWithPage();
    const server = await mcp();
    const result = asSession(await callOk(server.client, 'start_session', { branch: 'feature/x', resume: true, prompt: 'go on' }));
    expect(result.command).toBe("claude --continue 'go on'");
    await client.attach(0, result.termId);
    await client.waitOutput(0, result.termId, 'CLAUDE-ARGS:[--continue go on]', 10_000);
  });

  it('refuses to resume without a saved session, creating nothing', async () => {
    const client = await hubWithPage();
    const server = await mcp();
    expect(await callError(server.client, 'start_session', { branch: 'feature/x', resume: true })).toMatch(/no saved session/i);
    await client.expectNone('host', (m) => m.m.t === 'termCreated', 500);
  });

  it('refuses to resume beside a running claude terminal, naming its id', async () => {
    saveClaudeSession(claudeConfig, wt);
    const server = await mcp();
    const { termId } = asSession(await callOk(server.client, 'start_session', { branch: 'feature/x' }));
    const error = await callError(server.client, 'start_session', { branch: 'feature/x', resume: true });
    expect(error).toMatch(new RegExp(`\\b${String(termId)}\\b`));
  });

  it('resumes beside a running shell', async () => {
    saveClaudeSession(claudeConfig, wt);
    const client = await hubWithPage();
    await client.create(0, wt);
    const server = await mcp();
    expect(asSession(await callOk(server.client, 'start_session', { branch: 'feature/x', resume: true })).command).toBe(
      'claude --continue',
    );
  });

  it('refuses to resume with another preset', async () => {
    saveClaudeSession(claudeConfig, wt);
    const client = await hubWithPage();
    const server = await mcp();
    await callError(server.client, 'start_session', { branch: 'feature/x', resume: true, preset: 'codex' });
    await client.expectNone('host', (m) => m.m.t === 'termCreated', 500);
  });

  it('refuses a prompt for a preset without a command', async () => {
    const client = await hubWithPage();
    const server = await mcp();
    await callError(server.client, 'start_session', { branch: 'feature/x', preset: 'shell', prompt: 'hi' });
    await client.expectNone('host', (m) => m.m.t === 'termCreated', 500);
  });

  it('refuses a command longer than 8192 characters', async () => {
    const client = await hubWithPage();
    const server = await mcp();
    await callError(server.client, 'start_session', { branch: 'feature/x', prompt: 'p'.repeat(9000) });
    await client.expectNone('host', (m) => m.m.t === 'termCreated', 500);
  });
});

describe('list_worktrees', () => {
  it('lists each worktree with its branch, star and terminals, a detached one with branch null', async () => {
    const detached = join(host.dir, 'app-d');
    git(repo, 'worktree', 'add', '-q', '--detach', detached, 'main');
    const server = await mcp();
    await callOk(server.client, 'star_worktree', { branch: 'feature/x', starred: true });
    const { termId } = asSession(await callOk(server.client, 'start_session', { branch: 'feature/x' }));
    const result = asList(await callOk(server.client, 'list_worktrees'));
    expect(entry(result, wt)).toMatchObject({
      repo,
      branch: 'feature/x',
      main: false,
      starred: true,
      terminals: [{ termId, preset: 'claude', exited: false }],
    });
    expect(entry(result, detached)).toMatchObject({ repo, branch: null, main: false, starred: false, terminals: [] });
    expect(entry(result, repo)).toMatchObject({ branch: 'main', main: true });
    expect(result.unread).toEqual([]);
  });

  it('keeps only the repo asked for', async () => {
    const server = await mcp();
    const result = asList(await callOk(server.client, 'list_worktrees', { repo: lib }));
    expect(result.worktrees.map((w) => w.path)).toEqual([lib]);
  });

  it('shows which worktrees have a saved Claude session', async () => {
    saveClaudeSession(claudeConfig, wt);
    const server = await mcp();
    const result = asList(await callOk(server.client, 'list_worktrees'));
    expect(entry(result, wt).savedSession).toBe(true);
    expect(entry(result, repo).savedSession).toBe(false);
  });
});
