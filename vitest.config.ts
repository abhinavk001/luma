import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // The end-to-end tests start many processes, which is slow on Windows.
    testTimeout: 60_000,
    hookTimeout: 30_000,
  },
});
