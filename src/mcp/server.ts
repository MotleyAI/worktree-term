import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { sessionCommand } from './command.js';
import { oneLine } from './errors.js';
import { filterWorktrees, pickWorktree, type Found } from './pick.js';
import { readHosts, type Reading } from './read.js';
import { HubSession } from './session.js';

/** Makes a hub of this version serve and gives its port and token. */
export type HubFunction = () => Promise<{ port: number; token: string }>;

export interface ToolDeps {
  version: string;
  hub: HubFunction;
  readMs: number;
}

const COLS = 80;
const ROWS = 24;

const text = z.string().min(1).max(4096);
const filter = {
  repo: text.optional().describe("A repo's absolute path, or its last path segment"),
  host: text.optional().describe('A host name as the hub lists it'),
};
const branch = text.describe('The checked-out branch, matched exactly');

const ok = (value: unknown): CallToolResult => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });

const failed = (error: unknown): CallToolResult => ({ content: [{ type: 'text', text: oneLine(error) }], isError: true });

/** Runs `act` on one hub session that is closed once it answers; every failure becomes an error result. */
const call = async (
  deps: ToolDeps,
  sessions: boolean,
  act: (reading: Reading, session: HubSession) => Promise<unknown>,
): Promise<CallToolResult> => {
  let session: HubSession | null = null;
  try {
    const { port, token } = await deps.hub();
    session = new HubSession({ port, token, version: deps.version });
    const [reading] = await Promise.all([readHosts(session, { readMs: deps.readMs, sessions }), session.open()]);
    return ok(await act(reading, session));
  } catch (error) {
    return failed(error);
  } finally {
    session?.close();
  }
};

const picked = (found: Found): { host: string; repo: string; path: string; branch: string } => ({
  host: found.host,
  repo: found.repo,
  path: found.worktree.path,
  branch: found.worktree.branch ?? '',
});

const listed = (found: Found): unknown => ({
  host: found.host,
  repo: found.repo,
  path: found.worktree.path,
  branch: found.worktree.detached ? null : found.worktree.branch,
  main: found.worktree.main,
  starred: found.starred,
  savedSession: found.saved,
  terminals: found.terminals.map((t) => ({ termId: t.termId, preset: t.preset, state: t.state, exited: t.exit !== null })),
});

/** Registers the three tools on `server`. */
export const registerTools = (server: McpServer, deps: ToolDeps): void => {
  server.registerTool(
    'list_worktrees',
    {
      description:
        'List the worktrees of every host worktree-term knows: host, repo, path, branch, star, saved Claude session and terminals, plus the hosts that could not be read.',
      inputSchema: z.strictObject(filter),
      annotations: { readOnlyHint: true },
    },
    (args) =>
      call(deps, true, ({ survey }) => {
        const worktrees = filterWorktrees(survey, args).map(listed);
        const unread = args.host === undefined ? survey.unread : survey.unread.filter((u) => u.host === args.host);
        return Promise.resolve({ worktrees, unread });
      }),
  );

  server.registerTool(
    'star_worktree',
    {
      description:
        "Set or clear the star of the worktree checked out on a branch, as the sidebar's star does. Fails, listing the candidates, unless exactly one worktree matches.",
      inputSchema: z.strictObject({ branch, starred: z.boolean().describe('true to star, false to clear'), ...filter }),
      annotations: { idempotentHint: true },
    },
    ({ starred, ...pick }) =>
      call(deps, false, async ({ survey }, session) => {
        const { found, unread } = pickWorktree(survey, pick);
        await session.request(found.hostIdx, { t: 'setChecked', worktree: found.worktree.path, checked: starred });
        return { ...picked(found), starred, unread };
      }),
  );

  server.registerTool(
    'start_session',
    {
      description:
        "Open a new terminal in the worktree checked out on a branch, running a preset (default claude). `prompt` is appended to the preset's command as one quoted argument; `resume` adds --continue to resume the worktree's saved Claude session. The terminal keeps running after this call and shows on every page.",
      inputSchema: z.strictObject({
        branch,
        ...filter,
        preset: z.string().min(1).max(64).optional().describe('A preset name; default claude'),
        prompt: z.string().min(1).optional().describe('An initial prompt for the program'),
        resume: z.boolean().optional().describe('Resume the saved Claude session (claude preset only)'),
      }),
    },
    ({ preset, prompt, resume, ...pick }) =>
      call(deps, resume === true, async ({ survey, presets }, session) => {
        const { found, unread } = pickWorktree(survey, pick);
        const chosen = sessionCommand(presets, found, { preset, prompt, resume });
        const reply = await session.request(found.hostIdx, {
          t: 'createTerm',
          worktree: found.worktree.path,
          preset: chosen.preset.name,
          command: chosen.command,
          cols: COLS,
          rows: ROWS,
          memory: chosen.preset.memory ?? {},
        });
        if (reply.t !== 'termCreated') throw new Error('the daemon created no terminal');
        return { ...picked(found), termId: reply.term.termId, preset: chosen.preset.name, command: chosen.command, unread };
      }),
  );
};
