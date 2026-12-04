# Hosting

Two things can be hosted, together or apart:

- **The game** is a static site: `dist/` after `npm run build`. It runs from any folder on any static host. On its
  own it plays solo, with the room running inside the page.
- **The server** (`npm run server`) is one Node process that speaks HTTP and WebSocket on one port. With a `dist/`
  beside it, it serves the game as well.

The game can also be built as a Claude artifact (one page, solo only, no server): see [ARTIFACT.md](ARTIFACT.md).

## One machine, one port

For a LAN party or a small VPS. Needs Node 22 or newer.

```bash
npm ci
npm run build
npm run server        # http://localhost:8787, and the LAN addresses it prints
```

Everyone who opens the address lands in the public room. `?room=<code>` (letters, digits, `-`, `_`) makes a room of
your own: share the link. Phones on the same network use the LAN address.

| Variable | Default | |
|---|---|---|
| `PORT` | 8787 | |
| `HOST` | all interfaces | |
| `MAX_PLAYERS` | 16 | per room; a full public room spills into a new one, a full room of your own refuses |
| `ROOM_THREADS` | on | `0` runs every room on the main thread (easier to debug) |
| `DEFLATE` | on | `0` turns WebSocket compression off |
| `TERRAFORM` | the switch | `1` pours every round's planet in this server's rooms, `0` never; unset: `TERRAFORM` in `src/shared/world/constants.ts`. Pages joined to the server play what its rounds say |
| `CALM` | off | `1` spawns no enemies in this server's rooms: for tests (the multiplayer smoke sets it on the server it starts) |

Each room is a worker thread of its own. An empty room is kept for 30 seconds, then freed.

Behind a reverse proxy: pass `/` through and let `/ws` upgrade to a WebSocket. `/health` answers with JSON
(`game`, `protocol`, players and rooms) for health checks. Serve the page over https, or browsers refuse `wss://`.

## The static site with a server somewhere else

A static host (GitHub Pages, itch.io) cannot run the server, but the page can play on one at another address:

```
https://<the site>/?server=wss://<the server>/ws&room=<code>
```

Without `?server`, a page whose own origin has no game server plays solo. `?solo` forces solo anywhere.

The server accepts pages from any origin. The page and the server must be the same version: a page built from another
protocol version is refused at the door and falls back to solo.

## GitHub Pages

The build uses relative paths, so it runs under `https://<user>.github.io/<repo>/` as it is. `npm run smoke -- --dist`
checks exactly that: the built site served from a sub-folder.

The workflow `.github/workflows/pages.yml` builds the game and publishes `dist/` on every push to `main`, or by hand
(Actions, Deploy to GitHub Pages, Run workflow). It needs the repository's Pages source set to **GitHub Actions**
(Settings, Pages, Build and deployment, Source). With a branch as the source, Pages serves the repository's unbuilt
files instead: the page asks for `src/main.ts`, which no browser runs, and stays on "Loading…".

### On a phone's home screen

The page has a web app manifest (`public/manifest.webmanifest`) and icons (`public/icons/`, drawn from the favicon by
`node tools/icons.mjs`), so a phone can keep the game on its home screen and open it full screen, without the
browser's bars:

- iPhone and iPad (Safari): Share, then Add to Home Screen.
- Android (Chrome): the menu, then Add to Home screen (or Install app).

Opened from there it plays solo, as the site does.
