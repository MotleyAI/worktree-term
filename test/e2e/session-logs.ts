import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { decodeMessage, encodeMessage } from '../../src/protocol/index.js';

const USER = '{"type":"user","message":{"role":"user","content":"hi"}}\n';
/** 2026-12-27 11:09:42 in Asia/Kolkata. */
export const LAST_MS = Date.UTC(2026, 11, 27, 5, 39, 42);

/** Claude Code's project directory name for `path` (paths here are short, so never hashed). */
const nameOf = (path: string): string => path.replaceAll(/[^A-Za-z0-9]/g, '-');

/** Writes a session log for `path` under `home`'s `~/.claude`; returns the file. */
export const sessionLog = (home: string, path: string, name = 's1.jsonl'): string => {
  const dir = join(home, '.claude', 'projects', nameOf(path));
  mkdirSync(dir, { recursive: true });
  const file = join(dir, name);
  writeFileSync(file, USER);
  utimesSync(file, LAST_MS / 1000, LAST_MS / 1000);
  return file;
};

export interface SessionsRoute {
  /** Holds back every `claudeSessions` from now until `release`. */
  hold: () => void;
  /** Delivers the held `claudeSessions` in order and passes later ones through. */
  release: () => void;
  /** `claudeSessions` held back so far. */
  held: () => number;
  /** Adds an entry for each of `paths` to every `claudeSessions` of `host`'s `repo` passed from now on. */
  add: (host: number, repo: string, paths: readonly string[]) => void;
  /** Sends the page the latest `repoState` of `host`'s `repo` again. */
  replayState: (host: number, repo: string) => void;
  /** Sends the page the latest `claudeSessions` of `host`'s `repo` again, as passed. */
  replaySessions: (host: number, repo: string) => void;
}

const keyOf = (host: number, repo: string): string => `${String(host)}\n${repo}`;

/** Routes the page's WebSockets through the test, shaping the hub's `claudeSessions`; call before the page loads. */
export const routeSessions = async (page: Page): Promise<SessionsRoute> => {
  let holding = false;
  const held: string[] = [];
  const added = new Map<string, readonly string[]>();
  const states = new Map<string, string>();
  const latest = new Map<string, string>();
  let toPage = (message: string): void => {
    throw new Error(`no WebSocket session to send ${message}`);
  };
  await page.routeWebSocket(
    (url) => url.pathname === '/ws',
    (ws) => {
      const server = ws.connectToServer();
      toPage = (message) => {
        ws.send(message);
      };
      ws.onMessage((message) => {
        server.send(message);
      });
      server.onMessage((message) => {
        const m = typeof message === 'string' ? decodeMessage('hubToBrowser', message) : null;
        if (typeof message !== 'string' || m?.t !== 'host') {
          ws.send(message);
          return;
        }
        const event = m.m;
        if (event.t === 'repoState') states.set(keyOf(m.host, event.repo), message);
        if (event.t !== 'claudeSessions') {
          ws.send(message);
          return;
        }
        const key = keyOf(m.host, event.repo);
        const extra = (added.get(key) ?? [])
          .filter((p) => !event.sessions.some((s) => s.worktree === p))
          .map((worktree) => ({ worktree, last: 0 }));
        const sessions = [...event.sessions, ...extra].sort((a, b) => (a.worktree < b.worktree ? -1 : 1));
        const shaped = encodeMessage('hubToBrowser', { ...m, m: { ...event, sessions } });
        latest.set(key, shaped);
        if (holding) held.push(shaped);
        else ws.send(shaped);
      });
    },
  );
  const replay = (from: Map<string, string>, host: number, repo: string): void => {
    const message = from.get(keyOf(host, repo));
    if (message === undefined) throw new Error(`nothing to replay for ${repo} on host ${String(host)}`);
    toPage(message);
  };
  return {
    hold: () => {
      holding = true;
    },
    release: () => {
      holding = false;
      for (const message of held.splice(0)) toPage(message);
    },
    held: () => held.length,
    add: (host, repo, paths) => {
      added.set(keyOf(host, repo), paths);
    },
    replayState: (host, repo) => {
      replay(states, host, repo);
    },
    replaySessions: (host, repo) => {
      replay(latest, host, repo);
    },
  };
};
