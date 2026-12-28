import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSandbox, type Sandbox } from './helpers/cli.js';

describe('luma CLI basics', () => {
  let sb: Sandbox;
  beforeAll(async () => {
    sb = await createSandbox();
  });
  afterAll(async () => {
    await sb.cleanup();
  });

  it('prints its version', async () => {
    const result = await sb.run('--version');
    expect(result.exitCode).toBe(0);
    expect(result.stdout.trim()).toBe('0.0.0');
  });

  it('lists the planned commands in help', async () => {
    const { stdout } = await sb.run('--help');
    for (const cmd of ['registry', 'list', 'search', 'show', 'pull', 'push', 'status', 'doctor']) {
      expect(stdout).toContain(cmd);
    }
  });

  it('reports unimplemented commands with exit code 2', async () => {
    const result = await sb.run('validate');
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("'validate' is not implemented yet");
    expect(result.stderr).toContain('Phase 3');
  });

  it('explains what to do when no registry is configured', async () => {
    const result = await sb.run('list');
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('No registry is configured');
    expect(result.stderr).toContain('luma registry add');
  });
});
