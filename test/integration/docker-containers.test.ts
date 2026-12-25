import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { removeContainersMounting } from '../../src/platform/containers/index.js';

// Opt-in: needs a reachable Docker daemon; pulls WTD_TEST_DOCKER_IMAGE (default busybox) when missing.
vi.setConfig({ testTimeout: 120_000, hookTimeout: 300_000 });

const IMAGE = process.env['WTD_TEST_DOCKER_IMAGE'] ?? 'busybox:1.37';
const LABEL = `wtd-test=${randomBytes(8).toString('hex')}`;

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** Runs docker, killed after `timeout` ms; fails with no output when docker cannot start or is killed. */
const dockerWithin = (timeout: number, ...args: string[]): Run => {
  const result = spawnSync('docker', args, { encoding: 'utf8', timeout, killSignal: 'SIGKILL' });
  if (result.error !== undefined) return { status: null, stdout: '', stderr: result.error.message };
  return { status: result.status, stdout: result.stdout.trim(), stderr: result.stderr.trim() };
};

const docker = (...args: string[]): Run => dockerWithin(30_000, ...args);

const reachable = docker('info', '--format', '{{.ServerVersion}}').status === 0;

let dir: string;

/** Starts a labelled container bind-mounting `source` at `destination`; returns its full id. */
const start = (source: string, destination: string): string => {
  const run = docker('run', '-d', '--label', LABEL, '-v', `${source}:${destination}`, IMAGE, 'sleep', '300');
  if (run.status !== 0) throw new Error(`docker run failed: ${run.stderr}`);
  return run.stdout;
};

const runningOfTest = (): string[] =>
  docker('ps', '-q', '--no-trunc', '--filter', `label=${LABEL}`)
    .stdout.split('\n')
    .filter((id) => id !== '');

describe.skipIf(!reachable)('removeContainersMounting against a real Docker daemon', () => {
  beforeAll(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'wtd-docker-')));
    if (docker('image', 'inspect', IMAGE).status !== 0) {
      const pull = dockerWithin(240_000, 'pull', IMAGE);
      if (pull.status !== 0) throw new Error(`docker pull ${IMAGE} failed: ${pull.stderr}`);
    }
  });

  afterAll(() => {
    const ids = docker('ps', '-aq', '--filter', `label=${LABEL}`)
      .stdout.split('\n')
      .filter((id) => id !== '');
    if (ids.length > 0) docker('rm', '-f', ...ids);
    rmSync(dir, { recursive: true, force: true });
  });

  it('removes the containers bind-mounting the path or a directory inside it, and no other', async () => {
    const path = join(dir, 'wt');
    for (const sub of [join(path, 'data'), `${path}x`, join(dir, 'other')]) mkdirSync(sub, { recursive: true });
    const mounting = start(path, '/work');
    const inside = start(join(path, 'data'), '/data');
    const sibling = start(`${path}x`, '/work');
    const atDestination = start(join(dir, 'other'), path);
    const result = await removeContainersMounting([path]);
    expect(result.ok).toBe(true);
    expect(result.ok ? [...result.removed].sort((a, b) => a.localeCompare(b)) : []).toEqual(
      [mounting, inside].sort((a, b) => a.localeCompare(b)),
    );
    expect(runningOfTest().sort((a, b) => a.localeCompare(b))).toEqual([sibling, atDestination].sort((a, b) => a.localeCompare(b)));
  });
});
