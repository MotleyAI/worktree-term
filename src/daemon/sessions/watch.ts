import { watch } from 'node:fs';
import type { SessionsOptions } from './monitor.js';

/** Watches a directory, not recursively, with `fs.watch`; any event counts as a change. */
export const watchDir: SessionsOptions['watch'] = (path, changed, failed) => {
  const watcher = watch(path, { persistent: false }, () => {
    changed();
  });
  watcher.on('error', failed);
  return {
    close: () => {
      watcher.close();
    },
  };
};
