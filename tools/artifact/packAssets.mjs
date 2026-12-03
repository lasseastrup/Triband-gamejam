// What an artifact serves beside its page, and what the artifact build does with the public files it does not serve.
//
// An artifact publishes files by type: scripts, styles, data, images, fonts and sounds. Models (.fbx, .glb) are not
// among them. `packAssets()` is the Vite plugin that carries those files inside the script instead: it offers them as
// the module `virtual:packed-assets` (path under public/ -> base64), puts src/artifact/packedAssets.ts in front of the
// game's own script, which answers the page's requests for them from that module, and takes the files themselves out
// of the built folder.
import { readFile, readdir, rm } from 'node:fs/promises';
import { extname, join, posix, relative, resolve, sep } from 'node:path';

/** The file types an artifact serves, by extension. */
export const SERVED = new Set([
  ['.html', '.css', '.js', '.mjs', '.wasm'],
  ['.json', '.map', '.geojson', '.webmanifest', '.txt', '.md', '.csv', '.xml'],
  ['.svg', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.ico'],
  ['.woff', '.woff2', '.ttf', '.otf'],
  ['.mp3', '.wav', '.ogg', '.mp4', '.webm', '.pdf'],
].flat());

export const isServed = (path) => SERVED.has(extname(path).toLowerCase());

/** Every file under `dir`, as full paths. */
export async function walk(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walk(path)));
    else out.push(path);
  }
  return out;
}

const slashed = (path) => path.split(sep).join(posix.sep);

/** The public files an artifact would not serve, as paths under `publicDir` ('models/bear.glb'). */
export async function unservedPublicFiles(publicDir) {
  return (await walk(publicDir))
    .filter((path) => !isServed(path))
    .map((path) => slashed(relative(publicDir, path)))
    .sort();
}

const VIRTUAL = 'virtual:packed-assets';
const RESOLVED = `\0${VIRTUAL}`;

/**
 * @param {{ shim: string }} options `shim`: the module that answers requests for the packed files, as the page names
 *   it ('/src/artifact/packedAssets.ts').
 * @returns {import('vite').Plugin}
 */
export function packAssets({ shim }) {
  let publicDir = '';
  let outDir = '';
  let packed = [];
  return {
    name: 'shred-planet:pack-assets',
    configResolved(config) {
      publicDir = config.publicDir;
      outDir = resolve(config.root, config.build.outDir);
    },
    resolveId(id) {
      return id === VIRTUAL ? RESOLVED : null;
    },
    async load(id) {
      if (id !== RESOLVED) return null;
      packed = await unservedPublicFiles(publicDir);
      const table = {};
      for (const path of packed) table[path] = (await readFile(join(publicDir, path))).toString('base64');
      return `export default ${JSON.stringify(table)};`;
    },
    transformIndexHtml: {
      order: 'pre',
      // First in the page, so it runs before the game's script asks for anything.
      handler: () => [{ tag: 'script', attrs: { type: 'module', src: shim }, injectTo: 'head-prepend' }],
    },
    // Vite copies public/ whole: what the script now carries does not go out as a file too.
    async closeBundle() {
      for (const path of packed) await rm(join(outDir, path), { force: true });
    },
  };
}
