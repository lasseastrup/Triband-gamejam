# CLAUDE.md

Guidance for Claude Code (and any agent) working in this repository.

**Shred Planet** (working title): a multiplayer roguelike skateboarding web game on a tiny planet. TypeScript,
three.js, Rapier, a small Node WebSocket server.

## Read first

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): where the code comes from, the layout, **the frames** (how a flat-world
  skateboard rides a planet), multiplayer, where the rules live, how to test. It is the contract: follow it, or change
  it in the same commit.
- [docs/GAME-DESIGN.md](docs/GAME-DESIGN.md): what the game is, with the first version's numbers.
- [docs/ASSETS.md](docs/ASSETS.md): every model, texture and sound, and where it came from.

## Commands

```bash
npm install
npm run dev          # the game at http://localhost:5173 (solo play runs the room in the page)
npm run server       # the multiplayer server (WebSocket) for local and LAN play
npm run typecheck
npm test
npm run build
npm run smoke        # opens the pages in Chrome and rides the board; --dist checks the build, --headed shows it
```

`dev/yard.html` is the skateboard on flat ground: the reference for how skating should feel.

## Rules

- `src/skate/` is vendored JavaScript from Triband's web skateboard. Change it as little as possible, mark every
  change with `// PLANET:` (ours) or `// FEATHERLESS <date>:` (brought over from Featherless's Unity skateboard, see
  `docs/SKATE-CROSSCHECK.md`), and list it in `src/skate/UPSTREAM.md`.
- `src/shared/` runs in the browser and in Node: no DOM, no three.js.
- Every gameplay number lives in `src/shared/rules/`.
- The server (the `Room`) decides everything players share. A client reports what it did, never what happened to
  someone else.
- Positions on the wire are planet metres; ground-bound things travel as unit directions. See "Frames".
- New TypeScript: two spaces, single quotes, semicolons, strict. Comments say why.
- A new asset gets a line in `docs/ASSETS.md` in the same change. Load files in `public/` through `assetUrl`
  (`src/engine/render/look.js`), never a hand-built path.
- Run `npm run typecheck`, `npm test`, `npm run build` and `npm run smoke` before calling work done, and say plainly
  what you could not verify.
