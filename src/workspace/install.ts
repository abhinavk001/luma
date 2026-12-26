import { copyFile, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import fg from 'fast-glob';
import matter from 'gray-matter';
import type { RegistryItem } from '../registry/scan.js';
import {
  type AgentSource,
  convertAgent,
  destinationFor,
  type InstallLocation,
  type Target,
} from '../targets/index.js';
import { LumaError } from '../util/errors.js';

export type InstallState = 'new' | 'unchanged' | 'differs';

/** One place an item will be written. */
export interface InstallPlan {
  item: RegistryItem;
  /** Targets served by this copy. Several when they share a folder. */
  targets: string[];
  dest: string;
  /** Rendered file for an agent; skills are copied as they are. */
  content?: Buffer;
  state: InstallState;
  warnings: string[];
}

/** An item that can't be installed for a target, and why. */
export interface SkippedInstall {
  item: RegistryItem;
  target: string;
  reason: string;
  hint?: string;
}

/** Works out what installing `items` for `targets` would do, without writing anything. */
export async function planInstalls(
  items: RegistryItem[],
  registryRoot: string,
  targets: Target[],
  location: InstallLocation = {},
): Promise<{ plans: InstallPlan[]; skipped: SkippedInstall[] }> {
  const byDest = new Map<string, InstallPlan>();
  const skipped: SkippedInstall[] = [];

  for (const item of new Set(items)) {
    if (item.type === 'agent' && location.to && targets.length > 1) {
      throw new LumaError(
        `--to needs a single target for agents, because each tool has its own format.`,
        `Pick one with --target: ${targets.map((t) => t.id).join(', ')}`,
      );
    }
    const source = item.type === 'agent' ? await readAgent(item, registryRoot) : undefined;

    for (const target of targets) {
      const dest = destinationFor(item, target, location);
      if (!dest) {
        skipped.push({ item, target: target.id, reason: `it has no folder set for ${item.type}s` });
        continue;
      }
      let content: Buffer | undefined;
      let warnings: string[] = [];
      if (source) {
        const result = convertAgent(source, target.agentFormat, target.id);
        if (!result.ok) {
          skipped.push({ item, target: target.id, reason: result.reason, hint: result.hint });
          continue;
        }
        content = Buffer.from(result.content);
        warnings = result.warnings;
      }

      const shared = byDest.get(dest);
      if (shared) {
        const same = shared.item === item && (!content || shared.content?.equals(content));
        if (!same) {
          throw new LumaError(
            `${shared.item.type} '${shared.item.name}' (${shared.targets.join(', ')}) and ${item.type} '${item.name}' (${target.id}) would both be written to ${dest}.`,
            'Install them separately, or to different folders.',
          );
        }
        shared.targets.push(target.id);
        continue;
      }
      const state = await stateOf(item, registryRoot, dest, content);
      byDest.set(dest, { item, targets: [target.id], dest, content, state, warnings });
    }
  }
  return { plans: [...byDest.values()], skipped };
}

/** Writes the item to `plan.dest`, replacing whatever is there (stale files are removed). */
export async function writeInstall(plan: InstallPlan, registryRoot: string): Promise<void> {
  const { item, dest, content } = plan;
  await rm(dest, { recursive: true, force: true });
  if (content) {
    await mkdir(path.dirname(dest), { recursive: true });
    await writeFile(dest, content);
    return;
  }
  for (const file of item.files) {
    const out = path.join(dest, relativeToItem(item, file));
    await mkdir(path.dirname(out), { recursive: true });
    // copyFile keeps the file mode, so helper scripts stay executable.
    await copyFile(path.join(registryRoot, file), out);
  }
}

async function readAgent(item: RegistryItem, root: string): Promise<AgentSource> {
  const raw = await readFile(path.join(root, item.path), 'utf8');
  return { raw, frontmatter: item.frontmatter, body: matter(raw, {}).content };
}

async function stateOf(
  item: RegistryItem,
  root: string,
  dest: string,
  content: Buffer | undefined,
): Promise<InstallState> {
  const info = await stat(dest).catch(() => undefined);
  if (!info) return 'new';
  if (content) {
    const same = info.isFile() && (await readFile(dest)).equals(content);
    return same ? 'unchanged' : 'differs';
  }
  if (!info.isDirectory()) return 'differs';
  return sameFiles(await readFolder(dest), await readSource(item, root)) ? 'unchanged' : 'differs';
}

type FileMap = Map<string, Buffer>;

const relativeToItem = (item: RegistryItem, file: string): string =>
  file.slice(item.path.length + 1);

async function readSource(item: RegistryItem, root: string): Promise<FileMap> {
  const map: FileMap = new Map();
  for (const file of item.files) {
    map.set(relativeToItem(item, file), await readFile(path.join(root, file)));
  }
  return map;
}

async function readFolder(dir: string): Promise<FileMap> {
  const map: FileMap = new Map();
  for (const rel of await fg('**/*', { cwd: dir, dot: true, onlyFiles: true })) {
    map.set(rel, await readFile(path.join(dir, rel)));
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
