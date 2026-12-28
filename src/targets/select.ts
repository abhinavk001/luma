import { access } from 'node:fs/promises';
import path from 'node:path';
import type { LumaConfig } from '../config/config.js';
import { loadManifest } from '../workspace/manifest.js';
import { allTargets, getTargets, type Target } from './table.js';

export interface TargetSelection {
  targets: Target[];
  /** Set when the choice was not made explicitly, so the CLI can say where it came from. */
  detected: boolean;
}

/**
 * Picks the agent tools to install for. First match wins: --target, luma.yaml, the global
 * config, tool folders found in the project, then Claude Code. With --global, project
 * settings and folders say nothing about the user's own setup, so they are not used.
 */
export async function selectTargets(
  config: LumaConfig,
  opts: { target?: string[]; global?: boolean; cwd?: string } = {},
): Promise<TargetSelection> {
  const cwd = opts.cwd ?? process.cwd();
  const all = allTargets(config.targets);
  const chosen = (ids: string[], source: string) => ({
    targets: getTargets(ids, all, source),
    detected: false,
  });

  if (opts.target?.length) return chosen(opts.target, '--target');
  if (!opts.global) {
    const manifest = await loadManifest(cwd);
    if (manifest?.data.targets?.length) return chosen(manifest.data.targets, 'luma.yaml');
  }
  if (config.defaultTargets?.length) return chosen(config.defaultTargets, 'the global config');

  if (!opts.global) {
    const found: Target[] = [];
    for (const target of all.values()) {
      const hits = await Promise.all(target.detect.map((p) => exists(path.join(cwd, p))));
      if (hits.some(Boolean)) found.push(target);
    }
    if (found.length > 0) return { targets: found, detected: true };
  }
  return chosen(['claude'], 'luma');
}

const exists = (p: string): Promise<boolean> =>
  access(p).then(
    () => true,
    () => false,
  );
