import { cancel, isCancel } from '@clack/prompts';
import { LumaError } from './errors.js';

/** True if there is a person to answer questions. */
export const canPrompt = (): boolean =>
  Boolean(process.stdin.isTTY && process.stdout.isTTY && !process.env.CI);

/** Unwraps a prompt's answer; Ctrl+C stops the command. */
export async function answer<T>(prompt: Promise<T>): Promise<Exclude<T, symbol>> {
  const value = await prompt;
  if (isCancel(value)) {
    cancel('Cancelled.');
    throw new LumaError('Nothing was changed.');
  }
  return value as Exclude<T, symbol>;
}
