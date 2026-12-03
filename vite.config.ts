import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  // Relative base so the build works on GitHub Pages under /<repo>/ (and anywhere else).
  base: './',
  resolve: {
    // The few flamingo-web-engine modules the vendored skateboard imports live in src/engine.
    alias: { '@engine': fileURLToPath(new URL('./src/engine', import.meta.url)) },
  },
  build: { target: 'es2022' },
  worker: { format: 'es' },
  server: { host: true },
});
