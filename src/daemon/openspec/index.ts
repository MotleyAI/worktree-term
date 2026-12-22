import { createDerive, createRepoTargets } from './derive.js';
import { createChanges, type Changes } from './monitor.js';
import { runBounded } from './run.js';
import { watchTarget } from './watch.js';

export { createChanges, type ChangeReport, type ChangeWatch, type Changes, type ChangesOptions } from './monitor.js';

const DEBOUNCE_MS = 100;

/** Change statuses derived with the real git and file-system watches; `log` gets failures. */
export const createChangeStatuses = (log: (line: string) => void): Changes =>
  createChanges({
    derive: createDerive(runBounded),
    repoTargets: createRepoTargets(runBounded),
    watch: watchTarget,
    log,
    debounceMs: DEBOUNCE_MS,
  });
