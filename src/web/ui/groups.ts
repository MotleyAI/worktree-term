import { uniqueLabels } from './labels.js';

/** A repo of a host with its origin; null when it has none or the page does not know it yet. */
export interface OriginRepo {
  path: string;
  origin: string | null;
}

/** A host as grouping sees it: its listed repos and the discovered clones the page watches there. */
export interface GroupHost {
  idx: number;
  name: string;
  remote: boolean;
  repos: readonly OriginRepo[];
  clones: readonly OriginRepo[];
  /** Repos it no longer lists that the page keeps while they have running terminals: grouped like listed ones, never listed. */
  kept?: readonly OriginRepo[];
}

/** One repo of a group: listed by its host, or a discovered clone. */
export interface GroupMember {
  host: number;
  repo: string;
  listed: boolean;
  /** Its path, prefixed `<host>:` for a remote host. */
  name: string;
}

/** One repo tab: the repos of one origin, or a listed repo of its own; labelled and keyed by its first listed member. */
export interface RepoGroup {
  /** `origin:<origin>`, or `<host name>:<repo>` for a repo of its own. */
  key: string;
  label: string;
  /** The first listed member. */
  host: number;
  repo: string;
  /** One line per member, as its `name`. */
  title: string;
  members: GroupMember[];
}

/** `path` as the page shows it: prefixed `<host>:` for a remote host. */
export const hostPath = (host: { name: string; remote: boolean }, path: string): string => (host.remote ? `${host.name}:${path}` : path);

const byCodeUnits = (a: string, b: string): number => {
  if (a === b) return 0;
  return a < b ? -1 : 1;
};

/** The repo tabs of `hosts` in hub order: listed repos grouped by origin, discovered clones joining their origin's group. */
export const repoGroups = (hosts: readonly GroupHost[]): RepoGroup[] => {
  const groups = new Map<string, Omit<RepoGroup, 'title'>>();
  const keyOf = (host: GroupHost, repo: OriginRepo): string =>
    repo.origin === null ? `${host.name}:${repo.path}` : `origin:${repo.origin}`;
  const add = (group: Omit<RepoGroup, 'title'>, member: GroupMember): void => {
    if (!group.members.some((m) => m.host === member.host && m.repo === member.repo)) group.members.push(member);
  };
  const own = (host: GroupHost): (OriginRepo & { listed: boolean })[] => [
    ...host.repos.map((r) => ({ ...r, listed: true })),
    ...(host.kept ?? []).filter((k) => !host.repos.some((r) => r.path === k.path)).map((r) => ({ ...r, listed: false })),
  ];
  for (const host of hosts) {
    const repos = own(host);
    const labels = uniqueLabels(repos.map((r) => r.path));
    repos.forEach((repo, i) => {
      const key = keyOf(host, repo);
      const member = { host: host.idx, repo: repo.path, listed: repo.listed, name: hostPath(host, repo.path) };
      let group = groups.get(key);
      if (group === undefined) {
        const prefix = host.remote ? `${host.name}:` : '';
        const label = `${prefix}${labels[i] ?? repo.path}`;
        group = { key, label, host: host.idx, repo: repo.path, members: [] };
        groups.set(key, group);
      }
      add(group, member);
    });
  }
  for (const host of hosts) {
    for (const clone of host.clones) {
      if (own(host).some((r) => r.path === clone.path)) continue;
      const group = clone.origin === null ? undefined : groups.get(`origin:${clone.origin}`);
      if (group !== undefined) add(group, { host: host.idx, repo: clone.path, listed: false, name: hostPath(host, clone.path) });
    }
  }
  const rank = (idx: number): number => {
    const at = hosts.findIndex((h) => h.idx === idx);
    return hosts[at]?.remote === false ? -1 : at;
  };
  return [...groups.values()].map((group) => {
    const members = [...group.members].sort((a, b) => rank(a.host) - rank(b.host) || byCodeUnits(a.repo, b.repo));
    return { ...group, members, title: members.map((m) => m.name).join('\n') };
  });
};

/** What removing a group's tab names and removes: its listed members, never its discovered clones. */
export const groupRemoval = (group: RepoGroup): { names: string[]; members: { host: number; repo: string }[] } => {
  const listed = group.members.filter((m) => m.listed);
  return { names: listed.map((m) => m.name), members: listed.map((m) => ({ host: m.host, repo: m.repo })) };
};

/** `groups` with those `order` names first, in that order, then the rest in their given order. */
export const orderedGroups = (groups: readonly RepoGroup[], order: readonly string[]): RepoGroup[] => {
  const byKey = new Map(groups.map((g) => [g.key, g]));
  const first = order.flatMap((key) => byKey.get(key) ?? []);
  const named = new Set(first);
  return [...first, ...groups.filter((g) => !named.has(g))];
};

/** `keys` with the one at `from` dropped into gap `slot` (0 = before the first); null for a gap beside it. */
export const droppedTabOrder = (keys: readonly string[], from: number, slot: number): string[] | null => {
  const moved = keys[from];
  if (moved === undefined || slot < 0 || slot > keys.length || slot === from || slot === from + 1) return null;
  const rest = keys.filter((_, i) => i !== from);
  const at = slot > from ? slot - 1 : slot;
  return [...rest.slice(0, at), moved, ...rest.slice(at)];
};

/**
 * The tab order to store after a drop: the `shown` keys, plus each stored key no tab shows that a repo of unknown
 * origin could still form (an `origin:` key while `unknownOrigin`), placed directly after the nearest stored key before it that is sent.
 */
export const sentTabOrder = (stored: readonly string[], shown: readonly string[], unknownOrigin: boolean): string[] => {
  const showing = new Set(shown);
  const sent = [...shown];
  let anchor: string | null = null;
  for (const key of stored) {
    if (showing.has(key)) {
      anchor = key;
    } else if (unknownOrigin && key.startsWith('origin:')) {
      sent.splice(anchor === null ? 0 : sent.indexOf(anchor) + 1, 0, key);
      anchor = key;
    }
  }
  return sent;
};
