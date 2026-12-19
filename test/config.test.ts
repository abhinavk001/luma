import { describe, expect, it } from 'vitest';
import { type LumaConfig, resolveRegistry } from '../src/config/config.js';

const reg = (url: string) => ({ url, branch: 'main' });

describe('resolveRegistry', () => {
  it('fails with a hint when nothing is configured', () => {
    expect(() => resolveRegistry({ registries: {} })).toThrow(/No registry is configured/);
  });

  it('uses the only registry when there is no default', () => {
    const config: LumaConfig = { registries: { team: reg('u1') } };
    expect(resolveRegistry(config)).toEqual({ name: 'team', url: 'u1', branch: 'main' });
  });

  it('prefers an explicit name, then the default', () => {
    const config: LumaConfig = {
      defaultRegistry: 'b',
      registries: { a: reg('u1'), b: reg('u2') },
    };
    expect(resolveRegistry(config).name).toBe('b');
    expect(resolveRegistry(config, 'a').name).toBe('a');
  });

  it('asks the user to choose when several exist and none is the default', () => {
    const config: LumaConfig = { registries: { a: reg('u1'), b: reg('u2') } };
    expect(() => resolveRegistry(config)).toThrow(/none is the default/);
  });

  it('rejects an unknown name', () => {
    expect(() => resolveRegistry({ registries: { a: reg('u1') } }, 'zzz')).toThrow(
      /Unknown registry 'zzz'/,
    );
  });
});
