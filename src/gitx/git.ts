import { execa } from 'execa';
import { LumaError } from '../util/errors.js';

export interface GitOptions {
  cwd?: string;
  /** Milliseconds before the command is killed. */
  timeout?: number;
  /** Extra environment variables. */
  env?: Record<string, string>;
}

/**
 * Variables git sets for its hooks. If luma runs inside one, they would point commands meant
 * for the registry cache (including `reset --hard`) at the user's own repository.
 */
const REPO_ENV = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_IMPLICIT_WORK_TREE',
  'GIT_COMMON_DIR',
  'GIT_INDEX_FILE',
  'GIT_PREFIX',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_NAMESPACE',
  'GIT_SHALLOW_FILE',
];
const cleanEnv = Object.fromEntries(REPO_ENV.map((name) => [name, undefined]));

/**
 * Runs the system `git`, so the user's existing auth (SSH keys, credential helpers,
 * `gh auth`) applies. Prompts are disabled so a failed login errors instead of hanging.
 */
export async function git(args: string[], opts: GitOptions = {}): Promise<string> {
  try {
    const result = await execa('git', args, {
      cwd: opts.cwd,
      timeout: opts.timeout ?? 120_000,
      env: { ...cleanEnv, GIT_TERMINAL_PROMPT: '0', ...opts.env },
    });
    return result.stdout;
  } catch (err) {
    throw toLumaError(args, err);
  }
}

function toLumaError(args: string[], err: unknown): LumaError {
  const e = err as { code?: string; stderr?: string; timedOut?: boolean; shortMessage?: string };
  const cmd = `git ${args[0] ?? ''}`.trim();

  if (e.code === 'ENOENT') {
    return new LumaError('git is not installed or not on PATH.', 'Install git and try again.');
  }
  if (e.timedOut) {
    return new LumaError(`${cmd} timed out.`, 'Check your network connection.');
  }

  const stderr = (e.stderr ?? '').trim();
  if (
    /authentication failed|could not read username|permission denied|terminal prompts disabled/i.test(
      stderr,
    )
  ) {
    return new LumaError(
      `${cmd} failed: not authorized for this repository.`,
      'Make sure plain `git clone <url>` works for you (SSH key, credential helper or `gh auth login`).',
    );
  }
  const missingBranch = /remote branch (\S+) not found/i.exec(stderr);
  if (missingBranch) {
    return new LumaError(
      `${cmd} failed: branch '${missingBranch[1]}' does not exist in the repository.`,
      'Check the branch name (registry add --branch <name>).',
    );
  }
  if (/repository .* not found|does not appear to be a git repository/i.test(stderr)) {
    return new LumaError(`${cmd} failed: repository not found.`, 'Check the registry URL.');
  }
  return new LumaError(`${cmd} failed: ${stderr || e.shortMessage || 'unknown error'}`);
}
