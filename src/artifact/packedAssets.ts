/**
 * Only in the artifact build: vite.artifact.config.ts puts this module in front of the game's own script.
 *
 * An artifact serves the files beside its page by type, and models (.fbx, .glb) are not among the types. That build
 * therefore carries them inside the script as base64 (`virtual:packed-assets`, made by tools/artifact/packAssets.mjs),
 * and this answers the page's requests for them from there. Nothing else in the game knows the difference: the loaders
 * ask for 'models/bear.glb' as they do on any other host.
 */
import packed from 'virtual:packed-assets';

const paths = Object.keys(packed);
const unpacked = new Map<string, Uint8Array<ArrayBuffer>>();
const realFetch = globalThis.fetch.bind(globalThis);

function unpack(path: string): Uint8Array<ArrayBuffer> {
  let bytes = unpacked.get(path);
  if (!bytes) {
    const text = atob(packed[path]!);
    bytes = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
    unpacked.set(path, bytes);
  }
  return bytes;
}

/** The packed file a request names, if any: the address ends in its path under public/. */
function packedPath(input: RequestInfo | URL): string | null {
  const address = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  let pathname: string;
  try {
    pathname = decodeURIComponent(new URL(address, globalThis.location?.href).pathname);
  } catch {
    return null;
  }
  return paths.find((path) => pathname.endsWith(`/${path}`)) ?? null;
}

if (paths.length) {
  globalThis.fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const path = packedPath(input);
    if (path === null) return realFetch(input, init);
    const bytes = unpack(path);
    return Promise.resolve(
      new Response(bytes, {
        status: 200,
        headers: { 'content-type': 'application/octet-stream', 'content-length': String(bytes.byteLength) },
      }),
    );
  };
}
