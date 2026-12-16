import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { countTasks } from './tasks.js';

let dir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'wtd-tasks-'));
  file = join(dir, 'tasks.md');
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('countTasks', () => {
  it('counts 7 of 9 tasks', async () => {
    writeFileSync(file, ['## 1. Do', ...Array<string>(7).fill('- [x] done'), '- [ ] open', '- [ ] open', ''].join('\n'));
    expect(await countTasks(file)).toEqual({ done: 7, total: 9 });
  });

  it.each([
    ['- [x] a', 1, 1],
    ['- [X] a', 1, 1],
    ['* [x] a', 1, 1],
    ['* [ ] a', 0, 1],
    ['- [ ] a', 0, 1],
    ['  - [x] indented sub-task', 1, 1],
    ['\t* [ ] tab-indented', 0, 1],
    ['- [x] a\r', 1, 1],
    ['- [x]', 0, 0],
    ['- [x]a', 0, 0],
    ['-[x] a', 0, 0],
    ['- [y] a', 0, 0],
    ['+ [x] a', 0, 0],
    ['1. [x] a', 0, 0],
    ['text - [x] a', 0, 0],
    ['- [  ] a', 0, 0],
  ])('counts %j as %i done of %i', async (line, done, total) => {
    writeFileSync(file, `# Tasks\n\n${line}\n`);
    expect(await countTasks(file)).toEqual({ done, total });
  });

  it('counts 0 of 0 without the file', async () => {
    expect(await countTasks(join(dir, 'missing.md'))).toEqual({ done: 0, total: 0 });
  });

  it('counts 0 of 0 in an empty file', async () => {
    writeFileSync(file, '');
    expect(await countTasks(file)).toEqual({ done: 0, total: 0 });
  });

  it('counts a 3 MiB file in full, its last line without a newline included', async () => {
    const filler = `${'x'.repeat(1023)}\n`;
    writeFileSync(file, `- [ ] first\n${filler.repeat(3 * 1024)}- [x] last`);
    expect(await countTasks(file)).toEqual({ done: 1, total: 2 });
  });

  it('counts a task line spanning a read chunk boundary once', async () => {
    const lines = Array.from({ length: 20_000 }, (_, i) => (i % 2 === 0 ? `- [x] task ${String(i)}` : `- [ ] task ${String(i)}`));
    writeFileSync(file, lines.join('\n'));
    expect(await countTasks(file)).toEqual({ done: 10_000, total: 20_000 });
  });
});
