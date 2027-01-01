import { PassThrough } from 'node:stream';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BROWSER_PROTOCOL_VERSION } from '../protocol/index.js';
import {
  FakeHubSocket,
  hostEntry,
  repoKey,
  repoState,
  terminal,
  TOKEN,
  worktree,
  type FakeHubOptions,
  type RepoScript,
} from '../../test/support/fake-hub-socket.js';
import {
  asList,
  asSession,
  asStar,
  callError,
  callOk,
  callTool,
  connectMcp,
  jsonRpcLines,
  type StreamTransport,
} from '../../test/support/mcp-client.js';
import { serveMcp } from './index.js';

const VERSION = '1.2.3';
const APP = '/src/app';
const APP_X = '/src/app-x';
const LIB = '/src/lib';
const BOX_APP = '/home/u/app';
const MINUTE = 60_000;

const ANY_NUMBER: unknown = expect.any(Number);
const containing = (text: string): unknown => expect.stringContaining(text);
const matching = (pattern: RegExp): unknown => expect.stringMatching(pattern);

const fakes: FakeHubSocket[] = [];
const inputs: PassThrough[] = [];

afterEach(async () => {
  for (const input of inputs.splice(0)) input.end();
  for (const fake of fakes.splice(0)) await fake.close();
});

const fakeHub = async (options: FakeHubOptions): Promise<FakeHubSocket> => {
  const fake = await FakeHubSocket.start(options);
  fakes.push(fake);
  return fake;
};

interface Served {
  client: Client;
  transport: StreamTransport;
  served: Promise<void>;
  input: PassThrough;
}

const serve = async (hub: () => Promise<{ port: number; token: string }>, readMs = 3000): Promise<Served> => {
  const input = new PassThrough();
  const output = new PassThrough();
  inputs.push(input);
  const served = serveMcp({ version: VERSION, hub, readMs, input, output });
  const { client, transport } = await connectMcp(input, output);
  return { client, transport, served, input };
};

const APP_SCRIPT: RepoScript = {
  state: repoState([worktree(APP, 'main', { main: true }), worktree(APP_X, 'feature/x'), worktree('/src/app-d', null)], {
    checked: [APP_X],
    terminals: [terminal(5, APP_X, 'claude'), terminal(6, APP_X, 'shell', true)],
  }),
  sessions: { list: [{ worktree: APP_X, last: 10 * MINUTE }] },
};

const LIB_SCRIPT: RepoScript = { state: repoState([worktree(LIB, 'main', { main: true })]), sessions: { list: [] } };

/** One local host with repos app and lib, and `extra` hosts and scripts. */
const twoRepos = (extra: Partial<FakeHubOptions> = {}): FakeHubOptions => ({
  hosts: [hostEntry(0, 'laptop', [APP, LIB]), ...(extra.hosts ?? [])],
  repos: { [repoKey(0, APP)]: APP_SCRIPT, [repoKey(0, LIB)]: LIB_SCRIPT, ...extra.repos },
  ...(extra.presets === undefined ? {} : { presets: extra.presets }),
});

const waitClosed = (fake: FakeHubSocket): Promise<void> =>
  vi.waitFor(() => {
    expect(fake.open()).toEqual([]);
  });

const setChecked = (fake: FakeHubSocket): unknown[] => fake.requests().flatMap(({ m }) => (m.t === 'setChecked' ? [m] : []));
const createTerms = (fake: FakeHubSocket): unknown[] => fake.requests().flatMap(({ m }) => (m.t === 'createTerm' ? [m] : []));

const expectOneLine = (text: string): void => {
  expect(text.trim()).not.toBe('');
  expect(text).not.toContain('\n');
};

describe('server and tools', () => {
  it('names itself wtd with the package version', async () => {
    const { client } = await serve(() => Promise.reject(new Error('unused')));
    expect(client.getServerVersion()).toMatchObject({ name: 'wtd', version: VERSION });
  });

  it('lists exactly the three tools, each with an input schema', async () => {
    const { client } = await serve(() => Promise.reject(new Error('unused')));
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(['list_worktrees', 'start_session', 'star_worktree']);
    for (const tool of tools) expect(tool.inputSchema).toMatchObject({ type: 'object' });
  });

  it('contacts no hub to list its tools', async () => {
    const hub = vi.fn<() => Promise<{ port: number; token: string }>>().mockRejectedValue(new Error('unused'));
    const { client } = await serve(hub);
    await client.listTools();
    expect(hub).not.toHaveBeenCalled();
  });

  it.each([
    ['star_worktree without starred', 'star_worktree', { branch: 'feature/x' }],
    ['star_worktree with an unknown argument', 'star_worktree', { branch: 'feature/x', starred: true, force: true }],
    ['star_worktree with a string starred', 'star_worktree', { branch: 'feature/x', starred: 'yes' }],
    ['start_session with an unknown argument', 'start_session', { branch: 'feature/x', focus: true }],
    ['start_session without a branch', 'start_session', {}],
    ['list_worktrees with an unknown argument', 'list_worktrees', { branch: 'feature/x' }],
  ])('refuses %s without doing anything', async (_what, tool, args) => {
    const fake = await fakeHub(twoRepos());
    const { client } = await serve(fake.hub);
    expect((await callTool(client, tool, args)).isError).toBe(true);
    expect(setChecked(fake)).toEqual([]);
    expect(createTerms(fake)).toEqual([]);
  });

  it('resolves once its input ends, having written only MCP messages', async () => {
    const fake = await fakeHub(twoRepos());
    const { client, transport, served, input } = await serve(fake.hub);
    await callOk(client, 'list_worktrees');
    await callError(client, 'star_worktree', { branch: 'nope', starred: true });
    input.end();
    await served;
    expect(jsonRpcLines(transport.written).length).toBeGreaterThan(0);
  });
});

describe('hub session', () => {
  it('offers the token as a subprotocol with the hub’s own Origin, and no Authorization header', async () => {
    const fake = await fakeHub(twoRepos());
    const { client } = await serve(fake.hub);
    await callOk(client, 'list_worktrees');
    const own = `127.0.0.1:${String(fake.port)}`;
    expect(fake.upgrades).toEqual([
      { protocols: ['wtd', `wtd.token.${TOKEN}`], origin: `http://${own}`, host: own, authorization: undefined },
    ]);
  });

  it('says hello with the browser protocol and the package version', async () => {
    const fake = await fakeHub(twoRepos());
    const { client } = await serve(fake.hub);
    await callOk(client, 'list_worktrees');
    expect(fake.sessions[0]?.received[0]).toMatchObject({ t: 'hello', protocol: BROWSER_PROTOCOL_VERSION, version: VERSION });
  });

  it('fails a call, on one line, when the hub speaks another browser protocol', async () => {
    const fake = await fakeHub({ ...twoRepos(), protocol: BROWSER_PROTOCOL_VERSION + 1 });
    const { client } = await serve(fake.hub);
    const error = await callError(client, 'list_worktrees');
    expectOneLine(error);
    expect(error).toMatch(/protocol|version/i);
    expect(createTerms(fake)).toEqual([]);
  });

  it('fails a call when the hub sends a message that does not decode', async () => {
    const fake = await fakeHub(twoRepos());
    fake.respond = (session, _host, m) => {
      if (m.t !== 'watchRepo') return false;
      session.socket.send(JSON.stringify({ t: 'host', host: 0, m: { t: 'bogus' } }));
      return true;
    };
    const { client } = await serve(fake.hub);
    expectOneLine(await callError(client, 'list_worktrees'));
  });

  it('fails a call whose session ends before the answer, and answers the next call', async () => {
    const fake = await fakeHub(twoRepos());
    let drop = true;
    fake.respond = (session, _host, m) => {
      if (m.t !== 'setChecked' || !drop) return false;
      drop = false;
      session.socket.terminate();
      return true;
    };
    const { client } = await serve(fake.hub);
    expectOneLine(await callError(client, 'star_worktree', { branch: 'feature/x', starred: true }));
    expect(asStar(await callOk(client, 'star_worktree', { branch: 'feature/x', starred: true })).starred).toBe(true);
  });

  it('ignores replies to other requests while waiting for its own', async () => {
    const fake = await fakeHub(twoRepos());
    fake.respond = (session, host, m) => {
      if (m.t !== 'setChecked') return false;
      session.sendHost(host, { t: 'error', req: m.req + 1000, code: 'internal', message: 'not yours' });
      setTimeout(() => {
        session.sendHost(host, { t: 'done', req: m.req });
      }, 50);
      return true;
    };
    const { client } = await serve(fake.hub);
    expect(asStar(await callOk(client, 'star_worktree', { branch: 'feature/x', starred: true })).starred).toBe(true);
  });

  it('closes its session after each answer and opens a new one per call', async () => {
    const fake = await fakeHub(twoRepos());
    const { client } = await serve(fake.hub);
    await callOk(client, 'list_worktrees');
    await waitClosed(fake);
    await callError(client, 'star_worktree', { branch: 'nope', starred: true });
    await waitClosed(fake);
    expect(fake.sessions).toHaveLength(2);
  });

  it('closes its session after a failed call', async () => {
    const fake = await fakeHub(twoRepos());
    fake.respond = (session, host, m) => {
      if (m.t !== 'setChecked') return false;
      session.sendHost(host, { t: 'error', req: m.req, code: 'internal', message: 'state write failed' });
      return true;
    };
    const { client } = await serve(fake.hub);
    await callError(client, 'star_worktree', { branch: 'feature/x', starred: true });
    await waitClosed(fake);
  });

  it('asks for the hub on every call, not at start', async () => {
    const fake = await fakeHub(twoRepos());
    const hub = vi.fn<() => Promise<{ port: number; token: string }>>().mockImplementation(fake.hub);
    const { client } = await serve(hub);
    expect(hub).not.toHaveBeenCalled();
    await callOk(client, 'list_worktrees');
    await callOk(client, 'list_worktrees');
    expect(hub).toHaveBeenCalledTimes(2);
  });

  it('returns a hub that cannot be made to serve as a one-line error, and keeps serving', async () => {
    const fake = await fakeHub(twoRepos());
    const hub = vi
      .fn<() => Promise<{ port: number; token: string }>>()
      .mockRejectedValueOnce(new Error('the hub did not start;\n  see /s/hub.log'))
      .mockImplementation(fake.hub);
    const { client } = await serve(hub);
    const error = await callError(client, 'list_worktrees');
    expect(error).toContain('the hub did not start; see /s/hub.log');
    expectOneLine(error);
    expect(asList(await callOk(client, 'list_worktrees')).worktrees.length).toBeGreaterThan(0);
  });
});

describe('reading the hosts', () => {
  it('watches every listed repo of a connected host', async () => {
    const fake = await fakeHub(twoRepos());
    const { client } = await serve(fake.hub);
    await callOk(client, 'list_worktrees');
    expect(
      fake
        .requests()
        .filter(({ m }) => m.t === 'watchRepo')
        .map(({ host, m }) => [host, 'repo' in m ? m.repo : null]),
    ).toEqual([
      [0, APP],
      [0, LIB],
    ]);
  });

  it.each([
    ['down', 'ssh: Could not resolve hostname box'],
    ['outdated', 'daemon 0.0.9 speaks protocol 15'],
    ['needs-login', 'Tailscale SSH needs a login'],
  ] as const)('names a %s host as unread with its status and reason, without waiting', async (status, reason) => {
    const fake = await fakeHub(twoRepos({ hosts: [hostEntry(1, 'box', [BOX_APP], status, reason)] }));
    const { client } = await serve(fake.hub, 10_000);
    const started = Date.now();
    const result = asList(await callOk(client, 'list_worktrees'));
    expect(Date.now() - started).toBeLessThan(5000);
    expect(result.unread).toEqual([{ host: 'box', repo: null, cause: containing(reason) }]);
    expect(result.unread[0]?.cause).toContain(status);
    expect(result.worktrees.map((w) => w.host)).not.toContain('box');
    expect(fake.requests().filter(({ host }) => host === 1)).toEqual([]);
  });

  it('names a host that stays connecting as unread because it timed out, after the time limit', async () => {
    const fake = await fakeHub(twoRepos({ hosts: [hostEntry(1, 'box', [BOX_APP], 'connecting')] }));
    const { client } = await serve(fake.hub, 400);
    const started = Date.now();
    const result = asList(await callOk(client, 'list_worktrees'));
    expect(Date.now() - started).toBeGreaterThanOrEqual(350);
    expect(result.unread).toEqual([{ host: 'box', repo: null, cause: matching(/timed out/i) }]);
    expect(result.worktrees.filter((w) => w.host === 'laptop')).toHaveLength(4);
  });

  it('reads a host that connects during the call', async () => {
    const connecting = hostEntry(1, 'box', [BOX_APP], 'connecting');
    const fake = await fakeHub(
      twoRepos({
        hosts: [connecting],
        repos: { [repoKey(1, BOX_APP)]: { state: repoState([worktree(BOX_APP, 'main', { main: true })]), sessions: { list: [] } } },
      }),
    );
    fake.respond = (session, _host, m) => {
      if (m.t === 'watchRepo' && m.repo === APP) {
        setTimeout(() => {
          session.send({ t: 'hosts', hosts: [hostEntry(0, 'laptop', [APP, LIB]), hostEntry(1, 'box', [BOX_APP])] });
        }, 100);
      }
      return false;
    };
    const { client } = await serve(fake.hub);
    const result = asList(await callOk(client, 'list_worktrees'));
    expect(result.unread).toEqual([]);
    expect(result.worktrees.filter((w) => w.host === 'box').map((w) => w.path)).toEqual([BOX_APP]);
  });

  it('makes a failed repo unread for that repo only', async () => {
    const fake = await fakeHub(
      twoRepos({ repos: { [repoKey(0, LIB)]: { failure: { code: 'not-a-repo', message: '/src/lib is not a git repository' } } } }),
    );
    const { client } = await serve(fake.hub);
    const result = asList(await callOk(client, 'list_worktrees'));
    expect(result.unread).toEqual([{ host: 'laptop', repo: LIB, cause: containing('/src/lib is not a git repository') }]);
    expect(result.worktrees.map((w) => w.path)).toEqual([APP, APP_X, '/src/app-d']);
  });

  it('waits for saved sessions that arrive after the state when listing', async () => {
    const fake = await fakeHub(
      twoRepos({ repos: { [repoKey(0, APP)]: { ...APP_SCRIPT, sessions: { list: [{ worktree: APP_X, last: MINUTE }], delayMs: 200 } } } }),
    );
    const { client } = await serve(fake.hub);
    const listed = asList(await callOk(client, 'list_worktrees')).worktrees.find((w) => w.path === APP_X);
    expect(listed?.savedSession).toBe(true);
  });

  it('lists saved sessions as null when the daemon never reports them', async () => {
    const fake = await fakeHub(twoRepos({ repos: { [repoKey(0, APP)]: { state: APP_SCRIPT.state ?? repoState([]) } } }));
    const { client } = await serve(fake.hub, 400);
    const result = asList(await callOk(client, 'list_worktrees'));
    expect(result.worktrees.filter((w) => w.repo === APP).map((w) => w.savedSession)).toEqual([null, null, null]);
    expect(result.worktrees.filter((w) => w.repo === LIB).map((w) => w.savedSession)).toEqual([false]);
  });

  it('does not wait for saved sessions to star', async () => {
    const fake = await fakeHub(twoRepos({ repos: { [repoKey(0, APP)]: { ...APP_SCRIPT, sessions: { list: [], delayMs: 2000 } } } }));
    const { client } = await serve(fake.hub, 5000);
    const started = Date.now();
    await callOk(client, 'star_worktree', { branch: 'feature/x', starred: true });
    expect(Date.now() - started).toBeLessThan(1500);
  });
});

describe('list_worktrees', () => {
  it('lists every worktree read, with branch, main, star, saved session and terminals', async () => {
    const fake = await fakeHub(twoRepos());
    const { client } = await serve(fake.hub);
    expect(asList(await callOk(client, 'list_worktrees'))).toEqual({
      worktrees: [
        { host: 'laptop', repo: APP, path: APP, branch: 'main', main: true, starred: false, savedSession: false, terminals: [] },
        {
          host: 'laptop',
          repo: APP,
          path: APP_X,
          branch: 'feature/x',
          main: false,
          starred: true,
          savedSession: true,
          terminals: [
            { termId: 5, preset: 'claude', state: 'idle', exited: false },
            { termId: 6, preset: 'shell', state: 'idle', exited: true },
          ],
        },
        { host: 'laptop', repo: APP, path: '/src/app-d', branch: null, main: false, starred: false, savedSession: false, terminals: [] },
        { host: 'laptop', repo: LIB, path: LIB, branch: 'main', main: true, starred: false, savedSession: false, terminals: [] },
      ],
      unread: [],
    });
  });

  it('keeps only the repo asked for', async () => {
    const fake = await fakeHub(twoRepos());
    const { client } = await serve(fake.hub);
    expect(asList(await callOk(client, 'list_worktrees', { repo: 'lib' })).worktrees.map((w) => w.path)).toEqual([LIB]);
  });

  it('refuses an unknown host, listing the host names', async () => {
    const fake = await fakeHub(twoRepos());
    const { client } = await serve(fake.hub);
    const error = await callError(client, 'list_worktrees', { host: 'nope' });
    expect(error).toContain('laptop');
    expectOneLine(error);
  });

  it('changes nothing', async () => {
    const fake = await fakeHub(twoRepos());
    const { client } = await serve(fake.hub);
    await callOk(client, 'list_worktrees');
    expect(fake.requests().map(({ m }) => m.t)).toEqual(['watchRepo', 'watchRepo']);
  });
});

describe('star_worktree', () => {
  it('sets the picked worktree’s star and gives host, repo, path, branch and value', async () => {
    const fake = await fakeHub(twoRepos());
    const { client } = await serve(fake.hub);
    expect(asStar(await callOk(client, 'star_worktree', { branch: 'main', repo: 'lib', starred: true }))).toEqual({
      host: 'laptop',
      repo: LIB,
      path: LIB,
      branch: 'main',
      starred: true,
      unread: [],
    });
    expect(setChecked(fake)).toEqual([{ t: 'setChecked', req: ANY_NUMBER, worktree: LIB, checked: true }]);
  });

  it('clears a star', async () => {
    const fake = await fakeHub(twoRepos());
    const { client } = await serve(fake.hub);
    expect(asStar(await callOk(client, 'star_worktree', { branch: 'feature/x', starred: false })).starred).toBe(false);
    expect(setChecked(fake)).toEqual([expect.objectContaining({ worktree: APP_X, checked: false })]);
  });

  it('succeeds setting the value the star already has', async () => {
    const fake = await fakeHub(twoRepos());
    const { client } = await serve(fake.hub);
    expect(asStar(await callOk(client, 'star_worktree', { branch: 'feature/x', starred: true })).starred).toBe(true);
  });

  it('refuses a branch in two repos and stars nothing', async () => {
    const fake = await fakeHub(twoRepos());
    const { client } = await serve(fake.hub);
    const error = await callError(client, 'star_worktree', { branch: 'main', starred: true });
    expect(error).toContain(APP);
    expect(error).toContain(LIB);
    expect(setChecked(fake)).toEqual([]);
  });

  it('acts on a unique match while a host is down, naming it in the result', async () => {
    const fake = await fakeHub(twoRepos({ hosts: [hostEntry(1, 'box', [BOX_APP], 'down', 'ssh: Could not resolve hostname box')] }));
    const { client } = await serve(fake.hub);
    const result = asStar(await callOk(client, 'star_worktree', { branch: 'feature/x', starred: true }));
    expect(result.unread).toEqual([{ host: 'box', repo: null, cause: containing('ssh: Could not resolve hostname box') }]);
  });

  it('refuses a named host that is down, giving its status and reason', async () => {
    const fake = await fakeHub(twoRepos({ hosts: [hostEntry(1, 'box', [BOX_APP], 'down', 'ssh: Could not resolve hostname box')] }));
    const { client } = await serve(fake.hub);
    const error = await callError(client, 'star_worktree', { branch: 'main', host: 'box', starred: true });
    expect(error).toContain('down');
    expect(error).toContain('ssh: Could not resolve hostname box');
    expect(setChecked(fake)).toEqual([]);
  });

  it('acts on a remote host by name', async () => {
    const fake = await fakeHub(
      twoRepos({
        hosts: [hostEntry(1, 'box', [BOX_APP])],
        repos: { [repoKey(1, BOX_APP)]: { state: repoState([worktree('/home/u/app-x', 'feature/x')]), sessions: { list: [] } } },
      }),
    );
    const { client } = await serve(fake.hub);
    expect(await callError(client, 'star_worktree', { branch: 'feature/x', starred: true })).toContain('box');
    const result = asStar(await callOk(client, 'star_worktree', { branch: 'feature/x', host: 'box', starred: true }));
    expect(result).toMatchObject({ host: 'box', repo: BOX_APP, path: '/home/u/app-x' });
    expect(
      fake
        .requests()
        .filter(({ m }) => m.t === 'setChecked')
        .map(({ host }) => host),
    ).toEqual([1]);
  });

  it('returns a daemon refusal spanning several lines as one line', async () => {
    const fake = await fakeHub(twoRepos());
    fake.respond = (session, host, m) => {
      if (m.t !== 'setChecked') return false;
      session.sendHost(host, { t: 'error', req: m.req, code: 'internal', message: 'cannot write state.json:\n  disk full' });
      return true;
    };
    const { client } = await serve(fake.hub);
    const error = await callError(client, 'star_worktree', { branch: 'feature/x', starred: true });
    expect(error).toContain('cannot write state.json: disk full');
    expectOneLine(error);
  });

  it('returns a hub refusal as the error', async () => {
    const fake = await fakeHub(twoRepos());
    fake.respond = (session, host, m) => {
      if (m.t !== 'setChecked') return false;
      session.send({ t: 'error', req: m.req, host, code: 'host-unavailable', message: 'host laptop is reconnecting' });
      return true;
    };
    const { client } = await serve(fake.hub);
    expect(await callError(client, 'star_worktree', { branch: 'feature/x', starred: true })).toContain('host laptop is reconnecting');
  });
});

describe('start_session', () => {
  it('creates an 80×24 terminal of the claude preset with its memory limits, and never writes the layout', async () => {
    const fake = await fakeHub(twoRepos());
    const { client } = await serve(fake.hub);
    expect(asSession(await callOk(client, 'start_session', { branch: 'feature/x' }))).toEqual({
      host: 'laptop',
      repo: APP,
      path: APP_X,
      branch: 'feature/x',
      termId: 100,
      preset: 'claude',
      command: 'claude',
      unread: [],
    });
    expect(createTerms(fake)).toEqual([
      {
        t: 'createTerm',
        req: ANY_NUMBER,
        worktree: APP_X,
        preset: 'claude',
        command: 'claude',
        cols: 80,
        rows: 24,
        memory: { high: '2G', max: '3G' },
      },
    ]);
    expect(fake.requests().map(({ m }) => m.t)).not.toContain('setLayout');
  });

  it('creates a terminal of a preset without memory limits with none', async () => {
    const fake = await fakeHub(twoRepos());
    const { client } = await serve(fake.hub);
    await callOk(client, 'start_session', { branch: 'feature/x', preset: 'shell' });
    expect(createTerms(fake)).toEqual([expect.objectContaining({ preset: 'shell', command: null, memory: {} })]);
  });

  it('refuses an unknown preset, listing the presets, and creates nothing', async () => {
    const fake = await fakeHub(twoRepos());
    const { client } = await serve(fake.hub);
    const error = await callError(client, 'start_session', { branch: 'feature/x', preset: 'nope' });
    for (const name of ['shell', 'claude', 'codex']) expect(error).toContain(name);
    expect(createTerms(fake)).toEqual([]);
  });

  it('sends the quoted prompt in the command', async () => {
    const fake = await fakeHub(twoRepos());
    const { client } = await serve(fake.hub);
    expect(asSession(await callOk(client, 'start_session', { branch: 'main', repo: 'lib', prompt: "fix it's bug" })).command).toBe(
      String.raw`claude 'fix it'\''s bug'`,
    );
    expect(createTerms(fake)).toEqual([expect.objectContaining({ command: String.raw`claude 'fix it'\''s bug'` })]);
  });

  it('resumes a worktree with a saved session and no Claude running', async () => {
    const fake = await fakeHub(
      twoRepos({ repos: { [repoKey(0, APP)]: { ...APP_SCRIPT, state: repoState(APP_SCRIPT.state?.worktrees ?? []) } } }),
    );
    const { client } = await serve(fake.hub);
    expect(asSession(await callOk(client, 'start_session', { branch: 'feature/x', resume: true, prompt: 'go on' })).command).toBe(
      "claude --continue 'go on'",
    );
  });

  it('waits for saved sessions that arrive late to resume', async () => {
    const fake = await fakeHub(
      twoRepos({
        repos: {
          [repoKey(0, APP)]: {
            state: repoState(APP_SCRIPT.state?.worktrees ?? []),
            sessions: { list: [{ worktree: APP_X, last: MINUTE }], delayMs: 200 },
          },
        },
      }),
    );
    const { client } = await serve(fake.hub);
    expect(asSession(await callOk(client, 'start_session', { branch: 'feature/x', resume: true })).command).toBe('claude --continue');
  });

  it('refuses to resume when saved sessions were not reported in time', async () => {
    const fake = await fakeHub(twoRepos({ repos: { [repoKey(0, APP)]: { state: repoState(APP_SCRIPT.state?.worktrees ?? []) } } }));
    const { client } = await serve(fake.hub, 400);
    expect(await callError(client, 'start_session', { branch: 'feature/x', resume: true })).toMatch(/not known yet/i);
    expect(createTerms(fake)).toEqual([]);
  });

  it('refuses to resume without a saved session', async () => {
    const fake = await fakeHub(twoRepos());
    const { client } = await serve(fake.hub);
    expect(await callError(client, 'start_session', { branch: 'main', repo: 'lib', resume: true })).toMatch(/no saved session/i);
    expect(createTerms(fake)).toEqual([]);
  });

  it('refuses to resume beside a running claude terminal, naming its id', async () => {
    const fake = await fakeHub(twoRepos());
    const { client } = await serve(fake.hub);
    expect(await callError(client, 'start_session', { branch: 'feature/x', resume: true })).toMatch(/\b5\b/);
    expect(createTerms(fake)).toEqual([]);
  });

  it('creates nothing for a picking error', async () => {
    const fake = await fakeHub(twoRepos());
    const { client } = await serve(fake.hub);
    await callError(client, 'start_session', { branch: 'main' });
    await callError(client, 'start_session', { branch: 'nope' });
    expect(createTerms(fake)).toEqual([]);
  });

  it('refuses a command longer than 8192 characters, creating nothing', async () => {
    const fake = await fakeHub(twoRepos());
    const { client } = await serve(fake.hub);
    expect(await callError(client, 'start_session', { branch: 'feature/x', prompt: 'p'.repeat(9000) })).toMatch(/8192/);
    expect(createTerms(fake)).toEqual([]);
  });

  it('returns a daemon refusal as one line', async () => {
    const fake = await fakeHub(twoRepos());
    fake.respond = (session, host, m) => {
      if (m.t !== 'createTerm') return false;
      session.sendHost(host, { t: 'error', req: m.req, code: 'spawn-failed', message: 'posix_spawnp failed:\nENOENT' });
      return true;
    };
    const { client } = await serve(fake.hub);
    const error = await callError(client, 'start_session', { branch: 'feature/x' });
    expect(error).toContain('posix_spawnp failed: ENOENT');
    expectOneLine(error);
  });
});

describe('tool errors', () => {
  it('answers the next call after an error', async () => {
    const fake = await fakeHub(twoRepos());
    const { client } = await serve(fake.hub);
    await callError(client, 'star_worktree', { branch: 'nope', starred: true });
    expect(asList(await callOk(client, 'list_worktrees')).worktrees).toHaveLength(4);
  });
});
