import { copyFile, mkdir, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import fg from 'fast-glob';
import type { RegistryItem } from '../registry/scan.js';

export interface InstallTarget {
  /**
   * Parent directory to install into: skills go to `<to>/<name>/`, agents to `<to>/<name>.md`.
   * For an agent, a path ending in `.md` is used as the file path itself.
   */
  to?: string;
  /** Install into the user-level `~/.claude` instead of the workspace. */
  global?: boolean;
  /** Workspace root; defaults to the current directory. */
  cwd?: string;
}

/** Where an item goes. Defaults follow Claude Code: `.claude/skills/<name>/`, `.claude/agents/<name>.md`. */
export function destinationFor(item: RegistryItem, target: InstallTarget = {}): string {
  const cwd = target.cwd ?? process.cwd();
  if (target.to) {
    const to = path.resolve(cwd, target.to);
    if (item.type === 'agent' && to.toLowerCase().endsWith('.md')) return to;
    return path.join(to, item.type === 'skill' ? item.name : `${item.name}.md`);
  }
  const base = path.join(target.global ? os.homedir() : cwd, '.claude');
  return item.type === 'skill'
    ? path.join(base, 'skills', item.name)
    : path.join(base, 'agents', `${item.name}.md`);
}

export type InstallState = 'new' | 'unchanged' | 'differs';

export interface InstallPlan {
  item: RegistryItem;
  dest: string;
  state: InstallState;
}

/** Works out what installing `item` would do, without writing anything. */
export async function planInstall(
  item: RegistryItem,
  registryRoot: string,
  target: InstallTarget = {},
): Promise<InstallPlan> {
  const dest = destinationFor(item, target);
  const existing = await readInstalled(item, dest);
  if (!existing) return { item, dest, state: 'new' };
  const incoming = await readSource(item, registryRoot);
  return { item, dest, state: sameFiles(existing, incoming) ? 'unchanged' : 'differs' };
}

/** Writes the item to `plan.dest`, replacing whatever is there (stale files are removed). */
export async function writeInstall(plan: InstallPlan, registryRoot: string): Promise<void> {
  const { item, dest } = plan;
  await rm(dest, { recursive: true, force: true });
  if (item.type === 'agent') {
    await mkdir(path.dirname(dest), { recursive: true });
    await copyFile(path.join(registryRoot, item.files[0]!), dest);
    return;
  }
  for (const file of item.files) {
    const out = path.join(dest, relativeToItem(item, file));
    await mkdir(path.dirname(out), { recursive: true });
    // copyFile keeps the file mode, so helper scripts stay executable.
    await copyFile(path.join(registryRoot, file), out);
  }
}

type FileMap = Map<string, Buffer>;

function relativeToItem(item: RegistryItem, file: string): string {
  return item.type === 'skill' ? file.slice(item.path.length + 1) : path.posix.basename(file);
}

async function readSource(item: RegistryItem, root: string): Promise<FileMap> {
  const map: FileMap = new Map();
  for (const file of item.files) {
    map.set(relativeToItem(item, file), await readFile(path.join(root, file)));
  }
  return map;
}

/** Reads what is installed at `dest`, or undefined if nothing is. A wrong kind (file vs dir) reads as empty. */
async function readInstalled(item: RegistryItem, dest: string): Promise<FileMap | undefined> {
  const info = await stat(dest).catch(() => undefined);
  if (!info) return undefined;
  const map: FileMap = new Map();
  if (item.type === 'agent') {
    if (info.isFile()) map.set(path.posix.basename(item.path), await readFile(dest));
    return map;
  }
  if (!info.isDirectory()) return map;
  for (const rel of await fg('**/*', { cwd: dest, dot: true, onlyFiles: true })) {
    map.set(rel, await readFile(path.join(dest, rel)));
  }
  return map;
}

function sameFiles(a: FileMap, b: FileMap): boolean {
  if (a.size !== b.size) return false;
  for (const [name, content] of a) {
    const other = b.get(name);
    if (!other || !content.equals(other)) return false;
  }
  return true;
}
