import path from 'node:path';
import { execa } from 'execa';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '..');
const cli = path.join(root, 'src/cli.ts');

function luma(...args: string[]) {
  return execa('npx', ['tsx', cli, ...args], { cwd: root, reject: false });
}

describe('luma CLI', () => {
  it('prints its version', async () => {
    const result = await luma('--version');
    expect(result.exitCode).toBe(0);
    expect(result.stdout.trim()).toBe('0.0.0');
  });

  it('lists the planned commands in help', async () => {
    const { stdout } = await luma('--help');
    for (const cmd of ['registry', 'list', 'pull', 'push', 'status', 'validate']) {
      expect(stdout).toContain(cmd);
    }
  });

  it('reports unimplemented commands with exit code 2', async () => {
    const result = await luma('pull', 'pdf-extract');
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("'pull' is not implemented yet");
    expect(result.stderr).toContain('Phase 1');
  });
});
