import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import frozenJson from './frozen.golden.json' with { type: 'json' };
import wireJson from './wire.golden.json' with { type: 'json' };
import {
  ACK_EVERY,
  decodeHomeFragment,
  decodeMessage,
  decodePrintCode,
  decodeRemoteFragment,
  encodeHomeFragment,
  encodePrintCode,
  encodeRemoteFragment,
  encodeFrame,
  FLOW_HIGH,
  FLOW_LOW,
  LAG_EVICT_MS,
  MAX_FRAME,
  MAX_INPUT,
  messageSchemas,
  BROWSER_PROTOCOL_VERSION,
  DAEMON_PROTOCOL_VERSION,
  ProtocolError,
  StreamDecoder,
  type Direction,
  type Frame,
} from './index.js';
import { CODE, DIRECTIONS, featWorktree, hello, hosts, layout, liveTerminal, openPr, raw, REPO, samples, WT } from './test-samples.js';

const directionSchema = z.enum(['clientToDaemon', 'daemonToClient', 'browserToHub', 'hubToBrowser']);

type Link = 'daemon' | 'browser';
const LINKS: readonly Link[] = ['daemon', 'browser'];
/** The link, and so the version, each direction belongs to. */
const LINK_OF: Readonly<Record<Direction, Link>> = {
  clientToDaemon: 'daemon',
  daemonToClient: 'daemon',
  browserToHub: 'browser',
  hubToBrowser: 'browser',
};

const snapshotSchema = z.object({
  protocolVersions: z.object({ daemon: z.number(), browser: z.number() }),
  constants: z.record(z.string(), z.number()),
  schemas: z.record(z.string(), z.unknown()),
  corpus: z.array(z.object({ dir: directionSchema, json: z.string(), valid: z.boolean() })),
});
const previousSchema = snapshotSchema.partial();

type WireSnapshot = z.infer<typeof snapshotSchema>;
type PreviousSnapshot = z.infer<typeof previousSchema>;

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const key = (entry: { dir: string; json: string }): string => `${entry.dir} ${entry.json}`;

/**
 * Wire changes between two goldens that missing version bumps make illegal: a direction's schema and corpus
 * verdicts need its link's bump; the constants, which both links use, need both.
 */
const wireViolations = (previous: PreviousSnapshot, current: WireSnapshot): string[] => {
  const before = previous.protocolVersions;
  if (before === undefined) return [];
  const violations = LINKS.filter((link) => current.protocolVersions[link] < before[link]).map(
    (link) => `${link} protocol version decreased`,
  );
  const bumped = (link: Link): boolean => current.protocolVersions[link] > before[link];
  if (!same(previous.constants, current.constants) && !LINKS.every(bumped)) violations.push('constants changed');
  for (const dir of DIRECTIONS) {
    if (!bumped(LINK_OF[dir]) && !same(previous.schemas?.[dir], current.schemas[dir])) violations.push(`schema ${dir} changed`);
  }
  const now = new Map(current.corpus.map((entry) => [key(entry), entry.valid]));
  for (const entry of previous.corpus ?? []) {
    if (bumped(LINK_OF[entry.dir])) continue;
    const valid = now.get(key(entry));
    if (valid === undefined) violations.push(`corpus entry removed: ${key(entry)}`);
    else if (valid !== entry.valid) violations.push(`verdict changed: ${key(entry)}`);
  }
  return violations;
};

const decodes = (dir: Direction, json: string): boolean => {
  try {
    decodeMessage(dir, json);
    return true;
  } catch (error) {
    if (!(error instanceof ProtocolError)) throw error;
    return false;
  }
};

/** The `hosts` sample of browser protocol 8, before host entries carried `login`. */
const hostsWithoutLogin = hosts
  .filter((h) => h.status !== 'needs-login')
  .map((h) => Object.fromEntries(Object.entries(h).filter(([field]) => field !== 'login')));

const termWithBell = { ...Object.fromEntries(Object.entries(liveTerminal).filter(([field]) => field !== 'state')), bell: false };

/** A chain of 9 terminal panes in one tab. */
const ninePanes = Array.from({ length: 8 }, (_, i) => i + 2).reduce<unknown>(
  (pane, term) => ({ split: 'down', ratio: 0.5, a: { term }, b: pane }),
  { term: 1 },
);

const EDGE_CASES: readonly unknown[] = [
  { t: 'hosts', hosts: hostsWithoutLogin },
  { t: 'attach', req: 1, termId: 1, x: 1 },
  { t: 'attach', req: 1 },
  { t: 'resize', termId: 1, cols: '80', rows: 24 },
  { t: 'resize', termId: 1, cols: 0, rows: 24 },
  { t: 'resize', termId: 1, cols: 1001, rows: 24 },
  { t: 'resize', req: 1, termId: 1, cols: 80, rows: 24 },
  { t: 'closeTerm', termId: 1 },
  { t: 'ack', req: 1, termId: 1, offset: 0 },
  { t: 'ack', termId: 1, offset: 2 ** 53 },
  { t: 'attach', req: 0, termId: 1 },
  { t: 'attach', req: 1, termId: 4294967296 },
  { t: 'watchRepo', req: 1, repo: 'repo/a' },
  { t: 'watchRepo', req: 1, repo: '/a\u0000b' },
  { t: 'watchRepo', req: 1, repo: '/' + 'a'.repeat(4096) },
  { t: 'discoverRepos', req: 1, roots: [], depth: 1 },
  { t: 'discoverRepos', req: 1, roots: ['/a'], depth: 7 },
  { t: 'detached', termId: 1, reason: 'closed' },
  { t: 'error', req: 1, code: 'oops', message: 'x' },
  { t: 'error', req: 1, code: 'internal', message: 'm'.repeat(1025) },
  { t: 'termExited', termId: 1, code: 0, signal: 'S'.repeat(33), oom: false },
  { t: 'worktreesChanged', repo: REPO, worktrees: [{ ...featWorktree, head: 'A'.repeat(40) }] },
  { t: 'worktreesChanged', repo: REPO, worktrees: [{ ...featWorktree, branch: 'b'.repeat(4097) }] },
  { t: 'createTerm', req: 1, worktree: WT, preset: '', command: null, cols: 80, rows: 24, memory: {} },
  { t: 'setLayout', req: 1, worktree: WT, layout: { tabs: [], active: 1 } },
  { t: 'setLayout', req: 1, worktree: WT, layout: { ...layout, active: 2 } },
  {
    t: 'setLayout',
    req: 1,
    worktree: WT,
    layout: { tabs: [{ id: 'a', root: { split: 'right', ratio: 0.5, a: { term: 5 }, b: { term: 5 } } }], active: 0 },
  },
  {
    t: 'setLayout',
    req: 1,
    worktree: WT,
    layout: { tabs: [{ id: 'a', root: { split: 'right', ratio: 0.96, a: { term: 1 }, b: { term: 2 } } }], active: 0 },
  },
  { t: 'host', host: 0, m: hello },
  { t: 'host', host: 0, m: { t: 'shutdown' } },
  { t: 'host', host: 65536, m: { t: 'detach', req: 1, termId: 1 } },
  { t: 'hosts', hosts: [{ idx: 0, name: 'local', remote: false, status: 'up', daemonVersion: null, repos: [] }] },
  { t: 'error', req: null, code: 'internal', message: 'x', host: 1 },
  { t: 'error', req: 1, host: 0, code: 'host-unavailable', message: 'x' },
  { t: 'token', token: 'a'.repeat(63) },
  { t: 'token', token: 'A'.repeat(64) },
  { t: 'hosts', hosts: [{ idx: 0, name: 'local', remote: false, status: 'connected', daemonVersion: '0.1.0', repos: [] }] },
  { t: 'activity', termId: 1, unseen: false, bell: true },
  { t: 'activity', termId: 1, unseen: false, state: 'busy' },
  { t: 'termCreated', req: null, term: termWithBell },
  { t: 'presets', presets: [{ name: '   ', command: null }] },
  { t: 'presets', presets: [{ name: 'p', command: '' }] },
  { t: 'setLayout', req: 1, worktree: WT, layout: { tabs: [{ id: 'a', root: ninePanes }], active: 0 } },
  { t: 'setLayout', req: 1, worktree: WT, layout: { tabs: [{ id: 'a', name: '  ', root: { term: 1 } }], active: 0 } },
  { t: 'setLayout', req: 1, worktree: WT, layout: { tabs: [{ id: 'a', name: 'n'.repeat(65), root: { term: 1 } }], active: 0 } },
  { t: 'discoverRepos', req: 1, roots: ['GitHub'], depth: 3 },
  { t: 'discoverRepos', req: 1, roots: ['~user/x'], depth: 3 },
  { t: 'discoverRepos', req: 1, roots: ['~/'], depth: 3 },
  { t: 'watchRepo', req: 1, repo: '~/x' },
  { t: 'addRepo', req: 1, host: 0, repo: '~/x' },
  { t: 'addPreset', req: 1, preset: { name: '  ', command: null } },
  { t: 'addPreset', req: 1, preset: { name: 'p', command: '' } },
  { t: 'removePreset', req: 1, name: '' },
  { t: 'movePreset', req: 1, name: 'p', to: 64 },
  { t: 'removeWorktree', req: 1, worktree: WT },
  { t: 'worktreeAtRisk', req: 1, worktree: WT, base: null, ahead: -1, changes: 0, running: [] },
  { t: 'worktreeAtRisk', req: 1, worktree: WT, base: 'origin/main', ahead: 1, changes: 0, running: [] },
  { t: 'worktreeAtRisk', req: 1, worktree: WT, local: null, remote: null, ahead: -1, fetchFailed: null, changes: 0, running: [] },
  { t: 'worktreeAtRisk', req: 1, worktree: WT, local: 'main', remote: null, ahead: null, fetchFailed: null, changes: 0, running: [] },
  { t: 'worktreeAtRisk', req: 1, worktree: WT, local: 'main', remote: null, ahead: 1, changes: 0, running: [] },
  { t: 'worktreeAtRisk', req: 1, worktree: WT, local: 'main', remote: 'origin/main', ahead: 1, fetchFailed: null, changes: 0, running: [] },
  {
    t: 'worktreeAtRisk',
    req: 1,
    worktree: WT,
    local: 'main',
    remote: null,
    ahead: 1,
    fetchFailed: { ref: 'origin/main', reason: 'r' },
    changes: 0,
    running: [],
  },
  { t: 'worktreeAtRisk', req: 1, worktree: WT, bases: ['main'], ahead: 1, fetchFailed: null, changes: 0, running: [] },
  {
    t: 'worktreeAtRisk',
    req: 1,
    worktree: WT,
    bases: ['main'],
    ahead: 1,
    fetchFailed: { ref: 'origin/main', reason: 'r' },
    changes: 0,
    running: [],
  },
  { t: 'worktreeAtRisk', req: 1, worktree: WT, bases: ['main', 'main'], ahead: 1, fetchFailed: [], changes: 0, running: [] },
  { t: 'worktreeAtRisk', req: 1, worktree: WT, bases: ['a', 'b', 'c', 'd', 'e'], ahead: 1, fetchFailed: [], changes: 0, running: [] },
  { t: 'worktreeAtRisk', req: 1, worktree: WT, bases: [], ahead: 0, fetchFailed: [], changes: 0, running: [] },
  {
    t: 'worktreeAtRisk',
    req: 1,
    worktree: WT,
    bases: ['main'],
    ahead: 1,
    fetchFailed: [
      { ref: 'origin/main', reason: 'a' },
      { ref: 'origin/main', reason: 'b' },
    ],
    changes: 0,
    running: [],
  },
  {
    t: 'hosts',
    hosts: [{ idx: 0, name: 'local', remote: false, status: 'connected', daemonVersion: '0.1.0', instance: 'd_1-A', repos: [] }],
  },
  {
    t: 'hosts',
    hosts: [
      { idx: 1, name: 'box', remote: true, status: 'down', reason: 'r'.repeat(1025), daemonVersion: null, instance: null, repos: [] },
    ],
  },
  {
    t: 'hosts',
    hosts: [
      {
        idx: 1,
        name: 'box',
        remote: true,
        status: 'needs-login',
        reason: null,
        daemonVersion: null,
        instance: null,
        login: 'https://login.tailscale.com.evil/a/x',
        repos: [],
      },
    ],
  },
  {
    t: 'hosts',
    hosts: [
      {
        idx: 1,
        name: 'box',
        remote: true,
        status: 'connecting',
        reason: null,
        daemonVersion: null,
        instance: null,
        login: 'https://login.tailscale.com/a/x',
        repos: [],
      },
    ],
  },
  { t: 'openHub', req: 1 },
  { t: 'openHub', req: 1, host: 65536 },
  { t: 'installHub', req: 1, host: 1, force: true },
  { t: 'hubLogin', req: 1, login: 'https://login.tailscale.com.evil/a/x' },
  { t: 'hubOpened', req: 1, url: `http://evil.example:7418/#code=${CODE}&host=box&home=7417&hubs=box` },
  { t: 'hubOpened', req: 1, url: `https://127.0.0.1:7418/#code=${CODE}&host=box&home=7417&hubs=box` },
  { t: 'hubOpened', req: 1, url: `http://127.0.0.1:80/#code=${CODE}&host=box&home=7417&hubs=box` },
  { t: 'hubOpened', req: 1, url: `http://127.0.0.1:7418/x#code=${CODE}&host=box&home=7417&hubs=box` },
  { t: 'hubOpened', req: 1, url: 'javascript:alert(1)' },
  { t: 'error', req: 1, code: 'hub-outdated', message: 'x' },
  { t: 'error', req: 1, code: 'hub-failed', message: 'x' },
  { t: 'error', req: 1, host: 1, code: 'hub-gone', message: 'x' },
  { t: 'error', req: 1, code: 'editor-missing', message: 'x' },
  { t: 'error', req: 1, code: 'editor-failed', message: 'x' },
  { t: 'openEditor', req: 1, worktree: 'repo/a' },
  { t: 'openEditor', req: 1, host: 0, worktree: WT },
  { t: 'setEditor', req: 1 },
  { t: 'setEditor', req: 1, command: '' },
  { t: 'editor', command: null },
  { t: 'editor', command: '' },
  { t: 'editor', command: '   ' },
  { t: 'editor', command: 'code "{path}' },
  { t: 'editor', command: 'code \\' },
  { t: 'editor', command: 'e'.repeat(4097) },
  { t: 'setTabOrder', req: 1 },
  { t: 'setTabOrder', req: 1, order: ['a:/x', 'a:/x'] },
  { t: 'setTabOrder', req: 1, order: [''] },
  { t: 'tabOrder', order: ['k'.repeat(4162)] },
  { t: 'tabOrder', order: [`${'h'.repeat(64)}:/${'p'.repeat(4095)}`] },
  { t: 'tabOrder', order: 'a:/x' },
  { t: 'prStatus', repo: REPO, prs: [{ ...openPr, state: 'OPEN' }] },
  { t: 'prStatus', repo: REPO, prs: [{ ...openPr, url: 'javascript:alert(1)' }] },
  { t: 'prStatus', repo: REPO, prs: [openPr, { ...openPr, number: 1 }] },
  { t: 'prStatus', repo: REPO, prs: [{ ...openPr, conflicts: undefined }] },
  { t: 'repoState', repo: REPO, origin: '', worktrees: [], terminals: [], checked: [], layouts: [] },
  { t: 'repoState', repo: REPO, origin: 'github.com/acme app', worktrees: [], terminals: [], checked: [], layouts: [] },
  { t: 'repoState', repo: REPO, origin: 'o'.repeat(4097), worktrees: [], terminals: [], checked: [], layouts: [] },
  { t: 'reposDiscovered', req: 1, repos: ['/r/a'] },
  {
    t: 'reposDiscovered',
    req: 1,
    repos: [
      { path: '/r/a', origin: null },
      { path: '/r/a', origin: 'github.com/acme/a' },
    ],
  },
  { t: 'reposDiscovered', req: 1, host: 0, repos: ['/r/a'] },
  { t: 'removeRepos', req: 1, members: [] },
  {
    t: 'removeRepos',
    req: 1,
    members: [
      { host: 0, repo: '/r/app' },
      { host: 0, repo: '/r/app' },
    ],
  },
  { t: 'removeRepos', req: 1, members: [{ host: 0, repo: 'r/app' }] },
  { t: 'openEditor', req: 1, worktree: WT },
  { t: 'error', req: 1, code: 'not-a-worktree', message: 'x' },
  { t: 'claudeSessions', repo: REPO, sessions: [{ worktree: WT, last: 1798369740001 }] },
  { t: 'claudeSessions', repo: REPO, sessions: [{ worktree: WT, last: -60000 }] },
  { t: 'claudeSessions', repo: REPO, sessions: [{ worktree: WT, last: '1798369740000' }] },
  {
    t: 'claudeSessions',
    repo: REPO,
    sessions: [
      { worktree: WT, last: 0 },
      { worktree: WT, last: 60000 },
    ],
  },
  { t: 'claudeSessions', repo: REPO, sessions: [{ worktree: 'r/a', last: 0 }] },
  { t: 'claudeSessions', repo: REPO, sessions: [{ worktree: WT }] },
  { t: 'claudeSessions', repo: REPO, sessions: [{ worktree: WT, last: 0, id: 's1' }] },
];

const allJson = [...new Set([...DIRECTIONS.flatMap((dir) => samples[dir].map((m) => raw(m))), ...EDGE_CASES.map((m) => raw(m))])];

const currentSnapshot = (): WireSnapshot => ({
  protocolVersions: { daemon: DAEMON_PROTOCOL_VERSION, browser: BROWSER_PROTOCOL_VERSION },
  constants: { MAX_FRAME, MAX_INPUT, FLOW_HIGH, FLOW_LOW, ACK_EVERY, LAG_EVICT_MS },
  schemas: Object.fromEntries(DIRECTIONS.map((dir) => [dir, z.toJSONSchema(messageSchemas[dir])])),
  corpus: DIRECTIONS.flatMap((dir) => allJson.map((json) => ({ dir, json, valid: decodes(dir, json) }))),
});

describe('wire golden guard', () => {
  const base: WireSnapshot = {
    protocolVersions: { daemon: 3, browser: 3 },
    constants: { MAX_FRAME: 1 },
    schemas: { clientToDaemon: { type: 'object' }, browserToHub: { type: 'object' } },
    corpus: [
      { dir: 'clientToDaemon', json: '{"t":"shutdown"}', valid: true },
      { dir: 'browserToHub', json: '{"t":"shutdown"}', valid: false },
    ],
  };
  const versions = (daemon: number, browser: number): WireSnapshot['protocolVersions'] => ({ daemon, browser });

  it('allows an identical golden', () => {
    expect(wireViolations(base, base)).toEqual([]);
  });

  it('allows a first golden', () => {
    expect(wireViolations({}, base)).toEqual([]);
  });

  it('flags a schema change without a version bump', () => {
    const schemas = { ...base.schemas, clientToDaemon: { type: 'array' } };
    expect(wireViolations(base, { ...base, schemas })).toEqual(['schema clientToDaemon changed']);
  });

  it('flags a new message union without a version bump', () => {
    expect(wireViolations(base, { ...base, schemas: { ...base.schemas, hubToBrowser: {} } })).toEqual(['schema hubToBrowser changed']);
  });

  it('allows a browser schema change with only the browser version bumped', () => {
    const schemas = { ...base.schemas, browserToHub: { type: 'array' }, hubToBrowser: {} };
    expect(wireViolations(base, { ...base, protocolVersions: versions(3, 4), schemas })).toEqual([]);
  });

  it('flags a daemon schema change with only the browser version bumped', () => {
    const schemas = { ...base.schemas, clientToDaemon: { type: 'array' } };
    expect(wireViolations(base, { ...base, protocolVersions: versions(3, 4), schemas })).toEqual(['schema clientToDaemon changed']);
  });

  it('flags a browser schema change with only the daemon version bumped', () => {
    const schemas = { ...base.schemas, browserToHub: { type: 'array' } };
    expect(wireViolations(base, { ...base, protocolVersions: versions(4, 3), schemas })).toEqual(['schema browserToHub changed']);
  });

  it('flags a constant change unless both versions are bumped', () => {
    const constants = { MAX_FRAME: 2 };
    expect(wireViolations(base, { ...base, constants })).toEqual(['constants changed']);
    expect(wireViolations(base, { ...base, protocolVersions: versions(4, 3), constants })).toEqual(['constants changed']);
    expect(wireViolations(base, { ...base, protocolVersions: versions(3, 4), constants })).toEqual(['constants changed']);
    expect(wireViolations(base, { ...base, protocolVersions: versions(4, 4), constants })).toEqual([]);
  });

  it('flags a flipped verdict without its link bumped', () => {
    const corpus = base.corpus.map((entry) => ({ ...entry, valid: !entry.valid }));
    expect(wireViolations(base, { ...base, corpus })).toEqual([
      'verdict changed: clientToDaemon {"t":"shutdown"}',
      'verdict changed: browserToHub {"t":"shutdown"}',
    ]);
    expect(wireViolations(base, { ...base, protocolVersions: versions(3, 4), corpus })).toEqual([
      'verdict changed: clientToDaemon {"t":"shutdown"}',
    ]);
  });

  it('flags a removed corpus entry without its link bumped', () => {
    expect(wireViolations(base, { ...base, corpus: [] })).toEqual([
      'corpus entry removed: clientToDaemon {"t":"shutdown"}',
      'corpus entry removed: browserToHub {"t":"shutdown"}',
    ]);
    expect(wireViolations(base, { ...base, protocolVersions: versions(4, 3), corpus: [] })).toEqual([
      'corpus entry removed: browserToHub {"t":"shutdown"}',
    ]);
  });

  it('allows an added corpus entry', () => {
    const added = { dir: 'daemonToClient' as const, json: '{"t":"shutdown"}', valid: false };
    expect(wireViolations(base, { ...base, corpus: [...base.corpus, added] })).toEqual([]);
  });

  it('allows any change with both versions bumped', () => {
    expect(wireViolations(base, { protocolVersions: versions(4, 4), constants: {}, schemas: {}, corpus: [] })).toEqual([]);
  });

  it('flags a decrease of either version', () => {
    expect(wireViolations(base, { ...base, protocolVersions: versions(2, 3) })).toEqual(['daemon protocol version decreased']);
    expect(wireViolations(base, { ...base, protocolVersions: versions(3, 2) })).toEqual(['browser protocol version decreased']);
  });
});

describe('wire golden', () => {
  // Regenerate with `vitest run -u` only together with the bumps wireViolations asks for.
  it('matches src/protocol/wire.golden.json unless the changed links were bumped', async () => {
    const current = currentSnapshot();
    expect(wireViolations(previousSchema.parse(wireJson), current)).toEqual([]);
    await expect(JSON.stringify(current, null, 2) + '\n').toMatchFileSnapshot('./wire.golden.json');
  });

  it('is blessed for daemon protocol 16 and browser protocol 21', () => {
    expect(previousSchema.parse(wireJson).protocolVersions).toEqual({ daemon: 16, browser: 21 });
  });

  it('records every sample as valid in its own direction', () => {
    const corpus = currentSnapshot().corpus;
    for (const dir of DIRECTIONS) {
      for (const message of samples[dir]) {
        expect(corpus).toContainEqual({ dir, json: raw(message), valid: true });
      }
    }
  });
});

const shapeSample = <T extends z.ZodType>(value: T) => z.object({ text: z.string(), value: value.nullable() });

const frozenSchema = z.object({
  frames: z.array(z.object({ kind: z.number(), payload: z.string(), bytes: z.string() })),
  messages: z.array(z.object({ dirs: z.array(directionSchema), json: z.string(), valid: z.boolean() })),
  printCode: z.array(shapeSample(z.object({ port: z.number(), code: z.string() }))).min(1),
  homeFragments: z.array(shapeSample(z.object({ code: z.string().nullable(), hub: z.string().nullable() }))).min(1),
  remoteFragments: z
    .array(shapeSample(z.object({ code: z.string(), host: z.string(), home: z.number(), hubs: z.array(z.string()) })))
    .min(1),
});

/** The decoded value of `text`, or null when `decode` rejects it with a ProtocolError. */
const decodedOrNull = <T>(decode: (text: string) => T, text: string): T | null => {
  try {
    return decode(text);
  } catch (error) {
    if (!(error instanceof ProtocolError)) throw error;
    return null;
  }
};

const hex = (bytes: Uint8Array): string => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
const fromHex = (text: string): Uint8Array =>
  Uint8Array.from({ length: text.length / 2 }, (_, i) => parseInt(text.slice(i * 2, i * 2 + 2), 16));

const frameKindSchema = z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]);

describe('frozen handshake and frame header', () => {
  const frozen = frozenSchema.parse(frozenJson);

  it.each(frozen.frames)('encodes and decodes kind $kind with payload "$payload" as $bytes', ({ kind, payload, bytes }) => {
    const frame: Frame = { kind: frameKindSchema.parse(kind), payload: fromHex(payload) };
    expect(hex(encodeFrame(frame))).toBe(bytes);
    const decoder = new StreamDecoder();
    expect(decoder.push(fromHex(bytes))).toEqual([frame]);
    decoder.end();
  });

  it.each(frozen.messages)('decodes $json in $dirs: valid=$valid', ({ dirs, json, valid }) => {
    for (const dir of dirs) {
      expect(decodes(dir, json), dir).toBe(valid);
      const parsed: unknown = JSON.parse(json);
      if (valid) expect(decodeMessage(dir, json)).toEqual(parsed);
    }
  });
});

describe('frozen print-code line and page fragments', () => {
  const frozen = frozenSchema.parse(frozenJson);

  it.each(frozen.printCode)('decodes print-code line $text to $value', ({ text, value }) => {
    expect(decodedOrNull(decodePrintCode, text)).toEqual(value);
    if (value !== null) expect(encodePrintCode(value)).toBe(`{"port":${String(value.port)},"code":"${value.code}"}\n`);
  });

  it.each(frozen.homeFragments)('decodes home fragment "$text" to $value', ({ text, value }) => {
    expect(decodedOrNull(decodeHomeFragment, text)).toEqual(value);
    if (value !== null) expect(encodeHomeFragment(value)).toBe(text);
  });

  it.each(frozen.remoteFragments)('decodes remote fragment "$text" to $value', ({ text, value }) => {
    expect(decodedOrNull(decodeRemoteFragment, text)).toEqual(value);
    if (value !== null) expect(encodeRemoteFragment(value)).toBe(text);
  });

  it('holds valid and rejected samples of every shape', () => {
    for (const samples of [frozen.printCode, frozen.homeFragments, frozen.remoteFragments]) {
      expect(samples.some((s) => s.value === null)).toBe(true);
      expect(samples.some((s) => s.value !== null)).toBe(true);
    }
  });
});
