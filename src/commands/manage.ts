import { createTwoFilesPatch } from 'diff';
import type { Command } from 'commander';
import pc from 'picocolors';
import { type ItemSpec, parseItemSpec, type SourceFile } from '../registry/index.js';
import { allTargets, getTargets } from '../targets/index.js';
import { LumaError } from '../util/errors.js';
import { bold, dim, displayPath, print, shortSha, success, table, warn } from '../util/output.js';
import {
  applyPlans,
  conflictsOf,
  deleteCopies,
  findLocked,
  fromLockPath,
  hashPath,
  isBinary,
  type ItemPlan,
  itemKey,
  type LockItem,
  lostTargets,
  matchesLock,
  openWorkspace,
  planLatest,
  planRemoval,
  readFolder,
  Registries,
  render,
  requireManifest,
  saveWorkspace,
  type Wanted,
  wantedFromLock,
  wantedFromManifest,
  type Workspace,
} from '../workspace/index.js';
import { readFile, stat } from 'node:fs/promises';
import { listPaths, reportPlan, reportTracked } from './report.js';

interface ManageOptions {
  global?: boolean;
  force?: boolean;
  all?: boolean;
  json?: boolean;
  offline?: boolean;
}

const GLOBAL = ['--global', 'use your user-level folders instead of the project'] as const;

export function registerManageCommands(program: Command): void {
  program
    .command('status')
    .description('Show what is outdated, modified or missing')
    .option(...GLOBAL)
    .option('--json', 'print JSON')
    .action((_opts, cmd: Command) => status(cmd.optsWithGlobals()));

  program
    .command('diff <name>')
    .description('Show your local edits, and what changed in the registry')
    .option(...GLOBAL)
    .action((name: string, _opts, cmd: Command) =>
      diff(parseItemSpec(name), cmd.optsWithGlobals()),
    );

  program
    .command('update [names...]')
    .description('Update items to the latest version (pinned items stay on their version)')
    .option('--all', 'update everything')
    .option('--force', 'overwrite local changes')
    .option(...GLOBAL)
    .action((names: string[], _opts, cmd: Command) =>
      update(names.map(parseItemSpec), cmd.optsWithGlobals()),
    );

  program
    .command('remove <names...>')
    .description('Delete installed items and take them out of luma.yaml')
    .option('--force', 'also delete copies with local changes')
    .option(...GLOBAL)
    .action((names: string[], _opts, cmd: Command) =>
      remove(names.map(parseItemSpec), cmd.optsWithGlobals()),
    );
}

// --- status ---

type CopyState = 'ok' | 'modified' | 'missing' | 'old';

interface ItemStatus {
  type: string;
  name: string;
  registry?: string;
  ref?: string;
  commit?: string;
  /** Newest commit, if the item changed since the locked one. */
  latest?: string;
  /** Undefined if the registry could not be read. */
  outdated?: boolean;
  /** luma.yaml and luma.lock disagree. */
  problem?: string;
  copies: { targets: string[]; path: string; state: CopyState }[];
  skipped: { target: string; reason: string }[];
}

async function status(opts: ManageOptions): Promise<void> {
  const ws = await openWorkspace(opts);
  if (!ws.global) requireManifest(ws);
  const registries = new Registries(ws, opts);
  const unreachable = new Set<string>();
  const result: ItemStatus[] = [];

  for (const item of ws.lock.items) {
    const entry = ws.manifest?.find(item.type, item.name);
    let problem: string | undefined;
    if (!ws.global && !entry) problem = 'not in luma.yaml';
    else if (entry && !matchesLock(await wantedFromManifest(ws, registries, entry), item)) {
      problem = 'changed in luma.yaml';
    }
    const newest = await newestCommit(registries, item, unreachable);
    result.push({
      type: item.type,
      name: item.name,
      registry: item.registry,
      ref: item.ref,
      commit: item.commit,
      latest: newest || undefined,
      outdated: newest === undefined ? undefined : newest !== false,
      problem: newest === null ? 'no longer in the registry' : problem,
      copies: await Promise.all(
        item.installs.map(async (c) => ({
          targets: c.targets,
          path: c.path,
          state: await copyState(ws, c.path, c.hash),
        })),
      ),
      skipped: item.skipped ?? [],
    });
  }
  for (const entry of ws.manifest?.items ?? []) {
    if (findLocked(ws, entry.type, entry.name)) continue;
    const { type, name, ref } = entry;
    result.push({ type, name, ref, problem: 'not installed', copies: [], skipped: [] });
  }

  if (opts.json) {
    print(JSON.stringify(result, null, 2));
    return;
  }
  if (result.length === 0) {
    print('Nothing is installed.');
    return;
  }
  table(
    result.flatMap((i) => {
      const name = i.ref ? `${i.name}@${i.ref}` : i.name;
      const rows = i.copies.map((c) => [i.type, name, c.targets.join(', '), describe(i, c.state)]);
      if (rows.length === 0) rows.push([i.type, name, '-', i.problem ?? '']);
      for (const s of i.skipped)
        rows.push([i.type, name, s.target, "skipped (can't keep its limits)"]);
      return rows;
    }),
    ['TYPE', 'NAME', 'TOOLS', 'STATUS'],
  );
  const hints = [
    result.some((i) => i.outdated) && 'Update with: luma update <name>, or luma update --all',
    result.some(
      (i) =>
        i.problem?.includes('luma.yaml') ||
        i.problem === 'not installed' ||
        hasState(i, 'missing', 'old'),
    ) && 'Bring files in step with: luma install',
    result.some((i) => hasState(i, 'modified')) && 'See local edits with: luma diff <name>',
  ].filter((h) => typeof h === 'string');
  if (hints.length > 0) print();
  for (const h of hints) print(dim(h));
}

const hasState = (i: ItemStatus, ...states: CopyState[]): boolean =>
  i.copies.some((c) => states.includes(c.state));

function describe(item: ItemStatus, state: CopyState): string {
  const parts = [
    item.problem,
    item.outdated && 'outdated',
    state === 'modified' && 'modified',
    state === 'missing' && 'missing',
    state === 'old' && 'older than luma.lock',
  ].filter(Boolean);
  if (parts.length > 0) return parts.join(', ');
  return item.outdated === undefined ? 'installed (not checked for updates)' : 'up to date';
}

async function copyState(ws: Workspace, p: string, hash: string): Promise<CopyState> {
  const current = await hashPath(fromLockPath(ws, p));
  if (current === undefined) return 'missing';
  if (current === hash) return 'ok';
  return current === ws.state?.project.files[p] ? 'old' : 'modified';
}

/** The newest commit if the item changed, false if not, null if it is gone, undefined if unknown. */
async function newestCommit(
  registries: Registries,
  item: LockItem,
  unreachable: Set<string>,
): Promise<string | false | null | undefined> {
  if (unreachable.has(item.registry)) return undefined;
  try {
    const session = registries.get(item.registry);
    const newest = await session.target(item.ref);
    if (newest === item.commit) return false;
    const id = await session.contentId(newest, item.path);
    if (!id) return null;
    return id === (await session.contentId(item.commit, item.path)) ? false : newest;
  } catch (err) {
    if (!(err instanceof LumaError)) throw err;
    warn(`Could not check ${item.registry} for updates: ${err.message}`);
    if (err.hint) console.error(dim(`    ${err.hint}`));
    if (!item.ref) unreachable.add(item.registry);
    return undefined;
  }
}

// --- diff ---

async function diff(spec: ItemSpec, opts: ManageOptions): Promise<void> {
  const ws = await openWorkspace(opts);
  const item = findInstalled(ws, spec);
  const registries = new Registries(ws, opts);
  const session = registries.get(item.registry);
  const locked = await session.at(item.commit, item);
  let shown = false;

  for (const copy of item.installs) {
    const state = await copyState(ws, copy.path, copy.hash);
    const where = displayPath(fromLockPath(ws, copy.path));
    if (state === 'missing') warn(`${where} is missing. Restore it with: luma install`);
    if (state === 'old') warn(`${where} is older than luma.lock. Run: luma install`);
    if (state !== 'modified') continue;
    const [target] = getTargets(
      copy.targets.slice(0, 1),
      allTargets(ws.config.targets),
      'luma.lock',
    );
    const base = render(locked, target!);
    if (!base.ok) {
      warn(`${where} can't be compared: ${base.reason}`);
      continue;
    }
    if (base.hash !== copy.hash) {
      warn('This luma converts the agent differently, so the diff also shows those changes.');
    }
    print(bold(`Local edits in ${where} (since ${shortSha(item.commit)})`));
    printPatch(contents(base.files), await readCopy(fromLockPath(ws, copy.path)));
    shown = true;
  }

  const newest = await session.target(item.ref);
  if ((await newestCommit(registries, item, new Set())) === null) {
    warn(`${item.name} is no longer in the registry.`);
  } else if (newest !== item.commit) {
    const latest = await session.at(newest, item);
    const [a, b] = [contents(locked.files), contents(latest.files)];
    if (!sameContents(a, b)) {
      print(bold(`Registry changes (${shortSha(item.commit)} → ${shortSha(newest)})`));
      printPatch(a, b);
      shown = true;
    }
  }
  if (!shown) print('No local edits, and nothing new in the registry.');
}

type Contents = Map<string, Buffer>;
const contents = (files: Map<string, SourceFile>): Contents =>
  new Map([...files].map(([p, f]) => [p, f.data]));

async function readCopy(p: string): Promise<Contents> {
  return (await stat(p)).isDirectory() ? readFolder(p) : new Map([['', await readFile(p)]]);
}

const sameContents = (a: Contents, b: Contents): boolean =>
  a.size === b.size && [...a].every(([p, data]) => b.get(p)?.equals(data));

function printPatch(before: Contents, after: Contents): void {
  const text = (b: Buffer | undefined) => b?.toString('utf8').replace(/\r\n/g, '\n') ?? '';
  for (const name of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    const [a, b] = [before.get(name), after.get(name)];
    if (a && b && text(a) === text(b)) continue;
    const label = name || 'agent file';
    if ((a && isBinary(a)) || (b && isBinary(b))) {
      print(`Binary file ${label} ${a && b ? 'changed' : a ? 'was deleted' : 'was added'}`);
      continue;
    }
    const patch = createTwoFilesPatch(
      a ? `a/${label}` : '/dev/null',
      b ? `b/${label}` : '/dev/null',
      text(a),
      text(b),
    );
    for (const line of patch.trimEnd().split('\n').slice(1)) {
      if (/^(---|\+\+\+) /.test(line)) print(pc.bold(line));
      else if (line.startsWith('+')) print(pc.green(line));
      else if (line.startsWith('-')) print(pc.red(line));
      else print(line.startsWith('@@') ? pc.cyan(line) : line);
    }
  }
  print();
}

// --- update ---

async function update(specs: ItemSpec[], opts: ManageOptions): Promise<void> {
  if ((specs.length === 0) === !opts.all) {
    throw new LumaError('Say what to update.', 'Use `luma update <name>` or `luma update --all`.');
  }
  const pinned = specs.find((s) => s.ref);
  if (pinned) {
    throw new LumaError(
      'update does not take a version.',
      `To change the version: luma pull ${pinned.name}@${pinned.ref}`,
    );
  }
  const ws = await openWorkspace(opts);
  const registries = new Registries(ws, { ...opts, allowMove: true });
  const wanted: Wanted[] = [];
  if (ws.global) {
    const items = opts.all ? ws.lock.items : specs.map((s) => findInstalled(ws, s));
    wanted.push(...items.map(wantedFromLock));
  } else {
    const manifest = requireManifest(ws);
    const items = opts.all ? manifest.items : specs.map((s) => findOne(manifest.items, s));
    for (const i of items) wanted.push(await wantedFromManifest(ws, registries, i));
  }
  if (wanted.length === 0) {
    print('Nothing is installed.');
    return;
  }

  // One item with local edits should not hold back the others, so problems are per item.
  const plans: ItemPlan[] = [];
  const failed: string[] = [];
  for (const w of new Set(wanted)) {
    const refuse = (why: string, hint?: string) => {
      failed.push(w.name);
      warn(`${w.type} '${w.name}' was not updated: ${why}`);
      if (hint) console.error(dim(`    ${hint}`));
    };
    let plan: ItemPlan;
    try {
      plan = await planLatest(ws, registries, w);
    } catch (err) {
      if (!(err instanceof LumaError)) throw err;
      refuse(err.message, err.hint);
      continue;
    }
    const conflicts = conflictsOf(plan);
    const lost = lostTargets(plan);
    if (lost.length > 0) {
      refuse(
        `its new version can't be installed for ${lost.map((s) => `${s.target} (${s.reason})`).join(', ')}`,
        'To go on, remove those tools from its `targets` in luma.yaml.',
      );
    } else if (conflicts.length > 0 && !opts.force) {
      refuse(
        `it has local edits:\n${listPaths(conflicts)}`,
        `See them with \`luma diff ${w.name}\`. --force overwrites them.`,
      );
    } else plans.push(plan);
  }

  await applyPlans(ws, registries, plans);
  for (const name of new Set(plans.map((p) => p.lock.registry))) {
    ws.lock.registries[name] = registries.lockEntry(name);
  }
  await saveWorkspace(ws);
  plans.forEach(reportPlan);
  await reportTracked(ws);
  if (failed.length > 0) {
    throw new LumaError(
      `${failed.length} item${failed.length === 1 ? ' was' : 's were'} not updated.`,
    );
  }
}

// --- remove ---

async function remove(specs: ItemSpec[], opts: ManageOptions): Promise<void> {
  const ws = await openWorkspace(opts);
  if (!ws.global) requireManifest(ws);
  // An item can be in only one of luma.yaml and luma.lock.
  const known = [...ws.lock.items, ...(ws.manifest?.items ?? [])];
  const items = specs.map((s) => findOne(known, s));
  const copies = [];
  for (const { type, name } of items) {
    const locked = findLocked(ws, type, name);
    if (locked) copies.push(...(await planRemoval(ws, locked)));
  }
  const edited = copies.filter((c) => c.edited).map((c) => c.dest);
  if (edited.length > 0 && !opts.force) {
    throw new LumaError(
      `These have local changes:\n${listPaths(edited)}`,
      'Re-run with --force to delete them anyway.',
    );
  }

  await deleteCopies(ws, copies);
  const keys = new Set(items.map(itemKey));
  ws.lock.items = ws.lock.items.filter((i) => !keys.has(itemKey(i)));
  for (const { type, name } of items) ws.manifest?.remove(type, name);
  await saveWorkspace(ws);
  for (const c of copies) print(`${dim('-')} Removed ${displayPath(c.dest)}`);
  for (const i of items) success(`Removed ${i.type} '${i.name}'`);
}

// --- shared ---

const findInstalled = (ws: Workspace, spec: ItemSpec): LockItem => findOne(ws.lock.items, spec);

function findOne<T extends { type: ItemSpec['type']; name: string }>(
  items: T[],
  spec: ItemSpec,
): T {
  const found = items.filter((i) => i.name === spec.name && (!spec.type || i.type === spec.type));
  if (found.length === 0) {
    throw new LumaError(`'${spec.name}' is not installed.`, 'See what is with: luma status');
  }
  if (new Set(found.map((i) => i.type)).size > 1) {
    throw new LumaError(
      `'${spec.name}' is both a skill and an agent.`,
      `Say which one: skill/${spec.name} or agent/${spec.name}`,
    );
  }
  return found[0]!;
}
