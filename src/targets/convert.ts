import { stringify as toToml } from 'smol-toml';
import YAML from 'yaml';
import { oneLine } from '../util/output.js';
import type { AgentFormat } from './table.js';

type Fields = Record<string, unknown>;

/**
 * Version of the conversion's output, stored in luma.lock with every converted agent.
 * Raise it whenever the same agent would come out differently; test/convert.test.ts checks.
 */
export const CONVERTER_VERSION = 1;

export interface AgentSource {
  /** The registry file, byte for byte. */
  raw: string;
  /** Parsed Claude-style frontmatter. */
  frontmatter: Fields;
  /** Text after the frontmatter: the agent's prompt. */
  body: string;
}

export type Conversion =
  | { ok: true; content: string; warnings: string[] }
  /** The agent's limits can't be kept for this tool, so it must not be installed there. */
  | { ok: false; reason: string; hint: string };

interface Format {
  label: string;
  /** Claude tool name → this tool's names. Tools that are missing have no equivalent. */
  tools?: Record<string, string[]>;
  /** Field that holds the limit. An override that sets it replaces the converted limit. */
  limitKey?: string;
  /** Builds the limit from mapped names. */
  limit?: (names: string[]) => unknown;
  /** This tool's name for Claude's `maxTurns`. */
  maxTurns?: string;
  /** Override field that stands in for Claude's `model`. */
  modelKey?: string;
  /** Fields every converted agent gets. */
  extra?: Fields;
  /** Something the user should know when an agent has limits. */
  limitNote?: string;
}

const READ_ONLY_TOOLS = ['Read', 'NotebookRead', 'Grep', 'Glob', 'LS', 'WebFetch', 'WebSearch'];

const FORMATS: Record<Exclude<AgentFormat, 'claude'>, Format> = {
  // Codex agents always inherit the session's sandbox and tools, so there is no limit to set.
  codex: { label: 'Codex', modelKey: 'model' },
  copilot: {
    label: 'Copilot',
    limitKey: 'tools',
    limit: (names) => names,
    modelKey: 'model',
    tools: {
      ...each(['Read', 'NotebookRead'], 'read'),
      ...each(['Grep', 'Glob', 'LS'], 'search'),
      ...each(['Edit', 'MultiEdit', 'Write', 'NotebookEdit'], 'edit'),
      ...each(['Bash'], 'execute'),
      ...each(['WebFetch', 'WebSearch'], 'web'),
      ...each(['Task', 'Agent'], 'agent'),
      ...each(['TodoWrite'], 'todo'),
    },
  },
  // Cursor has one switch, `readonly`, handled in convertAgent.
  cursor: { label: 'Cursor', limitKey: 'readonly', modelKey: 'model' },
  gemini: {
    label: 'Gemini CLI',
    limitKey: 'tools',
    limit: (names) => names,
    maxTurns: 'max_turns',
    modelKey: 'model',
    tools: {
      Read: ['read_file', 'read_many_files'],
      Grep: ['grep_search'],
      Glob: ['glob'],
      LS: ['list_directory'],
      Write: ['write_file'],
      ...each(['Edit', 'MultiEdit'], 'replace'),
      Bash: ['run_shell_command'],
      WebFetch: ['web_fetch'],
      WebSearch: ['google_web_search'],
      TodoWrite: ['write_todos'],
      Skill: ['activate_skill'],
    },
  },
  opencode: {
    label: 'OpenCode',
    limitKey: 'permissions',
    // The last matching rule wins, so deny everything first.
    limit: (names) => [
      { action: '*', resource: '*', effect: 'deny' },
      ...names.map((action) => ({ action, resource: '*', effect: 'allow' })),
    ],
    maxTurns: 'steps',
    modelKey: 'model',
    extra: { mode: 'subagent' },
    limitNote: 'its tool limits need OpenCode 2 or newer',
    tools: {
      ...each(['Read', 'NotebookRead'], 'read'),
      Grep: ['grep'],
      ...each(['Glob', 'LS'], 'glob'),
      ...each(['Edit', 'MultiEdit', 'Write', 'NotebookEdit'], 'edit'),
      Bash: ['shell'],
      WebFetch: ['webfetch'],
      WebSearch: ['websearch'],
      ...each(['Task', 'Agent'], 'subagent'),
      Skill: ['skill'],
    },
  },
  bob: {
    label: 'IBM Bob',
    limitKey: 'groups',
    limit: (names) => names,
    maxTurns: 'maxTurns',
    modelKey: 'modelTier',
    tools: {
      ...each(['Read', 'NotebookRead', 'Grep', 'Glob', 'LS'], 'read'),
      ...each(['Edit', 'MultiEdit', 'Write', 'NotebookEdit'], 'edit'),
      Bash: ['execute'],
      ...each(['Task', 'Agent'], 'subagent'),
      Skill: ['skill'],
      TodoWrite: ['todo'],
    },
  },
};

function each(from: string[], to: string): Record<string, string[]> {
  return Object.fromEntries(from.map((name) => [name, [to]]));
}

/**
 * Renders a registry agent for one tool. Fields with no equivalent are dropped with a warning,
 * but limits on what the agent may do are never dropped: if they can't be kept, conversion fails.
 */
export function convertAgent(
  source: AgentSource,
  format: AgentFormat,
  targetId: string,
): Conversion {
  const fm = source.frontmatter;
  const { allowAllTools, ...override } = overridesFor(fm, targetId);

  if (format === 'claude') {
    const content = Object.keys(override).length
      ? markdown({ ...fm, ...override }, source.body)
      : source.raw;
    return { ok: true, content, warnings: [] };
  }

  const spec = FORMATS[format];
  const warnings: string[] = [];
  const fields: Fields = {
    name: fm.name,
    description: oneLine(String(fm.description)),
    ...spec.extra,
  };

  const limitIsOverridden = spec.limitKey !== undefined && spec.limitKey in override;
  if (allowAllTools !== true && !limitIsOverridden) {
    const refuse = (reason: string): Conversion => ({
      ok: false,
      reason,
      hint: spec.limitKey
        ? `To install it there, set metadata.targets.${targetId}.${spec.limitKey} in the registry, or allowAllTools: true to accept no limits.`
        : `To install it there without limits, set metadata.targets.${targetId}.allowAllTools: true in the registry.`,
    });

    const limits = readLimits(fm);
    if (limits.unsupported) return refuse(limits.unsupported);
    if (limits.tools) {
      const tools = limits.tools;
      if (format === 'cursor') {
        const other = tools.filter((t) => !READ_ONLY_TOOLS.includes(t));
        if (tools.length === 0 || other.length > 0) {
          return refuse(`Cursor can only limit an agent to read-only, not to: ${list(tools)}`);
        }
        fields.readonly = true;
        warnings.push(
          'Cursor only has a read-only mode, so it may still use web, MCP and read-only shell tools',
        );
      } else if (!spec.tools || !spec.limit || !spec.limitKey) {
        return refuse(`${spec.label} can't limit an agent to certain tools (${list(tools)})`);
      } else {
        const names = [...new Set(tools.flatMap((t) => spec.tools![t] ?? []))];
        if (names.length === 0) {
          return refuse(`${spec.label} has no equivalent for its tools (${list(tools)})`);
        }
        // Leaving a tool out only narrows what the agent can do, so a warning is enough.
        const missing = tools.filter((t) => !spec.tools![t]);
        if (missing.length > 0) {
          warnings.push(`tools with no ${spec.label} equivalent were left out: ${list(missing)}`);
        }
        fields[spec.limitKey] = spec.limit(names);
        if (spec.limitNote) warnings.push(spec.limitNote);
      }
    }
  }

  const handled = new Set(['name', 'description', 'tools', 'disallowedTools', 'metadata']);
  if (spec.maxTurns && typeof fm.maxTurns === 'number') {
    fields[spec.maxTurns] = fm.maxTurns;
    handled.add('maxTurns');
  }
  if (fm.model === 'inherit' || (spec.modelKey && spec.modelKey in override)) handled.add('model');
  const dropped = Object.keys(fm).filter((k) => !handled.has(k) && !(k in override));
  if (dropped.length > 0) {
    warnings.push(`fields with no ${spec.label} equivalent were dropped: ${list(dropped)}`);
  }

  const content =
    format === 'codex'
      ? codexToml(fields, override, source.body)
      : markdown({ ...fields, ...override }, source.body);
  return { ok: true, content, warnings };
}

const list = (names: string[]): string => names.join(', ') || 'none';

function overridesFor(fm: Fields, targetId: string): Fields {
  const targets = (fm.metadata as { targets?: Record<string, Fields> } | undefined)?.targets;
  return targets && Object.hasOwn(targets, targetId) ? targets[targetId]! : {};
}

interface Limits {
  /** Tools the agent is limited to; undefined means no limit. */
  tools?: string[];
  /** A limit no other tool can express. */
  unsupported?: string;
}

/** permissionMode values that only skip prompts; dropping them makes an agent stricter. */
const LOOSE_MODES = ['default', 'acceptEdits', 'bypassPermissions', 'auto'];

function readLimits(fm: Fields): Limits {
  if (fm.hooks)
    return { unsupported: 'its hooks may block actions, and only Claude Code runs them' };
  if (fm.permissionMode !== undefined && !LOOSE_MODES.includes(String(fm.permissionMode))) {
    return {
      unsupported: `permissionMode '${String(fm.permissionMode)}' only works in Claude Code`,
    };
  }
  const denied = parseTools(fm.disallowedTools) ?? [];
  let tools = parseTools(fm.tools);
  if (tools?.includes('*')) tools = undefined;
  if (!tools) {
    return denied.length > 0
      ? { unsupported: `disallowedTools without a tools list can't be converted` }
      : {};
  }
  // In Claude Code, denying `Bash(git push *)` removes Bash altogether.
  const deniedNames = new Set(denied.map((t) => t.replace(/\(.*$/, '')));
  tools = tools.filter((t) => !deniedNames.has(t.replace(/\(.*$/, '')));
  const partial = tools.filter((t) => t.includes('('));
  if (partial.length > 0) {
    return { unsupported: `limits within a tool can't be converted: ${list(partial)}` };
  }
  return { tools };
}

/** Accepts Claude's two forms, `Read, Bash(git *)` and a YAML list. */
function parseTools(value: unknown): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  const parts = Array.isArray(value) ? value.map(String) : String(value).split(/,(?![^(]*\))/);
  return parts.map((t) => t.trim()).filter(Boolean);
}

/** Lists come out one item per line (IBM Bob ignores `[a, b]`) and long lines are not folded. */
function markdown(fields: Fields, body: string): string {
  return `---\n${YAML.stringify(fields, { lineWidth: 0 })}---\n\n${promptText(body)}`;
}

function codexToml(fields: Fields, override: Fields, body: string): string {
  const { developer_instructions: instructions = promptText(body), ...rest } = override;
  // A multi-line string keeps the prompt readable in diffs.
  const text = String(instructions)
    .replace(/\\/g, '\\\\')
    .replace(/"""/g, '\\"\\"\\"')
    .replace(/"$/, '\\"')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, (c) => {
      return `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`;
    });
  // Overrides may hold tables, which must come after every top-level key.
  const top = Object.fromEntries(
    Object.entries({ ...fields, ...rest }).filter(([, v]) => !isTable(v)),
  );
  const tables = Object.fromEntries(Object.entries(rest).filter(([, v]) => isTable(v)));
  const parts = [toToml(top).trimEnd(), `developer_instructions = """\n${text}"""`];
  if (Object.keys(tables).length > 0) parts.push('', toToml(tables).trimEnd());
  return `${parts.join('\n')}\n`;
}

const isTable = (v: unknown): boolean =>
  typeof v === 'object' &&
  v !== null &&
  !(v instanceof Date) &&
  (!Array.isArray(v) || v.some((x) => typeof x === 'object'));

const promptText = (body: string): string => `${body.replace(/\r\n/g, '\n').trim()}\n`;
