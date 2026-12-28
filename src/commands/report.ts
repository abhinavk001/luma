import { dim, displayPath, print, success, warn } from '../util/output.js';
import {
  type InstallPlan,
  type ItemPlan,
  type SkippedInstall,
  shellQuote,
  trackedPaths,
  type Workspace,
} from '../workspace/index.js';

const VERBS = { new: 'Installed', outdated: 'Updated', differs: 'Replaced' } as const;

export function reportCopies(copies: InstallPlan[]): void {
  for (const c of copies) {
    const label = `${c.item.type} '${c.item.name}' for ${c.targets.join(', ')}`;
    const where = displayPath(c.dest);
    if (c.state === 'unchanged') {
      print(`${dim('=')} ${label} is already up to date at ${where}`);
      continue;
    }
    const n = c.files?.size ?? 0;
    success(`${VERBS[c.state]} ${label} → ${where} ${dim(`(${n} file${n === 1 ? '' : 's'})`)}`);
    for (const w of c.warnings) warn(`${c.item.name} for ${c.targets.join(', ')}: ${w}`);
  }
}

export function reportSkipped(skipped: SkippedInstall[]): void {
  for (const s of skipped) {
    warn(`Skipped ${s.item.type} '${s.item.name}' for ${s.target}: ${s.reason}`);
    if (s.hint) console.error(dim(`    ${s.hint}`));
  }
}

export function reportPlan(plan: ItemPlan): void {
  reportCopies(plan.copies);
  for (const o of plan.obsolete) print(`${dim('-')} Removed ${displayPath(o.dest)}`);
  reportSkipped(plan.skipped);
}

/** With gitignored files, warns about copies git still tracks. luma never untracks them itself. */
export async function reportTracked(ws: Workspace): Promise<void> {
  if (ws.manifest?.data.commitFiles !== false) return;
  const paths = ws.lock.items.flatMap((i) => i.installs.map((c) => c.path));
  const tracked = await trackedPaths(ws.root, paths);
  if (tracked.length === 0) return;
  warn('commitFiles is false, but git still tracks some installed files. To stop tracking them:');
  console.error(`    git rm -r --cached -- ${tracked.map(shellQuote).join(' ')}`);
  console.error(
    dim('    Git then deletes them for teammates when they pull; `luma install` restores them.'),
  );
}

export const listPaths = (paths: string[]): string =>
  paths.map((p) => `  ${displayPath(p)}`).join('\n');
