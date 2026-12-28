import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execa } from 'execa';

const CLI = path.resolve(import.meta.dirname, '../../src/cli.ts');
// Absolute, so it resolves even when the CLI runs in a temp dir without node_modules.
// Kept as a file:// URL because `node --import` rejects Windows paths like `D:\...`.
const TSX = import.meta.resolve('tsx');

export interface CliResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface Sandbox {
  /** Workspace the CLI runs in. */
  cwd: string;
  /** Fake home dir (for --global and `~`). */
  home: string;
  run: (...args: string[]) => Promise<CliResult>;
  cleanup: () => Promise<void>;
}

/**
 * An isolated place to run the CLI from source: its own workspace, home, config and cache,
 * so tests never touch the real ~/.config or ~/.claude.
 */
export async function createSandbox(): Promise<Sandbox> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'luma-sandbox-'));
  const cwd = path.join(root, 'workspace');
  const home = path.join(root, 'home');
  await mkdir(cwd);
  await mkdir(home);

  const env = {
    HOME: home,
    USERPROFILE: home,
    LUMA_CONFIG: path.join(home, '.config', 'luma', 'config.yaml'),
    LUMA_CACHE_DIR: path.join(home, '.cache', 'luma'),
    LUMA_OFFLINE: '',
    NO_COLOR: '1',
  };

  return {
    cwd,
    home,
    async run(...args) {
      const result = await execa(process.execPath, ['--import', TSX, CLI, ...args], {
        cwd,
        env,
        reject: false,
      });
      return {
        exitCode: result.exitCode ?? 1,
        stdout: String(result.stdout),
        stderr: String(result.stderr),
      };
    },
    cleanup: () => rm(root, { recursive: true, force: true }),
  };
}
