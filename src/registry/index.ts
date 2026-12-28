import { loadConfig, type NamedRegistry, resolveRegistry } from '../config/config.js';
import { type CacheState, syncCache } from './cache.js';
import { type ScanResult, scanRegistry } from './scan.js';

export * from './cache.js';
export * from './find.js';
export * from './scan.js';
export * from './session.js';
export * from './url.js';

export interface OpenedRegistry extends ScanResult {
  registry: NamedRegistry;
  cache: CacheState;
}

export interface OpenOptions {
  /** Registry name; defaults to the configured default. */
  registry?: string;
  /** Skip the network and use the cached copy. */
  offline?: boolean;
}

/** Loads config, picks a registry, syncs its cache and scans it. */
export async function openRegistry(opts: OpenOptions = {}): Promise<OpenedRegistry> {
  const registry = resolveRegistry(await loadConfig(), opts.registry);
  const cache = await syncCache(registry, { offline: opts.offline ?? isOfflineEnv() });
  const scan = await scanRegistry(cache.dir);
  return { registry, cache, ...scan };
}

export const isOfflineEnv = (): boolean => ['1', 'true'].includes(process.env.LUMA_OFFLINE ?? '');
