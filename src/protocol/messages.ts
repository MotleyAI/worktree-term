import { z } from 'zod';
import { editorCommand } from './editor.js';
import { ProtocolError } from './errors.js';
import { openedUrl } from './hub.js';
import { parseJson, toText } from './json.js';
import { layout } from './layout.js';
import {
  changeId,
  changeState,
  count,
  depth,
  errorCode,
  errorMessage,
  head,
  hostIdx,
  hubErrorCode,
  instance,
  loginUrl,
  longText,
  MAX_BASES,
  MAX_DISCOVERED,
  MAX_ENTRIES,
  MAX_FETCHES,
  MAX_HOST_REPOS,
  MAX_HOSTS,
  MAX_PRESETS,
  MAX_ROOTS,
  MAX_VISIBLE,
  memoryLimits,
  minute,
  name,
  offset,
  origin,
  path,
  presetCommand,
  presetName,
  prChecks,
  prNumber,
  prReview,
  prState,
  prUrl,
  reason,
  refName,
  req,
  root,
  secret,
  signal,
  size,
  tabOrder,
  termCommand,
  termId,
  version,
} from './values.js';

const distinct = (values: readonly string[]): boolean => new Set(values).size === values.length;

const message = <T extends string, S extends z.core.$ZodLooseShape>(t: T, shape: S) => z.strictObject({ t: z.literal(t), ...shape });

// Frozen in every protocol version.
const hello = message('hello', { protocol: z.int().min(1), version, instance });
const shutdown = message('shutdown', {});

const worktree = z.strictObject({
  path,
  head,
  branch: longText,
  detached: z.boolean(),
  locked: z.boolean(),
  prunable: z.boolean(),
  bare: z.boolean(),
  main: z.boolean(),
});

const attentionState = z.enum(['working', 'idle', 'input']);

const terminal = z.strictObject({
  termId,
  worktree: path,
  preset: name,
  cols: size,
  rows: size,
  exit: z.strictObject({ code: z.int(), signal, oom: z.boolean() }).nullable(),
  unseen: z.boolean(),
  state: attentionState,
});

export const prStatus = z.strictObject({
  branch: refName,
  number: prNumber,
  url: prUrl,
  state: prState,
  checks: prChecks,
  conflicts: z.boolean(),
  review: prReview.nullable(),
});

export const changeStatus = z
  .strictObject({
    worktree: path,
    id: changeId,
    state: changeState,
    tasks: z.strictObject({ done: count, total: count }).nullable(),
  })
  .refine((c) => (c.tasks !== null) === (c.state === 'active'), { message: 'tasks are set exactly while active', path: ['tasks'] })
  .refine((c) => c.tasks === null || c.tasks.done <= c.tasks.total, { message: 'more tasks done than total', path: ['tasks'] });

export const claudeSession = z.strictObject({ worktree: path, last: minute });

const repos = z
  .array(z.strictObject({ path, origin: origin.nullable() }))
  .max(MAX_DISCOVERED)
  .refine((found) => distinct(found.map((r) => r.path)), 'repos repeat a path');

const removedRepos = z
  .array(z.strictObject({ host: hostIdx, repo: path }))
  .min(1)
  .max(MAX_ENTRIES)
  .refine((members) => distinct(members.map((m) => `${String(m.host)}\u0000${m.repo}`)), 'members repeat a repo');

export const preset = z.strictObject({ name: presetName, command: presetCommand, memory: memoryLimits.optional() });

const daemonRequests = [
  message('watchRepo', { req, repo: path }),
  message('unwatchRepo', { req, repo: path }),
  message('discoverRepos', { req, roots: z.array(root).min(1).max(MAX_ROOTS), depth }),
  message('createTerm', { req, worktree: path, preset: name, command: termCommand, cols: size, rows: size, memory: memoryLimits }),
  message('attach', { req, termId }),
  message('detach', { req, termId }),
  message('resize', { termId, cols: size, rows: size }),
  message('closeTerm', { req, termId }),
  message('ack', { termId, offset }),
  message('setVisible', { termIds: z.array(termId).max(MAX_VISIBLE) }),
  message('setChecked', { req, worktree: path, checked: z.boolean() }),
  message('setLayout', { req, worktree: path, layout }),
  message('removeWorktree', { req, worktree: path, force: z.boolean() }),
] as const;

const daemonEvents = [
  message('done', { req }),
  message('error', { req: req.nullable(), code: errorCode, message: errorMessage }),
  message('repoState', {
    repo: path,
    origin: origin.nullable(),
    worktrees: z.array(worktree).max(MAX_ENTRIES),
    terminals: z.array(terminal).max(MAX_ENTRIES),
    checked: z.array(path).max(MAX_ENTRIES),
    layouts: z.array(z.strictObject({ worktree: path, layout })).max(MAX_ENTRIES),
  }),
  message('worktreesChanged', { repo: path, worktrees: z.array(worktree).max(MAX_ENTRIES) }),
  message('termCreated', { req: req.nullable(), term: terminal }),
  message('termExited', { termId, code: z.int(), signal, oom: z.boolean() }),
  message('termClosed', { termId }),
  message('detached', { termId, reason: z.literal('lagging') }),
  message('activity', { termId, unseen: z.boolean(), state: attentionState }),
  message('checkedChanged', { worktree: path, checked: z.boolean() }),
  message('layoutChanged', { worktree: path, layout }),
  message('reposDiscovered', { req, repos }),
  message('worktreeAtRisk', {
    req,
    worktree: path,
    bases: z
      .array(refName)
      .max(MAX_BASES)
      .refine((bases) => distinct(bases), 'bases repeat a ref'),
    ahead: count.nullable(),
    fetchFailed: z
      .array(z.strictObject({ ref: refName, reason: errorMessage }))
      .max(MAX_FETCHES)
      .refine((failures) => distinct(failures.map((f) => f.ref)), 'fetchFailed repeats a ref'),
    changes: count,
    running: z.array(termId).max(MAX_ENTRIES),
  }).refine((m) => (m.ahead === null) === (m.bases.length === 0), {
    message: 'ahead is null exactly without bases',
    path: ['ahead'],
  }),
  message('prStatus', {
    repo: path,
    prs: z
      .array(prStatus)
      .max(MAX_ENTRIES)
      .refine((prs) => distinct(prs.map((p) => p.branch)), 'prs repeat a branch'),
  }),
  message('changeStatus', {
    repo: path,
    changes: z
      .array(changeStatus)
      .max(MAX_ENTRIES)
      .refine((changes) => distinct(changes.map((c) => c.worktree)), 'changes repeat a worktree'),
    openspec: z.boolean(),
  }),
  message('claudeSessions', {
    repo: path,
    sessions: z
      .array(claudeSession)
      .max(MAX_ENTRIES)
      .refine((sessions) => distinct(sessions.map((s) => s.worktree)), 'sessions repeat a worktree'),
  }),
] as const;

const hostEntry = z
  .strictObject({
    idx: hostIdx,
    name,
    remote: z.boolean(),
    status: z.enum(['connecting', 'connected', 'reconnecting', 'down', 'outdated', 'needs-login']),
    reason,
    daemonVersion: version.nullable(),
    instance: instance.nullable(),
    login: loginUrl.nullable(),
    repos: z.array(path).max(MAX_HOST_REPOS),
  })
  .refine((entry) => (entry.login !== null) === (entry.status === 'needs-login'), {
    message: 'login is set exactly while needs-login',
    path: ['login'],
  });

export const messageSchemas = {
  clientToDaemon: z.discriminatedUnion('t', [hello, shutdown, ...daemonRequests]),
  daemonToClient: z.discriminatedUnion('t', [hello, ...daemonEvents]),
  browserToHub: z.discriminatedUnion('t', [
    hello,
    message('host', { host: hostIdx, m: z.discriminatedUnion('t', daemonRequests) }),
    message('addRepo', { req, host: hostIdx, repo: path }),
    message('removeRepo', { req, host: hostIdx, repo: path }),
    message('removeRepos', { req, members: removedRepos }),
    message('discoverRepos', { req, host: hostIdx }),
    message('restartDaemon', { req, host: hostIdx }),
    message('reinstallDaemon', { req, host: hostIdx }),
    message('openHub', { req, host: hostIdx }),
    message('installHub', { req, host: hostIdx }),
    message('addPreset', { req, preset }),
    message('removePreset', { req, name: presetName }),
    message('movePreset', {
      req,
      name: presetName,
      to: z
        .int()
        .min(0)
        .max(MAX_PRESETS - 1),
    }),
    message('openEditor', { req, host: hostIdx, worktree: path }),
    message('setEditor', { req, command: editorCommand.nullable() }),
    message('setTabOrder', { req, order: tabOrder }),
  ]),
  hubToBrowser: z.discriminatedUnion('t', [
    hello,
    message('token', { token: secret }),
    message('host', { host: hostIdx, m: z.discriminatedUnion('t', daemonEvents) }),
    message('hosts', { hosts: z.array(hostEntry).max(MAX_HOSTS) }),
    message('presets', { presets: z.array(preset).max(MAX_PRESETS) }),
    message('editor', { command: editorCommand }),
    message('tabOrder', { order: tabOrder }),
    message('done', { req }),
    message('error', { req: req.nullable(), host: hostIdx.nullable(), code: hubErrorCode, message: errorMessage }),
    message('reposDiscovered', { req, host: hostIdx, repos }),
    message('hubLogin', { req, login: loginUrl }),
    message('hubOpened', { req, url: openedUrl }),
  ]),
};

/** Who sends to whom: daemon link (client ↔ daemon) or browser link (browser ↔ hub). */
export type Direction = keyof typeof messageSchemas;

export type MessageOf<D extends Direction> = z.infer<(typeof messageSchemas)[D]>;

export type Worktree = z.infer<typeof worktree>;
export type DiscoveredRepo = z.infer<typeof repos>[number];
export type RepoMember = z.infer<typeof removedRepos>[number];
export type HostEntry = z.infer<typeof hostEntry>;
export type Terminal = z.infer<typeof terminal>;
export type PrStatus = z.infer<typeof prStatus>;
export type ChangeStatus = z.infer<typeof changeStatus>;
export type ClaudeSession = z.infer<typeof claudeSession>;
export type AttentionState = z.infer<typeof attentionState>;
export type Preset = z.infer<typeof preset>;
export type MemoryLimits = z.infer<typeof memoryLimits>;

function validate<D extends Direction>(dir: D, value: unknown): MessageOf<D>;
function validate(dir: Direction, value: unknown): MessageOf<Direction> {
  const result = messageSchemas[dir].safeParse(value);
  if (!result.success) throw new ProtocolError(`invalid ${dir} message: ${z.prettifyError(result.error)}`);
  return result.data;
}

/** Decodes one control message of direction `dir` from JSON text or UTF-8 bytes. */
export const decodeMessage = <D extends Direction>(dir: D, data: string | Uint8Array): MessageOf<D> =>
  validate(dir, parseJson(toText(data)));

/** Encodes a control message of direction `dir` as JSON text; refuses values that would not decode. */
export const encodeMessage = <D extends Direction>(dir: D, msg: MessageOf<D>): string => JSON.stringify(validate(dir, msg));

const codeResponse = z.strictObject({ code: secret });

export type CodeResponse = z.infer<typeof codeResponse>;

const parseCodeResponse = (value: unknown): CodeResponse => {
  const result = codeResponse.safeParse(value);
  if (!result.success) throw new ProtocolError(`invalid code response: ${z.prettifyError(result.error)}`);
  return result.data;
};

/** Decodes the hub's one-time code response from JSON text or UTF-8 bytes. */
export const decodeCodeResponse = (data: string | Uint8Array): CodeResponse => parseCodeResponse(parseJson(toText(data)));

/** Encodes a one-time code response; refuses values that would not decode. */
export const encodeCodeResponse = (response: CodeResponse): string => JSON.stringify(parseCodeResponse(response));
