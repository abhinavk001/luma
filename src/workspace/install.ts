import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import matter from 'gray-matter';
import type { ItemType } from '../item/schema.js';
import type { ItemSource, SourceFile } from '../registry/session.js';
import {
  type AgentSource,
  convertAgent,
  CONVERTER_VERSION,
  destinationFor,
  type InstallLocation,
  type Target,
} from '../targets/index.js';
import { LumaError } from '../util/errors.js';
import { hashFiles, hashPath } from './hash.js';

/**
 * new: nothing there. unchanged: already what would be written. outdated: an older copy that
 * nobody edited. differs: edited, or not from luma, so only --force replaces it.
 */
export type InstallState = 'new' | 'unchanged' | 'outdated' | 'differs';

export interface ItemId {
  type: ItemType;
  name: string;
}

/** One place an item will be written. */
export interface InstallPlan {
  item: ItemId;
  /** Targets served by this copy. Several when they share a folder. */
  targets: string[];
  dest: string;
  state: InstallState;
  /** Hash of the copy as it will be written. */
  hash: string;
  /** What to write; an agent's single file is under ''. Missing if nothing needs writing. */
  files?: Map<string, SourceFile>;
  /** Set when the file is a converted agent. */
  converter?: number;
  warnings: string[];
}

/** An item that can't be installed for a target, and why. */
export interface SkippedInstall {
  item: ItemId;
  target: string;
  reason: string;
  hint?: string;
}

/** Hashes luma knows it wrote to a path. A copy with one of them was not edited. */
export type KnownHashes = (dest: string) => (string | undefined)[];

export type Rendered =
  | {
      ok: true;
      files: Map<string, SourceFile>;
      hash: string;
      converter?: number;
      warnings: string[];
    }
  | { ok: false; reason: string; hint?: string };

/** What an item looks like for one target. */
export function render(source: ItemSource, target: Target): Rendered {
  if (source.item.type === 'skill') {
    return { ok: true, files: source.files, hash: hashSource(source.files), warnings: [] };
  }
  const agent = agentSource(source);
  const result = convertAgent(agent, target.agentFormat, target.id);
  if (!result.ok) return result;
  const files = new Map([['', { data: Buffer.from(result.content), executable: false }]]);
  const converted = result.content !== agent.raw;
  return {
    ok: true,
    files,
    hash: hashSource(files),
    ...(converted && { converter: CONVERTER_VERSION }),
    warnings: result.warnings,
  };
}

export async function stateOf(
  dest: string,
  hash: string,
  known: (string | undefined)[],
): Promise<InstallState> {
  const current = await hashPath(dest);
  if (current === undefined) return 'new';
  if (current === hash) return 'unchanged';
  return known.includes(current) ? 'outdated' : 'differs';
}

/** Works out what installing `sources` for `targets` would do, without writing anything. */
export async function planInstalls(
  sources: ItemSource[],
  targets: Target[],
  location: InstallLocation = {},
  known: KnownHashes = () => [],
): Promise<{ plans: InstallPlan[]; skipped: SkippedInstall[] }> {
  const byDest = new Map<string, InstallPlan>();
  const skipped: SkippedInstall[] = [];

  for (const source of sources) {
    const item: ItemId = { type: source.item.type, name: source.item.name };
    if (item.type === 'agent' && location.to && targets.length > 1) {
      throw new LumaError(
        `--to needs a single target for agents, because each tool has its own format.`,
        `Pick one with --target: ${targets.map((t) => t.id).join(', ')}`,
      );
    }

    for (const target of targets) {
      const dest = destinationFor(item, target, location);
      if (!dest) {
        skipped.push({ item, target: target.id, reason: `it has no folder set for ${item.type}s` });
        continue;
      }
      const result = render(source, target);
      if (!result.ok) {
        skipped.push({ item, target: target.id, reason: result.reason, hint: result.hint });
        continue;
      }

      const shared = byDest.get(dest);
      if (shared) {
        const same = itemEquals(shared.item, item) && shared.hash === result.hash;
        if (!same) {
          throw new LumaError(
            `${shared.item.type} '${shared.item.name}' (${shared.targets.join(', ')}) and ${item.type} '${item.name}' (${target.id}) would both be written to ${dest}.`,
            'Install them separately, or to different folders.',
          );
        }
        shared.targets.push(target.id);
        continue;
      }
      const { files, hash, converter, warnings } = result;
      const state = await stateOf(dest, hash, known(dest));
      byDest.set(dest, {
        item,
        targets: [target.id],
        dest,
        state,
        hash,
        files,
        ...(converter && { converter }),
        warnings,
      });
    }
  }
  return { plans: [...byDest.values()], skipped };
}

/** Writes a copy to `plan.dest`, replacing whatever is there (stale files are removed). */
export async function writeInstall(plan: InstallPlan): Promise<void> {
  if (!plan.files) return;
  await rm(plan.dest, { recursive: true, force: true });
  for (const [rel, file] of plan.files) {
    const out = path.join(plan.dest, rel);
    await mkdir(path.dirname(out), { recursive: true });
    await writeFile(out, file.data, { mode: file.executable ? 0o777 : 0o666 });
  }
}

export const itemEquals = (a: ItemId, b: ItemId): boolean => a.type === b.type && a.name === b.name;

const hashSource = (files: Map<string, SourceFile>): string =>
  hashFiles([...files].map(([p, f]) => [p, f.data]));

function agentSource(source: ItemSource): AgentSource {
  const raw = [...source.files.values()][0]!.data.toString('utf8');
  return { raw, frontmatter: source.item.frontmatter, body: matter(raw, {}).content };
}
