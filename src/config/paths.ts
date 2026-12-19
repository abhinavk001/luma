import path from 'node:path';
import envPaths from 'env-paths';

const paths = envPaths('luma', { suffix: '' });

/** Global config file: e.g. ~/.config/luma/config.yaml on Linux. */
export const configFile = (): string =>
  process.env.LUMA_CONFIG ?? path.join(paths.config, 'config.yaml');

/** Directory holding one cached clone per registry. */
export const cacheDir = (): string => process.env.LUMA_CACHE_DIR ?? paths.cache;
