import { readFile } from 'node:fs/promises';
import path from 'node:path';
import fg from 'fast-glob';
import matter from 'gray-matter';
import type { z } from 'zod';
import { agentFrontmatter, type ItemType, skillFrontmatter } from '../item/schema.js';

export interface RegistryItem {
  type: ItemType;
  name: string;
  description: string;
  tags: string[];
  /** Path in the registry repo, POSIX style: `skills/<name>` or `agents/<name>.md`. */
  path: string;
  /** Every file of the item, relative to the repo root, POSIX style, sorted. */
  files: string[];
  frontmatter: Record<string, unknown>;
}

export interface ScanProblem {
  path: string;
  message: string;
}

export interface ScanResult {
  items: RegistryItem[];
  /** Entries that look like items but are invalid. They are left out of `items`. */
  problems: ScanProblem[];
}

/** Finds every skill (`skills/<name>/SKILL.md`) and agent (`agents/<name>.md`) under `root`. */
export async function scanRegistry(root: string): Promise<ScanResult> {
  const items: RegistryItem[] = [];
  const problems: ScanProblem[] = [];

  const skillDirs = (await fg('skills/*', { cwd: root, onlyDirectories: true })).sort();
  for (const dir of skillDirs) {
    const folder = path.posix.basename(dir);
    const manifest = `${dir}/SKILL.md`;
    const fm = await readFrontmatter(root, manifest, skillFrontmatter, problems);
    if (!fm) continue;
    if (fm.name !== folder) {
      problems.push({
        path: manifest,
        message: `name '${fm.name}' does not match its folder '${folder}'`,
      });
      continue;
    }
    const files = (await fg('**/*', { cwd: path.join(root, dir), dot: true, onlyFiles: true }))
      .sort()
      .map((f) => `${dir}/${f}`);
    items.push({
      type: 'skill',
      name: fm.name,
      description: fm.description,
      tags: fm.metadata?.tags ?? [],
      path: dir,
      files,
      frontmatter: fm,
    });
  }

  const agentFiles = (await fg('agents/*.md', { cwd: root, onlyFiles: true })).sort();
  for (const file of agentFiles) {
    const stem = path.posix.basename(file, '.md');
    const fm = await readFrontmatter(root, file, agentFrontmatter, problems);
    if (!fm) continue;
    if (fm.name !== stem) {
      problems.push({ path: file, message: `name '${fm.name}' does not match its file name` });
      continue;
    }
    items.push({
      type: 'agent',
      name: fm.name,
      description: fm.description,
      tags: fm.metadata?.tags ?? [],
      path: file,
      files: [file],
      frontmatter: fm,
    });
  }

  return { items, problems };
}

async function readFrontmatter<S extends z.ZodType>(
  root: string,
  file: string,
  schema: S,
  problems: ScanProblem[],
): Promise<z.infer<S> | undefined> {
  let text: string;
  try {
    text = await readFile(path.join(root, file), 'utf8');
  } catch (err) {
    const missing = (err as NodeJS.ErrnoException).code === 'ENOENT';
    problems.push({ path: file, message: missing ? 'file is missing' : (err as Error).message });
    return undefined;
  }

  let data: Record<string, unknown>;
  try {
    // Pass an options object so gray-matter does not cache by content.
    data = matter(text, {}).data;
  } catch (err) {
    problems.push({ path: file, message: `invalid frontmatter: ${(err as Error).message}` });
    return undefined;
  }
  if (Object.keys(data).length === 0) {
    problems.push({ path: file, message: 'missing YAML frontmatter (--- name / description ---)' });
    return undefined;
  }

  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((i) => `${i.path.join('.') || 'frontmatter'}: ${i.message}`)
      .join('; ');
    problems.push({ path: file, message: details });
    return undefined;
  }
  return parsed.data;
}
