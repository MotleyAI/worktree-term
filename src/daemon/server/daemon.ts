import type { Socket } from 'node:net';
import {
  FLOW_HIGH,
  DAEMON_PROTOCOL_VERSION,
  type ChangeStatus,
  type ClaudeSession,
  type Layout,
  type PrStatus,
  type Terminal,
  type Worktree,
} from '../../protocol/index.js';
import { pruneLayout, type StateStore } from '../state/index.js';
import {
  SpawnError,
  type MirrorStats,
  type OutputSink,
  type TerminalEvents,
  type TerminalProcess,
  type TerminalSpec,
} from '../terminals/index.js';
import {
  NotARepoError,
  type discoverRepos,
  type readOrigin,
  type listWorktrees,
  type removeWorktree,
  type watchWorktrees,
  type worktreeRisks,
  type WorktreeWatch,
} from '../worktrees/index.js';
import type { GateOutcome, Request } from './connection.js';
import { Peer, type Event } from './peer.js';

/** Most live terminals per repo. */
const MAX_TERMINALS = 1024;
/** Most closed terminals remembered for the memory log. */
const MAX_CLOSED = 256;

type ErrorCode = Extract<Event, { t: 'error' }>['code'];
type Correlated = Extract<Request, { req: number }>;

/** A request failure reported to the client with `code`. */
class RequestError extends Error {
  override readonly name = 'RequestError';

  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
  }
}

interface RepoEntry {
  watch: WorktreeWatch;
  prs: PrWatch;
  changes: ChangeWatch;
  sessions: SessionWatch;
  watchers: Set<Peer>;
}

interface TermEntry {
  termId: number;
  repo: string;
  worktree: string;
  preset: string;
  process: TerminalProcess;
}

/** A live terminal as the memory log sees it. */
export interface LiveTerminalView {
  termId: number;
  repo: string;
  worktree: string;
  preset: string;
  /** The shell's pid, which leads its session. */
  pid: number;
  mirror: MirrorStats;
}

/** A closed terminal whose leftover processes the memory log attributes to it. */
export interface ClosedTerminalView {
  termId: number;
  pid: number;
  worktree: string;
  preset: string;
}

export interface MemoryView {
  terminals: LiveTerminalView[];
  closed: ClosedTerminalView[];
}

/** One repo's pull request refreshes. */
export interface PrWatch {
  update: (worktrees: readonly Worktree[]) => void;
  close: () => void;
}

/** Pull request statuses per repo, refreshed while watched. */
export interface PrStatuses {
  watch: (repo: string, worktrees: readonly Worktree[], changed: (prs: PrStatus[]) => void) => PrWatch;
  /** The last successful statuses, or null before one. */
  cached: (repo: string) => PrStatus[] | null;
  close: () => Promise<void>;
}

/** One repo's OpenSpec change status computations. */
export interface ChangeWatch {
  update: (worktrees: readonly Worktree[]) => void;
  close: () => void;
}

/** OpenSpec change statuses per repo, recomputed while watched. */
export interface ChangeStatuses {
  /** `changed` also gets whether a non-bare worktree of the repo has an `openspec/` directory. */
  watch: (repo: string, worktrees: readonly Worktree[], changed: (changes: ChangeStatus[], openspec: boolean) => void) => ChangeWatch;
  /** The last statuses and flag sent, or null before them. */
  cached: (repo: string) => { changes: ChangeStatus[]; openspec: boolean } | null;
  close: () => Promise<void>;
}

/** One repo's Claude session computations. */
export interface SessionWatch {
  update: (worktrees: readonly Worktree[]) => void;
  close: () => void;
}

/** Resumable Claude sessions per repo, recomputed while watched. */
export interface ClaudeSessions {
  watch: (repo: string, worktrees: readonly Worktree[], changed: (sessions: ClaudeSession[]) => void) => SessionWatch;
  /** The last list sent, or null before one. */
  cached: (repo: string) => ClaudeSession[] | null;
  close: () => Promise<void>;
}

/** The ids of the removed containers, or why removing them failed. */
export type ContainerRemoval = { readonly ok: true; readonly removed: readonly string[] } | { readonly ok: false; readonly reason: string };

/** What the daemon composes: worktree watching and listing, discovery, pull request and change statuses, containers, and terminals. */
export interface DaemonServices {
  prs: PrStatuses;
  changes: ChangeStatuses;
  sessions: ClaudeSessions;
  watchWorktrees: typeof watchWorktrees;
  listWorktrees: typeof listWorktrees;
  discoverRepos: typeof discoverRepos;
  readOrigin: typeof readOrigin;
  worktreeRisks: typeof worktreeRisks;
  removeWorktree: typeof removeWorktree;
  /** The paths whose bind-mounting containers a removal of the worktree at `path` removes. */
  containerRoots: (path: string) => Promise<string[]>;
  /** Removes the running containers bind-mounting any of `roots` or a path inside one. */
  removeContainers: (roots: readonly string[]) => Promise<ContainerRemoval>;
  spawnTerminal: (spec: TerminalSpec, events: TerminalEvents) => Promise<TerminalProcess>;
}

export interface DaemonOptions {
  services: DaemonServices;
  version: string;
  instance: string;
  store: StateStore;
  /** Environment of terminal processes. */
  env: Readonly<Record<string, string | undefined>>;
  /** A client asked the daemon to shut down. */
  shutdown: () => void;
  /** Reports an unexpected failure. */
  report: (error: unknown) => void;
  /** Logs an expected failure as one line. */
  log: (line: string) => void;
}

/** The daemon's protocol service: connections, repo watches, terminals and state, composed. */
export class Daemon {
  private readonly peers = new Set<Peer>();
  private readonly repos = new Map<string, RepoEntry>();
  private readonly starting = new Map<string, Promise<RepoEntry>>();
  /** Connections waiting per repo for its watch to start; a started watch is kept while any wait. */
  private readonly waiting = new Map<string, number>();
  private readonly terminals = new Map<number, TermEntry>();
  /** Terminals being started per repo; they count against MAX_TERMINALS. */
  private readonly spawning = new Map<string, number>();
  private readonly spawns = new Set<Promise<TerminalProcess>>();
  /** Terminal starts in flight per worktree, which a removal of the worktree waits for. */
  private readonly spawnsIn = new Map<string, Set<Promise<TerminalProcess>>>();
  /** Worktrees being removed; no terminal starts in them meanwhile. */
  private readonly removing = new Set<string>();
  /** The last MAX_CLOSED terminals closed, oldest first. */
  private readonly closed = new Map<number, ClosedTerminalView>();
  /** Terminals closed but not yet reaped. */
  private readonly reaping = new Set<Promise<void>>();
  /** Worktree removals in progress, container removal included. */
  private readonly removals = new Set<Promise<void>>();
  private stopping = false;
  private nextTermId = 1;
  private nextPeerId = 1;
  /** Settles once every state change made so far was written and sent. */
  private sent: Promise<void> = Promise.resolve();

  constructor(private readonly options: DaemonOptions) {}

  accept(socket: Socket): void {
    const peer = new Peer(this.nextPeerId++, socket, {
      received: (p, outcome) => {
        this.receive(p, outcome);
      },
      closed: (p) => {
        this.disconnect(p);
      },
    });
    this.peers.add(peer);
    peer.send({ t: 'hello', protocol: DAEMON_PROTOCOL_VERSION, version: this.options.version, instance: this.options.instance });
  }

  /**
   * Refuses further requests, stops pull request refreshes and change and session computations, lets terminal and watch
   * starts in flight finish, closes every terminal and watch, waits until every worktree removal ended, each
   * terminal is reaped, every refresh and computation ended and state is written, then ends every connection.
   */
  async shutdown(): Promise<void> {
    this.stopping = true;
    const prsClosed = this.options.services.prs.close();
    const changesClosed = this.options.services.changes.close();
    const sessionsClosed = this.options.services.sessions.close();
    await Promise.allSettled([...this.starting.values(), ...this.spawns]);
    for (const term of this.terminals.values()) void this.closeTerminal(term);
    for (const entry of this.repos.values()) this.closeEntry(entry);
    this.repos.clear();
    await Promise.allSettled([...this.removals]); // NOSONAR(S7747) — await-thenable only recognises promise arrays
    while (this.reaping.size > 0) await Promise.all(this.reaping); // NOSONAR(S9382) — re-checks for closes started meanwhile
    await prsClosed;
    await changesClosed;
    await sessionsClosed;
    await this.options.store.flush();
    for (const peer of this.peers) peer.end();
  }

  /** Live terminals with their shell pid and mirror, and remembered closed ones. */
  memoryView(): MemoryView {
    return {
      terminals: [...this.terminals.values()].map((t) => ({
        termId: t.termId,
        repo: t.repo,
        worktree: t.worktree,
        preset: t.preset,
        pid: t.process.pid,
        mirror: t.process.mirrorStats(),
      })),
      closed: [...this.closed.values()],
    };
  }

  /** Stops remembering the closed terminals `termIds`. */
  forgetClosed(termIds: readonly number[]): void {
    for (const termId of termIds) this.closed.delete(termId);
  }

  private receive(peer: Peer, outcome: GateOutcome): void {
    switch (outcome.kind) {
      case 'hello':
        return;
      case 'shutdown':
        this.options.shutdown();
        return;
      case 'reject':
        peer.sendError(outcome.code, outcome.code === 'bad-message' ? 'malformed message' : 'protocol version mismatch');
        if (outcome.close) peer.end();
        return;
      case 'input':
        this.input(peer, outcome.termId, outcome.data);
        return;
      case 'request':
        this.request(peer, outcome.message);
        return;
    }
  }

  private request(peer: Peer, message: Request): void {
    switch (message.t) {
      case 'resize':
        this.uncorrelated(peer, () => {
          this.access(peer, message.termId).process.resize(message.cols, message.rows);
        });
        return;
      case 'ack':
        this.ack(peer, message.termId, message.offset);
        return;
      case 'setVisible':
        this.setVisible(peer, message.termIds);
        return;
      case 'watchRepo':
      case 'unwatchRepo':
      case 'discoverRepos':
      case 'createTerm':
      case 'attach':
      case 'detach':
      case 'closeTerm':
      case 'setChecked':
      case 'setLayout':
      case 'removeWorktree':
        void this.correlated(peer, message);
    }
  }

  /** Runs `action`, reporting a failure as an uncorrelated error. */
  private uncorrelated(peer: Peer, action: () => void): void {
    try {
      action();
    } catch (error) {
      if (!(error instanceof RequestError)) throw error;
      peer.sendError(error.code, error.message);
    }
  }

  private async correlated(peer: Peer, message: Correlated): Promise<void> {
    try {
      await this.handle(peer, message);
    } catch (error) {
      if (error instanceof RequestError) {
        peer.sendError(error.code, error.message, message.req);
        return;
      }
      this.options.report(error);
      peer.sendError('internal', error instanceof Error ? error.message : String(error), message.req);
    }
  }

  private async handle(peer: Peer, m: Correlated): Promise<void> {
    if (this.stopping) throw new RequestError('internal', 'the daemon is shutting down');
    switch (m.t) {
      case 'watchRepo':
        await this.watchRepo(peer, m.repo);
        break;
      case 'unwatchRepo':
        if (!peer.watched.has(m.repo)) throw new RequestError('not-watched', `${m.repo} is not watched`);
        this.unsubscribe(peer, m.repo);
        break;
      case 'discoverRepos':
        peer.send({ t: 'reposDiscovered', req: m.req, repos: await this.options.services.discoverRepos(m.roots, m.depth) });
        return;
      case 'createTerm':
        await this.createTerm(peer, m);
        return;
      case 'attach':
        await this.attach(peer, m.termId, m.req);
        return;
      case 'detach':
        this.access(peer, m.termId).process.detach(peer.id);
        break;
      case 'closeTerm':
        await this.closeTerm(peer, m.termId);
        break;
      case 'setChecked':
        await this.setChecked(peer, m.worktree, m.checked);
        break;
      case 'setLayout':
        await this.setLayout(peer, m.worktree, m.layout);
        break;
      case 'removeWorktree':
        await this.removeWorktree(peer, m);
        return;
    }
    peer.send({ t: 'done', req: m.req });
  }

  private broadcast(repo: string, message: Event, except: Peer | null = null): void {
    for (const peer of this.repos.get(repo)?.watchers ?? []) if (peer !== except) peer.send(message);
  }

  // Repos and worktrees.

  private async watchRepo(peer: Peer, repo: string): Promise<void> {
    // A failed origin read counts only once the watch shows the path is a repository.
    const read = await this.options.services.readOrigin(repo).then(
      (origin) => ({ origin }),
      (error: unknown) => ({ error }),
    );
    let entry = this.repos.get(repo);
    if (entry === undefined) {
      increment(this.waiting, repo);
      try {
        entry = await this.startWatch(repo);
      } finally {
        decrement(this.waiting, repo);
      }
    }
    if ('error' in read) {
      if (entry.watchers.size === 0 && !this.waiting.has(repo)) this.stopWatch(repo);
      throw read.error;
    }
    const { origin } = read;
    if (peer.closed) {
      if (entry.watchers.size === 0 && !this.waiting.has(repo)) this.stopWatch(repo);
      return;
    }
    entry.watchers.add(peer);
    peer.watched.add(repo);
    peer.send({
      t: 'repoState',
      repo,
      origin,
      worktrees: entry.watch.worktrees,
      terminals: this.terminalsOf(repo).map(describe),
      checked: this.options.store.checked(repo),
      layouts: this.options.store.layouts(repo),
    });
    const prs = this.options.services.prs.cached(repo);
    if (prs !== null) peer.send({ t: 'prStatus', repo, prs });
    const changes = this.options.services.changes.cached(repo);
    if (changes !== null) peer.send({ t: 'changeStatus', repo, changes: changes.changes, openspec: changes.openspec });
    const sessions = this.options.services.sessions.cached(repo);
    if (sessions !== null) peer.send({ t: 'claudeSessions', repo, sessions });
  }

  /** The repo's shared watch, started once however many connections ask at the same time. */
  private startWatch(repo: string): Promise<RepoEntry> {
    let pending = this.starting.get(repo);
    if (pending === undefined) {
      pending = this.createWatch(repo).finally(() => this.starting.delete(repo));
      this.starting.set(repo, pending);
    }
    return pending;
  }

  private async createWatch(repo: string): Promise<RepoEntry> {
    let watch: WorktreeWatch;
    try {
      watch = await this.options.services.watchWorktrees(repo, {
        changed: (worktrees) => {
          this.broadcast(repo, { t: 'worktreesChanged', repo, worktrees });
          this.repos.get(repo)?.prs.update(worktrees);
          this.repos.get(repo)?.changes.update(worktrees);
          this.repos.get(repo)?.sessions.update(worktrees);
          void this.prune(repo);
        },
        failed: (error) => {
          this.watchFailed(repo, error);
        },
      });
    } catch (error) {
      if (error instanceof NotARepoError) throw new RequestError('not-a-repo', error.message);
      throw error;
    }
    const prs = this.options.services.prs.watch(repo, watch.worktrees, (statuses) => {
      this.broadcast(repo, { t: 'prStatus', repo, prs: statuses });
    });
    const changes = this.options.services.changes.watch(repo, watch.worktrees, (statuses, openspec) => {
      this.broadcast(repo, { t: 'changeStatus', repo, changes: statuses, openspec });
    });
    const sessions = this.options.services.sessions.watch(repo, watch.worktrees, (list) => {
      this.broadcast(repo, { t: 'claudeSessions', repo, sessions: list });
    });
    const entry: RepoEntry = { watch, prs, changes, sessions, watchers: new Set() };
    this.repos.set(repo, entry);
    void this.prune(repo);
    return entry;
  }

  private stopWatch(repo: string): void {
    const entry = this.repos.get(repo);
    if (entry !== undefined) this.closeEntry(entry);
    this.repos.delete(repo);
  }

  private closeEntry(entry: RepoEntry): void {
    entry.watch.close();
    entry.prs.close();
    entry.changes.close();
    entry.sessions.close();
  }

  private watchFailed(repo: string, error: Error): void {
    this.options.report(error);
    const watchers = [...(this.repos.get(repo)?.watchers ?? [])];
    for (const peer of watchers) {
      peer.sendError('internal', `watching ${repo} failed: ${error.message}`);
      this.unsubscribe(peer, repo);
    }
    this.repos.get(repo)?.prs.close();
    this.repos.get(repo)?.changes.close();
    this.repos.get(repo)?.sessions.close();
    this.repos.delete(repo);
  }

  /** Ends `peer`'s subscription to `repo`: no events, no attachments, no visibility. */
  private unsubscribe(peer: Peer, repo: string): void {
    peer.watched.delete(repo);
    const entry = this.repos.get(repo);
    entry?.watchers.delete(peer);
    const ids = new Set(this.terminalsOf(repo).map((t) => t.termId));
    for (const id of ids) this.terminals.get(id)?.process.detach(peer.id);
    this.showOnly(
      peer,
      [...peer.visible].filter((id) => !ids.has(id)),
    );
    if (entry?.watchers.size === 0) this.stopWatch(repo);
  }

  /** The watched repo of `peer` whose current list holds `worktree`. */
  private repoOfWorktree(peer: Peer, worktree: string): string {
    for (const repo of peer.watched) {
      if (this.repos.get(repo)?.watch.worktrees.some((w: Worktree) => w.path === worktree) === true) return repo;
    }
    throw new RequestError('unknown-worktree', `${worktree} is not a worktree of a watched repo`);
  }

  /** Removes state entries of `repo` for worktrees that are not listed and have no terminals. */
  private async prune(repo: string): Promise<void> {
    try {
      const listed = this.repos.get(repo)?.watch.worktrees ?? (await this.options.services.listWorktrees(repo));
      const keep = new Set([...listed.map((w) => w.path), ...this.terminalsOf(repo).map((t) => t.worktree)]);
      await this.options.store.prune(repo, keep);
    } catch (error) {
      this.options.report(error);
    }
  }

  // Terminals.

  private terminalsOf(repo: string): TermEntry[] {
    return [...this.terminals.values()].filter((t) => t.repo === repo);
  }

  private access(peer: Peer, termId: number): TermEntry {
    const term = this.terminals.get(termId);
    if (term === undefined) throw new RequestError('unknown-term', `no terminal ${String(termId)}`);
    if (!peer.watched.has(term.repo)) throw new RequestError('not-watched', `terminal ${String(termId)} is in an unwatched repo`);
    return term;
  }

  private async createTerm(peer: Peer, m: Extract<Correlated, { t: 'createTerm' }>): Promise<void> {
    const repo = this.repoOfWorktree(peer, m.worktree);
    if (this.removing.has(m.worktree)) throw new RequestError('busy', `${m.worktree} is being deleted`);
    if (this.terminalsOf(repo).length + (this.spawning.get(repo) ?? 0) >= MAX_TERMINALS) {
      throw new RequestError('busy', `${repo} has ${String(MAX_TERMINALS)} terminals`);
    }
    const termId = this.nextTermId++;
    const env = { ...this.options.env, WTD_TERMINAL: `${String(process.pid)}/${this.options.instance}/${String(termId)}` };
    const spawn = this.options.services.spawnTerminal(
      { termId, memory: m.memory, cwd: m.worktree, command: m.command, cols: m.cols, rows: m.rows, env },
      {
        activity: (unseen, state) => {
          this.broadcast(repo, { t: 'activity', termId, unseen, state });
        },
        exited: (code, signal, oom) => {
          if (code !== 0 || signal !== null) {
            this.broadcast(repo, { t: 'termExited', termId, code, signal, oom });
            return;
          }
          const term = this.terminals.get(termId);
          if (term !== undefined) void this.retire([term]);
        },
      },
    );
    increment(this.spawning, repo);
    this.spawns.add(spawn);
    const inWorktree = this.spawnsIn.get(m.worktree) ?? new Set();
    this.spawnsIn.set(m.worktree, inWorktree.add(spawn));
    let spawned: TerminalProcess;
    try {
      spawned = await spawn;
    } catch (error) {
      if (error instanceof SpawnError) throw new RequestError('spawn-failed', error.message);
      throw error;
    } finally {
      decrement(this.spawning, repo);
      this.spawns.delete(spawn);
      inWorktree.delete(spawn);
      if (inWorktree.size === 0) this.spawnsIn.delete(m.worktree);
    }
    const term: TermEntry = { termId, repo, worktree: m.worktree, preset: m.preset, process: spawned };
    this.terminals.set(termId, term);
    peer.send({ t: 'termCreated', req: m.req, term: describe(term) });
    this.broadcast(repo, { t: 'termCreated', req: null, term: describe(term) }, peer);
  }

  private async attach(peer: Peer, termId: number, req: number): Promise<void> {
    this.access(peer, termId);
    await peer.drained(FLOW_HIGH);
    if (peer.closed) return;
    const term = this.access(peer, termId);
    const sink: OutputSink = {
      snapshot: (offset, data) => {
        try {
          peer.sendData({ kind: 'snapshot', termId, offset, data });
        } catch (error) {
          this.options.report(error);
          term.process.detach(peer.id);
          peer.sendError('internal', 'snapshot does not fit a frame', req);
          return;
        }
        peer.send({ t: 'done', req });
      },
      output: (offset, data) => {
        peer.sendData({ kind: 'output', termId, offset, data });
      },
      superseded: () => {
        peer.send({ t: 'done', req });
      },
      lagging: () => {
        peer.send({ t: 'detached', termId, reason: 'lagging' });
      },
    };
    term.process.attach(peer.id, sink);
  }

  private async closeTerm(peer: Peer, termId: number): Promise<void> {
    const { failure } = await this.retire([this.access(peer, termId)]);
    if (failure !== null) throw new RequestError('internal', `terminal closed, but its layout could not be saved: ${failure.message}`);
  }

  /**
   * Closes `terms`, drops them from their worktrees' layouts, then sends `termClosed` for each. Resolves
   * with a layout write failure, already reported, or null, and the reaping of each term.
   */
  private async retire(terms: readonly TermEntry[]): Promise<{ failure: Error | null; reaped: Promise<void>[] }> {
    const reaped = terms.map((term) => this.closeTerminal(term));
    const worktrees = new Map(terms.map((t) => [t.worktree, t.repo]));
    const pruned = await Promise.allSettled([...worktrees].map(([worktree, repo]) => this.pruneLayoutOf(repo, worktree)));
    let failure: Error | null = null;
    for (const result of pruned) {
      if (result.status === 'fulfilled') continue;
      this.options.report(result.reason);
      failure ??= result.reason instanceof Error ? result.reason : new Error(String(result.reason));
    }
    for (const term of terms) this.broadcast(term.repo, { t: 'termClosed', termId: term.termId });
    for (const repo of new Set(worktrees.values())) void this.prune(repo);
    return { failure, reaped };
  }

  /** Removes terminals that are no longer live from `worktree`'s layout. */
  private async pruneLayoutOf(repo: string, worktree: string): Promise<void> {
    const layout = this.options.store.layout(repo, worktree);
    const live = new Set(
      this.terminalsOf(repo)
        .filter((t) => t.worktree === worktree)
        .map((t) => t.termId),
    );
    const pruned = pruneLayout(layout, live);
    if (JSON.stringify(pruned) === JSON.stringify(layout)) return;
    await this.sendAfter(this.options.store.setLayout(repo, worktree, pruned), () => {
      this.broadcast(repo, { t: 'layoutChanged', worktree, layout: pruned });
    });
  }

  /**
   * Removes a worktree and closes its terminals, answers `done`, then removes the containers mounting it; without
   * `force`, first answers `worktreeAtRisk` and keeps it when that would lose commits in neither base, uncommitted
   * changes or running terminals.
   */
  private async removeWorktree(peer: Peer, m: Extract<Correlated, { t: 'removeWorktree' }>): Promise<void> {
    if (this.removing.has(m.worktree)) throw new RequestError('busy', `${m.worktree} is being deleted`);
    this.removing.add(m.worktree);
    const removal = this.removeWorktreeAndContainers(peer, m).finally(() => {
      this.removing.delete(m.worktree);
      this.removals.delete(removal);
    });
    this.removals.add(removal);
    await removal;
  }

  private async removeWorktreeAndContainers(peer: Peer, m: Extract<Correlated, { t: 'removeWorktree' }>): Promise<void> {
    // Terminals still starting there count as running, and are closed with the rest.
    await Promise.allSettled([...(this.spawnsIn.get(m.worktree) ?? [])]); // NOSONAR(S7747) — await-thenable only recognises promise arrays
    const removed = await this.removeWorktreeNow(peer, m);
    if (removed === null) return;
    peer.send({ t: 'done', req: m.req });
    await Promise.allSettled(removed.reaped);
    try {
      const outcome = await this.options.services.removeContainers(removed.roots);
      if (!outcome.ok) this.options.log(oneLine(`cannot remove the containers mounting ${m.worktree}: ${outcome.reason}`));
    } catch (error) {
      this.options.report(error);
    }
  }

  /** The container roots of the worktree at `path`; `path` alone, the failure reported, when they cannot be read. */
  private async containerRootsOf(path: string): Promise<string[]> {
    try {
      return await this.options.services.containerRoots(path);
    } catch (error) {
      this.options.report(error);
      return [path];
    }
  }

  /** Null unless removed; else the container roots read before removing and the reaping of the terminals closed. */
  private async removeWorktreeNow(
    peer: Peer,
    m: Extract<Correlated, { t: 'removeWorktree' }>,
  ): Promise<{ roots: string[]; reaped: Promise<void>[] } | null> {
    const repo = this.repoOfWorktree(peer, m.worktree);
    const worktree = this.repos.get(repo)?.watch.worktrees.find((w) => w.path === m.worktree);
    if (worktree === undefined) throw new RequestError('unknown-worktree', `${m.worktree} is not a worktree of a watched repo`);
    if (worktree.main) throw new RequestError('busy', 'the main worktree cannot be deleted');
    if (worktree.locked) throw new RequestError('busy', `${m.worktree} is locked`);
    if (!m.force) {
      const risks = await this.options.services.worktreeRisks(repo, worktree);
      const running = this.terminalsOf(repo)
        .filter((t) => t.worktree === m.worktree && t.process.exit === null)
        .map((t) => t.termId);
      if (risks.ahead !== 0 || risks.changes > 0 || running.length > 0) {
        peer.send({ t: 'worktreeAtRisk', req: m.req, worktree: m.worktree, ...risks, running });
        return null;
      }
    }
    const roots = await this.containerRootsOf(m.worktree);
    await this.options.services.removeWorktree(repo, worktree, m.force);
    // A failed layout write is reported; the removed worktree's entry is pruned anyway.
    const terms = this.terminalsOf(repo).filter((t) => t.worktree === m.worktree);
    if (terms.length > 0) return { roots, reaped: (await this.retire(terms)).reaped };
    void this.prune(repo);
    return { roots, reaped: [] };
  }

  /** Removes `term` and ends its process; resolves once it is reaped. */
  private closeTerminal(term: TermEntry): Promise<void> {
    this.terminals.delete(term.termId);
    this.closed.set(term.termId, { termId: term.termId, pid: term.process.pid, worktree: term.worktree, preset: term.preset });
    for (const oldest of this.closed.keys()) {
      if (this.closed.size <= MAX_CLOSED) break;
      this.closed.delete(oldest);
    }
    const reaped = term.process.close().finally(() => this.reaping.delete(reaped));
    this.reaping.add(reaped);
    for (const peer of this.peers) if (peer.visible.has(term.termId)) this.showOnly(peer, [...peer.visible]);
    return reaped;
  }

  private input(peer: Peer, termId: number, data: Uint8Array): void {
    this.uncorrelated(peer, () => {
      if (!this.access(peer, termId).process.write(data)) throw new RequestError('busy', `terminal ${String(termId)} input is full`);
    });
  }

  private ack(peer: Peer, termId: number, offset: number): void {
    const term = this.terminals.get(termId);
    if (term?.process.ack(peer.id, offset) !== 'beyond') return;
    peer.sendError('bad-message', `ack beyond the output sent for terminal ${String(termId)}`);
    peer.end();
  }

  // Visibility and activity.

  private setVisible(peer: Peer, termIds: readonly number[]): void {
    this.showOnly(
      peer,
      termIds.filter((id) => {
        const term = this.terminals.get(id);
        return term !== undefined && peer.watched.has(term.repo);
      }),
    );
  }

  /** Sets `peer`'s visible terminals and updates every terminal whose visibility may change. */
  private showOnly(peer: Peer, termIds: readonly number[]): void {
    const affected = new Set([...peer.visible, ...termIds]);
    peer.visible = new Set(termIds.filter((id) => this.terminals.has(id)));
    for (const id of affected) {
      const term = this.terminals.get(id);
      if (term === undefined) continue;
      term.process.setVisible([...this.peers].some((p) => p.visible.has(id)));
    }
  }

  // State.

  private async setChecked(peer: Peer, worktree: string, checked: boolean): Promise<void> {
    const repo = this.repoOfWorktree(peer, worktree);
    await this.sendAfter(this.persist(this.options.store.setChecked(repo, worktree, checked)), () => {
      this.broadcast(repo, { t: 'checkedChanged', worktree, checked });
    });
  }

  private async setLayout(peer: Peer, worktree: string, layout: Layout): Promise<void> {
    const repo = this.repoOfWorktree(peer, worktree);
    const live = new Set(
      this.terminalsOf(repo)
        .filter((t) => t.worktree === worktree)
        .map((t) => t.termId),
    );
    // Pruning keeps a layout unchanged exactly when every leaf is live.
    if (JSON.stringify(pruneLayout(layout, live)) !== JSON.stringify(layout)) {
      throw new RequestError('unknown-term', 'the layout holds a terminal that is not a live terminal of this worktree');
    }
    await this.sendAfter(this.persist(this.options.store.setLayout(repo, worktree, layout)), () => {
      this.broadcast(repo, { t: 'layoutChanged', worktree, layout });
    });
  }

  /** Runs `send` once `write` succeeded, after every earlier change was sent, so watchers see changes in the order made. */
  private sendAfter(write: Promise<void>, send: () => void): Promise<void> {
    // Settled at once, so a write failing while earlier changes wait is never an unhandled rejection.
    const outcome = write.then(
      () => ({ ok: true as const }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    const done = this.sent.then(async () => {
      const written = await outcome;
      if (!written.ok) throw written.error;
      send();
    });
    this.sent = done.catch(() => undefined);
    return done;
  }

  private async persist(change: Promise<void>): Promise<void> {
    try {
      await change;
    } catch (error) {
      this.options.report(error);
      throw new RequestError('internal', `state could not be saved: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private disconnect(peer: Peer): void {
    this.peers.delete(peer);
    for (const repo of peer.watched) this.unsubscribe(peer, repo);
    for (const term of this.terminals.values()) term.process.detach(peer.id);
    this.showOnly(peer, []);
  }
}

const increment = (counts: Map<string, number>, key: string): void => {
  counts.set(key, (counts.get(key) ?? 0) + 1);
};

/** `text` with each run of control characters replaced by a space. */
const oneLine = (text: string): string => text.replaceAll(/\p{Cc}+/gu, ' ');

const decrement = (counts: Map<string, number>, key: string): void => {
  const left = (counts.get(key) ?? 1) - 1;
  if (left === 0) counts.delete(key);
  else counts.set(key, left);
};

const describe = (term: TermEntry): Terminal => ({
  termId: term.termId,
  worktree: term.worktree,
  preset: term.preset,
  cols: term.process.cols,
  rows: term.process.rows,
  exit: term.process.exit,
  unseen: term.process.unseen,
  state: term.process.state,
});
