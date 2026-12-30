import type { RunOutcome, Runner } from './run.js';

const GIT_TIMEOUT_MS = 5000;
/** Most output of a git query; any status output at all means uncommitted, so it may overflow. */
const MAX_GIT_OUTPUT = 64 * 1024;
/** Most output of a query listing a repo's refs, configuration or a commit's change folders. */
export const MAX_LISTING_OUTPUT = 16 * 1024 * 1024;

/** A git query that did not answer. */
export class GitFailure extends Error {
  override readonly name = 'GitFailure';
}

const describe = (args: readonly string[], outcome: RunOutcome): string => {
  const command = `git ${args.join(' ')}`;
  switch (outcome.kind) {
    case 'exit':
      return `${command} exited ${String(outcome.code)}: ${outcome.stderr.trim()}`;
    case 'missing':
      return 'git is not on PATH';
    case 'error':
      return `${command} failed: ${outcome.message}`;
    case 'timeout':
      return `${command} timed out`;
    case 'aborted':
      return `${command} aborted`;
    case 'overflow':
      return `${command} printed too much`;
  }
};

export type Git = (...args: string[]) => Promise<RunOutcome>;

/** Git in `cwd`, never writing to the repository. */
export const gitIn =
  (run: Runner, cwd: string, signal: AbortSignal, maxOutput = MAX_GIT_OUTPUT): Git =>
  (...args) =>
    run('git', ['--no-optional-locks', ...args], { cwd, timeoutMs: GIT_TIMEOUT_MS, maxOutput, signal });

/** The exit code of `outcome` when it is one of `codes`; otherwise a GitFailure. */
export const codeOf = (args: readonly string[], outcome: RunOutcome, codes: readonly number[]): number => {
  if (outcome.kind === 'exit' && codes.includes(outcome.code)) return outcome.code;
  throw new GitFailure(describe(args, outcome));
};

/** What `git <args>` prints when it exits with one of `codes`; otherwise a GitFailure. */
export const outputOf = async (git: Git, args: readonly string[], codes: readonly number[] = [0]): Promise<{ code: number; stdout: string }> => {
  const outcome = await git(...args);
  const code = codeOf(args, outcome, codes);
  return { code, stdout: outcome.kind === 'exit' ? outcome.stdout : '' };
};
