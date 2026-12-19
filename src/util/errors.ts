/**
 * Error shown to the user. `hint` is an optional next step printed under the message.
 * Anything that is not a LumaError is treated as a bug and printed with its stack.
 */
export class LumaError extends Error {
  constructor(
    message: string,
    readonly hint?: string,
    readonly exitCode = 1,
  ) {
    super(message);
    this.name = 'LumaError';
  }
}

export class NotImplementedError extends LumaError {
  constructor(command: string, phase: string) {
    super(`'${command}' is not implemented yet.`, `Planned for ${phase} (see PLAN.md).`, 2);
    this.name = 'NotImplementedError';
  }
}
