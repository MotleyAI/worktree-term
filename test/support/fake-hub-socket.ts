import type { IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, type RawData, type WebSocket } from 'ws';
import {
  BROWSER_PROTOCOL_VERSION,
  decodeMessage,
  encodeMessage,
  type ClaudeSession,
  type HostEntry,
  type MessageOf,
  type Preset,
  type Terminal,
  type Worktree,
} from '../../src/protocol/index.js';

export type BrowserMessage = MessageOf<'browserToHub'>;
export type HubMessage = MessageOf<'hubToBrowser'>;
export type DaemonRequest = Extract<BrowserMessage, { t: 'host' }>['m'];
export type DaemonEvent = Extract<HubMessage, { t: 'host' }>['m'];
type RepoState = Extract<DaemonEvent, { t: 'repoState' }>;

export const TOKEN = 't'.repeat(64);

/** How the fake answers `watchRepo` for one repo. */
export interface RepoScript {
  /** The repo's state; omitted answers with `failure` instead. */
  state?: Omit<RepoState, 't' | 'repo'>;
  /** The daemon error `watchRepo` gets instead of a state. */
  failure?: { code: 'not-a-repo' | 'internal'; message: string };
  /** Saved sessions sent before `done`, or `delayMs` after it; omitted sends none. */
  sessions?: { list: ClaudeSession[]; delayMs?: number };
}

/** One upgrade request the fake received. */
export interface Upgrade {
  protocols: string[];
  origin: string | undefined;
  host: string | undefined;
  authorization: string | undefined;
}

/** One browser-link session the fake accepted. */
export class FakeSession {
  readonly received: BrowserMessage[] = [];
  closed = false;
  readonly done: Promise<void>;

  constructor(readonly socket: WebSocket) {
    this.done = new Promise((resolve) => {
      socket.once('close', () => {
        this.closed = true;
        resolve();
      });
    });
  }

  send(message: HubMessage): void {
    this.socket.send(encodeMessage('hubToBrowser', message));
  }

  sendHost(host: number, m: DaemonEvent): void {
    this.send({ t: 'host', host, m });
  }

  /** Daemon requests received, with their host. */
  requests(): { host: number; m: DaemonRequest }[] {
    return this.received.flatMap((message) => (message.t === 'host' ? [{ host: message.host, m: message.m }] : []));
  }
}

/** Answers a daemon request itself; returns false to leave it to the fake's default answer. */
export type Responder = (session: FakeSession, host: number, m: DaemonRequest) => boolean;

export interface FakeHubOptions {
  hosts: HostEntry[];
  presets?: Preset[];
  /** Scripts by `repoKey(host, repo)`. */
  repos?: Record<string, RepoScript>;
  /** The browser protocol the fake's hello names. */
  protocol?: number;
}

const textOf = (data: RawData): string => {
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  return Buffer.from(data instanceof ArrayBuffer ? new Uint8Array(data) : data).toString('utf8');
};

export const repoKey = (host: number, repo: string): string => `${String(host)}:${repo}`;

export const DEFAULT_PRESETS: Preset[] = [
  { name: 'shell', command: null },
  { name: 'claude', command: 'claude', memory: { high: '2G', max: '3G' } },
  { name: 'codex', command: 'codex' },
];

/** A hub's browser link on 127.0.0.1, scripted: hosts, presets and each repo's answers. */
export class FakeHubSocket {
  readonly sessions: FakeSession[] = [];
  /** Tried before the default answer for every daemon request. */
  respond: Responder = () => false;
  private nextTermId = 100;

  private constructor(
    private readonly server: WebSocketServer,
    readonly port: number,
    readonly options: FakeHubOptions,
    readonly upgrades: Upgrade[],
  ) {
    server.on('connection', (socket) => {
      this.accept(socket);
    });
  }

  static async start(options: FakeHubOptions): Promise<FakeHubSocket> {
    let port = 0;
    const upgrades: Upgrade[] = [];
    const server = new WebSocketServer({
      host: '127.0.0.1',
      port: 0,
      path: '/ws',
      perMessageDeflate: false,
      handleProtocols: (protocols) => (protocols.has('wtd') ? 'wtd' : false),
      verifyClient: ({ req }: { req: IncomingMessage }) => {
        const protocols = (req.headers['sec-websocket-protocol'] ?? '').split(',').map((p) => p.trim());
        const upgrade: Upgrade = {
          protocols,
          origin: req.headers.origin,
          host: req.headers.host,
          authorization: req.headers.authorization,
        };
        upgrades.push(upgrade);
        const own = `127.0.0.1:${String(port)}`;
        return (
          protocols.length === 2 &&
          protocols.includes('wtd') &&
          protocols.includes(`wtd.token.${TOKEN}`) &&
          upgrade.host === own &&
          upgrade.origin === `http://${own}`
        );
      },
    });
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const address: AddressInfo | string | null = server.address();
    if (address === null || typeof address === 'string') throw new Error('unexpected address');
    port = address.port;
    return new FakeHubSocket(server, port, options, upgrades);
  }

  /** The hub function the server is given: this fake's port and token. */
  readonly hub = (): Promise<{ port: number; token: string }> => Promise.resolve({ port: this.port, token: TOKEN });

  /** Sessions still open. */
  open(): FakeSession[] {
    return this.sessions.filter((s) => !s.closed);
  }

  /** Every daemon request of every session. */
  requests(): { host: number; m: DaemonRequest }[] {
    return this.sessions.flatMap((s) => s.requests());
  }

  async close(): Promise<void> {
    for (const client of this.server.clients) client.terminate();
    await new Promise<void>((resolve) => {
      this.server.close(() => {
        resolve();
      });
    });
  }

  private accept(socket: WebSocket): void {
    const session = new FakeSession(socket);
    this.sessions.push(session);
    let helloed = false;
    socket.on('message', (data, isBinary) => {
      if (isBinary) return;
      const message = decodeMessage('browserToHub', textOf(data));
      session.received.push(message);
      if (message.t === 'hello') {
        if (helloed) return;
        helloed = true;
        session.send({ t: 'presets', presets: this.options.presets ?? DEFAULT_PRESETS });
        session.send({ t: 'editor', command: 'code' });
        session.send({ t: 'tabOrder', order: [] });
        session.send({ t: 'hosts', hosts: this.options.hosts });
        return;
      }
      if (message.t === 'host' && !this.respond(session, message.host, message.m)) this.answer(session, message.host, message.m);
    });
    session.send({ t: 'hello', protocol: this.options.protocol ?? BROWSER_PROTOCOL_VERSION, version: '9.9.9-hub', instance: 'fake_hub' });
  }

  private answer(session: FakeSession, host: number, m: DaemonRequest): void {
    if (m.t === 'watchRepo') {
      const script = this.options.repos?.[repoKey(host, m.repo)];
      if (script?.state === undefined) {
        const failure = script?.failure ?? { code: 'not-a-repo', message: `${m.repo} is not a git repository` };
        session.sendHost(host, { t: 'error', req: m.req, ...failure });
        return;
      }
      session.sendHost(host, { t: 'repoState', repo: m.repo, ...script.state });
      const sessions = script.sessions;
      if (sessions !== undefined && sessions.delayMs === undefined)
        session.sendHost(host, { t: 'claudeSessions', repo: m.repo, sessions: sessions.list });
      session.sendHost(host, { t: 'done', req: m.req });
      if (sessions?.delayMs !== undefined) {
        setTimeout(() => {
          if (!session.closed) session.sendHost(host, { t: 'claudeSessions', repo: m.repo, sessions: sessions.list });
        }, sessions.delayMs);
      }
      return;
    }
    if (m.t === 'createTerm') {
      const term: Terminal = {
        termId: this.nextTermId++,
        worktree: m.worktree,
        preset: m.preset,
        cols: m.cols,
        rows: m.rows,
        exit: null,
        unseen: false,
        state: 'working',
      };
      session.sendHost(host, { t: 'termCreated', req: m.req, term });
      return;
    }
    if ('req' in m) session.sendHost(host, { t: 'done', req: m.req });
  }
}

/** A host entry; `connected` with an instance unless `status` says otherwise. */
export const hostEntry = (
  idx: number,
  name: string,
  repos: string[],
  status: HostEntry['status'] = 'connected',
  reason: string | null = null,
): HostEntry => ({
  idx,
  name,
  remote: idx > 0,
  status,
  reason,
  daemonVersion: status === 'connected' ? '0.1.0' : null,
  instance: status === 'connected' ? `daemon_${String(idx)}` : null,
  login: status === 'needs-login' ? 'https://login.tailscale.com/a/wtd1' : null,
  repos,
});

/** A worktree on `branch`; null makes it detached. */
export const worktree = (
  path: string,
  branch: string | null,
  flags: Partial<Pick<Worktree, 'main' | 'bare' | 'prunable' | 'locked'>> = {},
): Worktree => ({
  path,
  head: 'a'.repeat(40),
  branch,
  detached: branch === null,
  locked: flags.locked ?? false,
  prunable: flags.prunable ?? false,
  bare: flags.bare ?? false,
  main: flags.main ?? false,
});

/** A terminal in `worktree`; `exited` gives it an exit. */
export const terminal = (termId: number, worktreePath: string, preset: string, exited = false): Terminal => ({
  termId,
  worktree: worktreePath,
  preset,
  cols: 80,
  rows: 24,
  exit: exited ? { code: 0, signal: null, oom: false } : null,
  unseen: false,
  state: 'idle',
});

/** A repo state holding `worktrees`, with `checked` starred and `terminals`. */
export const repoState = (
  worktrees: Worktree[],
  { checked = [], terminals = [] }: { checked?: string[]; terminals?: Terminal[] } = {},
): Omit<RepoState, 't' | 'repo'> => ({ origin: null, worktrees, terminals, checked, layouts: [] });
