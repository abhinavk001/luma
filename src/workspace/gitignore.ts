import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { git } from '../gitx/git.js';
import { itemKey, type Lock } from './lock.js';

const START = '# luma:start (managed by luma, installed with `luma install`)';
const END = '# luma:end';
const BLOCK = /^# luma:start.*\r?\n(?:.*\r?\n)*?# luma:end[^\n]*(?:\n|$)/m;

/** Returns the text with luma's block listing exactly `lines`, or without it if there are none. */
export function withBlock(text: string, lines: string[]): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const block = lines.length > 0 ? [START, ...lines, END, ''].join(eol) : '';
  if (BLOCK.test(text)) {
    const result = text.replace(BLOCK, () => block);
    return block ? result : result.replace(/(\r?\n)(?:\r?\n)+$/, '$1');
  }
  if (!block) return text;
  if (text === '') return block;
  return `${text}${text.endsWith('\n') ? '' : eol}${eol}${block}`;
}

/** Keeps the block in .gitignore in step with the lock. */
export async function syncGitignore(root: string, lock: Lock, commitFiles: boolean): Promise<void> {
  const lines = commitFiles
    ? []
    : [...lock.items]
        .sort((a, b) => (itemKey(a) < itemKey(b) ? -1 : 1))
        .flatMap((i) =>
          i.installs.map((c) => `/${escapePattern(c.path)}${i.type === 'skill' ? '/' : ''}`),
        );
  const file = path.join(root, '.gitignore');
  const old = await readFile(file, 'utf8').catch(() => '');
  const text = withBlock(old, lines);
  if (text !== old) await writeFile(file, text);
}

const escapePattern = (p: string): string => p.replace(/[\\*?[\]]/g, '\\$&').replace(/ $/, '\\ ');

/** Installed paths that git still tracks, which .gitignore has no effect on. */
export async function trackedPaths(root: string, paths: string[]): Promise<string[]> {
  if (paths.length === 0) return [];
  let out: string;
  try {
    out = await git(['--literal-pathspecs', 'ls-files', '-z', '--', ...paths], { cwd: root });
  } catch {
    return []; // not a git repository
  }
  const files = out.split('\0').filter(Boolean);
  return paths.filter((p) => files.some((f) => f === p || f.startsWith(`${p}/`)));
}
