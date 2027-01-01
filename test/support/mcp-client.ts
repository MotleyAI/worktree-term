import type { Readable, Writable } from 'node:stream';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { ReadBuffer, serializeMessage } from '@modelcontextprotocol/sdk/shared/stdio.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { ErrorCode, McpError, type JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';

/** A client transport over an MCP server's standard input and output. */
export class StreamTransport implements Transport {
  onclose?: (() => void) | undefined;
  onerror?: ((error: Error) => void) | undefined;
  onmessage?: ((message: JSONRPCMessage) => void) | undefined;
  /** Everything the server wrote, as text. */
  written = '';
  private readonly buffer = new ReadBuffer();

  constructor(
    private readonly toServer: Writable,
    private readonly fromServer: Readable,
  ) {}

  start(): Promise<void> {
    this.fromServer.on('data', (chunk: Buffer) => {
      this.written += chunk.toString('utf8');
      this.buffer.append(chunk);
      for (;;) {
        let message: JSONRPCMessage | null;
        try {
          message = this.buffer.readMessage();
        } catch (error) {
          this.onerror?.(error instanceof Error ? error : new Error(String(error)));
          continue;
        }
        if (message === null) break;
        this.onmessage?.(message);
      }
    });
    this.fromServer.once('end', () => this.onclose?.());
    return Promise.resolve();
  }

  send(message: JSONRPCMessage): Promise<void> {
    return new Promise((resolve, reject) => {
      this.toServer.write(serializeMessage(message), (error) => {
        if (error) reject(error);
        else resolve();
      });
    });
  }

  close(): Promise<void> {
    this.toServer.end();
    return Promise.resolve();
  }
}

/** An MCP client connected, handshake done, over `toServer` and `fromServer`. */
export const connectMcp = async (toServer: Writable, fromServer: Readable): Promise<{ client: Client; transport: StreamTransport }> => {
  const transport = new StreamTransport(toServer, fromServer);
  const client = new Client({ name: 'wtd-test', version: '0.0.0-test' });
  await client.connect(transport);
  return { client, transport };
};

const INVALID_PARAMS: number = ErrorCode.InvalidParams;

/** A tool call's outcome: whether it is marked as an error, its text, and whether the SDK refused the arguments instead. */
export interface ToolOutcome {
  isError: boolean;
  text: string;
  /** The server answered with the JSON-RPC invalid-params error rather than a tool result. */
  rejected: boolean;
}

/** Calls `name`; only an invalid-arguments rejection comes back as an outcome, every other failure is thrown. */
export const callTool = async (
  client: Client,
  name: string,
  args: Record<string, unknown> = {},
  timeout = 30_000,
): Promise<ToolOutcome> => {
  try {
    const result = await client.callTool({ name, arguments: args }, undefined, { timeout });
    const content: unknown = result.content;
    if (!Array.isArray(content)) throw new Error(`tool result without content: ${JSON.stringify(result)}`);
    const text = content
      .map((part: unknown) => (typeof part === 'object' && part !== null && 'text' in part ? String(part.text) : ''))
      .join('');
    return { isError: result.isError === true, text, rejected: false };
  } catch (error) {
    if (error instanceof McpError && error.code === INVALID_PARAMS) {
      return { isError: true, text: error.message, rejected: true };
    }
    throw error;
  }
};

/** The parsed JSON result of a call that must succeed. */
export const callOk = async (client: Client, name: string, args: Record<string, unknown> = {}, timeout?: number): Promise<unknown> => {
  const outcome = await callTool(client, name, args, timeout);
  if (outcome.isError) throw new Error(`${name} failed: ${outcome.text}`);
  return JSON.parse(outcome.text);
};

/** The text of a call that must return a tool result marked as an error. */
export const callError = async (client: Client, name: string, args: Record<string, unknown> = {}, timeout?: number): Promise<string> => {
  const outcome = await callTool(client, name, args, timeout);
  if (outcome.rejected) throw new Error(`${name} was rejected instead of returning an error result: ${outcome.text}`);
  if (!outcome.isError) throw new Error(`${name} succeeded: ${outcome.text}`);
  return outcome.text;
};

/** Every line `written` holds, each parsed; throws on a line that is not a JSON-RPC message. */
export const jsonRpcLines = (written: string): unknown[] =>
  written
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => {
      const value: unknown = JSON.parse(line);
      if (typeof value !== 'object' || value === null || !('jsonrpc' in value) || value.jsonrpc !== '2.0') {
        throw new Error(`not a JSON-RPC message: ${line}`);
      }
      return value;
    });

const unread = z.strictObject({ host: z.string(), repo: z.string().nullable(), cause: z.string() });

const listed = z.strictObject({
  host: z.string(),
  repo: z.string(),
  path: z.string(),
  branch: z.string().nullable(),
  main: z.boolean(),
  starred: z.boolean(),
  savedSession: z.boolean().nullable(),
  terminals: z.array(
    z.strictObject({ termId: z.int(), preset: z.string(), state: z.enum(['working', 'idle', 'input']), exited: z.boolean() }),
  ),
});

const picked = { host: z.string(), repo: z.string(), path: z.string(), branch: z.string(), unread: z.array(unread) };

const listResult = z.strictObject({ worktrees: z.array(listed), unread: z.array(unread) });
const starResult = z.strictObject({ ...picked, starred: z.boolean() });
const sessionResult = z.strictObject({ ...picked, termId: z.int(), preset: z.string(), command: z.string().nullable() });

/** A host, or one repo of it, that a call could not read. */
export type UnreadHost = z.infer<typeof unread>;
/** A worktree entry of `list_worktrees`. */
export type ListedWorktree = z.infer<typeof listed>;
export type ListResult = z.infer<typeof listResult>;
export type StarResult = z.infer<typeof starResult>;
export type SessionResult = z.infer<typeof sessionResult>;

/** `value` parsed as a `list_worktrees` result. */
export const asList = (value: unknown): ListResult => listResult.parse(value);
/** `value` parsed as a `star_worktree` result. */
export const asStar = (value: unknown): StarResult => starResult.parse(value);
/** `value` parsed as a `start_session` result. */
export const asSession = (value: unknown): SessionResult => sessionResult.parse(value);
