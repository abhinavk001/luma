import { readdir, rm, rmdir } from 'node:fs/promises';
import path from 'node:path';
import type { ItemSource } from '../registry/session.js';
import { allTargets, CONVERTER_VERSION, getTargets, selectTargets } from '../targets/index.js';
import { LumaError } from '../util/errors.js';
import { syncGitignore } from './gitignore.js';
import { hashPath } from './hash.js';
import {
  type InstallPlan,
  type ItemId,
  itemEquals,
  type KnownHashes,
  planInstalls,
  render,
  type SkippedInstall,
  stateOf,
  writeInstall,
} from './install.js';
import { itemKey, type LockInstall, type LockItem, saveLock } from './lock.js';
import type { ManifestItem } from './manifest.js';
import { assertInProject, isBelow } from './paths.js';
import {
  findLocked,
  fromLockPath,
  lockedTargets,
  type Registries,
  toLockPath,
  type Wanted,
  type Workspace,
} from './workspace.js';

/** A copy that is no longer wanted. */
export interface ObsoleteCopy {
  dest: string;
  edited: boolean;
}

/** Everything that will happen to one item. Making one never writes anything. */
export interface ItemPlan {
  id: ItemId;
  /** The item's new lock entry. */
  lock: LockItem;
  previous?: LockItem;
  copies: InstallPlan[];
  obsolete: ObsoleteCopy[];
  skipped: SkippedInstall[];
}

// --- What is wanted ---

/** Settings for an item in luma.yaml, with the project's defaults filled in. */
export async function wantedFromManifest(
  ws: Workspace,
  registries: Registries,
  entry: ManifestItem,
): Promise<Wanted> {
  const data = ws.manifest?.data;
  const locked = findLocked(ws, entry.type, entry.name);
  const targets =
    entry.targets ??
    (data?.targets?.length ? data.targets : undefined) ??
    (locked && lockedTargets(locked)) ??
    (await selectTargets(ws.config, { cwd: ws.root })).targets.map((t) => t.id);
  return {
    type: entry.type,
    name: entry.name,
    ref: entry.ref,
    to: entry.to,
    registry: entry.registry ?? data?.registry ?? locked?.registry ?? registries.defaultName(),
    targets,
  };
}

export const wantedFromLock = (item: LockItem): Wanted => ({
  type: item.type,
  name: item.name,
  ref: item.ref,
  to: item.to,
  registry: item.registry,
  targets: lockedTargets(item),
});

/** True if the lock entry was made with these settings. */
export function matchesLock(wanted: Wanted, locked: LockItem): boolean {
  const a = [...new Set(wanted.targets)].sort().join();
  const b = [...new Set(lockedTargets(locked))].sort().join();
  return (
    a === b &&
    wanted.registry === locked.registry &&
    wanted.ref === locked.ref &&
    wanted.to === locked.to
  );
}

// --- Planning ---

const knownHashes = (ws: Workspace, locked: LockItem | undefined): KnownHashes => {
  return (dest) => {
    const p = toLockPath(ws, dest);
    return [locked?.installs.find((i) => i.path === p)?.hash, ws.state?.project.files[p]];
  };
};

/** Plans moving an item to the newest version its settings allow. */
export async function planLatest(
  ws: Workspace,
  registries: Registries,
  wanted: Wanted,
  loaded?: ItemSource,
): Promise<ItemPlan> {
  const id: ItemId = { type: wanted.type, name: wanted.name };
  const session = registries.get(wanted.registry);
  const previous = findLocked(ws, id.type, id.name);
  assertConverter(previous);

  const source = loaded ?? (await session.find({ ...id, ref: wanted.ref }));
  const targets = getTargets(wanted.targets, allTargets(ws.config.targets), 'luma.yaml');
  const { plans: copies, skipped } = await planInstalls(
    [source],
    targets,
    { cwd: ws.root, to: wanted.to, global: ws.global },
    knownHashes(ws, previous),
  );
  if (!ws.global) for (const c of copies) await assertInProject(ws.root, c.dest);
  if (copies.length === 0) throw new NowhereError(id, skipped);

  // The registry moves on all the time. Keep the locked commit if this item didn't change.
  let commit = source.commit;
  if (
    previous &&
    previous.commit !== commit &&
    previous.registry === wanted.registry &&
    previous.ref === wanted.ref
  ) {
    const before = await session.contentId(previous.commit, source.item.path);
    if (before && before === (await session.contentId(commit, source.item.path))) {
      commit = previous.commit;
    }
  }

  const lock: LockItem = {
    type: id.type,
    name: id.name,
    registry: wanted.registry,
    path: source.item.path,
    ...(wanted.ref && { ref: wanted.ref }),
    ...(wanted.to && { to: wanted.to }),
    commit,
    installs: copies.map((c) => toLockInstall(ws, c)),
    ...(skipped.length > 0 && {
      skipped: skipped.map(({ target, reason }) => ({ target, reason })),
    }),
  };
  return { id, lock, previous, copies, skipped, obsolete: await findObsolete(ws, previous, lock) };
}

/**
 * Plans restoring exactly what the lock says. The registry is only used if a copy has to be
 * written. Copies with local edits come back as 'differs' and are left alone.
 */
export async function planLocked(
  ws: Workspace,
  registries: Registries,
  locked: LockItem,
  opts: { frozen?: boolean } = {},
): Promise<ItemPlan> {
  const id: ItemId = { type: locked.type, name: locked.name };
  const known = knownHashes(ws, locked);
  const installs: LockInstall[] = [];
  const copies: InstallPlan[] = [];
  const newlySkipped: SkippedInstall[] = [];
  let source: ItemSource | undefined;

  for (const install of locked.installs) {
    const dest = fromLockPath(ws, install.path);
    if (!ws.global) await assertInProject(ws.root, dest);
    const { targets, hash, converter } = install;
    const copy: InstallPlan = {
      item: id,
      targets,
      dest,
      hash,
      converter,
      warnings: [],
      state: 'new',
    };
    copy.state = await stateOf(dest, hash, known(dest));
    installs.push(install);
    copies.push(copy);
    if (copy.state === 'unchanged' || copy.state === 'differs') continue;

    source ??= await registries.get(locked.registry).at(locked.commit, id);
    const [target] = getTargets(targets.slice(0, 1), allTargets(ws.config.targets), 'luma.lock');
    const result = render(source, target!);
    if (result.ok && result.hash === hash) {
      copy.files = result.files;
      continue;
    }

    if (converter === undefined || converter === CONVERTER_VERSION) {
      throw new LumaError(
        `${id.type} '${id.name}' for ${targets.join(', ')} does not match its hash in luma.lock.`,
        `The lock may have been edited by hand. Run \`luma update ${id.name}\` to write a new entry.`,
      );
    }
    assertConverter(locked);
    if (opts.frozen) {
      throw new LumaError(
        `luma.lock was made by an older version of luma, which converted ${id.type} '${id.name}' differently for ${targets.join(', ')}.`,
        'Run `luma install` and commit luma.lock, or use the same luma version everywhere.',
      );
    }
    if (!result.ok) {
      installs.pop();
      copies.pop();
      for (const t of targets) newlySkipped.push({ item: id, target: t, ...result });
      continue;
    }
    copy.files = result.files;
    copy.hash = result.hash;
    copy.converter = result.converter;
    copy.warnings = result.warnings;
    installs[installs.length - 1] = toLockInstall(ws, copy);
  }
  if (copies.length === 0) throw new NowhereError(id, newlySkipped);

  const skippedBefore = locked.skipped ?? [];
  const skipped = [
    ...skippedBefore,
    ...newlySkipped.map(({ target, reason }) => ({ target, reason })),
  ];
  const lock = { ...locked, installs, ...(skipped.length > 0 && { skipped }) };
  return {
    id,
    lock,
    previous: locked,
    copies,
    skipped: [...skippedBefore.map((s) => ({ item: id, ...s })), ...newlySkipped],
    obsolete: await findObsolete(ws, locked, lock),
  };
}

const toLockInstall = (ws: Workspace, c: InstallPlan): LockInstall => ({
  targets: c.targets,
  path: toLockPath(ws, c.dest),
  hash: c.hash,
  ...(c.converter && { converter: c.converter }),
});

/** An older luma must not rewrite what a newer one converted. */
function assertConverter(locked: LockItem | undefined): void {
  if (!locked?.installs.some((i) => (i.converter ?? 0) > CONVERTER_VERSION)) return;
  throw new LumaError(
    `${locked.type} '${locked.name}' was installed by a newer version of luma.`,
    'Upgrade luma, so that everyone gets the same files.',
  );
}

/** An agent that no chosen tool can run within its limits. */
export class NowhereError extends LumaError {
  constructor(
    id: ItemId,
    readonly skipped: SkippedInstall[],
  ) {
    super(
      `Nothing was installed. ${id.type} '${id.name}' can't be installed for ${skipped.map((s) => s.target).join(', ')}.`,
      skipped.map((s) => `${s.target}: ${s.reason}${s.hint ? `\n  ${s.hint}` : ''}`).join('\n'),
    );
  }
}

async function findObsolete(
  ws: Workspace,
  before: LockItem | undefined,
  after: LockItem | undefined,
): Promise<ObsoleteCopy[]> {
  const kept = new Set(after?.installs.map((i) => i.path));
  const result: ObsoleteCopy[] = [];
  for (const { path: p } of before?.installs ?? []) {
    if (kept.has(p)) continue;
    const dest = fromLockPath(ws, p);
    if (!ws.global) await assertInProject(ws.root, dest);
    const current = await hashPath(dest);
    if (current === undefined) continue;
    result.push({ dest, edited: !knownHashes(ws, before)(dest).includes(current) });
  }
  return result;
}

/** The copies of an item that is going away. */
export const planRemoval = (ws: Workspace, item: LockItem): Promise<ObsoleteCopy[]> =>
  findObsolete(ws, item, undefined);

/**
 * Copies this clone still has although the lock no longer lists them, because a teammate removed
 * the item or another branch is checked out. Only for gitignored copies: git handles the others.
 */
export async function findLeftovers(ws: Workspace): Promise<ObsoleteCopy[]> {
  const files = ws.state?.project.files;
  if (!files || ws.manifest?.data.commitFiles !== false) return [];
  const listed = new Set(ws.lock.items.flatMap((i) => i.installs.map((c) => c.path)));
  const result: ObsoleteCopy[] = [];
  for (const [p, hash] of Object.entries(files)) {
    if (listed.has(p)) continue;
    const dest = fromLockPath(ws, p);
    await assertInProject(ws.root, dest);
    const current = await hashPath(dest);
    if (current === undefined) delete files[p];
    else result.push({ dest, edited: current !== hash });
  }
  return result;
}

/** Paths that --force would overwrite or delete, losing local changes. */
export const conflictsOf = (plan: ItemPlan): string[] => [
  ...plan.copies.filter((c) => c.state === 'differs').map((c) => c.dest),
  ...plan.obsolete.filter((o) => o.edited).map((o) => o.dest),
];

/** Tools that have the item now but would lose it, because its new version can't be limited. */
export function lostTargets(plan: ItemPlan): SkippedInstall[] {
  const had = new Set(plan.previous?.installs.flatMap((i) => i.targets));
  return plan.skipped.filter((s) => had.has(s.target));
}

/** Two items must not share a path, or one inside the other: updating one would break the other. */
export function assertNoOverlap(ws: Workspace, plans: ItemPlan[]): void {
  const owners = [
    ...plans.map((p) => p.lock),
    ...ws.lock.items.filter((i) => !plans.some((p) => itemEquals(p.id, i))),
  ].flatMap((i) => i.installs.map((c) => ({ key: itemKey(i), dest: fromLockPath(ws, c.path) })));
  const sorted = owners.sort((a, b) => (a.dest < b.dest ? -1 : 1));
  for (const [i, a] of sorted.entries()) {
    const b = sorted.slice(i + 1).find((o) => o.dest === a.dest || isBelow(a.dest, o.dest));
    if (!b) continue;
    throw new LumaError(
      `${a.key} and ${b.key} would both be written to ${b.dest}.`,
      'Install one of them to a different folder, or remove it first.',
    );
  }
}

// --- Writing ---

/** Carries out plans that were already checked, and updates the lock in memory. */
export async function applyPlans(
  ws: Workspace,
  registries: Registries,
  plans: ItemPlan[],
  opts: { keepEdited?: boolean } = {},
): Promise<void> {
  assertNoOverlap(ws, plans);
  for (const plan of plans) {
    await deleteCopies(ws, plan.obsolete, opts);
    for (const copy of plan.copies) {
      const keep = opts.keepEdited && copy.state === 'differs';
      if (copy.state !== 'unchanged' && !keep) await writeInstall(copy);
      if (ws.state && !keep) ws.state.project.files[toLockPath(ws, copy.dest)] = copy.hash;
    }
    ws.lock.items = [...ws.lock.items.filter((i) => !itemEquals(i, plan.id)), plan.lock];
    if (plan.lock !== plan.previous && !sameItem(plan.lock, plan.previous)) {
      ws.lock.registries[plan.lock.registry] = registries.lockEntry(plan.lock.registry);
    }
  }
}

const sameItem = (a: LockItem, b: LockItem | undefined): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

/** Deletes copies and the folders that become empty. With `keepEdited`, edited ones stay. */
export async function deleteCopies(
  ws: Workspace,
  copies: ObsoleteCopy[],
  opts: { keepEdited?: boolean } = {},
): Promise<void> {
  for (const { dest, edited } of copies) {
    if (ws.state) delete ws.state.project.files[toLockPath(ws, dest)];
    if (edited && opts.keepEdited) continue;
    await rm(dest, { recursive: true, force: true });
    if (ws.global) continue;
    for (let dir = path.dirname(dest); isBelow(ws.root, dir); dir = path.dirname(dir)) {
      if ((await readdir(dir).catch(() => ['?'])).length > 0) break;
      await rmdir(dir);
    }
  }
}

/** Saves the lock, luma.yaml, .gitignore and this clone's state. */
export async function saveWorkspace(ws: Workspace): Promise<void> {
  await ws.state?.save();
  await saveLock(ws.lockFile, ws.lock);
  if (!ws.manifest) return;
  await ws.manifest.save();
  await syncGitignore(ws.root, ws.lock, ws.manifest.data.commitFiles !== false);
}
