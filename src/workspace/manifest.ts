import { readFile } from 'node:fs/promises';
import path from 'node:path';
import YAML from 'yaml';
import { z } from 'zod';
import { LumaError } from '../util/errors.js';

/** luma.yaml. Only `targets` is read so far; Phase 2 adds the rest. */
const manifestSchema = z.looseObject({ targets: z.array(z.string()).optional() });
export type Manifest = z.infer<typeof manifestSchema>;

/** Loads luma.yaml from the workspace, or undefined if there is none. */
export async function loadManifest(cwd: string): Promise<Manifest | undefined> {
  let text: string;
  try {
    text = await readFile(path.join(cwd, 'luma.yaml'), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
  let raw: unknown;
  try {
    raw = YAML.parse(text) ?? {};
  } catch (err) {
    throw new LumaError(`Could not parse luma.yaml: ${(err as Error).message}`);
  }
  const parsed = manifestSchema.safeParse(raw);
  if (!parsed.success) {
    throw new LumaError(`Invalid luma.yaml:\n${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}
