import { build } from 'rolldown';
import { defineConfig } from 'vitest/config';
import preact from '@preact/preset-vite';

export default defineConfig(async ({ command, mode }) => {
  if (command === 'build' || mode === 'test') {
    await build({ input: 'lib/biz/worker.ts', platform: 'node', output: { file: 'lib/biz/worker.mjs', format: 'esm' } });
  }
  return {
    envDir: false as const,
    plugins: [preact()],
    build: { outDir: 'dist', sourcemap: false },
    test: { include: ['tests/**/*.test.ts'], environment: 'node' },
  };
});
