import { rm } from 'node:fs/promises';
import type { Command } from 'commander';
import { loadConfig, saveConfig } from '../config/config.js';
import { git } from '../gitx/git.js';
import { itemName } from '../item/schema.js';
import { registryCacheDir, scanRegistry, syncCache } from '../registry/index.js';
import { LumaError } from '../util/errors.js';
import { dim, print, success, table, warn } from '../util/output.js';

export function registerRegistryCommands(program: Command): void {
  const registry = program.command('registry').description('Manage configured registries');

  registry
    .command('add <name> <git-url>')
    .description('Add a registry (any URL that `git clone` accepts)')
    .option('--branch <branch>', 'branch to read from', 'main')
    .option('--default', 'make it the default registry')
    .action(async (name: string, url: string, opts: { branch: string; default?: boolean }) => {
      if (!itemName.safeParse(name).success) {
        throw new LumaError(
          `Registry name '${name}' is not valid.`,
          'Use kebab-case, for example: team or acme-skills.',
        );
      }
      const config = await loadConfig();
      if (config.registries[name]) {
        throw new LumaError(
          `Registry '${name}' already exists.`,
          `Remove it first: luma registry remove ${name}`,
        );
      }

      // Checks auth and the branch before anything is saved.
      const heads = await git(['ls-remote', '--heads', url, `refs/heads/${opts.branch}`], {
        timeout: 60_000,
      });
      if (!heads.trim()) {
        throw new LumaError(
          `Branch '${opts.branch}' does not exist in ${url}.`,
          'Pass the right branch with --branch <name>.',
        );
      }

      const entry = { url, branch: opts.branch };
      const cache = await syncCache({ name, ...entry });
      const { items, problems } = await scanRegistry(cache.dir);

      config.registries[name] = entry;
      const isOnly = Object.keys(config.registries).length === 1;
      if (opts.default || isOnly) config.defaultRegistry = name;
      await saveConfig(config);

      const skills = items.filter((i) => i.type === 'skill').length;
      const agents = items.length - skills;
      success(
        `Added registry '${name}' (${url}, branch ${opts.branch}): ${skills} skills, ${agents} agents.`,
      );
      if (config.defaultRegistry === name) print(dim(`'${name}' is the default registry.`));
      if (problems.length > 0) {
        const n = problems.length;
        warn(`${n} invalid ${n === 1 ? 'entry' : 'entries'} in the registry will be ignored.`);
      }
    });

  registry
    .command('list')
    .description('List configured registries')
    .action(async () => {
      const config = await loadConfig();
      const entries = Object.entries(config.registries);
      if (entries.length === 0) {
        print('No registries configured. Add one with: luma registry add <name> <git-url>');
        return;
      }
      table(
        entries.map(([name, r]) => [
          name === config.defaultRegistry ? '*' : ' ',
          name,
          r.branch,
          r.url,
        ]),
        [' ', 'NAME', 'BRANCH', 'URL'],
      );
    });

  registry
    .command('remove <name>')
    .description('Remove a registry and its cached copy')
    .action(async (name: string) => {
      const config = await loadConfig();
      if (!config.registries[name]) throw new LumaError(`Unknown registry '${name}'.`);
      delete config.registries[name];
      if (config.defaultRegistry === name) {
        const remaining = Object.keys(config.registries);
        config.defaultRegistry = remaining.length === 1 ? remaining[0] : undefined;
      }
      await saveConfig(config);
      await rm(registryCacheDir(name), { recursive: true, force: true });
      success(`Removed registry '${name}'.`);
      if (config.defaultRegistry) print(dim(`'${config.defaultRegistry}' is now the default.`));
    });

  registry
    .command('set-default <name>')
    .description('Choose the registry used when --registry is not given')
    .action(async (name: string) => {
      const config = await loadConfig();
      if (!config.registries[name]) throw new LumaError(`Unknown registry '${name}'.`);
      config.defaultRegistry = name;
      await saveConfig(config);
      success(`'${name}' is now the default registry.`);
    });
}
