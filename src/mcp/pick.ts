import type { Terminal, Worktree } from '../protocol/index.js';

/** A worktree a call read, with what the tools report of it. */
export interface Found {
  hostIdx: number;
  host: string;
  repo: string;
  worktree: Worktree;
  starred: boolean;
  /** Whether it has a saved Claude session; null when the daemon has not reported the repo's. */
  saved: boolean | null;
  terminals: Terminal[];
}

/** A host, or one repo of it (`repo` set), that a call could not read. */
export interface Unread {
  host: string;
  repo: string | null;
  cause: string;
}

/** What one call read of every host. */
export interface Survey {
  hosts: { idx: number; name: string }[];
  found: Found[];
  unread: Unread[];
}

export interface Filter {
  repo?: string | undefined;
  host?: string | undefined;
}

export interface Pick extends Filter {
  branch: string;
}

const repoMatches = (repo: string, wanted: string): boolean => repo === wanted || repo.split('/').at(-1) === wanted;

const where = (u: Unread): string => (u.repo === null ? u.host : `${u.host} ${u.repo}`);

const unreadText = (unread: readonly Unread[]): string => unread.map((u) => `${where(u)} (${u.cause})`).join(', ');

/** Throws for a `host` that names no listed host. */
const checkHost = (survey: Survey, host: string | undefined): void => {
  if (host === undefined || survey.hosts.some((h) => h.name === host)) return;
  throw new Error(`no host named '${host}'; hosts: ${survey.hosts.map((h) => h.name).join(', ')}`);
};

/** The worktrees `filter` keeps; throws for an unknown host. */
export const filterWorktrees = (survey: Survey, { repo, host }: Filter): Found[] => {
  checkHost(survey, host);
  return survey.found.filter((f) => (host === undefined || f.host === host) && (repo === undefined || repoMatches(f.repo, repo)));
};

/** The one worktree on `branch` that `pick` keeps, with the unread hosts to report; throws when there is not exactly one. */
export const pickWorktree = (survey: Survey, pick: Pick): { found: Found; unread: Unread[] } => {
  const { branch, host } = pick;
  checkHost(survey, host);
  const hostUnread = survey.unread.find((u) => u.host === host && u.repo === null);
  if (hostUnread !== undefined) throw new Error(`host ${hostUnread.host} is unread: ${hostUnread.cause}`);
  const unread = host === undefined ? survey.unread : [];
  const matches = filterWorktrees(survey, pick).filter(({ worktree: w }) => w.branch === branch && !w.detached && !w.bare && !w.prunable);
  const [only, ...others] = matches;
  if (only === undefined) {
    const note = unread.length === 0 ? '' : `; unread: ${unreadText(unread)}`;
    throw new Error(`no worktree has branch '${branch}'${note}`);
  }
  if (others.length > 0) {
    const candidates = matches.map((f) => `${f.host} ${f.repo} ${f.worktree.path}`).join('; ');
    throw new Error(`several worktrees have branch '${branch}', narrow by repo or host: ${candidates}`);
  }
  return { found: only, unread };
};
