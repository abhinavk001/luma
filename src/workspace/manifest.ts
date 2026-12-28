import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import YAML from 'yaml';
import { z } from 'zod';
import { itemName, type ItemType } from '../item/schema.js';
import { parseItemSpec } from '../registry/find.js';
import { LumaError } from '../util/errors.js';
import { isSafeRelative } from './paths.js';

const entrySchema = z.union([
  z.string(),
  z.strictObject({
    name: z.string(),
    to: z
      .string()
      .transform((s) => s.replace(/^\.\//, '').replace(/\/+$/, '') || '.')
      .refine(
        (s) => s === '.' || isSafeRelative(s),
        'must be a path inside the project, with / separators',
      )
      .optional(),
    targets: z.array(z.string()).min(1).optional(),
    registry: z.string().optional(),
  }),
]);

const manifestSchema = z.looseObject({
  registry: z.string().nullish(),
  targets: z.array(z.string()).nullish(),
  commitFiles: z.boolean().nullish(),
  skills: z.array(entrySchema).nullish(),
  agents: z.array(entrySchema).nullish(),
});

/** One item listed in luma.yaml. */
export interface ManifestItem {
  type: ItemType;
  name: string;
  /** Pinned tag, branch or commit. */
  ref?: string;
  /** Folder to install into, relative to the project. */
  to?: string;
  /** Set when they differ from the project's. */
  targets?: string[];
  registry?: string;
}

const KEYS = { skill: 'skills', agent: 'agents' } as const;

/** luma.yaml. Edits keep the user's comments and order. */
export class Manifest {
  private constructor(
    readonly file: string,
    private readonly doc: YAML.Document,
    private saved: string | undefined,
    readonly data: z.infer<typeof manifestSchema>,
    readonly items: ManifestItem[],
  ) {}

  static parse(file: string, text: string, isNew = false): Manifest {
    const doc = YAML.parseDocument(text);
    if (doc.errors.length > 0) {
      throw new LumaError(`Could not parse luma.yaml: ${doc.errors[0]!.message}`);
    }
    const parsed = manifestSchema.safeParse(doc.toJS() ?? {});
    if (!parsed.success) {
      throw new LumaError(`Invalid luma.yaml:\n${z.prettifyError(parsed.error)}`);
    }
    const items = [
      ...(parsed.data.skills ?? []).map((e) => toItem('skill', e)),
      ...(parsed.data.agents ?? []).map((e) => toItem('agent', e)),
    ];
    const seen = new Set<string>();
    for (const i of items) {
      const key = `${i.type}/${i.name}`;
      if (seen.has(key)) throw new LumaError(`Invalid luma.yaml: ${key} is listed twice.`);
      seen.add(key);
    }
    return new Manifest(file, doc, isNew ? undefined : text, parsed.data, items);
  }

  /** An empty manifest, not saved yet. */
  static create(root: string): Manifest {
    const text = '# Agent skills and subagents this project uses, managed with luma.\n{}\n';
    const manifest = Manifest.parse(path.join(root, 'luma.yaml'), text, true);
    (manifest.doc.contents as YAML.YAMLMap).flow = false;
    return manifest;
  }

  find(type: ItemType, name: string): ManifestItem | undefined {
    return this.items.find((i) => i.type === type && i.name === name);
  }

  set(key: 'registry' | 'targets' | 'commitFiles', value: string | string[] | boolean): void {
    const node = this.doc.createNode(value);
    if (YAML.isSeq(node)) node.flow = true;
    this.doc.set(key, node);
    Object.assign(this.data, { [key]: value });
  }

  /** Adds an item, or changes its settings. */
  upsert(item: ManifestItem): void {
    const at = this.items.findIndex((i) => i.type === item.type && i.name === item.name);
    if (at !== -1 && JSON.stringify(sorted(this.items[at]!)) === JSON.stringify(sorted(item)))
      return;

    const name = item.ref ? `${item.name}@${item.ref}` : item.name;
    const extra = { to: item.to, targets: item.targets, registry: item.registry };
    const plain = !Object.values(extra).some(Boolean);
    const node = this.doc.createNode(plain ? name : JSON.parse(JSON.stringify({ name, ...extra })));
    if (YAML.isMap(node)) {
      const targets = node.get('targets', true);
      if (YAML.isSeq(targets)) targets.flow = true;
    }

    const seq = this.sequence(item.type);
    const index = at === -1 ? -1 : this.indexIn(item.type, item.name);
    if (index === -1) {
      seq.add(node);
      this.items.push(item);
      return;
    }
    const old = seq.items[index] as YAML.Node;
    // A comment at the end of the line stays on the line with the name.
    const holder = YAML.isMap(node) ? (node.get('name', true) as YAML.Scalar) : node;
    const oldHolder = YAML.isMap(old) ? (old.get('name', true) as YAML.Scalar) : old;
    holder.comment = oldHolder.comment;
    node.commentBefore = old.commentBefore;
    node.spaceBefore = old.spaceBefore;
    seq.items[index] = node;
    this.items[at] = item;
  }

  remove(type: ItemType, name: string): void {
    const index = this.indexIn(type, name);
    if (index === -1) return;
    this.sequence(type).items.splice(index, 1);
    this.items.splice(
      this.items.findIndex((i) => i.type === type && i.name === name),
      1,
    );
  }

  async save(): Promise<void> {
    const text = this.doc.toString({ lineWidth: 0, flowCollectionPadding: false });
    // Reading and writing back can change spacing; only do it when something else changed too.
    if (this.saved !== undefined && sameData(this.saved, text)) return;
    await writeFile(this.file, text);
    this.saved = text;
  }

  private sequence(type: ItemType): YAML.YAMLSeq {
    const key = KEYS[type];
    const found = this.doc.get(key);
    if (YAML.isSeq(found)) return found;
    const seq = new YAML.YAMLSeq();
    this.doc.set(key, seq);
    return seq;
  }

  private indexIn(type: ItemType, name: string): number {
    return this.sequence(type).items.findIndex((node) => {
      const value: unknown = YAML.isNode(node) ? node.toJS(this.doc) : node;
      const spec = typeof value === 'string' ? value : (value as { name: string }).name;
      return parseItemSpec(spec).name === name;
    });
  }
}

const sorted = (o: object) =>
  Object.entries(o)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : 1));

const sameData = (a: string, b: string): boolean =>
  JSON.stringify(YAML.parse(a)) === JSON.stringify(YAML.parse(b));

function toItem(type: ItemType, entry: z.infer<typeof entrySchema>): ManifestItem {
  const { name: text, ...rest } = typeof entry === 'string' ? { name: entry } : entry;
  const spec = parseItemSpec(text);
  // Names become folder names, so they must not contain anything else.
  if ((spec.type && spec.type !== type) || !itemName.safeParse(spec.name).success) {
    throw new LumaError(`Invalid luma.yaml: '${text}' is not a valid ${type} name.`);
  }
  return { type, name: spec.name, ...(spec.ref && { ref: spec.ref }), ...rest };
}

/** Loads luma.yaml from the workspace, or undefined if there is none. */
export async function loadManifest(root: string): Promise<Manifest | undefined> {
  const file = path.join(root, 'luma.yaml');
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
  return Manifest.parse(file, text);
}
