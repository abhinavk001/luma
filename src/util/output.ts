import os from 'node:os';
import path from 'node:path';
import pc from 'picocolors';

export const { bold, dim } = pc;

export const print = (line = ''): void => console.log(line);
export const success = (msg: string): void => console.log(`${pc.green('✓')} ${msg}`);
export const failure = (msg: string): void => console.log(`${pc.red('✗')} ${msg}`);
/** Warnings go to stderr so they never mix into piped or --json output. */
export const warn = (msg: string): void => console.error(`${pc.yellow('!')} ${msg}`);

/** Collapses whitespace, e.g. in multi-line YAML descriptions. */
export const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim();

/**
 * Prints aligned columns. On a terminal the last column is cut to fit the width;
 * when piped, lines are left whole.
 */
export function table(rows: string[][], header?: string[]): void {
  const all = header ? [header, ...rows] : rows;
  if (all.length === 0) return;
  const cols = Math.max(...all.map((r) => r.length));
  const widths = Array.from({ length: cols - 1 }, (_, i) =>
    Math.max(...all.map((r) => (r[i] ?? '').length)),
  );
  const termWidth = process.stdout.isTTY ? process.stdout.columns : undefined;

  all.forEach((row, idx) => {
    const lead = widths.map((w, i) => (row[i] ?? '').padEnd(w)).join('  ');
    let last = row[cols - 1] ?? '';
    if (termWidth) {
      const room = termWidth - lead.length - 2;
      if (room > 10 && last.length > room) last = `${last.slice(0, room - 1)}…`;
    }
    const line = (cols > 1 ? `${lead}  ${last}` : last).trimEnd();
    console.log(header && idx === 0 ? pc.bold(line) : line);
  });
}

/** Path as the user would like to read it: relative to cwd when inside it, else with `~`. */
export function displayPath(p: string, cwd = process.cwd()): string {
  const rel = path.relative(cwd, p);
  if (rel === '') return '.';
  if (!rel.startsWith('..') && !path.isAbsolute(rel)) return rel;
  const home = os.homedir();
  if (p === home || p.startsWith(home + path.sep)) return `~${p.slice(home.length)}`;
  return p;
}

export const shortSha = (sha: string): string => sha.slice(0, 7);
