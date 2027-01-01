import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { git, makeRepo } from '../../../test/support/daemon-host.js';
import type { PrStatus, Worktree } from '../../protocol/index.js';
import { buildQuery, githubFetcher, parseOrigin } from './github.js';
import { runBounded, type RunOptions, type RunOutcome, type Runner } from './run.js';

describe('parseOrigin', () => {
  it.each([
    ['https://github.com/acme/app.git', 'github.com', false],
    ['https://github.com/acme/app', 'github.com', false],
    ['https://github.example.com/acme/app.git', 'github.example.com', false],
    ['git@github.com:acme/app.git', 'github.com', true],
    ['git@github.com:acme/app', 'github.com', true],
    ['git@gh-work:acme/app.git', 'gh-work', true],
    ['ssh://git@github.com/acme/app.git', 'github.com', true],
    ['ssh://github.com:2222/acme/app', 'github.com', true],
  ])('parses %s', (url, host, ssh) => {
    expect(parseOrigin(url)).toEqual({ host, owner: 'acme', name: 'app', ssh });
  });

  it.each([
    '',
    '/srv/git/app.git',
    'file:///srv/git/app.git',
    'http://github.com/acme/app.git',
    'https://github.com/acme',
    'https://github.com/acme/app/pulls',
    'ext::sh -c x',
  ])('yields null for %j', (url) => {
    expect(parseOrigin(url)).toBeNull();
  });
});

describe('buildQuery', () => {
  const ACME = { owner: 'acme', name: 'app' };
  const onOrigin = (branches: readonly string[]) => branches.map((branch) => ({ repository: ACME, branch }));

  it('asks for one alias set per distinct branch, with the repository in variables', () => {
    const { query, variables } = buildQuery(ACME, onOrigin(['feature/x', 'fix/y', 'feature/x']));
    expect(variables).toEqual({
      owner: 'acme',
      name: 'app',
      q0: 'refs/heads/feature/x',
      b0: 'feature/x',
      q1: 'refs/heads/fix/y',
      b1: 'fix/y',
    });
    for (const i of ['0', '1']) {
      expect(query).toContain(`r${i}: ref(qualifiedName: $q${i})`);
      expect(query.split(`n${i}: pullRequests(headRefName: $b${i}, first: 5, states: [OPEN, CLOSED, MERGED]`)).toHaveLength(3);
      expect(query.split(`o${i}: pullRequests(headRefName: $b${i}, first: 5, states: [OPEN],`)).toHaveLength(3);
    }
    expect(query.split('all: associatedPullRequests(first: 5, states: [OPEN, CLOSED, MERGED]')).toHaveLength(3);
    expect(query.split('open: associatedPullRequests(first: 5, states: [OPEN],')).toHaveLength(3);
    expect(query).not.toContain('r2:');
    expect(query).toContain('parent {');
    expect(query).toContain('headRepository');
    expect(query).not.toMatch(/\bf\d+: repository\(/);
  });

  it("asks for each pull request's repository and the parent's name", () => {
    const { query } = buildQuery(ACME, onOrigin(['main']));
    expect(query.slice(query.indexOf('fragment P on PullRequest'))).toMatch(/\srepository \{ nameWithOwner \}/);
    expect(query).toMatch(/parent \{\s*nameWithOwner\s/);
  });
});

const graphqlBody = z.object({ query: z.string(), variables: z.record(z.string(), z.string()) });
type GraphqlBody = z.infer<typeof graphqlBody>;

const bodyOf = (input: string | undefined): GraphqlBody => graphqlBody.parse(JSON.parse(input ?? ''));

interface Call {
  command: string;
  args: readonly string[];
  options: RunOptions;
}

type Reply = RunOutcome | ((body: GraphqlBody) => RunOutcome);

interface PrNode {
  number: number;
  url: string;
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  isDraft: boolean;
  updatedAt: string;
  mergeable: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN';
  reviewDecision: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null;
  headRepository: { nameWithOwner: string } | null;
  /** The repository the pull request belongs to. */
  repository?: { nameWithOwner: string };
  commits: { nodes: { commit: { statusCheckRollup: { state: string } | null } }[] };
}

/** What GitHub knows about one branch: PRs of its ref (null when the branch is gone), and by head name in origin and its parent. */
interface BranchOnGitHub {
  ref: PrNode[] | null;
  heads?: PrNode[];
  parentHeads?: PrNode[];
}

const pr = (number: number, fields: Partial<PrNode> = {}): PrNode => ({
  number,
  url: `https://github.com/acme/app/pull/${String(number)}`,
  state: 'OPEN',
  isDraft: false,
  updatedAt: '2026-11-20T10:00:00Z',
  mergeable: 'MERGEABLE',
  reviewDecision: null,
  headRepository: { nameWithOwner: 'acme/app' },
  repository: { nameWithOwner: 'acme/app' },
  commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] },
  ...fields,
});

/** A pull request of origin's branch into the parent, `upstream/app`. */
const intoParent = (number: number, fields: Partial<PrNode> = {}): PrNode =>
  pr(number, { url: `https://github.com/upstream/app/pull/${String(number)}`, repository: { nameWithOwner: 'upstream/app' }, ...fields });

const withChecks = (state: string | null): Partial<PrNode> => ({
  commits: { nodes: [{ commit: { statusCheckRollup: state === null ? null : { state } } }] },
});

const exit = (code: number, stdout = '', stderr = ''): RunOutcome => ({ kind: 'exit', code, stdout, stderr });

/** One connection page as GitHub returns it: the 5 most recently updated, of every state or open ones only. */
const page = (prs: readonly PrNode[], openOnly: boolean): { nodes: PrNode[] } => ({
  nodes: prs
    .filter((p) => !openOnly || p.state === 'OPEN')
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
    .slice(0, 5),
});

/** A gh reply answering each asked branch from `github`, as GitHub's GraphQL API does. */
const answer =
  (github: Readonly<Record<string, BranchOnGitHub>>, { parent = true, nameWithOwner = 'acme/app', parentName = 'upstream/app' } = {}) =>
  (body: GraphqlBody): RunOutcome => {
    const parentRepo: Record<string, unknown> = { nameWithOwner: parentName };
    const repository: Record<string, unknown> = { nameWithOwner, parent: parent ? parentRepo : null };
    for (const [key, branch] of Object.entries(body.variables)) {
      const i = /^b(\d+)$/.exec(key)?.[1];
      if (i === undefined) continue;
      expect(body.variables[`q${i}`]).toBe(`refs/heads/${branch}`);
      const known = github[branch] ?? { ref: [] };
      repository[`r${i}`] = known.ref === null ? null : { all: page(known.ref, false), open: page(known.ref, true) };
      repository[`n${i}`] = page(known.heads ?? [], false);
      repository[`o${i}`] = page(known.heads ?? [], true);
      parentRepo[`n${i}`] = page(known.parentHeads ?? [], false);
      parentRepo[`o${i}`] = page(known.parentHeads ?? [], true);
    }
    return exit(0, JSON.stringify({ data: { repository } }));
  };

/** A lookup alias with the branch it asks for and whether it asks for open pull requests only. */
type Lookup = readonly [alias: string, branch: string, openOnly: boolean];

/** One `repository(owner: $o, name: $n) { ... }` block of a query. */
interface QueriedBlock {
  alias: string | null;
  /** `owner/name` as the block's variables give it. */
  repository: string;
  named: boolean;
  refs: Lookup[];
  heads: Lookup[];
  /** The head-name lookups of its `parent { ... }`, or null without one. */
  parent: Lookup[] | null;
}

const closingBrace = (text: string, open: number): number => {
  let depth = 0;
  for (let at = open; at < text.length; at++) {
    if (text[at] === '{') depth++;
    if (text[at] === '}' && --depth === 0) return at;
  }
  throw new Error('unbalanced braces');
};

/** `text` without the contents of its nested braces. */
const shallow = (text: string): string => {
  let depth = 0;
  let out = '';
  for (const char of text) {
    if (char === '}') depth--;
    if (depth === 0) out += char;
    if (char === '{') depth++;
  }
  return out;
};

const variableOf = (body: GraphqlBody, name: string): string => {
  const value = body.variables[name];
  if (value === undefined) throw new Error(`undeclared variable $${name}`);
  return value;
};

const lookups = (body: GraphqlBody, text: string): { refs: Lookup[]; heads: Lookup[]; named: boolean } => {
  const flat = shallow(text);
  const refs = [...flat.matchAll(/(\w+): ref\(qualifiedName: \$(\w+)\)/g)].map(([, alias = '', name = '']): Lookup => {
    const ref = variableOf(body, name);
    expect(ref.startsWith('refs/heads/')).toBe(true);
    return [alias, ref.slice('refs/heads/'.length), false];
  });
  const heads = [...flat.matchAll(/(\w+): pullRequests\(headRefName: \$(\w+), first: 5, states: \[([A-Z, ]+)\]/g)].map(
    ([, alias = '', name = '', states]): Lookup => [alias, variableOf(body, name), states === 'OPEN'],
  );
  return { refs, heads, named: /\bnameWithOwner\b/.test(flat) };
};

/** The repository blocks a GraphQL body asks for. */
const parseQuery = (body: GraphqlBody): QueriedBlock[] => {
  const operation = body.query.slice(0, body.query.indexOf('\nfragment '));
  return [...operation.matchAll(/(?:(\w+): )?repository\(owner: \$(\w+), name: \$(\w+)\) \{/g)].map((match) => {
    const [header, alias, owner = '', name = ''] = match;
    const open = match.index + header.length - 1;
    const text = operation.slice(open + 1, closingBrace(operation, open));
    const parentAt = text.search(/\bparent \{/);
    const parentOpen = parentAt < 0 ? -1 : text.indexOf('{', parentAt);
    const parentEnd = parentOpen < 0 ? -1 : closingBrace(text, parentOpen);
    const own = parentAt < 0 ? text : text.slice(0, parentAt) + text.slice(parentEnd + 1);
    return {
      alias: alias ?? null,
      repository: `${variableOf(body, owner)}/${variableOf(body, name)}`,
      ...lookups(body, own),
      parent: parentAt < 0 ? null : lookups(body, text.slice(parentOpen + 1, parentEnd)).heads,
    };
  });
};

/** A pull request on the forge with the branch name of its head. */
interface ForgePr {
  node: PrNode;
  head: string;
}

/** What GitHub knows, by repository; repositories compare ignoring case. */
interface Forge {
  prs?: readonly ForgePr[];
  /** `owner/name:branch` heads deleted on GitHub. */
  deleted?: readonly string[];
  /** Repositories GitHub does not resolve for the user. */
  unresolved?: readonly string[];
  /** The `nameWithOwner` GitHub returns for a repository asked by another name. */
  renamed?: Readonly<Record<string, string>>;
  /** Origin's parent; `upstream/app` by default. */
  parent?: string | null;
  /** Replaces the GraphQL errors, given each asked repository's alias (`repository` for origin's). */
  errors?: (aliasOf: (repository: string) => string) => unknown[];
}

/** A pull request headed by `branch` of `head`, into origin unless `fields` says otherwise. */
const headed = (number: number, head: string, branch: string, fields: Partial<PrNode> = {}): ForgePr => ({
  node: pr(number, { headRepository: { nameWithOwner: head }, ...fields }),
  head: branch,
});

const notFound = (alias: string, repository: string): Record<string, unknown> => ({
  type: 'NOT_FOUND',
  path: [alias],
  locations: [{ line: 1, column: 1 }],
  message: `Could not resolve to a Repository with the name '${repository}'.`,
});

/** A gh reply answering every block a query asks for from `world`, as GitHub does: exit 1 with the body when there are errors. */
const forge =
  (world: Forge = {}) =>
  (body: GraphqlBody): RunOutcome => {
    const same = (a: string | undefined, b: string): boolean => a?.toLowerCase() === b.toLowerCase();
    const real = (repository: string): string =>
      Object.entries(world.renamed ?? {}).find(([asked]) => same(asked, repository))?.[1] ?? repository;
    const prs = world.prs ?? [];
    const answerOf = (lookup: Lookup, into: string): { nodes: PrNode[] } =>
      page(
        prs.filter((p) => p.head === lookup[1] && same(p.node.repository?.nameWithOwner, into)).map((p) => p.node),
        lookup[2],
      );
    const blocks = parseQuery(body);
    const data: Record<string, unknown> = {};
    const errors: unknown[] = [];
    for (const block of blocks) {
      const key = block.alias ?? 'repository';
      if (world.unresolved?.some((u) => same(u, block.repository)) === true) {
        data[key] = null;
        errors.push(notFound(key, block.repository));
        continue;
      }
      const repository = real(block.repository);
      const value: Record<string, unknown> = block.named ? { nameWithOwner: repository } : {};
      for (const [alias, branch] of block.refs) {
        const ofRef = prs.filter((p) => p.head === branch && same(p.node.headRepository?.nameWithOwner, repository)).map((p) => p.node);
        const gone = world.deleted?.some((d) => same(d, `${repository}:${branch}`)) === true;
        value[alias] = gone ? null : { all: page(ofRef, false), open: page(ofRef, true) };
      }
      for (const lookup of block.heads) value[lookup[0]] = answerOf(lookup, repository);
      if (block.parent !== null) {
        const parent = world.parent === undefined ? 'upstream/app' : world.parent;
        value['parent'] =
          parent === null ? null : Object.fromEntries([['nameWithOwner', parent], ...block.parent.map((l) => [l[0], answerOf(l, parent)])]);
      }
      data[key] = value;
    }
    const aliasOf = (repository: string): string => {
      const block = blocks.find((b) => same(b.repository, repository));
      if (block === undefined) throw new Error(`${repository} not asked`);
      return block.alias ?? 'repository';
    };
    const reported = world.errors === undefined ? errors : world.errors(aliasOf);
    return reported.length === 0
      ? exit(0, JSON.stringify({ data }))
      : exit(1, JSON.stringify({ data, errors: reported }), 'gh: Could not resolve to a Repository\n');
  };

/** Each asked repository, lowercased, with the branches its ref lookups ask for. */
const refsOf = (body: GraphqlBody): Record<string, string[]> =>
  Object.fromEntries(parseQuery(body).map((b) => [b.repository.toLowerCase(), b.refs.map(([, branch]) => branch).sort()]));

const refsAsked = (call: Call | undefined): Record<string, string[]> => refsOf(bodyOf(call?.options.input));

let root: string;
let repo: string;
let calls: Call[];
let ghReply: Reply;
/** The outcome of `ssh -G`, for every host or by host. */
let sshReply: RunOutcome | ((host: string) => RunOutcome);
/** Overrides a git run's outcome; undefined runs the real git. */
let gitReply: (args: readonly string[]) => RunOutcome | undefined;

const isForEachRef = (args: readonly string[]): boolean => args.includes('for-each-ref');
const isConfigRead = (args: readonly string[]): boolean => args[0] === 'config' && args.includes('--get-regexp');
const isGetUrl =
  (remote: string) =>
  (args: readonly string[]): boolean =>
    args.join(' ') === `remote get-url -- ${remote}`;

const run: Runner = (command, args, options) => {
  calls.push({ command, args, options });
  const faked = command === 'git' ? gitReply(args) : undefined;
  if (faked !== undefined) return Promise.resolve(faked);
  if (command === 'gh') {
    const reply = ghReply;
    if (typeof reply !== 'function') return Promise.resolve(reply);
    return Promise.resolve(reply(bodyOf(options.input)));
  }
  if (command === 'ssh') return Promise.resolve(typeof sshReply === 'function' ? sshReply(args.at(-1) ?? '') : sshReply);
  return runBounded(command, args, options);
};

const ghCalls = (): Call[] => calls.filter((c) => c.command === 'gh');
const askedBranches = (call: Call | undefined): string[] => {
  return Object.entries(bodyOf(call?.options.input).variables)
    .filter(([key]) => /^b\d+$/.test(key))
    .map(([, branch]) => branch)
    .sort((a, b) => a.localeCompare(b));
};

const worktree = (branch: string | null, path = `/wt/${branch ?? 'detached'}`): Worktree => ({
  path,
  head: null,
  branch,
  detached: branch === null,
  locked: false,
  prunable: false,
  bare: false,
  main: false,
});

const sorted = (prs: readonly PrStatus[]): PrStatus[] => [...prs].sort((a, b) => a.branch.localeCompare(b.branch));

const status = (branch: string, number: number, fields: Partial<PrStatus> = {}): PrStatus => ({
  branch,
  number,
  url: `https://github.com/acme/app/pull/${String(number)}`,
  state: 'open',
  checks: 'passing',
  conflicts: false,
  review: null,
  ...fields,
});

beforeEach(() => {
  vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null');
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
  root = realpathSync(mkdtempSync(join(tmpdir(), 'wtd-prs-')));
  repo = makeRepo(join(root, 'repo'));
  git(repo, 'remote', 'add', 'origin', 'https://github.com/acme/app.git');
  calls = [];
  ghReply = answer({});
  sshReply = exit(255, '', 'ssh: unexpected');
  gitReply = () => undefined;
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

const fetchOnce = (worktrees: readonly Worktree[], fetch = githubFetcher(run)) => fetch(repo, worktrees, new AbortController().signal);

describe('githubFetcher: the request', () => {
  it("asks gh once, for origin's host, with the query on stdin and a 20 s bound", async () => {
    await fetchOnce([{ ...worktree('main', repo), main: true }, worktree('feature/x'), worktree(null)]);
    expect(ghCalls()).toHaveLength(1);
    const [call] = ghCalls();
    expect(call?.args).toEqual(['api', 'graphql', '--hostname', 'github.com', '--input', '-']);
    expect(call?.options.timeoutMs).toBe(20_000);
    expect(askedBranches(call)).toEqual(['feature/x', 'main']);
    const body = bodyOf(call?.options.input);
    expect(body.variables).toMatchObject({ owner: 'acme', name: 'app' });
    expect(body.query).toContain('r0: ref(qualifiedName: $q0)');
  });

  it('bounds every other process to 5 s and hands every process the abort signal', async () => {
    git(repo, 'remote', 'set-url', 'origin', 'git@gh-work:acme/app.git');
    sshReply = exit(0, 'user git\nhostname github.com\nport 22\n');
    const abort = new AbortController();
    await githubFetcher(run)(repo, [worktree('feature/x')], abort.signal);
    expect(calls.filter((c) => c.command !== 'gh').length).toBeGreaterThan(0);
    for (const call of calls) {
      expect(call.options.signal).toBe(abort.signal);
      if (call.command !== 'gh') expect(call.options.timeoutMs).toBe(5000);
    }
  });

  it('asks for the host of a GitHub Enterprise origin', async () => {
    git(repo, 'remote', 'set-url', 'origin', 'https://github.example.com/acme/app');
    await fetchOnce([worktree('feature/x')]);
    expect(ghCalls()[0]?.args).toContain('github.example.com');
  });

  it('resolves an SSH host alias through ssh -G, once per origin URL', async () => {
    git(repo, 'remote', 'set-url', 'origin', 'git@gh-work:acme/app.git');
    sshReply = exit(0, 'user git\nhostname github.com\nport 22\n');
    const fetch = githubFetcher(run);
    await fetchOnce([worktree('feature/x')], fetch);
    await fetchOnce([worktree('feature/x')], fetch);
    const sshCalls = calls.filter((c) => c.command === 'ssh');
    expect(sshCalls).toHaveLength(1);
    expect(sshCalls[0]?.args).toEqual(['-G', 'gh-work']);
    expect(ghCalls().map((c) => c.args[3])).toEqual(['github.com', 'github.com']);
  });

  it('asks under push.default upstream for the origin branch a local branch tracks, and keys its status by the local branch', async () => {
    git(repo, 'config', 'push.default', 'upstream');
    git(repo, 'branch', 'wip');
    git(repo, 'config', 'branch.wip.remote', 'origin');
    git(repo, 'config', 'branch.wip.merge', 'refs/heads/feature/x');
    ghReply = answer({ 'feature/x': { ref: [pr(12)] } });
    expect(await fetchOnce([worktree('wip')])).toEqual({ ok: true, prs: [status('wip', 12)] });
    expect(askedBranches(ghCalls()[0])).toEqual(['feature/x']);
  });

  it('asks under push.default upstream once for an origin branch two local branches track, and lists both', async () => {
    git(repo, 'config', 'push.default', 'upstream');
    for (const local of ['a', 'b']) {
      git(repo, 'branch', local);
      git(repo, 'config', `branch.${local}.remote`, 'origin');
      git(repo, 'config', `branch.${local}.merge`, 'refs/heads/feature/x');
    }
    ghReply = answer({ 'feature/x': { ref: [pr(12)] } });
    const outcome = await fetchOnce([worktree('a'), worktree('b')]);
    expect(outcome.ok).toBe(true);
    expect(outcome.ok ? sorted(outcome.prs) : []).toEqual([status('a', 12), status('b', 12)]);
    expect(askedBranches(ghCalls()[0])).toEqual(['feature/x']);
  });

  it('asks for no branch whose remote is not configured, and for its own name of one tracking several branches', async () => {
    git(repo, 'config', 'push.default', 'upstream');
    git(repo, 'branch', 'up');
    git(repo, 'branch', 'multi');
    git(repo, 'config', 'branch.up.remote', 'upstream');
    git(repo, 'config', 'branch.up.merge', 'refs/heads/up');
    git(repo, 'config', 'branch.multi.remote', 'origin');
    git(repo, 'config', 'branch.multi.merge', 'refs/heads/one');
    git(repo, 'config', '--add', 'branch.multi.merge', 'refs/heads/two');
    ghReply = answer({ up: { ref: [pr(1)] }, multi: { ref: [pr(2)] }, one: { ref: [pr(3)] }, plain: { ref: [pr(4)] } });
    const outcome = await fetchOnce([worktree('up'), worktree('multi'), worktree('plain')]);
    expect(outcome.ok ? sorted(outcome.prs) : outcome).toEqual([status('multi', 2), status('plain', 4)]);
    expect(askedBranches(ghCalls()[0])).toEqual(['multi', 'plain']);
  });

  it('lists no status for a detached or bare worktree', async () => {
    ghReply = answer({ main: { ref: [pr(1)] } });
    expect(await fetchOnce([worktree(null), { ...worktree(null, repo), bare: true, detached: false }])).toEqual({ ok: true, prs: [] });
  });
});

describe('githubFetcher: the branch on origin', () => {
  const mainMerged = { main: { ref: [pr(7, { state: 'MERGED' })] } };

  /** Creates `branch` from `origin/main` with tracking, as `git branch --track` does. */
  const trackOriginMain = (branch: string): void => {
    git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    git(repo, 'branch', '--track', branch, 'origin/main');
  };

  const addUpstreamRemote = (): void => {
    git(repo, 'remote', 'add', 'upstream', 'https://github.com/upstream/app.git');
  };

  it.each(['unset', 'simple', 'current', 'matching', 'nothing'])(
    'looks a branch tracking origin/main up by its own name with push.default %s',
    async (pushDefault) => {
      if (pushDefault !== 'unset') git(repo, 'config', 'push.default', pushDefault);
      trackOriginMain('feature/y');
      ghReply = answer(mainMerged);
      expect(await fetchOnce([worktree('feature/y')])).toEqual({ ok: true, prs: [] });
      expect(askedBranches(ghCalls()[0])).toEqual(['feature/y']);
    },
  );

  it.each(['upstream', 'tracking'])(
    "looks a branch tracking origin/main up by its upstream's name with push.default %s, keyed by the local branch",
    async (pushDefault) => {
      git(repo, 'config', 'push.default', pushDefault);
      trackOriginMain('feature/y');
      ghReply = answer(mainMerged);
      expect(await fetchOnce([worktree('feature/y')])).toEqual({ ok: true, prs: [status('feature/y', 7, { state: 'merged' })] });
      expect(askedBranches(ghCalls()[0])).toEqual(['main']);
    },
  );

  it("looks a branch up by its upstream's name with push.default upstream when origin's fetch refspec omits that branch", async () => {
    git(repo, 'config', 'remote.origin.fetch', '+refs/heads/main:refs/remotes/origin/main');
    git(repo, 'config', 'push.default', 'upstream');
    branchWith('wip', { remote: 'origin', merge: 'refs/heads/feature/x' });
    ghReply = answer({ 'feature/x': { ref: [pr(12)] }, wip: { ref: [pr(3)] } });
    expect(await fetchOnce([worktree('wip')])).toEqual({ ok: true, prs: [status('wip', 12)] });
    expect(askedBranches(ghCalls()[0])).toEqual(['feature/x']);
  });

  it('looks a branch with two upstream branches up by its own name with push.default upstream', async () => {
    git(repo, 'config', 'push.default', 'upstream');
    branchWith('multi', { remote: 'origin', merge: 'refs/heads/one' });
    git(repo, 'config', '--add', 'branch.multi.merge', 'refs/heads/two');
    ghReply = answer({ multi: { ref: [pr(2)] }, one: { ref: [pr(3)] }, two: { ref: [pr(4)] } });
    expect(await fetchOnce([worktree('multi')])).toEqual({ ok: true, prs: [status('multi', 2)] });
    expect(askedBranches(ghCalls()[0])).toEqual(['multi']);
  });

  it('looks a branch up by its own name with push.default upstream when its upstream is on another remote and it pushes to origin', async () => {
    addUpstreamRemote();
    git(repo, 'config', 'push.default', 'upstream');
    branchWith('feature/x', { remote: 'upstream', merge: 'refs/heads/main', pushRemote: 'origin' });
    ghReply = answer({ 'feature/x': { ref: [pr(12)] }, main: { ref: [pr(7)] } });
    expect(await fetchOnce([worktree('feature/x')])).toEqual({ ok: true, prs: [status('feature/x', 12)] });
    expect(askedBranches(ghCalls()[0])).toEqual(['feature/x']);
  });

  it.each([['branch.feature/x.pushRemote'], ['remote.pushDefault']])(
    'looks a branch tracking upstream/main up by its own name when %s is origin',
    async (key) => {
      addUpstreamRemote();
      branchWith('feature/x', { remote: 'upstream', merge: 'refs/heads/main' });
      git(repo, 'config', key, 'origin');
      ghReply = answer({ 'feature/x': { ref: [pr(12)] }, main: { ref: [pr(7)] } });
      expect(await fetchOnce([worktree('feature/x')])).toEqual({ ok: true, prs: [status('feature/x', 12)] });
      expect(askedBranches(ghCalls()[0])).toEqual(['feature/x']);
    },
  );

  it.each(['simple', 'nothing'])(
    "looks a branch whose pushRemote is another remote up on that remote's repository, with push.default %s",
    async (pushDefault) => {
      addUpstreamRemote();
      git(repo, 'config', 'push.default', pushDefault);
      branchWith('feature/x', { remote: 'origin', merge: 'refs/heads/feature/x', pushRemote: 'upstream' });
      ghReply = forge({
        prs: [headed(12, 'acme/app', 'feature/x'), headed(9, 'upstream/app', 'feature/x'), headed(1, 'acme/app', 'main')],
      });
      const outcome = await fetchOnce([worktree('main', repo), worktree('feature/x')]);
      expect(outcome.ok ? sorted(outcome.prs) : outcome).toEqual([status('feature/x', 9), status('main', 1)]);
      expect(refsAsked(ghCalls()[0])).toEqual({ 'acme/app': ['main'], 'upstream/app': ['feature/x'] });
    },
  );

  it('lets branch.<b>.pushRemote origin win over remote.pushDefault', async () => {
    addUpstreamRemote();
    git(repo, 'config', 'remote.pushDefault', 'upstream');
    branchWith('feature/x', { remote: 'upstream', merge: 'refs/heads/main', pushRemote: 'origin' });
    ghReply = answer({ 'feature/x': { ref: [pr(12)] } });
    expect(await fetchOnce([worktree('feature/x')])).toEqual({ ok: true, prs: [status('feature/x', 12)] });
    expect(askedBranches(ghCalls()[0])).toEqual(['feature/x']);
  });

  it('looks a branch whose one upstream is no branch up by its own name with push.default upstream', async () => {
    git(repo, 'config', 'push.default', 'upstream');
    branchWith('feature/x', { remote: 'origin', merge: 'refs/tags/v1' });
    ghReply = answer({ 'feature/x': { ref: [pr(12)] } });
    expect(await fetchOnce([worktree('feature/x')])).toEqual({ ok: true, prs: [status('feature/x', 12)] });
    expect(askedBranches(ghCalls()[0])).toEqual(['feature/x']);
  });

  it('looks a branch up on the repository of remote.pushDefault when it is another remote', async () => {
    addUpstreamRemote();
    git(repo, 'config', 'remote.pushDefault', 'upstream');
    branchWith('feature/x', { remote: 'origin', merge: 'refs/heads/feature/x' });
    ghReply = forge({ prs: [headed(12, 'acme/app', 'feature/x'), headed(9, 'upstream/app', 'feature/x')] });
    expect(await fetchOnce([worktree('feature/x')])).toEqual({ ok: true, prs: [status('feature/x', 9)] });
    expect(ghCalls()).toHaveLength(1);
    expect(refsAsked(ghCalls()[0])).toEqual({ 'acme/app': [], 'upstream/app': ['feature/x'] });
  });

  it("looks a branch tracking upstream/feature/x without a push remote up on upstream's repository", async () => {
    addUpstreamRemote();
    branchWith('feature/x', { remote: 'upstream', merge: 'refs/heads/feature/x' });
    ghReply = forge({ prs: [headed(3, 'acme/app', 'feature/x'), headed(9, 'upstream/app', 'feature/x'), headed(1, 'acme/app', 'main')] });
    const outcome = await fetchOnce([worktree('main', repo), worktree('feature/x')]);
    expect(outcome.ok ? sorted(outcome.prs) : outcome).toEqual([status('feature/x', 9), status('main', 1)]);
    expect(refsAsked(ghCalls()[0])).toEqual({ 'acme/app': ['main'], 'upstream/app': ['feature/x'] });
  });

  it('looks a branch without any configuration up by its own name', async () => {
    git(repo, 'branch', 'feature/x');
    ghReply = answer({ 'feature/x': { ref: [pr(12)] } });
    expect(await fetchOnce([worktree('feature/x')])).toEqual({ ok: true, prs: [status('feature/x', 12)] });
    expect(askedBranches(ghCalls()[0])).toEqual(['feature/x']);
  });
});

describe('githubFetcher: outcomes', () => {
  it('succeeds empty without running gh when the repo has no origin', async () => {
    git(repo, 'remote', 'remove', 'origin');
    expect(await fetchOnce([worktree('feature/x')])).toEqual({ ok: true, prs: [] });
    expect(ghCalls()).toHaveLength(0);
  });

  it("succeeds empty without running gh when origin's URL is not a GitHub form", async () => {
    git(repo, 'remote', 'set-url', 'origin', '/srv/git/app.git');
    expect(await fetchOnce([worktree('feature/x')])).toEqual({ ok: true, prs: [] });
    expect(ghCalls()).toHaveLength(0);
  });

  it.each([
    ['gh is missing', { kind: 'missing' }],
    ['gh reports no login (exit 4)', exit(4, '', 'To get started with GitHub CLI, please run:  gh auth login')],
  ] as const)('succeeds empty when %s', async (_name, reply) => {
    ghReply = reply;
    expect(await fetchOnce([worktree('feature/x')])).toEqual({ ok: true, prs: [] });
  });

  it.each([
    ['gh times out', { kind: 'timeout' }, 'timeout'],
    ['gh fails', exit(1, '', 'GraphQL: Something went wrong (repository)'), 'exit'],
    [
      'gh cannot reach GitHub',
      exit(1, '', 'error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com'),
      'network',
    ],
    ['gh prints no JSON', exit(0, 'not json'), 'invalid-json'],
    [
      'gh prints JSON of another shape',
      exit(0, JSON.stringify({ data: { repository: { nameWithOwner: 'acme/app', r0: 5 } } })),
      'invalid-response',
    ],
  ] as const)('fails with %s, carrying only the failure class', async (_name, reply, failure) => {
    ghReply = reply;
    expect(await fetchOnce([worktree('feature/x')])).toEqual({ ok: false, failure });
  });

  it.each([
    ['for-each-ref exits nonzero', isForEachRef, exit(128, '', 'fatal: bad object'), 'exit'],
    ['git config exits 2', isConfigRead, exit(2, '', 'error: invalid key pattern'), 'exit'],
    ['for-each-ref prints malformed output', isForEachRef, exit(0, 'garbage\n'), 'invalid-response'],
    ['git config prints malformed output', isConfigRead, exit(0, 'garbage\0'), 'invalid-response'],
    ['for-each-ref times out', isForEachRef, { kind: 'timeout' }, 'timeout'],
    ['git config times out', isConfigRead, { kind: 'timeout' }, 'timeout'],
  ] as const)('fails without running gh when %s', async (_name, matches, reply, failure) => {
    gitReply = (args) => (matches(args) ? reply : undefined);
    expect(await fetchOnce([worktree('feature/x')])).toEqual({ ok: false, failure });
    expect(ghCalls()).toHaveLength(0);
  });

  it('fails without running gh when push.default is invalid', async () => {
    git(repo, 'branch', 'feature/x');
    git(repo, 'config', 'push.default', 'bogus');
    expect(await fetchOnce([worktree('feature/x')])).toEqual({ ok: false, failure: 'exit' });
    expect(ghCalls()).toHaveLength(0);
  });

  it('treats git config exiting 1 as nothing set', async () => {
    git(repo, 'config', 'push.default', 'upstream');
    git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    git(repo, 'branch', '--track', 'feature/y', 'origin/main');
    gitReply = (args) => (isConfigRead(args) ? exit(1) : undefined);
    ghReply = answer({ 'feature/y': { ref: [pr(12)] } });
    expect(await fetchOnce([worktree('feature/y')])).toEqual({ ok: true, prs: [status('feature/y', 12)] });
    expect(askedBranches(ghCalls()[0])).toEqual(['feature/y']);
  });

  it('fails when a pull request lacks its repository', async () => {
    const node = pr(12);
    delete node.repository;
    ghReply = answer({ 'feature/x': { ref: [node] } });
    expect(await fetchOnce([worktree('feature/x')])).toEqual({ ok: false, failure: 'invalid-response' });
  });

  it('fails when the parent lacks its name', async () => {
    const full = answer({ 'feature/x': { ref: [pr(12)] } });
    ghReply = (body) => {
      const reply = full(body);
      if (reply.kind !== 'exit') return reply;
      const parsed = z
        .object({ data: z.object({ repository: z.object({ parent: z.record(z.string(), z.unknown()) }).loose() }) })
        .parse(JSON.parse(reply.stdout));
      delete parsed.data.repository.parent['nameWithOwner'];
      return exit(0, JSON.stringify(parsed));
    };
    expect(await fetchOnce([worktree('feature/x')])).toEqual({ ok: false, failure: 'invalid-response' });
  });

  it('fails when the response lacks an asked branch', async () => {
    ghReply = exit(0, JSON.stringify({ data: { repository: { nameWithOwner: 'acme/app', parent: null } } }));
    expect(await fetchOnce([worktree('feature/x')])).toEqual({ ok: false, failure: 'invalid-response' });
  });

  it('fails when a pull request URL is not https', async () => {
    ghReply = answer({ 'feature/x': { ref: [pr(12, { url: 'http://github.com/acme/app/pull/12' })] } });
    expect(await fetchOnce([worktree('feature/x')])).toEqual({ ok: false, failure: 'invalid-response' });
  });
});

describe('githubFetcher: which pull request', () => {
  const fetchFor = (known: BranchOnGitHub, options?: { parent?: boolean; nameWithOwner?: string; parentName?: string }) => {
    ghReply = answer({ 'feature/x': known }, options);
    return fetchOnce([worktree('feature/x')]);
  };

  it('lists the pull request of the exact head, into origin or its parent', async () => {
    expect(await fetchFor({ ref: [intoParent(12)] })).toEqual({
      ok: true,
      prs: [status('feature/x', 12, { url: 'https://github.com/upstream/app/pull/12' })],
    });
  });

  it("drops a merged pull request of origin's branch into a fork of origin", async () => {
    const intoFork = pr(7, { state: 'MERGED', url: 'https://github.com/hex-inc/app/pull/7', repository: { nameWithOwner: 'hex-inc/app' } });
    expect(await fetchFor({ ref: [intoFork] })).toEqual({ ok: true, prs: [] });
  });

  it.each([
    ['while the branch exists', []],
    ['after the branch was deleted', null],
  ] as const)('drops a pull request into a fork found by head name %s', async (_name, ref) => {
    const intoFork = pr(7, { repository: { nameWithOwner: 'hex-inc/app' } });
    expect(await fetchFor({ ref: ref === null ? null : [...ref], heads: [intoFork], parentHeads: [intoFork] })).toEqual({
      ok: true,
      prs: [],
    });
  });

  it('drops a pull request into a repository named as the parent when origin is no fork', async () => {
    expect(await fetchFor({ ref: [intoParent(12)] }, { parent: false })).toEqual({ ok: true, prs: [] });
  });

  it('finds a pull request into the parent by head name while the branch exists', async () => {
    expect(await fetchFor({ ref: [], parentHeads: [intoParent(9)] })).toMatchObject({ ok: true, prs: [{ number: 9 }] });
  });

  it.each([
    ['origin', pr(7, { repository: { nameWithOwner: 'ACME/App' } }), {}],
    ['the parent', intoParent(7, { repository: { nameWithOwner: 'upstream/APP' } }), { parentName: 'Upstream/App' }],
  ])('compares the repository with %s ignoring case', async (_name, node, options) => {
    expect(await fetchFor({ ref: [node] }, options)).toMatchObject({ ok: true, prs: [{ number: 7 }] });
  });

  it('finds the pull request into origin behind five newer ones of the same head into other repositories', async () => {
    const foreign = [1, 2, 3, 4, 5].map((n) =>
      pr(n + 1, { repository: { nameWithOwner: `fork${String(n)}/app` }, updatedAt: `2026-11-2${String(n)}T10:00:00Z` }),
    );
    const own = pr(1, { updatedAt: '2026-11-10T10:00:00Z' });
    expect(await fetchFor({ ref: [...foreign, own], heads: [own] })).toEqual({ ok: true, prs: [status('feature/x', 1)] });
  });

  it("ignores another fork's pull request of the same name while the branch exists", async () => {
    expect(await fetchFor({ ref: [], heads: [pr(5, { headRepository: { nameWithOwner: 'other/app' } })] })).toEqual({
      ok: true,
      prs: [],
    });
  });

  it('falls back to head names after the branch was deleted, keeping only heads of origin', async () => {
    const merged = pr(7, { state: 'MERGED' });
    const otherFork = pr(8, { headRepository: { nameWithOwner: 'other/app' }, updatedAt: '2026-11-21T10:00:00Z' });
    expect(await fetchFor({ ref: null, heads: [otherFork, merged] })).toEqual({
      ok: true,
      prs: [status('feature/x', 7, { state: 'merged' })],
    });
  });

  it("finds a deleted branch's pull request into the parent", async () => {
    expect(await fetchFor({ ref: null, parentHeads: [intoParent(9)] })).toEqual({
      ok: true,
      prs: [status('feature/x', 9, { url: 'https://github.com/upstream/app/pull/9' })],
    });
  });

  it('compares head repositories case-insensitively', async () => {
    expect(await fetchFor({ ref: null, heads: [pr(7, { headRepository: { nameWithOwner: 'Acme/App' } })] })).toMatchObject({
      ok: true,
      prs: [{ number: 7 }],
    });
  });

  it.each([
    ['of the exact head', { ref: [pr(7, { headRepository: null })] }],
    ['by head name', { ref: null, heads: [pr(7, { headRepository: null })] }],
  ])('drops pull requests %s whose head repository is gone', async (_name, known: BranchOnGitHub) => {
    expect(await fetchFor(known)).toEqual({ ok: true, prs: [] });
  });

  it('lists none when only another fork has a pull request of that name', async () => {
    const other = { headRepository: { nameWithOwner: 'other/app' } };
    expect(await fetchFor({ ref: null, heads: [pr(5, other)], parentHeads: [pr(6, other)] })).toEqual({ ok: true, prs: [] });
  });

  it('copes with a repository that is no fork', async () => {
    expect(await fetchFor({ ref: null, heads: [pr(7)] }, { parent: false })).toMatchObject({ ok: true, prs: [{ number: 7 }] });
  });

  it('prefers an open pull request over a more recently updated closed one', async () => {
    const closed = pr(2, { state: 'CLOSED', updatedAt: '2026-11-21T10:00:00Z' });
    const open = pr(1, { updatedAt: '2026-11-14T10:00:00Z' });
    expect(await fetchFor({ ref: [closed, open] })).toMatchObject({ ok: true, prs: [{ number: 1, state: 'open' }] });
  });

  it.each([
    ['of the exact head', (prs: PrNode[]): BranchOnGitHub => ({ ref: prs })],
    ['by head name after the branch was deleted', (prs: PrNode[]): BranchOnGitHub => ({ ref: null, heads: prs })],
  ])('finds an open pull request %s behind five more recently updated closed ones', async (_name, known) => {
    const closed = [1, 2, 3, 4, 5].map((n) => pr(n + 1, { state: 'CLOSED', updatedAt: `2026-11-2${String(n)}T10:00:00Z` }));
    const open = pr(1, { updatedAt: '2026-11-10T10:00:00Z' });
    expect(await fetchFor(known([...closed, open]))).toMatchObject({ ok: true, prs: [{ number: 1, state: 'open' }] });
  });

  it('counts a draft as open', async () => {
    const closed = pr(2, { state: 'CLOSED', updatedAt: '2026-11-21T10:00:00Z' });
    const draft = pr(1, { isDraft: true, updatedAt: '2026-11-14T10:00:00Z' });
    expect(await fetchFor({ ref: [closed, draft] })).toMatchObject({ ok: true, prs: [{ number: 1, state: 'draft' }] });
  });

  it('takes the most recently updated open one across origin and its parent', async () => {
    const older = pr(1, { updatedAt: '2026-11-10T10:00:00Z' });
    const newer = intoParent(2, { updatedAt: '2026-11-15T10:00:00Z' });
    expect(await fetchFor({ ref: null, heads: [older], parentHeads: [newer] })).toMatchObject({ ok: true, prs: [{ number: 2 }] });
  });

  it('takes the most recently updated one when none is open', async () => {
    const merged = pr(1, { state: 'MERGED', updatedAt: '2026-11-20T10:00:00Z' });
    const closed = pr(2, { state: 'CLOSED', updatedAt: '2026-11-21T10:00:00Z' });
    expect(await fetchFor({ ref: [closed, merged] })).toMatchObject({ ok: true, prs: [{ number: 2, state: 'closed' }] });
  });

  it('lists only branches that have a pull request', async () => {
    ghReply = answer({ 'feature/x': { ref: [pr(12)] } });
    expect(await fetchOnce([worktree('feature/x'), worktree('fix/y')])).toEqual({ ok: true, prs: [status('feature/x', 12)] });
  });
});

const FORK = 'https://github.com/forker/app.git';

/** Creates `branch` with `branch.<branch>.*` set from `config`. */
const branchWith = (branch: string, config: Readonly<Record<string, string>> = {}): void => {
  git(repo, 'branch', branch);
  for (const [key, value] of Object.entries(config)) git(repo, 'config', `branch.${branch}.${key}`, value);
};

const getUrlRemotes = (): string[] =>
  calls
    .filter((c) => c.command === 'git' && c.args[0] === 'remote' && c.args[1] === 'get-url')
    .map((c) => c.args.at(-1) ?? '')
    .sort((a, b) => a.localeCompare(b));

describe('buildQuery: push repositories', () => {
  const head = (repository: string, branch: string): { repository: { owner: string; name: string }; branch: string } => {
    const [owner = '', name = ''] = repository.split('/');
    return { repository: { owner, name }, branch };
  };
  const heads = [
    head('acme/app', 'main'),
    head('forker/app', 'feature/x'),
    head('Forker/App', 'wip'),
    head('other/app', 'feature/x'),
    head('ACME/app', 'fix/y'),
  ];
  const build = (): { built: GraphqlBody; blocks: QueriedBlock[]; forks: QueriedBlock[] } => {
    const built = buildQuery({ owner: 'acme', name: 'app' }, heads);
    const blocks = parseQuery(built);
    return { built, blocks, forks: blocks.filter((b) => b.alias !== null) };
  };
  const names = (lookups: readonly Lookup[], openOnly: boolean): string[] =>
    lookups
      .filter((l) => l[2] === openOnly)
      .map((l) => l[1])
      .sort((a, b) => a.localeCompare(b));

  it("adds one named block per distinct fork, asking each by ref only for the branches pushed to it, and origin's for its own", () => {
    const { built, blocks, forks } = build();
    expect(refsOf(built)).toEqual({ 'acme/app': ['fix/y', 'main'], 'forker/app': ['feature/x', 'wip'], 'other/app': ['feature/x'] });
    expect(blocks.filter((b) => b.alias === null).map((b) => b.repository)).toEqual(['acme/app']);
    expect(forks.map((b) => b.alias)).toEqual([expect.stringMatching(/^f\d+$/), expect.stringMatching(/^f\d+$/)]);
    expect(new Set(forks.map((b) => b.alias)).size).toBe(2);
    expect(blocks.every((b) => b.named)).toBe(true);
  });

  it('asks by head name once per distinct pushed name, on origin and its parent only', () => {
    const { blocks, forks } = build();
    const distinct = ['feature/x', 'fix/y', 'main', 'wip'];
    const [origin] = blocks.filter((b) => b.alias === null);
    for (const lookups of [origin?.heads ?? [], origin?.parent ?? []]) {
      expect(names(lookups, false)).toEqual(distinct);
      expect(names(lookups, true)).toEqual(distinct);
    }
    for (const fork of forks) {
      expect(fork.heads).toEqual([]);
      expect(fork.parent).toBeNull();
    }
  });

  it('declares every variable it uses and uses every variable it declares', () => {
    const { built } = build();
    const declared = [...(/^query\(([^)]*)\)/.exec(built.query)?.[1] ?? '').matchAll(/\$(\w+): String!/g)].map(([, v]) => v);
    const used = new Set([...built.query.slice(built.query.indexOf('{')).matchAll(/\$(\w+)/g)].map(([, v]) => v));
    expect(new Set(declared)).toEqual(used);
    expect(new Set(Object.keys(built.variables))).toEqual(used);
  });
});

describe('githubFetcher: the push remote', () => {
  beforeEach(() => {
    git(repo, 'remote', 'add', 'fork', FORK);
  });

  it("looks a branch whose remote is a fork up as the fork's branch of its own name, keyed by the local branch", async () => {
    const branch = 'forker/graphql-parameters';
    branchWith(branch, { remote: 'fork', merge: `refs/heads/${branch}` });
    ghReply = forge({ prs: [headed(768, 'forker/app', branch), headed(3, 'acme/app', branch)] });
    expect(await fetchOnce([worktree(branch)])).toEqual({ ok: true, prs: [status(branch, 768)] });
    expect(refsAsked(ghCalls()[0])).toEqual({ 'acme/app': [], 'forker/app': [branch] });
  });

  it.each([['branch.feature/x.pushRemote'], ['remote.pushDefault']])(
    'looks a branch tracking origin up on the fork when %s names it',
    async (key) => {
      branchWith('feature/x', { remote: 'origin', merge: 'refs/heads/feature/x' });
      git(repo, 'config', key, 'fork');
      ghReply = forge({ prs: [headed(9, 'forker/app', 'feature/x'), headed(3, 'acme/app', 'feature/x')] });
      expect(await fetchOnce([worktree('feature/x')])).toEqual({ ok: true, prs: [status('feature/x', 9)] });
      expect(refsAsked(ghCalls()[0])).toEqual({ 'acme/app': [], 'forker/app': ['feature/x'] });
    },
  );

  it.each(['upstream', 'tracking'])(
    "looks a branch tracking the fork up as the fork's upstream name with push.default %s",
    async (mode) => {
      git(repo, 'config', 'push.default', mode);
      branchWith('wip', { remote: 'fork', merge: 'refs/heads/feature/x' });
      ghReply = forge({ prs: [headed(9, 'forker/app', 'feature/x'), headed(4, 'forker/app', 'wip'), headed(3, 'acme/app', 'feature/x')] });
      expect(await fetchOnce([worktree('wip')])).toEqual({ ok: true, prs: [status('wip', 9)] });
      expect(refsAsked(ghCalls()[0])).toEqual({ 'acme/app': [], 'forker/app': ['feature/x'] });
    },
  );

  it('looks a branch up by its own name on its push remote with push.default upstream when it tracks another remote', async () => {
    git(repo, 'config', 'push.default', 'upstream');
    branchWith('wip', { remote: 'origin', merge: 'refs/heads/feature/x', pushRemote: 'fork' });
    ghReply = forge({ prs: [headed(4, 'forker/app', 'wip'), headed(9, 'forker/app', 'feature/x'), headed(3, 'acme/app', 'feature/x')] });
    expect(await fetchOnce([worktree('wip')])).toEqual({ ok: true, prs: [status('wip', 4)] });
    expect(refsAsked(ghCalls()[0])).toEqual({ 'acme/app': [], 'forker/app': ['wip'] });
  });
});

describe('githubFetcher: the push repository', () => {
  it("reads the URL of each distinct push remote of a worktree's branch once, within 5 s, and origin's only once", async () => {
    git(repo, 'remote', 'add', 'fork', FORK);
    git(repo, 'remote', 'add', 'fork2', 'https://github.com/second/app.git');
    git(repo, 'remote', 'add', 'unused', 'https://github.com/unused/app.git');
    branchWith('a', { pushRemote: 'fork' });
    branchWith('b', { pushRemote: 'fork' });
    branchWith('c', { pushRemote: 'fork2' });
    branchWith('d', { pushRemote: 'unused' });
    ghReply = forge();
    const abort = new AbortController();
    expect(await githubFetcher(run)(repo, [worktree('main', repo), worktree('a'), worktree('b'), worktree('c')], abort.signal)).toEqual({
      ok: true,
      prs: [],
    });
    expect(getUrlRemotes()).toEqual(['fork', 'fork2', 'origin']);
    for (const call of calls.filter((c) => c.command === 'git')) {
      expect(call.options.timeoutMs).toBe(5000);
      expect(call.options.signal).toBe(abort.signal);
    }
    expect(refsAsked(ghCalls()[0])).toEqual({ 'acme/app': ['main'], 'forker/app': ['a', 'b'], 'second/app': ['c'] });
  });

  it.each(['nosuch', '--all'])('lists nothing for a branch whose push remote %s is not configured, and the others', async (remote) => {
    git(repo, 'config', '--', 'branch.feature/x.pushRemote', remote);
    git(repo, 'branch', 'feature/x');
    ghReply = forge({ prs: [headed(1, 'acme/app', 'main'), headed(3, 'acme/app', 'feature/x')] });
    expect(await fetchOnce([worktree('main', repo), worktree('feature/x')])).toEqual({ ok: true, prs: [status('main', 1)] });
    expect(refsAsked(ghCalls()[0])).toEqual({ 'acme/app': ['main'] });
  });

  it('passes every remote to git remote get-url after --', async () => {
    git(repo, 'remote', 'add', 'fork', FORK);
    branchWith('feature/x', { pushRemote: 'fork' });
    ghReply = forge();
    await fetchOnce([worktree('main', repo), worktree('feature/x')]);
    const getUrls = calls.filter((c) => c.command === 'git' && c.args[1] === 'get-url').map((c) => c.args);
    expect(getUrls).toEqual([
      ['remote', 'get-url', '--', 'origin'],
      ['remote', 'get-url', '--', 'fork'],
    ]);
  });

  it.each([
    ['exits 1', exit(1, '', 'error: something'), 'exit'],
    ['exits 128', exit(128, '', 'fatal: bad config'), 'exit'],
    ['times out', { kind: 'timeout' }, 'timeout'],
  ] as const)("fails without running gh when reading a push remote's URL %s", async (_name, reply, failure) => {
    git(repo, 'remote', 'add', 'fork', FORK);
    branchWith('feature/x', { pushRemote: 'fork' });
    gitReply = (args) => (isGetUrl('fork')(args) ? reply : undefined);
    expect(await fetchOnce([worktree('main', repo), worktree('feature/x')])).toEqual({ ok: false, failure });
    expect(ghCalls()).toHaveLength(0);
  });

  it.each([
    ['no GitHub form', '/srv/git/app.git'],
    ['another host', 'https://gitlab.com/forker/app'],
    ['another GitHub host', 'https://github.example.com/forker/app.git'],
  ])('lists nothing for a branch whose push remote has %s, and asks nothing of it', async (_name, url) => {
    git(repo, 'remote', 'add', 'fork', url);
    branchWith('feature/x', { pushRemote: 'fork' });
    ghReply = forge({ prs: [headed(1, 'acme/app', 'main'), headed(9, 'forker/app', 'feature/x')] });
    expect(await fetchOnce([worktree('main', repo), worktree('feature/x')])).toEqual({ ok: true, prs: [status('main', 1)] });
    expect(refsAsked(ghCalls()[0])).toEqual({ 'acme/app': ['main'] });
  });

  it("keeps a push remote on origin's host compared ignoring case", async () => {
    git(repo, 'remote', 'add', 'fork', 'https://GitHub.com/forker/app.git');
    branchWith('feature/x', { pushRemote: 'fork' });
    ghReply = forge({ prs: [headed(9, 'forker/app', 'feature/x')] });
    expect(await fetchOnce([worktree('feature/x')])).toEqual({ ok: true, prs: [status('feature/x', 9)] });
  });

  it.each([
    ['github.com', [status('feature/x', 9)]],
    ['gitlab.com', []],
  ] as const)("resolves a push remote's SSH host alias through ssh -G to %s, keeping it only on origin's host", async (resolved, prs) => {
    git(repo, 'remote', 'add', 'fork', 'git@gh-fork:forker/app.git');
    branchWith('feature/x', { pushRemote: 'fork' });
    sshReply = (host) => (host === 'gh-fork' ? exit(0, `user git\nhostname ${resolved}\n`) : exit(255, '', 'ssh: unexpected'));
    ghReply = forge({ prs: [headed(9, 'forker/app', 'feature/x')] });
    expect(await fetchOnce([worktree('feature/x')])).toEqual({ ok: true, prs });
    expect(calls.filter((c) => c.command === 'ssh').map((c) => c.args)).toEqual([['-G', 'gh-fork']]);
    expect(ghCalls().some((call) => 'forker/app' in refsAsked(call))).toBe(prs.length > 0);
  });

  it("looks a branch up on its push remote's URL repository, not its pushurl's", async () => {
    git(repo, 'remote', 'add', 'fork', FORK);
    git(repo, 'config', 'remote.fork.pushurl', 'https://github.com/elsewhere/app.git');
    branchWith('feature/x', { pushRemote: 'fork' });
    ghReply = forge({ prs: [headed(9, 'forker/app', 'feature/x'), headed(4, 'elsewhere/app', 'feature/x')] });
    expect(await fetchOnce([worktree('feature/x')])).toEqual({ ok: true, prs: [status('feature/x', 9)] });
    expect(refsAsked(ghCalls()[0])).toEqual({ 'acme/app': [], 'forker/app': ['feature/x'] });
  });

  it("lists origin's branches when origin's pushurl is no_push", async () => {
    git(repo, 'config', 'remote.origin.pushurl', 'no_push');
    ghReply = forge({ prs: [headed(1, 'acme/app', 'main')] });
    expect(await fetchOnce([worktree('main', repo)])).toEqual({ ok: true, prs: [status('main', 1)] });
  });

  it("compares a push remote's host with the host origin's SSH alias resolves to", async () => {
    git(repo, 'remote', 'set-url', 'origin', 'git@gh-work:acme/app.git');
    git(repo, 'remote', 'add', 'fork', FORK);
    branchWith('feature/x', { pushRemote: 'fork' });
    sshReply = (host) => (host === 'gh-work' ? exit(0, 'hostname github.com\n') : exit(255, '', 'ssh: unexpected'));
    ghReply = forge({ prs: [headed(9, 'forker/app', 'feature/x')] });
    expect(await fetchOnce([worktree('feature/x')])).toEqual({ ok: true, prs: [status('feature/x', 9)] });
  });

  it("folds a push remote naming origin's repository, ignoring case, into origin's block", async () => {
    git(repo, 'remote', 'add', 'mine', 'https://github.com/ACME/App.git');
    branchWith('feature/x', { pushRemote: 'mine' });
    ghReply = forge({ prs: [headed(12, 'acme/app', 'feature/x')] });
    expect(await fetchOnce([worktree('feature/x')])).toEqual({ ok: true, prs: [status('feature/x', 12)] });
    expect(refsAsked(ghCalls()[0])).toEqual({ 'acme/app': ['feature/x'] });
  });

  it('asks one block for two push remotes naming the same fork', async () => {
    git(repo, 'remote', 'add', 'fork', FORK);
    git(repo, 'remote', 'add', 'again', 'git@github.com:Forker/App.git');
    sshReply = exit(0, 'hostname github.com\n');
    branchWith('a', { pushRemote: 'fork' });
    branchWith('b', { pushRemote: 'again' });
    ghReply = forge({ prs: [headed(1, 'forker/app', 'a'), headed(2, 'forker/app', 'b')] });
    const outcome = await fetchOnce([worktree('a'), worktree('b')]);
    expect(outcome.ok ? sorted(outcome.prs) : outcome).toEqual([status('a', 1), status('b', 2)]);
    expect(refsAsked(ghCalls()[0])).toEqual({ 'acme/app': [], 'forker/app': ['a', 'b'] });
  });
});

describe('githubFetcher: candidates on a push repository', () => {
  beforeEach(() => {
    git(repo, 'remote', 'add', 'fork', FORK);
    branchWith('feature/x', { pushRemote: 'fork' });
  });

  const fetchFor = (world: Forge) => {
    ghReply = forge(world);
    return fetchOnce([worktree('feature/x')]);
  };

  it("finds the fork's pull request into origin by its ref", async () => {
    expect(await fetchFor({ prs: [headed(9, 'forker/app', 'feature/x')] })).toEqual({ ok: true, prs: [status('feature/x', 9)] });
  });

  it("finds the fork's merged pull request into origin by head name after the fork's branch was deleted", async () => {
    expect(await fetchFor({ prs: [headed(9, 'forker/app', 'feature/x', { state: 'MERGED' })], deleted: ['forker/app:feature/x'] })).toEqual(
      { ok: true, prs: [status('feature/x', 9, { state: 'merged' })] },
    );
  });

  it.each([
    ['by its ref', []],
    ["by head name after the fork's branch was deleted", ['forker/app:feature/x']],
  ])("finds the fork's pull request into origin's parent %s", async (_name, deleted) => {
    const intoUpstream = headed(9, 'forker/app', 'feature/x', {
      url: 'https://github.com/upstream/app/pull/9',
      repository: { nameWithOwner: 'upstream/app' },
    });
    expect(await fetchFor({ prs: [intoUpstream], deleted })).toEqual({
      ok: true,
      prs: [status('feature/x', 9, { url: 'https://github.com/upstream/app/pull/9' })],
    });
  });

  it.each([
    ["origin's", 'acme/app'],
    ["another fork's", 'other/app'],
  ])('lists no pull request of %s same-named branch for a branch pushed to the fork', async (_name, head) => {
    expect(await fetchFor({ prs: [headed(3, head, 'feature/x')] })).toEqual({ ok: true, prs: [] });
    expect(await fetchFor({ prs: [headed(3, head, 'feature/x')], deleted: ['forker/app:feature/x'] })).toEqual({ ok: true, prs: [] });
  });

  it("drops the fork's pull request into a repository other than origin or its parent", async () => {
    const intoFork = headed(9, 'forker/app', 'feature/x', { repository: { nameWithOwner: 'forker/app' } });
    expect(await fetchFor({ prs: [intoFork] })).toEqual({ ok: true, prs: [] });
  });

  it('gives each of two branches pushed as feature/x, to origin and to the fork, its own pull request', async () => {
    git(repo, 'config', 'push.default', 'upstream');
    branchWith('wip', { remote: 'fork', merge: 'refs/heads/feature/x' });
    git(repo, 'config', 'branch.feature/x.pushRemote', 'origin');
    ghReply = forge({ prs: [headed(3, 'acme/app', 'feature/x'), headed(9, 'forker/app', 'feature/x')] });
    const outcome = await fetchOnce([worktree('feature/x'), worktree('wip')]);
    expect(outcome.ok ? sorted(outcome.prs) : outcome).toEqual([status('feature/x', 3), status('wip', 9)]);
    expect(refsAsked(ghCalls()[0])).toEqual({ 'acme/app': ['feature/x'], 'forker/app': ['feature/x'] });
  });

  it("finds the fork's pull request behind five newer ones into origin headed by other forks' same-named branch", async () => {
    git(repo, 'config', 'branch.main.pushRemote', 'fork');
    const foreign = [1, 2, 3, 4, 5].map((n) =>
      headed(n + 1, `other${String(n)}/app`, 'main', { updatedAt: `2026-11-2${String(n)}T10:00:00Z` }),
    );
    ghReply = forge({ prs: [...foreign, headed(1, 'forker/app', 'main', { updatedAt: '2026-11-10T10:00:00Z' })] });
    expect(await fetchOnce([worktree('main', repo)])).toEqual({ ok: true, prs: [status('main', 1)] });
  });

  it.each([
    ['by its ref', []],
    ['by head name', ['Forker/App:feature/x']],
  ])('compares a renamed fork by the name GitHub returns, ignoring case, %s', async (_name, deleted) => {
    git(repo, 'remote', 'set-url', 'fork', 'https://github.com/forker/old-app.git');
    const world = { prs: [headed(9, 'forker/APP', 'feature/x')], renamed: { 'forker/old-app': 'Forker/App' }, deleted };
    expect(await fetchFor(world)).toEqual({ ok: true, prs: [status('feature/x', 9)] });
  });
});

describe('githubFetcher: a push repository GitHub does not resolve', () => {
  beforeEach(() => {
    git(repo, 'remote', 'add', 'gone', 'https://github.com/gone/app.git');
    git(repo, 'remote', 'add', 'fork', FORK);
    branchWith('lost', { pushRemote: 'gone' });
    branchWith('feature/x', { pushRemote: 'fork' });
  });

  const prs = [headed(12, 'acme/app', 'main'), headed(9, 'forker/app', 'feature/x'), headed(5, 'acme/app', 'lost')];
  const all = [worktree('main', repo), worktree('lost'), worktree('feature/x')];
  const message = 'Something went wrong while executing your query.';

  it("succeeds without that fork's branches, listing the others", async () => {
    ghReply = forge({ prs, unresolved: ['gone/app'] });
    const outcome = await fetchOnce(all);
    expect(ghCalls()).toHaveLength(1);
    expect(outcome.ok ? sorted(outcome.prs) : outcome).toEqual([status('feature/x', 9), status('main', 12)]);
  });

  it("succeeds without a fork's branches when GitHub forbids that fork", async () => {
    ghReply = forge({ prs, errors: (aliasOf) => [{ type: 'FORBIDDEN', path: [aliasOf('forker/app')], message }] });
    const outcome = await fetchOnce(all);
    expect(outcome.ok ? sorted(outcome.prs) : outcome).toEqual([status('main', 12)]);
  });

  it.each([
    ['inside its block', (alias: string): unknown => ({ type: 'FORBIDDEN', path: [alias, 'r0'], message })],
    ['of another type', (alias: string): unknown => ({ type: 'INTERNAL', path: [alias], message })],
    ['without a type', (alias: string): unknown => ({ path: [alias], message })],
    ['with a null path segment', (alias: string): unknown => ({ type: 'NOT_FOUND', path: [alias, null], message })],
  ])("fails with exit on a fork's error %s", async (_name, error) => {
    ghReply = forge({ prs, errors: (aliasOf) => [error(aliasOf('forker/app'))] });
    expect(await fetchOnce(all)).toEqual({ ok: false, failure: 'exit' });
  });

  it.each([
    [
      "on origin's block",
      (aliasOf: (r: string) => string): unknown[] => [notFound(aliasOf('gone/app'), 'gone/app'), { message, path: ['repository'] }],
    ],
    ['without a path', (aliasOf: (r: string) => string): unknown[] => [notFound(aliasOf('gone/app'), 'gone/app'), { message }]],
    ['with an empty path', (): unknown[] => [{ message, path: [] }]],
    ['with a path that is no array', (aliasOf: (r: string) => string): unknown[] => [{ message, path: aliasOf('gone/app') }]],
    [
      'with a path merely starting with a fork alias',
      (aliasOf: (r: string) => string): unknown[] => [{ message, path: [`${aliasOf('gone/app')}x`] }],
    ],
  ])('fails with exit on an error %s', async (_name, errors) => {
    ghReply = forge({ prs, unresolved: ['gone/app'], errors });
    expect(await fetchOnce(all)).toEqual({ ok: false, failure: 'exit' });
  });

  it.each([
    ['no JSON', 'not json'],
    ['JSON without data', JSON.stringify({ errors: [{ type: 'NOT_FOUND', path: ['f0'], message }] })],
  ])('fails with exit when gh exits 1 printing %s', async (_name, stdout) => {
    ghReply = exit(1, stdout, 'gh: Could not resolve to a Repository\n');
    expect(await fetchOnce(all)).toEqual({ ok: false, failure: 'exit' });
  });

  it('fails with exit when gh exits 1 reporting an error on a fork alias the query has none of', async () => {
    ghReply = forge({ prs, errors: () => [{ type: 'NOT_FOUND', path: ['f0'], message }] });
    expect(await fetchOnce([worktree('main', repo)])).toEqual({ ok: false, failure: 'exit' });
  });
});

describe('githubFetcher: mapping', () => {
  const mapped = async (fields: Partial<PrNode>): Promise<PrStatus | undefined> => {
    ghReply = answer({ 'feature/x': { ref: [pr(12, fields)] } });
    const outcome = await fetchOnce([worktree('feature/x')]);
    return outcome.ok ? outcome.prs[0] : undefined;
  };

  it.each([
    [{ state: 'MERGED' }, 'merged'],
    [{ state: 'CLOSED' }, 'closed'],
    [{ state: 'OPEN', isDraft: true }, 'draft'],
    [{ state: 'OPEN', isDraft: false }, 'open'],
  ] as const)('maps %o to state %s', async (fields, state) => {
    expect(await mapped(fields)).toMatchObject({ state });
  });

  it.each([
    ['FAILURE', 'failing'],
    ['ERROR', 'failing'],
    ['PENDING', 'pending'],
    ['EXPECTED', 'pending'],
    ['SUCCESS', 'passing'],
    [null, 'none'],
  ] as const)('maps check rollup %s to checks %s', async (rollup, checks) => {
    expect(await mapped(withChecks(rollup))).toMatchObject({ checks });
  });

  it('maps a head without commits to checks none', async () => {
    expect(await mapped({ commits: { nodes: [] } })).toMatchObject({ checks: 'none' });
  });

  it.each([
    ['CONFLICTING', true],
    ['MERGEABLE', false],
    ['UNKNOWN', false],
  ] as const)('maps mergeable %s to conflicts %s', async (mergeable, conflicts) => {
    expect(await mapped({ mergeable })).toMatchObject({ conflicts });
  });

  it.each([
    ['APPROVED', 'approved'],
    ['CHANGES_REQUESTED', 'changes-requested'],
    ['REVIEW_REQUIRED', 'review-required'],
    [null, null],
  ] as const)('maps review decision %s to %s', async (reviewDecision, review) => {
    expect(await mapped({ reviewDecision })).toMatchObject({ review });
  });

  it('carries the number and URL', async () => {
    expect(await mapped({ number: 4294967295, url: 'https://github.com/acme/app/pull/4294967295' })).toMatchObject({
      number: 4294967295,
      url: 'https://github.com/acme/app/pull/4294967295',
    });
  });
});

describe('githubFetcher: a branch with nothing configured', () => {
  /** Creates the remote-tracking branch `branch` of `remote`. */
  const tracked = (remote: string, branch: string): void => {
    git(repo, 'update-ref', `refs/remotes/${remote}/${branch}`, 'HEAD');
  };

  const gitCalls = (is: (args: readonly string[]) => boolean): Call[] => calls.filter((c) => c.command === 'git' && is(c.args));

  it("is looked up on the one other remote that has its remote-tracking branch, as that fork's branch", async () => {
    const branch = 'anismiles/cli-format-box';
    git(repo, 'remote', 'add', 'anismiles', 'https://github.com/anismiles/slayer.git');
    git(repo, 'branch', branch);
    tracked('anismiles', branch);
    ghReply = forge({ prs: [headed(882, 'anismiles/slayer', branch), headed(3, 'acme/app', branch)] });
    expect(await fetchOnce([worktree(branch)])).toEqual({ ok: true, prs: [status(branch, 882)] });
    expect(refsAsked(ghCalls()[0])).toEqual({ 'acme/app': [], 'anismiles/slayer': [branch] });
  });

  it('is looked up on origin when two other remotes have its remote-tracking branch', async () => {
    git(repo, 'remote', 'add', 'fork-a', 'https://github.com/forka/app.git');
    git(repo, 'remote', 'add', 'fork-b', 'https://github.com/forkb/app.git');
    git(repo, 'branch', 'feature/x');
    tracked('fork-a', 'feature/x');
    tracked('fork-b', 'feature/x');
    ghReply = forge({ prs: [headed(9, 'forka/app', 'feature/x')] });
    expect(await fetchOnce([worktree('feature/x')])).toEqual({ ok: true, prs: [] });
    expect(refsAsked(ghCalls()[0])).toEqual({ 'acme/app': ['feature/x'] });
  });

  it('is looked up on origin when no remote has its remote-tracking branch', async () => {
    git(repo, 'remote', 'add', 'fork', FORK);
    git(repo, 'branch', 'feature/x');
    ghReply = forge({ prs: [headed(9, 'forker/app', 'feature/x')] });
    expect(await fetchOnce([worktree('feature/x')])).toEqual({ ok: true, prs: [] });
    expect(refsAsked(ghCalls()[0])).toEqual({ 'acme/app': ['feature/x'] });
  });

  it('is looked up on origin when origin and a fork have its remote-tracking branch', async () => {
    git(repo, 'remote', 'add', 'fork', FORK);
    git(repo, 'branch', 'feature/x');
    tracked('origin', 'feature/x');
    tracked('fork', 'feature/x');
    ghReply = forge({ prs: [headed(3, 'acme/app', 'feature/x'), headed(9, 'forker/app', 'feature/x')] });
    expect(await fetchOnce([worktree('feature/x')])).toEqual({ ok: true, prs: [status('feature/x', 3)] });
    expect(refsAsked(ghCalls()[0])).toEqual({ 'acme/app': ['feature/x'] });
  });

  it('stays on its configured remote when another remote has its remote-tracking branch', async () => {
    git(repo, 'remote', 'add', 'fork', FORK);
    branchWith('feature/x', { remote: 'origin', merge: 'refs/heads/feature/x' });
    tracked('fork', 'feature/x');
    ghReply = forge({ prs: [headed(9, 'forker/app', 'feature/x')] });
    expect(await fetchOnce([worktree('feature/x')])).toEqual({ ok: true, prs: [] });
    expect(refsAsked(ghCalls()[0])).toEqual({ 'acme/app': ['feature/x'] });
  });

  it('is looked up on origin when a remote only has a remote-tracking branch of a longer name ending in its name', async () => {
    git(repo, 'remote', 'add', 'a', 'https://github.com/aowner/app.git');
    git(repo, 'branch', 'b');
    tracked('a', 'x/b');
    ghReply = forge({ prs: [headed(9, 'aowner/app', 'b'), headed(4, 'aowner/app', 'x/b')] });
    expect(await fetchOnce([worktree('b')])).toEqual({ ok: true, prs: [] });
    expect(refsAsked(ghCalls()[0])).toEqual({ 'acme/app': ['b'] });
  });

  it('lists nothing, and asks nothing of the remote, when the remote found is on another host', async () => {
    git(repo, 'remote', 'add', 'lab', 'https://gitlab.com/acme/app');
    git(repo, 'branch', 'feature/x');
    tracked('lab', 'feature/x');
    ghReply = forge({ prs: [headed(1, 'acme/app', 'main'), headed(3, 'acme/app', 'feature/x')] });
    expect(await fetchOnce([worktree('main', repo), worktree('feature/x')])).toEqual({ ok: true, prs: [status('main', 1)] });
    expect(refsAsked(ghCalls()[0])).toEqual({ 'acme/app': ['main'] });
  });

  it('costs one gh run, one ref listing and one configuration read beside a branch pushed to origin', async () => {
    git(repo, 'remote', 'add', 'fork', FORK);
    git(repo, 'branch', 'feature/x');
    tracked('fork', 'feature/x');
    ghReply = forge({ prs: [headed(1, 'acme/app', 'main'), headed(9, 'forker/app', 'feature/x')] });
    const outcome = await fetchOnce([worktree('main', repo), worktree('feature/x')]);
    expect(outcome.ok ? sorted(outcome.prs) : outcome).toEqual([status('feature/x', 9), status('main', 1)]);
    expect(ghCalls()).toHaveLength(1);
    expect(gitCalls(isForEachRef)).toHaveLength(1);
    expect(gitCalls(isConfigRead)).toHaveLength(1);
    expect(getUrlRemotes()).toEqual(['fork', 'origin']);
  });
});

describe('githubFetcher: a response captured from GitHub', () => {
  const FORK_BRANCH = 'anismiles/graphql-parameters';
  const ORIGIN_BRANCH = 'egor/dev-2680-a-query-variable-with-no-value-and-no-default';
  const merged = (branch: string, number: number): PrStatus => ({
    branch,
    number,
    url: `https://github.com/MotleyAI/slayer/pull/${String(number)}`,
    state: 'merged',
    checks: 'passing',
    conflicts: false,
    review: null,
  });

  beforeEach(() => {
    git(repo, 'remote', 'set-url', 'origin', 'git@github.com:MotleyAI/slayer.git');
    git(repo, 'remote', 'add', 'anismiles', 'https://github.com/anismiles/slayer.git');
    git(repo, 'remote', 'add', 'gone', 'https://github.com/anismiles/wtd-no-such-repo.git');
    git(repo, 'config', 'push.default', 'upstream');
    branchWith(FORK_BRANCH, { remote: 'anismiles', merge: `refs/heads/${FORK_BRANCH}` });
    branchWith('lost', { remote: 'gone', merge: `refs/heads/${FORK_BRANCH}` });
    sshReply = exit(0, 'hostname github.com\n');
  });

  const captured = (file: string): string => readFileSync(join(import.meta.dirname, file), 'utf8');

  it("parses it into each branch status, a fork branch's included", async () => {
    ghReply = exit(0, captured('github-capture.json'));
    const branches = [FORK_BRANCH, ORIGIN_BRANCH, 'wtd-no-such-branch'];
    expect(await fetchOnce(branches.map((b) => worktree(b)))).toEqual({
      ok: true,
      prs: [merged(FORK_BRANCH, 768), merged(ORIGIN_BRANCH, 779)],
    });
    expect(refsAsked(ghCalls()[0])).toEqual({
      'motleyai/slayer': [ORIGIN_BRANCH, 'wtd-no-such-branch'],
      'anismiles/slayer': [FORK_BRANCH],
    });
  });

  it('parses one with a push repository GitHub does not resolve, listing the other branches', async () => {
    ghReply = exit(
      1,
      captured('github-capture-unresolved.json'),
      "gh: Could not resolve to a Repository with the name 'anismiles/wtd-no-such-repo'.\n",
    );
    const branches = [FORK_BRANCH, ORIGIN_BRANCH, 'wtd-no-such-branch', 'lost'];
    expect(await fetchOnce(branches.map((b) => worktree(b)))).toEqual({
      ok: true,
      prs: [merged(FORK_BRANCH, 768), merged(ORIGIN_BRANCH, 779)],
    });
    expect(refsAsked(ghCalls()[0])).toMatchObject({ 'anismiles/wtd-no-such-repo': [FORK_BRANCH] });
  });
});
