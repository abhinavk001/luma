import { confirm } from '@clack/prompts';
import type { Command } from 'commander';
import { dim, displayPath, print, success, warn } from '../util/output.js';
import { answer, canPrompt } from '../util/prompt.js';
import {
  addHooks,
  hooksInstalled,
  openWorkspace,
  removeHooks,
  type Workspace,
} from '../workspace/index.js';

export function registerHooksCommands(program: Command): void {
  const hooks = program
    .command('hooks')
    .description(
      'Run `luma install` automatically after git pull and git switch (this clone only)',
    );

  hooks
    .command('add')
    .description('Add the git hooks to this clone')
    .action(async () => {
      const ws = await openWorkspace();
      await add(ws.root);
      if (ws.manifest?.data.commitFiles !== false) {
        warn('The hooks do nothing here: they are for projects with `commitFiles: false`.');
      }
    });

  hooks
    .command('remove')
    .description('Remove the git hooks luma added to this clone')
    .action(async () => {
      const { removed, manual, line } = await removeHooks((await openWorkspace()).root);
      for (const f of removed) success(`Removed ${f}`);
      if (manual.length > 0) {
        warn(`Not made by luma, so remove this line yourself from ${manual.join(' and ')}:`);
        print(`    ${line}`);
      }
      if (removed.length + manual.length === 0) print('luma has no hooks in this clone.');
    });
}

async function add(root: string): Promise<void> {
  const { results, line } = await addHooks(root);
  for (const r of results) {
    if (r.state === 'added') success(`Added ${displayPath(r.file)}`);
    if (r.state === 'present') print(`${dim('=')} ${displayPath(r.file)} already runs luma`);
  }
  const manual = results.filter((r) => r.state === 'manual').map((r) => displayPath(r.file));
  if (manual.length > 0) {
    warn(`luma doesn't change existing hooks. Add this line to ${manual.join(' and ')}:`);
    print(`    ${line}`);
  }
}

/** Asks once per clone whether to add the hooks, when they would help. */
export async function offerHooks(ws: Workspace): Promise<void> {
  if (ws.manifest?.data.commitFiles !== false || !ws.state?.git) return;
  if (ws.state.project.hooksDeclined || (await hooksInstalled(ws.root))) return;
  if (!canPrompt()) return;
  const yes = await answer(
    confirm({
      message:
        'Add git hooks to this clone, so skills and agents are installed after git pull and git switch?',
    }),
  );
  if (yes) await add(ws.root);
  else {
    ws.state.project.hooksDeclined = true;
    await ws.state.save();
    print(dim('You can add them later with: luma hooks add'));
  }
}
