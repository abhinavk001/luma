import path from 'node:path';
import { multiselect, select } from '@clack/prompts';
import type { Command } from 'commander';
import { allTargets, getTargets, selectTargets } from '../targets/index.js';
import { LumaError } from '../util/errors.js';
import { dim, print, success } from '../util/output.js';
import { answer, canPrompt } from '../util/prompt.js';
import { exists, Manifest, openWorkspace, Registries, saveWorkspace } from '../workspace/index.js';
import { offerHooks } from './hooks.js';
import { parseTargetOption } from './pull.js';

interface InitOptions {
  registry?: string;
  target?: string[];
  commit?: boolean;
  gitignore?: boolean;
  yes?: boolean;
}

export function registerInitCommand(program: Command): void {
  program
    .command('init')
    .description('Create luma.yaml for this project')
    .option('--registry <name>', 'registry to use')
    .option('--target <tools>', 'agent tools to install for, comma-separated', parseTargetOption)
    .option('--commit', 'commit installed files to git (default)')
    .option('--gitignore', 'gitignore installed files and run `luma install` instead')
    .option('--yes', 'use defaults instead of asking')
    .action(async (_opts, cmd: Command) => init(cmd.optsWithGlobals<InitOptions>()));
}

async function init(opts: InitOptions): Promise<void> {
  if (opts.commit && opts.gitignore) {
    throw new LumaError('Use either --commit or --gitignore, not both.');
  }
  const root = process.cwd();
  if (await exists(path.join(root, 'luma.yaml'))) {
    throw new LumaError(
      'This project already has a luma.yaml.',
      'Edit it, then run `luma install`.',
    );
  }
  const ws = await openWorkspace();
  if (ws.root !== root) {
    throw new LumaError(`This folder is part of the luma project at ${ws.root}.`);
  }
  const ask = canPrompt() && !opts.yes;
  const registries = new Registries(ws);
  const names = Object.keys(ws.config.registries);

  let registry = opts.registry;
  if (!registry && ask && names.length > 1) {
    registry = await answer(
      select({
        message: 'Which registry?',
        options: names.map((n) => ({ value: n, label: n, hint: ws.config.registries[n]!.url })),
        initialValue: ws.config.defaultRegistry,
      }),
    );
  }
  registry ??= registries.defaultName();
  registries.get(registry); // fails if it is not configured

  const all = allTargets(ws.config.targets);
  let targets = (await selectTargets(ws.config, { target: opts.target, cwd: root })).targets.map(
    (t) => t.id,
  );
  if (!opts.target && ask) {
    targets = await answer(
      multiselect({
        message: 'Which agent tools does this project use?',
        options: [...all.keys()].map((id) => ({ value: id, label: id })),
        initialValues: targets,
        required: true,
      }),
    );
  }
  getTargets(targets, all, '--target');

  let commitFiles = !opts.gitignore;
  if (!opts.commit && !opts.gitignore && ask) {
    commitFiles = await answer(
      select({
        message: 'How should this project store installed skills and agents?',
        options: [
          {
            value: true,
            label: 'Commit them to git (recommended)',
            hint: "Everyone who clones the repo has them right away, and changes show up in PRs. Best for a few items, or when some teammates don't use luma.",
          },
          {
            value: false,
            label: 'Gitignore them and run `luma install`',
            hint: 'Like package.json and node_modules: only luma.yaml and luma.lock are committed. Best for dozens of items, or many repos sharing them. CI needs registry access.',
          },
        ],
      }),
    );
    print(dim('You can change commitFiles in luma.yaml later.'));
  }

  const manifest = Manifest.create(root);
  manifest.set('registry', registry);
  manifest.set('targets', targets);
  manifest.set('commitFiles', commitFiles);
  ws.manifest = manifest;
  // Recorded right away, so a teammate can find the registry before anything is installed.
  ws.lock.registries[registry] = registries.lockEntry(registry);
  await saveWorkspace(ws);

  success('Created luma.yaml and luma.lock. Commit both.');
  print(dim('Next: luma list, then luma pull <name>'));
  if (!commitFiles && ask) await offerHooks(ws);
  else if (!commitFiles) {
    print(dim('To install automatically after git pull, in each clone: luma hooks add'));
  }
}
