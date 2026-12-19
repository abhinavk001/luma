import type { Command } from 'commander';
import { NotImplementedError } from '../util/errors.js';
import { registerBrowseCommands } from './browse.js';
import { registerDoctorCommand } from './doctor.js';
import { registerPullCommand } from './pull.js';
import { registerRegistryCommands } from './registry.js';

/** Registers every command from PLAN.md §5. Later phases are stubs until they land. */
export function registerCommands(program: Command): void {
  // Phase 1
  registerRegistryCommands(program);
  registerDoctorCommand(program);
  registerBrowseCommands(program);
  registerPullCommand(program);

  const stub = (name: string, phase: string) => () => {
    throw new NotImplementedError(name, phase);
  };

  // Phase 2
  program
    .command('install')
    .description('Install everything listed in luma.yaml')
    .action(stub('install', 'Phase 2'));
  program
    .command('status')
    .description('Show outdated or locally modified items')
    .action(stub('status', 'Phase 2'));
  program
    .command('diff <name>')
    .description('Diff local vs locked vs remote')
    .action(stub('diff', 'Phase 2'));
  program
    .command('update [name]')
    .description('Update items to the latest version')
    .action(stub('update', 'Phase 2'));
  program
    .command('remove <name>')
    .description('Remove an installed item')
    .action(stub('remove', 'Phase 2'));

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
    .option('--no-pr', 'push the branch without opening a PR')
    .option('--draft', 'open the PR as a draft')
    .action(stub('push', 'Phase 3'));
}
