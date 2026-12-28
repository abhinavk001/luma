import matter from 'gray-matter';
import { parse as parseToml } from 'smol-toml';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { agentFrontmatter } from '../src/item/schema.js';
import {
  AGENT_FORMATS,
  type AgentFormat,
  convertAgent,
  CONVERTER_VERSION,
} from '../src/targets/index.js';

const OTHERS = AGENT_FORMATS.filter((f) => f !== 'claude');

function convert(format: AgentFormat, yaml: string, body = 'Do the work.\n') {
  const raw = `---\nname: helper\ndescription: Helps.\n${yaml}\n---\n\n${body}`;
  const file = matter(raw, {});
  const frontmatter = agentFrontmatter.parse(file.data);
  return { raw, result: convertAgent({ raw, frontmatter, body: file.content }, format, format) };
}

/** Converts and parses the result, failing the test if it was refused. */
function ok(format: AgentFormat, yaml: string, body?: string) {
  const { result } = convert(format, yaml, body);
  if (!result.ok) throw new Error(result.reason);
  const data = format === 'codex' ? parseToml(result.content) : matter(result.content, {}).data;
  return { ...result, data: data as Record<string, unknown> };
}

describe('convertAgent', () => {
  it('copies the file unchanged for Claude Code', () => {
    const { raw, result } = convert('claude', 'tools: Read, Bash(git *)\nhooks: {}');
    expect(result).toEqual({ ok: true, content: raw, warnings: [] });
  });

  it.each([
    ['copilot', { tools: ['read', 'search'] }],
    ['cursor', { readonly: true }],
    ['gemini', { tools: ['read_file', 'read_many_files', 'grep_search'] }],
    [
      'opencode',
      {
        mode: 'subagent',
        permissions: [
          { action: '*', resource: '*', effect: 'deny' },
          { action: 'read', resource: '*', effect: 'allow' },
          { action: 'grep', resource: '*', effect: 'allow' },
        ],
      },
    ],
    ['bob', { groups: ['read'] }],
  ] as const)('keeps a read-only agent read-only for %s', (format, limits) => {
    for (const tools of ['tools: Read, Grep', 'tools: [Read, Grep]']) {
      expect(ok(format, tools).data).toEqual({
        name: 'helper',
        description: 'Helps.',
        ...limits,
      });
    }
  });

  it('sets no limits for an agent that has none', () => {
    for (const format of OTHERS) {
      const { data, warnings } = ok(format, 'model: inherit');
      for (const key of ['tools', 'permissions', 'groups', 'readonly']) {
        expect(data).not.toHaveProperty(key);
      }
      expect(warnings).toEqual([]);
    }
  });

  describe('never widens access', () => {
    it.each([
      ['a limit within a tool', 'tools: Read, Bash(git log *, git diff *)'],
      ['disallowedTools on its own', 'disallowedTools: Write, Edit'],
      ['plan mode', 'permissionMode: plan'],
      ['hooks', 'hooks: { PreToolUse: [] }'],
      ['an empty tools list', 'tools: []'],
      ['only unknown tools', 'tools: mcp__github__search'],
    ])('refuses %s for every other tool', (_name, yaml) => {
      for (const format of OTHERS) expect(convert(format, yaml).result.ok, format).toBe(false);
    });

    it('refuses limits Codex and Cursor cannot express', () => {
      expect(convert('codex', 'tools: Read').result.ok).toBe(false);
      expect(convert('cursor', 'tools: Read, Bash').result.ok).toBe(false);
    });

    it('removes a denied tool from the list', () => {
      const { data } = ok('bob', 'tools: Read, Bash\ndisallowedTools: Bash(git push *)');
      expect(data.groups).toEqual(['read']);
    });
  });

  it('warns about tools and fields that have no equivalent', () => {
    const { data, warnings } = ok('bob', 'tools: Read, WebFetch\nmodel: sonnet\ncolor: red');
    expect(data).not.toHaveProperty('model');
    expect(warnings.join('\n')).toContain('left out: WebFetch');
    expect(warnings.join('\n')).toContain('dropped: model, color');
  });

  it('translates maxTurns', () => {
    expect(ok('gemini', 'maxTurns: 5').data.max_turns).toBe(5);
    expect(ok('opencode', 'maxTurns: 5').data.steps).toBe(5);
    expect(ok('bob', 'maxTurns: 5').data.maxTurns).toBe(5);
  });

  it('lets metadata.targets override converted values', () => {
    const { data, warnings } = ok(
      'bob',
      'tools: Bash(git *)\nmodel: haiku\nmetadata: { targets: { bob: { groups: [read, execute], modelTier: fast } } }',
    );
    expect(data).toMatchObject({ groups: ['read', 'execute'], modelTier: 'fast' });
    expect(warnings).toEqual([]);
  });

  it('accepts no limits only when the registry says so for that tool', () => {
    const yaml = 'tools: Read\nmetadata: { targets: { codex: { allowAllTools: true } } }';
    expect(ok('codex', yaml).content).not.toContain('allowAllTools');
    expect(convert('cursor', yaml.replace('Read', 'Bash')).result.ok).toBe(false);
  });

  it('writes lists one item per line, which IBM Bob needs, and does not fold text', () => {
    const { content } = ok('bob', `tools: Read, Bash`);
    expect(content).toContain('groups:\n  - read\n  - execute\n');
    const long = 'word '.repeat(60).trim();
    const raw = { raw: '', frontmatter: { name: 'x', description: long }, body: 'b' };
    const result = convertAgent(raw, 'bob', 'bob');
    expect(result.ok && result.content).toContain(`description: ${long}\n`);
  });

  it('writes TOML that Codex reads back exactly', () => {
    const body = 'Path C:\\temp, """quoted""", tab\there\n\nSay "hi"\n';
    const { data, content } = ok(
      'codex',
      'metadata: { targets: { codex: { model: gpt-x, features: { shell_tool: false } } } }',
      body,
    );
    expect(data).toEqual({
      name: 'helper',
      description: 'Helps.',
      developer_instructions: body,
      model: 'gpt-x',
      features: { shell_tool: false },
    });
    expect(content).toContain('developer_instructions = """\nPath');
  });
});

it('has a new CONVERTER_VERSION whenever its output changes', () => {
  const yaml = 'tools: Read, Grep\nmodel: inherit\nmaxTurns: 5';
  const hash = createHash('sha256');
  for (const format of AGENT_FORMATS) {
    const extra =
      format === 'codex' ? '\nmetadata: { targets: { codex: { allowAllTools: true } } }' : '';
    const { result } = convert(format, yaml + extra);
    hash.update(result.ok ? result.content : 'refused');
  }
  // If this fails, luma now writes different files from the same registry commit. If that is
  // intended, raise CONVERTER_VERSION in src/targets/convert.ts and update both values here.
  expect([CONVERTER_VERSION, hash.digest('hex').slice(0, 16)]).toEqual([1, 'fd18db86aed296f0']);
});
