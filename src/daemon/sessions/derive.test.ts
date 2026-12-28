import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Worktree } from '../../protocol/index.js';
import { createDerive, type Derive } from './derive.js';
import { projectDirName } from './paths.js';

const USER = '{"type":"user","message":{"role":"user","content":"hi"}}\n';
const SUMMARY = '{"type":"summary","summary":"Earlier work"}\n';
/** 2026-12-27 11:09:42 UTC and its minute. */
const AT_11_09_42 = Date.UTC(2026, 11, 27, 11, 9, 42);
const AT_11_09 = Date.UTC(2026, 11, 27, 11, 9);
const AT_10_00_30 = Date.UTC(2026, 11, 27, 10, 0, 30);

let root: string;
let config: string;
let derive: Derive;
const signal = new AbortController().signal;

const worktree = (path: string): Worktree => ({
  path,
  head: null,
  branch: 'b',
  detached: false,
  locked: false,
  prunable: false,
  bare: false,
  main: false,
});

const projectDir = (path: string): string => join(config, 'projects', projectDirName(path));

/** Writes `content` to `<project dir of path>/<name>`, modified at `mtimeMs`. */
const log = (path: string, name: string, content: string, mtimeMs = AT_11_09_42): string => {
  const dir = projectDir(path);
  const file = join(dir, name);
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, content);
  utimesSync(file, mtimeMs / 1000, mtimeMs / 1000);
  return file;
};

/** A success finding `last` and watching the directories at `paths`, whatever their identities. */
const ANY_ID: unknown = expect.stringMatching(/^\d+:\d+$/);

const ok = (last: number | null, paths: readonly string[]): unknown => ({
  ok: true,
  value: last,
  targets: paths.map((path) => ({ path, id: ANY_ID })),
});

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'wtd-sessions-')));
  config = join(root, 'cfg');
  mkdirSync(join(config, 'projects'), { recursive: true });
  derive = createDerive(config);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('createDerive', () => {
  it('finds a session and gives its time truncated to the minute, watching its project directory', async () => {
    const wt = join(root, 'a');
    mkdirSync(wt);
    log(wt, 's1.jsonl', USER);
    expect(await derive(worktree(wt), signal)).toEqual(ok(AT_11_09, [projectDir(wt)]));
  });

  it('gives the newest session log’s time', async () => {
    const wt = join(root, 'a');
    mkdirSync(wt);
    log(wt, 'old.jsonl', USER, AT_10_00_30);
    log(wt, 'new.jsonl', USER, AT_11_09_42);
    expect(await derive(worktree(wt), signal)).toEqual(ok(AT_11_09, [projectDir(wt)]));
  });

  it('ignores a newer log without a conversation', async () => {
    const wt = join(root, 'a');
    mkdirSync(wt);
    log(wt, 'talk.jsonl', USER, AT_10_00_30);
    log(wt, 'summary.jsonl', SUMMARY, AT_11_09_42);
    expect(await derive(worktree(wt), signal)).toEqual(ok(Date.UTC(2026, 11, 27, 10, 0), [projectDir(wt)]));
  });

  it('finds nothing and watches nothing without a project directory', async () => {
    const wt = join(root, 'a');
    mkdirSync(wt);
    expect(await derive(worktree(wt), signal)).toEqual(ok(null, []));
  });

  it('finds nothing in a project directory holding only logs without a conversation', async () => {
    const wt = join(root, 'a');
    mkdirSync(wt);
    log(wt, 's1.jsonl', SUMMARY);
    expect(await derive(worktree(wt), signal)).toEqual(ok(null, [projectDir(wt)]));
  });

  it('ignores logs in subdirectories, files of other kinds and a directory named like a log', async () => {
    const wt = join(root, 'a');
    mkdirSync(wt);
    log(wt, 'memory/notes.md', USER);
    log(wt, '0f8e6c3a-uuid/sub.jsonl', USER);
    log(wt, 'notes.json', USER);
    log(wt, 's1.jsonl.bak', USER);
    mkdirSync(join(projectDir(wt), 'dir.jsonl'));
    expect(await derive(worktree(wt), signal)).toEqual(ok(null, [projectDir(wt)]));
  });

  it('ignores a symlink to a session log', async () => {
    const wt = join(root, 'a');
    mkdirSync(wt);
    const target = join(root, 'elsewhere.jsonl');
    writeFileSync(target, USER);
    mkdirSync(projectDir(wt), { recursive: true });
    symlinkSync(target, join(projectDir(wt), 'linked.jsonl'));
    expect(await derive(worktree(wt), signal)).toEqual(ok(null, [projectDir(wt)]));
  });

  it('counts a log under the real path of a worktree listed through a link', async () => {
    const real = join(root, 'real');
    mkdirSync(real);
    const link = join(root, 'link');
    symlinkSync(real, link);
    log(real, 's1.jsonl', USER);
    expect(await derive(worktree(link), signal)).toEqual(ok(AT_11_09, [projectDir(real)]));
  });

  it('takes the newest log across the listed and the real path’s directories, watching both', async () => {
    const real = join(root, 'real');
    mkdirSync(real);
    const link = join(root, 'link');
    symlinkSync(real, link);
    log(link, 'listed.jsonl', USER, AT_11_09_42);
    log(real, 'real.jsonl', USER, AT_10_00_30);
    const derived = await derive(worktree(link), signal);
    expect(derived).toMatchObject({ ok: true, value: AT_11_09 });
    expect(derived.ok ? derived.targets.map((t) => t.path).sort() : null).toEqual([projectDir(link), projectDir(real)].sort());
  });

  it('derives a worktree whose directory is gone from its listed path', async () => {
    const wt = join(root, 'gone');
    log(wt, 's1.jsonl', USER);
    expect(await derive(worktree(wt), signal)).toEqual(ok(AT_11_09, [projectDir(wt)]));
  });

  it('finds nothing when the config dir does not exist', async () => {
    const wt = join(root, 'a');
    mkdirSync(wt);
    expect(await createDerive(join(root, 'missing'))(worktree(wt), signal)).toEqual(ok(null, []));
  });

  it('fails, naming the directory, when a project directory cannot be read', async () => {
    const wt = join(root, 'a');
    mkdirSync(wt);
    log(wt, 's1.jsonl', USER);
    chmodSync(projectDir(wt), 0o000);
    try {
      const derived = await derive(worktree(wt), signal);
      expect(derived.ok).toBe(false);
      if (!derived.ok) expect(derived.error).toContain(projectDir(wt));
    } finally {
      chmodSync(projectDir(wt), 0o700);
    }
  });

  it('notices a log replaced by one without a conversation', async () => {
    const wt = join(root, 'a');
    mkdirSync(wt);
    log(wt, 's1.jsonl', USER);
    expect(await derive(worktree(wt), signal)).toEqual(ok(AT_11_09, [projectDir(wt)]));
    const replacement = log(wt, 'replacement.tmp', `${'{"type":"summary"}'.padEnd(USER.length - 1)}\n`);
    renameSync(replacement, join(projectDir(wt), 's1.jsonl'));
    expect(await derive(worktree(wt), signal)).toEqual(ok(null, [projectDir(wt)]));
  });

  it('gives each directory its identity, which changes when the directory is replaced', async () => {
    const wt = join(root, 'a');
    mkdirSync(wt);
    log(wt, 's1.jsonl', USER);
    const info = statSync(projectDir(wt), { bigint: true });
    const first = await derive(worktree(wt), signal);
    expect(first.ok ? first.targets : null).toEqual([{ path: projectDir(wt), id: `${String(info.dev)}:${String(info.ino)}` }]);
    renameSync(projectDir(wt), join(root, 'old'));
    log(wt, 's1.jsonl', USER);
    const second = await derive(worktree(wt), signal);
    expect(second.ok ? second.targets[0]?.id : null).not.toBe(first.ok ? first.targets[0]?.id : null);
  });

  it('fails carrying its project directories when a log cannot be read', async () => {
    const wt = join(root, 'a');
    mkdirSync(wt);
    const file = log(wt, 's1.jsonl', USER);
    chmodSync(file, 0o000);
    try {
      const derived = await derive(worktree(wt), signal);
      expect(derived.ok).toBe(false);
      expect(derived.targets?.map((t) => t.path)).toEqual([projectDir(wt)]);
    } finally {
      chmodSync(file, 0o600);
    }
  });

  it('reports a log modified before the epoch at 0', async () => {
    const wt = join(root, 'a');
    mkdirSync(wt);
    const file = log(wt, 's1.jsonl', USER);
    // utimes cannot set a time before the epoch; touch can.
    execFileSync('touch', ['-d', '@-1800', file]);
    expect(await derive(worktree(wt), signal)).toEqual(ok(0, [projectDir(wt)]));
  });
});
