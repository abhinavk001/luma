import path from 'node:path';
import type { Command } from 'commander';
import { type ItemSource, type ItemSpec, parseItemSpec } from '../registry/index.js';
import { AGENT_FORMATS, selectTargets, type Target } from '../targets/index.js';
import { LumaError } from '../util/errors.js';
import { dim, print, shortSha, warn } from '../util/output.js';
import {
  applyPlans,
  assertNoOverlap,
  conflictsOf,
  isInside,
  type ItemPlan,
  lostTargets,
  Manifest,
  type ManifestItem,
  openWorkspace,
  planInstalls,
  planLatest,
  Registries,
  saveWorkspace,
  toPosix,
  type Wanted,
  wantedFromLock,
  type Workspace,
  writeInstall,
} from '../workspace/index.js';
import { reportProblems } from './browse.js';
import { listPaths, reportCopies, reportPlan, reportSkipped, reportTracked } from './report.js';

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
    .description(
      'Install skills or agents and record them in luma.yaml (name, skill/name or agent/name, optionally @version)',
    )
    .option(
      '--target <tools>',
      `agent tools to install for, comma-separated: ${AGENT_FORMATS.join(', ')} (default: luma.yaml, then your config, then tools found in the project, then claude)`,
      parseTargetOption,
    )
    .option('--to <dir>', "directory to install into instead of the tool's own folder")
    .option('--global', 'install into your user-level folders instead of the current project')
    .option('--force', 'overwrite local changes')
    .option('--registry <name>', 'registry to use (default: luma.yaml, then the default registry)')
    .action(async (names: string[], _opts, cmd: Command) => {
      const opts = cmd.optsWithGlobals<PullOptions>();
      if (opts.to && opts.global) throw new LumaError('Use either --to or --global, not both.');
      await pull(names.map(parseItemSpec), opts);
    });
}

async function pull(specs: ItemSpec[], opts: PullOptions): Promise<void> {
  const ws = await openWorkspace(opts);
  const registries = new Registries(ws, opts);
  const { targets, detected } = await selectTargets(ws.config, { ...opts, cwd: ws.root });

  const toAbs = opts.to === undefined ? undefined : path.resolve(opts.to);
  if (toAbs && !(await isInside(ws.root, path.join(toAbs, 'x')))) {
    await pullUntracked(ws, registries, specs, targets, toAbs, opts);
    return;
  }
  const to = toAbs && (toPosix(path.relative(ws.root, toAbs)) || '.');

  let manifest: Manifest | undefined;
  if (!ws.global) {
    manifest = ws.manifest ?? Manifest.create(ws.root);
  }

  // Resolve and check everything before writing anything.
  const plans: ItemPlan[] = [];
  const used = new Set<string>();
  for (const spec of specs) {
    const current = currentSettings(ws, spec);
    const registry =
      opts.registry ?? current?.registry ?? manifest?.data.registry ?? registries.defaultName();
    const sameRegistry = !current || !opts.registry || current.registry === opts.registry;
    const ref = spec.ref ?? (sameRegistry ? current?.ref : undefined);
    const session = registries.get(registry);
    const source = await session.find({ ...spec, type: spec.type ?? current?.type, ref });
    used.add(registry);

    const { type, name } = source.item;
    if (plans.some((p) => p.id.type === type && p.id.name === name)) continue;
    // Asking for one more tool adds a copy. A single agent file can't be shared, so --to replaces.
    const known = current?.targets ?? [];
    const chosen = opts.target
      ? opts.to
        ? ids(targets)
        : [...new Set([...known, ...ids(targets)])]
      : known.length > 0
        ? known
        : ids(targets);
    const wanted: Wanted = { type, name, ref, to: to ?? current?.to, registry, targets: chosen };
    plans.push(await planLatest(ws, registries, wanted, source));

    if (manifest) {
      if (!manifest.data.registry) manifest.set('registry', registry);
      // With items but no targets, the items' own locked targets apply, so leave that alone.
      if (!manifest.data.targets?.length && manifest.items.length === 0) {
        manifest.set('targets', ids(targets));
      }
      const isDefault = sameSet(chosen, manifest.data.targets ?? []);
      manifest.upsert({
        type,
        name,
        ref,
        to: wanted.to,
        ...(!isDefault && { targets: chosen }),
        ...(registry !== manifest.data.registry && { registry }),
      });
    }
    if (ref && !spec.ref) {
      print(dim(`${name} is pinned to ${ref}. To change that: luma pull ${name}@<version>`));
    }
  }

  assertNoOverlap(ws, plans);
  assertNoConflicts(plans.flatMap(conflictsOf), opts.force);
  const lost = plans.flatMap(lostTargets);
  if (lost.length > 0) {
    reportSkipped(lost);
    throw new LumaError(
      'The newest version can no longer be installed for some tools that have it now.',
      'To go on, remove those tools from its `targets` in luma.yaml.',
    );
  }

  for (const name of used) reportProblems(await registries.get(name).scanned());
  if (detected && !ws.manifest) {
    print(dim(`Tools found in this project: ${ids(targets).join(', ')}`));
  }
  const isNew = manifest && !ws.manifest;
  await applyPlans(ws, registries, plans);
  ws.manifest = manifest;
  await saveWorkspace(ws);

  plans.forEach(reportPlan);
  if (isNew) print(dim('Created luma.yaml and luma.lock. Commit both.'));
  print(
    dim(
      `From ${[...new Set(plans.map((p) => `${p.lock.registry} @ ${shortSha(p.lock.commit)}`))].join(', ')}`,
    ),
  );
  await reportTracked(ws);
}

/** How an item is installed now, if it is and the name is clear. */
function currentSettings(
  ws: Workspace,
  spec: ItemSpec,
): (Partial<Wanted> & Pick<ManifestItem, 'type'>) | undefined {
  const isIt = (i: { type: string; name: string }) =>
    i.name === spec.name && (!spec.type || i.type === spec.type);
  if (ws.global) {
    const found = ws.lock.items.filter(isIt);
    return found.length === 1 ? wantedFromLock(found[0]!) : undefined;
  }
  const found = ws.manifest?.items.filter(isIt) ?? [];
  if (found.length !== 1) return undefined;
  const item = found[0]!;
  return { ...item, targets: item.targets ?? ws.manifest?.data.targets ?? undefined };
}

/** Installs outside the project. luma can't manage files there, so nothing is recorded. */
async function pullUntracked(
  ws: Workspace,
  registries: Registries,
  specs: ItemSpec[],
  targets: Target[],
  to: string,
  opts: PullOptions,
): Promise<void> {
  const name = opts.registry ?? ws.manifest?.data.registry ?? registries.defaultName();
  const sources: ItemSource[] = [];
  for (const spec of specs) sources.push(await registries.get(name).find(spec));
  const { plans, skipped } = await planInstalls(sources, targets, { to });
  assertNoConflicts(
    plans.filter((p) => p.state === 'differs').map((p) => p.dest),
    opts.force,
  );
  for (const plan of plans) if (plan.state !== 'unchanged') await writeInstall(plan);
  reportCopies(plans);
  reportSkipped(skipped);
  if (plans.length === 0) throw new LumaError('Nothing was installed.');
  warn('This folder is outside the project, so luma does not track or update these files.');
}

function assertNoConflicts(paths: string[], force?: boolean): void {
  if (paths.length === 0 || force) return;
  throw new LumaError(
    `These already exist and differ from the registry version:\n${listPaths(paths)}`,
    'Re-run with --force to overwrite them (local changes will be lost).',
  );
}

const ids = (targets: Target[]): string[] => targets.map((t) => t.id);
const sameSet = (a: string[], b: string[]): boolean =>
  [...new Set(a)].sort().join() === [...new Set(b)].sort().join();

/** Allows both `--target a,b` and `--target a --target b`. */
export function parseTargetOption(value: string, previous: string[] = []): string[] {
  const list = value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (list.length === 0) throw new LumaError('--target needs at least one tool.');
  return [...previous, ...list];
}
