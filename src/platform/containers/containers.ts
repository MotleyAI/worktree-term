import { spawn } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import { posix } from 'node:path';
import { z } from 'zod';

/** How long each Docker command may run before it is killed. */
const COMMAND_DEADLINE_MS = 20_000;
/** How much of a command's error output is kept: its end, where the last line is. */
const MAX_STDERR = 64 * 1024;

/** Why removing the containers failed. */
export type ContainerFailure = 'missing' | 'failed' | 'timed-out';

/** The ids removed, or why the removal failed. */
export type ContainerRemoval =
  | { readonly ok: true; readonly removed: readonly string[] }
  | { readonly ok: false; readonly failure: ContainerFailure; readonly reason: string };

class DockerError extends Error {
  constructor(
    readonly failure: ContainerFailure,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

const inspected = z.array(
  z.object({
    Id: z.string(),
    Mounts: z.array(
      z
        .object({ Type: z.string(), Source: z.string().optional() })
        .refine((m) => m.Type !== 'bind' || m.Source !== undefined, 'a bind mount without a source'),
    ),
  }),
);

/** Parses `docker inspect` output; throws a DockerError when it is not the expected JSON. */
const parseInspect = (output: string): z.infer<typeof inspected> => {
  try {
    return inspected.parse(JSON.parse(output));
  } catch (error) {
    throw new DockerError('failed', 'cannot parse the output of docker inspect', { cause: error });
  }
};

const dockerProgram = (): string => {
  const value = process.env['WTD_DOCKER'];
  return value === undefined || value === '' ? 'docker' : value;
};

const nonEmptyLines = (text: string): string[] =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');

/** Docker's report of an id that no longer exists. */
const GONE = /no such (?:object|container): /i;

/** Runs Docker with `args`, resolving to its exit status and output; rejects with a DockerError when it cannot start or is killed at `deadlineMs`. */
const docker = (args: readonly string[], deadlineMs: number): Promise<{ code: number | null; stdout: string; stderr: string }> =>
  new Promise((resolve, reject) => {
    const file = dockerProgram();
    const child = spawn(file, args, { stdio: ['ignore', 'pipe', 'pipe'], env: process.env });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-MAX_STDERR);
    });
    // Settles at the deadline: a child of the program may hold the pipes open past the kill.
    const deadline = setTimeout(() => {
      reject(new DockerError('timed-out', 'timed out'));
      child.stdout.destroy();
      child.stderr.destroy();
      child.kill('SIGKILL');
    }, deadlineMs);
    child.once('error', (error) => {
      clearTimeout(deadline);
      const missing = 'code' in error && error.code === 'ENOENT';
      reject(new DockerError(missing ? 'missing' : 'failed', missing ? `cannot find ${file}` : `cannot start ${file}: ${error.message}`));
    });
    child.once('close', (code) => {
      clearTimeout(deadline);
      resolve({ code, stdout, stderr });
    });
  });

/** Runs Docker with `args`; a non-zero exit fails with its last error line unless every error line reports a gone id. */
const dockerTolerant = async (args: readonly string[], deadlineMs: number): Promise<string> => {
  const { code, stdout, stderr } = await docker(args, deadlineMs);
  const errors = nonEmptyLines(stderr);
  if (code !== 0 && (errors.length === 0 || !errors.every((line) => GONE.test(line)))) {
    throw new DockerError('failed', errors.at(-1) ?? `docker ${args[0] ?? ''} exited with status ${String(code)}`);
  }
  return stdout;
};

/** `path` normalised without trailing separators; null unless absolute. */
const normalised = (path: string): string | null => {
  if (!posix.isAbsolute(path)) return null;
  const clean = posix.normalize(path);
  // normalize collapses repeated separators, so at most one trails.
  return clean !== '/' && clean.endsWith('/') ? clean.slice(0, -1) : clean;
};

/** Whether `source` is one of `roots` or inside one. */
const matches = (source: string, roots: readonly string[]): boolean => {
  const path = normalised(source);
  if (path === null) return false;
  return roots.some((root) => path === root || path.startsWith(root === '/' ? root : `${root}/`));
};

/** Force-removes the running containers with a bind mount whose source is one of `roots` or inside one. */
export const removeContainersMounting = async (roots: readonly string[], deadlineMs = COMMAND_DEADLINE_MS): Promise<ContainerRemoval> => {
  const clean = roots.map(normalised).filter((root) => root !== null);
  try {
    const ids = nonEmptyLines(await dockerTolerant(['ps', '-q', '--no-trunc'], deadlineMs));
    if (ids.length === 0) return { ok: true, removed: [] };
    const output = await dockerTolerant(['inspect', '--type', 'container', ...ids], deadlineMs);
    const matched = parseInspect(output)
      .filter((c) => c.Mounts.some((m) => m.Type === 'bind' && matches(m.Source ?? '', clean)))
      .map((c) => c.Id);
    if (matched.length === 0) return { ok: true, removed: [] };
    const echoed = new Set(nonEmptyLines(await dockerTolerant(['rm', '-f', ...matched], deadlineMs)));
    return { ok: true, removed: matched.filter((id) => echoed.has(id)) };
  } catch (error) {
    if (error instanceof DockerError) return { ok: false, failure: error.failure, reason: error.message };
    throw error;
  }
};

/** The roots of the containers mounting `path`: `path`, then its real path when that differs; `path` alone when it does not resolve. */
export const containerRoots = async (path: string): Promise<string[]> => {
  try {
    const real = await realpath(path);
    return real === path ? [path] : [path, real];
  } catch (error) {
    if (error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return [path];
    throw error;
  }
};
