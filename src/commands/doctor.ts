import { access } from 'node:fs/promises';
import path from 'node:path';
import type { Command } from 'commander';
import { loadConfig, type LumaConfig } from '../config/config.js';
import { configFile } from '../config/paths.js';
import { git } from '../gitx/git.js';
import { isOfflineEnv, registryCacheDir } from '../registry/index.js';
import { LumaError } from '../util/errors.js';
import { dim, displayPath, failure, print, shortSha, success } from '../util/output.js';

/** git 2.27 is the first with the `sparse-checkout set` behavior luma relies on. */
const MIN_GIT: [number, number] = [2, 27];

export function registerDoctorCommand(program: Command): void {
  program
    .command('doctor')
    .description('Check git, config, registry access and caches')
    .action(async (_opts, cmd: Command) => {
      const offline = cmd.optsWithGlobals<{ offline?: boolean }>().offline ?? isOfflineEnv();
      let failed = 0;
      const fail = (msg: string, hint?: string) => {
        failed++;
        failure(msg);
        if (hint) print(dim(`  ${hint}`));
      };

      // git
      try {
        const version = (await git(['--version'])).trim();
        const [major = 0, minor = 0] = (/(\d+)\.(\d+)/.exec(version) ?? []).slice(1).map(Number);
        if (major > MIN_GIT[0] || (major === MIN_GIT[0] && minor >= MIN_GIT[1])) success(version);
        else fail(`${version} is too old`, `luma needs git ${MIN_GIT.join('.')} or newer.`);
      } catch (err) {
        fail((err as Error).message, err instanceof LumaError ? err.hint : undefined);
      }

      // config
      let config: LumaConfig | undefined;
      try {
        config = await loadConfig();
        const count = Object.keys(config.registries).length;
        if (count === 0) {
          fail('No registry configured', 'Add one with: luma registry add <name> <git-url>');
        } else {
          const def = config.defaultRegistry ? `, default '${config.defaultRegistry}'` : '';
          success(
            `Config ${displayPath(configFile())} (${count} registr${count === 1 ? 'y' : 'ies'}${def})`,
          );
        }
      } catch (err) {
        fail((err as Error).message, err instanceof LumaError ? err.hint : undefined);
      }

      // each registry
      for (const [name, reg] of Object.entries(config?.registries ?? {})) {
        if (offline) {
          print(dim(`- ${name}: access not checked (offline)`));
        } else {
          try {
            const heads = await git(['ls-remote', '--heads', reg.url, `refs/heads/${reg.branch}`], {
              timeout: 30_000,
            });
            if (heads.trim()) success(`${name}: can read ${reg.url} (branch ${reg.branch})`);
            else fail(`${name}: branch '${reg.branch}' not found in ${reg.url}`);
          } catch (err) {
            fail(
              `${name}: ${(err as Error).message}`,
              err instanceof LumaError ? err.hint : undefined,
            );
          }
        }

        const cache = registryCacheDir(name);
        const hasCache = await access(path.join(cache, '.git')).then(
          () => true,
          () => false,
        );
        if (hasCache) {
          const head = (await git(['rev-parse', 'HEAD'], { cwd: cache }).catch(() => '')).trim();
          success(`${name}: cached at ${displayPath(cache)}${head ? ` @ ${shortSha(head)}` : ''}`);
        } else {
          print(dim(`- ${name}: no cached copy yet (made on first list or pull)`));
        }
      }

      if (failed > 0) {
        throw new LumaError(`${failed} check${failed === 1 ? '' : 's'} failed.`);
      }
    });
}
