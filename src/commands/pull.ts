import type { Command } from 'commander';
import { findItem, openRegistry, parseItemSpec } from '../registry/index.js';
import { LumaError } from '../util/errors.js';
import { dim, displayPath, print, shortSha, success } from '../util/output.js';
import { planInstall, writeInstall } from '../workspace/install.js';
import { reportProblems } from './browse.js';

interface PullOptions {
  to?: string;
  global?: boolean;
  force?: boolean;
  registry?: string;
  offline?: boolean;
}

export function registerPullCommand(program: Command): void {
  program
    .command('pull <names...>')
    .description('Install skills or agents into this workspace (name, skill/name or agent/name)')
    .option('--to <dir>', 'directory to install into instead of .claude/skills or .claude/agents')
    .option('--global', 'install into ~/.claude instead of the current workspace')
    .option('--force', 'overwrite local changes')
    .option('--registry <name>', 'registry to use (default: the default registry)')
    .action(async (names: string[], _opts, cmd: Command) => {
      const opts = cmd.optsWithGlobals<PullOptions>();
      if (opts.to && opts.global) throw new LumaError('Use either --to or --global, not both.');

      const specs = names.map(parseItemSpec);
      const pinned = specs.find((s) => s.ref);
      if (pinned) {
        throw new LumaError(
          `Version pins like '${pinned.name}@${pinned.ref}' are not supported yet.`,
          'They are planned for Phase 2. Pull without @version to get the latest.',
        );
      }

      const reg = await openRegistry(opts);
      reportProblems(reg);
      // Resolve and check everything before writing anything.
      const items = specs.map((s) => findItem(reg.items, s, reg.registry.name));
      const target = { to: opts.to, global: opts.global };
      const plans = await Promise.all(items.map((i) => planInstall(i, reg.cache.dir, target)));

      const conflicts = plans.filter((p) => p.state === 'differs');
      if (conflicts.length > 0 && !opts.force) {
        const list = conflicts.map((p) => `  ${displayPath(p.dest)}`).join('\n');
        throw new LumaError(
          `These already exist and differ from the registry version:\n${list}`,
          'Re-run with --force to overwrite them (local changes will be lost).',
        );
      }

      for (const plan of plans) {
        const label = `${plan.item.type} '${plan.item.name}'`;
        const where = displayPath(plan.dest);
        if (plan.state === 'unchanged') {
          print(`${dim('=')} ${label} is already up to date at ${where}`);
          continue;
        }
        await writeInstall(plan, reg.cache.dir);
        const files = plan.item.files.length;
        const verb = plan.state === 'differs' ? 'Replaced' : 'Installed';
        success(`${verb} ${label} → ${where} ${dim(`(${files} file${files === 1 ? '' : 's'})`)}`);
      }
      print(dim(`From ${reg.registry.name} @ ${shortSha(reg.cache.commit)}`));
    });
}
