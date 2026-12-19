import { readFile } from 'node:fs/promises';
import path from 'node:path';
import fg from 'fast-glob';
import matter from 'gray-matter';
import { describe, expect, it } from 'vitest';
import { agentFrontmatter, itemName, skillFrontmatter } from '../src/item/schema.js';
import { FIXTURE_REGISTRY } from './helpers/registry.js';

async function frontmatterOf(file: string): Promise<unknown> {
  return matter(await readFile(file, 'utf8')).data;
}

describe('item schemas', () => {
  it('accepts every skill in the sample registry', async () => {
    const files = await fg('skills/*/SKILL.md', { cwd: FIXTURE_REGISTRY, absolute: true });
    expect(files).toHaveLength(2);
    for (const file of files) {
      const parsed = skillFrontmatter.parse(await frontmatterOf(file));
      expect(parsed.name).toBe(path.basename(path.dirname(file)));
    }
  });

  it('accepts every agent in the sample registry', async () => {
    const files = await fg('agents/*.md', { cwd: FIXTURE_REGISTRY, absolute: true });
    expect(files).toHaveLength(2);
    for (const file of files) {
      const parsed = agentFrontmatter.parse(await frontmatterOf(file));
      expect(parsed.name).toBe(path.basename(file, '.md'));
    }
  });

  it.each(['PDF-Extract', 'pdf_extract', '-pdf', 'pdf--extract', ''])('rejects name %j', (name) => {
    expect(itemName.safeParse(name).success).toBe(false);
  });

  it('requires a description', () => {
    expect(skillFrontmatter.safeParse({ name: 'x' }).success).toBe(false);
  });
});
