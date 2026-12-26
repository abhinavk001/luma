import { appendFile, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSandbox, type Sandbox } from './helpers/cli.js';
import { createTempRegistry, skillMd, type TempRegistry } from './helpers/registry.js';

/** One user's session, in order: configure, browse, pull, edit, update, go offline, remove. */
describe('Phase 1 end to end', () => {
  let sb: Sandbox;
  let registry: TempRegistry;

  beforeAll(async () => {
    [sb, registry] = await Promise.all([createSandbox(), createTempRegistry()]);
  });
  afterAll(async () => {
    await Promise.all([sb.cleanup(), registry.cleanup()]);
  });

  const ws = (...p: string[]) => path.join(sb.cwd, ...p);
  const exists = (p: string) =>
    stat(p).then(
      () => true,
      () => false,
    );

  it('rejects a repository it cannot read, and saves nothing', async () => {
    const missing = pathToFileURL(path.join(registry.root, 'nope.git')).href;
    const result = await sb.run('registry', 'add', 'broken', missing);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('repository not found');
    expect((await sb.run('registry', 'list')).stdout).toContain('No registries configured');
  });

  it('rejects a branch that does not exist', async () => {
    const result = await sb.run('registry', 'add', 'team', registry.url, '--branch', 'nope');
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("Branch 'nope' does not exist");
  });

  it('adds a registry, which becomes the default', async () => {
    const result = await sb.run('registry', 'add', 'team', registry.url);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Added registry 'team'");
    expect(result.stdout).toContain('2 skills, 2 agents');

    const list = await sb.run('registry', 'list');
    expect(list.stdout).toMatch(/\*\s+team\s+main/);
  });

  it('refuses to add the same name twice', async () => {
    const result = await sb.run('registry', 'add', 'team', registry.url);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('already exists');
  });

  it('lists, filters and searches items', async () => {
    const list = await sb.run('list');
    expect(list.exitCode).toBe(0);
    for (const name of ['code-review', 'pdf-extract', 'security-auditor', 'test-runner']) {
      expect(list.stdout).toContain(name);
    }

    const agents = await sb.run('list', '--type', 'agent');
    expect(agents.stdout).toContain('test-runner');
    expect(agents.stdout).not.toContain('pdf-extract');

    const tagged = await sb.run('list', '--tag', 'pdf', '--json');
    expect(JSON.parse(tagged.stdout).map((i: { name: string }) => i.name)).toEqual(['pdf-extract']);

    const search = await sb.run('search', 'security');
    expect(search.stdout).toContain('security-auditor');
    expect(search.stdout).not.toContain('pdf-extract');

    const none = await sb.run('search', 'pdf', 'security');
    expect(none.stdout).toContain('Nothing found');
  });

  it('shows details for one item', async () => {
    const show = await sb.run('show', 'pdf-extract');
    expect(show.exitCode).toBe(0);
    expect(show.stdout).toContain('pdf-extract (skill)');
    expect(show.stdout).toContain('skills/pdf-extract');
    expect(show.stdout).toContain('scripts/extract.py');
    expect(show.stdout).toContain('Initial registry');
  });

  it('pulls a skill and an agent into the workspace', async () => {
    const result = await sb.run('pull', 'pdf-extract', 'agent/test-runner');
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Installed skill 'pdf-extract'");
    expect(await exists(ws('.claude/skills/pdf-extract/SKILL.md'))).toBe(true);
    expect(await exists(ws('.claude/skills/pdf-extract/scripts/extract.py'))).toBe(true);
    expect(await exists(ws('.claude/agents/test-runner.md'))).toBe(true);
  });

  it('says so when pulling something already up to date', async () => {
    const result = await sb.run('pull', 'pdf-extract');
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('already up to date');
  });

  it('suggests a name for a typo and installs nothing', async () => {
    const result = await sb.run('pull', 'pdf-extrat');
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('Did you mean: pdf-extract?');
  });

  it('refuses to overwrite local edits without --force', async () => {
    const file = ws('.claude/skills/pdf-extract/SKILL.md');
    await appendFile(file, '\nmy local note\n');

    const refused = await sb.run('pull', 'pdf-extract');
    expect(refused.exitCode).toBe(1);
    expect(refused.stderr).toContain('differ from the registry version');
    expect(await readFile(file, 'utf8')).toContain('my local note');

    const forced = await sb.run('pull', 'pdf-extract', '--force');
    expect(forced.exitCode).toBe(0);
    expect(forced.stdout).toContain("Replaced skill 'pdf-extract'");
    expect(await readFile(file, 'utf8')).not.toContain('my local note');
  });

  it('installs to --to and --global locations', async () => {
    await sb.run('pull', 'code-review', '--to', 'custom');
    expect(await exists(ws('custom/code-review/SKILL.md'))).toBe(true);

    await sb.run('pull', 'code-review', '--global');
    expect(await exists(path.join(sb.home, '.claude/skills/code-review/SKILL.md'))).toBe(true);

    const both = await sb.run('pull', 'code-review', '--to', 'x', '--global');
    expect(both.exitCode).toBe(1);
  });

  it('installs an agent for several tools with --target', async () => {
    const result = await sb.run('pull', 'test-runner', '--target', 'claude,bob');
    expect(result.exitCode).toBe(0);
    const bob = await readFile(ws('.bob/agents/test-runner.md'), 'utf8');
    expect(bob).toContain('groups:\n  - execute\n  - read\n');
    // Both folders exist now, so both tools are detected.
    const detected = await sb.run('pull', 'code-review');
    expect(detected.stdout).toContain('Tools found in this project: claude, bob');
    expect(await exists(ws('.bob/skills/code-review/SKILL.md'))).toBe(true);
  });

  it('writes nothing for a tool that cannot keep the limits', async () => {
    const result = await sb.run('pull', 'security-auditor', '--target', 'codex');
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("Skipped agent 'security-auditor' for codex");
    expect(result.stderr).toContain('allowAllTools');
    expect(await exists(ws('.codex'))).toBe(false);
  });

  it('rejects an unknown tool', async () => {
    const result = await sb.run('pull', 'code-review', '--target', 'nope');
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("Unknown target 'nope'");
  });

  it('explains that version pins come later', async () => {
    const result = await sb.run('pull', 'pdf-extract@v1');
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('Phase 2');
  });

  it('picks up new commits in the registry', async () => {
    await registry.commit({ 'skills/new-skill/SKILL.md': skillMd('new-skill') }, 'Add new-skill');
    const list = await sb.run('list');
    expect(list.stdout).toContain('new-skill');

    const pull = await sb.run('pull', 'new-skill');
    expect(pull.exitCode).toBe(0);
  });

  it('uses the cached copy with --offline and does not see newer commits', async () => {
    await registry.commit({ 'skills/later/SKILL.md': skillMd('later') }, 'Add later');
    const offline = await sb.run('--offline', 'list');
    expect(offline.exitCode).toBe(0);
    expect(offline.stdout).toContain('offline, cached copy');
    expect(offline.stdout).not.toContain('later');
  });

  it('warns about invalid registry entries but keeps working', async () => {
    await registry.commit({ 'skills/broken/SKILL.md': '# no frontmatter\n' }, 'Add broken');
    const list = await sb.run('list');
    expect(list.exitCode).toBe(0);
    expect(list.stderr).toContain('1 invalid registry entry was skipped');
    expect(list.stderr).toContain('skills/broken/SKILL.md');
  });

  it('passes doctor', async () => {
    const result = await sb.run('doctor');
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('team: can read');
    expect(result.stdout).toContain('team: cached at');
  });

  it('removes the registry and its cache', async () => {
    const result = await sb.run('registry', 'remove', 'team');
    expect(result.exitCode).toBe(0);
    expect(await exists(path.join(sb.home, '.cache/luma/registries/team'))).toBe(false);
    expect((await sb.run('list')).stderr).toContain('No registry is configured');

    const doctor = await sb.run('doctor');
    expect(doctor.exitCode).toBe(1);
    expect(doctor.stdout).toContain('No registry configured');
  });
});
