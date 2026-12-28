import { describe, expect, it } from 'vitest';
import {
  decodeCodeResponse,
  decodeMessage,
  encodeCodeResponse,
  encodeMessage,
  presetSchema,
  ProtocolError,
  type Direction,
  type MessageOf,
  type Preset,
} from './index.js';
import {
  activeChange,
  CODE,
  DIRECTIONS,
  epochSession,
  featWorktree,
  hello,
  hosts,
  liveTerminal,
  mergedPr,
  MESSAGE_TYPES,
  OPENED_URL,
  openPr,
  ORIGIN,
  raw,
  recentSession,
  REPO,
  samples,
  SHA1,
  TOKEN,
  unpushedChange,
  utf8,
  WT,
} from './test-samples.js';

type Risk = Extract<MessageOf<'daemonToClient'>, { t: 'worktreeAtRisk' }>;
type PrStatusMessage = Extract<MessageOf<'daemonToClient'>, { t: 'prStatus' }>;
type PrStatus = PrStatusMessage['prs'][number];
type ChangeStatusMessage = Extract<MessageOf<'daemonToClient'>, { t: 'changeStatus' }>;
type ChangeStatus = ChangeStatusMessage['changes'][number];

const RISK: Risk = {
  t: 'worktreeAtRisk',
  req: 1,
  worktree: WT,
  bases: ['main', 'origin/main'],
  ahead: 1,
  fetchFailed: [],
  changes: 0,
  running: [2],
};
const FETCH_FAILED = { ref: 'origin/main', reason: 'ssh: connect to host github.com port 22: No route to host' };
const BASE_FETCH_FAILED = { ref: 'origin/feature-x', reason: "fatal: couldn't find remote ref feature-x" };
const FOUR_BASES = ['feature-x', 'origin/feature-x', 'main', 'origin/main'];

const decodes = (dir: Direction, value: unknown): boolean => {
  try {
    decodeMessage(dir, raw(value));
    return true;
  } catch (error) {
    expect(error).toBeInstanceOf(ProtocolError);
    return false;
  }
};

const expectRejected = (dir: Direction, data: string | Uint8Array): void => {
  expect(() => decodeMessage(dir, data)).toThrow(ProtocolError);
};

const range = (n: number): number[] => Array.from({ length: n }, (_, i) => i + 1);
const paths = (n: number): string[] => range(n).map((i) => `/r/${String(i)}`);

describe('handshake', () => {
  it.each(DIRECTIONS)('hello round-trips in %s', (dir) => {
    expect(decodeMessage(dir, encodeMessage(dir, hello))).toEqual(hello);
  });

  it('decodes a hello from another protocol version', () => {
    expect(decodeMessage('daemonToClient', raw({ ...hello, protocol: 99 }))).toEqual({ ...hello, protocol: 99 });
  });

  it.each([
    ['instance with a space', { ...hello, instance: 'a b' }],
    ['empty instance', { ...hello, instance: '' }],
    ['65-char instance', { ...hello, instance: 'a'.repeat(65) }],
    ['instance with a dot', { ...hello, instance: 'a.b' }],
    ['empty version', { ...hello, version: '' }],
    ['65-char version', { ...hello, version: 'v'.repeat(65) }],
    ['protocol 0', { ...hello, protocol: 0 }],
    ['fractional protocol', { ...hello, protocol: 1.5 }],
    ['string protocol', { ...hello, protocol: '1' }],
    ['extra field', { ...hello, extra: true }],
    ['missing instance', { t: 'hello', protocol: 1, version: '0.1.0' }],
  ])('rejects a hello with %s', (_name, value) => {
    expect(decodes('clientToDaemon', value)).toBe(false);
  });

  it('accepts the longest instance and version', () => {
    expect(decodes('clientToDaemon', { ...hello, instance: 'A-_9'.repeat(16), version: 'v'.repeat(64) })).toBe(true);
  });

  it('accepts shutdown only towards a daemon', () => {
    expect(decodes('clientToDaemon', { t: 'shutdown' })).toBe(true);
    for (const dir of ['daemonToClient', 'browserToHub', 'hubToBrowser'] as const) {
      expect(decodes(dir, { t: 'shutdown' })).toBe(false);
    }
  });
});

describe('strict decoding', () => {
  it.each([
    ['invalid JSON', '{"t":'],
    ['trailing garbage', '{"t":"shutdown"} x'],
    ['an array', '[]'],
    ['a number', '1'],
    ['null', 'null'],
    ['a string', '"shutdown"'],
    ['an object without t', '{}'],
    ['a non-string t', '{"t":1}'],
    ['an unknown t', '{"t":"frobnicate"}'],
    ['a __proto__ key', '{"t":"shutdown","__proto__":{}}'],
  ])('rejects %s', (_name, text) => {
    expectRejected('clientToDaemon', text);
  });

  it('rejects an extra field', () => {
    expectRejected('clientToDaemon', raw({ t: 'attach', req: 1, termId: 1, x: 1 }));
  });

  it('rejects a missing field', () => {
    expectRejected('clientToDaemon', raw({ t: 'attach', req: 1 }));
  });

  it('does not coerce numbers', () => {
    expectRejected('clientToDaemon', raw({ t: 'resize', termId: 1, cols: '80', rows: 24 }));
  });

  it('does not coerce booleans', () => {
    expectRejected('clientToDaemon', raw({ t: 'setChecked', req: 1, worktree: WT, checked: 'true' }));
  });

  it('rejects a repoState decoded as a client-to-daemon message', () => {
    const repoState = samples.daemonToClient.find((m) => m.t === 'repoState');
    expectRejected('clientToDaemon', raw(repoState));
  });

  it.each(DIRECTIONS)('rejects every message of another direction whose type %s does not have', (dir) => {
    for (const other of DIRECTIONS) {
      for (const message of samples[other]) {
        if (!MESSAGE_TYPES[dir].includes(message.t)) {
          expect(decodes(dir, message), `${message.t} from ${other}`).toBe(false);
        }
      }
    }
  });

  it('rejects invalid UTF-8', () => {
    const bytes = utf8('{"t":"shutdown"}');
    const broken = new Uint8Array([...bytes.subarray(0, 8), 0xff, ...bytes.subarray(8)]);
    expectRejected('clientToDaemon', broken);
  });

  it('decodes valid UTF-8 bytes', () => {
    const message = { t: 'watchRepo', req: 1, repo: '/home/ü/репо' } as const;
    expect(decodeMessage('clientToDaemon', utf8(raw(message)))).toEqual(message);
  });

  it('encodes to JSON text of the message', () => {
    const message = { t: 'attach', req: 1, termId: 3 } as const;
    expect(JSON.parse(encodeMessage('clientToDaemon', message))).toEqual(message);
  });

  it('refuses to encode an out-of-bounds value', () => {
    expect(() => encodeMessage('clientToDaemon', { t: 'resize', termId: 1, cols: 0, rows: 24 })).toThrow(ProtocolError);
  });

  it('refuses to encode an extra field', () => {
    const message = { t: 'attach' as const, req: 1, termId: 1, x: 1 };
    expect(() => encodeMessage('clientToDaemon', message)).toThrow(ProtocolError);
  });

  it('refuses to encode a relative path', () => {
    expect(() => encodeMessage('clientToDaemon', { t: 'watchRepo', req: 1, repo: 'repo' })).toThrow(ProtocolError);
  });
});

describe('message catalogues', () => {
  it.each(DIRECTIONS)('samples cover exactly the %s catalogue', (dir) => {
    expect(new Set(samples[dir].map((m) => m.t))).toEqual(new Set(MESSAGE_TYPES[dir]));
  });

  it.each(DIRECTIONS)('every %s sample round-trips through text and bytes', (dir) => {
    for (const message of samples[dir]) {
      const text = encodeMessage(dir, message);
      expect(decodeMessage(dir, text)).toEqual(message);
      expect(decodeMessage(dir, utf8(text))).toEqual(message);
    }
  });

  it('rejects a detached reason other than lagging', () => {
    expectRejected('daemonToClient', raw({ t: 'detached', termId: 1, reason: 'closed' }));
  });

  it.each([
    ['hello', hello],
    ['shutdown', { t: 'shutdown' }],
    ['a daemon-to-client message', { t: 'done', req: 1 }],
  ])('rejects a browser host envelope carrying %s', (_name, m) => {
    expectRejected('browserToHub', raw({ t: 'host', host: 0, m }));
  });

  it.each([
    ['hello', hello],
    ['a client-to-daemon message', { t: 'attach', req: 1, termId: 1 }],
  ])('rejects a hub host envelope carrying %s', (_name, m) => {
    expectRejected('hubToBrowser', raw({ t: 'host', host: 0, m }));
  });

  it('rejects a browser discoverRepos carrying roots', () => {
    expectRejected('browserToHub', raw({ t: 'discoverRepos', req: 1, host: 0, roots: ['/a'], depth: 1 }));
  });

  it('rejects an unknown host status', () => {
    expectRejected('hubToBrowser', raw({ t: 'hosts', hosts: [{ ...hosts[0], status: 'up' }] }));
  });
});

describe('attention state', () => {
  const withoutState = Object.fromEntries(Object.entries(liveTerminal).filter(([key]) => key !== 'state'));
  const activity = (fields: Record<string, unknown>): unknown => ({ t: 'activity', termId: 1, unseen: false, ...fields });
  const created = (term: unknown): unknown => ({ t: 'termCreated', req: null, term });

  it('decodes an activity with state input', () => {
    const message = { t: 'activity', termId: 1, unseen: false, state: 'input' } as const;
    expect(decodeMessage('daemonToClient', raw(message))).toEqual(message);
  });

  it.each(['working', 'idle', 'input'])('accepts state %s in an activity and a terminal entry', (state) => {
    expect(decodes('daemonToClient', activity({ state }))).toBe(true);
    expect(decodes('daemonToClient', created({ ...withoutState, state }))).toBe(true);
    expect(decodes('hubToBrowser', { t: 'host', host: 0, m: activity({ state }) })).toBe(true);
  });

  it('rejects an activity carrying bell instead of state', () => {
    expectRejected('daemonToClient', raw(activity({ bell: true })));
    expectRejected('hubToBrowser', raw({ t: 'host', host: 0, m: activity({ bell: false }) }));
  });

  it('rejects an activity carrying bell besides state', () => {
    expectRejected('daemonToClient', raw(activity({ state: 'idle', bell: false })));
  });

  it('rejects a terminal entry carrying bell', () => {
    expectRejected('daemonToClient', raw(created({ ...withoutState, bell: true })));
    expectRejected('daemonToClient', raw(created({ ...liveTerminal, bell: false })));
    expectRejected(
      'daemonToClient',
      raw({
        t: 'repoState',
        repo: REPO,
        origin: null,
        worktrees: [],
        terminals: [{ ...withoutState, bell: false }],
        checked: [],
        layouts: [],
      }),
    );
  });

  it('rejects an unknown attention state', () => {
    expectRejected('daemonToClient', raw(activity({ state: 'busy' })));
    expectRejected('daemonToClient', raw(created({ ...withoutState, state: 'busy' })));
  });

  it('requires state', () => {
    expectRejected('daemonToClient', raw(activity({})));
    expectRejected('daemonToClient', raw(created(withoutState)));
  });
});

describe('request correlation', () => {
  const requests: readonly (readonly [Direction, Record<string, unknown>])[] = [
    ['clientToDaemon', { t: 'watchRepo', req: 1, repo: REPO }],
    ['clientToDaemon', { t: 'unwatchRepo', req: 1, repo: REPO }],
    ['clientToDaemon', { t: 'discoverRepos', req: 1, roots: [REPO], depth: 1 }],
    ['clientToDaemon', { t: 'createTerm', req: 1, worktree: WT, preset: 'shell', command: null, cols: 80, rows: 24, memory: {} }],
    ['clientToDaemon', { t: 'attach', req: 1, termId: 1 }],
    ['clientToDaemon', { t: 'detach', req: 1, termId: 1 }],
    ['clientToDaemon', { t: 'closeTerm', req: 1, termId: 1 }],
    ['clientToDaemon', { t: 'setChecked', req: 1, worktree: WT, checked: true }],
    ['clientToDaemon', { t: 'setLayout', req: 1, worktree: WT, layout: { tabs: [], active: 0 } }],
    ['clientToDaemon', { t: 'removeWorktree', req: 1, worktree: WT, force: false }],
    ['browserToHub', { t: 'addRepo', req: 1, host: 0, repo: REPO }],
    ['browserToHub', { t: 'removeRepo', req: 1, host: 0, repo: REPO }],
    ['browserToHub', { t: 'discoverRepos', req: 1, host: 0 }],
    ['browserToHub', { t: 'restartDaemon', req: 1, host: 0 }],
    ['browserToHub', { t: 'reinstallDaemon', req: 1, host: 0 }],
    ['browserToHub', { t: 'addPreset', req: 1, preset: { name: 'p', command: null } }],
    ['browserToHub', { t: 'removePreset', req: 1, name: 'p' }],
    ['browserToHub', { t: 'movePreset', req: 1, name: 'p', to: 0 }],
    ['browserToHub', { t: 'openHub', req: 1, host: 1 }],
    ['browserToHub', { t: 'installHub', req: 1, host: 1 }],
    ['browserToHub', { t: 'openEditor', req: 1, host: 0, worktree: WT }],
    ['browserToHub', { t: 'setEditor', req: 1, command: 'kate' }],
    ['browserToHub', { t: 'setEditor', req: 1, command: null }],
    ['browserToHub', { t: 'setTabOrder', req: 1, order: ['origin:github.com/acme/app'] }],
    ['hubToBrowser', { t: 'hubLogin', req: 1, login: 'https://login.tailscale.com/a/abc123' }],
    ['hubToBrowser', { t: 'hubOpened', req: 1, url: OPENED_URL }],
  ];

  const fireAndForget: readonly (readonly [Direction, Record<string, unknown>])[] = [
    ['clientToDaemon', { t: 'resize', termId: 1, cols: 80, rows: 24 }],
    ['clientToDaemon', { t: 'ack', termId: 1, offset: 0 }],
    ['clientToDaemon', { t: 'setVisible', termIds: [1] }],
    ['clientToDaemon', { t: 'shutdown' }],
    ['hubToBrowser', { t: 'tabOrder', order: ['origin:github.com/acme/app'] }],
    ['clientToDaemon', hello],
    ['daemonToClient', hello],
  ];

  it.each(requests)('%s %o requires req', (dir, message) => {
    expect(decodes(dir, message)).toBe(true);
    const withoutReq = Object.fromEntries(Object.entries(message).filter(([key]) => key !== 'req'));
    expect(decodes(dir, withoutReq)).toBe(false);
  });

  it.each(requests)('%s %o bounds req to 1..2^32-1', (dir, message) => {
    expect(decodes(dir, { ...message, req: 4294967295 })).toBe(true);
    expect(decodes(dir, { ...message, req: 0 })).toBe(false);
    expect(decodes(dir, { ...message, req: 4294967296 })).toBe(false);
    expect(decodes(dir, { ...message, req: 1.5 })).toBe(false);
  });

  it.each(fireAndForget)('%s %o rejects req', (dir, message) => {
    expect(decodes(dir, message)).toBe(true);
    expect(decodes(dir, { ...message, req: 1 })).toBe(false);
  });

  it('rejects a closeTerm without req', () => {
    expectRejected('clientToDaemon', raw({ t: 'closeTerm', termId: 1 }));
  });

  it('rejects an ack carrying req', () => {
    expectRejected('clientToDaemon', raw({ t: 'ack', req: 1, termId: 1, offset: 0 }));
  });

  it('accepts uncorrelated errors from a daemon and from the hub', () => {
    expect(decodes('daemonToClient', { t: 'error', req: null, code: 'internal', message: 'x' })).toBe(true);
    expect(decodes('hubToBrowser', { t: 'error', req: null, host: null, code: 'internal', message: 'x' })).toBe(true);
  });

  it('accepts a broadcast termCreated with a null req', () => {
    const message = { t: 'termCreated', req: null, term: liveTerminal } as const;
    expect(decodeMessage('daemonToClient', raw(message))).toEqual(message);
    expect(decodes('hubToBrowser', { t: 'host', host: 0, m: message })).toBe(true);
  });

  it('requires req on a termCreated, even if null', () => {
    expect(decodes('daemonToClient', { t: 'termCreated', term: liveTerminal })).toBe(false);
  });

  it('requires req on an error, even if null', () => {
    expect(decodes('daemonToClient', { t: 'error', code: 'internal', message: 'x' })).toBe(false);
  });
});

describe('value limits', () => {
  const watch = (repo: unknown): unknown => ({ t: 'watchRepo', req: 1, repo });
  const attach = (termId: unknown): unknown => ({ t: 'attach', req: 1, termId });
  const ack = (offset: unknown): unknown => ({ t: 'ack', termId: 1, offset });
  const resize = (cols: unknown, rows: unknown): unknown => ({ t: 'resize', termId: 1, cols, rows });
  const addRepo = (host: unknown): unknown => ({ t: 'addRepo', req: 1, host, repo: REPO });
  const discover = (roots: unknown, depth: unknown): unknown => ({ t: 'discoverRepos', req: 1, roots, depth });
  const worktrees = (wts: unknown): unknown => ({ t: 'worktreesChanged', repo: REPO, worktrees: wts });
  const withHead = (head: unknown): unknown => worktrees([{ ...featWorktree, head }]);
  const withBranch = (branch: unknown): unknown => worktrees([{ ...featWorktree, branch }]);
  const create = (preset: unknown, command: unknown): Record<string, unknown> => ({
    t: 'createTerm',
    req: 1,
    worktree: WT,
    preset,
    command,
    cols: 80,
    rows: 24,
    memory: {},
  });
  const exited = (signal: unknown): unknown => ({ t: 'termExited', termId: 1, code: 0, signal, oom: false });
  const daemonError = (code: unknown, message: unknown): unknown => ({ t: 'error', req: 1, code, message });
  const hostName = (name: unknown): unknown => ({ t: 'hosts', hosts: [{ ...hosts[0], name }] });
  const repoState = (fields: Record<string, unknown>): unknown => ({
    t: 'repoState',
    repo: REPO,
    origin: null,
    worktrees: [],
    terminals: [],
    checked: [],
    layouts: [],
    ...fields,
  });
  const terminals = (n: number): unknown[] => range(n).map((termId) => ({ ...liveTerminal, termId }));
  const hostEntries = (n: number): unknown[] => range(n).map((idx) => ({ ...hosts[0], idx }));
  const presets = (n: number): unknown[] => range(n).map((i) => ({ name: `p${String(i)}`, command: null }));
  const preset = (name: unknown, command: unknown): unknown => ({ t: 'presets', presets: [{ name, command }] });
  const layouts = (n: number): unknown[] => paths(n).map((worktree) => ({ worktree, layout: { tabs: [], active: 0 } }));
  const discoveredRepos = (n: number): unknown[] => paths(n).map((path) => ({ path, origin: null }));

  const ERROR_CODES = [
    'bad-message',
    'unknown-host',
    'unknown-term',
    'unknown-worktree',
    'not-watched',
    'busy',
    'spawn-failed',
    'version-mismatch',
    'not-a-repo',
    'host-unavailable',
    'internal',
  ];

  const cases: readonly (readonly [string, Direction, unknown, boolean])[] = [
    ['root path', 'clientToDaemon', watch('/'), true],
    ['relative path', 'clientToDaemon', watch('repo/a'), false],
    ['empty path', 'clientToDaemon', watch(''), false],
    ['4096-char path', 'clientToDaemon', watch('/' + 'a'.repeat(4095)), true],
    ['4097-char path', 'clientToDaemon', watch('/' + 'a'.repeat(4096)), false],
    ['path with NUL', 'clientToDaemon', watch('/a\u0000b'), false],
    ['relative createTerm worktree', 'clientToDaemon', { ...create('shell', null), worktree: 'w' }, false],
    ['termId 0', 'clientToDaemon', attach(0), false],
    ['termId 1', 'clientToDaemon', attach(1), true],
    ['termId 2^32-1', 'clientToDaemon', attach(4294967295), true],
    ['termId 2^32', 'clientToDaemon', attach(4294967296), false],
    ['negative termId', 'clientToDaemon', attach(-1), false],
    ['fractional termId', 'clientToDaemon', attach(1.5), false],
    ['offset 0', 'clientToDaemon', ack(0), true],
    ['offset 2^53-1', 'clientToDaemon', ack(Number.MAX_SAFE_INTEGER), true],
    ['offset 2^53', 'clientToDaemon', ack(2 ** 53), false],
    ['negative offset', 'clientToDaemon', ack(-1), false],
    ['fractional offset', 'clientToDaemon', ack(0.5), false],
    ['cols and rows 1', 'clientToDaemon', resize(1, 1), true],
    ['cols and rows 1000', 'clientToDaemon', resize(1000, 1000), true],
    ['cols 0', 'clientToDaemon', resize(0, 24), false],
    ['cols 1001', 'clientToDaemon', resize(1001, 24), false],
    ['rows 0', 'clientToDaemon', resize(80, 0), false],
    ['rows 1001', 'clientToDaemon', resize(80, 1001), false],
    ['host 0', 'browserToHub', addRepo(0), true],
    ['host 65535', 'browserToHub', addRepo(65535), true],
    ['host 65536', 'browserToHub', addRepo(65536), false],
    ['host -1', 'browserToHub', addRepo(-1), false],
    ['envelope host 65536', 'browserToHub', { t: 'host', host: 65536, m: { t: 'detach', req: 1, termId: 1 } }, false],
    ['host entry idx 65536', 'hubToBrowser', { t: 'hosts', hosts: [{ ...hosts[0], idx: 65536 }] }, false],
    ['depth 1', 'clientToDaemon', discover(['/a'], 1), true],
    ['depth 6', 'clientToDaemon', discover(['/a'], 6), true],
    ['depth 0', 'clientToDaemon', discover(['/a'], 0), false],
    ['depth 7', 'clientToDaemon', discover(['/a'], 7), false],
    ['null head', 'daemonToClient', withHead(null), true],
    ['40-hex head', 'daemonToClient', withHead(SHA1), true],
    ['64-hex head', 'daemonToClient', withHead('f'.repeat(64)), true],
    ['uppercase head', 'daemonToClient', withHead('A'.repeat(40)), false],
    ['39-hex head', 'daemonToClient', withHead('a'.repeat(39)), false],
    ['41-hex head', 'daemonToClient', withHead('a'.repeat(41)), false],
    ['non-hex head', 'daemonToClient', withHead('g'.repeat(40)), false],
    ['empty host name', 'hubToBrowser', hostName(''), false],
    ['64-char host name', 'hubToBrowser', hostName('h'.repeat(64)), true],
    ['65-char host name', 'hubToBrowser', hostName('h'.repeat(65)), false],
    ['empty preset name', 'clientToDaemon', create('', null), false],
    ['64-char preset name', 'clientToDaemon', create('p'.repeat(64), null), true],
    ['65-char preset name', 'clientToDaemon', create('p'.repeat(65), null), false],
    ['4096-char command', 'clientToDaemon', create('p', 'c'.repeat(4096)), true],
    ['4096-char preset command with --continue', 'clientToDaemon', create('p', `${'c'.repeat(4096)} --continue`), true],
    ['8192-char command', 'clientToDaemon', create('p', 'c'.repeat(8192)), true],
    ['8193-char command', 'clientToDaemon', create('p', 'c'.repeat(8193)), false],
    ['4096-char branch', 'daemonToClient', withBranch('b'.repeat(4096)), true],
    ['4097-char branch', 'daemonToClient', withBranch('b'.repeat(4097)), false],
    ['32-char signal', 'daemonToClient', exited('S'.repeat(32)), true],
    ['33-char signal', 'daemonToClient', exited('S'.repeat(33)), false],
    ['1024-char error message', 'daemonToClient', daemonError('internal', 'm'.repeat(1024)), true],
    ['1025-char error message', 'daemonToClient', daemonError('internal', 'm'.repeat(1025)), false],
    ['unknown error code', 'daemonToClient', daemonError('oops', 'x'), false],
    ...ERROR_CODES.map((code) => [`error code ${code}`, 'daemonToClient', daemonError(code, 'x'), true] as const),
    ['1024 worktrees', 'daemonToClient', worktrees(paths(1024).map((path) => ({ ...featWorktree, path }))), true],
    ['1025 worktrees', 'daemonToClient', worktrees(paths(1025).map((path) => ({ ...featWorktree, path }))), false],
    ['1024 terminals', 'daemonToClient', repoState({ terminals: terminals(1024) }), true],
    ['1025 terminals', 'daemonToClient', repoState({ terminals: terminals(1025) }), false],
    ['1024 checked paths', 'daemonToClient', repoState({ checked: paths(1024) }), true],
    ['1025 checked paths', 'daemonToClient', repoState({ checked: paths(1025) }), false],
    ['1024 layout entries', 'daemonToClient', repoState({ layouts: layouts(1024) }), true],
    ['1025 layout entries', 'daemonToClient', repoState({ layouts: layouts(1025) }), false],
    ['0 discovery roots', 'clientToDaemon', discover([], 1), false],
    ['32 discovery roots', 'clientToDaemon', discover(paths(32), 1), true],
    ['33 discovery roots', 'clientToDaemon', discover(paths(33), 1), false],
    ['home discovery root', 'clientToDaemon', discover(['~'], 1), true],
    ['home-relative discovery root', 'clientToDaemon', discover(['~/GitHub'], 1), true],
    ['relative discovery root', 'clientToDaemon', discover(['GitHub'], 1), false],
    ['other user home discovery root', 'clientToDaemon', discover(['~user/x'], 1), false],
    ['bare ~/ discovery root', 'clientToDaemon', discover(['~/'], 1), false],
    ['home-relative discovery root with NUL', 'clientToDaemon', discover(['~/a\u0000b'], 1), false],
    ['4096-char home-relative discovery root', 'clientToDaemon', discover(['~/' + 'a'.repeat(4094)], 1), true],
    ['4097-char home-relative discovery root', 'clientToDaemon', discover(['~/' + 'a'.repeat(4095)], 1), false],
    ['home-relative watchRepo path', 'clientToDaemon', watch('~/x'), false],
    ['home-relative addRepo repo', 'browserToHub', { t: 'addRepo', req: 1, host: 0, repo: '~/x' }, false],
    ['home-relative removeRepo repo', 'browserToHub', { t: 'removeRepo', req: 1, host: 0, repo: '~/x' }, false],
    ['home-relative createTerm worktree', 'clientToDaemon', { ...create('shell', null), worktree: '~/w' }, false],
    ['1024-char host reason', 'hubToBrowser', { t: 'hosts', hosts: [{ ...hosts[0], status: 'down', reason: 'r'.repeat(1024) }] }, true],
    ['1025-char host reason', 'hubToBrowser', { t: 'hosts', hosts: [{ ...hosts[0], status: 'down', reason: 'r'.repeat(1025) }] }, false],
    ['4096 discovered repos', 'daemonToClient', { t: 'reposDiscovered', req: 1, repos: discoveredRepos(4096) }, true],
    ['4097 discovered repos', 'daemonToClient', { t: 'reposDiscovered', req: 1, repos: discoveredRepos(4097) }, false],
    ['4097 discovered repos via hub', 'hubToBrowser', { t: 'reposDiscovered', req: 1, host: 0, repos: discoveredRepos(4097) }, false],
    ['4096 visible terminals', 'clientToDaemon', { t: 'setVisible', termIds: range(4096) }, true],
    ['4097 visible terminals', 'clientToDaemon', { t: 'setVisible', termIds: range(4097) }, false],
    ['64 hosts', 'hubToBrowser', { t: 'hosts', hosts: hostEntries(64) }, true],
    ['65 hosts', 'hubToBrowser', { t: 'hosts', hosts: hostEntries(65) }, false],
    ['256 repos per host', 'hubToBrowser', { t: 'hosts', hosts: [{ ...hosts[0], repos: paths(256) }] }, true],
    ['257 repos per host', 'hubToBrowser', { t: 'hosts', hosts: [{ ...hosts[0], repos: paths(257) }] }, false],
    ['64 presets', 'hubToBrowser', { t: 'presets', presets: presets(64) }, true],
    ['65 presets', 'hubToBrowser', { t: 'presets', presets: presets(65) }, false],
    ['empty name in presets', 'hubToBrowser', preset('', null), false],
    ['blank name in presets', 'hubToBrowser', preset('   ', null), false],
    ['whitespace-only name in presets', 'hubToBrowser', preset(' \t\n', null), false],
    ['name with one non-whitespace character in presets', 'hubToBrowser', preset('  a ', null), true],
    ['64-char name in presets', 'hubToBrowser', preset('p'.repeat(64), null), true],
    ['65-char name in presets', 'hubToBrowser', preset('p'.repeat(65), null), false],
    ['null command in presets', 'hubToBrowser', preset('p', null), true],
    ['empty command in presets', 'hubToBrowser', preset('p', ''), false],
    ['1-char command in presets', 'hubToBrowser', preset('p', 'c'), true],
    ['4096-char command in presets', 'hubToBrowser', preset('p', 'c'.repeat(4096)), true],
    ['4097-char command in presets', 'hubToBrowser', preset('p', 'c'.repeat(4097)), false],
  ];

  it.each(cases)('%s in %s', (_name, dir, value, ok) => {
    expect(decodes(dir, value)).toBe(ok);
  });

  it('decodes home-relative discovery roots unchanged', () => {
    expect(decodeMessage('clientToDaemon', raw({ t: 'discoverRepos', req: 1, roots: ['~', '~/GitHub'], depth: 3 }))).toEqual({
      t: 'discoverRepos',
      req: 1,
      roots: ['~', '~/GitHub'],
      depth: 3,
    });
  });

  it('rejects a relative watchRepo path', () => {
    expectRejected('clientToDaemon', raw({ t: 'watchRepo', req: 1, repo: 'repo/a' }));
  });

  it('rejects 1025 worktrees', () => {
    const wts = paths(1025).map((path) => ({ ...featWorktree, path }));
    expectRejected('daemonToClient', raw({ t: 'worktreesChanged', repo: REPO, worktrees: wts }));
  });

  it('accepts the not-a-repo error code', () => {
    expect(decodes('daemonToClient', { t: 'error', req: 1, code: 'not-a-repo', message: 'x' })).toBe(true);
  });

  it('rejects an unknown error code', () => {
    expectRejected('daemonToClient', raw({ t: 'error', req: 1, code: 'oops', message: 'x' }));
  });

  it('accepts the host-unavailable error code from the hub', () => {
    expect(decodes('hubToBrowser', { t: 'error', req: 1, host: 0, code: 'host-unavailable', message: 'x' })).toBe(true);
  });

  it.each([
    ['without force', 'clientToDaemon', { t: 'removeWorktree', req: 1, worktree: WT }],
    ['for a relative path', 'clientToDaemon', { t: 'removeWorktree', req: 1, worktree: 'wt', force: false }],
    ['from the daemon', 'daemonToClient', { t: 'removeWorktree', req: 1, worktree: WT, force: false }],
    ['with negative commits', 'daemonToClient', { ...RISK, ahead: -1 }],
    ['with fractional changes', 'daemonToClient', { ...RISK, changes: 0.5 }],
    ['with terminal id 0', 'daemonToClient', { ...RISK, running: [0] }],
    ['without req', 'daemonToClient', { ...RISK, req: undefined }],
    ['without fetchFailed', 'daemonToClient', { ...RISK, fetchFailed: undefined }],
    ['without bases', 'daemonToClient', { ...RISK, bases: undefined }],
    [
      'carrying local and remote instead of bases',
      'daemonToClient',
      { ...RISK, bases: undefined, local: 'main', remote: 'origin/main', fetchFailed: null },
    ],
    ['carrying local and remote beside bases', 'daemonToClient', { ...RISK, local: 'main', remote: 'origin/main' }],
    ['carrying base instead of bases', 'daemonToClient', { ...RISK, bases: undefined, base: 'origin/main' }],
    ['with fetchFailed null', 'daemonToClient', { ...RISK, fetchFailed: null }],
    ['with fetchFailed a single object', 'daemonToClient', { ...RISK, fetchFailed: FETCH_FAILED }],
    ['with an extra fetchFailed field', 'daemonToClient', { ...RISK, fetchFailed: [{ ...FETCH_FAILED, code: 128 }] }],
    ['with fetchFailed without a reason', 'daemonToClient', { ...RISK, fetchFailed: [{ ref: 'origin/main' }] }],
    ['with fetchFailed without a ref', 'daemonToClient', { ...RISK, fetchFailed: [{ reason: 'r' }] }],
    ['with a null base', 'daemonToClient', { ...RISK, bases: [null] }],
  ] as const)('rejects a worktree removal message %s', (_name, dir, message) => {
    expectRejected(dir, raw(message));
  });

  it('carries worktree removal through the browser envelopes', () => {
    expect(decodes('browserToHub', { t: 'host', host: 0, m: { t: 'removeWorktree', req: 1, worktree: WT, force: true } })).toBe(true);
    expect(decodes('hubToBrowser', { t: 'host', host: 0, m: { ...RISK, fetchFailed: [FETCH_FAILED] } })).toBe(true);
  });

  it('round-trips four bases in worktreeAtRisk', () => {
    const risk: Risk = { ...RISK, bases: FOUR_BASES, ahead: 3 };
    expect(decodeMessage('daemonToClient', encodeMessage('daemonToClient', risk))).toEqual(risk);
  });

  it('round-trips two failed fetches in worktreeAtRisk', () => {
    const risk: Risk = { ...RISK, bases: FOUR_BASES, fetchFailed: [BASE_FETCH_FAILED, FETCH_FAILED] };
    expect(decodeMessage('daemonToClient', encodeMessage('daemonToClient', risk))).toEqual(risk);
  });

  /** Whether `risk` both encodes and decodes; throws when only one of them accepts it. */
  const riskValid = (risk: MessageOf<'daemonToClient'>): boolean => {
    const decoded = decodes('daemonToClient', risk);
    let encoded = true;
    try {
      encodeMessage('daemonToClient', risk);
    } catch (error) {
      expect(error).toBeInstanceOf(ProtocolError);
      encoded = false;
    }
    expect(encoded).toBe(decoded);
    return decoded;
  };

  const riskCases: [string, Risk, boolean][] = [
    ['ahead null with one base', { ...RISK, ahead: null, bases: ['main'] }, false],
    ['ahead 0 without a base', { ...RISK, ahead: 0, bases: [] }, false],
    ['ahead null without a base', { ...RISK, ahead: null, bases: [] }, true],
    ['one base', { ...RISK, bases: ['origin/main'] }, true],
    ['four bases', { ...RISK, bases: FOUR_BASES }, true],
    ['five bases', { ...RISK, bases: [...FOUR_BASES, 'master'] }, false],
    ['an empty base', { ...RISK, bases: ['main', ''] }, false],
    ['4096-char base', { ...RISK, bases: ['b'.repeat(4096)] }, true],
    ['4097-char base', { ...RISK, bases: ['b'.repeat(4097)] }, false],
    ['a duplicate base', { ...RISK, bases: ['main', 'origin/main', 'main'] }, false],
    ['two failed fetches', { ...RISK, bases: FOUR_BASES, fetchFailed: [BASE_FETCH_FAILED, FETCH_FAILED] }, true],
    ['three failed fetches', { ...RISK, fetchFailed: [BASE_FETCH_FAILED, FETCH_FAILED, { ref: 'origin/x', reason: 'r' }] }, false],
    ['two failed fetches of one ref', { ...RISK, fetchFailed: [FETCH_FAILED, { ...FETCH_FAILED, reason: 'r' }] }, false],
    ['a failed ref not among the bases', { ...RISK, bases: ['main'], fetchFailed: [FETCH_FAILED] }, true],
    ['a failed fetch without bases', { ...RISK, bases: [], ahead: null, fetchFailed: [FETCH_FAILED] }, true],
    ['an empty fetchFailed.ref', { ...RISK, fetchFailed: [{ ...FETCH_FAILED, ref: '' }] }, false],
    ['4096-char fetchFailed.ref', { ...RISK, fetchFailed: [{ ...FETCH_FAILED, ref: 'f'.repeat(4096) }] }, true],
    ['4097-char fetchFailed.ref', { ...RISK, fetchFailed: [{ ...FETCH_FAILED, ref: 'f'.repeat(4097) }] }, false],
    ['an empty fetchFailed.reason', { ...RISK, fetchFailed: [{ ...FETCH_FAILED, reason: '' }] }, true],
    ['1024-char fetchFailed.reason', { ...RISK, fetchFailed: [{ ...FETCH_FAILED, reason: 'r'.repeat(1024) }] }, true],
    ['1025-char fetchFailed.reason', { ...RISK, fetchFailed: [{ ...FETCH_FAILED, reason: 'r'.repeat(1025) }] }, false],
  ];

  it.each(riskCases)('worktreeAtRisk with %s', (_name, risk, ok) => {
    expect(riskValid(risk)).toBe(ok);
  });

  it.each(['fetchFailed', 'bases'])('refuses to encode a worktreeAtRisk without %s', (field) => {
    const risk = Object.fromEntries(Object.entries(RISK).filter(([key]) => key !== field));
    // @ts-expect-error -- the field is deliberately missing
    expect(() => encodeMessage('daemonToClient', risk)).toThrow(ProtocolError);
  });

  it('rejects a blank preset name', () => {
    expectRejected('hubToBrowser', raw({ t: 'presets', presets: [{ name: '   ', command: null }] }));
  });

  it('rejects an empty preset command', () => {
    expectRejected('hubToBrowser', raw({ t: 'presets', presets: [{ name: 'p', command: '' }] }));
  });

  it.each([
    ['a blank name', { t: 'addPreset', req: 1, preset: { name: '  ', command: null } }],
    ['an empty command', { t: 'addPreset', req: 1, preset: { name: 'p', command: '' } }],
    ['an extra preset field', { t: 'addPreset', req: 1, preset: { name: 'p', command: null, x: 1 } }],
    ['a missing preset', { t: 'addPreset', req: 1 }],
    ['an empty name to remove', { t: 'removePreset', req: 1, name: '' }],
    ['a 65-char name to remove', { t: 'removePreset', req: 1, name: 'p'.repeat(65) }],
    ['a negative position', { t: 'movePreset', req: 1, name: 'p', to: -1 }],
    ['a position past the last preset', { t: 'movePreset', req: 1, name: 'p', to: 64 }],
    ['a fractional position', { t: 'movePreset', req: 1, name: 'p', to: 0.5 }],
    ['a blank name to move', { t: 'movePreset', req: 1, name: ' ', to: 0 }],
  ])('rejects a preset edit with %s', (_name, message) => {
    expectRejected('browserToHub', raw(message));
  });

  it('accepts preset edits only from the browser', () => {
    expectRejected('hubToBrowser', raw({ t: 'removePreset', req: 1, name: 'p' }));
    expectRejected('clientToDaemon', raw({ t: 'addPreset', req: 1, preset: { name: 'p', command: null } }));
  });
});

describe('exported preset schema', () => {
  const cases: readonly (readonly [string, unknown, boolean])[] = [
    ['a plain preset', { name: 'shell', command: null }, true],
    ['a command preset', { name: 'claude', command: 'claude' }, true],
    ['a blank name', { name: '   ', command: null }, false],
    ['an empty name', { name: '', command: null }, false],
    ['a 65-char name', { name: 'p'.repeat(65), command: null }, false],
    ['an empty command', { name: 'p', command: '' }, false],
    ['a 4096-char command', { name: 'p', command: 'c'.repeat(4096) }, true],
    ['a 4097-char command', { name: 'p', command: 'c'.repeat(4097) }, false],
    ['a missing command', { name: 'p' }, false],
    ['an extra field', { name: 'p', command: null, cwd: '/' }, false],
  ];

  it.each(cases)('agrees with the presets message on %s', (_name, value, ok) => {
    expect(presetSchema.safeParse(value).success).toBe(ok);
    expect(decodes('hubToBrowser', { t: 'presets', presets: [value] })).toBe(ok);
  });

  it('parses to a Preset', () => {
    const parsed: Preset = presetSchema.parse({ name: 'claude', command: 'claude' });
    expect(parsed).toEqual({ name: 'claude', command: 'claude' });
  });
});

describe('host entries and tokens', () => {
  const entry = hosts[0];
  const withEntry = (fields: Record<string, unknown>): unknown => ({ t: 'hosts', hosts: [{ ...entry, ...fields }] });

  it('rejects a host entry without instance', () => {
    const withoutInstance = Object.fromEntries(Object.entries(entry ?? {}).filter(([key]) => key !== 'instance'));
    expectRejected('hubToBrowser', raw({ t: 'hosts', hosts: [withoutInstance] }));
  });

  it('rejects a host entry without reason', () => {
    const withoutReason = Object.fromEntries(Object.entries(entry ?? {}).filter(([key]) => key !== 'reason'));
    expectRejected('hubToBrowser', raw({ t: 'hosts', hosts: [withoutReason] }));
  });

  it('decodes an outdated host entry carrying its instance', () => {
    const outdated = { ...entry, status: 'outdated', daemonVersion: '0.0.9', instance: 'old_D' };
    expect(decodeMessage('hubToBrowser', raw({ t: 'hosts', hosts: [outdated] }))).toEqual({ t: 'hosts', hosts: [outdated] });
  });

  it.each([
    ['a null reason', null, true],
    ['an SSH error line', 'ssh: Could not resolve hostname box: Name or service not known', true],
    ['a 1024-char reason', 'r'.repeat(1024), true],
    ['a 1025-char reason', 'r'.repeat(1025), false],
    ['a numeric reason', 255, false],
  ])('decodes a host entry with %s', (_name, reason, ok) => {
    expect(decodes('hubToBrowser', withEntry({ status: 'down', reason }))).toBe(ok);
  });

  it.each([
    ['a null instance', null, true],
    ['a daemon instance', 'A-_9'.repeat(16), true],
    ['an instance with a space', 'a b', false],
    ['an empty instance', '', false],
    ['a 65-char instance', 'a'.repeat(65), false],
  ])('decodes a host entry with %s: %s', (_name, instance, ok) => {
    expect(decodes('hubToBrowser', withEntry({ instance }))).toBe(ok);
  });

  describe('login', () => {
    const LOGIN = 'https://login.tailscale.com/a/abc123';
    const needsLogin = (login: unknown): unknown => withEntry({ status: 'needs-login', login });

    it('decodes a needs-login host entry carrying its login URL', () => {
      const entry = { ...hosts[0], status: 'needs-login', daemonVersion: null, instance: null, login: LOGIN };
      expect(decodeMessage('hubToBrowser', raw({ t: 'hosts', hosts: [entry] }))).toEqual({ t: 'hosts', hosts: [entry] });
    });

    it('accepts a login URL of 1024 characters', () => {
      expect(decodes('hubToBrowser', needsLogin(LOGIN + 'x'.repeat(1024 - LOGIN.length)))).toBe(true);
    });

    it.each([
      ['plain http', 'http://login.tailscale.com/a/x'],
      ['a lookalike host', 'https://login.tailscale.com.evil/a/x'],
      ['another host', 'https://example.com/a/x'],
      ['a javascript: URL', 'javascript:alert(1)'],
      ['1025 characters', LOGIN + 'x'.repeat(1025 - LOGIN.length)],
      ['no path', 'https://login.tailscale.com'],
      ['a number', 1],
    ])('rejects a login URL that is %s', (_name, login) => {
      expect(decodes('hubToBrowser', needsLogin(login))).toBe(false);
    });

    it('rejects a needs-login host entry with a null login', () => {
      expect(decodes('hubToBrowser', needsLogin(null))).toBe(false);
    });

    it.each(['connecting', 'connected', 'reconnecting', 'down', 'outdated'])('rejects a %s host entry with a login', (status) => {
      expect(decodes('hubToBrowser', withEntry({ status, login: LOGIN }))).toBe(false);
      expect(decodes('hubToBrowser', withEntry({ status, login: null }))).toBe(true);
    });

    it('rejects a host entry without login', () => {
      const withoutLogin = Object.fromEntries(Object.entries(entry ?? {}).filter(([key]) => key !== 'login'));
      expectRejected('hubToBrowser', raw({ t: 'hosts', hosts: [withoutLogin] }));
    });
  });

  it('decodes a token message from the hub', () => {
    expect(decodeMessage('hubToBrowser', raw({ t: 'token', token: TOKEN }))).toEqual({ t: 'token', token: TOKEN });
  });

  it('rejects a token message decoded as a browser-to-hub message', () => {
    expectRejected('browserToHub', raw({ t: 'token', token: TOKEN }));
  });

  it.each([
    ['63 hex digits', 'a'.repeat(63)],
    ['65 hex digits', 'a'.repeat(65)],
    ['an uppercase digit', 'A' + 'a'.repeat(63)],
    ['a non-hex digit', 'g' + 'a'.repeat(63)],
    ['a number', 1],
  ])('rejects a token with %s', (_name, token) => {
    expectRejected('hubToBrowser', raw({ t: 'token', token }));
  });

  it('rejects a token message with an extra field', () => {
    expectRejected('hubToBrowser', raw({ t: 'token', token: TOKEN, code: TOKEN }));
  });
});

describe('hub code response', () => {
  it('round-trips through text and bytes', () => {
    const response = { code: TOKEN };
    const text = encodeCodeResponse(response);
    expect(JSON.parse(text)).toEqual(response);
    expect(decodeCodeResponse(text)).toEqual(response);
    expect(decodeCodeResponse(utf8(text))).toEqual(response);
  });

  it('rejects an extra token field', () => {
    const text = raw({ code: TOKEN, token: TOKEN });
    expect(() => decodeCodeResponse(text)).toThrow(ProtocolError);
  });

  it.each([
    ['a 63-digit code', { code: 'a'.repeat(63) }],
    ['an uppercase code', { code: 'A'.repeat(64) }],
    ['no code', {}],
    ['a t field', { t: 'code', code: TOKEN }],
    ['an array', [TOKEN]],
    ['null', null],
  ])('rejects %s', (_name, value) => {
    const text = raw(value);
    expect(() => decodeCodeResponse(text)).toThrow(ProtocolError);
  });

  it('rejects invalid JSON', () => {
    expect(() => decodeCodeResponse('{"code":')).toThrow(ProtocolError);
  });

  it('refuses to encode a malformed code', () => {
    expect(() => encodeCodeResponse({ code: 'xyz' })).toThrow(ProtocolError);
  });
});

describe('hub opening messages', () => {
  const LOGIN = 'https://login.tailscale.com/a/abc123';
  const opened = (url: unknown): unknown => ({ t: 'hubOpened', req: 1, url });
  const FRAGMENT = `code=${CODE}&host=box&home=7417&hubs=box`;

  it.each([
    ['openHub', { t: 'openHub', req: 1, host: 1 }],
    ['installHub', { t: 'installHub', req: 1, host: 1 }],
  ])('accepts %s only from the browser', (_name, message) => {
    expect(decodes('browserToHub', message)).toBe(true);
    expectRejected('hubToBrowser', raw(message));
    expectRejected('clientToDaemon', raw(message));
  });

  it.each([
    ['hubLogin', { t: 'hubLogin', req: 1, login: LOGIN }],
    ['hubOpened', { t: 'hubOpened', req: 1, url: OPENED_URL }],
  ])('accepts %s only from the hub', (_name, message) => {
    expect(decodes('hubToBrowser', message)).toBe(true);
    expectRejected('browserToHub', raw(message));
    expectRejected('daemonToClient', raw(message));
  });

  it.each([
    ['a host index above 65535', { t: 'openHub', req: 1, host: 65536 }],
    ['a negative host index', { t: 'installHub', req: 1, host: -1 }],
    ['no host', { t: 'openHub', req: 1 }],
    ['an extra field', { t: 'openHub', req: 1, host: 1, name: 'box' }],
  ])('rejects a hub request with %s', (_name, message) => {
    expectRejected('browserToHub', raw(message));
  });

  it('decodes a hubOpened URL to its value unchanged', () => {
    expect(decodeMessage('hubToBrowser', raw(opened(OPENED_URL)))).toEqual({ t: 'hubOpened', req: 1, url: OPENED_URL });
  });

  it.each([1024, 7418, 65535])('accepts a hubOpened URL on port %i', (port) => {
    expect(decodes('hubToBrowser', opened(`http://127.0.0.1:${String(port)}/#${FRAGMENT}`))).toBe(true);
  });

  it.each([
    ['a foreign host', `http://evil.example:7418/#${FRAGMENT}`],
    ['localhost', `http://localhost:7418/#${FRAGMENT}`],
    ['https', `https://127.0.0.1:7418/#${FRAGMENT}`],
    ['port 80', `http://127.0.0.1:80/#${FRAGMENT}`],
    ['port 1023', `http://127.0.0.1:1023/#${FRAGMENT}`],
    ['port 65536', `http://127.0.0.1:65536/#${FRAGMENT}`],
    ['a leading-zero port', `http://127.0.0.1:07418/#${FRAGMENT}`],
    ['no port', `http://127.0.0.1/#${FRAGMENT}`],
    ['a path other than /', `http://127.0.0.1:7418/x#${FRAGMENT}`],
    ['a query', `http://127.0.0.1:7418/?a=1#${FRAGMENT}`],
    ['credentials', `http://u@127.0.0.1:7418/#${FRAGMENT}`],
    ['no fragment', 'http://127.0.0.1:7418/'],
    ['a home fragment', `http://127.0.0.1:7418/#code=${CODE}&hub=box`],
    ['a malformed remote fragment', `http://127.0.0.1:7418/#code=${CODE}&host=box&home=7417&hubs=gpu`],
    ['a javascript: URL', 'javascript:alert(1)'],
    ['a number', 7418],
  ])('rejects a hubOpened URL with %s', (_name, url) => {
    expect(decodes('hubToBrowser', opened(url))).toBe(false);
  });

  it.each([
    ['a lookalike host', 'https://login.tailscale.com.evil/a/x'],
    ['plain http', 'http://login.tailscale.com/a/x'],
    ['a javascript: URL', 'javascript:alert(1)'],
    ['1025 characters', LOGIN + 'x'.repeat(1025 - LOGIN.length)],
    ['null', null],
  ])('rejects a hubLogin URL that is %s', (_name, login) => {
    expect(decodes('hubToBrowser', { t: 'hubLogin', req: 1, login })).toBe(false);
  });

  it('accepts a hubLogin URL of 1024 characters', () => {
    expect(decodes('hubToBrowser', { t: 'hubLogin', req: 1, login: LOGIN + 'x'.repeat(1024 - LOGIN.length) })).toBe(true);
  });

  it.each(['hub-outdated', 'hub-failed'])('accepts the hub error code %s from the hub only', (code) => {
    expect(decodes('hubToBrowser', { t: 'error', req: 1, host: 1, code, message: 'x' })).toBe(true);
    expect(decodes('hubToBrowser', { t: 'error', req: null, host: null, code, message: 'x' })).toBe(true);
    expectRejected('daemonToClient', raw({ t: 'error', req: 1, code, message: 'x' }));
    expectRejected('hubToBrowser', raw({ t: 'host', host: 1, m: { t: 'error', req: 1, code, message: 'x' } }));
  });

  it('still accepts every daemon error code from the hub', () => {
    for (const code of ['bad-message', 'unknown-host', 'busy', 'version-mismatch', 'host-unavailable', 'internal']) {
      expect(decodes('hubToBrowser', { t: 'error', req: 1, host: 0, code, message: 'x' })).toBe(true);
    }
  });

  it('rejects an unknown hub error code', () => {
    expectRejected('hubToBrowser', raw({ t: 'error', req: 1, host: 0, code: 'hub-gone', message: 'x' }));
  });
});

describe('editor messages', () => {
  const editor = (command: unknown): unknown => ({ t: 'editor', command });

  it('accepts editor only from the hub', () => {
    expect(decodes('hubToBrowser', editor('kate'))).toBe(true);
    expectRejected('browserToHub', raw(editor('kate')));
    expectRejected('daemonToClient', raw(editor('kate')));
  });

  it.each([
    ['openEditor', { t: 'openEditor', req: 1, host: 0, worktree: WT }],
    ['setEditor', { t: 'setEditor', req: 1, command: 'code {path}' }],
  ])('accepts %s only from the browser', (_name, message) => {
    expect(decodes('browserToHub', message)).toBe(true);
    expectRejected('hubToBrowser', raw(message));
    expectRejected('clientToDaemon', raw(message));
    expectRejected('browserToHub', raw({ t: 'host', host: 0, m: message }));
  });

  it('decodes a reset carrying a null command', () => {
    expect(decodeMessage('browserToHub', raw({ t: 'setEditor', req: 1, command: null }))).toEqual({
      t: 'setEditor',
      req: 1,
      command: null,
    });
  });

  it('decodes an editor command unchanged', () => {
    const command = `my-ed --title 'a b' "c \\"d\\"" e\\ f {path}`;
    expect(decodeMessage('hubToBrowser', raw(editor(command)))).toEqual({ t: 'editor', command });
  });

  it.each([
    ['a relative path', { t: 'openEditor', req: 1, host: 0, worktree: 'repo/a' }],
    ['a home-relative path', { t: 'openEditor', req: 1, host: 0, worktree: '~/a' }],
    ['a path with NUL', { t: 'openEditor', req: 1, host: 0, worktree: '/a\u0000b' }],
    ['no host', { t: 'openEditor', req: 1, worktree: WT }],
    ['no worktree', { t: 'openEditor', req: 1 }],
    ['no command', { t: 'setEditor', req: 1 }],
    ['an empty command', { t: 'setEditor', req: 1, command: '' }],
    ['an invalid command', { t: 'setEditor', req: 1, command: "code 'x" }],
  ])('rejects an editor request with %s', (_name, message) => {
    expectRejected('browserToHub', raw(message));
  });

  it.each([
    ['empty', ''],
    ['blank', '   '],
    ['an unclosed double quote', 'code "{path}'],
    ['a trailing backslash', 'code \\'],
    ['4097 characters', 'e'.repeat(4097)],
    ['null', null],
  ])('rejects an editor command that is %s', (_name, command) => {
    expect(decodes('hubToBrowser', editor(command))).toBe(false);
  });

  it('accepts an editor command of 4096 characters', () => {
    expect(decodes('hubToBrowser', editor('e'.repeat(4096)))).toBe(true);
  });

  it.each(['editor-missing', 'editor-failed'])('accepts the hub error code %s from the hub only', (code) => {
    expect(decodes('hubToBrowser', { t: 'error', req: 1, host: null, code, message: 'x' })).toBe(true);
    expectRejected('daemonToClient', raw({ t: 'error', req: 1, code, message: 'x' }));
    expectRejected('hubToBrowser', raw({ t: 'host', host: 0, m: { t: 'error', req: 1, code, message: 'x' } }));
  });
});

describe('memory limits', () => {
  const create = (memory: unknown): Record<string, unknown> => ({
    t: 'createTerm',
    req: 1,
    worktree: WT,
    preset: 'tests',
    command: null,
    cols: 80,
    rows: 24,
    memory,
  });
  const presets = (memory: unknown): unknown => ({ t: 'presets', presets: [{ name: 'tests', command: null, memory }] });

  it.each([
    ['limits', { max: '64M', swapMax: '0' }],
    ['no limits', {}],
  ])('round-trip in a createTerm carrying %s', (_name, memory) => {
    const message = create(memory);
    expect(decodeMessage('clientToDaemon', raw(message))).toEqual(message);
    expect(decodeMessage('browserToHub', raw({ t: 'host', host: 0, m: message }))).toEqual({ t: 'host', host: 0, m: message });
  });

  it.each([
    ['without memory', Object.fromEntries(Object.entries(create({})).filter(([key]) => key !== 'memory'))],
    ['with an unknown limit', create({ min: '1G' })],
    ['with null memory', create(null)],
  ])('reject a createTerm %s', (_name, message) => {
    expectRejected('clientToDaemon', raw(message));
  });

  it('round-trip in a preset', () => {
    const message = { t: 'presets', presets: [{ name: 'tests', command: 'pytest', memory: { high: '8G', max: '50%' } }] };
    expect(decodeMessage('hubToBrowser', raw(message))).toEqual(message);
  });

  it('are optional in a preset, which then has none', () => {
    const decoded = decodeMessage('hubToBrowser', raw({ t: 'presets', presets: [{ name: 'shell', command: null }] }));
    expect(decoded).toEqual({ t: 'presets', presets: [{ name: 'shell', command: null }] });
    if (decoded.t !== 'presets') throw new Error(`decoded ${decoded.t}`);
    expect('memory' in (decoded.presets[0] ?? {})).toBe(false);
  });

  it('travel in an added preset', () => {
    const message = { t: 'addPreset', req: 1, preset: { name: 'tests', command: 'pytest', memory: { max: '24G' } } };
    expect(decodeMessage('browserToHub', raw(message))).toEqual(message);
  });

  it('agree between the exported preset schema and the presets message', () => {
    for (const [memory, ok] of [
      [{ swapMax: '0' }, true],
      [{ max: 'lots' }, false],
      [{ min: '1G' }, false],
    ] as const) {
      expect(presetSchema.safeParse({ name: 'p', command: null, memory }).success).toBe(ok);
      expect(decodes('hubToBrowser', presets(memory))).toBe(ok);
    }
  });

  it.each([
    ['512M', 'high'],
    ['100%', 'max'],
    ['1%', 'max'],
    ['0', 'swapMax'],
    ['17179869184', 'max'],
    ['9'.repeat(16), 'max'],
    ['1K', 'high'],
    ['64M', 'swapMax'],
    ['2G', 'max'],
    ['1T', 'max'],
  ])('accept the size %s as %s', (size, key) => {
    expect(decodes('clientToDaemon', create({ [key]: size }))).toBe(true);
    expect(decodes('hubToBrowser', presets({ [key]: size }))).toBe(true);
  });

  it('accept every limit at once', () => {
    expect(decodes('clientToDaemon', create({ high: '512M', max: '100%', swapMax: '0' }))).toBe(true);
  });

  it.each([
    ['0', 'max'],
    ['0', 'high'],
    ['1.5G', 'max'],
    ['64m', 'max'],
    ['64MB', 'max'],
    ['101%', 'max'],
    ['0%', 'max'],
    ['064M', 'max'],
    ['1'.repeat(17), 'max'],
    ['', 'max'],
    [' 64M', 'max'],
    ['-1', 'swapMax'],
    ['00', 'swapMax'],
    ['50.5%', 'high'],
  ])('reject the size %j as %s', (size, key) => {
    expect(decodes('clientToDaemon', create({ [key]: size }))).toBe(false);
    expect(decodes('hubToBrowser', presets({ [key]: size }))).toBe(false);
  });

  it('reject a size that is a number', () => {
    expect(decodes('clientToDaemon', create({ max: 67108864 }))).toBe(false);
  });
});

describe('out-of-memory exits', () => {
  const exitedOf = (fields: Record<string, unknown>): unknown => ({ t: 'termExited', termId: 1, code: 137, signal: 'SIGKILL', ...fields });
  const entryWith = (exit: unknown): unknown => ({ t: 'termCreated', req: null, term: { ...liveTerminal, exit } });

  it('carries oom in termExited and in a terminal entry’s exit', () => {
    for (const oom of [true, false]) {
      expect(decodes('daemonToClient', exitedOf({ oom }))).toBe(true);
      expect(decodes('daemonToClient', entryWith({ code: 137, signal: 'SIGKILL', oom }))).toBe(true);
      expect(decodes('hubToBrowser', { t: 'host', host: 0, m: exitedOf({ oom }) })).toBe(true);
    }
  });

  it('rejects a termExited without oom', () => {
    expectRejected('daemonToClient', raw(exitedOf({})));
    expectRejected('hubToBrowser', raw({ t: 'host', host: 0, m: exitedOf({}) }));
  });

  it('rejects a terminal entry whose exit lacks oom', () => {
    expectRejected('daemonToClient', raw(entryWith({ code: 137, signal: 'SIGKILL' })));
    expectRejected(
      'daemonToClient',
      raw({
        t: 'repoState',
        repo: REPO,
        origin: null,
        worktrees: [],
        terminals: [{ ...liveTerminal, exit: { code: 1, signal: null } }],
        checked: [],
        layouts: [],
      }),
    );
  });

  it('rejects an oom that is not a boolean', () => {
    expectRejected('daemonToClient', raw(exitedOf({ oom: 'true' })));
    expectRejected('daemonToClient', raw(exitedOf({ oom: null })));
  });
});

describe('pull request status', () => {
  const prStatus = (prs: unknown[]): unknown => ({ t: 'prStatus', repo: REPO, prs });
  const withPr = (fields: Record<string, unknown>): unknown => prStatus([{ ...openPr, ...fields }]);
  const withoutField = (field: string): unknown => prStatus([Object.fromEntries(Object.entries(openPr).filter(([key]) => key !== field))]);

  /** Whether `message` both encodes and decodes; throws when only one of them accepts it. */
  const bothValid = (message: PrStatusMessage): boolean => {
    const decoded = decodes('daemonToClient', message);
    let encoded = true;
    try {
      encodeMessage('daemonToClient', message);
    } catch (error) {
      expect(error).toBeInstanceOf(ProtocolError);
      encoded = false;
    }
    expect(encoded).toBe(decoded);
    return decoded;
  };

  it('round-trips two entries and an empty list', () => {
    for (const message of [
      { t: 'prStatus', repo: REPO, prs: [openPr, mergedPr] },
      { t: 'prStatus', repo: REPO, prs: [] },
    ] satisfies PrStatusMessage[]) {
      expect(decodeMessage('daemonToClient', encodeMessage('daemonToClient', message))).toEqual(message);
    }
  });

  it('round-trips inside the browser host envelope', () => {
    const message: MessageOf<'hubToBrowser'> = { t: 'host', host: 3, m: { t: 'prStatus', repo: REPO, prs: [openPr] } };
    expect(decodeMessage('hubToBrowser', encodeMessage('hubToBrowser', message))).toEqual(message);
  });

  it('is sent only by a daemon', () => {
    expect(decodes('clientToDaemon', prStatus([openPr]))).toBe(false);
    expect(decodes('browserToHub', { t: 'host', host: 0, m: prStatus([openPr]) })).toBe(false);
  });

  const cases: readonly (readonly [string, unknown, boolean])[] = [
    ...['open', 'draft', 'merged', 'closed'].map((state) => [`state ${state}`, withPr({ state }), true] as const),
    ...['passing', 'failing', 'pending', 'none'].map((checks) => [`checks ${checks}`, withPr({ checks }), true] as const),
    ...['approved', 'changes-requested', 'review-required', null].map(
      (review) => [`review ${String(review)}`, withPr({ review }), true] as const,
    ),
    ['conflicts true', withPr({ conflicts: true }), true],
    ['state OPEN', withPr({ state: 'OPEN' }), false],
    ['checks success', withPr({ checks: 'success' }), false],
    ['review commented', withPr({ review: 'commented' }), false],
    ['number 0', withPr({ number: 0 }), false],
    ['number 1', withPr({ number: 1 }), true],
    ['number 2^32-1', withPr({ number: 4294967295 }), true],
    ['number 2^32', withPr({ number: 4294967296 }), false],
    ['fractional number', withPr({ number: 1.5 }), false],
    ['conflicts as a string', withPr({ conflicts: 'false' }), false],
    ...['branch', 'number', 'url', 'state', 'checks', 'conflicts', 'review'].map(
      (field) => [`without ${field}`, withoutField(field), false] as const,
    ),
    ['an extra field', withPr({ title: 'Fix it' }), false],
    ['http url', withPr({ url: 'http://github.com/acme/app/pull/1' }), false],
    ['javascript url', withPr({ url: 'javascript:alert(1)' }), false],
    ['relative url', withPr({ url: '/acme/app/pull/1' }), false],
    ['2048-char https url', withPr({ url: 'https://github.com/' + 'a'.repeat(2048 - 'https://github.com/'.length) }), true],
    ['2049-char https url', withPr({ url: 'https://github.com/' + 'a'.repeat(2049 - 'https://github.com/'.length) }), false],
    ['relative repo', { t: 'prStatus', repo: 'repo', prs: [] }, false],
    ['without prs', { t: 'prStatus', repo: REPO }, false],
  ];

  it.each(cases)('decodes %s: %s', (_name, value, ok) => {
    expect(decodes('daemonToClient', value)).toBe(ok);
  });

  const message = (prs: PrStatus[]): PrStatusMessage => ({ t: 'prStatus', repo: REPO, prs });
  const named = (n: number): PrStatus[] => range(n).map((i) => ({ ...openPr, branch: `b${String(i)}`, number: i }));

  const bounded: readonly (readonly [string, PrStatusMessage, boolean])[] = [
    ['an empty branch', message([{ ...openPr, branch: '' }]), false],
    ['a 4096-char branch', message([{ ...openPr, branch: 'b'.repeat(4096) }]), true],
    ['a 4097-char branch', message([{ ...openPr, branch: 'b'.repeat(4097) }]), false],
    ['two entries of one branch', message([openPr, { ...mergedPr, branch: openPr.branch }]), false],
    ['1024 entries', message(named(1024)), true],
    ['1025 entries', message(named(1025)), false],
  ];

  it.each(bounded)('encodes and decodes %s alike: %s', (_name, value, ok) => {
    expect(bothValid(value)).toBe(ok);
  });
});

/** Whether `message` both encodes and decodes in `dir`; throws when only one of them accepts it. */
const validAlike = <D extends Direction>(dir: D, message: MessageOf<D>): boolean => {
  const decoded = decodes(dir, message);
  let encoded = true;
  try {
    encodeMessage(dir, message);
  } catch (error) {
    expect(error).toBeInstanceOf(ProtocolError);
    encoded = false;
  }
  expect(encoded).toBe(decoded);
  return decoded;
};

const without = (value: Record<string, unknown>, field: string): Record<string, unknown> =>
  Object.fromEntries(Object.entries(value).filter(([key]) => key !== field));

describe('repo origins', () => {
  type RepoState = Extract<MessageOf<'daemonToClient'>, { t: 'repoState' }>;
  const STATE: RepoState = { t: 'repoState', repo: REPO, origin: ORIGIN, worktrees: [], terminals: [], checked: [], layouts: [] };
  const state = (origin: unknown): Record<string, unknown> => ({ ...STATE, origin });
  const discovered = (origin: unknown): unknown => ({ t: 'reposDiscovered', req: 1, repos: [{ path: '/r/a', origin }] });

  it.each([ORIGIN, null])('round-trip in a repoState carrying origin %s', (origin) => {
    const message: RepoState = { ...STATE, origin };
    expect(decodeMessage('daemonToClient', encodeMessage('daemonToClient', message))).toEqual(message);
    const enveloped: MessageOf<'hubToBrowser'> = { t: 'host', host: 1, m: message };
    expect(decodeMessage('hubToBrowser', encodeMessage('hubToBrowser', enveloped))).toEqual(enveloped);
  });

  it('are required in a repoState', () => {
    expect(decodes('daemonToClient', STATE)).toBe(true);
    expectRejected('daemonToClient', raw(without(STATE, 'origin')));
    expectRejected('hubToBrowser', raw({ t: 'host', host: 0, m: without(STATE, 'origin') }));
  });

  it.each([
    ['a host and path', 'github.com/acme/app'],
    ['a kept port and path case', 'gitlab.example.com:2222/Group/Sub/Proj'],
    ['a bracketed IPv6 host', '[2001:db8::1]:2222/acme/app'],
    ['non-ASCII letters', 'git.example.com/ü/репо'],
    ['one character', 'x'],
    ['4096 characters', 'o'.repeat(4096)],
  ])('accept an origin with %s', (_name, origin) => {
    expect(decodes('daemonToClient', state(origin))).toBe(true);
    expect(decodes('daemonToClient', discovered(origin))).toBe(true);
  });

  it.each([
    ['empty', ''],
    ['holding a space', 'github.com/acme app'],
    ['holding a newline', 'github.com/acme/app\n'],
    ['holding a tab', 'github.com/\tacme/app'],
    ['holding a no-break space', 'github.com/acme app'],
    ['holding NUL', 'github.com/acme\u0000/app'],
    ['holding DEL', 'github.com/acme\u007f/app'],
    ['holding a C1 control', 'github.com/acme\u0085/app'],
    ['4097 characters long', 'o'.repeat(4097)],
    ['a number', 1],
  ])('reject an origin that is %s where a normalized one decodes', (_name, origin) => {
    expect(decodes('daemonToClient', state(ORIGIN))).toBe(true);
    expect(decodes('daemonToClient', state(origin))).toBe(false);
    expect(decodes('daemonToClient', discovered(ORIGIN))).toBe(true);
    expect(decodes('daemonToClient', discovered(origin))).toBe(false);
  });

  it.each([
    ['empty', ''],
    ['holding a space', 'a b'],
    ['4097 characters long', 'o'.repeat(4097)],
  ])('are refused by the encoder when %s', (_name, origin) => {
    expect(validAlike('daemonToClient', STATE)).toBe(true);
    expect(validAlike('daemonToClient', { ...STATE, origin })).toBe(false);
  });

  it('are sent only by a daemon', () => {
    expect(decodes('daemonToClient', STATE)).toBe(true);
    expectRejected('clientToDaemon', raw(STATE));
    expectRejected('browserToHub', raw({ t: 'host', host: 0, m: STATE }));
  });
});

describe('discovered repos', () => {
  type Discovered = Extract<MessageOf<'daemonToClient'>, { t: 'reposDiscovered' }>;
  type HubDiscovered = Extract<MessageOf<'hubToBrowser'>, { t: 'reposDiscovered' }>;
  type Repo = Discovered['repos'][number];
  const REPOS: Repo[] = [
    { path: '/r/a', origin: 'github.com/acme/a' },
    { path: '/r/b', origin: null },
  ];
  const entries = (n: number): Repo[] => paths(n).map((path) => ({ path, origin: null }));
  const daemon = (repos: unknown): Record<string, unknown> => ({ t: 'reposDiscovered', req: 1, repos });
  const hub = (repos: unknown): Record<string, unknown> => ({ t: 'reposDiscovered', req: 1, host: 0, repos });

  it('round-trip with their origins from a daemon and through the hub', () => {
    const message: Discovered = { t: 'reposDiscovered', req: 1, repos: REPOS };
    expect(decodeMessage('daemonToClient', encodeMessage('daemonToClient', message))).toEqual(message);
    const relayed: HubDiscovered = { t: 'reposDiscovered', req: 1, host: 2, repos: REPOS };
    expect(decodeMessage('hubToBrowser', encodeMessage('hubToBrowser', relayed))).toEqual(relayed);
  });

  it.each([
    ['none', []],
    ['one origin shared by two paths', [REPOS[0], { path: '/r/c', origin: 'github.com/acme/a' }]],
    ['4096 entries', entries(4096)],
  ])('decode with %s', (_name, repos) => {
    expect(decodes('daemonToClient', daemon(repos))).toBe(true);
    expect(decodes('hubToBrowser', hub(repos))).toBe(true);
  });

  it.each([
    ['bare paths', ['/r/a']],
    ['a path listed twice', [REPOS[0], { path: '/r/a', origin: null }]],
    ['an entry listed twice', [REPOS[1], REPOS[1]]],
    ['a relative path', [{ path: 'r/a', origin: null }]],
    ['a home-relative path', [{ path: '~/a', origin: null }]],
    ['an entry without origin', [{ path: '/r/a' }]],
    ['an entry without path', [{ origin: ORIGIN }]],
    ['an extra entry field', [{ path: '/r/a', origin: null, name: 'a' }]],
    ['4097 entries', entries(4097)],
  ])('reject %s where origin entries decode', (_name, repos) => {
    expect(decodes('daemonToClient', daemon(REPOS))).toBe(true);
    expect(decodes('daemonToClient', daemon(repos))).toBe(false);
    expect(decodes('hubToBrowser', hub(REPOS))).toBe(true);
    expect(decodes('hubToBrowser', hub(repos))).toBe(false);
  });

  it('refuse to encode a path listed twice', () => {
    const twice: Discovered = { t: 'reposDiscovered', req: 1, repos: [...REPOS, { path: '/r/a', origin: null }] };
    expect(validAlike('daemonToClient', { t: 'reposDiscovered', req: 1, repos: REPOS })).toBe(true);
    expect(validAlike('daemonToClient', twice)).toBe(false);
    expect(validAlike('hubToBrowser', { ...twice, host: 0 })).toBe(false);
  });
});

describe('group removal', () => {
  type RemoveRepos = Extract<MessageOf<'browserToHub'>, { t: 'removeRepos' }>;
  type Member = RemoveRepos['members'][number];
  const MEMBERS: Member[] = [
    { host: 0, repo: '/r/app' },
    { host: 1, repo: '/srv/app' },
  ];
  const REMOVE: RemoveRepos = { t: 'removeRepos', req: 1, members: MEMBERS };
  const remove = (members: unknown): Record<string, unknown> => ({ t: 'removeRepos', req: 1, members });
  const members = (n: number): Member[] => paths(n).map((repo) => ({ host: 0, repo }));

  it('round-trips distinct members', () => {
    expect(decodeMessage('browserToHub', encodeMessage('browserToHub', REMOVE))).toEqual(REMOVE);
  });

  it.each([
    ['one path on two hosts', [MEMBERS[0], { host: 1, repo: '/r/app' }]],
    ['two repos on one host', [MEMBERS[0], { host: 0, repo: '/r/other' }]],
    ['one member', [MEMBERS[1]]],
    ['1024 members', members(1024)],
  ])('accepts %s', (_name, value) => {
    expect(decodes('browserToHub', remove(value))).toBe(true);
  });

  it.each([
    ['no members', []],
    ['a member listed twice', [MEMBERS[0], { host: 0, repo: '/r/app' }]],
    ['1025 members', members(1025)],
    ['a relative repo', [{ host: 0, repo: 'r/app' }]],
    ['a home-relative repo', [{ host: 0, repo: '~/app' }]],
    ['a host index above 65535', [{ host: 65536, repo: '/r/app' }]],
    ['a negative host index', [{ host: -1, repo: '/r/app' }]],
    ['a member without host', [{ repo: '/r/app' }]],
    ['a member without repo', [{ host: 0 }]],
    ['an extra member field', [{ host: 0, repo: '/r/app', force: true }]],
    ['a single member object', { host: 0, repo: '/r/app' }],
    ['bare paths', ['/r/app']],
  ])('rejects %s where distinct members decode', (_name, value) => {
    expect(decodes('browserToHub', REMOVE)).toBe(true);
    expect(decodes('browserToHub', remove(value))).toBe(false);
  });

  it('rejects a removeRepos without members', () => {
    expect(decodes('browserToHub', REMOVE)).toBe(true);
    expectRejected('browserToHub', raw({ t: 'removeRepos', req: 1 }));
  });

  it('requires req bounded to 1..2^32-1', () => {
    expect(decodes('browserToHub', { ...REMOVE, req: 4294967295 })).toBe(true);
    for (const req of [undefined, 0, 4294967296, 1.5, null]) {
      expect(decodes('browserToHub', { ...REMOVE, req }), String(req)).toBe(false);
    }
  });

  it.each([
    ['no members', []],
    [
      'a member listed twice',
      [
        { host: 0, repo: '/r/app' },
        { host: 0, repo: '/r/app' },
      ],
    ],
    ['1025 members', members(1025)],
  ] satisfies [string, Member[]][])('refuses to encode %s', (_name, value) => {
    expect(validAlike('browserToHub', REMOVE)).toBe(true);
    expect(validAlike('browserToHub', { ...REMOVE, members: value })).toBe(false);
  });

  it('is accepted only from the browser', () => {
    expect(decodes('browserToHub', REMOVE)).toBe(true);
    expectRejected('hubToBrowser', raw(REMOVE));
    expectRejected('clientToDaemon', raw(REMOVE));
    expectRejected('daemonToClient', raw(REMOVE));
    expectRejected('browserToHub', raw({ t: 'host', host: 0, m: REMOVE }));
  });
});

describe('editor requests name their host', () => {
  type OpenEditor = Extract<MessageOf<'browserToHub'>, { t: 'openEditor' }>;
  const OPEN: OpenEditor = { t: 'openEditor', req: 1, host: 1, worktree: '/srv/app' };

  it('round-trips an openEditor with host 1', () => {
    expect(decodeMessage('browserToHub', encodeMessage('browserToHub', OPEN))).toEqual(OPEN);
  });

  it('accepts the local host and the last host index', () => {
    expect(decodes('browserToHub', { ...OPEN, host: 0 })).toBe(true);
    expect(decodes('browserToHub', { ...OPEN, host: 65535 })).toBe(true);
  });

  it.each([
    ['no host', without(OPEN, 'host')],
    ['a null host', { ...OPEN, host: null }],
    ['a host index above 65535', { ...OPEN, host: 65536 }],
    ['a negative host index', { ...OPEN, host: -1 }],
    ['a fractional host index', { ...OPEN, host: 0.5 }],
    ['a host name', { ...OPEN, host: 'devbox' }],
    ['a relative worktree', { ...OPEN, worktree: 'repo/a' }],
    ['a home-relative worktree', { ...OPEN, worktree: '~/a' }],
    ['no worktree', without(OPEN, 'worktree')],
    ['no req', without(OPEN, 'req')],
    ['an extra field', { ...OPEN, repo: '/srv' }],
  ])('rejects an openEditor with %s where one naming its host decodes', (_name, message) => {
    expect(decodes('browserToHub', OPEN)).toBe(true);
    expect(decodes('browserToHub', message)).toBe(false);
  });

  it('accepts an openEditor naming its host only from the browser', () => {
    expect(decodes('browserToHub', OPEN)).toBe(true);
    expectRejected('hubToBrowser', raw(OPEN));
    expectRejected('clientToDaemon', raw(OPEN));
    expectRejected('browserToHub', raw({ t: 'host', host: 1, m: OPEN }));
  });
});

describe('not-a-worktree error code', () => {
  it('decodes from the hub, with or without a host', () => {
    expect(decodes('hubToBrowser', { t: 'error', req: 1, host: 1, code: 'not-a-worktree', message: 'x' })).toBe(true);
    expect(decodes('hubToBrowser', { t: 'error', req: null, host: null, code: 'not-a-worktree', message: 'x' })).toBe(true);
  });

  it('is refused from a daemon where the hub sends it', () => {
    expect(decodes('hubToBrowser', { t: 'error', req: 1, host: 1, code: 'not-a-worktree', message: 'x' })).toBe(true);
    expectRejected('daemonToClient', raw({ t: 'error', req: 1, code: 'not-a-worktree', message: 'x' }));
    expectRejected('hubToBrowser', raw({ t: 'host', host: 1, m: { t: 'error', req: 1, code: 'not-a-worktree', message: 'x' } }));
  });
});

describe('change status', () => {
  const changeStatus = (changes: unknown[]): unknown => ({ t: 'changeStatus', repo: REPO, changes, openspec: true });
  const withChange = (fields: Record<string, unknown>): unknown => changeStatus([{ ...activeChange, ...fields }]);
  const archived = (fields: Record<string, unknown> = {}): unknown => withChange({ state: 'archived', tasks: null, ...fields });

  it('round-trips two entries and an empty list, with openspec true and false', () => {
    for (const message of [
      { t: 'changeStatus', repo: REPO, changes: [activeChange, unpushedChange], openspec: true },
      { t: 'changeStatus', repo: REPO, changes: [], openspec: false },
      { t: 'changeStatus', repo: REPO, changes: [], openspec: true },
    ] satisfies ChangeStatusMessage[]) {
      expect(decodeMessage('daemonToClient', encodeMessage('daemonToClient', message))).toEqual(message);
    }
  });

  it('round-trips inside the browser host envelope', () => {
    const message: MessageOf<'hubToBrowser'> = {
      t: 'host',
      host: 2,
      m: { t: 'changeStatus', repo: REPO, changes: [activeChange], openspec: true },
    };
    expect(decodeMessage('hubToBrowser', encodeMessage('hubToBrowser', message))).toEqual(message);
  });

  it('is sent only by a daemon', () => {
    expect(decodes('clientToDaemon', changeStatus([activeChange]))).toBe(false);
    expect(decodes('browserToHub', { t: 'host', host: 0, m: changeStatus([activeChange]) })).toBe(false);
  });

  const cases: readonly (readonly [string, unknown, boolean])[] = [
    ...['uncommitted', 'unpushed', 'archived', 'conflict'].map((state) => [`state ${state}`, archived({ state }), true] as const),
    ['state active with tasks', withChange({}), true],
    ['state done', archived({ state: 'done' }), false],
    ['state ACTIVE', withChange({ state: 'ACTIVE' }), false],
    ['id Dev-1', withChange({ id: 'Dev-1' }), false],
    ['id dev--1', withChange({ id: 'dev--1' }), false],
    ['id -dev-1', withChange({ id: '-dev-1' }), false],
    ['id dev-1-', withChange({ id: 'dev-1-' }), false],
    ['id dev_1', withChange({ id: 'dev_1' }), false],
    ['id egor/dev-1', withChange({ id: 'egor/dev-1' }), false],
    ['empty id', withChange({ id: '' }), false],
    ['id 7', withChange({ id: '7' }), true],
    ['255-char id', withChange({ id: 'a'.repeat(255) }), true],
    ['256-char id', withChange({ id: 'a'.repeat(256) }), false],
    ['relative worktree', withChange({ worktree: 'r/a' }), false],
    ['tasks 0/0', withChange({ tasks: { done: 0, total: 0 } }), true],
    ['tasks 2^32-1 of 2^32-1', withChange({ tasks: { done: 4294967295, total: 4294967295 } }), true],
    ['tasks total 2^32', withChange({ tasks: { done: 0, total: 4294967296 } }), false],
    ['negative done', withChange({ tasks: { done: -1, total: 2 } }), false],
    ['fractional total', withChange({ tasks: { done: 1, total: 2.5 } }), false],
    ['tasks without total', withChange({ tasks: { done: 1 } }), false],
    ['tasks with an extra field', withChange({ tasks: { done: 1, total: 2, open: 1 } }), false],
    ...['worktree', 'id', 'state', 'tasks'].map(
      (field) => [`without ${field}`, changeStatus([without(activeChange, field)]), false] as const,
    ),
    ['an extra field', withChange({ title: 'Foo' }), false],
    ['relative repo', { t: 'changeStatus', repo: 'repo', changes: [], openspec: false }, false],
    ['without changes', { t: 'changeStatus', repo: REPO, openspec: false }, false],
    ['without openspec', { t: 'changeStatus', repo: REPO, changes: [] }, false],
    ['openspec null', { t: 'changeStatus', repo: REPO, changes: [], openspec: null }, false],
    ['openspec "true"', { t: 'changeStatus', repo: REPO, changes: [], openspec: 'true' }, false],
    ['openspec 1', { t: 'changeStatus', repo: REPO, changes: [], openspec: 1 }, false],
  ];

  it.each(cases)('decodes %s: %s', (_name, value, ok) => {
    expect(decodes('daemonToClient', value)).toBe(ok);
  });

  const message = (changes: ChangeStatus[]): ChangeStatusMessage => ({ t: 'changeStatus', repo: REPO, changes, openspec: true });
  const many = (n: number): ChangeStatus[] => paths(n).map((worktree) => ({ ...unpushedChange, worktree }));

  const bounded: readonly (readonly [string, ChangeStatusMessage, boolean])[] = [
    ['active with tasks null', message([{ ...activeChange, tasks: null }]), false],
    ['archived with tasks 0/0', message([{ ...unpushedChange, state: 'archived', tasks: { done: 0, total: 0 } }]), false],
    ['tasks 3 of 2', message([{ ...activeChange, tasks: { done: 3, total: 2 } }]), false],
    ['tasks 2 of 2', message([{ ...activeChange, tasks: { done: 2, total: 2 } }]), true],
    ['two entries of one worktree', message([activeChange, { ...unpushedChange, worktree: activeChange.worktree }]), false],
    ['two worktrees with one id', message([activeChange, { ...unpushedChange, id: activeChange.id }]), true],
    ['1024 entries', message(many(1024)), true],
    ['1025 entries', message(many(1025)), false],
  ];

  it.each(bounded)('encodes and decodes %s alike: %s', (_name, value, ok) => {
    expect(validAlike('daemonToClient', value)).toBe(ok);
  });
});

describe('claude sessions', () => {
  type SessionsMessage = Extract<MessageOf<'daemonToClient'>, { t: 'claudeSessions' }>;
  type Session = SessionsMessage['sessions'][number];
  const sessions = (list: unknown[]): unknown => ({ t: 'claudeSessions', repo: REPO, sessions: list });
  const withSession = (fields: Record<string, unknown>): unknown => sessions([{ ...recentSession, ...fields }]);
  const message = (list: Session[]): SessionsMessage => ({ t: 'claudeSessions', repo: REPO, sessions: list });
  const many = (n: number): Session[] => paths(n).map((worktree) => ({ worktree, last: 0 }));

  it('round-trips two entries and an empty list', () => {
    for (const m of [message([recentSession, epochSession]), message([])]) {
      expect(decodeMessage('daemonToClient', encodeMessage('daemonToClient', m))).toEqual(m);
    }
  });

  it('round-trips inside the browser host envelope', () => {
    const m: MessageOf<'hubToBrowser'> = { t: 'host', host: 1, m: message([recentSession]) };
    expect(decodeMessage('hubToBrowser', encodeMessage('hubToBrowser', m))).toEqual(m);
  });

  it('is sent only by a daemon', () => {
    expect(decodes('clientToDaemon', sessions([recentSession]))).toBe(false);
    expect(decodes('browserToHub', { t: 'host', host: 0, m: sessions([recentSession]) })).toBe(false);
  });

  const cases: readonly (readonly [string, unknown, boolean])[] = [
    ['last 0', withSession({ last: 0 }), true],
    ['last a whole minute', withSession({ last: 1798369740000 }), true],
    ['last the greatest safe whole minute', withSession({ last: Number.MAX_SAFE_INTEGER - (Number.MAX_SAFE_INTEGER % 60000) }), true],
    ['last off the minute', withSession({ last: 1798369740001 }), false],
    ['last -60000', withSession({ last: -60000 }), false],
    ['last 1.5', withSession({ last: 1.5 }), false],
    ['last 2^53', withSession({ last: 2 ** 53 }), false],
    ['last a string', withSession({ last: '1798369740000' }), false],
    ['last null', withSession({ last: null }), false],
    ['relative worktree', withSession({ worktree: 'r/a' }), false],
    ['without last', sessions([without(recentSession, 'last')]), false],
    ['without worktree', sessions([without(recentSession, 'worktree')]), false],
    ['an extra field', withSession({ id: 's1' }), false],
    ['relative repo', { t: 'claudeSessions', repo: 'repo', sessions: [] }, false],
    ['without sessions', { t: 'claudeSessions', repo: REPO }, false],
    ['sessions null', { t: 'claudeSessions', repo: REPO, sessions: null }, false],
  ];

  it.each(cases)('decodes %s: %s', (_name, value, ok) => {
    expect(decodes('daemonToClient', value)).toBe(ok);
  });

  const bounded: readonly (readonly [string, SessionsMessage, boolean])[] = [
    ['off the minute', message([{ ...recentSession, last: 1798369740001 }]), false],
    ['negative', message([{ ...recentSession, last: -60000 }]), false],
    ['fractional', message([{ ...recentSession, last: 1.5 }]), false],
    ['2^53', message([{ ...recentSession, last: 2 ** 53 }]), false],
    ['two entries of one worktree', message([recentSession, { ...epochSession, worktree: recentSession.worktree }]), false],
    ['two worktrees at one time', message([recentSession, { ...epochSession, last: recentSession.last }]), true],
    ['1024 entries', message(many(1024)), true],
    ['1025 entries', message(many(1025)), false],
  ];

  it.each(bounded)('encodes and decodes %s alike: %s', (_name, value, ok) => {
    expect(validAlike('daemonToClient', value)).toBe(ok);
  });
});

describe('tab order messages', () => {
  type SetTabOrder = Extract<MessageOf<'browserToHub'>, { t: 'setTabOrder' }>;
  type TabOrder = Extract<MessageOf<'hubToBrowser'>, { t: 'tabOrder' }>;
  const ORDER = ['origin:github.com/acme/app', 'box:/srv/api'];
  const SET: SetTabOrder = { t: 'setTabOrder', req: 1, order: ORDER };
  const SENT: TabOrder = { t: 'tabOrder', order: ORDER };
  const keys = (n: number): string[] => range(n).map((i) => `origin:example.com/r${String(i)}`);
  const LONGEST = `${'h'.repeat(64)}:/${'p'.repeat(4095)}`;
  const NONE: string[] = [];

  it.each([
    ['setTabOrder', SET, 'browserToHub'],
    ['setTabOrder with an empty order', { ...SET, order: NONE }, 'browserToHub'],
    ['tabOrder', SENT, 'hubToBrowser'],
    ['tabOrder with an empty order', { ...SENT, order: NONE }, 'hubToBrowser'],
  ] as const)('round-trips a %s', (_name, message, dir) => {
    expect(decodeMessage(dir, encodeMessage(dir, message))).toEqual(message);
  });

  it.each([
    ['1024 keys', keys(1024)],
    ['a key of 4161 characters', [LONGEST]],
    ['keys naming no host or origin the protocol knows', ['nohost:/nowhere', 'x']],
  ])('accepts an order of %s in either message', (_name, order) => {
    expect(LONGEST).toHaveLength(4161);
    expect(decodes('browserToHub', { ...SET, order })).toBe(true);
    expect(decodes('hubToBrowser', { ...SENT, order })).toBe(true);
  });

  it.each([
    ['1025 keys', keys(1025)],
    ['a key listed twice', ['origin:github.com/acme/app', 'origin:github.com/acme/app']],
    ['an empty key', ['']],
    ['a key of 4162 characters', ['k'.repeat(4162)]],
    ['a key that is not a string', [1]],
    ['a null key', [null]],
    ['a single key', 'origin:github.com/acme/app'],
    ['null', null],
  ])('rejects an order of %s in either message where a valid order decodes', (_name, order) => {
    expect(decodes('browserToHub', SET)).toBe(true);
    expect(decodes('hubToBrowser', SENT)).toBe(true);
    expect(decodes('browserToHub', { ...SET, order })).toBe(false);
    expect(decodes('hubToBrowser', { ...SENT, order })).toBe(false);
  });

  it('rejects messages without an order or with an extra field', () => {
    expect(decodes('browserToHub', without(SET, 'order'))).toBe(false);
    expect(decodes('hubToBrowser', without(SENT, 'order'))).toBe(false);
    expect(decodes('browserToHub', { ...SET, to: 0 })).toBe(false);
    expect(decodes('hubToBrowser', { ...SENT, req: 1 })).toBe(false);
  });

  it.each([
    ['1025 keys', keys(1025)],
    ['a key listed twice', ['a:/x', 'a:/x']],
    ['an empty key', ['']],
    ['a key of 4162 characters', ['k'.repeat(4162)]],
  ] satisfies [string, string[]][])('refuses to encode an order of %s', (_name, order) => {
    expect(validAlike('browserToHub', SET)).toBe(true);
    expect(validAlike('hubToBrowser', SENT)).toBe(true);
    expect(validAlike('browserToHub', { ...SET, order })).toBe(false);
    expect(validAlike('hubToBrowser', { ...SENT, order })).toBe(false);
  });

  it('accepts setTabOrder only from the browser and tabOrder only from the hub', () => {
    expect(decodes('browserToHub', SET)).toBe(true);
    expect(decodes('hubToBrowser', SENT)).toBe(true);
    expectRejected('hubToBrowser', raw(SET));
    expectRejected('clientToDaemon', raw(SET));
    expectRejected('daemonToClient', raw(SET));
    expectRejected('browserToHub', raw({ t: 'host', host: 0, m: SET }));
    expectRejected('browserToHub', raw(SENT));
    expectRejected('clientToDaemon', raw(SENT));
    expectRejected('daemonToClient', raw(SENT));
    expectRejected('hubToBrowser', raw({ t: 'host', host: 0, m: SENT }));
  });
});
