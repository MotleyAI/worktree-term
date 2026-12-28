import type { ChangeStatus, ClaudeSession, Direction, Layout, MessageOf, PrStatus, Terminal, Worktree } from './index.js';

export type { ChangeStatus, ClaudeSession, Layout, PrStatus, Terminal, Worktree };
export type Pane = Layout['tabs'][number]['root'];
export type HostEntry = Extract<MessageOf<'hubToBrowser'>, { t: 'hosts' }>['hosts'][number];

export const REPO = '/home/u/repo';
export const WT = '/home/u/repo.worktrees/feat';
export const SHA1 = 'a'.repeat(40);
export const SHA256 = '0123456789abcdef'.repeat(4);
/** A normalized origin. */
export const ORIGIN = 'github.com/acme/app';

export const hello = { t: 'hello', protocol: 1, version: '0.1.0', instance: 'a1B2_c3' } as const;

export const mainWorktree: Worktree = {
  path: REPO,
  head: SHA1,
  branch: 'main',
  detached: false,
  locked: false,
  prunable: false,
  bare: false,
  main: true,
};

export const featWorktree: Worktree = {
  path: WT,
  head: SHA256,
  branch: null,
  detached: true,
  locked: true,
  prunable: true,
  bare: false,
  main: false,
};

export const liveTerminal: Terminal = {
  termId: 1,
  worktree: WT,
  preset: 'shell',
  cols: 80,
  rows: 24,
  exit: null,
  unseen: false,
  state: 'working',
};

export const exitedTerminal: Terminal = {
  termId: 2,
  worktree: WT,
  preset: 'claude',
  cols: 120,
  rows: 40,
  exit: { code: 1, signal: 'SIGTERM', oom: false },
  unseen: true,
  state: 'input',
};

export const openPr: PrStatus = {
  branch: 'feature/x',
  number: 123,
  url: 'https://github.com/acme/app/pull/123',
  state: 'open',
  checks: 'failing',
  conflicts: false,
  review: 'changes-requested',
};

export const mergedPr: PrStatus = {
  branch: 'fix/y',
  number: 7,
  url: 'https://github.example.com/acme/app/pull/7',
  state: 'merged',
  checks: 'none',
  conflicts: false,
  review: null,
};

export const activeChange: ChangeStatus = { worktree: '/r/a', id: 'dev-1-foo', state: 'active', tasks: { done: 7, total: 9 } };

export const unpushedChange: ChangeStatus = { worktree: '/r/b', id: 'dev-2-bar', state: 'unpushed', tasks: null };

/** 2026-12-27 11:09:00 UTC. */
export const recentSession: ClaudeSession = { worktree: '/r/a', last: 1798369740000 };

export const epochSession: ClaudeSession = { worktree: '/r/b', last: 0 };

export const layout: Layout = {
  tabs: [
    { id: 'main', root: { split: 'right', ratio: 0.5, a: { term: 1 }, b: { split: 'down', ratio: 0.25, a: { term: 2 }, b: { term: 3 } } } },
    { id: 'logs', name: 'tail logs', root: { term: 4 } },
  ],
  active: 1,
};

/** One tab at the 8-pane limit, mixing right and down splits. */
export const fullTabLayout: Layout = {
  tabs: [
    {
      id: 'full',
      root: {
        split: 'right',
        ratio: 0.5,
        a: {
          split: 'down',
          ratio: 0.5,
          a: { split: 'right', ratio: 0.5, a: { term: 1 }, b: { term: 2 } },
          b: { split: 'right', ratio: 0.5, a: { term: 3 }, b: { term: 4 } },
        },
        b: {
          split: 'down',
          ratio: 0.5,
          a: { split: 'right', ratio: 0.5, a: { term: 5 }, b: { term: 6 } },
          b: { split: 'down', ratio: 0.5, a: { term: 7 }, b: { term: 8 } },
        },
      },
    },
  ],
  active: 0,
};

export const hosts: HostEntry[] = [
  {
    idx: 0,
    name: 'local',
    remote: false,
    status: 'connected',
    reason: null,
    daemonVersion: '0.1.0',
    instance: 'd_1-A',
    login: null,
    repos: [REPO],
  },
  {
    idx: 1,
    name: 'devbox',
    remote: true,
    status: 'outdated',
    reason: null,
    daemonVersion: '0.0.9',
    instance: 'old_D',
    login: null,
    repos: [],
  },
  { idx: 2, name: 'gpu', remote: true, status: 'connecting', reason: null, daemonVersion: null, instance: null, login: null, repos: [WT] },
  {
    idx: 3,
    name: 'old',
    remote: true,
    status: 'reconnecting',
    reason: 'ssh: connect to host old port 22: Connection refused',
    daemonVersion: null,
    instance: null,
    login: null,
    repos: [],
  },
  {
    idx: 65535,
    name: 'x'.repeat(64),
    remote: true,
    status: 'down',
    reason: 'r'.repeat(1024),
    daemonVersion: null,
    instance: null,
    login: null,
    repos: [],
  },
  {
    idx: 4,
    name: 'tail',
    remote: true,
    status: 'needs-login',
    reason: null,
    daemonVersion: null,
    instance: null,
    login: 'https://login.tailscale.com/a/abc123',
    repos: [],
  },
];

export const TOKEN = '0123456789abcdef'.repeat(4);
export const CODE = 'fedcba9876543210'.repeat(4);

/** A `hubOpened` URL for host `box` of a hub on port 7417. */
export const OPENED_URL = `http://127.0.0.1:7418/#code=${CODE}&host=box&home=7417&hubs=box,gpu`;

export const clientToDaemonSamples: MessageOf<'clientToDaemon'>[] = [
  hello,
  { t: 'shutdown' },
  { t: 'watchRepo', req: 1, repo: REPO },
  { t: 'unwatchRepo', req: 2, repo: REPO },
  { t: 'discoverRepos', req: 3, roots: ['/home/u/GitHub', '/srv'], depth: 3 },
  { t: 'discoverRepos', req: 11, roots: ['~', '~/GitHub'], depth: 3 },
  {
    t: 'createTerm',
    req: 4,
    worktree: WT,
    preset: 'claude',
    command: 'claude --resume',
    cols: 80,
    rows: 24,
    memory: { max: '64M', swapMax: '0' },
  },
  { t: 'createTerm', req: 5, worktree: WT, preset: 'shell', command: null, cols: 1000, rows: 1, memory: {} },
  { t: 'attach', req: 6, termId: 1 },
  { t: 'detach', req: 7, termId: 1 },
  { t: 'resize', termId: 1, cols: 120, rows: 40 },
  { t: 'closeTerm', req: 8, termId: 4294967295 },
  { t: 'ack', termId: 1, offset: 65536 },
  { t: 'setVisible', termIds: [1, 2] },
  { t: 'setVisible', termIds: [] },
  { t: 'setChecked', req: 9, worktree: WT, checked: true },
  { t: 'setLayout', req: 10, worktree: WT, layout },
  { t: 'removeWorktree', req: 11, worktree: WT, force: false },
  { t: 'removeWorktree', req: 12, worktree: WT, force: true },
];

export const daemonToClientSamples: MessageOf<'daemonToClient'>[] = [
  hello,
  { t: 'done', req: 1 },
  { t: 'error', req: 2, code: 'unknown-term', message: 'no such terminal' },
  { t: 'error', req: null, code: 'internal', message: '' },
  { t: 'error', req: 5, code: 'not-a-repo', message: 'not a repository' },
  {
    t: 'repoState',
    repo: REPO,
    origin: ORIGIN,
    worktrees: [mainWorktree, featWorktree],
    terminals: [liveTerminal, exitedTerminal],
    checked: [WT],
    layouts: [{ worktree: WT, layout }],
  },
  { t: 'repoState', repo: REPO, origin: null, worktrees: [], terminals: [], checked: [], layouts: [] },
  { t: 'worktreesChanged', repo: REPO, worktrees: [mainWorktree] },
  { t: 'termCreated', req: 3, term: liveTerminal },
  { t: 'termCreated', req: null, term: exitedTerminal },
  { t: 'termExited', termId: 1, code: 0, signal: null, oom: false },
  { t: 'termExited', termId: 2, code: 137, signal: 'SIGKILL', oom: true },
  { t: 'termClosed', termId: 1 },
  { t: 'detached', termId: 1, reason: 'lagging' },
  { t: 'activity', termId: 1, unseen: true, state: 'idle' },
  { t: 'activity', termId: 2, unseen: false, state: 'input' },
  { t: 'checkedChanged', worktree: WT, checked: false },
  { t: 'layoutChanged', worktree: WT, layout: { tabs: [], active: 0 } },
  { t: 'layoutChanged', worktree: WT, layout: fullTabLayout },
  {
    t: 'reposDiscovered',
    req: 4,
    repos: [
      { path: REPO, origin: ORIGIN },
      { path: WT, origin: null },
    ],
  },
  {
    t: 'worktreeAtRisk',
    req: 11,
    worktree: WT,
    bases: ['feature-x', 'origin/feature-x', 'main', 'origin/main'],
    ahead: 3,
    fetchFailed: [],
    changes: 2,
    running: [1, 7],
  },
  { t: 'worktreeAtRisk', req: 12, worktree: WT, bases: [], ahead: null, fetchFailed: [], changes: 0, running: [] },
  {
    t: 'worktreeAtRisk',
    req: 13,
    worktree: WT,
    bases: ['main'],
    ahead: 1,
    fetchFailed: [{ ref: 'origin/main', reason: "fatal: 'origin' does not appear to be a git repository" }],
    changes: 0,
    running: [],
  },
  {
    t: 'worktreeAtRisk',
    req: 14,
    worktree: WT,
    bases: ['feature-x', 'origin/feature-x', 'main', 'origin/main'],
    ahead: 1,
    fetchFailed: [
      { ref: 'origin/feature-x', reason: "fatal: couldn't find remote ref feature-x" },
      { ref: 'origin/main', reason: 'ssh: connect to host github.com port 22: No route to host' },
    ],
    changes: 0,
    running: [],
  },
  { t: 'prStatus', repo: REPO, prs: [openPr, mergedPr] },
  { t: 'prStatus', repo: REPO, prs: [] },
  { t: 'changeStatus', repo: REPO, changes: [activeChange, unpushedChange], openspec: true },
  { t: 'changeStatus', repo: REPO, changes: [], openspec: false },
  { t: 'changeStatus', repo: REPO, changes: [], openspec: true },
  { t: 'claudeSessions', repo: REPO, sessions: [recentSession, epochSession] },
  { t: 'claudeSessions', repo: REPO, sessions: [] },
  {
    t: 'repoState',
    repo: REPO,
    origin: ORIGIN,
    worktrees: [mainWorktree, featWorktree],
    terminals: [liveTerminal],
    checked: [],
    layouts: [{ worktree: WT, layout }],
  },
  { t: 'repoState', repo: REPO, origin: null, worktrees: [], terminals: [], checked: [], layouts: [] },
  {
    t: 'reposDiscovered',
    req: 5,
    repos: [
      { path: '/r/a', origin: 'github.com/acme/a' },
      { path: '/r/b', origin: null },
      { path: REPO, origin: '[2001:db8::1]:2222/Acme/App' },
    ],
  },
  { t: 'reposDiscovered', req: 6, repos: [] },
];

type DaemonRequest = Exclude<MessageOf<'clientToDaemon'>, { t: 'hello' | 'shutdown' }>;
type DaemonEvent = Exclude<MessageOf<'daemonToClient'>, { t: 'hello' }>;

const isDaemonRequest = (m: MessageOf<'clientToDaemon'>): m is DaemonRequest => m.t !== 'hello' && m.t !== 'shutdown';
const isDaemonEvent = (m: MessageOf<'daemonToClient'>): m is DaemonEvent => m.t !== 'hello';

export const browserToHubSamples: MessageOf<'browserToHub'>[] = [
  hello,
  ...clientToDaemonSamples.filter(isDaemonRequest).map((m): MessageOf<'browserToHub'> => ({ t: 'host', host: 1, m })),
  { t: 'addRepo', req: 1, host: 0, repo: REPO },
  { t: 'removeRepo', req: 2, host: 0, repo: REPO },
  { t: 'discoverRepos', req: 3, host: 65535 },
  { t: 'restartDaemon', req: 4, host: 1 },
  { t: 'reinstallDaemon', req: 5, host: 1 },
  { t: 'addPreset', req: 6, preset: { name: 'codex', command: 'codex' } },
  { t: 'addPreset', req: 7, preset: { name: 'login shell', command: null } },
  { t: 'addPreset', req: 12, preset: { name: 'tests', command: 'pytest', memory: { max: '24G', swapMax: '0' } } },
  { t: 'removePreset', req: 8, name: 'codex' },
  { t: 'movePreset', req: 9, name: 'codex', to: 0 },
  { t: 'openHub', req: 10, host: 1 },
  { t: 'installHub', req: 11, host: 65535 },
  { t: 'openEditor', req: 13, host: 0, worktree: '/home/u/a b/$x;y' },
  { t: 'setEditor', req: 14, command: 'code --new-window {path}' },
  { t: 'setEditor', req: 15, command: null },
  {
    t: 'removeRepos',
    req: 16,
    members: [
      { host: 0, repo: '/r/app' },
      { host: 1, repo: '/srv/app' },
    ],
  },
  { t: 'removeRepos', req: 17, members: [{ host: 65535, repo: REPO }] },
  { t: 'openEditor', req: 18, host: 1, worktree: '/srv/app' },
  { t: 'openEditor', req: 19, host: 0, worktree: '/home/u/a b/$x;y' },
  { t: 'setTabOrder', req: 20, order: [`origin:${ORIGIN}`, 'box:/srv/api'] },
  { t: 'setTabOrder', req: 21, order: [] },
];

export const hubToBrowserSamples: MessageOf<'hubToBrowser'>[] = [
  hello,
  { t: 'token', token: TOKEN },
  ...daemonToClientSamples.filter(isDaemonEvent).map((m): MessageOf<'hubToBrowser'> => ({ t: 'host', host: 0, m })),
  { t: 'hosts', hosts },
  { t: 'hosts', hosts: [] },
  {
    t: 'presets',
    presets: [
      { name: 'shell', command: null },
      { name: 'claude', command: 'claude' },
      { name: 'tests', command: 'pytest', memory: { high: '8G', max: '50%' } },
    ],
  },
  { t: 'done', req: 1 },
  { t: 'error', req: 2, host: 1, code: 'unknown-host', message: 'no such host' },
  { t: 'error', req: null, host: null, code: 'version-mismatch', message: 'outdated' },
  { t: 'error', req: 3, host: 0, code: 'host-unavailable', message: 'host 0 is reconnecting' },
  { t: 'reposDiscovered', req: 3, host: 0, repos: [{ path: REPO, origin: ORIGIN }] },
  { t: 'hubLogin', req: 4, login: 'https://login.tailscale.com/a/abc123' },
  { t: 'hubOpened', req: 5, url: OPENED_URL },
  { t: 'hubOpened', req: 6, url: `http://127.0.0.1:65535/#code=${CODE}&host=${'x'.repeat(64)}&home=1024&hubs=${'x'.repeat(64)}` },
  { t: 'error', req: 7, host: 1, code: 'hub-outdated', message: 'wtd on box is missing or too old to serve its hub' },
  { t: 'error', req: 8, host: 2, code: 'hub-failed', message: 'ssh: Could not resolve hostname box: Name or service not known' },
  { t: 'editor', command: 'kate' },
  { t: 'editor', command: String.raw`my-ed --title 'a b' "c \"d\"" e\ f` },
  { t: 'error', req: 9, host: null, code: 'editor-missing', message: 'kate' },
  { t: 'error', req: 10, host: null, code: 'editor-failed', message: 'not a directory: /home/u/gone' },
  {
    t: 'reposDiscovered',
    req: 11,
    host: 1,
    repos: [
      { path: '/srv/app', origin: ORIGIN },
      { path: '/srv/b', origin: null },
    ],
  },
  { t: 'error', req: 12, host: 1, code: 'not-a-worktree', message: 'not a worktree of devbox: /srv/gone' },
  { t: 'tabOrder', order: [`origin:${ORIGIN}`, 'box:/srv/api'] },
  { t: 'tabOrder', order: [] },
];

export const samples: { readonly [D in Direction]: readonly MessageOf<D>[] } = {
  clientToDaemon: clientToDaemonSamples,
  daemonToClient: daemonToClientSamples,
  browserToHub: browserToHubSamples,
  hubToBrowser: hubToBrowserSamples,
};

export const DIRECTIONS: readonly Direction[] = ['clientToDaemon', 'daemonToClient', 'browserToHub', 'hubToBrowser'];

export const MESSAGE_TYPES: Readonly<Record<Direction, readonly string[]>> = {
  clientToDaemon: [
    'hello',
    'shutdown',
    'watchRepo',
    'unwatchRepo',
    'discoverRepos',
    'createTerm',
    'attach',
    'detach',
    'resize',
    'closeTerm',
    'ack',
    'setVisible',
    'setChecked',
    'setLayout',
    'removeWorktree',
  ],
  daemonToClient: [
    'hello',
    'done',
    'error',
    'repoState',
    'worktreesChanged',
    'termCreated',
    'termExited',
    'termClosed',
    'detached',
    'activity',
    'checkedChanged',
    'layoutChanged',
    'reposDiscovered',
    'worktreeAtRisk',
    'prStatus',
    'changeStatus',
    'claudeSessions',
  ],
  browserToHub: [
    'hello',
    'host',
    'addRepo',
    'removeRepo',
    'removeRepos',
    'discoverRepos',
    'restartDaemon',
    'reinstallDaemon',
    'addPreset',
    'removePreset',
    'movePreset',
    'openHub',
    'installHub',
    'openEditor',
    'setEditor',
    'setTabOrder',
  ],
  hubToBrowser: [
    'hello',
    'token',
    'host',
    'hosts',
    'presets',
    'editor',
    'tabOrder',
    'done',
    'error',
    'reposDiscovered',
    'hubLogin',
    'hubOpened',
  ],
};

/** Encodes a JSON value as control-message text, bypassing the protocol encoder. */
export const raw = (value: unknown): string => JSON.stringify(value);

export const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);
