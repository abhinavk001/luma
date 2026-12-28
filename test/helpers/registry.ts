import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { execa } from 'execa';

export const FIXTURE_REGISTRY = path.resolve(import.meta.dirname, '../fixtures/registry');

export interface TempRegistry {
  /** file:// URL of a bare repo, usable as a registry remote. */
  url: string;
  bareDir: string;
  /** Root temp dir; free for tests to put other things in. */
  root: string;
  /** Writes (or, with `null`, deletes) files in the registry, commits and pushes to `main`. */
  commit: (files: Record<string, string | null>, message?: string) => Promise<void>;
  /** Runs git in the registry's work tree, e.g. to tag, and returns its output. */
  git: (...args: string[]) => Promise<string>;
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
  const run = (args: string[]) => execa('git', args, { cwd: workDir });

  await execa('git', ['init', '--bare', '-b', 'main', bareDir]);
  await cp(sourceDir, workDir, { recursive: true });
  await run(['init', '-b', 'main']);
  await run(['add', '-A']);
  await run([...gitIdentity, 'commit', '-m', 'Initial registry']);
  await run(['push', bareDir, 'main']);

  return {
    url: pathToFileURL(bareDir).href,
    bareDir,
    root,
    async commit(files, message = 'Update registry') {
      for (const [rel, content] of Object.entries(files)) {
        const file = path.join(workDir, rel);
        if (content === null) {
          await rm(file, { recursive: true, force: true });
        } else {
          await mkdir(path.dirname(file), { recursive: true });
          await writeFile(file, content);
        }
      }
      await run(['add', '-A']);
      await run([...gitIdentity, 'commit', '-m', message]);
      await run(['push', bareDir, 'main']);
    },
    git: async (...args) => String((await run([...gitIdentity, ...args])).stdout).trim(),
    cleanup: () => rm(root, { recursive: true, force: true }),
  };
}

/** SKILL.md text with valid frontmatter. */
export function skillMd(name: string, description = `The ${name} skill.`, body = ''): string {
  return `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n${body}`;
}
