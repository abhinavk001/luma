import type { Command } from 'commander';
import { NotImplementedError } from '../util/errors.js';

/** Registers every command from PLAN.md §5. Each is a stub until its phase lands. */
export function registerCommands(program: Command): void {
  const stub = (name: string, phase: string) => () => {
    throw new NotImplementedError(name, phase);
  };

  const registry = program.command('registry').description('Manage configured registries');
  registry
    .command('add <name> <git-url>')
    .description('Add a registry')
    .option('--branch <branch>', 'branch to read from', 'main')
    .option('--default', 'make it the default registry')
    .action(stub('registry add', 'Phase 1'));
  registry.command('list').description('List registries').action(stub('registry list', 'Phase 1'));
  registry
    .command('remove <name>')
    .description('Remove a registry')
    .action(stub('registry remove', 'Phase 1'));

  program
    .command('doctor')
    .description('Check git, auth and cache health')
    .action(stub('doctor', 'Phase 1'));
  program
    .command('list')
    .description('List skills and agents in the registry')
    .option('--type <type>', 'skill or agent')
    .option('--registry <name>', 'registry to use')
    .action(stub('list', 'Phase 1'));
  program
    .command('search <query>')
    .description('Search by name, description or tag')
    .action(stub('search', 'Phase 1'));
  program
    .command('show <name>')
    .description('Show details for one item')
    .action(stub('show', 'Phase 1'));
  program
    .command('pull <name>')
    .description('Install a skill or agent into this workspace (name or name@ref)')
    .option('--to <path>', 'install path')
    .option('--global', 'install into the user-level directory')
    .option('--force', 'overwrite local changes')
    .action(stub('pull', 'Phase 1'));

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
