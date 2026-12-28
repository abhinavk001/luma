import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { NamedRegistry } from '../config/config.js';
import { git } from '../gitx/git.js';
import type { ItemType } from '../item/schema.js';
import { LumaError } from '../util/errors.js';
import { shortSha } from '../util/output.js';
import { type CacheState, syncCache } from './cache.js';
import { findItem, type ItemSpec } from './find.js';
import { type RegistryItem, scanRegistry, type ScanResult } from './scan.js';

export interface SourceFile {
  data: Buffer;
  executable: boolean;
}

/** An item at one commit, read into memory so later cache updates can't change it. */
export interface ItemSource {
  item: RegistryItem;
  commit: string;
  /** Paths relative to the skill's folder; an agent's file is under its file name. */
  files: Map<string, SourceFile>;
}

export async function loadSource(
  item: RegistryItem,
  root: string,
  commit: string,
): Promise<ItemSource> {
  const files = new Map<string, SourceFile>();
  for (const file of item.files) {
    const abs = path.join(root, file);
    const rel =
      item.type === 'skill' ? file.slice(item.path.length + 1) : path.posix.basename(file);
    const executable = ((await stat(abs)).mode & 0o111) !== 0;
    files.set(rel, { data: await readFile(abs), executable });
  }
  return { item, commit, files };
}

/** One registry during one command: fetches at most once, and reads items at any commit. */
export class RegistrySession {
  private cache?: CacheState;
  private scan?: Promise<ScanResult>;
  private refs = new Map<string, Promise<string>>();

  constructor(
    readonly registry: NamedRegistry,
    private readonly offline: boolean,
  ) {}

  /** The newest commit of the registry's branch, with everything in it. */
  async latest(): Promise<ScanResult & { cache: CacheState }> {
    if (!this.cache || (!this.cache.fetched && !this.offline)) {
      this.cache = await syncCache(this.registry, { offline: this.offline });
      this.scan = undefined;
    }
    return { ...(await this.scanCache(this.cache)), cache: this.cache };
  }

  /** The scan already made in this command, if any: for reporting problems without a fetch. */
  async scanned(): Promise<ScanResult> {
    return (await this.scan) ?? { items: [], problems: [] };
  }

  /** Finds an item in the newest commit, or at `spec.ref`. */
  async find(spec: ItemSpec): Promise<ItemSource> {
    if (spec.ref) return this.at(await this.resolveRef(spec.ref), spec, spec.ref);
    const { items, cache } = await this.latest();
    return loadSource(findItem(items, spec, this.registry.name), cache.dir, cache.commit);
  }

  /** The commit an item would be updated to. */
  async target(ref?: string): Promise<string> {
    return ref ? this.resolveRef(ref) : (await this.latest()).cache.commit;
  }

  /** Reads an item at a commit, without the network if the cache already has it. */
  async at(commit: string, spec: ItemSpec, label = shortSha(commit)): Promise<ItemSource> {
    const cache = await this.withCommit(commit);
    if (commit === cache.commit) {
      const { items } = await this.scanCache(cache);
      return loadSource(findItem(items, spec, this.registry.name), cache.dir, commit);
    }

    const candidates: [ItemType, string][] = [
      ['skill', `skills/${spec.name}`],
      ['agent', `agents/${spec.name}.md`],
    ];
    const wanted = candidates.filter(([t]) => !spec.type || t === spec.type).map(([, p]) => p);
    const listed = await this.git(['ls-tree', '--name-only', commit, '--', ...wanted]);
    const paths = listed.split('\n').filter(Boolean);
    if (paths.length === 0) {
      throw new LumaError(
        `No ${spec.type ?? 'skill or agent'} named '${spec.name}' in registry '${this.registry.name}' at ${label}.`,
      );
    }

    const tmp = await mkdtemp(path.join(os.tmpdir(), 'luma-snapshot-'));
    try {
      const out = path.join(tmp, 'files');
      await mkdir(out);
      // A separate index and work tree, so the cache's own checkout is not touched.
      const gitDir = path.join(cache.dir, '.git');
      try {
        await git(
          [`--git-dir=${gitDir}`, `--work-tree=${out}`, 'checkout', commit, '--', ...paths],
          {
            cwd: out,
            env: { ...this.env(), GIT_INDEX_FILE: path.join(tmp, 'index') },
          },
        );
      } catch (err) {
        if (!this.offline) throw err;
        throw new LumaError(
          `'${spec.name}' at ${label} has not been downloaded yet.`,
          'Run once without --offline.',
        );
      }
      const { items, problems } = await scanRegistry(out);
      if (items.length === 0 && problems.length > 0) {
        const why = problems.map((p) => `${p.path}: ${p.message}`).join('\n');
        throw new LumaError(`'${spec.name}' is not valid at ${label}:\n${why}`);
      }
      return await loadSource(findItem(items, spec, this.registry.name), out, commit);
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  }

  /** Git's id for an item's content at a commit: equal ids mean equal files. */
  async contentId(commit: string, itemPath: string): Promise<string | undefined> {
    try {
      return (await this.git(['rev-parse', '--verify', '--quiet', `${commit}:${itemPath}`])).trim();
    } catch {
      return undefined;
    }
  }

  private resolveRef(ref: string): Promise<string> {
    let found = this.refs.get(ref);
    if (!found) this.refs.set(ref, (found = this.lookUpRef(ref)));
    return found;
  }

  /** Tags win over branches, then commits. Found refs are kept in the cache for --offline. */
  private async lookUpRef(ref: string): Promise<string> {
    await this.ensureCache();
    const isFullSha = /^[0-9a-f]{40}$/.test(ref);
    if (isFullSha) {
      await this.withCommit(ref);
      return ref;
    }
    if (!this.offline) {
      const out = await this.git(['ls-remote', 'origin', `refs/tags/${ref}`, `refs/heads/${ref}`]);
      const remote = out.split('\n').map((l) => l.split('\t')[1]);
      for (const kind of ['tags', 'heads']) {
        if (!remote.includes(`refs/${kind}/${ref}`)) continue;
        await this.git([
          'fetch',
          '--quiet',
          'origin',
          `+refs/${kind}/${ref}:refs/luma/${kind}/${ref}`,
        ]);
        return (await this.commitOf(`refs/luma/${kind}/${ref}`))!;
      }
      if (/^[0-9a-f]{7,39}$/.test(ref)) await this.latest();
    } else {
      for (const kind of ['tags', 'heads']) {
        const local = await this.commitOf(`refs/luma/${kind}/${ref}`);
        if (local) return local;
      }
      const branch = await this.commitOf(`refs/remotes/origin/${ref}`);
      if (branch) return branch;
    }
    const commit = /^[0-9a-f]{7,39}$/.test(ref) ? await this.commitOf(ref) : undefined;
    if (commit) return commit;
    throw new LumaError(
      `No tag, branch or commit '${ref}' in registry '${this.registry.name}'.`,
      this.offline
        ? 'It may not be downloaded yet. Run once without --offline.'
        : 'For a commit on another branch, use its full 40-character id.',
    );
  }

  /** Makes sure the cache has a commit, fetching only when it is missing. */
  private async withCommit(commit: string): Promise<CacheState> {
    let cache = await this.ensureCache();
    if (await this.commitOf(commit)) return cache;
    if (!this.offline) {
      cache = (await this.latest()).cache;
      if (await this.commitOf(commit)) return cache;
      await this.git(['fetch', '--quiet', 'origin', commit]).catch(() => undefined);
      if (await this.commitOf(commit)) return cache;
    }
    throw new LumaError(
      `Commit ${shortSha(commit)} is not in ${this.offline ? 'the cached copy of ' : ''}registry '${this.registry.name}'.`,
      this.offline
        ? 'Run once without --offline.'
        : "The registry's history may have been rewritten. `luma update <name>` moves to the latest version.",
    );
  }

  private async commitOf(rev: string): Promise<string | undefined> {
    try {
      return (await this.git(['rev-parse', '--verify', '--quiet', `${rev}^{commit}`])).trim();
    } catch {
      return undefined;
    }
  }

  private async ensureCache(): Promise<CacheState> {
    this.cache ??= await syncCache(this.registry, { offline: this.offline, refresh: false });
    return this.cache;
  }

  private scanCache(cache: CacheState): Promise<ScanResult> {
    this.scan ??= scanRegistry(cache.dir);
    return this.scan;
  }

  private async git(args: string[]): Promise<string> {
    const { dir } = await this.ensureCache();
    return git(args, { cwd: dir, env: this.env() });
  }

  /** The cache is a partial clone: git would otherwise download missing files by itself. */
  private env(): Record<string, string> {
    return this.offline ? { GIT_NO_LAZY_FETCH: '1' } : {};
  }
}
