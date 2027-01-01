import type { Readable, Writable } from 'node:stream';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { registerTools, type HubFunction } from './server.js';

/** How long a call waits for the hosts to be read by default. */
const READ_MS = 15_000;

export interface McpRun {
  /** The package version. */
  version: string;
  hub: HubFunction;
  /** Shortens the time the hosts may take to be read. */
  readMs?: number | undefined;
  input: Readable;
  output: Writable;
}

/** Serves the MCP server on `input` and `output` until `input` ends. */
export const serveMcp = async ({ version, hub, readMs = READ_MS, input, output }: McpRun): Promise<void> => {
  const server = new McpServer({ name: 'wtd', version });
  registerTools(server, { version, hub, readMs });
  const ended = new Promise<void>((resolve, reject) => {
    input.once('end', resolve);
    input.once('close', resolve);
    input.once('error', reject);
    output.once('error', reject);
  });
  await server.connect(new StdioServerTransport(input, output));
  try {
    await ended;
  } finally {
    await server.close();
  }
};
