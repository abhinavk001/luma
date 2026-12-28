import { access, mkdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import type { NamedRegistry } from '../config/config.js';
import { cacheDir } from '../config/paths.js';
import { git } from '../gitx/git.js';
import { LumaError } from '../util/errors.js';

export interface CacheState {
  /** Working tree of the cached clone. */
  dir: string;
  /** Commit the cache is at. */
  commit: string;
  /** False when --offline skipped the fetch. */
  fetched: boolean;
}

/** Only these top-level folders (plus root files) are checked out. */
const SPARSE_DIRS = ['skills', 'agents'];

export const registryCacheDir = (name: string): string => path.join(cacheDir(), 'registries', name);

async function exists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * Makes sure the registry's cached clone exists and, unless offline, matches the remote branch.
 * The cache is read-only from luma's point of view: local changes in it are discarded.
 * With `refresh: false`, an existing clone is used as it is.
 */
export async function syncCache(
  registry: NamedRegistry,
  opts: { offline?: boolean; refresh?: boolean } = {},
): Promise<CacheState> {
  const dir = registryCacheDir(registry.name);
  let hasCache = await exists(path.join(dir, '.git'));

  // The registry URL changed since the cache was made: start over.
  if (hasCache) {
    const origin = (await git(['remote', 'get-url', 'origin'], { cwd: dir })).trim();
    if (origin !== registry.url) {
      if (opts.offline) {
        throw new LumaError(
          `The cached copy of '${registry.name}' is for a different URL.`,
          'Run once without --offline to refresh it.',
        );
      }
      await rm(dir, { recursive: true, force: true });
      hasCache = false;
    }
  }

  if (!hasCache) {
    if (opts.offline) {
      throw new LumaError(
        `There is no cached copy of registry '${registry.name}' yet.`,
        'Run once without --offline to download it.',
      );
    }
    await cloneInto(registry, dir);
    return { dir, commit: await headCommit(dir), fetched: true };
  }

  const fetch = !opts.offline && opts.refresh !== false;
  if (fetch) {
    const { branch } = registry;
    await git(
      [
        'fetch',
        '--quiet',
        '--prune',
        'origin',
        `+refs/heads/${branch}:refs/remotes/origin/${branch}`,
      ],
      { cwd: dir },
    );
    await git(['reset', '--quiet', '--hard', `origin/${branch}`], { cwd: dir });
    await git(['clean', '-fdq'], { cwd: dir });
  }
  return { dir, commit: await headCommit(dir), fetched: fetch };
}

/** Partial + sparse clone into a temp dir, then rename, so a failed clone leaves no half-cache. */
async function cloneInto(registry: NamedRegistry, dir: string): Promise<void> {
  await mkdir(path.dirname(dir), { recursive: true });
  const tmp = `${dir}.tmp-${process.pid}-${Date.now()}`;
  try {
    await git([
      'clone',
      '--quiet',
      // Keep files as the registry has them, also on Windows.
      '--config',
      'core.autocrlf=false',
      '--filter=blob:none',
      '--sparse',
      '--single-branch',
      '--branch',
      registry.branch,
      registry.url,
      tmp,
    ]);
    await git(['sparse-checkout', 'set', ...SPARSE_DIRS], { cwd: tmp });
    await rm(dir, { recursive: true, force: true });
    await rename(tmp, dir);
  } catch (err) {
    await rm(tmp, { recursive: true, force: true });
    throw err;
  }
}

async function headCommit(dir: string): Promise<string> {
  return (await git(['rev-parse', 'HEAD'], { cwd: dir })).trim();
}
