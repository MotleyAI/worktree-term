import type { ClaudeSession, HostEntry, MessageOf, Preset } from '../protocol/index.js';
import { errorText } from './errors.js';
import type { Found, Survey, Unread } from './pick.js';
import type { HubMessage, HubSession } from './session.js';

type DaemonEvent = Extract<MessageOf<'hubToBrowser'>, { t: 'host' }>['m'];
type RepoState = Extract<DaemonEvent, { t: 'repoState' }>;

/** Statuses a host does not leave within a call. */
const UNREACHABLE: ReadonlySet<HostEntry['status']> = new Set(['down', 'outdated', 'needs-login']);

export interface ReadOptions {
  /** How long the hosts may take to be read. */
  readMs: number;
  /** Whether to wait for each repo's saved Claude sessions. */
  sessions: boolean;
}

/** What one call read through the hub. */
export interface Reading {
  survey: Survey;
  presets: Preset[];
}

interface RepoRead {
  state: RepoState | null;
  sessions: ClaudeSession[] | null;
  /** The `watchRepo` was answered: done, or `failure`. */
  answered: boolean;
  failure: string | null;
}

type Repos = ReadonlyMap<string, RepoRead>;

const key = (host: number, repo: string): string => `${String(host)}\u0000${repo}`;

const statusCause = (host: HostEntry): string => (host.reason === null ? host.status : `${host.status}: ${host.reason}`);

/** Whether `read` is complete; saved sessions count only while `waiting` for them. */
const repoDone = (read: RepoRead | undefined, waiting: boolean): boolean =>
  read !== undefined && read.answered && (read.failure !== null || !waiting || read.sessions !== null);

const hostRead = (host: HostEntry, repos: Repos, waiting: boolean): boolean =>
  UNREACHABLE.has(host.status) ||
  (host.status === 'connected' && host.repos.every((repo) => repoDone(repos.get(key(host.idx, repo)), waiting)));

/** The worktrees `state` reports for `repo` of `host`. */
const worktreesOf = (host: HostEntry, repo: string, state: RepoState, sessions: ClaudeSession[] | null): Found[] =>
  state.worktrees.map((worktree) => ({
    hostIdx: host.idx,
    host: host.name,
    repo,
    worktree,
    starred: state.checked.includes(worktree.path),
    saved: sessions === null ? null : sessions.some((s) => s.worktree === worktree.path),
    terminals: state.terminals.filter((t) => t.worktree === worktree.path),
  }));

/** What was read of `listed`; after a timeout, a host not read is unread. */
const survey = (listed: readonly HostEntry[], repos: Repos, timeout: string | null): Survey => {
  const found: Found[] = [];
  const unread: Unread[] = [];
  for (const host of listed) {
    if (UNREACHABLE.has(host.status)) {
      unread.push({ host: host.name, repo: null, cause: statusCause(host) });
    } else if (timeout !== null && !hostRead(host, repos, false)) {
      unread.push({ host: host.name, repo: null, cause: `${timeout} while ${host.status}` });
    } else {
      for (const repo of host.repos) {
        const read = repos.get(key(host.idx, repo));
        if (read?.failure != null) unread.push({ host: host.name, repo, cause: read.failure });
        else if (read?.state != null) found.push(...worktreesOf(host, repo, read.state, read.sessions));
      }
    }
  }
  return { hosts: listed.map(({ idx, name }) => ({ idx, name })), found, unread };
};

/** Records a repo's state or saved sessions. */
const record = (repos: Repos, host: number, m: DaemonEvent): void => {
  if (m.t !== 'repoState' && m.t !== 'claudeSessions') return;
  const read = repos.get(key(host, m.repo));
  if (read === undefined) return;
  if (m.t === 'repoState') read.state = m;
  else read.sessions = m.sessions;
};

/** Watches every listed repo of every connected host and resolves once each host is read or unread. */
export const readHosts = (session: HubSession, { readMs, sessions: waiting }: ReadOptions): Promise<Reading> =>
  new Promise((resolve, reject) => {
    let hosts: HostEntry[] | null = null;
    let presets: Preset[] | null = null;
    const repos = new Map<string, RepoRead>();
    let settled = false;
    const timeout = `timed out after ${String(readMs)} ms`;

    const settle = (): boolean => {
      if (settled) return false;
      settled = true;
      clearTimeout(timer);
      return true;
    };

    const finish = (timedOut: boolean): void => {
      if (settled) return;
      if (hosts === null || presets === null) {
        if (timedOut && settle()) reject(new Error(`the hub listed no hosts: ${timeout}`));
        return;
      }
      if (!timedOut && !hosts.every((host) => hostRead(host, repos, waiting))) return;
      if (settle()) resolve({ survey: survey(hosts, repos, timedOut ? timeout : null), presets });
    };

    const watch = (host: HostEntry): void => {
      if (host.status !== 'connected') return;
      for (const repo of host.repos.filter((r) => !repos.has(key(host.idx, r)))) {
        const read: RepoRead = { state: null, sessions: null, answered: false, failure: null };
        repos.set(key(host.idx, repo), read);
        session.request(host.idx, { t: 'watchRepo', repo }).then(
          () => {
            read.answered = true;
            finish(false);
          },
          (error: unknown) => {
            read.answered = true;
            read.failure = errorText(error);
            finish(false);
          },
        );
      }
    };

    session.onMessage = (message: HubMessage) => {
      if (message.t === 'presets') presets = message.presets;
      else if (message.t === 'hosts') {
        hosts = message.hosts;
        for (const host of hosts) watch(host);
      } else if (message.t === 'host') record(repos, message.host, message.m);
      finish(false);
    };
    session.onEnd = (error) => {
      if (settle()) reject(error);
    };
    const timer = setTimeout(() => {
      finish(true);
    }, readMs);
  });
