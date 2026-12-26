import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import YAML from 'yaml';
import { z } from 'zod';
import { targetOverride } from '../targets/table.js';
import { LumaError } from '../util/errors.js';
import { configFile } from './paths.js';

const registryConfig = z.object({
  url: z.string().min(1),
  branch: z.string().min(1).default('main'),
});

const lumaConfig = z.object({
  defaultRegistry: z.string().optional(),
  registries: z.record(z.string(), registryConfig).default({}),
  /** Agent tools to install for when neither --target nor luma.yaml says. */
  defaultTargets: z.array(z.string()).optional(),
  /** Changes to built-in targets, and extra ones. */
  targets: z.record(z.string(), targetOverride).optional(),
});

export type RegistryConfig = z.infer<typeof registryConfig>;
export type LumaConfig = z.infer<typeof lumaConfig>;
export interface NamedRegistry extends RegistryConfig {
  name: string;
}

/** Loads the global config. A missing file means "nothing configured yet". */
export async function loadConfig(): Promise<LumaConfig> {
  const file = configFile();
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { registries: {} };
    throw err;
  }

  let raw: unknown;
  try {
    raw = YAML.parse(text) ?? {};
  } catch (err) {
    throw new LumaError(
      `Could not parse ${file}: ${(err as Error).message}`,
      'Fix the file by hand, or delete it and add your registries again.',
    );
  }
  const parsed = lumaConfig.safeParse(raw);
  if (!parsed.success) {
    throw new LumaError(
      `Invalid config in ${file}:\n${z.prettifyError(parsed.error)}`,
      'Fix the file by hand, or delete it and add your registries again.',
    );
  }
  return parsed.data;
}

export async function saveConfig(config: LumaConfig): Promise<void> {
  const file = configFile();
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, YAML.stringify(config), 'utf8');
}

/**
 * Picks the registry to use: the one named, else the default, else the only one configured.
 */
export function resolveRegistry(config: LumaConfig, name?: string): NamedRegistry {
  const names = Object.keys(config.registries);
  if (names.length === 0) {
    throw new LumaError(
      'No registry is configured.',
      'Add one with: luma registry add <name> <git-url>',
    );
  }
  const chosen = name ?? config.defaultRegistry ?? (names.length === 1 ? names[0] : undefined);
  if (!chosen) {
    throw new LumaError(
      'Several registries are configured and none is the default.',
      'Pass --registry <name>, or run: luma registry set-default <name>',
    );
  }
  const registry = config.registries[chosen];
  if (!registry) {
    throw new LumaError(`Unknown registry '${chosen}'.`, `Configured: ${names.join(', ')}`);
  }
  return { name: chosen, ...registry };
}
