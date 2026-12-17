import { describe, expect, it } from 'vitest';
import { droppedTabOrder, groupRemoval, hostPath, orderedGroups, repoGroups, sentTabOrder, type GroupHost } from './groups.js';
import { worktreeTitle } from './marks.js';

const APP = 'github.com/acme/app';
const API = 'github.com/acme/api';

const repo = (path: string, origin: string | null = null) => ({ path, origin });

const laptop = (repos: GroupHost['repos'], clones: GroupHost['clones'] = []): GroupHost => ({
  idx: 0,
  name: 'laptop',
  remote: false,
  repos,
  clones,
});
const box = (repos: GroupHost['repos'], clones: GroupHost['clones'] = []): GroupHost => ({
  idx: 1,
  name: 'box',
  remote: true,
  repos,
  clones,
});
const gpu = (repos: GroupHost['repos'], clones: GroupHost['clones'] = []): GroupHost => ({
  idx: 2,
  name: 'gpu',
  remote: true,
  repos,
  clones,
});

describe('repoGroups', () => {
  it('puts this machine’s and a remote host’s repos of one origin in one tab labelled like the first', () => {
    expect(repoGroups([laptop([repo('/r/app', APP)]), box([repo('/srv/app', APP)])])).toEqual([
      {
        key: `origin:${APP}`,
        label: 'app',
        host: 0,
        repo: '/r/app',
        title: '/r/app\nbox:/srv/app',
        members: [
          { host: 0, repo: '/r/app', listed: true, name: '/r/app' },
          { host: 1, repo: '/srv/app', listed: true, name: 'box:/srv/app' },
        ],
      },
    ]);
  });

  it('keeps a remote-only repo’s tab, gathering other hosts’ repos of its origin', () => {
    const groups = repoGroups([laptop([]), box([repo('/srv/api', API)]), gpu([repo('/data/api', API)])]);
    expect(groups.map((g) => [g.key, g.label, g.host, g.repo])).toEqual([[`origin:${API}`, 'box:api', 1, '/srv/api']]);
    expect(groups[0]?.members.map((m) => [m.host, m.repo])).toEqual([
      [1, '/srv/api'],
      [2, '/data/api'],
    ]);
  });

  it('keeps origin-less repos apart, each keyed by its host’s name and path', () => {
    const groups = repoGroups([laptop([repo('/r/a')]), box([repo('/srv/a')])]);
    expect(groups.map((g) => [g.key, g.label])).toEqual([
      ['laptop:/r/a', 'a'],
      ['box:/srv/a', 'box:a'],
    ]);
  });

  it('gives a repo whose origin is not yet known a tab of its own, keyed and labelled by its host', () => {
    const groups = repoGroups([laptop([repo('/r/app', APP)]), box([repo('/srv/app')])]);
    expect(groups.map((g) => [g.key, g.label, g.host, g.repo])).toEqual([
      [`origin:${APP}`, 'app', 0, '/r/app'],
      ['box:/srv/app', 'box:app', 1, '/srv/app'],
    ]);
  });

  it('merges a down host’s repo into its origin’s tab once its origin is known', () => {
    const before = repoGroups([laptop([repo('/r/app', APP)]), box([repo('/srv/app')])]);
    expect(before.map((g) => g.label)).toEqual(['app', 'box:app']);
    const after = repoGroups([laptop([repo('/r/app', APP)]), box([repo('/srv/app', APP)])]);
    expect(after.map((g) => g.label)).toEqual(['app']);
    expect(after[0]?.members.map((m) => m.name)).toEqual(['/r/app', 'box:/srv/app']);
  });

  it('puts two listed local clones of one origin in one tab labelled like the first', () => {
    const groups = repoGroups([laptop([repo('/r/app', APP), repo('/r/app-2', APP)])]);
    expect(groups.map((g) => [g.label, g.repo])).toEqual([['app', '/r/app']]);
    expect(groups[0]?.members.map((m) => m.repo)).toEqual(['/r/app', '/r/app-2']);
  });

  it('disambiguates duplicate directory names among a host’s repos', () => {
    const groups = repoGroups([laptop([repo('/a/x/app', APP), repo('/b/y/app', API)])]);
    expect(groups.map((g) => g.label)).toEqual(['x/app', 'y/app']);
  });

  it('adds as many leading segments as uniqueness needs', () => {
    const groups = repoGroups([laptop([repo('/a/x/app', APP), repo('/b/x/app', API)])]);
    expect(groups.map((g) => g.label)).toEqual(['a/x/app', 'b/x/app']);
  });

  it('makes labels unique within each host only, prefixing a remote host’s with its name', () => {
    const groups = repoGroups([laptop([repo('/c/app', 'github.com/acme/c')]), box([repo('/a/app', APP), repo('/b/app', API)])]);
    expect(groups.map((g) => g.label)).toEqual(['app', 'box:a/app', 'box:b/app']);
  });

  it('orders tabs by each group’s first listed member in hub order', () => {
    const groups = repoGroups([
      laptop([repo('/r/lib', 'github.com/acme/lib'), repo('/r/app', APP)]),
      box([repo('/srv/tool', 'github.com/acme/tool'), repo('/srv/app', APP)]),
    ]);
    expect(groups.map((g) => g.label)).toEqual(['lib', 'app', 'box:tool']);
  });

  it('adds a discovered clone to its origin’s tab without labelling or keying the tab by it', () => {
    const groups = repoGroups([laptop([], [{ path: '/r/app', origin: APP }]), box([repo('/srv/app', APP)])]);
    expect(groups.map((g) => [g.key, g.label, g.host, g.repo])).toEqual([[`origin:${APP}`, 'box:app', 1, '/srv/app']]);
    expect(groups[0]?.members).toEqual([
      { host: 0, repo: '/r/app', listed: false, name: '/r/app' },
      { host: 1, repo: '/srv/app', listed: true, name: 'box:/srv/app' },
    ]);
  });

  it('leaves a clone its host also lists to the listed repo’s group', () => {
    const groups = repoGroups([laptop([repo('/r/app', APP)]), box([repo('/srv/app')], [{ path: '/srv/app', origin: APP }])]);
    expect(groups.map((g) => g.key)).toEqual([`origin:${APP}`, 'box:/srv/app']);
    expect(groups[0]?.members.map((m) => m.name)).toEqual(['/r/app']);
  });

  it('never makes a tab of a discovered clone whose origin no listed repo has', () => {
    const groups = repoGroups([laptop([repo('/r/app', APP)]), box([], [{ path: '/srv/other', origin: 'github.com/acme/other' }])]);
    expect(groups.map((g) => g.label)).toEqual(['app']);
    expect(groups[0]?.members.map((m) => m.name)).toEqual(['/r/app']);
  });

  it('lists members this machine first, then each remote host in hub order, a host’s repos in path order', () => {
    const groups = repoGroups([
      laptop([repo('/r/b', APP)], [{ path: '/r/a', origin: APP }]),
      box([], [{ path: '/srv/app', origin: APP }]),
      gpu([repo('/g/app', APP)]),
    ]);
    expect(groups.map((g) => [g.label, g.repo])).toEqual([['b', '/r/b']]);
    expect(groups[0]?.members.map((m) => m.name)).toEqual(['/r/a', '/r/b', 'box:/srv/app', 'gpu:/g/app']);
  });

  it('hovers with the path of every member, prefixed with a remote host’s name', () => {
    const groups = repoGroups([laptop([repo('/r/app', APP)]), box([], [{ path: '/srv/app', origin: APP }]), gpu([repo('/g/app', APP)])]);
    expect(groups[0]?.title).toBe('/r/app\nbox:/srv/app\ngpu:/g/app');
  });

  it('lists no tabs for hosts without repos', () => {
    expect(repoGroups([laptop([]), box([])])).toEqual([]);
  });
});

describe('hostPath', () => {
  it('shows a path of this machine as it is', () => {
    expect(hostPath({ name: 'laptop', remote: false }, '/r/app')).toBe('/r/app');
  });

  it('prefixes a remote host’s path with its name', () => {
    expect(hostPath({ name: 'box', remote: true }, '/srv/app-fix')).toBe('box:/srv/app-fix');
  });

  it('starts a remote worktree’s hover text', () => {
    expect(worktreeTitle(hostPath({ name: 'box', remote: true }, '/srv/app-fix'), [])).toBe('box:/srv/app-fix\nno terminals');
  });
});

describe('groupRemoval', () => {
  it('names and removes every listed member of the group, not its discovered clones', () => {
    const [group] = repoGroups([
      laptop([repo('/r/app', APP)]),
      box([repo('/srv/app', APP)]),
      gpu([], [{ path: '/data/app', origin: APP }]),
    ]);
    if (group === undefined) throw new Error('no group');
    expect(groupRemoval(group)).toEqual({
      names: ['/r/app', 'box:/srv/app'],
      members: [
        { host: 0, repo: '/r/app' },
        { host: 1, repo: '/srv/app' },
      ],
    });
  });

  it('keeps a repo the hub no longer lists in its tab, unlisted, never naming or removing it', () => {
    const [group, own] = repoGroups([laptop([repo('/r/app', APP)]), { ...box([]), kept: [repo('/srv/app', APP), repo('/srv/old')] }]);
    if (group === undefined || own === undefined) throw new Error('no group');
    expect(group.members.map((m) => [m.name, m.listed])).toEqual([
      ['/r/app', true],
      ['box:/srv/app', false],
    ]);
    expect(own.members.map((m) => [m.name, m.listed])).toEqual([['box:/srv/old', false]]);
    expect(own.label).toBe('box:old');
    expect(groupRemoval(group)).toEqual({ names: ['/r/app'], members: [{ host: 0, repo: '/r/app' }] });
  });

  it('removes a group of one listed repo', () => {
    const [group] = repoGroups([box([repo('/srv/a')])]);
    if (group === undefined) throw new Error('no group');
    expect(groupRemoval(group)).toEqual({ names: ['box:/srv/a'], members: [{ host: 1, repo: '/srv/a' }] });
  });
});

describe('orderedGroups', () => {
  const keysOf = (hosts: readonly GroupHost[], order: readonly string[]): string[] =>
    orderedGroups(repoGroups(hosts), order).map((g) => g.key);
  const labelsOf = (hosts: readonly GroupHost[], order: readonly string[]): string[] =>
    orderedGroups(repoGroups(hosts), order).map((g) => g.label);
  const four = laptop([repo('/r/a', 'o/a'), repo('/r/b', 'o/b'), repo('/r/c', 'o/c'), repo('/r/d', 'o/d')]);

  it('keeps hub order without a tab order', () => {
    expect(labelsOf([laptop([repo('/r/a', 'o/a'), repo('/r/b', 'o/b'), repo('/r/c', 'o/c')])], [])).toEqual(['a', 'b', 'c']);
  });

  it('puts the ordered tabs first, in the stored order, and the rest after them in hub order', () => {
    expect(labelsOf([four], ['origin:o/c', 'origin:o/a'])).toEqual(['c', 'a', 'b', 'd']);
  });

  it('ignores keys that are no group’s key', () => {
    expect(labelsOf([laptop([repo('/r/a', 'o/a'), repo('/r/b', 'o/b')])], ['origin:o/gone', 'origin:o/b', 'nohost:/x'])).toEqual([
      'b',
      'a',
    ]);
  });

  it('follows the origin, not the group’s first listed member', () => {
    const hosts = [laptop([repo('/r/a-2', 'o/a'), repo('/r/a', 'o/a'), repo('/r/b', 'o/b')])];
    expect(keysOf(hosts, [])).toEqual(['origin:o/a', 'origin:o/b']);
    expect(keysOf(hosts, ['origin:o/b', 'origin:o/a'])).toEqual(['origin:o/b', 'origin:o/a']);
  });

  it('orders an origin-less repo by its own key', () => {
    expect(labelsOf([laptop([repo('/r/a', 'o/a')]), box([repo('/srv/tool')])], ['box:/srv/tool', 'origin:o/a'])).toEqual(['box:tool', 'a']);
  });

  it('leaves a repo of unknown origin trailing until its origin gives it its stored place', () => {
    const order = ['origin:o/api', 'origin:o/a'];
    expect(labelsOf([laptop([repo('/r/a', 'o/a')]), box([repo('/srv/api')])], order)).toEqual(['a', 'box:api']);
    expect(labelsOf([laptop([repo('/r/a', 'o/a')]), box([repo('/srv/api', 'o/api')])], order)).toEqual(['box:api', 'a']);
  });

  it('keeps every group whole and leaves its input as it was', () => {
    const groups = repoGroups([four]);
    const before = structuredClone(groups);
    const ordered = orderedGroups(groups, ['origin:o/d']);
    expect(groups).toEqual(before);
    expect(ordered).toEqual([groups[3], groups[0], groups[1], groups[2]]);
  });
});

describe('sentTabOrder', () => {
  const UNKNOWN = 'laptop:/r/u';

  it('sends the shown order when nothing is stored', () => {
    expect(sentTabOrder([], ['origin:o/c', 'origin:o/a', 'origin:o/b'], false)).toEqual(['origin:o/c', 'origin:o/a', 'origin:o/b']);
  });

  it('keeps an absent origin key in place while some origin is unknown', () => {
    expect(sentTabOrder(['origin:o/a', 'origin:o/api', 'origin:o/b'], ['origin:o/b', 'origin:o/a', 'box:/srv/api'], true)).toEqual([
      'origin:o/b',
      'origin:o/a',
      'origin:o/api',
      'box:/srv/api',
    ]);
  });

  it('drops absent keys once every origin is known', () => {
    expect(sentTabOrder(['origin:o/gone', 'origin:o/a', 'laptop:/r/old', 'origin:o/b'], ['origin:o/b', 'origin:o/a'], false)).toEqual([
      'origin:o/b',
      'origin:o/a',
    ]);
  });

  it('places a kept key after a dead one directly after the nearest sent key before it', () => {
    expect(
      sentTabOrder(['origin:o/a', 'nohost:/x', 'origin:o/k1', 'origin:o/k2', 'origin:o/b'], ['origin:o/b', 'origin:o/a', UNKNOWN], true),
    ).toEqual(['origin:o/b', 'origin:o/a', 'origin:o/k1', 'origin:o/k2', UNKNOWN]);
  });

  it('puts a kept key with no sent key before it first', () => {
    expect(sentTabOrder(['origin:o/k', 'origin:o/a', 'origin:o/b'], ['origin:o/b', 'origin:o/a', UNKNOWN], true)).toEqual([
      'origin:o/k',
      'origin:o/b',
      'origin:o/a',
      UNKNOWN,
    ]);
  });

  it('puts a kept key behind a leading dead key first', () => {
    expect(sentTabOrder(['nohost:/x', 'origin:o/k', 'origin:o/a'], ['origin:o/a', UNKNOWN], true)).toEqual([
      'origin:o/k',
      'origin:o/a',
      UNKNOWN,
    ]);
  });

  it('keeps several kept keys in a row in their stored order', () => {
    expect(
      sentTabOrder(['origin:o/a', 'origin:o/k1', 'origin:o/k2', 'origin:o/k3', 'origin:o/b'], ['origin:o/b', 'origin:o/a', UNKNOWN], true),
    ).toEqual(['origin:o/b', 'origin:o/a', 'origin:o/k1', 'origin:o/k2', 'origin:o/k3', UNKNOWN]);
  });

  it('drops the own key of a repo that joined an origin group, even while an origin is unknown', () => {
    expect(sentTabOrder(['box:/srv/app', 'origin:o/a', 'origin:o/b'], ['origin:o/b', 'origin:o/a', 'box:/srv/api'], true)).toEqual([
      'origin:o/b',
      'origin:o/a',
      'box:/srv/api',
    ]);
  });

  it('sends every shown key once, also those the stored order does not name', () => {
    expect(sentTabOrder(['origin:o/a', 'origin:o/k'], ['origin:o/n', 'origin:o/a', 'origin:o/b'], true)).toEqual([
      'origin:o/n',
      'origin:o/a',
      'origin:o/k',
      'origin:o/b',
    ]);
  });
});

describe('droppedTabOrder', () => {
  const KEYS = ['a', 'b', 'c'];

  it.each([
    ['the last before the first', 2, 0, ['c', 'a', 'b']],
    ['the first after the last', 0, 3, ['b', 'c', 'a']],
    ['the middle before the first', 1, 0, ['b', 'a', 'c']],
    ['the first between the others', 0, 2, ['b', 'a', 'c']],
  ] as const)('moves %s', (_name, from, slot, order) => {
    expect(droppedTabOrder(KEYS, from, slot)).toEqual(order);
  });

  it.each([
    ['the gap before it', 1, 1],
    ['the gap after it', 1, 2],
    ['a gap out of range', 0, 4],
    ['an unknown tab', 3, 0],
  ])('moves nothing into %s', (_name, from, slot) => {
    expect(droppedTabOrder(KEYS, from, slot)).toBeNull();
  });
});
