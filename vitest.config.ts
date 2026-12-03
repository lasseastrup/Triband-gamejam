import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    // The same alias as vite.config.ts: the vendored skateboard imports a few engine modules as `@engine/...`.
    alias: { '@engine': fileURLToPath(new URL('./src/engine', import.meta.url)) },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'server/**/*.test.ts'],
    // A poured planet takes about a second to build, several times that when every file runs at once on a busy
    // machine, and a test of a round change builds two: the default of 5 s is too short for those.
    testTimeout: 30000,
  },
});
