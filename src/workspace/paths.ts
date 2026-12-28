import { access, realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { LumaError } from '../util/errors.js';

export const exists = (p: string): Promise<boolean> =>
  access(p).then(
    () => true,
    () => false,
  );

/**
 * The project luma works on: the nearest folder with a luma.yaml, looking up to the root of the
 * git repository, else the current folder.
 */
export async function findProjectRoot(cwd: string): Promise<string> {
  let dir = path.resolve(cwd);
  let found: string | undefined;
  for (;;) {
    if (!found && (await exists(path.join(dir, 'luma.yaml')))) found = dir;
    if (await exists(path.join(dir, '.git'))) return found ?? path.resolve(cwd);
    const parent = path.dirname(dir);
    // Not in a repository: don't pick up a stray luma.yaml from some parent folder.
    if (parent === dir) return path.resolve(cwd);
    dir = parent;
  }
}

/** True if `p` is below `root`, also after following symlinks. */
export async function isInside(root: string, p: string): Promise<boolean> {
  if (!isBelow(root, p)) return false;
  let parent = path.dirname(p);
  while (!(await exists(parent))) parent = path.dirname(parent);
  const [realRoot, realParent] = await Promise.all([realpath(root), realpath(parent)]);
  return realParent === realRoot || isBelow(realRoot, realParent);
}

export function isBelow(root: string, p: string): boolean {
  const rel = path.relative(root, p);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

const inGitFolder = (rel: string): boolean =>
  rel.split(/[/\\]/).some((part) => part.toLowerCase() === '.git');

/** True for a relative path with `/` separators that can't leave its folder or touch `.git`. */
export function isSafeRelative(p: string): boolean {
  if (p === '' || /[\\\0\r\n]/.test(p) || p.startsWith('/') || /^[a-z]:/i.test(p)) return false;
  return !p.split('/').some((s) => s === '' || s === '.' || s === '..') && !inGitFolder(p);
}

/** Stops luma from writing to or deleting anything outside the project, or in `.git`. */
export async function assertInProject(root: string, p: string): Promise<void> {
  if ((await isInside(root, p)) && !inGitFolder(path.relative(root, p))) return;
  throw new LumaError(
    `${p} is outside the project ${root}, or in its .git folder.`,
    'luma only manages files inside the project. Use --global for your user-level folders.',
  );
}

export const toPosix = (p: string): string => p.split(path.sep).join('/');

/** Paths in global.lock: `~/...` when inside the home folder. */
export function toHomePath(p: string): string {
  return isBelow(os.homedir(), p) ? `~/${toPosix(path.relative(os.homedir(), p))}` : p;
}

export const fromHomePath = (p: string): string =>
  p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p;
