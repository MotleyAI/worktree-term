import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { alive } from './daemon-host.js';

/** How the shim treats runs that pass `--no-optional-locks`; every other run goes to the real git. */
export type GitShimMode = 'pass' | 'hang' | 'fail';

/** One recorded run: the directory it ran in and its arguments. */
export interface GitShimCall {
  cwd: string;
  args: string[];
}

const realGit = (): string => execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();

/** A `git` first on PATH that records every run and hangs or fails the ones passing `--no-optional-locks` when told, except in one directory. */
export class GitShim {
  readonly path: string;
  private readonly calls_: string;
  private readonly mode: string;
  private readonly hung_: string;

  constructor(readonly dir: string) {
    const bin = join(dir, 'bin');
    mkdirSync(bin, { recursive: true });
    this.calls_ = join(dir, 'calls');
    this.mode = join(dir, 'mode');
    this.hung_ = join(dir, 'hung');
    writeFileSync(this.calls_, '');
    writeFileSync(this.hung_, '');
    this.behave('pass');
    const script = [
      '#!/bin/sh',
      'started=$(date +%s%3N)',
      String.raw`printf '%s\0%s\n' "$(pwd -P)" "$(printf '%s\037' "$@")" >> '${this.calls_}'`,
      `mode=$(sed -n 1p '${this.mode}')`,
      `except=$(sed -n 2p '${this.mode}')`,
      'case " $* " in',
      '  *" --no-optional-locks "*)',
      '    if [ "$(pwd -P)" != "$except" ]; then',
      '      case "$mode" in',
      `        hang) echo "$$ $started" >> '${this.hung_}'; exec sleep 600 ;;`,
      "        fail) echo 'fatal: scripted failure' >&2; exit 128 ;;",
      '      esac',
      '    fi ;;',
      'esac',
      `exec '${realGit()}' "$@"`,
      '',
    ].join('\n');
    writeFileSync(join(bin, 'git'), script, { mode: 0o755 });
    this.path = [bin, process.env['PATH'] ?? ''].join(delimiter);
  }

  /** Sets how later runs behave; runs in `except` always go to the real git. */
  behave(mode: GitShimMode, except = ''): void {
    writeFileSync(this.mode, `${mode}\n${except}\n`);
  }

  calls(): GitShimCall[] {
    return readFileSync(this.calls_, 'utf8')
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => {
        const [cwd = '', args = ''] = line.split('\0');
        return { cwd, args: args.split('\x1f').filter((a) => a !== '') };
      });
  }

  /** Runs in `cwd` of the git subcommand `subcommand` that passed `--no-optional-locks`. */
  lockless(subcommand: string, cwd?: string): GitShimCall[] {
    return this.calls().filter(
      (c) => c.args.includes('--no-optional-locks') && c.args.includes(subcommand) && (cwd === undefined || c.cwd === cwd),
    );
  }

  /** The runs that hung, alive or not, with when each started (ms since the epoch). */
  hung(): { pid: number; startedAt: number }[] {
    return existsSync(this.hung_)
      ? readFileSync(this.hung_, 'utf8')
          .split('\n')
          .filter((line) => line !== '')
          .map((line) => {
            const [pid = 0, startedAt = 0] = line.split(' ').map(Number);
            return { pid, startedAt };
          })
      : [];
  }

  /** Pids of the hung runs still alive. */
  running(): number[] {
    return this.hung()
      .map((h) => h.pid)
      .filter((pid) => alive(pid));
  }

  /** Kills every hung run still alive. */
  cleanup(): void {
    for (const pid of this.running()) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ESRCH')) throw error;
      }
    }
  }
}
