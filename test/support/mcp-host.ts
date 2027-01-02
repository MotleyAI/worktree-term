import { chmodSync, mkdirSync, readdirSync, readlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { Exit, WtdProcess } from './daemon-host.js';
import type { HubHost } from './hub-host.js';
import { connectMcp, type StreamTransport } from './mcp-client.js';

/** A running `wtd mcp` with a connected client. */
export interface McpServer {
  process: WtdProcess;
  client: Client;
  transport: StreamTransport;
  /** Ends the server's standard input and resolves with its exit. */
  stop: () => Promise<Exit>;
}

/** Starts `wtd mcp` on `host` and completes the MCP handshake. */
export const startMcp = async (host: HubHost, env: Record<string, string | undefined> = {}): Promise<McpServer> => {
  const server = host.wtd(['mcp'], env);
  const { stdin, stdout } = server.child;
  if (stdin === null || stdout === null) throw new Error('wtd mcp has no stdio pipes');
  const { client, transport } = await connectMcp(stdin, stdout);
  return {
    process: server,
    client,
    transport,
    stop: async () => {
      stdin.end();
      return server.exited;
    },
  };
};

/** Writes a `claude` into `host.stubDir` that prints its arguments and stays running; returns a PATH finding it first. */
export const claudeStub = (host: HubHost): string => {
  const path = join(host.stubDir, 'claude');
  writeFileSync(path, '#!/bin/sh\nprintf "CLAUDE-ARGS:[%s]\\n" "$*"\nexec sleep 600\n');
  chmodSync(path, 0o755);
  return `${host.stubDir}:${process.env['PATH'] ?? ''}`;
};

/** How many sockets process `pid` holds open. */
export const socketCount = (pid: number): number =>
  readdirSync(`/proc/${String(pid)}/fd`).filter((fd) => {
    try {
      return readlinkSync(`/proc/${String(pid)}/fd/${fd}`).startsWith('socket:');
    } catch {
      return false;
    }
  }).length;

/** Claude Code's project directory name for `path` (paths here are short, so never hashed). */
export const claudeProjectName = (path: string): string => path.replaceAll(/[^A-Za-z0-9]/g, '-');

/** Writes a saved Claude session log for worktree `path` under the Claude config directory `config`. */
export const saveClaudeSession = (config: string, path: string): void => {
  const dir = join(config, 'projects', claudeProjectName(path));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 's1.jsonl'), '{"type":"user","message":{"role":"user","content":"hi"}}\n');
};
