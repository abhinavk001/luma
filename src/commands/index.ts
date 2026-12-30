import type { Command } from 'commander';
import { NotImplementedError } from '../util/errors.js';
import { registerBrowseCommands } from './browse.js';
import { registerDoctorCommand } from './doctor.js';
import { registerHooksCommands } from './hooks.js';
import { registerInitCommand } from './init.js';
import { registerInstallCommand } from './install.js';
import { registerManageCommands } from './manage.js';
import { registerPullCommand } from './pull.js';
import { registerRegistryCommands } from './registry.js';

const planned = new WeakSet<Command>();

/** True for commands that are in --help but not built yet. The generated docs leave them out. */
export const isPlanned = (command: Command): boolean => planned.has(command);

/** Registers every command from PLAN.md §5. Later phases are stubs until they land. */
export function registerCommands(program: Command): void {
  // Phase 1
  registerRegistryCommands(program);
  registerDoctorCommand(program);
  registerBrowseCommands(program);
  registerPullCommand(program);

  // Phase 2
  registerInitCommand(program);
  registerInstallCommand(program);
  registerManageCommands(program);
  registerHooksCommands(program);

  const stub = (usage: string, phase: string): Command => {
    const command = program.command(usage);
    planned.add(command);
    return command.action(() => {
      throw new NotImplementedError(command.name(), phase);
    });
  };

  // Phase 3
  stub('new <type> <name>', 'Phase 3').description('Scaffold a new skill or agent');
  stub('validate [path]', 'Phase 3').description('Validate skills and agents');
  stub('push <path>', 'Phase 3')
    .description('Propose a skill or agent to the registry as a pull request')
    .option('-m, --message <msg>', 'commit message')
    .option('--draft', 'open the PR as a draft');
}
