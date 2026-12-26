import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { LumaConfig } from '../src/config/config.js';
import { allTargets, destinationFor, selectTargets } from '../src/targets/index.js';

const agent = { type: 'agent' as const, name: 'a' };
const skill = { type: 'skill' as const, name: 's' };

describe('built-in targets', () => {
  const cwd = path.resolve('/work');
  it.each([
    [
      'claude',
      '.claude/skills/s',
      '.claude/agents/a.md',
      '.claude/skills/s',
      '.claude/agents/a.md',
    ],
    [
      'codex',
      '.agents/skills/s',
      '.codex/agents/a.toml',
      '.agents/skills/s',
      '.codex/agents/a.toml',
    ],
    [
      'copilot',
      '.github/skills/s',
      '.github/agents/a.agent.md',
      '.copilot/skills/s',
      '.copilot/agents/a.agent.md',
    ],
    [
      'cursor',
      '.cursor/skills/s',
      '.cursor/agents/a.md',
      '.cursor/skills/s',
      '.cursor/agents/a.md',
    ],
    [
      'gemini',
      '.gemini/skills/s',
      '.gemini/agents/a.md',
      '.gemini/skills/s',
      '.gemini/agents/a.md',
    ],
    [
      'opencode',
      '.opencode/skills/s',
      '.opencode/agents/a.md',
      '.config/opencode/skills/s',
      '.config/opencode/agents/a.md',
    ],
    ['bob', '.bob/skills/s', '.bob/agents/a.md', '.bob/skills/s', '.bob/agents/a.md'],
  ])('%s', (id, projectSkill, projectAgent, userSkill, userAgent) => {
    const target = allTargets().get(id)!;
    expect(destinationFor(skill, target, { cwd })).toBe(path.join(cwd, projectSkill));
    expect(destinationFor(agent, target, { cwd })).toBe(path.join(cwd, projectAgent));
    const home = os.homedir();
    expect(destinationFor(skill, target, { cwd, global: true })).toBe(path.join(home, userSkill));
    expect(destinationFor(agent, target, { cwd, global: true })).toBe(path.join(home, userAgent));
  });

  it('can be changed or added to in the config', () => {
    const targets = allTargets({ cursor: { skills: 'x' }, mine: { globalSkills: '~/mine' } });
    expect(destinationFor(skill, targets.get('cursor')!, { cwd })).toBe(path.join(cwd, 'x/s'));
    expect(destinationFor(agent, targets.get('cursor')!, { cwd })).toBe(
      path.join(cwd, '.cursor/agents/a.md'),
    );
    const mine = targets.get('mine')!;
    expect(destinationFor(skill, mine, { cwd, global: true })).toBe(
      path.join(os.homedir(), 'mine/s'),
    );
    expect(destinationFor(agent, mine, { cwd })).toBeUndefined();
  });
});

describe('selectTargets', () => {
  let cwd: string;
  beforeEach(async () => {
    cwd = await mkdtemp(path.join(os.tmpdir(), 'luma-select-'));
  });
  afterEach(async () => {
    await rm(cwd, { recursive: true, force: true });
  });
  const ids = async (config: Partial<LumaConfig>, opts = {}) =>
    (await selectTargets({ registries: {}, ...config }, { cwd, ...opts })).targets.map((t) => t.id);

  it('goes flag, luma.yaml, config, detected folders, claude', async () => {
    expect(await ids({})).toEqual(['claude']);
    await mkdir(path.join(cwd, '.bob'));
    await mkdir(path.join(cwd, '.cursor'));
    expect(await ids({})).toEqual(['cursor', 'bob']);
    expect(await ids({ defaultTargets: ['gemini'] })).toEqual(['gemini']);
    await writeFile(path.join(cwd, 'luma.yaml'), 'targets: [opencode]\nskills: [x]\n');
    expect(await ids({ defaultTargets: ['gemini'] })).toEqual(['opencode']);
    expect(await ids({}, { target: ['codex', 'codex'] })).toEqual(['codex']);
  });

  it('ignores project settings and folders with --global', async () => {
    await mkdir(path.join(cwd, '.bob'));
    await writeFile(path.join(cwd, 'luma.yaml'), 'targets: [opencode]\n');
    expect(await ids({}, { global: true })).toEqual(['claude']);
    expect(await ids({ defaultTargets: ['gemini'] }, { global: true })).toEqual(['gemini']);
  });

  it('does not take .github alone as a sign of Copilot', async () => {
    await mkdir(path.join(cwd, '.github/workflows'), { recursive: true });
    expect(await ids({})).toEqual(['claude']);
  });

  it('reports unknown targets and a broken luma.yaml', async () => {
    await writeFile(path.join(cwd, 'luma.yaml'), 'targets: [nope]\n');
    await expect(ids({})).rejects.toThrow("Unknown target 'nope' in luma.yaml");
    await writeFile(path.join(cwd, 'luma.yaml'), 'targets: claude\n');
    await expect(ids({})).rejects.toThrow('Invalid luma.yaml');
  });
});
