import { z } from 'zod';

/** kebab-case: lowercase letters and digits separated by single hyphens. */
export const itemName = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'must be kebab-case (e.g. pdf-extract)');

/** Optional luma metadata, shared by skills and agents. Unknown keys are kept. */
const metadata = z
  .looseObject({
    version: z.string().optional(),
    tags: z.array(z.string()).optional(),
    owner: z.string().optional(),
    /** Per-tool values for converted agents, e.g. `targets: { bob: { modelTier: fast } }`. */
    targets: z.record(z.string(), z.looseObject({})).optional(),
  })
  .optional();

export const skillFrontmatter = z.looseObject({
  name: itemName,
  description: z.string().min(1).max(1024),
  metadata,
});

export const agentFrontmatter = z.looseObject({
  name: itemName,
  description: z.string().min(1),
  tools: z.union([z.string(), z.array(z.string())]).optional(),
  model: z.string().optional(),
  metadata,
});

export type SkillFrontmatter = z.infer<typeof skillFrontmatter>;
export type AgentFrontmatter = z.infer<typeof agentFrontmatter>;
export type ItemType = 'skill' | 'agent';
export const ITEM_TYPES: readonly ItemType[] = ['skill', 'agent'];
