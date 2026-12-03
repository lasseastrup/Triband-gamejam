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
```

## Rules

- `src/skate/` is vendored JavaScript from Triband's web skateboard. Change it as little as possible, mark every
  change with `// PLANET:`, and list it in `src/skate/UPSTREAM.md`.
- `src/shared/` runs in the browser and in Node: no DOM, no three.js.
- Every gameplay number lives in `src/shared/rules/`.
- The server (the `Room`) decides everything players share. A client reports what it did, never what happened to
  someone else.
- Positions on the wire are planet metres; ground-bound things travel as unit directions. See "Frames".
- New TypeScript: two spaces, single quotes, semicolons, strict. Comments say why.
- A new asset gets a line in `docs/ASSETS.md` in the same change.
- Run `npm run typecheck`, `npm test` and `npm run build` before calling work done, and say plainly what you could
  not verify.
