# The vendored skateboard

The web port of the skateboard from Triband's *Featherless* (a function-by-function port of its Unity skateboard onto
a Rapier rigid body), vendored as JavaScript so upstream fixes can be merged in later.

- **Upstream:** Triband's `flamingo-jobs-web`, commit `fa6d1a264bfe38ab746e798a434553bb95a1ff53` (`fa6d1a2`).
- **Rule:** byte-identical to upstream (tabs, LF, upstream's style) except where a change is unavoidable to build and
  run here. Every changed line carries a `// PLANET:` comment saying why and is listed below. Do not reformat, rename
  or tidy anything: someone may be preparing patches against the pristine files.
- **Engine imports** (`@engine/...`) resolve to `src/engine/`, see [src/engine/UPSTREAM.md](../engine/UPSTREAM.md).

## Files

| File | Upstream path | Local changes |
|---|---|---|
| `audio.js` | `skateshop/src/skate/audio.js` | Featherless changes, see below |
| `board.js` | `skateshop/src/skate/board.js` | local changes 4, 8, 13; Featherless changes, see below |
| `camera.js` | `skateshop/src/skate/camera.js` | Featherless changes, see below |
| `chassis.js` | `skateshop/src/skate/chassis.js` | none |
| `drive.js` | `skateshop/src/skate/drive.js` | local change 11; Featherless changes, see below |
| `flips.js` | `skateshop/src/skate/flips.js` | none |
| `grind.js` | `skateshop/src/skate/grind.js` | local changes 10, 14; Featherless changes, see below |
| `look.js` | `skateshop/src/skate/look.js` | the board model (local change 3); Featherless changes, see below |
| `ollie.js` | `skateshop/src/skate/ollie.js` | local changes 12, 15 |
| `park.js` | `skateshop/src/skate/park.js` | none |
| `pump.js` | `skateshop/src/skate/pump.js` | none |
| `rail.js` | `skateshop/src/skate/rail.js` | none |
| `rider.js` | `skateshop/src/skate/rider.js` | Featherless changes, see below |
| `riding.js` | `skateshop/src/skate/riding.js` | none (not used: see below) |
| `stickers.js` | `skateshop/src/skate/stickers.js` | none |
| `tuning.js` | `skateshop/src/skate/tuning.js` | local changes 5, 6, 14; Featherless changes, see below |
| `tricks.js` | `skatepark/src/tricks.js` | 2 import paths; Featherless changes, see below |
| `mirror.js` | `skatepark/src/together/mirror.js` | 3 import paths |

## Local changes

1. `tricks.js`, lines 7 and 8: `GRIND_NAMES` and `GRIND`, `TRICKS` are imported from `./grind.js` and `./tuning.js` instead of
   `../../skateshop/src/skate/...`, because the file now sits next to the board instead of in the skatepark app.
2. `mirror.js`, lines 13 to 15: `makeState`, `FLIPS` and `TRICKS` are imported from `./board.js`, `./flips.js` and
   `./tuning.js` instead of `../../../skateshop/src/skate/...`, for the same reason.
3. `look.js`: the board is Featherless's current model, `public/models/SneakySasquatch_Skateboard.fbx` (0578d599d,
   2026-12-02), not upstream's `Skateboard.fbx`. All of it hangs on `PLANET_BOARD` (file, scale 0.008 = centimetres
   x Featherless's Scale Factor 0.8, `drawnDeck: false`): the model's own deck shows and the shop's drawn deck is not
   built or painted; the colours are read back as linear (the file stores them so; they then match the material
   names); the four `Wheel_0n` count as one part. New: `BOARD_PARTS` and `setBoardColors(board, colors)` (a player's
   colours on wheels, hubs, bearings, trucks, grip, deck, deckAccent, risers, bolts), and `spinBoardWheels(board,
   signedSpeed, dt, grounded)` (the wheels roll; `src/rider/SkaterRig.ts` calls it each frame, and a board drawn from
   network packs calls it the same way). Each spot is marked `// PLANET:`. Upstream's shop (the drawn deck, designs)
   is kept as it is, switched off.
4. `board.js` (`IMPACT_MAX_NORMAL_Y`, `IMPACT_RAIL_GRACE`, `step`, `_tagBackstopImpacts`, `_impactCounts`,
   `afterWorldStep`): the game reads `impact` to decide a hard slam, so it is trustworthy. Each impact names what it hit:
   `collider` (the other collider's handle) and `source` (`'contact'` or `'backstop'`; the backstop's own event from
   drive.js has no collider, so it is found again with `world.projectPoint` at the hit point, the chassis excluded, and
   dropped if nothing is there). None comes from a floor or a ceiling (`|normal.y|` over 0.5, the impact sound's own
   rule), the board's own parts, a sensor, the rail it grinds or is about to (or for 0.25 s after), or a speculative
   contact (a solver contact further off than this tick's closing travel + 1 cm); one per collider per tick (the
   backstop's and the contact's events for the same wall were both sent). A rail's round top is the one exception to
   the floor rule: ramming it side-on (the travel across the normal outweighing the travel down it) counts, landing on
   it does not. Each impact also carries `closing`, the speed along the normal into what it hit (m/s): the game's slam
   rule (`COMBO.slamSpeed`, src/game/skater/ComboTracker.ts) reads it.
5. `tuning.js` (`RIDER.riderDrop`): -0.025, not -0.02, for the new deck (0.27 m wide, 1.2 cm lower in the middle): the
   soles stood 4 to 9 mm over it in Cruise, Charge, Push and fakie; now within 4 mm (measured with the bear's
   `Foot_L` / `Foot_R` vertices raycast onto the deck).
6. `tuning.js` (`RIDER.maxLeanAngle`): 28°, not Featherless's 40°. The lean bends the spine at its base, which sits a
   third of the way up the bear and over half way up the Sasquatch, so the same angle tips much more of the bear.
7. `drive.js` (`applyBodySweepBackstop`): the backstop's `impact` event carries `velocity`, the chassis velocity before
   the backstop cut it, so board.js can work out its `closing` speed (the event's `speed` is already that part).
8. `board.js` (constructor): `board.unlocked`, a `Set` of trick ids and grind style names the rider may do, or `null`
   (the default, upstream's: everything). The game sets it from the player's unlocked tricks.
9. `flips.js` (`release`): a flip gesture whose trick is not in `board.unlocked` pops a plain ollie.
10. `grind.js` (`selectStyle`): the grind picker chooses only among unlocked styles, with upstream's tolerance and random
    pick among the near-best; a locked style is never picked (with the starting set, every rail is a 50-50 or a
    Boardslide).

11. `drive.js` (`detectGround`, the `rideSurfaceTop` line): a surface the park answers may give `topYAt(point)`, the lip
    height the board heads for at the probe's hit point, instead of one `topY` per collider (a bowl on a small planet
    drops 0.5 m across 10 m). Without it, `topY` as upstream. See GEOMETRY.md section 2.
12. `ollie.js` (`SkateVert`: `LIP_CURVE_*`, constructor, `fixedStep`, new `trackLipCurve`, `turnAlongCurvedLip`): a
    vert air off a lip curved in plan (a bowl's corner) is turned toward the lip's centre by half the angle it flies
    round it, so it lands back in; the curvature is read from the wall's normal along the climb. `vert.followCurvedLip
    = false` is upstream's straight air. GEOMETRY.md section 3.
13. `board.js` (`DEAD_STOP_*`, constructor, `place`, `step`, `afterWorldStep`, new `_noteStepStart`, `_detectDeadStop`,
    `_forgetMotion`;
    imports `raycast`, `SOLID_QUERY_GROUPS`): a dead stop against a wall that sent no impact (the deck stopping short
    of it, a steep face) is an `impact` with `source: 'stop'`, so the game's slam rule sees it. Guarded against
    landings, the revert, brakes and grinds. The window is a ring of preallocated entries (no allocation per tick).
    `place()` (respawns, the only caller of `chassis.teleport`) calls `_forgetMotion`: the window, the step-start
    speed, the touching list and the vert arming are cleared, so a respawn near a wall is not a slam; the window also
    resets when the chassis moved further between ticks than its speed allows. GEOMETRY.md section 9.
14. `grind.js` (`fixedStep`, new `tryCarveGrind`), `tuning.js` (`GRIND.carveGrind`, `carve*`): the carve grind.
    Carving along a transition 0-0.4 m under a coping rail, wall 50° or steeper, within 30° of the rail, 3 m/s or
    more and climbing at 1 m/s or less (the pump's guard), for 0.06 s, begins a grind on that rail through upstream's
    own `beginGrind` (`grindStart` gets `carve: true`). `GRIND.carveGrind = false` is upstream. GEOMETRY.md section 4.
15. `ollie.js` (`VERT_AFTER_GRIND`, `SkateVert.fixedStep`): no vert logic while grinding or for 0.15 s after a grind
    ends; the carve grind armed the vert, and its pop took over the grind's own exit jump.
16. `audio.js` (constructor, `dispose`): the constructor keeps what `onAudio` now returns (the engine's change 2, in
    src/engine/UPSTREAM.md) and `dispose()` calls it, so a board disposed before the first touch or key leaves the
    audio unlock queue instead of keeping itself (and its round) alive until then.

That is all. Everything else the game needs is done from outside the vendored files:

- **Always mounted.** Nobody gets off the board in this game, so the walking player, the Ride pin, the hop on and the
  leave button are not used. `src/rider/SkaterRig.ts` sets what upstream's `Skateboard.mount()` ends in
  (`board.riding = true`, `board.input.hasDriver = true`, the rider's body collider on) and fills `board.input` each
  tick itself, as upstream's `SkateMode.step` does (`src/game/input/Input.ts`, `toBoardInput`). `riding.js` (which
  wires the walking player, the pin and the leave button) is vendored unchanged for completeness but nothing imports it.
- **The rider is a bear.** Upstream's `Rider` (rider.js) is more than looks: its animator state machine decides when the
  skater pushes (the push clips' foot-down frame calls `board.pump.handlePump()`), poses the board model (deck roll,
  flip turns) and emits the `push` events. It runs unchanged on `src/rider/bear.ts`: a bear with the five bones it
  looks for and the skate takes under upstream's clip names. Where no character is drawn (tests, `?rider=headless`),
  `src/rider/headlessAvatar.ts` gives it an avatar with no mesh and empty clips carrying the upstream clips' lengths.
- **Upgrades.** `src/game/skater/boardStats.ts` scales the tuning singletons (DRIVE, PUMP, OLLIE, TRICKS) from their
  pristine values for the board upgrades, and pushes the Rocket tail burst through `chassis.addForce`; the files stay
  as they are.
- **The camera.** `SkateCamera` is given a camera of the rig's own (a stand-in for the engine's `DioramaCamera`) and
  starts fully blended in (`w = 1`); the rig copies its pose out instead of letting it drive the scene camera.

## Changes brought over from Featherless

Applied after a cross-check of the port against Featherless's current Unity skateboard (docs/SKATE-CROSSCHECK.md).
Each changed spot carries a `// FEATHERLESS yyyy-mm-dd:` comment (the date of the Featherless change, or 2026-11-09
for something Featherless already had when the port was made and the port missed) instead of `// PLANET:`. When
merging upstream, keep them unless upstream has made the same change.

| File | What | Featherless source |
|---|---|---|
| `board.js` (`step`) | Rapier steps the board's tick: `world.timestep = dt` (Rapier's default is 1/60 s, the tick 0.02 s) | `ProjectSettings/TimeManager.asset`, Fixed Timestep 0.02 s |
| `tuning.js` (`OLLIE.maxChargeTime`) | A full ollie charges in 0.5 s, not 0.7 | prefab `_maxChargeTime`, df6cfe35b (2026-11-30) |
| `grind.js` (`updateJumpAssist` … `noteAssistMiss`, constructor, `fixedStep`, `tryDetectRail`, `beginGrind`), `board.js` (`makeState`), `drive.js` (`controlGrounded`), `tuning.js` (`GRIND.assist*`) | The grind jump assist: an ollie's flight is bent onto a rail the rider goes for (stick, heading or a near miss), with a capped sideways push and a little lift | `ActorVehicleGrindModule.JumpAssist.cs`, 749847b74 (2026-11-27) |
| `board.js` (`afterWorldStep`) | Wall contacts at any speed, one per solver contact point; manifolds with no solver contact skipped | `OnChassisCollision` (present before the port) |
| `drive.js` (`applyBodySweepBackstop`) | The backstop reports the speed it took away as an `impact` event (for the impact sound) | `NotifyBodyBlocked` / `BodyBlocked`, 2026-11-06 |
| `drive.js` (`isWall`) | A dynamic body is pushed, not glanced off | `IsWall` (present before the port) |
| `grind.js` (`chargePosed`) | The crouch on a rail waits for the ollie's tap threshold, so a tap goes straight to the jump | `ChargePosed` (present before the port) |
| `grind.js` (`deckContact`) | The rail under the deck is clipped to the grindable range | `TryRailUnderDeck` (present before the port) |
| `audio.js` (`_tickAudible`, `_play`, `update`, `event`) | A board out of earshot plays nothing: checked ~3 times a second, staggered, with hysteresis; no listener means audible | `VehicleAudibleRange`, 557b1f745 (2026-11-25) |
| `audio.js` (`_impact`, `event`), `tuning.js` (`AUDIO.impact*`, `AUDIO.cullAudio`) | Wall and prop bumps play the impact sound (floors and ceilings do not) | `ActorSkateboardAudioModule.TryPlayImpact`, 2026-11-06 |
| `audio.js` (`update`), `tuning.js` (`AUDIO.rollLevel`, `chargeRollLevel`) | Roll levels 1 and 1 without the ×2 (the port had the blades' 0.55 and 0.9), grind effect eased by speed | `SkateboardAudioData.asset` (`_grindBySpeed`) |
| `rider.js` (`TRANSITIONS`, `ANY`, `enter`, `_params`, `_poseLayers`, `render`, `setBoneWorldQuaternion`) | Animator details the port missed: 0.15 offset into the charge, 0.25 s blends into 5-0 / Nosegrind / 50-50, the fakie blend at rate 8 with its snap, deck roll from the applied steer and the board's own yaw rate (none in a launch), lean keeping the head, the rail frame held through fades and turned for the Tailslide switch. Checked on the bear (2026-12-03), frame by frame, side-on and three-quarter | Skateboard animator controller, `RiderPose`, `DeckRoll`, `RiderLean`, `BoardPose` (present before the port) |
| `rider.js` (`enter`, `_transitions`, `update`: `transitionLeft`) | No interruption: while a transition runs, the destination's own transitions wait for it to finish (the port checked them at once, so a take-off went Ollie Jump > Land Low > Ollie Jump > Land Low within one tick, on the last landing's `VehicleLanding`, still 1 on the pop tick) | Skateboard animator controller: every Skateboard-layer transition has Interruption Source None (present before the port) |
| `audio.js` (`event`) | The kick start's `push` event (`kick: true`, from pump.js) plays no push sound: the kick start is "an immediate physics push (no animation)", and the push sound comes only from the SkatePump clip's event, when the foot is down | `ActorVehicleSkatePumpModule.UpdateKickStart`, `ActorSkateboardAudioModule.HandlePush` (present before the port) |
| `look.js` (`makeBoard`) | The trucks hang on a frame outside the deck's roll node, so the deck rolls over the trucks (measured: 15.8° deck against trucks in a carve, trucks within 3° of the chassis) | Skateboard prefab `TrucksFrame`, `DeckRoll` (present before the port) |
| `camera.js` (`slerpFlat`, `warp`, `_start`, `_anchorUpdate`, `_transitionState`, `render`) | The heading turns as Unity's `Vector3.Slerp` (the lerp never turned round on an exact reversal: measured 0° in 1.2 s, now 15.5° in the first tick, 9.5 % of what is left each tick after); `warp()` frames a teleported board at once; a fresh start resets the takeoff memory and snaps the speed FOV | `SkateFramingExtension` (`UpdateHeading`, `HandleMountEdge`, `WarpCount` e412c8f71 / 0a9fb5633, 2026-11-30), `VehicleCameraDynamicsExtension` |
| `tricks.js` (`pendingGrind`, `_countGrind`, `event`, `step`, `bail`, `reset`; imports `GRIND`) | A grind is a trick only once it has lasted `GRIND.minGrindSeconds` (0.15 s): a rail clipped on the way past scores nothing, no length bonus either (measured: 7 ticks nothing, 8 ticks a 50-50) | `ActorSkateTrickScoringModule.StepGrind` (present before the port) |
| `board.js` (constructor, `step`, `afterWorldStep`) | A collider the chassis starts touching is an `impact` event at the relative speed going into the step (Unity's `OnCollisionEnter` / `relativeVelocity`). Found in the browser check: head-on into a wall the nose capsule reaches the wall before the backstop's deck sweep, so there was no impact sound at all (now 7.7 m/s at 7.6 m/s riding speed; a 1 m drop still gives none) | `VehicleImpactRelay`, `ActorSkateboardAudioModule.HandleImpact` (2026-11-06) |

## Updating from upstream

Copy the upstream files over these, re-apply the changes above (each is marked `// PLANET:`), run `npm run smoke`, and
ride the yard (`/dev/yard.html`). Upstream's own app code (main.js, yard.js) is not vendored; `dev/yard.ts` and
`dev/yardScene.ts` are their TypeScript counterparts here.
