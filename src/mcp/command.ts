import type { Preset, Terminal } from '../protocol/index.js';

/** The longest command a terminal takes. */
const MAX_COMMAND = 8192;

const DEFAULT_PRESET = 'claude';

/** What the resume guard needs of the picked worktree. */
export interface SessionTarget {
  /** Whether it has a saved Claude session; null when not reported. */
  saved: boolean | null;
  terminals: readonly Terminal[];
}

export interface SessionOptions {
  preset?: string | undefined;
  prompt?: string | undefined;
  resume?: boolean | undefined;
}

const QUOTED_QUOTE = String.raw`'\''`;

/** `text` as one single-quoted shell argument. */
const quote = (text: string): string => `'${text.replaceAll("'", QUOTED_QUOTE)}'`;

const checkResume = (preset: Preset, target: SessionTarget): void => {
  if (preset.name !== DEFAULT_PRESET) throw new Error(`resume needs the ${DEFAULT_PRESET} preset, not ${preset.name}`);
  if (target.saved === null) throw new Error('the saved Claude sessions are not known yet; try again');
  if (!target.saved) throw new Error('the worktree has no saved session to resume');
  const running = target.terminals.find((t) => t.preset === DEFAULT_PRESET && t.exit === null);
  if (running !== undefined) throw new Error(`terminal ${String(running.termId)} is running ${DEFAULT_PRESET} in the worktree`);
};

/** The preset and command a new session runs; throws for an unknown preset or a refused option. */
export const sessionCommand = (
  presets: readonly Preset[],
  target: SessionTarget,
  { preset: name = DEFAULT_PRESET, prompt, resume = false }: SessionOptions,
): { preset: Preset; command: string | null } => {
  const preset = presets.find((p) => p.name === name);
  if (preset === undefined) throw new Error(`no preset named '${name}'; presets: ${presets.map((p) => p.name).join(', ')}`);
  if (preset.command === null) {
    if (prompt !== undefined || resume) throw new Error(`preset ${preset.name} has no command to pass a prompt or resume to`);
    return { preset, command: null };
  }
  if (resume) checkResume(preset, target);
  let command = preset.command;
  if (resume) command += ' --continue';
  if (prompt !== undefined) command += ` ${quote(prompt)}`;
  if (command.length > MAX_COMMAND) throw new Error(`the command is ${String(command.length)} characters, over ${String(MAX_COMMAND)}`);
  return { preset, command };
};
