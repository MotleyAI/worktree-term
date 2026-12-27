import { open, stat } from 'node:fs/promises';
import { dirname } from 'node:path';

/** How far into a log a conversation line is looked for. */
const READ_CAP = 1024 * 1024;
const CHUNK = 64 * 1024;
const NEWLINE = 0x0a;

export interface LogReader {
  /** The modification time of the log at `path` when it holds a conversation line, else null. */
  check: (path: string) => Promise<number | null>;
  /** Forgets the counted logs directly in `dir` other than `names`. */
  keep: (dir: string, names: ReadonlySet<string>) => void;
}

interface Counted {
  dev: number;
  ino: number;
  size: number;
}

const isConversation = (line: Buffer): boolean => {
  const text = line.toString('utf8');
  if (!text.includes('"user"') && !text.includes('"assistant"')) return false;
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value !== 'object' || value === null || Array.isArray(value) || !('type' in value)) return false;
    return value.type === 'user' || value.type === 'assistant';
  } catch {
    // Not JSON: a line that does not count.
    return false;
  }
};

/** Whether the first READ_CAP bytes of `path` hold a conversation line, reading no further than it. */
const holdsConversation = async (path: string): Promise<{ found: boolean; dev: number; ino: number; size: number; mtimeMs: number }> => {
  const file = await open(path, 'r');
  try {
    const info = await file.stat();
    const buffer = Buffer.alloc(CHUNK);
    let pending = Buffer.alloc(0);
    let read = 0;
    const result = (found: boolean) => ({ found, dev: info.dev, ino: info.ino, size: info.size, mtimeMs: info.mtimeMs });
    while (read < READ_CAP) {
      const { bytesRead } = await file.read(buffer, 0, Math.min(CHUNK, READ_CAP - read), null);
      if (bytesRead === 0) break;
      read += bytesRead;
      let data = Buffer.concat([pending, buffer.subarray(0, bytesRead)]);
      for (let end = data.indexOf(NEWLINE); end !== -1; end = data.indexOf(NEWLINE)) {
        if (isConversation(data.subarray(0, end))) return result(true);
        data = data.subarray(end + 1);
      }
      pending = Buffer.from(data);
    }
    return result(pending.length > 0 && isConversation(pending));
  } finally {
    await file.close();
  }
};

const isMissing = (error: unknown): boolean => error instanceof Error && 'code' in error && error.code === 'ENOENT';

/** Checks session logs, remembering counted ones so an appended log is not read again. */
export const createLogReader = (): LogReader => {
  const counted = new Map<string, Counted>();
  return {
    check: async (path) => {
      try {
        const known = counted.get(path);
        if (known !== undefined) {
          const info = await stat(path);
          if (info.dev === known.dev && info.ino === known.ino && info.size >= known.size) {
            known.size = info.size;
            return info.mtimeMs;
          }
        }
        const found = await holdsConversation(path);
        if (!found.found) {
          counted.delete(path);
          return null;
        }
        counted.set(path, { dev: found.dev, ino: found.ino, size: found.size });
        return found.mtimeMs;
      } catch (error) {
        counted.delete(path);
        if (isMissing(error)) return null;
        throw error;
      }
    },
    keep: (dir, names) => {
      for (const path of counted.keys()) {
        if (dirname(path) === dir && !names.has(path.slice(dir.length + 1))) counted.delete(path);
      }
    },
  };
};
