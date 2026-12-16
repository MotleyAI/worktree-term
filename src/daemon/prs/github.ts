import { z } from 'zod';
import { prStatusSchema, type PrStatus, type Worktree } from '../../protocol/index.js';
import type { Runner, RunOutcome } from './run.js';

/** Why a refresh failed; it keeps the last statuses. */
export type FailureClass = 'timeout' | 'exit' | 'network' | 'invalid-json' | 'invalid-response';

export type FetchOutcome = { ok: true; prs: PrStatus[] } | { ok: false; failure: FailureClass };

/** Fetches the pull request statuses of `worktrees` of `repo`. */
export type Fetch = (repo: string, worktrees: readonly Worktree[], signal: AbortSignal) => Promise<FetchOutcome>;

export interface Origin {
  host: string;
  owner: string;
  name: string;
  /** Whether `host` may be an SSH alias. */
  ssh: boolean;
}

const GH_MS = 20_000;
const OTHER_MS = 5000;

const SEGMENT = String.raw`[\w.-]+`;
const REPO_PATH = String.raw`(${SEGMENT})/(${SEGMENT}?)(?:\.git)?/?`;
const HTTPS = new RegExp(String.raw`^https://(?:[^@/]+@)?([^@/:]+)(?::\d+)?/${REPO_PATH}$`);
const SSH_URL = new RegExp(String.raw`^ssh://(?:[^@/]+@)?([^@/:]+)(?::\d+)?/${REPO_PATH}$`);
const SCP = new RegExp(`^(?:[^@/:]+@)?([^@/:]+):${REPO_PATH}$`);

/** The GitHub repository `url` names, or null when it has none of the supported forms. */
export const parseOrigin = (url: string): Origin | null => {
  for (const [pattern, ssh] of [
    [HTTPS, false],
    [SSH_URL, true],
    [SCP, true],
  ] as const) {
    const [, host, owner, name] = pattern.exec(url) ?? [];
    if (host !== undefined && owner !== undefined && name !== undefined && name !== '') return { host, owner, name, ssh };
  }
  return null;
};

const PR_FIELDS = `fragment P on PullRequest {
  number url state isDraft updatedAt mergeable reviewDecision
  headRepository { nameWithOwner }
  repository { nameWithOwner }
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
}`;

const ORDER = 'orderBy: {field: UPDATED_AT, direction: DESC}';
/** Every state, and open ones apart, so the limit never hides an open pull request behind newer closed ones. */
const ALL = `first: 5, states: [OPEN, CLOSED, MERGED], ${ORDER}`;
const OPEN = `first: 5, states: [OPEN], ${ORDER}`;

const byHead = (i: string, variable: string): string[] => [
  `n${i}: pullRequests(headRefName: $${variable}, ${ALL}) { nodes { ...P } }`,
  `o${i}: pullRequests(headRefName: $${variable}, ${OPEN}) { nodes { ...P } }`,
];

const byRef = (i: string): string =>
  `r${i}: ref(qualifiedName: $q${i}) { all: associatedPullRequests(${ALL}) { nodes { ...P } } open: associatedPullRequests(${OPEN}) { nodes { ...P } } }`;

/** A GitHub repository by owner and name. */
export interface RepoName {
  owner: string;
  name: string;
}

/** A branch of a push repository, asked as a pull request head. */
export interface Head {
  repository: RepoName;
  branch: string;
}

/** The response key of origin's block. */
const ORIGIN_BLOCK = 'repository';

interface Block {
  /** The response key: `repository` for origin's, `f<j>` for a fork's. */
  key: string;
  repository: RepoName;
  /** Indexes of the distinct pushed names asked by ref here. */
  refs: Set<number>;
}

/** How a query lays out heads: their distinct names, origin's block, and one block per other push repository. */
interface Layout {
  names: string[];
  origin: Block;
  forks: Block[];
  /** The block of each repository, by lowercased `owner/name`. */
  byRepository: Map<string, Block>;
}

const repositoryKey = ({ owner, name }: RepoName): string => `${owner}/${name}`.toLowerCase();

const layoutOf = (origin: RepoName, heads: readonly Head[]): Layout => {
  const names = [...new Set(heads.map((head) => head.branch))];
  const originBlock: Block = { key: ORIGIN_BLOCK, repository: origin, refs: new Set() };
  const byRepository = new Map([[repositoryKey(origin), originBlock]]);
  const forks: Block[] = [];
  for (const head of heads) {
    const key = repositoryKey(head.repository);
    let block = byRepository.get(key);
    if (block === undefined) {
      block = { key: `f${String(forks.length)}`, repository: head.repository, refs: new Set() };
      byRepository.set(key, block);
      forks.push(block);
    }
    block.refs.add(names.indexOf(head.branch));
  }
  return { names, origin: originBlock, forks, byRepository };
};

const queryOf = ({ names, origin: originBlock, forks }: Layout): { query: string; variables: Record<string, string> } => {
  const variables: Record<string, string> = { owner: originBlock.repository.owner, name: originBlock.repository.name };
  const declared = ['$owner: String!', '$name: String!'];
  const named: string[] = [];
  names.forEach((branch, index) => {
    const i = String(index);
    variables[`q${i}`] = `refs/heads/${branch}`;
    variables[`b${i}`] = branch;
    declared.push(`$q${i}: String!`, `$b${i}: String!`);
    named.push(...byHead(i, `b${i}`));
  });
  const refsOf = (block: Block): string[] => [...block.refs].map((index) => byRef(String(index)));
  const forkBlocks = forks.map((block, j) => {
    const [o, n] = [`fo${String(j)}`, `fn${String(j)}`];
    variables[o] = block.repository.owner;
    variables[n] = block.repository.name;
    declared.push(`$${o}: String!`, `$${n}: String!`);
    return `
  ${block.key}: repository(owner: $${o}, name: $${n}) {
    nameWithOwner
    ${refsOf(block).join('\n    ')}
  }`;
  });
  const query = `query(${declared.join(', ')}) {
  repository(owner: $owner, name: $name) {
    nameWithOwner
    ${[...refsOf(originBlock), ...named].join('\n    ')}
    parent {
      nameWithOwner
      ${named.join('\n      ')}
    }
  }${forkBlocks.join('')}
}
${PR_FIELDS}`;
  return { query, variables };
};

/** The GraphQL request for `heads` into `origin`: origin's block, one block per other push repository, one alias set per distinct name. */
export const buildQuery = (origin: RepoName, heads: readonly Head[]): { query: string; variables: Record<string, string> } =>
  queryOf(layoutOf(origin, heads));

const prNode = z.object({
  number: z.number(),
  url: z.string(),
  state: z.enum(['OPEN', 'CLOSED', 'MERGED']),
  isDraft: z.boolean(),
  updatedAt: z.string(),
  mergeable: z.enum(['MERGEABLE', 'CONFLICTING', 'UNKNOWN']),
  reviewDecision: z.enum(['APPROVED', 'CHANGES_REQUESTED', 'REVIEW_REQUIRED']).nullable(),
  headRepository: z.object({ nameWithOwner: z.string() }).nullable(),
  repository: z.object({ nameWithOwner: z.string() }),
  commits: z.object({
    nodes: z.array(
      z.object({
        commit: z.object({
          statusCheckRollup: z.object({ state: z.enum(['ERROR', 'EXPECTED', 'FAILURE', 'PENDING', 'SUCCESS']) }).nullable(),
        }),
      }),
    ),
  }),
});
type PrNode = z.infer<typeof prNode>;

const nodes = z.object({ nodes: z.array(prNode) });
const refNodes = z.object({ all: nodes, open: nodes }).nullable();
const withName = z.looseObject({ nameWithOwner: z.string() });
const response = z.object({
  data: z.looseObject({
    repository: z.looseObject({ nameWithOwner: z.string(), parent: withName.nullable() }),
  }),
});
type Data = z.infer<typeof response>['data'];
/** A body `gh` prints when it exits 1 on GraphQL errors that each report one top-level repository unresolved. */
const partial = z.object({
  data: z.record(z.string(), z.unknown()),
  errors: z.array(z.looseObject({ type: z.enum(['NOT_FOUND', 'FORBIDDEN']), path: z.tuple([z.string()]) })).min(1),
});

const STATE = { MERGED: 'merged', CLOSED: 'closed', OPEN: 'open' } as const;
const CHECKS = { FAILURE: 'failing', ERROR: 'failing', PENDING: 'pending', EXPECTED: 'pending', SUCCESS: 'passing' } as const;
const REVIEW = { APPROVED: 'approved', CHANGES_REQUESTED: 'changes-requested', REVIEW_REQUIRED: 'review-required' } as const;

const newestFirst = (a: PrNode, b: PrNode): number => Date.parse(b.updatedAt) - Date.parse(a.updatedAt);

/** The most recently updated open or draft candidate, else the most recently updated one. */
const choose = (candidates: readonly PrNode[]): PrNode | undefined => {
  const sorted = [...candidates].sort(newestFirst);
  return sorted.find((pr) => pr.state === 'OPEN') ?? sorted[0];
};

const checksOf = (pr: PrNode): PrStatus['checks'] => {
  const rollup = pr.commits.nodes.at(-1)?.commit.statusCheckRollup;
  return rollup === undefined || rollup === null ? 'none' : CHECKS[rollup.state];
};

const toStatus = (branch: string, pr: PrNode): PrStatus => ({
  branch,
  number: pr.number,
  url: pr.url,
  state: pr.state === 'OPEN' && pr.isDraft ? 'draft' : STATE[pr.state],
  checks: checksOf(pr),
  conflicts: pr.mergeable === 'CONFLICTING',
  review: pr.reviewDecision === null ? null : REVIEW[pr.reviewDecision],
});

const NETWORK =
  /error connecting to|check your internet connection|dial tcp|no such host|connection (?:refused|reset)|i\/o timeout|TLS handshake/i;

/** A failed process's failure class; an abort only happens on close, whose outcome nobody sees. */
const failureOf = (outcome: Exclude<RunOutcome, { kind: 'exit'; code: 0 }>): FailureClass => {
  switch (outcome.kind) {
    case 'timeout':
    case 'aborted':
      return 'timeout';
    case 'overflow':
      return 'invalid-response';
    case 'exit':
      return NETWORK.test(outcome.stderr) ? 'network' : 'exit';
    case 'missing':
    case 'error':
      return 'exit';
  }
};

/** Branch `i`'s pull requests by head name in `repository` (none without one), or null when malformed. */
const headsOf = (repository: Readonly<Record<string, unknown>> | null, i: string): PrNode[] | null => {
  if (repository === null) return [];
  const all = nodes.safeParse(repository[`n${i}`]);
  const open = nodes.safeParse(repository[`o${i}`]);
  return all.success && open.success ? [...all.data.nodes, ...open.data.nodes] : null;
};

/** The answer to `block`, or null when malformed. */
const answerOf = (data: Data, block: Block): z.infer<typeof withName> | null => {
  if (block.key === ORIGIN_BLOCK) return data.repository;
  const parsed = withName.safeParse(data[block.key]);
  return parsed.success ? parsed.data : null;
};

const headKey = (block: Block, index: number): string => `${block.key}:${String(index)}`;

/** Adds to `chosen` the pull request of each head of `block`, returning false when an alias is missing or malformed. */
const pickInBlock = (data: Data, block: Block, bases: ReadonlySet<string>, chosen: Map<string, PrNode>): boolean => {
  const { repository } = data;
  const answer = answerOf(data, block);
  if (answer === null) return false;
  const own = answer.nameWithOwner.toLowerCase();
  /** Headed by this repository's branch and belonging to origin or its parent. */
  const isCandidate = (pr: PrNode): boolean =>
    pr.headRepository?.nameWithOwner.toLowerCase() === own && bases.has(pr.repository.nameWithOwner.toLowerCase());
  for (const index of block.refs) {
    const i = String(index);
    const ref = refNodes.safeParse(answer[`r${i}`]);
    const heads = headsOf(repository, i);
    const parentHeads = headsOf(repository.parent, i);
    if (!ref.success || heads === null || parentHeads === null) return false;
    const byRef = ref.data === null ? [] : [...ref.data.all.nodes, ...ref.data.open.nodes];
    const pr = choose([...byRef, ...heads, ...parentHeads].filter(isCandidate));
    if (pr !== undefined) chosen.set(headKey(block, index), pr);
  }
  return true;
};

/** The chosen pull request of each head by `headKey`, skipping `tolerated` blocks, or null when an alias is missing or malformed. */
const pickPrs = (data: Data, layout: Layout, tolerated: ReadonlySet<string>): Map<string, PrNode> | null => {
  const { repository } = data;
  const bases = new Set(
    [repository.nameWithOwner, ...(repository.parent === null ? [] : [repository.parent.nameWithOwner])].map((n) => n.toLowerCase()),
  );
  const chosen = new Map<string, PrNode>();
  for (const block of [layout.origin, ...layout.forks]) {
    if (!tolerated.has(block.key) && !pickInBlock(data, block, bases, chosen)) return null;
  }
  return chosen;
};

/** A partial-error body with the fork blocks its errors all lie in, or null when any error lies elsewhere or it is no such body. */
const toleratedOf = (stdout: string, layout: Layout): { body: unknown; tolerated: ReadonlySet<string> } | null => {
  let body: unknown;
  try {
    body = JSON.parse(stdout);
  } catch {
    return null;
  }
  const parsed = partial.safeParse(body);
  if (!parsed.success) return null;
  const forks = new Set(layout.forks.map((block) => block.key));
  const tolerated = new Set<string>();
  for (const {
    path: [alias],
  } of parsed.data.errors) {
    if (!forks.has(alias)) return null;
    tolerated.add(alias);
  }
  return { body: parsed.data, tolerated };
};

type Step<T> = { ok: true; value: T } | { ok: false; outcome: FetchOutcome };

const EMPTY: FetchOutcome = { ok: true, prs: [] };

const HEADS = 'refs/heads/';
const FOR_EACH_REF = ['for-each-ref', '--format=%(refname)%00%(push:remotename)', 'refs/heads'];
const CONFIG = ['config', '-z', '--get-regexp', String.raw`^(push\.default|branch\..*\.(merge|remote))$`];
/** `push.default` modes under which `git push` sends a branch to its upstream's name. */
const TO_UPSTREAM = new Set(['upstream', 'tracking']);

const refLine = z.tuple([z.string().startsWith(HEADS), z.string()]);
const configEntry = z.tuple([z.string().regex(/^(?:push\.default|branch\..+\.(?:merge|remote))$/), z.string()]);

interface GitConfig {
  pushDefault?: string;
  merges: Map<string, string[]>;
  /** `branch.<b>.remote`, read from config since `%(upstream:remotename)` is empty when no fetch refspec maps the merge ref. */
  remotes: Map<string, string>;
}

/** Each local branch's push remote (empty when unset), or null when malformed. */
const parseRefs = (output: string): Map<string, string> | null => {
  const pushRemotes = new Map<string, string>();
  for (const line of output.split('\n')) {
    if (line === '') continue;
    const parsed = refLine.safeParse(line.split('\0'));
    if (!parsed.success) return null;
    const [refname, push] = parsed.data;
    pushRemotes.set(refname.slice(HEADS.length), push);
  }
  return pushRemotes;
};

/** `push.default` and each branch's merge values and remote, or null when malformed. */
const parseConfig = (output: string): GitConfig | null => {
  const config: GitConfig = { merges: new Map(), remotes: new Map() };
  for (const entry of output.split('\0')) {
    if (entry === '') continue;
    const newline = entry.indexOf('\n');
    const parsed = configEntry.safeParse(newline < 0 ? [entry] : [entry.slice(0, newline), entry.slice(newline + 1)]);
    if (!parsed.success) return null;
    const [key, value] = parsed.data;
    if (key === 'push.default') {
      config.pushDefault = value;
    } else if (key.endsWith('.remote')) {
      config.remotes.set(key.slice('branch.'.length, -'.remote'.length), value);
    } else {
      const branch = key.slice('branch.'.length, -'.merge'.length);
      config.merges.set(branch, [...(config.merges.get(branch) ?? []), value]);
    }
  }
  return config;
};

/** Where a local branch is pushed: a remote and the branch's name there. */
interface PushTarget {
  remote: string;
  branch: string;
}

/** Where local `branch` is pushed, given its push remote as git resolves it (empty for `origin`). */
const pushTarget = (branch: string, push: string | undefined, config: GitConfig): PushTarget => {
  const remote = push === undefined || push === '' ? 'origin' : push;
  const merges = config.merges.get(branch) ?? [];
  const [merge] = merges;
  const toUpstream = config.pushDefault !== undefined && TO_UPSTREAM.has(config.pushDefault) && config.remotes.get(branch) === remote;
  const pushed = toUpstream && merges.length === 1 && merge?.startsWith(HEADS) === true ? merge.slice(HEADS.length) : branch;
  return { remote, branch: pushed };
};

/** The push target of each worktree's local branch, or null when git's output is malformed. */
const pushTargets = (worktrees: readonly Worktree[], refs: string, configOutput: string): Map<string, PushTarget> | null => {
  const pushRemotes = parseRefs(refs);
  const config = parseConfig(configOutput);
  if (pushRemotes === null || config === null) return null;
  const targets = new Map<string, PushTarget>();
  for (const { branch, bare } of worktrees) {
    if (branch === null || bare || targets.has(branch)) continue;
    targets.set(branch, pushTarget(branch, pushRemotes.get(branch), config));
  }
  return targets;
};

/** The head of each local branch whose push remote has a push repository. */
const headsAt = (targets: ReadonlyMap<string, PushTarget>, repositories: ReadonlyMap<string, RepoName>): Map<string, Head> => {
  const heads = new Map<string, Head>();
  for (const [local, { remote, branch }] of targets) {
    const repository = repositories.get(remote);
    if (repository !== undefined) heads.set(local, { repository, branch });
  }
  return heads;
};

/** The status of each local branch whose head has a chosen pull request, or null when one is invalid. */
const statusesOf = (heads: ReadonlyMap<string, Head>, layout: Layout, chosen: ReadonlyMap<string, PrNode>): PrStatus[] | null => {
  const prs: PrStatus[] = [];
  for (const [local, head] of heads) {
    const block = layout.byRepository.get(repositoryKey(head.repository));
    const pr = block === undefined ? undefined : chosen.get(headKey(block, layout.names.indexOf(head.branch)));
    if (pr === undefined) continue;
    const status = prStatusSchema.safeParse(toStatus(local, pr));
    if (!status.success) return null;
    prs.push(status.data);
  }
  return prs;
};

/** A fetcher asking GitHub through `gh`, running every process with `run`. */
export const githubFetcher = (run: Runner): Fetch => {
  /** Real host names of SSH origins, by origin URL. */
  const sshHosts = new Map<string, string>();

  /** Git's output in `repo`, null on an exit code `absent` accepts, else the failure. */
  const query = async (
    repo: string,
    args: readonly string[],
    signal: AbortSignal,
    absent: (code: number) => boolean,
  ): Promise<Step<string | null>> => {
    const outcome = await run('git', args, { cwd: repo, timeoutMs: OTHER_MS, signal });
    if (outcome.kind === 'exit' && outcome.code === 0) return { ok: true, value: outcome.stdout };
    if (outcome.kind === 'exit' && absent(outcome.code)) return { ok: true, value: null };
    return { ok: false, outcome: { ok: false, failure: failureOf(outcome) } };
  };

  const hostOf = async (url: string, origin: Origin, repo: string, signal: AbortSignal): Promise<Step<string>> => {
    if (!origin.ssh) return { ok: true, value: origin.host };
    const known = sshHosts.get(url);
    if (known !== undefined) return { ok: true, value: known };
    const outcome = await run('ssh', ['-G', origin.host], { cwd: repo, timeoutMs: OTHER_MS, signal });
    if (outcome.kind === 'timeout' || outcome.kind === 'aborted') return { ok: false, outcome: { ok: false, failure: 'timeout' } };
    const resolved = outcome.kind === 'exit' && outcome.code === 0 ? /^hostname (\S+)$/m.exec(outcome.stdout)?.[1] : undefined;
    if (resolved === undefined) return { ok: true, value: origin.host };
    sshHosts.set(url, resolved);
    return { ok: true, value: resolved };
  };

  /** The GitHub repository of each push remote on origin's host, `origin` mapping to origin's. */
  const pushRepositories = async (
    repo: string,
    remotes: ReadonlySet<string>,
    origin: Origin,
    originHost: string,
    signal: AbortSignal,
  ): Promise<Step<Map<string, RepoName>>> => {
    const repositories = new Map<string, RepoName>([['origin', origin]]);
    for (const remote of remotes) {
      if (remote === 'origin') continue;
      const url = await query(repo, ['remote', 'get-url', '--', remote], signal, (code) => code === 2);
      if (!url.ok) return url;
      const parsed = url.value === null ? null : parseOrigin(url.value.trim());
      if (url.value === null || parsed === null) continue;
      const host = await hostOf(url.value.trim(), parsed, repo, signal);
      if (!host.ok) return host;
      if (host.value.toLowerCase() === originHost.toLowerCase()) repositories.set(remote, parsed);
    }
    return { ok: true, value: repositories };
  };

  /** GitHub's answer, with the fork blocks whose errors it tolerates. */
  const ask = async (
    repo: string,
    host: string,
    layout: Layout,
    signal: AbortSignal,
  ): Promise<Step<{ body: unknown; tolerated: ReadonlySet<string> }>> => {
    const outcome = await run('gh', ['api', 'graphql', '--hostname', host, '--input', '-'], {
      cwd: repo,
      timeoutMs: GH_MS,
      input: JSON.stringify(queryOf(layout)),
      signal,
      env: { ...process.env, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' },
    });
    if (outcome.kind === 'missing' || (outcome.kind === 'exit' && outcome.code === 4)) return { ok: false, outcome: EMPTY };
    if (outcome.kind === 'exit' && outcome.code === 1) {
      const tolerated = toleratedOf(outcome.stdout, layout);
      if (tolerated !== null) return { ok: true, value: tolerated };
    }
    if (outcome.kind !== 'exit' || outcome.code !== 0) return { ok: false, outcome: { ok: false, failure: failureOf(outcome) } };
    try {
      return { ok: true, value: { body: JSON.parse(outcome.stdout), tolerated: new Set() } };
    } catch {
      return { ok: false, outcome: { ok: false, failure: 'invalid-json' } };
    }
  };

  return async (repo, worktrees, signal) => {
    const url = await query(repo, ['remote', 'get-url', '--', 'origin'], signal, () => true);
    if (!url.ok) return url.outcome;
    const origin = url.value === null ? null : parseOrigin(url.value.trim());
    if (url.value === null || origin === null) return EMPTY;
    const refs = await query(repo, FOR_EACH_REF, signal, () => false);
    if (!refs.ok) return refs.outcome;
    const config = await query(repo, CONFIG, signal, (code) => code === 1);
    if (!config.ok) return config.outcome;
    const targets = pushTargets(worktrees, refs.value ?? '', config.value ?? '');
    if (targets === null) return { ok: false, failure: 'invalid-response' };
    if (targets.size === 0) return EMPTY;
    const host = await hostOf(url.value.trim(), origin, repo, signal);
    if (!host.ok) return host.outcome;
    const remotes = new Set([...targets.values()].map((target) => target.remote));
    const repositories = await pushRepositories(repo, remotes, origin, host.value, signal);
    if (!repositories.ok) return repositories.outcome;
    const heads = headsAt(targets, repositories.value);
    if (heads.size === 0) return EMPTY;
    const layout = layoutOf(origin, [...heads.values()]);
    const answer = await ask(repo, host.value, layout, signal);
    if (!answer.ok) return answer.outcome;
    const parsed = response.safeParse(answer.value.body);
    if (!parsed.success) return { ok: false, failure: 'invalid-response' };
    const chosen = pickPrs(parsed.data.data, layout, answer.value.tolerated);
    const prs = chosen === null ? null : statusesOf(heads, layout, chosen);
    return prs === null ? { ok: false, failure: 'invalid-response' } : { ok: true, prs };
  };
};
