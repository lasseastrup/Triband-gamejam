# Shred Planet (working title)

Multiplayer roguelike skateboarding on a tiny planet. Vampire Survivors meets Tony Hawk's Pro Skater.

Skate a bear around a small procedural planet, string tricks into combos, and bank them: a banked combo is your score,
your experience and your attack. Fill the bar, level up, pick one of three upgrades. Five-minute rounds, highest score
wins.

A Triband game jam project. The design is in [docs/GAME-DESIGN.md](docs/GAME-DESIGN.md), how it is built in
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Run it

Needs Node 22 or newer.

```bash
npm install
npm run dev        # the game at http://localhost:5173 (?seed=<n> fixes the world, ?quality=low|medium|high)
npm run typecheck
npm test
npm run build      # into dist/, which runs from any folder (GitHub Pages)
npm run smoke      # opens the pages in Chrome (or Edge) and checks they run; --dist checks the build, --headed shows it
```

On its own the page plays solo: the room runs inside the page.

`npm run build:artifact` makes the solo game as a Claude artifact: [docs/ARTIFACT.md](docs/ARTIFACT.md).

## Play

- **Skate.** WASD or the arrows push and steer, relative to the camera. Hold Space to crouch, let go to ollie. Draw
  on the stick just before letting go for a flip (left: kickflip, down: pop shove-it; upgrades unlock the rest).
  Steer in the air to spin. Land on a rail to grind it.
- **Bank.** Tricks build a combo. Ride on without a new trick and it banks: points, experience, and a shockwave
  that hurts the enemies and the other players around you. Bail and it is gone.
- **Collect.** What you kill drops orbs. Ride over them.
- **Level up.** A full bar offers three cards: 1, 2 or 3 picks one while you keep skating.
- Esc or P pauses, M mutes.
- A gamepad (left stick, A to ollie, X / Y / B for the cards, Start to pause) and touch (a stick on the left half of
  the screen, the Action button on the right, tap a card) work too.

## Play together

```bash
npm run build
npm run server     # http://localhost:8787, and the addresses it prints for phones on the same network
```

Everyone who opens the address is in the same room. `?room=<code>` makes a room of your own: share the link.
[docs/HOSTING.md](docs/HOSTING.md) has the rest (a server somewhere else, GitHub Pages, the settings).

## While developing

`dev/` has a page for each part on its own: `yard.html` (the skateboard on flat ground with the park pieces: if
skating feels different on the planet, the planet is wrong), `planet.html` (one skater on a round's world),
`actors.html` (enemies, orbs, effects and sounds), `hud.html` (every state of the interface), `dressing.html` (what
the skaters put on their planet).

## Built from

- **The planet**: [Tinyplanet](https://github.com/lasseastrup/Tinyplanet)'s procedural generator and renderer, on its
  Pocket world.
- **The skateboard**: the web port of the skateboard from Triband's *Featherless*, riding in a flat frame while the
  planet rolls underneath (see "Frames" in the architecture).
- **The bear**: Triband's `BearGeneric`, re-rigged for the skate animations.

## Credits

- 3D simplex noise in GLSL: [webgl-noise](https://github.com/ashima/webgl-noise) by Ashima Arts and Stefan Gustavson
  (MIT). CPU simplex noise based on Stefan Gustavson's public-domain reference implementation.
- [Three.js](https://threejs.org), [Rapier](https://rapier.rs), [Vite](https://vite.dev).
