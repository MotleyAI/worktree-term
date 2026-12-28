import { isAbsolute, join } from 'node:path';

/** Longest project directory name Claude Code writes before hashing the rest. */
const MAX_NAME = 200;

/** Claude Code's 32-bit Java-style string hash over UTF-16 code units. */
const hash = (text: string): number => {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = ((h << 5) - h + text.charCodeAt(i)) | 0; // NOSONAR(S7767,S7758) — 32-bit wrap over code units, as Claude Code
  return h;
};

/** The name of the directory under `<config>/projects` where Claude Code keeps `path`'s sessions. */
export const projectDirName = (path: string): string => {
  const name = path.replaceAll(/[^A-Za-z0-9]/g, '-');
  if (name.length <= MAX_NAME) return name;
  return `${name.slice(0, MAX_NAME)}-${Math.abs(hash(path)).toString(36)}`;
};

export type ConfigDir = { ok: true; dir: string } | { ok: false; error: string };

/** Claude Code's config dir: an absolute `CLAUDE_CONFIG_DIR`, else `<home>/.claude`. */
export const configDirOf = (env: Readonly<Record<string, string | undefined>>, home: string): ConfigDir => {
  const value = env['CLAUDE_CONFIG_DIR'];
  if (value === undefined || value === '') return { ok: true, dir: join(home, '.claude') };
  if (!isAbsolute(value)) return { ok: false, error: `CLAUDE_CONFIG_DIR ${value} is not an absolute path; no Claude sessions are shown` };
  return { ok: true, dir: value };
};
