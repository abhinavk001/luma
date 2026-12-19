import { createRequire } from 'node:module';
import { Command, CommanderError } from 'commander';
import pc from 'picocolors';
import { registerCommands } from './commands/index.js';
import { LumaError } from './util/errors.js';

// Resolves from both src/program.ts (dev) and dist/cli.js (built).
const pkg = createRequire(import.meta.url)('../package.json') as { version: string };

export function buildProgram(): Command {
  const program = new Command()
    .name('luma')
    .description('Pull and push agent skills and agent definitions from a shared Git registry')
    .version(pkg.version, '-v, --version')
    .option('--offline', 'use cached registry copies without fetching (or set LUMA_OFFLINE=1)')
    .showHelpAfterError()
    .exitOverride();
  registerCommands(program);
  return program;
}

export async function main(argv: string[] = process.argv): Promise<number> {
  try {
    await buildProgram().parseAsync(argv);
    return 0;
  } catch (err) {
    if (err instanceof CommanderError) return err.exitCode; // help, version, bad args
    if (err instanceof LumaError) {
      console.error(pc.red(`error: ${err.message}`));
      if (err.hint) console.error(pc.dim(err.hint));
      return err.exitCode;
    }
    console.error(pc.red('Unexpected error (this is a bug in luma):'));
    console.error(err);
    return 1;
  }
}
