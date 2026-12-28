import { type Command, Option } from 'commander';
import { git } from '../gitx/git.js';
import type { ItemType } from '../item/schema.js';
import {
  findItem,
  type OpenedRegistry,
  openRegistry,
  parseItemSpec,
  type RegistryItem,
} from '../registry/index.js';
import { bold, dim, oneLine, print, shortSha, table, warn } from '../util/output.js';

interface BrowseOptions {
  registry?: string;
  json?: boolean;
  offline?: boolean;
}

const registryOption = () =>
  new Option('--registry <name>', 'registry to use (default: the default registry)');
const jsonOption = () => new Option('--json', 'print JSON');

export function registerBrowseCommands(program: Command): void {
  program
    .command('list')
    .description('List skills and agents in the registry')
    .addOption(new Option('--type <type>', 'only show one type').choices(['skill', 'agent']))
    .option('--tag <tag>', 'only show items with this tag')
    .addOption(registryOption())
    .addOption(jsonOption())
    .action(async (_opts, cmd: Command) => {
      const opts = cmd.optsWithGlobals<BrowseOptions & { type?: ItemType; tag?: string }>();
      const reg = await openRegistry(opts);
      const items = reg.items.filter(
        (i) => (!opts.type || i.type === opts.type) && (!opts.tag || i.tags.includes(opts.tag)),
      );
      printItems(reg, items, opts);
    });

  program
    .command('search <query...>')
    .description('Search names, descriptions and tags (every word must match)')
    .addOption(registryOption())
    .addOption(jsonOption())
    .action(async (words: string[], _opts, cmd: Command) => {
      const opts = cmd.optsWithGlobals<BrowseOptions>();
      const reg = await openRegistry(opts);
      printItems(reg, searchItems(reg.items, words), opts);
    });

  program
    .command('show <name>')
    .description('Show details for a skill or agent (name, skill/name or agent/name)')
    .addOption(registryOption())
    .addOption(jsonOption())
    .action(async (name: string, _opts, cmd: Command) => {
      const opts = cmd.optsWithGlobals<BrowseOptions>();
      const reg = await openRegistry(opts);
      const item = findItem(reg.items, parseItemSpec(name), reg.registry.name);
      const last = await lastChange(reg.cache.dir, item.path);

      if (opts.json) {
        print(JSON.stringify({ ...toJson(reg, item), lastChange: last ?? null }, null, 2));
        return;
      }
      print(`${bold(item.name)} ${dim(`(${item.type})`)}`);
      print(oneLine(item.description));
      print();
      table(
        [
          ['Registry', `${reg.registry.name} (${reg.registry.url})`],
          ['Path', item.path],
          ...(item.tags.length > 0 ? [['Tags', item.tags.join(', ')]] : []),
          ...(last
            ? [['Last change', `${last.commit} ${last.subject} (${last.author}, ${last.date})`]]
            : []),
          [
            'Files',
            item.files
              .map((f) => (item.type === 'skill' ? f.slice(item.path.length + 1) : f))
              .join(', '),
          ],
        ].map(([k, v]) => [`${k}:`, v!]),
      );
      print();
      print(dim(`Install with: luma pull ${name}`));
    });
}

/** Every word must appear in the name, description or tags. Name matches sort first. */
export function searchItems(items: RegistryItem[], words: string[]): RegistryItem[] {
  const terms = words.map((w) => w.toLowerCase()).filter(Boolean);
  return items
    .filter((i) => {
      const hay = `${i.name} ${i.description} ${i.tags.join(' ')}`.toLowerCase();
      return terms.every((t) => hay.includes(t));
    })
    .sort((a, b) => {
      const an = terms.some((t) => a.name.includes(t)) ? 0 : 1;
      const bn = terms.some((t) => b.name.includes(t)) ? 0 : 1;
      return an - bn || a.name.localeCompare(b.name);
    });
}

function printItems(reg: OpenedRegistry, items: RegistryItem[], opts: BrowseOptions): void {
  reportProblems(reg);
  if (opts.json) {
    print(
      JSON.stringify(
        items.map((i) => toJson(reg, i)),
        null,
        2,
      ),
    );
    return;
  }
  if (items.length === 0) {
    print('Nothing found.');
  } else {
    table(
      items.map((i) => [i.type, i.name, oneLine(i.description)]),
      ['TYPE', 'NAME', 'DESCRIPTION'],
    );
  }
  const source = `${reg.registry.name} @ ${shortSha(reg.cache.commit)}`;
  print(
    dim(
      `\n${items.length} of ${reg.items.length} items from ${source}${reg.cache.fetched ? '' : ' (offline, cached copy)'}`,
    ),
  );
}

export function reportProblems(reg: Pick<OpenedRegistry, 'problems'>): void {
  if (reg.problems.length === 0) return;
  const n = reg.problems.length;
  warn(`${n} invalid registry ${n === 1 ? 'entry was' : 'entries were'} skipped:`);
  for (const p of reg.problems) console.error(dim(`    ${p.path}: ${p.message}`));
}

function toJson(reg: OpenedRegistry, item: RegistryItem) {
  return {
    type: item.type,
    name: item.name,
    description: item.description,
    tags: item.tags,
    path: item.path,
    files: item.files,
    registry: reg.registry.name,
    commit: reg.cache.commit,
  };
}

async function lastChange(repoDir: string, itemPath: string) {
  const out = await git(['log', '-1', '--format=%h%x09%an%x09%ar%x09%s', '--', itemPath], {
    cwd: repoDir,
  });
  const [commit, author, date, subject] = out.trim().split('\t');
  return commit
    ? { commit, author: author ?? '', date: date ?? '', subject: subject ?? '' }
    : undefined;
}
