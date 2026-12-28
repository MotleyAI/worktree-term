import { dirname, join } from 'node:path';
import { createDerive, dirAt, type Derive } from './derive.js';
import { createSessions, type Sessions } from './monitor.js';
import { configDirOf } from './paths.js';
import { watchDir } from './watch.js';

export { createSessions, type SessionWatch, type Sessions, type SessionsOptions } from './monitor.js';

const DEBOUNCE_MS = 100;

export interface ClaudeSessionsOptions {
  env: Readonly<Record<string, string | undefined>>;
  home: string;
  log: (line: string) => void;
}

const nothing: Derive = () => Promise.resolve({ ok: true, value: null, targets: [] });

/** Claude sessions read from the config dir `env` and `home` name, with real file-system watches. */
export const createClaudeSessions = ({ env, home, log }: ClaudeSessionsOptions): Sessions => {
  const config = configDirOf(env, home);
  if (!config.ok) {
    log(config.error);
    return createSessions({ derive: nothing, ancestor: () => Promise.resolve(null), watch: watchDir, log, debounceMs: DEBOUNCE_MS });
  }
  const candidates = [join(config.dir, 'projects'), config.dir, dirname(config.dir)];
  return createSessions({
    derive: createDerive(config.dir),
    ancestor: async () => {
      for (const path of candidates) {
        const dir = await dirAt(path);
        if (dir !== null) return dir;
      }
      return null;
    },
    watch: watchDir,
    log,
    debounceMs: DEBOUNCE_MS,
  });
};
