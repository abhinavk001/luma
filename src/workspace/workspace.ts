import path from 'node:path';
import { loadConfig, type LumaConfig, resolveRegistry } from '../config/config.js';
import { configFile } from '../config/paths.js';
import { RegistrySession } from '../registry/session.js';
import { publicUrl, sameRepo } from '../registry/url.js';
import { isOfflineEnv } from '../registry/index.js';
import { LumaError } from '../util/errors.js';
import { emptyLock, loadLock, type Lock, type LockItem } from './lock.js';
import { loadManifest, type Manifest, type ManifestItem } from './manifest.js';
import { findProjectRoot, fromHomePath, toHomePath, toPosix } from './paths.js';
import { CloneState } from './state.js';

/** What luma knows about a project, or about the user's own folders with `global`. */
export interface Workspace {
  global: boolean;
  root: string;
  config: LumaConfig;
  manifest?: Manifest;
  lockFile: string;
  lock: Lock;
  hasLock: boolean;
  /** Only for projects. */
  state?: CloneState;
}

/** Everything needed to install one item, from luma.yaml or global.lock. */
export interface Wanted extends Omit<ManifestItem, 'targets' | 'registry'> {
  registry: string;
  targets: string[];
}

export async function openWorkspace(
  opts: { global?: boolean; cwd?: string } = {},
): Promise<Workspace> {
  const cwd = opts.cwd ?? process.cwd();
  const config = await loadConfig();
  if (opts.global) {
    const lockFile = path.join(path.dirname(configFile()), 'global.lock');
    const lock = await loadLock(lockFile, false);
    return {
      global: true,
      root: cwd,
      config,
      lockFile,
      lock: lock ?? emptyLock(),
      hasLock: !!lock,
    };
  }
  const root = await findProjectRoot(cwd);
  const lockFile = path.join(root, 'luma.lock');
  const [manifest, lock, state] = await Promise.all([
    loadManifest(root),
    loadLock(lockFile, true),
    CloneState.load(root),
  ]);
  return {
    global: false,
    root,
    config,
    manifest,
    lockFile,
    lock: lock ?? emptyLock(),
    hasLock: !!lock,
    state,
  };
}

export function requireManifest(ws: Workspace): Manifest {
  if (ws.manifest) return ws.manifest;
  throw new LumaError(
    'This project has no luma.yaml.',
    'Create one with `luma init`, or install something with `luma pull <name>`.',
  );
}

/** Path as stored in the lock. */
export const toLockPath = (ws: Workspace, dest: string): string =>
  ws.global ? toHomePath(dest) : toPosix(path.relative(ws.root, dest));

export const fromLockPath = (ws: Workspace, p: string): string =>
  ws.global ? fromHomePath(p) : path.join(ws.root, p);

export const findLocked = (ws: Workspace, type: string, name: string): LockItem | undefined =>
  ws.lock.items.find((i) => i.type === type && i.name === name);

export const lockedTargets = (item: LockItem): string[] => [
  ...item.installs.flatMap((i) => i.targets),
  ...(item.skipped ?? []).map((s) => s.target),
];

/** Registry sessions for one command, checked against the URLs in the lock. */
export class Registries {
  private sessions = new Map<string, RegistrySession>();
  private readonly offline: boolean;

  constructor(
    private readonly ws: Workspace,
    private readonly opts: { offline?: boolean; allowMove?: boolean } = {},
  ) {
    this.offline = opts.offline ?? isOfflineEnv();
  }

  /** The registry to use when neither a flag nor luma.yaml names one. */
  defaultName(): string {
    const inLock = Object.keys(this.ws.lock.registries);
    const { registries } = this.ws.config;
    // Nothing configured: name the project's registry, so the error says how to add it.
    if (Object.keys(registries).length === 0 && inLock.length === 1) return inLock[0]!;
    return resolveRegistry(this.ws.config).name;
  }

  get(name: string): RegistrySession {
    const open = this.sessions.get(name);
    if (open) return open;

    const locked = this.ws.lock.registries[name];
    const configured = this.ws.config.registries[name];
    if (!configured && locked) {
      const branch = locked.branch === 'main' ? '' : ` --branch ${quote(locked.branch)}`;
      throw new LumaError(
        `This project uses the registry '${name}', which is not set up on this machine.`,
        `If you trust it, add it with: luma registry add ${name} ${quote(locked.url)}${branch}`,
      );
    }
    const registry = resolveRegistry(this.ws.config, name);
    if (locked && !this.ws.global && !sameRepo(locked.url, registry.url) && !this.opts.allowMove) {
      throw new LumaError(
        `Registry '${name}' is ${publicUrl(registry.url)} on this machine, but this project uses ${locked.url}.`,
        "If the registry moved, run `luma update --all` to record the new address. Otherwise add the project's registry under this name.",
      );
    }
    const session = new RegistrySession(registry, this.offline);
    this.sessions.set(name, session);
    return session;
  }

  /** What to store in the lock. Keeps the recorded URL if it is the same repository. */
  lockEntry(name: string): { url: string; branch: string } {
    const { url, branch } = this.get(name).registry;
    const old = this.ws.lock.registries[name];
    return { url: old && sameRepo(old.url, url) ? old.url : publicUrl(url), branch };
  }
}

const quote = (s: string): string =>
  /^[\w@%+=:,./~-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
export { quote as shellQuote };
