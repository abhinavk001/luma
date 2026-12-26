import type { Command } from 'commander';
import { loadConfig } from '../config/config.js';
import { findItem, openRegistry, parseItemSpec } from '../registry/index.js';
import { AGENT_FORMATS, selectTargets } from '../targets/index.js';
import { LumaError } from '../util/errors.js';
import { dim, displayPath, print, shortSha, success, warn } from '../util/output.js';
import { planInstalls, writeInstall } from '../workspace/index.js';
import { reportProblems } from './browse.js';

interface PullOptions {
  target?: string[];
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
    .option(
      '--target <tools>',
      `agent tools to install for, comma-separated: ${AGENT_FORMATS.join(', ')} (default: luma.yaml, then your config, then tools found in the project, then claude)`,
      parseTargetOption,
    )
    .option('--to <dir>', "directory to install into instead of the tool's own folder")
    .option('--global', 'install into your user-level folders instead of the current workspace')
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

      const { targets, detected } = await selectTargets(await loadConfig(), opts);
      const reg = await openRegistry(opts);
      reportProblems(reg);
      // Resolve and check everything before writing anything.
      const items = specs.map((s) => findItem(reg.items, s, reg.registry.name));
      const { plans, skipped } = await planInstalls(items, reg.cache.dir, targets, opts);

      const conflicts = plans.filter((p) => p.state === 'differs');
      if (conflicts.length > 0 && !opts.force) {
        const list = conflicts.map((p) => `  ${displayPath(p.dest)}`).join('\n');
        throw new LumaError(
          `These already exist and differ from the registry version:\n${list}`,
          'Re-run with --force to overwrite them (local changes will be lost).',
        );
      }

      if (detected) {
        print(dim(`Tools found in this project: ${targets.map((t) => t.id).join(', ')}`));
      }
      for (const plan of plans) {
        const label = `${plan.item.type} '${plan.item.name}' for ${plan.targets.join(', ')}`;
        const where = displayPath(plan.dest);
        if (plan.state === 'unchanged') {
          print(`${dim('=')} ${label} is already up to date at ${where}`);
          continue;
        }
        await writeInstall(plan, reg.cache.dir);
        const files = plan.item.files.length;
        const verb = plan.state === 'differs' ? 'Replaced' : 'Installed';
        success(`${verb} ${label} → ${where} ${dim(`(${files} file${files === 1 ? '' : 's'})`)}`);
        for (const w of plan.warnings)
          warn(`${plan.item.name} for ${plan.targets.join(', ')}: ${w}`);
      }
      for (const s of skipped) {
        warn(`Skipped ${s.item.type} '${s.item.name}' for ${s.target}: ${s.reason}`);
        if (s.hint) console.error(dim(`    ${s.hint}`));
      }
      if (plans.length === 0) throw new LumaError('Nothing was installed.');
      print(dim(`From ${reg.registry.name} @ ${shortSha(reg.cache.commit)}`));
    });
}

/** Allows both `--target a,b` and `--target a --target b`. */
function parseTargetOption(value: string, previous: string[] = []): string[] {
  const ids = value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (ids.length === 0) throw new LumaError('--target needs at least one tool.');
  return [...previous, ...ids];
}
