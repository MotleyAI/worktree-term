import { watch } from 'node:fs';
import type { ChangesOptions } from './monitor.js';

/** Watches a directory with `fs.watch`; any event counts as a change. */
export const watchTarget: ChangesOptions['watch'] = (target, changed, failed) => {
  const watcher = watch(target.path, { recursive: target.recursive, persistent: false }, () => {
    changed();
  });
  watcher.on('error', failed);
  return {
    close: () => {
      watcher.close();
    },
  };
};
