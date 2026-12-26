import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import type { ItemType } from '../item/schema.js';
import { LumaError } from '../util/errors.js';

export const AGENT_FORMATS = [
  'claude',
  'codex',
  'copilot',
  'cursor',
  'gemini',
  'opencode',
  'bob',
] as const;
export type AgentFormat = (typeof AGENT_FORMATS)[number];

/** An agent tool luma can install for. Folders are parents: items go in `<folder>/<name>`. */
export interface Target {
  id: string;
  /** Project folders, relative to the workspace. */
  skills?: string;
  agents?: string;
  /** User-level folders, used with --global. Relative paths start at the home directory. */
  globalSkills?: string;
  globalAgents?: string;
  agentFormat: AgentFormat;
  /** Project paths whose presence means the project uses this tool. */
  detect: string[];
}

/** Folders and formats checked against each vendor's docs in December 2026 (see PLAN.md §4). */
const BUILT_IN: Record<AgentFormat, Omit<Target, 'id' | 'agentFormat'>> = {
  claude: {
    skills: '.claude/skills',
    agents: '.claude/agents',
    globalSkills: '.claude/skills',
    globalAgents: '.claude/agents',
    detect: ['.claude'],
  },
  codex: {
    skills: '.agents/skills',
    agents: '.codex/agents',
    globalSkills: '.agents/skills',
    globalAgents: '.codex/agents',
    detect: ['.codex'],
  },
  copilot: {
    skills: '.github/skills',
    agents: '.github/agents',
    globalSkills: '.copilot/skills',
    globalAgents: '.copilot/agents',
    // Not `.github` alone: nearly every GitHub project has that.
    detect: ['.github/skills', '.github/agents', '.github/copilot-instructions.md'],
  },
  cursor: {
    skills: '.cursor/skills',
    agents: '.cursor/agents',
    globalSkills: '.cursor/skills',
    globalAgents: '.cursor/agents',
    detect: ['.cursor'],
  },
  gemini: {
    skills: '.gemini/skills',
    agents: '.gemini/agents',
    globalSkills: '.gemini/skills',
    globalAgents: '.gemini/agents',
    detect: ['.gemini'],
  },
  opencode: {
    skills: '.opencode/skills',
    agents: '.opencode/agents',
    globalSkills: '.config/opencode/skills',
    globalAgents: '.config/opencode/agents',
    detect: ['.opencode'],
  },
  bob: {
    skills: '.bob/skills',
    agents: '.bob/agents',
    globalSkills: '.bob/skills',
    globalAgents: '.bob/agents',
    detect: ['.bob'],
  },
};

/** `targets.<id>` in config.yaml: changes a built-in target, or adds a new one. */
export const targetOverride = z.strictObject({
  skills: z.string().min(1).optional(),
  agents: z.string().min(1).optional(),
  globalSkills: z.string().min(1).optional(),
  globalAgents: z.string().min(1).optional(),
  agentFormat: z.enum(AGENT_FORMATS).optional(),
});
export type TargetOverride = z.infer<typeof targetOverride>;

/** Built-in targets with the user's overrides and additions applied. */
export function allTargets(overrides: Record<string, TargetOverride> = {}): Map<string, Target> {
  const targets = new Map<string, Target>();
  for (const id of AGENT_FORMATS) targets.set(id, { id, agentFormat: id, ...BUILT_IN[id] });
  for (const [id, override] of Object.entries(overrides)) {
    const base = targets.get(id) ?? { id, agentFormat: 'claude' as const, detect: [] };
    targets.set(id, { ...base, ...override });
  }
  return targets;
}

const AGENT_SUFFIX: Partial<Record<AgentFormat, string>> = {
  codex: '.toml',
  copilot: '.agent.md',
};

export interface InstallLocation {
  /** Parent directory to use instead of the target's own folder. */
  to?: string;
  /** Install into the user-level folders instead of the workspace. */
  global?: boolean;
  /** Workspace root; defaults to the current directory. */
  cwd?: string;
}

/**
 * Where an item goes for a target, or undefined if the target has no folder for that type.
 * With `to`, an agent path ending in .md or .toml is the file itself.
 */
export function destinationFor(
  item: { type: ItemType; name: string },
  target: Target,
  location: InstallLocation = {},
): string | undefined {
  const cwd = location.cwd ?? process.cwd();
  const leaf =
    item.type === 'skill' ? item.name : `${item.name}${AGENT_SUFFIX[target.agentFormat] ?? '.md'}`;

  if (location.to) {
    const to = path.resolve(cwd, location.to);
    if (item.type === 'agent' && /\.(md|toml)$/i.test(to)) return to;
    return path.join(to, leaf);
  }
  const folder = location.global
    ? item.type === 'skill'
      ? target.globalSkills
      : target.globalAgents
    : item.type === 'skill'
      ? target.skills
      : target.agents;
  if (!folder) return undefined;
  const expanded = folder.replace(/^~(?=$|[/\\])/, () => os.homedir());
  return path.join(path.resolve(location.global ? os.homedir() : cwd, expanded), leaf);
}

/** Looks up target ids, dropping duplicates. */
export function getTargets(ids: string[], targets: Map<string, Target>, source: string): Target[] {
  return [...new Set(ids)].map((id) => {
    const target = targets.get(id);
    if (!target) {
      throw new LumaError(
        `Unknown target '${id}' in ${source}.`,
        `Available: ${[...targets.keys()].join(', ')}`,
      );
    }
    return target;
  });
}
