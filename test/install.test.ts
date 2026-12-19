import { chmod, mkdtemp, readFile, rm, stat, writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import fg from 'fast-glob';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { scanRegistry, type RegistryItem } from '../src/registry/scan.js';
import { destinationFor, planInstall, writeInstall } from '../src/workspace/install.js';
import { FIXTURE_REGISTRY } from './helpers/registry.js';

const { items } = await scanRegistry(FIXTURE_REGISTRY);
const skill = items.find((i) => i.name === 'pdf-extract')!;
const agent = items.find((i) => i.name === 'test-runner')!;

describe('destinationFor', () => {
  const cwd = path.resolve('/work/project');

  it('defaults to the Claude Code layout in the workspace', () => {
    expect(destinationFor(skill, { cwd })).toBe(path.join(cwd, '.claude/skills/pdf-extract'));
    expect(destinationFor(agent, { cwd })).toBe(path.join(cwd, '.claude/agents/test-runner.md'));
  });

  it('uses the home directory with --global', () => {
    expect(destinationFor(skill, { cwd, global: true })).toBe(
      path.join(os.homedir(), '.claude/skills/pdf-extract'),
    );
  });

  it('treats --to as the parent directory', () => {
    expect(destinationFor(skill, { cwd, to: 'tools/skills' })).toBe(
      path.join(cwd, 'tools/skills/pdf-extract'),
    );
    expect(destinationFor(agent, { cwd, to: 'agents' })).toBe(
      path.join(cwd, 'agents/test-runner.md'),
    );
  });

  it('uses an agent --to ending in .md as the file itself', () => {
    expect(destinationFor(agent, { cwd, to: 'AGENT.md' })).toBe(path.join(cwd, 'AGENT.md'));
  });
});

describe('planInstall / writeInstall', () => {
  let cwd: string;
  beforeEach(async () => {
    cwd = await mkdtemp(path.join(os.tmpdir(), 'luma-install-'));
  });
  afterEach(async () => {
    await rm(cwd, { recursive: true, force: true });
  });

  const install = async (item: RegistryItem) => {
    const plan = await planInstall(item, FIXTURE_REGISTRY, { cwd });
    await writeInstall(plan, FIXTURE_REGISTRY);
    return plan;
  };

  it('installs a skill with all its files, then reports it unchanged', async () => {
    expect((await install(skill)).state).toBe('new');
    const dest = path.join(cwd, '.claude/skills/pdf-extract');
    expect((await fg('**/*', { cwd: dest })).sort()).toEqual(['SKILL.md', 'scripts/extract.py']);
    expect((await planInstall(skill, FIXTURE_REGISTRY, { cwd })).state).toBe('unchanged');
  });

  it('detects edited, added and missing files as differences', async () => {
    const dest = path.join(cwd, '.claude/skills/pdf-extract');
    const state = async () => (await planInstall(skill, FIXTURE_REGISTRY, { cwd })).state;

    await install(skill);
    await writeFile(path.join(dest, 'SKILL.md'), 'edited');
    expect(await state()).toBe('differs');

    await install(skill);
    await writeFile(path.join(dest, 'extra.md'), 'new file');
    expect(await state()).toBe('differs');

    await install(skill);
    await rm(path.join(dest, 'scripts/extract.py'));
    expect(await state()).toBe('differs');
  });

  it('removes stale files when replacing a skill', async () => {
    await install(skill);
    const dest = path.join(cwd, '.claude/skills/pdf-extract');
    await writeFile(path.join(dest, 'stale.md'), 'old');
    await install(skill);
    expect((await fg('**/*', { cwd: dest })).sort()).toEqual(['SKILL.md', 'scripts/extract.py']);
  });

  it('installs and compares a single agent file', async () => {
    expect((await install(agent)).state).toBe('new');
    const dest = path.join(cwd, '.claude/agents/test-runner.md');
    expect(await readFile(dest, 'utf8')).toContain('name: test-runner');
    expect((await planInstall(agent, FIXTURE_REGISTRY, { cwd })).state).toBe('unchanged');
  });

  it('treats a directory where an agent file should be as a difference', async () => {
    await mkdir(path.join(cwd, '.claude/agents/test-runner.md'), { recursive: true });
    expect((await planInstall(agent, FIXTURE_REGISTRY, { cwd })).state).toBe('differs');
  });

  it.skipIf(process.platform === 'win32')('keeps scripts executable', async () => {
    const src = await mkdtemp(path.join(os.tmpdir(), 'luma-src-'));
    try {
      await mkdir(path.join(src, 'skills/run/scripts'), { recursive: true });
      await writeFile(
        path.join(src, 'skills/run/SKILL.md'),
        '---\nname: run\ndescription: x\n---\n',
      );
      await writeFile(path.join(src, 'skills/run/scripts/go.sh'), '#!/bin/sh\necho hi\n');
      await chmod(path.join(src, 'skills/run/scripts/go.sh'), 0o755);
      const runSkill = (await scanRegistry(src)).items[0]!;
      await writeInstall(await planInstall(runSkill, src, { cwd }), src);
      const mode = (await stat(path.join(cwd, '.claude/skills/run/scripts/go.sh'))).mode;
      expect(mode & 0o111).not.toBe(0);
    } finally {
      await rm(src, { recursive: true, force: true });
    }
  });
});
