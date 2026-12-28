import { appendFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { exists, newReview, ok, registry, REVIEW, sb, ws } from './helpers/project.js';

describe('git hooks', () => {
  /** A project with gitignored files, shared by two clones. */
  async function twoClones() {
    const origin = path.join(sb.home, 'origin.git');
    const [a, b] = [path.join(sb.home, 'a'), path.join(sb.home, 'b')];
    await ok(sb.git(sb.home, 'init', '-q', '--bare', '-b', 'main', origin));
    await ok(sb.git(sb.home, 'clone', '-q', origin, a));
    await ok(sb.runIn(a, ['init', '--gitignore']));
    await ok(sb.runIn(a, ['pull', 'code-review']));
    const share = async (message: string) => {
      await ok(sb.git(a, 'add', '-A'));
      await ok(sb.git(a, 'commit', '-qm', message));
      await ok(sb.git(a, 'push', '-q', 'origin', 'HEAD:main'));
    };
    await share('Add luma');
    await ok(sb.git(sb.home, 'clone', '-q', origin, b));
    await ok(sb.runIn(b, ['hooks', 'add']));
    await ok(sb.runIn(b, ['install']));
    const inB = (p: string) => readFile(path.join(b, p), 'utf8');
    const clean = async () => expect((await sb.git(b, 'status', '--porcelain')).stdout).toBe('');
    return { a, b, share, inB, clean };
  }

  it('follow merge pulls, rebase pulls and branch switches', async () => {
    const { a, b, share, inB, clean } = await twoClones();
    expect(await inB(REVIEW)).toContain('Check correctness');
    await clean();

    // A teammate updates one item and adds another.
    await registry.commit(newReview('v2'));
    await ok(sb.runIn(a, ['update', '--all']));
    await ok(sb.runIn(a, ['pull', 'pdf-extract']));
    await share('Update');
    await ok(sb.git(b, 'pull', '-q', '--no-rebase'));
    expect(await inB(REVIEW)).toContain('v2');
    expect(await exists(path.join(b, '.claude/skills/pdf-extract/SKILL.md'))).toBe(true);
    await clean();

    // Rebase with a local commit.
    await writeFile(path.join(b, 'mine.txt'), 'x');
    await ok(sb.git(b, 'add', 'mine.txt'));
    await ok(sb.git(b, 'commit', '-qm', 'Mine'));
    await registry.commit(newReview('v3'));
    await ok(sb.runIn(a, ['update', '--all']));
    await ok(sb.runIn(a, ['remove', 'pdf-extract']));
    await share('Update again');
    await ok(sb.git(b, 'pull', '-q', '--rebase'));
    expect(await inB(REVIEW)).toContain('v3');
    expect(await exists(path.join(b, '.claude/skills/pdf-extract'))).toBe(false);
    await clean();

    // Older branch and back.
    await ok(sb.git(b, 'switch', '-q', '-c', 'old', 'HEAD~2'));
    expect(await inB(REVIEW)).toContain('v2');
    await ok(sb.git(b, 'switch', '-q', 'main'));
    expect(await inB(REVIEW)).toContain('v3');
    expect(await exists(path.join(b, '.claude/skills/pdf-extract'))).toBe(false);
    await clean();
  });

  it('keep local edits, and never fail git', async () => {
    const { a, b, share, inB, clean } = await twoClones();
    await appendFile(path.join(b, REVIEW), 'mine\n');
    await registry.commit(newReview('v2'));
    await ok(sb.runIn(a, ['update', '--all']));
    await ok(sb.runIn(a, ['pull', 'pdf-extract']));
    await share('Update');
    await rm(registry.bareDir, { recursive: true });
    await rm(path.join(sb.home, '.cache'), { recursive: true });
    const r = await ok(sb.git(b, 'pull', '-q', '--no-rebase'));
    expect(r.stderr).toContain('was not installed');
    expect(r.stderr).toContain('has local edits');
    expect(await inB(REVIEW)).toContain('mine');
    await clean();
  });

  it('are added next to nothing else, and removed again', async () => {
    await ok(sb.git(sb.cwd, 'init', '-q'));
    const hook = (name: string) => ws(`.git/hooks/${name}`);
    await mkdir(ws('.git/hooks'), { recursive: true });
    await writeFile(hook('post-merge'), '#!/bin/sh\necho mine\n');
    const added = await ok(sb.run('hooks', 'add'));
    expect(added.stderr).toContain("doesn't change existing hooks");
    expect(added.stdout).toContain('(luma install --hook) || true');
    expect(await readFile(hook('post-merge'), 'utf8')).toBe('#!/bin/sh\necho mine\n');
    expect(await exists(hook('post-checkout'))).toBe(true);
    await ok(sb.run('hooks', 'remove'));
    expect(await exists(hook('post-checkout'))).toBe(false);
    expect(await exists(hook('post-merge'))).toBe(true);

    await ok(sb.git(sb.cwd, 'config', 'core.hooksPath', '.husky'));
    expect((await ok(sb.run('hooks', 'add'))).stderr).toContain('.husky');
    expect(await exists(ws('.husky'))).toBe(false);
  });
});
