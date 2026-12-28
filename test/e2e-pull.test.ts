import { appendFile, mkdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  exists,
  fails,
  newReview,
  ok,
  read,
  readLock,
  registry,
  REVIEW,
  sb,
  ws,
} from './helpers/project.js';
import { skillMd } from './helpers/registry.js';

describe('pull, status, diff, update and remove', () => {
  it('records pulls and follows an item through its life', async () => {
    await ok(sb.run('pull', 'code-review', 'test-runner'));
    expect(await read('luma.yaml')).toContain(
      'registry: team\ntargets: [claude]\nskills:\n  - code-review\nagents:\n  - test-runner\n',
    );
    const lock = await readLock();
    expect(lock.registries.team).toEqual({ url: registry.url, branch: 'main' });
    expect(lock.items.map((i) => i.installs[0]!.path)).toEqual([
      '.claude/agents/test-runner.md',
      '.claude/skills/code-review',
    ]);
    expect((await ok(sb.run('status'))).stdout).toMatch(/code-review +claude +up to date/);

    // Another item changing does not make this one outdated.
    await registry.commit({ 'skills/other/SKILL.md': skillMd('other') });
    expect((await ok(sb.run('status'))).stdout).not.toContain('outdated');

    // Outdated but not edited: no --force needed.
    await registry.commit(newReview('v2'));
    expect((await ok(sb.run('status'))).stdout).toMatch(/code-review +claude +outdated/);
    const changes = await ok(sb.run('diff', 'code-review'));
    expect(changes.stdout).toContain('Registry changes');
    expect(changes.stdout).toContain('+v2');
    expect((await ok(sb.run('update', '--all'))).stdout).toContain("Updated skill 'code-review'");
    expect(await read(REVIEW)).toContain('v2');
    // test-runner did not change, so its entry did not either.
    expect((await readLock()).items[0]).toEqual(lock.items[0]);

    // Edited: update, pull and remove all refuse, and one edited item doesn't block others.
    await appendFile(ws(REVIEW), '\nmy edit\n');
    await registry.commit({
      ...newReview('v3'),
      'agents/test-runner.md':
        '---\nname: test-runner\ndescription: New.\ntools: Read\n---\n\nNew prompt.\n',
    });
    expect((await ok(sb.run('status'))).stdout).toMatch(/code-review +claude +outdated, modified/);
    expect((await ok(sb.run('diff', 'code-review'))).stdout).toMatch(/Local edits[^]*\+my edit/);
    await fails(sb.run('update', '--all'), 'it has local edits');
    expect(await read('.claude/agents/test-runner.md')).toContain('New prompt');
    await fails(sb.run('pull', 'code-review'), 'already exist and differ');
    await fails(sb.run('remove', 'code-review'), 'local changes');
    expect(await read(REVIEW)).toContain('my edit');

    await ok(sb.run('update', 'code-review', '--force'));
    expect(await read(REVIEW)).toContain('v3');
    await ok(sb.run('remove', 'code-review'));
    expect(await exists(ws('.claude/skills'))).toBe(false);
    expect(await read('luma.yaml')).not.toContain('code-review');
    expect((await readLock()).items.map((i) => i.name)).toEqual(['test-runner']);
  });

  it('works from a subfolder of the project', async () => {
    await ok(sb.git(sb.cwd, 'init', '-q'));
    await ok(sb.run('pull', 'code-review'));
    await mkdir(ws('src'));
    await ok(sb.runIn(ws('src'), ['pull', 'pdf-extract']));
    expect(await exists(ws('.claude/skills/pdf-extract/SKILL.md'))).toBe(true);
    expect(await exists(ws('src/luma.yaml'))).toBe(false);
  });

  it('pins to a tag, branch or commit', async () => {
    const first = await registry.git('rev-parse', 'HEAD');
    await registry.git('tag', '-a', 'v1', '-m', 'v1');
    await registry.git('push', registry.bareDir, 'v1');
    await registry.commit(newReview('newer'));
    await registry.git('push', registry.bareDir, 'HEAD~1:refs/heads/dev');

    await ok(sb.run('pull', 'code-review@v1'));
    expect(await read(REVIEW)).toContain('Check correctness first');
    expect(await read('luma.yaml')).toContain('- code-review@v1');
    expect((await readLock()).items[0]).toMatchObject({ ref: 'v1', commit: first });
    expect((await ok(sb.run('status'))).stdout).toContain('up to date');
    await ok(sb.run('update', '--all'));
    expect(await read(REVIEW)).not.toContain('newer');
    await rm(ws('.claude'), { recursive: true });
    await ok(sb.run('--offline', 'install'));

    await ok(sb.run('pull', 'code-review@main'));
    expect(await read(REVIEW)).toContain('newer');
    await ok(sb.run('pull', `code-review@${first}`));
    expect(await read(REVIEW)).not.toContain('newer');
    await ok(sb.run('pull', `code-review@dev`));
    await fails(sb.run('pull', 'code-review@nope'), "No tag, branch or commit 'nope'");
    await fails(sb.run('pull', 'missing@v1'), "named 'missing'");
  });

  it('remembers --to and --target per item', async () => {
    await ok(sb.run('pull', 'pdf-extract'));
    await ok(sb.run('pull', 'code-review', '--to', 'tools/skills'));
    await ok(sb.run('pull', 'test-runner', '--target', 'bob'));
    expect(await read('luma.yaml')).toContain(
      '  - name: code-review\n    to: tools/skills\nagents:\n  - name: test-runner\n    targets: [bob]\n',
    );
    await rm(ws('tools'), { recursive: true });
    await rm(ws('.bob'), { recursive: true });
    await ok(sb.run('install', '--frozen'));
    expect(await exists(ws('tools/skills/code-review/SKILL.md'))).toBe(true);
    expect(await exists(ws('.bob/agents/test-runner.md'))).toBe(true);
    expect(await exists(ws('.claude/agents'))).toBe(false);
    // Moving it removes the old copy.
    await ok(sb.run('pull', 'code-review', '--to', 'elsewhere'));
    expect(await exists(ws('tools'))).toBe(false);
  });

  it('does not track pulls to a folder outside the project', async () => {
    const r = await ok(sb.run('pull', 'code-review', '--to', path.join(sb.home, 'x')));
    expect(r.stderr).toContain('does not track');
    expect(await exists(path.join(sb.home, 'x/code-review/SKILL.md'))).toBe(true);
    expect(await exists(ws('luma.yaml'))).toBe(false);
  });

  it('tracks --global pulls separately', async () => {
    await ok(sb.run('pull', 'code-review', '--global'));
    expect(await exists(ws('luma.yaml'))).toBe(false);
    const lock = await readFile(path.join(sb.home, '.config/luma/global.lock'), 'utf8');
    expect(lock).toContain('path: ~/.claude/skills/code-review');
    await registry.commit(newReview('v2'));
    expect((await ok(sb.run('status', '--global'))).stdout).toContain('outdated');
    await ok(sb.run('update', '--all', '--global'));
    await ok(sb.run('remove', 'code-review', '--global'));
    expect(await exists(path.join(sb.home, '.claude/skills/code-review'))).toBe(false);
  });

  it('records tools that cannot keep the limits, and refuses updates that would lose one', async () => {
    const agent = (fm: string) => ({
      'agents/helper.md': `---\nname: helper\ndescription: Helps.\n${fm}---\n\nHelp.\n`,
    });
    await registry.commit(agent(''));
    await ok(sb.run('pull', 'helper', '--target', 'claude,codex'));
    const r = await ok(sb.run('pull', 'test-runner'));
    expect(r.stderr).toContain("Skipped agent 'test-runner' for codex");
    expect((await readLock()).items[1]!.skipped).toMatchObject([{ target: 'codex' }]);
    await ok(sb.run('install', '--frozen'));

    await registry.commit(agent('tools: Read\n'));
    const before = await read('luma.lock');
    await fails(sb.run('update', 'helper'), "can't be installed for codex");
    expect(await read('luma.lock')).toBe(before);
    expect(await read('.claude/agents/helper.md')).not.toContain('tools');
  });

  it('refuses two items in one place', async () => {
    await ok(sb.run('pull', 'test-runner', '--to', 'one.md'));
    await fails(sb.run('pull', 'security-auditor', '--to', 'one.md'), 'would both be written');
    await ok(sb.run('pull', 'code-review'));
    await fails(
      sb.run('pull', 'pdf-extract', '--to', '.claude/skills/code-review'),
      'would both be written',
    );
  });
});
