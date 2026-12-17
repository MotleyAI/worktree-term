import { createReadStream } from 'node:fs';

export interface TaskCount {
  done: number;
  total: number;
}

const TASK = /^\s*[-*] \[([ xX])\] /;
const MAX_KEPT = 4096;

/** Counts the task lines of `file`, streamed in full; 0 of 0 without it. */
export const countTasks = async (file: string): Promise<TaskCount> => {
  const count: TaskCount = { done: 0, total: 0 };
  const take = (line: string): void => {
    const mark = TASK.exec(line)?.[1];
    if (mark === undefined) return;
    count.total++;
    if (mark !== ' ') count.done++;
  };
  let rest = '';
  try {
    for await (const chunk of createReadStream(file, { encoding: 'utf8' })) {
      const lines = (rest + String(chunk)).split('\n');
      // A line's start decides whether it is a task, so memory stays bounded on a huge line.
      rest = (lines.pop() ?? '').slice(0, MAX_KEPT);
      for (const line of lines) take(line);
    }
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return { done: 0, total: 0 };
    throw error;
  }
  take(rest);
  return count;
};
