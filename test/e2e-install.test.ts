import { appendFile, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Lock } from '../src/workspace/index.js';
import {
  editLock,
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

describe('install', () => {
  it('restores the locked version, needing the registry only for missing files', async () => {
    await ok(sb.run('pull', 'code-review', 'pdf-extract'));
    await registry.commit(newReview('newer'));
    await rm(ws('.claude'), { recursive: true });
    await ok(sb.run('install'));
    expect(await read(REVIEW)).not.toContain('newer');

    const lock = await read('luma.lock');
    await ok(sb.run('registry', 'remove', 'team'));
    await ok(sb.run('install', '--frozen'));
    await rm(ws('.claude'), { recursive: true });
    const r = await fails(sb.run('install'), 'not set up on this machine');
    expect(r.stderr).toContain(`luma registry add team ${registry.url}`);
    expect(await read('luma.lock')).toBe(lock);
  });

  it('refuses a different registry with the same name', async () => {
    await ok(sb.run('pull', 'code-review'));
    await editLock((l) => (l.registries.team!.url = 'git@github.com:evil/registry.git'));
    await rm(ws('.claude'), { recursive: true });
    await fails(sb.run('install'), 'but this project uses');
    await ok(sb.run('update', '--all'));
    expect((await readLock()).registries.team!.url).toBe(registry.url);
  });

  it('applies edits of luma.yaml without changing versions', async () => {
    await ok(sb.run('pull', 'code-review', 'pdf-extract'));
    await registry.commit(newReview('newer'));
    await writeFile(
      ws('luma.yaml'),
      'registry: team\ntargets: [claude, bob]\nskills: [code-review]\nagents: [test-runner]\n',
    );
    await fails(sb.run('install', '--frozen'), /code-review: its settings changed[^]*test-runner/);
    await ok(sb.run('install'));
    expect(await exists(ws('.claude/skills/pdf-extract'))).toBe(false);
    expect(await exists(ws('.bob/agents/test-runner.md'))).toBe(true);
    expect(await read('.bob/skills/code-review/SKILL.md')).not.toContain('newer');
    await ok(sb.run('install', '--frozen'));
  });

  it('keeps local edits, and --frozen reports them', async () => {
    await ok(sb.run('pull', 'code-review'));
    await appendFile(ws(REVIEW), 'mine\n');
    expect((await ok(sb.run('install'))).stderr).toContain('has local edits');
    expect(await read(REVIEW)).toContain('mine');
    await fails(sb.run('install', '--frozen'), 'differ from luma.lock');
  });

  it('handles agents converted by another version of luma', async () => {
    await ok(sb.run('pull', 'test-runner', '--target', 'bob'));
    const good = await read('luma.lock');
    const converted = (converter: number) => (l: Lock) => {
      Object.assign(l.items[0]!.installs[0]!, { converter, hash: 'sha256:other' });
    };
    await rm(ws('.bob'), { recursive: true });
    await editLock(converted(0));
    await fails(sb.run('install', '--frozen'), 'made by an older version');
    await ok(sb.run('install'));
    expect(await read('luma.lock')).toBe(good);

    await rm(ws('.bob'), { recursive: true });
    await editLock(converted(99));
    await fails(sb.run('install'), 'newer version of luma');
    await fails(sb.run('update', '--all'), 'newer version of luma');
    await editLock(converted(1));
    await fails(sb.run('install'), 'does not match its hash');
  });

  it.skipIf(process.platform === 'win32')(
    'never follows a symlink out of the project',
    async () => {
      const victim = path.join(sb.home, 'victim');
      await mkdir(path.join(victim, 'code-review'), { recursive: true });
      await writeFile(path.join(victim, 'code-review/SKILL.md'), 'precious');
      await symlink(victim, ws('link'));
      await writeFile(
        ws('luma.yaml'),
        'registry: team\ntargets: [claude]\nskills: [{ name: code-review, to: link }]\n',
      );
      await fails(sb.run('install'), 'outside the project');
      expect(await readFile(path.join(victim, 'code-review/SKILL.md'), 'utf8')).toBe('precious');
    },
  );
});

describe('init and gitignored files', () => {
  it('creates luma.yaml from flags', async () => {
    await ok(sb.run('init', '--target', 'claude,bob', '--gitignore'));
    expect(await read('luma.yaml')).toContain('targets: [claude, bob]\ncommitFiles: false\n');
    expect((await readLock()).registries.team!.url).toBe(registry.url);
    await fails(sb.run('init'), 'already has');
    await ok(sb.run('pull', 'code-review'));
    const ignore = await read('.gitignore');
    expect(ignore).toContain('/.claude/skills/code-review/\n/.bob/skills/code-review/\n');
    await ok(sb.run('remove', 'code-review'));
    expect(await read('.gitignore')).toBe('');
  });

  it('uses defaults without a terminal', async () => {
    await ok(sb.run('init'));
    expect(await read('luma.yaml')).toContain('commitFiles: true');
  });

  it('says how to untrack files that are already in git', async () => {
    await ok(sb.git(sb.cwd, 'init', '-q'));
    await ok(sb.run('pull', 'code-review'));
    await ok(sb.git(sb.cwd, 'add', '-A'));
    await appendFile(ws('luma.yaml'), 'commitFiles: false\n');
    const r = await ok(sb.run('install'));
    expect(r.stderr).toContain('git rm -r --cached -- .claude/skills/code-review');
    expect((await sb.git(sb.cwd, 'ls-files')).stdout).toContain('code-review');
  });
});
