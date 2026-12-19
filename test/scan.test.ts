import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { scanRegistry } from '../src/registry/scan.js';
import { FIXTURE_REGISTRY, skillMd } from './helpers/registry.js';

describe('scanRegistry', () => {
  it('finds the skills and agents in the sample registry', async () => {
    const { items, problems } = await scanRegistry(FIXTURE_REGISTRY);
    expect(problems).toEqual([]);
    expect(items.map((i) => `${i.type}/${i.name}`)).toEqual([
      'skill/code-review',
      'skill/pdf-extract',
      'agent/security-auditor',
      'agent/test-runner',
    ]);

    const pdf = items.find((i) => i.name === 'pdf-extract')!;
    expect(pdf.path).toBe('skills/pdf-extract');
    expect(pdf.files).toEqual([
      'skills/pdf-extract/SKILL.md',
      'skills/pdf-extract/scripts/extract.py',
    ]);
    expect(pdf.tags).toEqual(['pdf', 'documents']);

    const agent = items.find((i) => i.name === 'test-runner')!;
    expect(agent.files).toEqual(['agents/test-runner.md']);
  });

  describe('with invalid entries', () => {
    let root: string;
    afterEach(async () => {
      await rm(root, { recursive: true, force: true });
    });

    async function write(files: Record<string, string>) {
      root = await mkdtemp(path.join(os.tmpdir(), 'luma-scan-'));
      for (const [rel, content] of Object.entries(files)) {
        await mkdir(path.dirname(path.join(root, rel)), { recursive: true });
        await writeFile(path.join(root, rel), content);
      }
    }

    it('skips them and says why', async () => {
      await write({
        'skills/good/SKILL.md': skillMd('good'),
        'skills/no-manifest/README.md': 'hi',
        'skills/wrong-name/SKILL.md': skillMd('other-name'),
        'skills/no-frontmatter/SKILL.md': '# just a heading\n',
        'skills/Bad_Name/SKILL.md': skillMd('Bad_Name'),
        'skills/no-description/SKILL.md': '---\nname: no-description\n---\n',
        'skills/broken-yaml/SKILL.md': '---\nname: [unclosed\n---\n',
        'agents/mismatch.md': '---\nname: something-else\ndescription: x\n---\n',
      });
      const { items, problems } = await scanRegistry(root);

      expect(items.map((i) => i.name)).toEqual(['good']);
      const byPath = Object.fromEntries(problems.map((p) => [p.path, p.message]));
      expect(Object.keys(byPath).sort()).toEqual([
        'agents/mismatch.md',
        'skills/Bad_Name/SKILL.md',
        'skills/broken-yaml/SKILL.md',
        'skills/no-description/SKILL.md',
        'skills/no-frontmatter/SKILL.md',
        'skills/no-manifest/SKILL.md',
        'skills/wrong-name/SKILL.md',
      ]);
      expect(byPath['skills/no-manifest/SKILL.md']).toContain('missing');
      expect(byPath['skills/wrong-name/SKILL.md']).toContain(
        "does not match its folder 'wrong-name'",
      );
      expect(byPath['skills/no-frontmatter/SKILL.md']).toContain('frontmatter');
      expect(byPath['skills/Bad_Name/SKILL.md']).toContain('kebab-case');
      expect(byPath['skills/no-description/SKILL.md']).toContain('description');
    });
  });
});
