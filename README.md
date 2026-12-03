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
npm run dev        # http://localhost:5173
npm run typecheck
npm test
npm run build
```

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
