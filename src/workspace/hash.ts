import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import fg from 'fast-glob';

/** Files that appear by themselves next to a skill and don't count as edits. */
const JUNK = /(^|\/)(\.DS_Store|Thumbs\.db|desktop\.ini|__pycache__\/.*|[^/]+\.pyc)$/;

/**
 * Hash of an installed copy. Paths are sorted and text is hashed with LF line endings, so the
 * same copy gets the same hash on every OS. A single file goes under the empty path.
 */
export function hashFiles(files: Iterable<[string, Buffer]>): string {
  const hash = createHash('sha256');
  const sorted = [...files].filter(([p]) => !JUNK.test(p)).sort(([a], [b]) => (a < b ? -1 : 1));
  for (const [name, data] of sorted) {
    const content = normalize(data);
    hash.update(`${name}\0${content.length}\0`).update(content);
  }
  return `sha256:${hash.digest('hex')}`;
}

/** Hash of what is on disk, or undefined if there is nothing. */
export async function hashPath(p: string): Promise<string | undefined> {
  const info = await stat(p).catch(() => undefined);
  if (!info) return undefined;
  if (!info.isDirectory()) return hashFiles([['', await readFile(p)]]);
  return hashFiles(await readFolder(p));
}

export async function readFolder(dir: string): Promise<Map<string, Buffer>> {
  const map = new Map<string, Buffer>();
  for (const rel of await fg('**/*', { cwd: dir, dot: true, onlyFiles: true })) {
    if (!JUNK.test(rel)) map.set(rel, await readFile(path.join(dir, rel)));
  }
  return map;
}

export const isBinary = (data: Buffer): boolean => data.includes(0);

function normalize(data: Buffer): Buffer {
  if (isBinary(data) || !data.includes('\r\n')) return data;
  // latin1 maps every byte to one character, so other bytes are not changed.
  return Buffer.from(data.toString('latin1').replace(/\r\n/g, '\n'), 'latin1');
}
