import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';
import { packAssets } from './tools/artifact/packAssets.mjs';

const root = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/**
 * The game as a Claude artifact (`npm run build:artifact`, tools/artifact/build.mjs): the game's page alone, as one
 * script and one stylesheet with fixed names, beside the public files it fetches by relative address.
 *
 * It always plays solo (VITE_SOLO, read in src/net/choose.ts): an artifact's frame reaches no server, and its address
 * carries no query string to say `?solo` with.
 *
 * An artifact does not serve model files (.fbx, .glb), so `packAssets` carries those inside the script and
 * src/artifact/packedAssets.ts hands them to the loaders that ask for them.
 */
export default defineConfig({
  base: './',
  plugins: [packAssets({ shim: '/src/artifact/packedAssets.ts' })],
  resolve: {
    alias: { '@engine': root('./src/engine') },
  },
  define: {
    'import.meta.env.VITE_SOLO': JSON.stringify('1'),
  },
  build: {
    outDir: 'dist-artifact',
    emptyOutDir: true,
    target: 'es2022',
    // As in vite.config.ts: the minifier breaks rules that have both `translate` and `transform`.
    cssMinify: false,
    chunkSizeWarningLimit: 8000,
    rolldownOptions: {
      input: root('./index.html'),
      output: {
        // One script: the page is published file by file, and fewer files are fewer things to go missing.
        codeSplitting: false,
        entryFileNames: 'assets/game.js',
        chunkFileNames: 'assets/[name].js',
        assetFileNames: 'assets/[name][extname]',
      },
    },
  },
  worker: { format: 'es' },
});
