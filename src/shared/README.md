# src/shared

Runs in the browser and in Node: no DOM, no three.js, no Node-only APIs. It may import `src/planet` and `src/core`
only. Checks: `npx tsc --noEmit -p src/shared/tsconfig.json` and `npx vitest run src/shared`.

| File | What |
|---|---|
| `math.ts` | `Vec3` / `Quat` tuples: `add`, `dot`, `cross`, `normalize`, `rotate`, `quatMul`, `quatFromUnitVectors`, `arcMetres`, `tangentToward`, `moveAlong`, `turnTangent` |
| `frame.ts` | the rolling frame ("Frames" in `docs/ARCHITECTURE.md`) |
| `world/` | what a world is, from its seed |
| `rules/` | every gameplay number, and the pure functions that use them |
| `protocol.ts` | every message, `PROTOCOL_VERSION`, `parseClientMessage` |
| `room/` | `Room`, the authority |

## Frames (`frame.ts`)

A frame is `{ q, c }` with `x_F = q · x_PM + c`.

- `rollFrame(frame, boardF, R)`: the rolling rule; call once per fixed tick after the physics step. Returns the new frame.
- `spawnFrame(dir, heading, R)`: the frame for a spawn: `dir` (unit, planet space) under the origin with +Y up,
  `heading` (a planet tangent) along +Z, centre at `(0, −R, 0)`. Put the board at `y = world.groundRadius(dir) − R`.
- `toFlat` / `toPlanet` (points), `dirToFlat` / `dirToPlanet` (directions), `planetDirUnder(frame, xF)`,
  `planetHeading(frame, xF, vF)`.

## World (`world/`)

- `worldSpec(seed, attempt = 0)`: cheap: `{ seed, attempt, params, label, radius }`. Tinyplanet's Pocket picker
  (Meadow / Autumn / Highland, tiny or small, no spin), with thinner forests, fewer rocks and a lower sea.
- `buildGameWorld(seed)`: the round's world (about 300 ms in Node). Re-rolls deterministically (`attempt` 1, 2, …)
  while the main landmass is under 40 % of the planet or under 80 % of the land. If you know the attempt (the room
  sends it), `new GameWorld(worldSpec(seed, attempt))` skips the rejected ones.
- `GameWorld`: `radius` (R, metres), `terrain` (the generator's `TerrainResult`: draw and collide with
  `terrain.mesh`), `props` (`placeProps` output, minus the trees and rocks that stood on a spot), `seaLevel`,
  `waterRadius` (the sea's surface, metres from the centre), `villages` (`dir`, `radius` in metres), `spots`,
  `spawnPoints` (unit dirs: flat mainland clear of props and spots), `ground(dir)` (`radius` m, `height`,
  `normal`, `land`),
  `groundRadius(dir)`, `isLand(dir)`, `slope(dir)`, `onMainland(dir)`, `nearestVertex(dir, hint)`, `mainland`
  (per vertex), `randomDrySpot(rng, avoid, minMetres)`, `farthestSpawn(rng, avoid, goodEnough)`,
  `nearestShore(dir)` (`{ dir, heading }`, a little inland, heading away from the water).
- Skate spots (`spots.ts`): `layoutSpots(world, seed)` gives `{ spots, cleared }`, which GameWorld applies. A
  `Spot` is a `kind` (`SPOT_SHAPES`: its pad's half width and length), a unit `dir`, the pad's `origin` (planet
  metres), `up` and `heading` (`spotAxes` gives the three axes), its `village` (-1 for none) and its `line` (spots laid
  out as one line share a number). The client builds the pieces from the same list (`src/world/spotPieces.ts`); the
  room only needs to keep things off the pads.

## Rules (`rules/`)

- `tricks.ts`: `TRICKS` (id, name, family, points, start). Ids are what the board reports: `Ollie`, `VertAir`,
  `Spin`, the flip ids of `skate/flips.js`, the grind style names of `skate/grind.js`. `ComboTrick` is
  `{ id, spin (deg), seconds (grinds), metres (VertAir) }`; `trickLabel`, `trickPoints`, `spinsOf`.
- `combo.ts`: `scoreCombo(tricks, stats.multGrowth)` → `{ tricks: [{ label, points }], base, multiplier, total }`.
  The HUD and the room call the same function. `COMBO` (link window, repeat decay, catch-to-land, bail stun),
  `comboProblem` (the room's plausibility check).
- `levels.ts`: `xpToNext(level)`, `levelOf(totalXp)`, `OFFER`.
- `upgrades.ts`: `CARDS`, `computeStats(upgrades)` → `Stats`, `drawOffer`, `applyPick`, `FAMILY_COLOURS`.
  The client applies `pushSpeed`, `topSpeed`, `turn`, `ollieHeight`, `flipSpeed`, `rocketBurst` / `rocketSeconds`
  (after each landed combo) and `linkWindow` to its board and scorer, and allows only `stats.tricks`.
- `damage.ts`: `HEALTH`, `WAVE`, `shockwave(total, stats)`, `waveDamageAt`, `SPARKS`/`sparks(stats)`, `RAM`,
  `CONTACT`, `orbitBoardDirs(dir, q, time, count, R)` (draw orbit boards with it, using the room's time).
- `enemies.ts`: `ENEMIES`, `ENEMY_KINDS` (wire order), `SPITTER`, `SPAWNING`, `hpScale`, `enemyTarget`, `enemyMix`.
- `orbs.ts`: `ORBS` (lifetime, blink), `splitOrbs`. `round.ts`: `ROUND`, `REPORT_HZ`.

## Room (`room/`)

```ts
const room = new Room({ seed, buildWorld? });   // buildWorld(seed) => GameWorld, default buildGameWorld
room.join(id);              // a connection; admitted when its `hello` arrives
room.receive(id, raw);      // raw: parsed JSON or the text; validated inside
room.leave(id);
room.tick(1 / 20);          // 20 Hz
for (const { to, msg } of room.drain()) for (const id of to) send(id, JSON.stringify(msg));
```

Read-only: `room.time`, `room.phase`, `room.round`, `room.world`, `room.counts()`, `room.privateState(id)`,
`room.rejectedCombos`, `room.rejectedMessages`. No timers, `Date.now()` or `Math.random()`: the same seed and
inputs give the same messages. A round: `waiting` → (first `hello`) `playing` 300 s → `results` 12 s →
`countdown` 5 s on a new planet (`mixSeed(seed, index)`) → `playing`. Building the next world blocks one tick
(~300 ms).

## Messages (`protocol.ts`)

JSON objects with a `t`. Client to room:

| `t` | When | Body |
|---|---|---|
| `hello` | first | `v` (`PROTOCOL_VERSION`), `name` |
| `s` | 15 Hz | `d`: `[px, py, pz, speed, qx, qy, qz, qw, cx, cy, cz, flags]` (PM position, m/s, frame, `REPORT_FLAGS`); `b`: the `packBoard` array, relayed as it is |
| `combo` | on banking | `k`: `[[id, spinDeg, grindSeconds, airMetres], …]` |
| `bail` | on a bail | `water`: rode into the sea (then the next position may jump to the shore) |
| `pick` | choosing a card | `n` (the offer's), `card` 0..2 |
| `ping` | any time | `n` |

Room to client (to all unless private):

| `t` | When | Body |
|---|---|---|
| `welcome` | private, on admission | `v`, `you`, `time`, `round`, `players`, `snap`, `orbs`, `fires`, `me`, `scores`, `offer` |
| `refused` | private, bad version | `reason`; the transport then closes the connection (the server with code 4001: do not retry) |
| `join` / `leave` | a player arrives / goes | `player` (`PlayerInfo`) / `id` |
| `snap` | 10 Hz | `time`; `p`: `[id, status, hpShare, level, report, pack]` (status: `PLAYER_STATUS` bits, plus the cards drawn on a player as state: `statusOrbitBoards(status)`, `statusSparkler(status)`); `e`: `[id, kind, dx, dy, dz, hpShare, status]`; `s` (blobs): `[id, dx, dy, dz, heightM]` |
| `me` | private, on change (≤ 5 Hz, at once for big changes) | `PrivateState`: hp, maxHp, score, level, xp, xpNext, shield, respawnIn, upgrades, stats, … |
| `banked` | a combo was accepted | `by`, `total` |
| `wave` | a shockwave or aftershock | `by`, `at` (dir), `radius`, `damage`, `after` |
| `hits` | each tick with damage | `h`: `[0, enemyId, amount, killed, by]` / `[1, playerId, amount, killed, by]` |
| `arcs` | chain lightning | `a`: `[fromDir…, toDir…]` |
| `orbs` / `took` | orbs dropped / gone | `o`: `[id, dx, dy, dz, value, expiresAt, reservedFor, reservedUntil]` / `ids`, `by` ('' = expired), `value` |
| `fire` | fire deck ground | `f`: `[id, dx, dy, dz, radius, until, by]` |
| `death` / `saved` / `spawn` | a death / Second Wind / (re)spawn | `id`, `by`, `at` (PM) / `id` / `id`, `dir`, `heading`, `shield` |
| `offer` | private, level-up | `n`, `cards`: `[cardId, level]`, `until` |
| `picked` | a card was taken | `id`, `card`, `level` |
| `phase` | the round changes | `round` (`phase`, `index`, `seed`, `attempt`, `label`, `endsAt`), `results` (scoreboard at `results`) |
| `scores` | ≤ 1 Hz while it changes | `rows`: `[id, name, score, level, kills, deaths, bestCombo]` |
| `pong` | reply to `ping` | `n`, `time` |

## The client's obligations

- Send `hello`, wait for `welcome`; build the world from `round.seed` / `round.attempt`; spawn with `spawnFrame`
  from the `spawn` message for your id (also after every respawn and new round).
- Report `s` at `REPORT_HZ` (15 Hz) with your own frame and board pack. Positions are planet metres.
- Score your own combos with `scoreCombo` (prediction is fine: the room uses the same function) and send `combo`
  when the link window runs out; send `bail` on a bail. Do not send combos while dead or outside `playing`.
- Put yourself back on `world.nearestShore` after riding into the sea, then send `bail` with `water: true`.
- Pick a card with `pick`; after `OFFER.timeout` the first card is taken for you.
- Draw others from `snap` (interpolate; they are about 100 ms apart), enemies and orbs from directions seated on
  `world.groundRadius`. On `phase` to `results` or `countdown`, clear enemies, blobs, orbs and fires.
- Never decide damage, pickups or deaths: wait for `hits`, `took`, `death`.
