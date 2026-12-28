/** Shared setup for the Phase 2 end-to-end tests: a sandbox with a registry named `team`. */
import { readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, expect } from 'vitest';
import YAML from 'yaml';
import type { Lock } from '../../src/workspace/index.js';
import { type CliResult, createSandbox, type Sandbox } from './cli.js';
import { createTempRegistry, skillMd, type TempRegistry } from './registry.js';

export let sb: Sandbox;
export let registry: TempRegistry;
beforeEach(async () => {
  [sb, registry] = await Promise.all([createSandbox(), createTempRegistry()]);
  await ok(sb.run('registry', 'add', 'team', registry.url));
});
afterEach(() => Promise.all([sb.cleanup(), registry.cleanup()]));

export async function ok(result: Promise<CliResult>): Promise<CliResult> {
  const r = await result;
  expect(r.exitCode, r.stdout + r.stderr).toBe(0);
  return r;
}
export async function fails(result: Promise<CliResult>, text: string | RegExp): Promise<CliResult> {
  const r = await result;
  expect(r.exitCode, r.stdout).toBe(1);
  expect(r.stderr).toMatch(text);
  expect(r.stderr).not.toContain('bug in luma');
  return r;
}
export const ws = (p: string) => path.join(sb.cwd, p);
export const read = (p: string) => readFile(ws(p), 'utf8');
export const exists = (p: string) =>
  stat(p).then(
    () => true,
    () => false,
  );
export const readLock = async () => YAML.parse(await read('luma.lock')) as Lock;
export const editLock = async (change: (lock: Lock) => void) => {
  const lock = await readLock();
  change(lock);
  await writeFile(ws('luma.lock'), YAML.stringify(lock));
};
export const REVIEW = '.claude/skills/code-review/SKILL.md';
export const newReview = (body: string) => ({
  'skills/code-review/SKILL.md': skillMd('code-review', 'Reviews.', body),
});
