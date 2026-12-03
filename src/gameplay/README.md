# src/gameplay: the gameplay layer

Everything in a round that is not the planet and not the players' own skaters: enemies (grub, brute, spitter),
spitter blobs, orbs, shockwaves, burning ground, chain arcs, grind sparks, orbit boards, shield bubbles, the bursts of a
death, a Second Wind and a spawn, and stand-in skaters for players with no board pack (the server's bots). One
`THREE.Group` in planet metres (origin at the planet's centre), fed only by the `Session`. Ordinary three.js
materials lit by the scene's lights; nothing from `src/render/**`.

Try it: `dev/actors.html` (`?seed=7&players=8&speed=4&view=orbit|chase&stress=1`), a real loopback round on a real
planet with a panel that triggers every effect. Checked by `tools/smoke/actors.mjs` and `src/gameplay/*.test.ts`.

## In the game loop

```ts
import { GameplayLayer, Sfx } from '../gameplay';

const layer = new GameplayLayer({
  world,                                   // the round's GameWorld (anything with radius + groundRadius)
  colourOf: (id) => playerColour(id),      // optional; default is a palette by a hash of the id
});
planetGroup.add(layer.group);              // under the planet, like the terrain (it is in metres)
const stop = layer.attach(session);        // listens to wave, hits, arcs, took, death, saved, spawn, phase, welcome
const sfx = new Sfx({ places: layer });    // the sounds; positions of hits and players come from the layer
sfx.attach(session);                       // wave, hits, took, death, saved, spawn, phase, offer, picked, banked, me
sfx.muteWith(rig.audio);                   // one mute for the board's sounds too
rig.onEvent((e) => layer.boardEvent(session.you!, e));            // skate juice for you...
remote.onEvent((e) => layer.boardEvent(remoteId, e));             // ...and for everyone else
tricks.on('trick', (d) => sfx.trick(d.combo.mult));               // what only the game knows
tricks.on('bail', () => { sfx.bail(slammed); layer.skate(session.you!, slammed ? 'slam' : 'bail'); });

function frame(dt: number) {
  session.update(dt);
  const view = session.sample();
  layer.setLocal(session.you, mySkater.position, mySkater.grinding); // effects on you follow your own physics
  layer.update(dt, view, session.roomTime());
  sfx.frame(mySkater.position, cameraRight);   // ears and the camera's right, both in the layer's space
  // HUD: where to put a marker (no allocation; false when the thing is not drawn)
  if (layer.enemyPosition(bossId, tmp)) hud.mark(tmp);
  if (layer.playerPosition(otherId, tmp)) hud.name(otherId, tmp);
}

// A new round's world: layer.setWorld(newWorld). Leaving: stop(); layer.dispose();
```

## API

- `new GameplayLayer({ world, colourOf? })`; `group: THREE.Group` (parent it under the planet).
- `attach(source: LayerSource): () => void` / `detach()`: `source` is the `Session` (`you`, `orbs`, `fires`,
  `players`, `on`). A `welcome` or a phase other than `playing` clears the field.
- `update(dt, view: Sample, now)`: once a frame, after `session.update`. `dt` real seconds (clamped to 0.1), `now`
  the session's `roomTime()`. Allocates nothing once its pools are warm.
- `setLocal(id, pos, grinding?)`: the local skater as the game draws it (shield, orbit boards, sparks and orb flights
  follow it, not the snapshot 100 ms behind). `setPlayerColour(id, css)` overrides `colourOf`.
- `setWorld(world)`, `clear()`, `dispose()`.
- `enemyPosition(id, out)`, `playerPosition(id, out)`: positions in the layer's space (planet metres); transform
  with `group.matrixWorld` for the screen.
- `onWave / onHits / onArcs / onTook / onDeath / onSaved / onSpawn / onPhase(msg)`: what `attach` wires; public so a
  page or a test can drive the layer. `wave(at, radius, damage, after, deck)` draws a wave with an explicit deck.
- `stats(): LayerStats`: what is drawn, the layer's draw calls and triangles.
- `deckOf(board)`: the wave look of a board card (`b-fire`, `b-ice`, anything else plain).

## Sounds (`Sfx`)

Synthesised with WebAudio on the engine's one context (`@engine/audio/synth.js`: the board's sounds use it too, so one
touch unlocks both). `new Sfx({ places?, radius?, volume? })`, then:

- `attach(session): () => void` / `detach()`: everything the room says.
- `frame(ears: Vector3, right: Vector3)`: once a frame; the local skater (planet metres) and the camera's right (unit).
  Sounds that happen somewhere are quieter with distance, panned by `right`, and not played past their range.
- The only direct calls: `trick(multiplier)` for a trick landed in a combo, `bail(slam)`.
- `setMuted(on)`, `muted`, `setVolume(0..1)`, `muteWith(audio)` (anything with a `muted` flag, the board's
  `SkateAudio`), `setPlaces(layer)`, `stats()`, `meter()`, `play(name, at?, strength?)` (`SOUND_NAMES`, for panels).
- The old flight game's `pop()`, `splash()`, `impact()`, `shoot()`, `warp()`, `engine()` still work (mapped to an enemy
  popping, a splash, a hit, a tick, the respawn sweep, nothing).
- A voice cap (40 at once, 26 of them for the world) and rate gates (14 hits and 10 deaths a second) keep a swarm from
  clipping or stuttering; the bus ends in a compressor and a soft clipper.

## Skate juice

Dust, sparks and stars for every skater, cosmetic only. Board events: `layer.skate(id, kind, at?, strength?)` with
`kind` one of `land` (strength: the fall), `push`, `carve`, `ollie`, `grindStart`, `bump`, `bail`, `slam`; or
`layer.boardEvent(id, e, at?)` with the board's own event (`skateFxOf` maps it). `at` null: where the layer has the
player. Speed (a dust trail and air streaming past from 7.5 m/s, full at 12.5), hard carves and grind contact sparks
are read off each skater's motion: no call. Counted in `stats().skateEvents` and `stats().skateFx`.

## Choices

- **Health**: no bars on healthy enemies (a swarm of 120 bars is noise). A bar shows over an enemy for 3 s after a hit
  while it is below full health, fading out; one instanced billboard draw for all of them. Every hit also flashes the
  creature white and makes it flinch, so even a one-hit kill reads.
- **Orbs**: size grows with the square root of the value; colour runs cyan (20) to gold (100) to coral (300); from 150
  up a ring circles the gem. Each bobs and turns; it blinks in its last `ORBS.blink` seconds, faster toward the end.
  Reserved for someone else: greyed and dimmed; reserved for you: brighter. On `took` it flies to the taker and
  pops; gone without `took` (expired) it pops where it lay.
- **Shockwaves**: a wall that races out to the radius in 0.32 s, seated on the terrain at 72 points (it climbs hills),
  then holds 0.38 s at the edge fading out. Height and colour by damage on a log scale (9 to 200): the hue walks cyan,
  blue, violet, red to gold so every strength stays saturated on snow, sand and grass. Aftershocks are lower and
  fainter. The fire deck flickers orange with embers, the ice deck is jagged white-blue with frost; the deck is read
  from the waving player's `PlayerInfo.board`, because `WaveMsg` does not carry it.
- **Spitters** lean back and swell their sac in the 0.7 s before a shot when a player is in range, and recoil when a
  new blob appears beside them. A blob flies its arc with a shadow under it and a red warning ring pulsing at its
  target (the nearest player when first seen), and splashes where it lands.
- **Orbit boards and Sparkler Rails** come from each player's snapshot status (`statusOrbitBoards`, `statusSparkler`),
  so a late joiner sees them too.
- **Respawn**: the room picks the spot only at spawn time, so there is no marker in advance; `spawn` draws a beam and
  rings where the player appears.

## Files

`GameplayLayer.ts` (the API), `Enemies.ts`, `Orbs.ts`, `Effects.ts` (waves, fires, arcs, blobs, splashes),
`Players.ts` (stand-ins, shields, orbit boards, sparks, bursts), `Shadows.ts` (contact shadows), `batches.ts`
(particles and ribbons, one draw each), `shapes.ts` (the low-poly geometry), `materials.ts`, `orbLook.ts`, `ground.ts`,
`util.ts`, and `looks.ts`: every look number (sizes, colours, timings, capacities). Game rules (radii, ranges, orb
values and lifetimes, orbit radius) come from `src/shared/rules/` only. `Sfx.ts` is the sound, separate.
