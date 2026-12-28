import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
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
  /** Runs the CLI in another folder, optionally with extra environment variables. */
  runIn: (dir: string, args: string[], env?: Record<string, string>) => Promise<CliResult>;
  /** Runs git in a folder, with a `luma` command on PATH for hooks. */
  git: (dir: string, ...args: string[]) => Promise<CliResult>;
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

  const toResult = (r: { exitCode?: number; stdout?: unknown; stderr?: unknown }): CliResult => ({
    exitCode: r.exitCode ?? 1,
    stdout: String(r.stdout),
    stderr: String(r.stderr),
  });
  const runIn: Sandbox['runIn'] = async (dir, args, extra = {}) =>
    toResult(
      await execa(process.execPath, ['--import', TSX, CLI, ...args], {
        cwd: dir,
        env: { ...env, ...extra },
        reject: false,
      }),
    );

  const bin = path.join(root, 'bin');
  await mkdir(bin);
  const slash = (p: string) => p.replace(/\\/g, '/');
  await writeFile(
    path.join(bin, 'luma'),
    `#!/bin/sh\nexec "${slash(process.execPath)}" --import "${TSX}" "${slash(CLI)}" "$@"\n`,
    { mode: 0o755 },
  );
  const gitEnv = {
    ...env,
    PATH: `${bin}${path.delimiter}${process.env.PATH}`,
    GIT_AUTHOR_NAME: 'luma-test',
    GIT_AUTHOR_EMAIL: 'luma-test@example.invalid',
    GIT_COMMITTER_NAME: 'luma-test',
    GIT_COMMITTER_EMAIL: 'luma-test@example.invalid',
  };

  return {
    cwd,
    home,
    run: (...args) => runIn(cwd, args),
    runIn,
    git: async (dir, ...args) =>
      toResult(await execa('git', args, { cwd: dir, env: gitEnv, reject: false })),
    cleanup: () => rm(root, { recursive: true, force: true }),
  };
}
