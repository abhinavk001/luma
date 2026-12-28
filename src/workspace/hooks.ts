import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { git } from '../gitx/git.js';
import { LumaError } from '../util/errors.js';
import { displayPath } from '../util/output.js';
import { gitInfo } from './state.js';
import { shellQuote } from './workspace.js';

/** Together these run after merge and rebase pulls, and after switching branches. */
const HOOKS = ['post-merge', 'post-checkout'] as const;
const MARK = '# luma:hook';

export interface HookResult {
  file: string;
  /** manual: someone else's hook or folder, so the user has to add the line. */
  state: 'added' | 'present' | 'manual';
}

interface HookSetup {
  dir: string;
  /** core.hooksPath is set, usually by a tool such as husky that owns the folder. */
  managed: boolean;
  prefix: string;
}

async function setup(root: string): Promise<HookSetup> {
  const info = await gitInfo(root);
  if (!info) throw new LumaError('This project is not in a git repository.');
  const dir = (await git(['rev-parse', '--git-path', 'hooks'], { cwd: root })).trim();
  const custom = await git(['config', '--get', 'core.hooksPath'], { cwd: root }).catch(() => '');
  return { dir: path.resolve(root, dir), managed: custom.trim() !== '', prefix: info.prefix };
}

/** The line that does the work, for users to add to a hook of their own. */
export function hookLine(prefix: string): string {
  const where = prefix ? `cd ${shellQuote(prefix)} && ` : '';
  return `(${where}luma install --hook) || true`;
}

const script = (prefix: string): string => `#!/bin/sh
${MARK} (made by \`luma hooks add\`, removed by \`luma hooks remove\`)
# post-checkout also runs for \`git checkout <file>\`, with 0 as its third argument.
[ "\${3:-1}" = 0 ] && exit 0
if ! command -v luma >/dev/null 2>&1; then
  echo "luma is not on PATH, so skills and agents were not updated. Run: luma install" >&2
  exit 0
fi
${hookLine(prefix)}
`;

const read = (file: string): Promise<string | undefined> =>
  readFile(file, 'utf8').catch(() => undefined);

const runsLuma = (text: string, prefix: string): boolean =>
  text.split(/\r?\n/).some((l) => l.trim() === hookLine(prefix));

export async function hooksInstalled(root: string): Promise<boolean> {
  const { dir, prefix } = await setup(root);
  const texts = await Promise.all(HOOKS.map((h) => read(path.join(dir, h))));
  return texts.every((t) => t !== undefined && runsLuma(t, prefix));
}

/** Adds the hooks to this clone. Existing hooks and managed folders are never changed. */
export async function addHooks(root: string): Promise<{ results: HookResult[]; line: string }> {
  const { dir, managed, prefix } = await setup(root);
  const results: HookResult[] = [];
  for (const name of HOOKS) {
    const file = path.join(dir, name);
    const text = await read(file);
    if (text !== undefined && runsLuma(text, prefix)) results.push({ file, state: 'present' });
    else if (text !== undefined || managed) results.push({ file, state: 'manual' });
    else {
      await mkdir(dir, { recursive: true });
      await writeFile(file, script(prefix));
      await chmod(file, 0o755);
      results.push({ file, state: 'added' });
    }
  }
  return { results, line: hookLine(prefix) };
}

/** Removes hooks luma made. Returns the ones the user has to edit. */
export async function removeHooks(
  root: string,
): Promise<{ removed: string[]; manual: string[]; line: string }> {
  const { dir, prefix } = await setup(root);
  const removed: string[] = [];
  const manual: string[] = [];
  for (const name of HOOKS) {
    const file = path.join(dir, name);
    const text = await read(file);
    if (text === undefined) continue;
    if (text === script(prefix)) {
      await rm(file);
      removed.push(displayPath(file));
    } else if (runsLuma(text, prefix)) manual.push(displayPath(file));
  }
  return { removed, manual, line: hookLine(prefix) };
}
