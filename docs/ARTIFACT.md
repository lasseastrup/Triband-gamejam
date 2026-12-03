# The game as a Claude artifact

`npm run build:artifact` makes a version of the game that can be published as a Claude artifact: a page hosted on
claude.ai, private until its owner shares it.

## What comes out

`dist-artifact/`:

- `page.html`: the page. It has no `<html>`, `<head>` or `<body>` (an artifact wraps the page in its own), its
  stylesheet is inlined, and it loads one script.
- `assets/game.js`: the whole game. The physics engine's WebAssembly and the three models are inside it.
- `assets/worker-*.js` (the planet generator), `models/sfx/*.mp3`, `favicon.svg`.
- `artifact-files.json`: every file beside the page, with the path it must be published at. The script finds `models/`
  one folder up from itself, as on any other host, so the paths have to stay as they are.

## How it differs from the site

- **Solo only.** An artifact's page reaches its own files and a few script CDNs, and no other host: there is no
  server to join. The build sets `VITE_SOLO` (read in `src/net/choose.ts`) and the room runs in the page. An
  artifact's address carries no query string either, so `?seed`, `?quality` and the other knobs do not apply.
- **The models travel in the script.** An artifact serves files by type (scripts, styles, JSON and text, images,
  fonts, sounds), and `.fbx` and `.glb` are not among them. `tools/artifact/packAssets.mjs` puts every public file of
  a kind that is not served into the script as base64, and `src/artifact/packedAssets.ts`, which only this build
  includes, answers the loaders' requests for them. A new public file needs nothing done: a kind that is served is
  published as a file, any other kind is packed.
- **Sizes.** The page and each text file can be 16 MB, any other file 15 MB, one publish 255 files and 64 MB. The
  build fails when something is over.

## Try it before publishing

```bash
node tools/artifact/build.mjs --serve=5290     # add --no-build to serve what is already built
```

This serves the page the way an artifact does: wrapped in a bare document, under a content security policy that
allows the page's own files only, and refusing the kinds of file an artifact does not serve (it prints each request
it refuses). `ARTIFACT_CSP` replaces the policy, to try a stricter one. The game needs WebAssembly: under a policy
without `'wasm-unsafe-eval'` the skate park never finishes loading.

## Publish it

Ask Claude Code to publish `dist-artifact/page.html` as an artifact with the files in `artifact-files.json`.
Publishing the same file again from the same conversation updates the artifact and keeps its address.

In the artifact, click the page once before using the keyboard: keys go to whatever has the focus.
