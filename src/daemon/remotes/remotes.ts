import { z } from 'zod';

const HEADS = 'refs/heads/';
const REMOTES = 'refs/remotes/';
const ORIGIN = 'origin';

/** Lists local and remote-tracking branches, each local one with its push remote as git resolves it. */
export const FOR_EACH_REF: readonly string[] = ['for-each-ref', '--format=%(refname)%00%(push:remotename)', 'refs/heads', 'refs/remotes'];
/** Reads `push.default`, each branch's merge values and remote, and each remote's URL. */
export const CONFIG: readonly string[] = [
  'config',
  '-z',
  '--get-regexp',
  String.raw`^(push\.default|branch\..*\.(merge|remote)|remote\..*\.url)$`,
];
/** `push.default` modes under which `git push` sends a branch to its upstream's name. */
const TO_UPSTREAM = new Set(['upstream', 'tracking']);

const refLine = z.tuple([z.string().regex(/^refs\/(?:heads|remotes)\/./), z.string()]);
const configEntry = z.tuple([z.string().regex(/^(?:push\.default|branch\..+\.(?:merge|remote)|remote\..+\.url)$/), z.string()]);

export interface Refs {
  /** Each local branch's push remote, empty when none is configured. */
  pushRemotes: Map<string, string>;
  /** Remote-tracking branches as `<remote>/<branch>`. */
  tracking: Set<string>;
}

export interface GitConfig {
  pushDefault?: string;
  merges: Map<string, string[]>;
  /** `branch.<b>.remote`, read from config since `%(upstream:remotename)` is empty when no fetch refspec maps the merge ref. */
  branchRemotes: Map<string, string>;
  /** The configured remotes' names. */
  remoteNames: Set<string>;
}

/** Where a local branch is pushed: a remote and the branch's name there. */
export interface PushTarget {
  remote: string;
  branch: string;
}

/** The local and remote-tracking branches `FOR_EACH_REF` printed, or null when malformed. */
export const parseRefs = (output: string): Refs | null => {
  const refs: Refs = { pushRemotes: new Map(), tracking: new Set() };
  for (const line of output.split('\n')) {
    if (line === '') continue;
    const parsed = refLine.safeParse(line.split('\0'));
    if (!parsed.success) return null;
    const [refname, push] = parsed.data;
    if (refname.startsWith(HEADS)) refs.pushRemotes.set(refname.slice(HEADS.length), push);
    else refs.tracking.add(refname.slice(REMOTES.length));
  }
  return refs;
};

/** What `CONFIG` printed, or null when malformed. */
export const parseConfig = (output: string): GitConfig | null => {
  const config: GitConfig = { merges: new Map(), branchRemotes: new Map(), remoteNames: new Set() };
  for (const entry of output.split('\0')) {
    if (entry === '') continue;
    const newline = entry.indexOf('\n');
    const parsed = configEntry.safeParse(newline < 0 ? [entry] : [entry.slice(0, newline), entry.slice(newline + 1)]);
    if (!parsed.success) return null;
    const [key, value] = parsed.data;
    if (key === 'push.default') {
      config.pushDefault = value;
    } else if (key.startsWith('remote.')) {
      config.remoteNames.add(key.slice('remote.'.length, -'.url'.length));
    } else if (key.endsWith('.remote')) {
      config.branchRemotes.set(key.slice('branch.'.length, -'.remote'.length), value);
    } else {
      const branch = key.slice('branch.'.length, -'.merge'.length);
      config.merges.set(branch, [...(config.merges.get(branch) ?? []), value]);
    }
  }
  return config;
};

/** The push remote of `branch`, which has none configured: the one other remote holding it when origin does not, else origin. */
const foundRemote = (branch: string, { tracking }: Refs, { remoteNames }: GitConfig): string => {
  if (tracking.has(`${ORIGIN}/${branch}`)) return ORIGIN;
  const holders = [...remoteNames].filter((remote) => remote !== ORIGIN && tracking.has(`${remote}/${branch}`));
  const [only] = holders;
  return holders.length === 1 && only !== undefined ? only : ORIGIN;
};

/** Where local `branch` is pushed. */
export const pushTarget = (branch: string, { refs, config }: { refs: Refs; config: GitConfig }): PushTarget => {
  const push = refs.pushRemotes.get(branch) ?? '';
  const remote = push === '' ? foundRemote(branch, refs, config) : push;
  const merges = config.merges.get(branch) ?? [];
  const [merge] = merges;
  const toUpstream = config.pushDefault !== undefined && TO_UPSTREAM.has(config.pushDefault) && config.branchRemotes.get(branch) === remote;
  const pushed = toUpstream && merges.length === 1 && merge?.startsWith(HEADS) === true ? merge.slice(HEADS.length) : branch;
  return { remote, branch: pushed };
};
