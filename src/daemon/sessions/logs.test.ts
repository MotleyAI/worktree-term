import { closeSync, mkdtempSync, openSync, renameSync, rmSync, truncateSync, utimesSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createLogReader, type LogReader } from './logs.js';

const MIB = 1024 * 1024;
const USER = '{"type":"user","message":{"role":"user","content":"hi"}}\n';
const ASSISTANT = '{"type":"assistant","message":{"role":"assistant","content":"ok"}}\n';
const SUMMARY = '{"type":"summary","summary":"Earlier work","leafUuid":"x"}\n';
const SNAPSHOT = '{"type":"file-history-snapshot","messageId":"m","snapshot":{}}\n';
/** 2026-12-27 11:09:42 UTC. */
const MTIME_MS = 1798369782000;

let dir: string;
let reader: LogReader;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'wtd-logs-'));
  reader = createLogReader();
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const log = (content: string, name = 's1.jsonl'): string => {
  const path = join(dir, name);
  writeFileSync(path, content);
  utimesSync(path, MTIME_MS / 1000, MTIME_MS / 1000);
  return path;
};

/** Overwrites `path` from its start without replacing the file, keeping its identity. */
const overwrite = (path: string, content: string): void => {
  const fd = openSync(path, 'r+');
  writeSync(fd, content, 0);
  closeSync(fd);
};

describe('a session log', () => {
  it.each([
    ['a user line', USER],
    ['an assistant line', ASSISTANT],
    ['a user line after a summary and a snapshot', SUMMARY + SNAPSHOT + USER],
    ['a user line after lines that are not JSON', 'garbage\n{"type":\n' + USER],
    ['a user line without a trailing newline', USER.trimEnd()],
  ])('counts with %s, giving its modification time', async (_name, content) => {
    expect(await reader.check(log(content))).toBe(MTIME_MS);
  });

  it.each([
    ['only a summary', SUMMARY],
    ['only a snapshot', SNAPSHOT],
    ['a summary and a snapshot', SUMMARY + SNAPSHOT],
    ['lines that are not JSON', 'not json\n{"type":"user"\n'],
    ['a JSON array', '["user"]\n'],
    ['a JSON string', '"user"\n'],
    ['a type in another case', '{"type":"User"}\n'],
    ['a user type nested deeper', '{"type":"progress","data":{"type":"user"}}\n'],
    ['nothing', ''],
  ])('does not count with %s', async (_name, content) => {
    expect(await reader.check(log(content))).toBeNull();
  });

  it('counts a user line starting within the first MiB', async () => {
    const filler = `${'x'.repeat(MIB - USER.length - 1)}\n`;
    expect(await reader.check(log(filler + USER))).toBe(MTIME_MS);
  });

  it('does not count a user line starting after the first MiB', async () => {
    const filler = `${'x'.repeat(MIB)}\n`;
    expect(await reader.check(log(filler + USER))).toBeNull();
  });

  it('counts once a line is appended that qualifies', async () => {
    const path = log(SUMMARY);
    expect(await reader.check(path)).toBeNull();
    writeFileSync(path, USER, { flag: 'a' });
    utimesSync(path, MTIME_MS / 1000, MTIME_MS / 1000);
    expect(await reader.check(path)).toBe(MTIME_MS);
  });
});

describe('the cache', () => {
  it('does not read a counted log again when it grows, and gives its new time', async () => {
    const path = log(USER);
    expect(await reader.check(path)).toBe(MTIME_MS);
    // A longer non-qualifying text written over the same file: re-reading it would stop it counting.
    overwrite(path, `${SUMMARY}${'x'.repeat(USER.length)}\n`);
    utimesSync(path, (MTIME_MS + 60_000) / 1000, (MTIME_MS + 60_000) / 1000);
    expect(await reader.check(path)).toBe(MTIME_MS + 60_000);
  });

  it('reads a counted log again when its size drops', async () => {
    const path = log(USER + USER);
    expect(await reader.check(path)).toBe(MTIME_MS);
    overwrite(path, SUMMARY);
    truncateSync(path, SUMMARY.length);
    expect(await reader.check(path)).toBeNull();
  });

  it('reads a log again when it was replaced by a file of the same size', async () => {
    const path = log(USER);
    expect(await reader.check(path)).toBe(MTIME_MS);
    const replacement = join(dir, 'replacement.tmp');
    const same = `${'{"type":"summary"}'.padEnd(USER.length - 1)}\n`;
    expect(same).toHaveLength(USER.length);
    writeFileSync(replacement, same);
    renameSync(replacement, path);
    expect(await reader.check(path)).toBeNull();
  });

  it('reads a counted log again once it was forgotten', async () => {
    const path = log(USER);
    expect(await reader.check(path)).toBe(MTIME_MS);
    overwrite(path, `${SUMMARY}${'x'.repeat(USER.length)}\n`);
    reader.keep(dir, new Set(['other.jsonl']));
    expect(await reader.check(path)).toBeNull();
  });

  it('keeps remembering the logs it is told to keep', async () => {
    const path = log(USER);
    expect(await reader.check(path)).toBe(MTIME_MS);
    overwrite(path, `${SUMMARY}${'x'.repeat(USER.length)}\n`);
    reader.keep(dir, new Set(['s1.jsonl']));
    reader.keep(join(dir, 'elsewhere'), new Set());
    expect(await reader.check(path)).not.toBeNull();
  });

  it('keeps logs of different paths apart', async () => {
    const a = log(USER, 'a.jsonl');
    const b = log(SUMMARY, 'b.jsonl');
    expect(await reader.check(a)).toBe(MTIME_MS);
    expect(await reader.check(b)).toBeNull();
  });
});
