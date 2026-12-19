import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { git } from '../src/gitx/git.js';
import { LumaError } from '../src/util/errors.js';
import { createTempRegistry, type TempRegistry } from './helpers/registry.js';

describe('gitx', () => {
  let registry: TempRegistry;

  beforeAll(async () => {
    registry = await createTempRegistry();
  });
  afterAll(async () => {
    await registry.cleanup();
  });

  it('reads refs from a local registry', async () => {
    const out = await git(['ls-remote', registry.url, 'refs/heads/main']);
    expect(out).toMatch(/^[0-9a-f]{40}\trefs\/heads\/main$/);
  });

  it('clones the registry with the sample content', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'luma-clone-'));
    try {
      await git(['clone', '--filter=blob:none', registry.url, dir]);
      const files = await git(['ls-files'], { cwd: dir });
      expect(files.split('\n')).toContain('skills/pdf-extract/SKILL.md');
      expect(files.split('\n')).toContain('agents/test-runner.md');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('turns a missing repository into a LumaError', async () => {
    const missing = pathToFileURL(path.join(os.tmpdir(), 'luma-does-not-exist.git')).href;
    await expect(git(['ls-remote', missing])).rejects.toBeInstanceOf(LumaError);
  });
});
