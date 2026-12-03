import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

const root = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/** Every page of the build: the game, and the development pages under dev/. */
const PAGES = {
  main: root('./index.html'),
  yard: root('./dev/yard.html'),
};

export default defineConfig({
  // Relative base so the build works on GitHub Pages under /<repo>/ (and anywhere else). Public files are found from
  // pages at any depth through the engine's assetUrl (src/engine/render/look.js), not through this base.
  base: './',
  resolve: {
    // The few flamingo-web-engine modules the vendored skateboard imports live in src/engine.
    alias: { '@engine': root('./src/engine') },
  },
  build: {
    target: 'es2022',
    // Rapier's compat build carries its WebAssembly inline (about 3 MB of the yard's chunk).
    chunkSizeWarningLimit: 5000,
    rolldownOptions: {
      input: PAGES,
      // three.js and the code both pages use go in one clearly named chunk.
      output: { codeSplitting: { groups: [{ name: 'shared', minShareCount: 2 }] } },
    },
  },
  // Every page's imports are pre-bundled at start, so the dev server never reloads a page to add one.
  optimizeDeps: { entries: ['index.html', 'dev/yard.html'] },
  worker: { format: 'es' },
  server: { host: true },
});
