import { cp, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { execa } from 'execa';

export const FIXTURE_REGISTRY = path.resolve(import.meta.dirname, '../fixtures/registry');

export interface TempRegistry {
  /** file:// URL of a bare repo, usable as a registry remote. */
  url: string;
  bareDir: string;
  cleanup: () => Promise<void>;
}

const gitIdentity = ['-c', 'user.name=luma-test', '-c', 'user.email=luma-test@example.invalid'];

/**
 * Creates a bare Git repo in a temp dir whose `main` branch holds the contents of
 * `sourceDir` (the sample registry by default). No network needed.
 */
export async function createTempRegistry(sourceDir = FIXTURE_REGISTRY): Promise<TempRegistry> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'luma-test-'));
  const bareDir = path.join(root, 'registry.git');
  const workDir = path.join(root, 'work');

  await execa('git', ['init', '--bare', '-b', 'main', bareDir]);
  await cp(sourceDir, workDir, { recursive: true });
  await execa('git', ['init', '-b', 'main'], { cwd: workDir });
  await execa('git', ['add', '-A'], { cwd: workDir });
  await execa('git', [...gitIdentity, 'commit', '-m', 'Initial registry'], { cwd: workDir });
  await execa('git', ['push', bareDir, 'main'], { cwd: workDir });

  return {
    url: pathToFileURL(bareDir).href,
    bareDir,
    cleanup: () => rm(root, { recursive: true, force: true }),
  };
}
