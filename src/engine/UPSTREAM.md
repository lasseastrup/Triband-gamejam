# The engine pieces the skateboard imports

Only the modules of Triband's `flamingo-web-engine` that the vendored skateboard (`src/skate/`) imports, at the same
paths under `src/` as upstream, so `@engine/render/look.js` and friends resolve through the `@engine` alias
(`vite.config.ts`, `tsconfig.json`).

- **Upstream:** Triband's `flamingo-web-engine`, commit `0aed3304a96c24ca6803ddf8db61df6465a3915e` (`0aed330`).
- **Rule:** as close to upstream as possible; every changed line carries a `// PLANET:` comment and is listed below.

| File | Upstream path | Imported by | Local changes |
|---|---|---|---|
| `render/look.js` | `src/render/look.js` | skate `look.js`, `audio.js`; `dev/yardScene.ts` | `assetUrl` (below) |
| `render/clips.js` | `src/render/clips.js` | skate `rider.js` | none |
| `debug/tuning.js` | `src/debug/tuning.js` | skate `tuning.js` | none |
| `audio/synth.js` | `src/audio/synth.js` | skate `audio.js` | `onAudio` (below) |
| `ui/LeaveButton.js` | `src/ui/LeaveButton.js` | skate `riding.js` (unused) | none |

None of them imports anything else from the engine, so nothing had to be trimmed. `look.js` imports three.js addons
(`FBXLoader`, `BufferGeometryUtils`, `SkeletonUtils`), which come with `three`.

## Local changes

1. `render/look.js`, `assetUrl`: upstream builds a public file's URL as `import.meta.env.BASE_URL + path`. With our
   relative base (`./`, so the build runs from any sub-path such as GitHub Pages' `/<repo>/`), that URL is resolved
   against the *page*, and our pages sit at different depths (`index.html`, `dev/yard.html`): from the yard,
   `./models/x.fbx` would point into `dev/models/`. Now: in development `BASE_URL` (`/`) as before; in a build the
   site's root is worked out from the module's own URL (`new URL('../', import.meta.url)`), since Vite emits every
   chunk into `assets/`, one folder under the root. The `'../'` is held in a variable so Vite does not take the
   `new URL(..., import.meta.url)` for an asset import. Proven by `npm run build && npm run smoke -- --dist`, which
   serves `dist/` from `/Triband-gamejam/` and loads both pages.

2. `audio/synth.js`, `onAudio`: returns a function that takes the callback out of the queue that waits for the first
   touch or key (a no-op once it has run). Upstream returns nothing, so a caller disposed before the unlock stayed in
   the queue, and everything its callback held stayed alive: a round's SkateAudio held its board and the round. The
   skate `SkateAudio` calls it in `dispose()` (src/skate/UPSTREAM.md, change 16).

Code of our own that needs a public file should use the same `assetUrl` (from `@engine/render/look.js`) rather than a
path of its own, so it works from every page.

Note: `debug/tuning.js` keeps each skate knob a player changed in `localStorage` (`flamingo-jobs.<group>.tuning`);
there is no tuning panel in this game, so in practice the defaults (Featherless's values) always apply.
