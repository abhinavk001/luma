import { ITEM_TYPES, type ItemType } from '../item/schema.js';
import { LumaError } from '../util/errors.js';
import type { RegistryItem } from './scan.js';

export interface ItemSpec {
  type?: ItemType;
  name: string;
  ref?: string;
}

/** Tag, branch or commit. Checked because it can come from a cloned project's luma.yaml. */
const REF = /^[A-Za-z0-9_][\w./+-]*$/;

/** Parses `[skill/|agent/]name[@ref]`. */
export function parseItemSpec(spec: string): ItemSpec {
  let rest = spec.trim();
  let ref: string | undefined;
  const at = rest.indexOf('@');
  if (at !== -1) {
    ref = rest.slice(at + 1);
    rest = rest.slice(0, at);
    if (!ref) throw new LumaError(`'${spec}' has an empty version after '@'.`);
    if (!REF.test(ref) || ref.includes('..')) {
      throw new LumaError(`'${ref}' is not a valid version.`, 'Use a tag, branch or commit.');
    }
  }

  let type: ItemType | undefined;
  const slash = rest.indexOf('/');
  if (slash !== -1) {
    const prefix = rest.slice(0, slash);
    if (!(ITEM_TYPES as readonly string[]).includes(prefix)) {
      throw new LumaError(
        `'${spec}' is not a valid item name.`,
        'Use name, skill/name or agent/name.',
      );
    }
    type = prefix as ItemType;
    rest = rest.slice(slash + 1);
  }
  if (!rest) throw new LumaError(`'${spec}' is not a valid item name.`);
  return { name: rest, ...(type && { type }), ...(ref && { ref }) };
}

/** Finds one item by spec, or explains why not (ambiguous, or not found with suggestions). */
export function findItem(
  items: RegistryItem[],
  spec: ItemSpec,
  registryName: string,
): RegistryItem {
  const matches = items.filter((i) => i.name === spec.name && (!spec.type || i.type === spec.type));
  if (matches.length === 1) return matches[0]!;
  if (matches.length > 1) {
    throw new LumaError(
      `'${spec.name}' is both a skill and an agent.`,
      `Say which one: skill/${spec.name} or agent/${spec.name}`,
    );
  }

  const what = spec.type ?? 'skill or agent';
  const suggestions = suggest(
    items.filter((i) => !spec.type || i.type === spec.type).map((i) => i.name),
    spec.name,
  );
  throw new LumaError(
    `No ${what} named '${spec.name}' in registry '${registryName}'.`,
    suggestions.length > 0
      ? `Did you mean: ${suggestions.join(', ')}?`
      : 'Run `luma list` to see what is available.',
  );
}

function suggest(names: string[], wanted: string): string[] {
  const unique = [...new Set(names)];
  return unique
    .map((n) => ({ n, d: n.includes(wanted) || wanted.includes(n) ? 0 : distance(n, wanted) }))
    .filter(({ d }) => d <= Math.max(2, Math.floor(wanted.length / 3)))
    .sort((a, b) => a.d - b.d || a.n.localeCompare(b.n))
    .slice(0, 3)
    .map(({ n }) => n);
}

/** Levenshtein distance. */
function distance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(
        prev[j]! + 1,
        cur[j - 1]! + 1,
        prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    prev = cur;
  }
  return prev[b.length]!;
}
