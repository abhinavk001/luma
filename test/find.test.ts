import { describe, expect, it } from 'vitest';
import { findItem, parseItemSpec } from '../src/registry/find.js';
import type { RegistryItem } from '../src/registry/scan.js';
import { LumaError } from '../src/util/errors.js';

const item = (type: 'skill' | 'agent', name: string): RegistryItem => ({
  type,
  name,
  description: '',
  tags: [],
  path: type === 'skill' ? `skills/${name}` : `agents/${name}.md`,
  files: [],
  frontmatter: {},
});

const items = [
  item('skill', 'pdf-extract'),
  item('skill', 'reviewer'),
  item('agent', 'reviewer'),
  item('agent', 'test-runner'),
];

describe('parseItemSpec', () => {
  it.each([
    ['pdf-extract', { name: 'pdf-extract' }],
    ['skill/reviewer', { type: 'skill', name: 'reviewer' }],
    ['agent/reviewer@v1.2.0', { type: 'agent', name: 'reviewer', ref: 'v1.2.0' }],
    ['pdf-extract@main', { name: 'pdf-extract', ref: 'main' }],
  ])('parses %j', (spec, expected) => {
    expect(parseItemSpec(spec)).toEqual(expected);
  });

  it.each(['', 'tool/x', 'skill/', 'x@'])('rejects %j', (spec) => {
    expect(() => parseItemSpec(spec)).toThrow(LumaError);
  });
});

describe('findItem', () => {
  it('finds by name', () => {
    expect(findItem(items, { name: 'pdf-extract' }, 'team').type).toBe('skill');
  });

  it('needs a type when a skill and an agent share a name', () => {
    expect(() => findItem(items, { name: 'reviewer' }, 'team')).toThrow(
      /both a skill and an agent/,
    );
    expect(findItem(items, { type: 'agent', name: 'reviewer' }, 'team').type).toBe('agent');
  });

  it('suggests close names when nothing matches', () => {
    try {
      findItem(items, { name: 'pdf-extrct' }, 'team');
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(LumaError);
      expect((err as LumaError).message).toContain("'pdf-extrct' in registry 'team'");
      expect((err as LumaError).hint).toBe('Did you mean: pdf-extract?');
    }
  });

  it('points to luma list when nothing is close', () => {
    try {
      findItem(items, { name: 'completely-different' }, 'team');
      expect.unreachable();
    } catch (err) {
      expect((err as LumaError).hint).toContain('luma list');
    }
  });
});
