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

  const stub = (name: string, phase: string) => () => {
    throw new NotImplementedError(name, phase);
  };

  // Phase 3
  program
    .command('new <type> <name>')
    .description('Scaffold a new skill or agent')
    .action(stub('new', 'Phase 3'));
  program
    .command('validate [path]')
    .description('Validate skills and agents')
    .action(stub('validate', 'Phase 3'));
  program
    .command('push <path>')
    .description('Propose a skill or agent to the registry as a pull request')
    .option('-m, --message <msg>', 'commit message')
    .option('--draft', 'open the PR as a draft')
    .action(stub('push', 'Phase 3'));
}
