import { inspect } from 'node:util';

/** The text of a thrown value. */
export const errorText = (error: unknown): string => {
  if (error instanceof Error) return error.message;
  return typeof error === 'string' ? error : inspect(error);
};

/** `error`'s text on one line: whitespace runs holding a newline become one space. */
export const oneLine = (error: unknown): string => errorText(error).replace(/\s+/g, (run) => (run.includes('\n') ? ' ' : run));
