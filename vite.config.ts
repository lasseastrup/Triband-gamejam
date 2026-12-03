import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

const root = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/** Every page of the build: the game, and the development pages under dev/. */
const PAGES = {
  main: root('./index.html'),
  yard: root('./dev/yard.html'),
  planet: root('./dev/planet.html'),
  actors: root('./dev/actors.html'),
  hud: root('./dev/hud.html'),
  dressing: root('./dev/dressing.html'),
  buildings: root('./dev/buildings.html'),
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
    // The stylesheets ship as written. Vite's CSS minifier (Lightning CSS) folds `translate` into `transform` when a
    // rule has both, or drops it, which put the HUD's death notice and combo banners off centre on the built site only.
    // Minified they would be about 3 KB smaller over the wire.
    cssMinify: false,
    // Rapier's compat build carries its WebAssembly inline (about 3 MB of the yard's chunk).
    chunkSizeWarningLimit: 5000,
    rolldownOptions: {
      input: PAGES,
      // three.js and the code both pages use go in one clearly named chunk.
      output: { codeSplitting: { groups: [{ name: 'shared', minShareCount: 2 }] } },
    },
  },
  // Every page's imports are pre-bundled at start, so the dev server never reloads a page to add one.
  optimizeDeps: { entries: ['index.html', 'dev/*.html'] },
  worker: { format: 'es' },
  // The multiplayer server (npm run server) listens on 8787; in development its socket and health check are reached
  // through the page's own origin, as they are when the server itself serves the build.
  server: {
    host: true,
    proxy: {
      '/ws': { target: 'http://localhost:8787', ws: true },
      '/health': { target: 'http://localhost:8787' },
    },
  },
});
