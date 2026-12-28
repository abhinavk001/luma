import { type Command, Option } from 'commander';
import type { Lock } from '../workspace/index.js';
import { LumaError } from '../util/errors.js';
import { dim, displayPath, print, success, warn } from '../util/output.js';
import {
  applyPlans,
  conflictsOf,
  deleteCopies,
  findLeftovers,
  findLocked,
  type ItemPlan,
  itemKey,
  matchesLock,
  type ObsoleteCopy,
  openWorkspace,
  planLatest,
  planLocked,
  planRemoval,
  Registries,
  requireManifest,
  saveWorkspace,
  wantedFromManifest,
} from '../workspace/index.js';
import { offerHooks } from './hooks.js';
import { listPaths, reportPlan, reportTracked } from './report.js';

interface InstallOptions {
  frozen?: boolean;
  hook?: boolean;
  offline?: boolean;
}

export function registerInstallCommand(program: Command): void {
  program
    .command('install')
    .description('Install everything in luma.yaml, at the versions in luma.lock')
    .option('--frozen', "for CI: never change luma.lock, and fail if it doesn't match luma.yaml")
    .addOption(new Option('--hook', 'run from a git hook').hideHelp())
    .action(async (_opts, cmd: Command) => {
      const opts = cmd.optsWithGlobals<InstallOptions>();
      if (opts.hook) await installFromHook(opts);
      else await install(opts);
    });
}

async function install(opts: InstallOptions): Promise<void> {
  const ws = await openWorkspace();
  const manifest = requireManifest(ws);
  const registries = new Registries(ws, opts);
  const { frozen } = opts;

  const plans: ItemPlan[] = [];
  const mismatches: string[] = [];
  const unexpected: string[] = [];
  for (const entry of manifest.items) {
    const wanted = await wantedFromManifest(ws, registries, entry);
    const locked = findLocked(ws, entry.type, entry.name);
    if (locked && matchesLock(wanted, locked)) {
      plans.push(await planLocked(ws, registries, locked, { frozen }));
    } else if (frozen) {
      mismatches.push(
        `${itemKey(entry)}: ${locked ? 'its settings changed in luma.yaml' : 'not in luma.lock'}`,
      );
    } else {
      // Changing where an item goes should not also change its version.
      const sameVersion =
        locked && locked.registry === wanted.registry && locked.ref === wanted.ref;
      const source = sameVersion
        ? await registries.get(wanted.registry).at(locked.commit, wanted)
        : undefined;
      const plan = await planLatest(ws, registries, wanted, source);
      unexpected.push(...conflictsOf(plan));
      plans.push(plan);
    }
  }
  const extra = ws.lock.items.filter((i) => !manifest.find(i.type, i.name));

  if (frozen) {
    mismatches.push(...extra.map((i) => `${itemKey(i)}: not in luma.yaml`));
    if (mismatches.length > 0) {
      throw new LumaError(
        `luma.lock does not match luma.yaml:\n${mismatches.map((m) => `  ${m}`).join('\n')}`,
        'Run `luma install` and commit luma.lock.',
      );
    }
    const edited = plans.flatMap(conflictsOf);
    if (edited.length > 0) {
      throw new LumaError(`These differ from luma.lock:\n${listPaths(edited)}`);
    }
  }
  if (unexpected.length > 0) {
    throw new LumaError(
      `These already exist and differ from the registry version:\n${listPaths(unexpected)}`,
      'Move them away, or overwrite them with `luma pull <name> --force`.',
    );
  }

  const removed: ObsoleteCopy[] = await findLeftovers(ws);
  for (const item of extra) removed.push(...(await planRemoval(ws, item)));

  await applyPlans(ws, registries, plans, { keepEdited: true });
  await deleteCopies(ws, removed, { keepEdited: true });
  if (frozen) {
    await ws.state?.save();
  } else {
    ws.lock.items = ws.lock.items.filter((i) => !extra.includes(i));
    await saveWorkspace(ws);
  }

  report(plans, removed);
  if (plans.length === 0) print('luma.yaml lists no skills or agents.');
  await reportTracked(ws);
  if (!frozen) await offerHooks(ws);
}

/**
 * After a git pull or switch: restores what the lock says and nothing more. It must not change
 * tracked files, because git may be in the middle of a rebase, and it must not fail.
 */
async function installFromHook(opts: InstallOptions): Promise<void> {
  try {
    const ws = await openWorkspace();
    if (!ws.manifest || ws.manifest.data.commitFiles !== false) return;
    const registries = new Registries(ws, opts);
    const plans: ItemPlan[] = [];
    for (const item of ws.lock.items) {
      try {
        plans.push(await planLocked(ws, registries, item, { frozen: true }));
      } catch (err) {
        if (!(err instanceof LumaError)) throw err;
        warn(`luma: ${itemKey(item)} was not installed: ${err.message}`);
        if (err.hint) console.error(dim(`    ${err.hint}`));
      }
    }
    const removed = await findLeftovers(ws);
    const before: Lock = structuredClone(ws.lock);
    await applyPlans(ws, registries, plans, { keepEdited: true });
    ws.lock = before;
    await deleteCopies(ws, removed, { keepEdited: true });
    await ws.state?.save();
    const changed = plans.filter((p) => p.copies.some((c) => c.state !== 'unchanged'));
    report(
      changed.map((p) => ({ ...p, skipped: [] })),
      removed,
    );
  } catch (err) {
    warn(`luma could not install skills and agents: ${(err as Error).message}`);
  }
}

function report(plans: ItemPlan[], removed: ObsoleteCopy[]): void {
  for (const plan of plans) {
    const kept = plan.copies.filter((c) => c.state === 'differs');
    reportPlan({
      ...plan,
      copies: plan.copies.filter((c) => c.state === 'new' || c.state === 'outdated'),
    });
    for (const c of kept) warn(`Kept ${displayPath(c.dest)}, which has local edits.`);
  }
  for (const r of removed) {
    if (r.edited) {
      warn(`Kept ${displayPath(r.dest)}, which has local edits. luma no longer tracks it.`);
    } else {
      print(`${dim('-')} Removed ${displayPath(r.dest)}`);
    }
  }
  const all = plans.flatMap((p) => p.copies);
  if (all.length > 0 && all.every((c) => c.state === 'unchanged')) {
    success(`Everything is installed (${plans.length} item${plans.length === 1 ? '' : 's'}).`);
  }
}
