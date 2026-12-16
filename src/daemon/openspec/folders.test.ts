import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findFolders } from './folders.js';

const ID = 'dev-1-foo';

let wt: string;

beforeEach(() => {
  wt = mkdtempSync(join(tmpdir(), 'wtd-folders-'));
});

afterEach(() => {
  rmSync(wt, { recursive: true, force: true });
});

const dir = (...parts: string[]): void => {
  mkdirSync(join(wt, ...parts), { recursive: true });
};

const archive = (...names: string[]): void => {
  for (const name of names) dir('openspec', 'changes', 'archive', name);
};

describe('findFolders', () => {
  it('finds nothing without an openspec directory', async () => {
    expect(await findFolders(wt, ID)).toBeNull();
  });

  it('finds nothing when openspec is a file', async () => {
    writeFileSync(join(wt, 'openspec'), '');
    expect(await findFolders(wt, ID)).toBeNull();
  });

  it('finds neither folder in an empty openspec directory', async () => {
    dir('openspec');
    expect(await findFolders(wt, ID)).toEqual({ active: false, archived: null });
  });

  it('finds the active folder', async () => {
    dir('openspec', 'changes', ID);
    expect(await findFolders(wt, ID)).toEqual({ active: true, archived: null });
  });

  it('does not take a file for the active folder', async () => {
    dir('openspec', 'changes');
    writeFileSync(join(wt, 'openspec', 'changes', ID), '');
    expect(await findFolders(wt, ID)).toEqual({ active: false, archived: null });
  });

  it('finds the newest of several dated archives', async () => {
    archive('2026-11-01-dev-1-foo', '2026-12-16-dev-1-foo', '2025-12-31-dev-1-foo');
    expect(await findFolders(wt, ID)).toEqual({ active: false, archived: '2026-12-16-dev-1-foo' });
  });

  it('ignores names not matching YYYY-MM-DD-<id> and files', async () => {
    archive(
      '2026-11-01-dev-1-foo',
      'dev-1-foo',
      '2026-12-16-dev-1-foo-bar',
      '2026-12-6-dev-1-foo',
      'x2026-12-16-dev-1-foo',
      '2026-12-16-dev-1-foo.bak',
      '2026-12-16-dev-1-fo',
    );
    writeFileSync(join(wt, 'openspec', 'changes', 'archive', '2027-01-01-dev-1-foo'), '');
    expect(await findFolders(wt, ID)).toEqual({ active: false, archived: '2026-11-01-dev-1-foo' });
  });

  it("does not take another id's archive", async () => {
    archive('2026-12-16-dev-1-foo');
    expect(await findFolders(wt, 'foo')).toEqual({ active: false, archived: null });
    expect(await findFolders(wt, '1-foo')).toEqual({ active: false, archived: null });
  });

  it('finds both folders at once', async () => {
    dir('openspec', 'changes', ID);
    archive('2026-12-16-dev-1-foo');
    expect(await findFolders(wt, ID)).toEqual({ active: true, archived: '2026-12-16-dev-1-foo' });
  });
});
