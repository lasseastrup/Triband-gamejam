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
  },
});
