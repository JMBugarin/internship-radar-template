import { defineConfig } from 'vitest/config';

/** Command measurement: one file at a time against the local store, never with the unit tests. */
export default defineConfig({
  envDir: false,
  test: {
    include: ['measure/**/*.measure.ts'],
    fileParallelism: false,
    testTimeout: 120_000,
  },
});
