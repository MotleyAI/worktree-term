import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { alive, waitUntil } from '../../../test/support/daemon-host.js';
import { runBounded } from './run.js';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'wtd-openspec-run-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const options = (fields: { timeoutMs?: number; maxOutput?: number; signal?: AbortSignal } = {}) => ({
  cwd: dir,
  timeoutMs: 5000,
  maxOutput: 1024 * 1024,
  ...fields,
});

const recordPidAndSleep = (pidFile: string): string => `echo $$ > '${pidFile}'; exec sleep 60`;

const pidIn = async (pidFile: string): Promise<number> =>
  waitUntil(() => {
    try {
      const pid = Number(readFileSync(pidFile, 'utf8'));
      return pid > 0 ? pid : undefined;
    } catch {
      return undefined;
    }
  }, 'the child to record its pid');

describe('runBounded', () => {
  it('yields the exit code, stdout and stderr, run in cwd', async () => {
    expect(await runBounded('sh', ['-c', 'pwd; echo err >&2; exit 3'], options())).toEqual({
      kind: 'exit',
      code: 3,
      stdout: `${dir}\n`,
      stderr: 'err\n',
    });
  });

  it('yields missing for a command that is not on PATH', async () => {
    expect(await runBounded('wtd-no-such-command', [], options())).toEqual({ kind: 'missing' });
  });

  it('kills a child that overruns its timeout', async () => {
    const pidFile = join(dir, 'pid');
    const started = Date.now();
    const outcome = runBounded('sh', ['-c', recordPidAndSleep(pidFile)], options({ timeoutMs: 300 }));
    const pid = await pidIn(pidFile);
    expect(await outcome).toEqual({ kind: 'timeout' });
    expect(Date.now() - started).toBeLessThan(5000);
    expect(alive(pid)).toBe(false);
  });

  it('kills a child printing more than its output cap and yields overflow', async () => {
    const pidFile = join(dir, 'pid');
    const outcome = runBounded('sh', ['-c', `echo $$ > '${pidFile}'; exec yes`], options({ maxOutput: 4096 }));
    const pid = await pidIn(pidFile);
    expect(await outcome).toEqual({ kind: 'overflow' });
    expect(alive(pid)).toBe(false);
  });

  it('yields output of exactly the cap', async () => {
    expect(await runBounded('sh', ['-c', 'head -c 4096 /dev/zero'], options({ maxOutput: 4096 }))).toMatchObject({ kind: 'exit', code: 0 });
  });

  it('kills a child when its signal aborts', async () => {
    const pidFile = join(dir, 'pid');
    const abort = new AbortController();
    const outcome = runBounded('sh', ['-c', recordPidAndSleep(pidFile)], options({ signal: abort.signal }));
    const pid = await pidIn(pidFile);
    abort.abort();
    expect(await outcome).toEqual({ kind: 'aborted' });
    expect(alive(pid)).toBe(false);
  });

  it('starts nothing for an aborted signal', async () => {
    const abort = new AbortController();
    abort.abort();
    expect(await runBounded('sh', ['-c', `touch '${join(dir, 'ran')}'`], options({ signal: abort.signal }))).toEqual({ kind: 'aborted' });
  });
});
