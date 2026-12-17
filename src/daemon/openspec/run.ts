import { spawn } from 'node:child_process';

export interface RunOptions {
  cwd: string;
  timeoutMs: number;
  /** Most bytes of stdout plus stderr the child may print. */
  maxOutput: number;
  signal?: AbortSignal;
}

export type RunOutcome =
  | { kind: 'exit'; code: number; stdout: string; stderr: string }
  /** The command is not on PATH. */
  | { kind: 'missing' }
  /** The command could not be started for another reason. */
  | { kind: 'error'; message: string }
  | { kind: 'timeout' }
  | { kind: 'aborted' }
  | { kind: 'overflow' };

export type Runner = (command: string, args: readonly string[], options: RunOptions) => Promise<RunOutcome>;

type Killed = 'timeout' | 'aborted' | 'overflow';

/** Runs `command`, killing it on timeout, abort or too much output; settles only once the child ended. */
export const runBounded: Runner = (command, args, { cwd, timeoutMs, maxOutput, signal }) =>
  new Promise((resolve) => {
    if (signal?.aborted === true) {
      resolve({ kind: 'aborted' });
      return;
    }
    const child = spawn(command, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let size = 0;
    let exited = false;
    let killedFor: Killed | null = null;
    const settle = (outcome: RunOutcome): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve(outcome);
    };
    // A killed child settles on its exit, not on its pipes closing, which a descendant may hold open.
    const release = (reason: Killed): void => {
      child.stdout.destroy();
      child.stderr.destroy();
      settle({ kind: reason });
    };
    const kill = (reason: Killed): void => {
      if (killedFor !== null) return;
      killedFor = reason;
      if (exited) release(reason);
      else child.kill('SIGKILL');
    };
    const collect =
      (into: Buffer[]) =>
      (chunk: Buffer): void => {
        size += chunk.length;
        if (size > maxOutput) kill('overflow');
        else into.push(chunk);
      };
    const onAbort = (): void => {
      kill('aborted');
    };
    const timer = setTimeout(() => {
      kill('timeout');
    }, timeoutMs);
    signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout.on('data', collect(stdout));
    child.stderr.on('data', collect(stderr));
    child.on('error', (error: NodeJS.ErrnoException) => {
      if (child.pid !== undefined) return;
      settle(error.code === 'ENOENT' ? { kind: 'missing' } : { kind: 'error', message: error.message });
    });
    child.on('exit', () => {
      exited = true;
      if (killedFor !== null) release(killedFor);
    });
    child.on('close', (code) => {
      if (child.pid === undefined || killedFor !== null) return;
      settle({
        kind: 'exit',
        code: code ?? -1,
        stdout: Buffer.concat(stdout).toString('utf8'),
        stderr: Buffer.concat(stderr).toString('utf8'),
      });
    });
  });
