import { z } from 'zod';

const U32_MAX = 2 ** 32 - 1;

export const req = z.int().min(1).max(U32_MAX);
export const termId = z.int().min(1).max(U32_MAX);
export const prNumber = z.int().min(1).max(U32_MAX);
export const count = z.int().min(0).max(U32_MAX);
export const offset = z.int().min(0).max(Number.MAX_SAFE_INTEGER);
/** Milliseconds since the epoch, truncated to the minute. */
export const minute = offset.multipleOf(60000);
export const size = z.int().min(1).max(1000);
export const hostIdx = z.int().min(0).max(65535);
export const depth = z.int().min(1).max(6);

// eslint-disable-next-line no-control-regex -- NUL is the character paths must not contain
const ABSOLUTE_WITHOUT_NUL = /^\/[^\u0000]*$/;

export const path = z.string().max(4096).regex(ABSOLUTE_WITHOUT_NUL);
// eslint-disable-next-line no-control-regex -- NUL is the character roots must not contain
const ROOT = /^(?:\/[^\u0000]*|~|~\/[^\u0000]+)$/;
/** A discovery root: an absolute path, `~`, or `~/` and a rest, expanded by the daemon. */
export const root = z.string().max(4096).regex(ROOT);
/** A normalized `origin` URL: host, optional port and path, without whitespace or control characters. */
export const origin = z
  .string()
  .min(1)
  .max(4096)
  .regex(/^[^\s\p{Cc}]+$/u);
/** A repo tab group's key: `origin:<origin>` or `<host name>:<repo>`, opaque to the hub. */
export const tabKey = z.string().min(1).max(4161);
export const head = z
  .string()
  .regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)
  .nullable();
export const name = z.string().min(1).max(64);
export const presetName = name.regex(/\S/, 'must contain a non-whitespace character');
export const presetCommand = z.string().min(1).max(4096).nullable();
export const longText = z.string().max(4096).nullable();
/** A terminal's command: room for a preset's command with added arguments. */
export const termCommand = z.string().max(8192).nullable();
/** A git ref as the daemon names it, e.g. `main` or `origin/main`. */
export const refName = z.string().min(1).max(4096);
export const signal = z.string().max(32).nullable();
export const version = z.string().min(1).max(64);
const SIZE = /^(?:[1-9][0-9]{0,15}[KMGT]?|(?:100|[1-9][0-9]?)%)$/; // NOSONAR(S6353) — the pattern is pinned by the wire golden
/** A systemd memory size: bytes with an optional K/M/G/T suffix, or a percentage of physical memory. */
export const memorySize = z.string().regex(SIZE);
/** Memory limits of a terminal scope. */
export const memoryLimits = z.strictObject({
  high: memorySize.optional(),
  max: memorySize.optional(),
  swapMax: z.union([z.literal('0'), memorySize]).optional(),
});
export const instance = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
/** A hub token or one-time code. */
export const secret = z.string().regex(/^[0-9a-f]{64}$/);
export const errorMessage = z.string().max(1024);
export const reason = errorMessage.nullable();
/** A pull request's web page. */
export const prUrl = z.string().max(2048).startsWith('https://');
/** A Tailscale SSH check login URL. */
export const loginUrl = z.string().max(1024).startsWith('https://login.tailscale.com/');
export const prState = z.enum(['open', 'draft', 'merged', 'closed']);
export const prChecks = z.enum(['passing', 'failing', 'pending', 'none']);
export const prReview = z.enum(['approved', 'changes-requested', 'review-required']);
/** An OpenSpec change id. */
export const changeId = z
  .string()
  .max(255)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
export const changeState = z.enum(['active', 'uncommitted', 'unpushed', 'archived', 'conflict']);
export const errorCode = z.enum([
  'bad-message',
  'unknown-host',
  'unknown-term',
  'unknown-worktree',
  'not-watched',
  'busy',
  'spawn-failed',
  'version-mismatch',
  'not-a-repo',
  'host-unavailable',
  'internal',
]);
/** Error codes of the hub-to-browser `error`: the daemon's, the hub opening's and the editor's. */
export const hubErrorCode = z.enum([
  ...errorCode.options,
  'hub-outdated',
  'hub-failed',
  'editor-missing',
  'editor-failed',
  'not-a-worktree',
]);
/** A remote host's name, safe in a URL fragment without encoding. */
export const hostName = z.string().regex(/^[A-Za-z0-9._-]{1,64}$/);
/** A port a hub or tunnel may listen on. */
export const port = z.int().min(1024).max(65535);

export const MAX_ENTRIES = 1024;
/** Most refs a worktree's commits are compared with: its base and the default branch, each local and on origin. */
export const MAX_BASES = 4;
/** Most fetches before comparing again: the base and the default branch. */
export const MAX_FETCHES = 2;
export const MAX_ROOTS = 32;
export const MAX_DISCOVERED = 4096;
export const MAX_VISIBLE = 4096;
export const MAX_HOSTS = 64;
export const MAX_HOST_REPOS = 256;
export const MAX_PRESETS = 64;
export const MAX_TAB_KEYS = 1024;
/** An ordered list of distinct repo tab keys. */
export const tabOrder = z
  .array(tabKey)
  .max(MAX_TAB_KEYS)
  .refine((keys) => new Set(keys).size === keys.length, 'tab order repeats a key');
