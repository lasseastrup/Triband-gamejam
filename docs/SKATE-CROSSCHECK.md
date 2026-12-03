# Skate cross-check: Featherless (Unity) vs the web port

Written 2026-12-03 for Shred Planet. It compares two things:

- **Featherless** now: `flamingo-featherless2`, branch develop, at 1f7412b58.
- **The web port** of its skateboard: `flamingo-jobs-web` fa6d1a2. That means `skateshop/src/skate/*.js` and `skatepark/src/tricks.js`.

The port was made on 2026-11-09. Its tuning header says the numbers were read off the prefab that day. Its audio fields, though, match a mix of snapshots, so this compares against Featherless *now* and uses git history to explain each difference.

Prepared changes are in the session scratchpad, not in this repo:

- `agents\crosscheck\patched\`
- `changes.patch`
- `timestep.patch`
- `NOTES.md`

Each change has a manual test and a risk in `NOTES.md`.

## Status in Shred Planet

Updated 2026-12-03, branch `skate-featherless` (from 7b384e5).

**Applied** to the vendored files in `src/skate/`, every spot marked `// FEATHERLESS` and listed in
`src/skate/UPSTREAM.md`:

- all of `changes.patch`, in this order: the physics step, the 0.5 s charge, the grind jump assist, walls and contacts,
  grind details, audio, rider, the trucks frame, camera, the 0.15 s minimum grind;
- one fix on top: a head-on wall hit gave no impact sound. The nose capsule reaches the wall before the backstop's deck
  sweep sees it, so the impact now also comes from new contacts (Featherless's `VehicleImpactRelay`);
- the new board model (`SneakySasquatch_Skateboard.fbx`, OK'd by Lasse), drawn with its own deck at Featherless's 0.8
  scale, with per-player colours (`setBoardColors`) and spinning wheels (`spinBoardWheels`), marked `// PLANET:`.

**How it was verified:** scripted runs in headless Chrome on a bench built from the yard (`dev/yard.html`'s world plus a
flat pad and a test rail), measuring before (7b384e5) and after:

- the step: real speed after 4 s of pushing went from 6.71 to 8.05 m/s, the full ollie apex from 0.98 to 1.06 m;
- all 13 flips still land clean from a quick and a full charge;
- the assist's six NOTES tests, the jump assist staying off on flat ground, impact and audio culling, grind end and
  charge pose, the camera's heading and `warp()`, the board model's sizes and wheel spin;
- `npm run smoke`, `tsc`, `vitest` and `vite build`.

**Waits for the bear** (the rider is headless in this branch, so these were only checked for NaN and for states that
come and go): lean and head level, deck roll on the rider, the fakie blend, the rail frame and the Tailslide switch,
transition offsets, grind blends, and the feet on the new deck (0.27 m wide against 0.31 m, and 1.2 cm lower in the
middle).

**The planet.** Every module works in a flat frame with +Y up, and that is right for Shred Planet. Each skater rides in
a frame of its own, the Rapier world is that frame, and the planet is a kinematic body posed again after every step.
At the board, the flat (x, z) maths and a constant `GRAVITY` hold. Planet up is not a rewrite of these modules. Two
things do not hold, and the planet code has to answer for them:

- **Geometry away from the board moves slowly in the frame**, by about d²/(2R): 16 cm at 5 m on a planet of 78 m. So
  anything kept across ticks in world coordinates goes stale, and a prediction made at takeoff (`EstimateTimeToTouchdown`,
  row 38) comes out low.
- **Rails answer in the current frame.** `closestT`, `sample`, `points`, `grindRange` and `surfaceOffset` must be
  the rail as it is this tick, and `park.railOf` / `park.surfaceOf` are the planet's own lookups.

The jump assist keeps nothing about a rail's place across ticks: only the Rail object and the reach it aimed with.
It plans again every tick from `closestT` / `sample`, so it follows a rail that moves in the frame.

## Summary

The port is faithful. The drive, pump, ollie, grind and camera numbers are Featherless's to the digit, and the code is a line-by-line port in almost every function. What matters, in order:

1. **Rapier steps 1/60 s while the board ticks 0.02 s.** Featherless steps PhysX at 0.02 s. The web never sets `world.timestep`, so the board covers only 5/6 of the ground per tick, and Rapier's gravity runs at 5/6 against the modules' own forces.
   - Top speed reads 7.5 m/s but moves at 6.25 m/s.
   - The ollie apex is about 7% lower and the airtime about 12% longer.
   - The hover springs are about 10% stiffer relative to gravity.

   One line fixes it, kept as its own patch (`timestep.patch`). No Featherless number needs to change after it; the web-only flip timing should be re-checked. See the "Physics step" section.
2. **Grind jump assist (2026-11-27)** is the one big Featherless feature added since the port. It bends an ollie onto a rail the player is clearly going for. For a phone game with no sideways air control, that matters. It is ported (480 lines; run and tested in Shred Planet, see the status above).
3. **Audio culling by distance (2026-11-25)** is what Featherless did for 50 boards in a room. It is ported, adapted to the web's distance roll-off.
4. **Port slips:**
   - the roll levels were copied from the rollerblades' audio asset;
   - impact sounds load but never play;
   - the ollie full charge is 0.7 s where Featherless now has 0.5 s;
   - a grind clipped for 0.1 s scores as a trick;
   - plus several smaller rider/camera details that Featherless had but the port missed.

   All of them are ported.
5. **Not ported, needs work first:**
   - foot IK pins;
   - rider alignment from the rig's rest pose;
   - the newer head/body look;
   - grind sparks;
   - sweeping every chassis collider.

   All of these depend on the rider rig (a bear for Shred Planet) or on systems the web lacks.
6. **Trick scoring: the web is ahead.** Featherless's scoring has been dead since 2026-09-22. Its catalog prices every trick at 0 and only `BeginSession` would turn it on, but nothing calls it any more. The only thing worth taking is the 0.15 s minimum grind.
7. **Decision for Lasse: the new board model** (`SneakySasquatch_Skateboard.fbx`, 2026-12-02).
   - Its node layout suits the web: `Board`, `Trucks`, plus four separate wheels.
   - Its material names are all different, so look.js's recolouring would need remapping.
8. **Shred Planet is a planet, but the board rides in a flat frame.** Every module assumes +Y as up, and in Shred Planet that holds: each skater's Rapier world is its own flat frame, and the planet is re-posed in it every step. What does not hold is anything kept across ticks in world coordinates, and predictions made at takeoff (see "Status in Shred Planet").

**Verdicts across all rows below:**

| Verdict | Rows |
|---|---|
| bring over | 38 |
| keep the web's | 27 |
| not relevant | 12 |
| unsure | 11 |

Of the 38 "bring over" rows, 30 are ported in the prepared changes (one of them, the physics step, as its own patch) and 8 are listed under "not ported" in NOTES.md.

How to read the tables:

- **F** is Featherless (C#, `Assets/Scripts/Triband/Flamingo/Runtime/Vehicles/Raycast/`, unless a path is given). **W** is the web port (`skateshop/src/skate/`).
- **"port gap"** means Featherless already had it on 2026-11-09 and the port missed it.
- Verdicts:
  - **bring over**: ported in `changes.patch` unless the row says "not ported".
  - **keep the web's**
  - **not relevant**: the reason in three words.
  - **unsure**: with what would settle it.

---

## Physics step (raised during the cross-check)

**Featherless.**
- `ProjectSettings/TimeManager.asset`: Fixed Timestep `m_Count 2822398 / m_Rate 141120000` = 0.0199999 s, which is 50 Hz. Maximum Allowed Timestep is 0.333 s.
- `ActorVehicleSkateDriveModule.OnFixedUpdate` takes `var dt = GameTime.FixedDeltaTime`. The other skate modules do the same, and PhysX integrates the body with that same step.
- What the code assumes about the step:
  - The step is the same for the modules and for the physics: the hard floor's `maxCompression / dt` and the Baumgarte push-out are velocities meant to close a gap in exactly one step.
  - Tick counts are 50 Hz times: `UnloadedTicksForAirGravity` 2 (drive), `UnloadedTicksForAir` 2 (ollie), `SteadyTicksForCorrections` 3 (drive).
  - The ballistic launch "sets the launch velocity again plus one tick of gravity", which assumes the module's `dt` is the physics step.

**The web.**
- The engine's loop (`engine/src/game/shell.js`) runs `step(TUNING.dt)` with `TUNING.dt = 0.02`, commented "50 Hz fixed step (Flamingo TimeManager)".
- Both games do `world.step()` with no `world.timestep`, so Rapier integrates its default 1/60 s. rapier3d-compat 0.21 has the `World.timestep` getter and setter.

What each side integrates:

| Quantity | Integrated by | Step used | Effect against Featherless |
|---|---|---|---|
| Queued forces and accelerations (hover spring and damper, throttle, drag, steering and upright torques, air gravity's extra 0.6 g, pump pushes, assist push) | `chassis.flush(dt)`: `v += a·dt` | 0.02 | Correct per real second, but 1.2× too strong per simulated second |
| Velocity changes and `setLinearVelocity` (ollie pop, grind speed, rail snap, hard floor, slope momentum) | the port's code | instant | Same numbers as Featherless |
| Position from velocity, rotation from angular velocity | Rapier `world.step()` | 1/60 | The board moves 5/6 as far per tick: everything travels at 0.83× real speed |
| Base gravity (9.81, via `setGravityScale` against the world's 2 g) | Rapier | 1/60 | 0.83 g per real second; correct per simulated second |
| Contact and CCD solving | Rapier | 1/60 | Consistent within Rapier |
| Timers (charge 0.5 s, push window, cooldowns, grind seconds, pose delays, flips' 0.42 s) | port code | 0.02, real time | Run at real speed while the motion runs at 0.83× |

What that does to the feel (numbers from the prefab tuning; the first two unloaded ticks at 1 g are ignored):

| | Featherless (50 Hz) | Web now (Rapier 1/60) | After `timestep.patch` |
|---|---|---|---|
| Top speed (`topSpeed` 7.5) | 7.5 m/s | 6.25 m/s of real travel (the number still reads 7.5) | 7.5 m/s |
| Full ollie (5.5 m/s pop, air gravity 1.6×) apex | about 0.96 m | about 0.90 m (effective 1.72 g, not 1.6 g, per simulated second) | about 0.96 m |
| Full ollie airtime | about 0.70 s | about 0.78 s (simulated 0.65 s at 0.83× speed) | about 0.70 s |
| Vert pop (plain gravity) | its arc | same arc in space, 1.2× slower | same |
| Hover rest sag (spring 9000 N/m, 75 kg, if the spring alone holds the weight) | about 8.2 cm | about 6.8 cm: rides about 1.4 cm higher | about 8.2 cm |
| Hover bounce | 1.74 Hz, damping ratio 0.55 | about 1.59 Hz real, damping ratio 0.60 | 1.74 Hz, 0.55 |
| Hard floor push-out | closes the gap in one tick | closes 83% per tick | one tick |
| Air spin from stick torque | its rate | 0.83× | its rate |
| Push and grind animation against the ground | feet match the ground | ground slides 17% slower than the clips expect | match |

**Recommendation: set it.**

- Every tuning number in the web is Featherless's at 50 Hz. With `world.timestep = 0.02` they mean what they mean in Unity, and nothing Featherless-derived needs re-tuning.
- Keeping upstream's mismatch would mean re-tuning dozens of numbers by feel, and it would keep every "this is how Featherless does it" check off by 17%.
- The walker is a kinematic position-based body and does not care. The board is the only dynamic body in either web game.
- Where to put it: in Shred Planet's own world setup (`world.timestep = TUNING.dt`). The prepared `timestep.patch` does it from `Skateboard.step(dt)` instead, so it holds wherever the board goes.
- Re-check after it: the web-only `TRICKS.flipSeconds` (0.42) and `flipCatchHeight`, and the 0.82 flip completion on landing. Airtime drops about 10%, and these were tuned while the board flew slower.

---

## Driving and pushing

| # | Featherless | Web | History | Verdict |
|---|---|---|---|---|
| 1 | `ActorVehicleSkateDriveModule.ApplyHover` / `HoverForce` / `ProbeUp`: four probe springs, contact-only, surface-relative, along last tick's upright target | `drive.js` `applyHover`, `hoverForce`, `probeUp` | ported 11-09, no change since | keep the web's (identical) |
| 2 | `ApplyThrottle`, `ApplyRollingDrag`, `ApplyOverspeedDrag`, `TransitionDragFade`, `UphillPushScale` | same names in `drive.js` | — | keep the web's (identical) |
| 3 | `ApplyBodySweepBackstop`: sweeps every chassis collider | `applyBodySweepBackstop`: sweeps the deck box only | port gap | bring over, **not ported** (a loop over `chassis.colliders` with `shapeCast`; cost on phones unknown) |
| 4 | `ApplyBodySweepBackstop` raises `BodyBlocked(speed, point, normal)`, which the audio's impact listens to | the backstop removes the speed but tells no one | 2026-11-06 | bring over (ported: `{type:'impact'}` event) |
| 5 | `IsWall`: a non-kinematic rigid body is never a wall | `isWall` treats every steep hit as a wall | port gap | bring over (ported) |
| 6 | `OnChassisCollision`: every solver contact, any speed | `board.afterWorldStep`: one call per manifold, only above 1 m/s | port gap | bring over (ported) |
| 7 | `ActorVehicleSkatePumpModule` (`HandlePump`, `ApplyPushWindow`, `ApplyPumpPush`, kick-start) | `pump.js` same names | no change since | keep the web's (identical) |
| 8 | `ApplyTuckDownhillBoost`, `ApplySlopeMomentum`, `ApplySurfaceStick`, `ApplyTransitionPump` | same names | — | keep the web's (identical) |
| 9 | `BrakeToStop` (a26956fc7, 11-26): stops the board for dialogues | — | 2026-11-26 | not relevant (no NPC dialogues) |
| 10 | The drive's `controlGrounded` gains `&& !_carData.JumpAssistSteering` | — | 749847b74, 11-27 | bring over (ported with the assist) |
| 11 | World +Y everywhere: flat (x, z) vectors, `Vector3.up`, `normal.y` checks | the same | — | keep the web's (Shred Planet rides in a flat frame with +Y up; see "Status in Shred Planet") |

## Steering and carving

| # | Featherless | Web | History | Verdict |
|---|---|---|---|---|
| 12 | `ApplySteering`, `ApplyLowSpeedHeadingAssist`, `CarveMomentumPreservation` | `applySteering`, `applyLowSpeedHeadingAssist` | — | keep the web's (identical) |
| 13 | `ApplyUpright`, `ApplyResolveYaw`, `UpdateLandingResolve`, `IsLandable` | same names | — | keep the web's (identical) |
| 14 | Wall glance: `UpdateWallContact`, `UpdateWallGlance`, `ApplyWallAlignYaw` | same names | — | keep the web's (identical) |
| 15 | `CameraStick`: the stick relative to the camera | `cameraStick` | — | keep the web's (identical) |
| 16 | `EffectiveSteer` is published on `ActorVehicleData` for the deck roll and the lean | `S.effectiveSteer` is set but rider.js read the raw stick | port gap | bring over (ported in rider.js) |

## Braking and powerslide

| # | Featherless | Web | History | Verdict |
|---|---|---|---|---|
| 17 | Brake only when the stick is pulled straight back (full within 25°, none past 60°) | same (`brakeOnlyStraightBack`) | — | keep the web's (identical) |
| 18 | No powerslide on the skateboard. The rollerblades' slide is a different module. | none | — | not relevant (Featherless lacks it) |
| 19 | Charging: the stick still brakes | `TRICKS.chargeNoBrake`, `chargeSteerScale` (web-only, for the flip gestures) | web 11-09 | keep the web's (flip gestures need it) |

## Ollie and landing

| # | Featherless | Web | History | Verdict |
|---|---|---|---|---|
| 20 | `ActorVehicleOllieModule._maxChargeTime` 0.5 | `OLLIE.maxChargeTime` 0.7 | df6cfe35b, 2026-11-30 | bring over (ported) |
| 21 | `UpdateCharge`, `CanLaunch`, `Launch`, `BeginAirPhase`, `UpdateOllieState`, `EndOllie` | `ollie.js` same names | no change since | keep the web's (identical) |
| 22 | `UpdateLandingClip` / `Pick`: the landing clip chosen ahead of touchdown | same | — | keep the web's (identical) |
| 23 | Vert pop (`SkateVert` equivalent in the ollie module): marked transitions, plain gravity, max air 2.5 m | `SkateVert` | — | keep the web's (identical) |
| 24 | `ChargePosed`: the charge pose waits `chargePoseDelay` so a tap does not flash the crouch, also on a rail | the grind's charge posed at once | port gap | bring over (ported in grind.js) |
| 25 | The flip tricks (13 stick gestures) | `flips.js` | web-only | keep the web's (Lasse's design) |

## Grinds and rails

| # | Featherless | Web | History | Verdict |
|---|---|---|---|---|
| 26 | `ActorVehicleGrindModule.TryDetectRail`, `BeginGrind`, `EndGrind`, `PerformExit`, `JumpLaunchVelocity`, `ApproachAllowed`, `IsBendAhead`, `SelectStyle`, `PoseDistance` | `grind.js` same names | no change since, apart from the assist | keep the web's (identical) |
| 27 | `TryRailUnderDeck` / `DeckContact`: the contact span clipped to the grind range | not clipped | port gap | bring over (ported) |
| 28 | 8 grind styles: yaw, pitch and anchor per style | `GRIND_STYLES`, same numbers | — | keep the web's (identical) |
| 29 | Grind sparks (particle system at the contact) | none | — | bring over, **not ported** (the web has no particle system) |
| 30 | Grind sound by rail material | one grind loop | — | unsure (only if Shred Planet's rails differ in material) |
| 31 | Jump-off: the spine and head aim at the jump direction | none | — | bring over, **not ported** (needs the look rewrite, row 47) |

## Grind jump assist

| # | Featherless | Web | History | Verdict |
|---|---|---|---|---|
| 32 | `ActorVehicleGrindModule.JumpAssist.cs`: `UpdateJumpAssist`, `TryAimAssist`, `PlanAssist`, `TouchdownTime`, `FindAssistRails`, `ApplyAssist`, `OnJumpAssistGrindStarted`, `EndAssistJump`, `ResetJumpAssist`, `NoteAssistMiss` | none | 749847b74, 2026-11-27 | bring over (ported method by method; Rapier `intersectionsWithShape` stands in for `OverlapBoxNonAlloc`) |
| 33 | Assist knobs on the prefab: reach 1, neutral reach 0.35, approach 45°, accel 15, lift 0.25, stick 0.5, heading 5°, min speed 2, end margin 0.3 | none | 11-27 | bring over (ported as `GRIND.assist*`) |
| 34 | `SetGrindIncoming(incoming \|\| _assistIncoming)`: the air pose holds for an assisted touchdown | none | 11-27 | bring over (ported) |
| 35 | `ActorVehicleData.JumpAssistSteering` | `S.jumpAssistSteering` | 11-27 | bring over (ported) |
| 36 | Assist with 30–50 players: runs on the rider's own (authoritative) board only | — | — | unsure (Shred Planet's netcode decides who simulates a board; the assist must run only there) |

## Transitions and vert

| # | Featherless | Web | History | Verdict |
|---|---|---|---|---|
| 37 | Transition markers (`requireMarkedTransition`), `CanRideSteep`, `IsHeldToSteepSurface`, `ClimbPushScale` | same | — | keep the web's (identical) |
| 38 | `EstimateTimeToTouchdown` (constant gravity, world down) | same | — | keep the web's (right in the flat frame at the board; on the planet it reads low for a far landing, as the ground away from the board sits d²/(2R) lower) |
| 39 | Camera volumes (cf03020eb, a64e6771f) | none | 11-26 / 11-27 | not relevant (Featherless level dressing) |
| 40 | `NonTraversable` surfaces (9a8dd0350) | none | 12-01 | not relevant (documentation-only change) |

## Rider pose and animation states

| # | Featherless | Web | History | Verdict |
|---|---|---|---|---|
| 41 | Skateboard animator layer: Cruise, Push, Push Fakie, Ollie Charge Up, Ollie Jump, Airborne, Land Ready/Low/High, Grind Ollie Charge Up, Grind + 8 grind states | `rider.js` `STATES` / `TRANSITIONS`, the same states | unchanged since the port | keep the web's (same graph) |
| 42 | Transition offset 0.15 into Ollie Charge Up (from ANY, and from the grinds) | offset 0 | port gap | bring over (ported) |
| 43 | Grind blend 0.25 s for 5-0, Nosegrind and 50-50 | the default fade | port gap | bring over (ported) |
| 44 | `RiderPose` FakieBlend: rate 8, with a snap at 0.95 on foot release (16 in, 5 out) | the older stance blend (`stanceBlendSeconds` 0.25) | port gap | bring over (ported) |
| 45 | Fakie charge: the C# blends regular Idle (an authoring slip) | the web blends Idle_Mirror | — | keep the web's (C# is wrong) |
| 46 | Push event time per clip: 0.6729 / 0.6649 / 0.6436 / 0.6463 | one `PUSH_EVENT` 0.655 | — | keep the web's (≤ 0.02 off) |
| 47 | `RiderPose` look: hips-relative, 300°/s, ±110° yaw, 35° pitch, spin lead 0.25, head kept upright | `_look`: older head/body weights | port gap | bring over, **not ported** (redo it for the bear rig) |
| 48 | Foot IK pins (CruiseIK, FakieCruiseIK, plus NormalIK / FakieIK overlays weighted by PushStance / FakiePushStance) | none: the feet follow the clips | port gap | bring over, **not ported** (no IK solver in the web; the pin table is below) |
| 49 | `BoardPose.UpdateRiderAlignment`: the rider's height comes from the rig's rest bones | `RIDER.riderDrop` −0.02 fixed | port gap | bring over, **not ported** (the bear needs its own alignment anyway) |
| 50 | Rail frame held while any rail state plays, fades included | dropped as soon as the grind ends | port gap | bring over (ported) |
| 51 | Tailslide `RailFrameSwitch`: the rig turns about the rest bone, the board delta goes to its half-turn conjugate | none | port gap | bring over (ported) |
| 52 | Race ghost rider track (d7481c099): replays the animator params, board, roll, lean and soles at 20 Hz | none | 12-01 | not relevant as a feature; worth reading when building remote riders: it is a working "what to send so a skater looks right" list |
| 53 | Rollerblade Skates layer (9e2be2e9b) | none | 11-19 | not relevant (rollerblades only) |
| 54 | Animation FBX mesh strip (e39afe24a) | none | 11-18 | not relevant (Unity import detail) |

## Board pose, deck roll and wheels

| # | Featherless | Web | History | Verdict |
|---|---|---|---|---|
| 55 | `DeckRoll`: rolls the `Board` node only; the trucks stay on the chassis | look.js puts the trucks under the roll node too | port gap | bring over (ported: `Trucks` moved to a `TrucksFrame`) |
| 56 | Deck roll from `EffectiveSteer` and the yaw rate about the board's up; zero in a ballistic launch | raw stick, world yaw rate, no launch cut | port gap | bring over (ported) |
| 57 | `RiderLean` keeps the head level | the head leans with the body | port gap | bring over (ported) |
| 58 | Wheel spin | none | — | unsure (Featherless's skateboard has no WheelSpin either; the new board's separate wheels would allow it) |
| 59 | `BoardDrop` −0.02 | `RIDER.boardDrop` −0.02 | — | keep the web's (identical) |

## Camera

| # | Featherless | Web | History | Verdict |
|---|---|---|---|---|
| 60 | `SkateFramingExtension` heading (Slerp), side-on air target (Slerp 0.7) | lerp-normalize (66.8° instead of 63°) | port gap | bring over (ported: `slerpFlat`) |
| 61 | `WarpCount`: re-frame at once after a teleport | none | e412c8f71 / 0a9fb5633, 11-26 / 11-30 | bring over (ported: `warp()`, **not yet called** by anything) |
| 62 | `HandleMountEdge` and the dynamics extension's snap: the takeoff memory is reset and the speed FOV snaps on a fresh mount | kept the last ride's | port gap | bring over (ported) |
| 63 | Follow offset (0, 2.2, −5.5), damping 1 / 3, screen y 0.1, aim damping 0.1, FOV 45, blend 0.5 | same numbers | — | keep the web's (identical) |
| 64 | Cinemachine 3 `ScreenPosition` (±0.5 is the screen edge) | read as a share of the screen | — | unsure (put both side by side at one pose to settle it) |
| 65 | Cinemachine position damping and the extension's own smoothing both act | the web applies both | — | unsure (same test as row 64; it may be double damping) |
| 66 | Side-on air: which side the camera swings to | the web picks the mirrored side | — | unsure (mirror-world sign; settle it in play by comparing a left-hand quarterpipe) |
| 67 | Boost FOV kick (50ea90e2b) | none | 11-16 | not relevant (no boosts yet) |
| 68 | Far plane 5000 → 200 (e8fb40338) | the web's own | 11-17 | not relevant (scene-specific) |

## Audio

| # | Featherless | Web | History | Verdict |
|---|---|---|---|---|
| 69 | `SkateboardAudioData` roll levels: not serialized, so the C# defaults 1 / 1 | 0.55 / 0.9 (the rollerblades' asset) × 2 in code | port slip | bring over (ported: 1 / 1, the ×2 removed) |
| 70 | `_grindBySpeed` curve (0, 0.4) to (1, 1), flat tangents | a straight line | port slip | bring over (ported: smoothstep) |
| 71 | `TryPlayImpact`: min 2, max 10 m/s, cooldown 0.15 s, floor and ceiling normals skipped | impact buffers loaded, never played | 2026-11-06 | bring over (ported) |
| 72 | Impact from `OnCollisionEnter` relative velocity | none | 11-06 | bring over, **not ported** (needs Rapier contact-force events) |
| 73 | `VehicleAudibleRange`: 10 m, checks every 0.33 s, staggered, ×1.15 hysteresis, own board always audible | every board always plays | 557b1f745, 11-25 | bring over (ported; the cut is where the web's roll-off reaches silence) |
| 74 | Push footstep layer (`_pushFootstepIntensity` 0.479) | none | — | bring over, **not ported** (no footstep sounds in the web set) |
| 75 | `_airborneDuck` 0, `_speedReference` 1 | not modelled | — | keep the web's (they are no-ops at these values) |

## Trick scoring

| # | Featherless | Web | History | Verdict |
|---|---|---|---|---|
| 76 | `ActorSkateTrickScoringModule` + `ActorPointsData`: catalog of 10 (Ollie, VertAir, 8 grinds), all `Points` 0, `FirstTimeBonus` 1; a session must be begun | `TrickScorer`: points, combo multiplier, link window, repeat decay, spins, flips | scoring dead since cd24fccb4 (2026-09-22: CollectPointsActivity removed, nothing calls `BeginSession`) | keep the web's (far ahead) |
| 77 | `StepGrind`: a grind counts only after `_minGrindSeconds` 0.15 | counted at contact; only the bonus waits for 0.15 s | port gap | bring over (ported in `tricks.js`) |
| 78 | One payment per grind, no cap | pays per second without limit | — | unsure (design call: should a 20 s grind pay without limit?) |
| 79 | `FirstTimeBonus` 1: a trick pays extra the first time it is done in a session | none | — | unsure (design call; worth it for "new trick!" moments) |
| 80 | No trick UI | `TrickHud` | — | keep the web's |

## Input

| # | Featherless | Web | History | Verdict |
|---|---|---|---|---|
| 81 | One stick plus jump; charge on hold; buffered held press | same | 980f23dd4 is cars only | keep the web's (identical) |
| 82 | — | stick-gesture flips while charging | web-only | keep the web's (Lasse's design) |

## Tuning and assets (summary rows; details below)

| # | Featherless | Web | History | Verdict |
|---|---|---|---|---|
| 83 | `InteractableVehicleSkateboard.prefab` numbers | `tuning.js` | 3 differences, see the table | bring over (ported) |
| 84 | Physics step 0.02 s | Rapier default 1/60 | — | bring over (`timestep.patch`, separate) |
| 85 | `SneakySasquatch_Skateboard.fbx` (12-02) | `Skateboard.fbx` (the old board) | 0578d599d | unsure (**Lasse's call**; see Assets) |
| 86 | Old `Skateboard.fbx` kept for SkateHub decor | — | — | not relevant |
| 87 | `Sasquatch_Rig.fbx` changed 2026-11-25 | the web's rig copy | — | not relevant (the bear replaces it) |
| 88 | Statics reset (18d87189d) | — | 11-20 | not relevant (Unity domain reload) |

---

## Tuning side by side

These tables cover every key in the web's `tuning.js` (fa6d1a2):

- **Web**: the web's value.
- **Featherless now**: "same" when the prefab or asset value matches.
- **Patched**: the value after `changes.patch`.

The tables were generated from the two `tuning.js` files. The Featherless column was checked by hand against a dump of the prefab now and at the port commit (e30893079). Every DRIVE, PUMP, OLLIE, GRIND, CAMERA and RIDER value was compared. AUDIO and TRICKS are covered in the notes below the tables.

Three values differ, and only three: `OLLIE.maxChargeTime`, `AUDIO.rollLevel` and `AUDIO.chargeRollLevel`.

Differences that are not knobs:

- the grind-by-speed curve (a straight line where Featherless has a smoothstep);
- the impact numbers, which the web lacked, now added;
- the physics step.

Featherless-only audio values not in the web:

- `_maxAudibleDistance` 10;
- `_airborneDuck` 0;
- `_speedReference` 1;
- `_pushFootstepIntensity` 0.479.

The TRICKS group is web-only. Its Featherless column reads n/a.

#### DRIVE (Featherless source: InteractableVehicleSkateboard.prefab, ActorVehicleSkateDriveModule)

| Key | Knob | Web (fa6d1a2) | Featherless now | Patched | |
|---|---|---|---|---|---|
| `rideHeight` | Hover: ride height (anchor to ground) | 0.16 m | same | 0.16 m |  |
| `groundSnap` | Hover: extra ground search below ride height | 0.3 m | same | 0.3 m |  |
| `castStartHeight` | Hover: probe starts this far above each anchor | 0.25 m | same | 0.25 m |  |
| `hoverSpring` | Hover: spring (N per m) | 9000 | same | 9000 |  |
| `hoverDamper` | Hover: damper (N per m/s) | 900 | same | 900 |  |
| `contactOnlySprings` | Hover: springs only push from ride height down | true | same | true |  |
| `surfaceRelativeProbe` | Hover: probe along the board, not world down | true | same | true |  |
| `probeAlongUprightTarget` | Hover: probe along last tick's upright target | true | same | true |  |
| `centerControlNormal` | Normal: one centre ray (not the probe average) | true | same | true |  |
| `centerNormalEdgeGuard` | Normal: edge guard | true | same | true |  |
| `loadWeightedNormal` | Normal: load-weighted, crease handling | true | same | true |  |
| `hardFloor` | Hard floor (anti-clip) | true | same | true |  |
| `penetrationSkin` | Hard floor: skin | 0.02 m | same | 0.02 m |  |
| `restitution` | Hard floor: bounce | 0 | same | 0 |  |
| `baumgarte` | Hard floor: push out (share of the gap per tick) | 0.2 | same | 0.2 |  |
| `maxDepenetrationSpeed` | Hard floor: push out at most | 3 m/s | same | 3 m/s |  |
| `bodySweepBackstop` | Hard floor: deck sweep backstop | true | same | true |  |
| `accelerateForce` | Throttle: acceleration (continuous fallback only) | 64 m/s² | same | 64 m/s² |  |
| `topSpeed` | Throttle: top speed | 7.5 m/s | same | 7.5 m/s |  |
| `brakeForce` | Brake: deceleration | 8 m/s² | same | 8 m/s² |  |
| `brakeOnlyStraightBack` | Brake: only when pulled straight back | true | same | true |  |
| `brakeFullAngle` | Brake: full inside this angle off straight back | 25 ° | same | 25 ° |  |
| `brakeFadeAngle` | Brake: none past this angle | 60 ° | same | 60 ° |  |
| `reverseFactor` | Throttle: share of power in reverse | 1 | same | 1 |  |
| `rollingDrag` | Coast: rolling drag | 1.5 m/s² | same | 1.5 m/s² |  |
| `overspeedDrag` | Coast: slowdown above top speed (per m/s over) | 0.25 | same | 0.25 |  |
| `dragFreeOnTransitions` | Coast: no drag on steep transitions | true | same | true |  |
| `carveMomentumPreservation` | Coast: steering keeps momentum (0-1) | 1 | same | 1 |  |
| `airControl` | Air: control authority | 1 | same | 1 |  |
| `airGravityScale` | Air: gravity multiplier | 1.6 | same | 1.6 |  |
| `continuousThrottleFallback` | Throttle: continuous (off = pushes come from the pump) | false | same | false |  |
| `turnRate` | Carve: turn rate at speed | 150 °/s | same | 150 °/s |  |
| `carveReferenceSpeed` | Carve: full authority from this speed | 3.5 m/s | same | 3.5 m/s |  |
| `standingTurnRate` | Carve: pivot rate standing | 200 °/s | same | 200 °/s |  |
| `yawResponsiveness` | Carve: how hard yaw chases the target | 12 | same | 12 |  |
| `continuousTurnCurve` | Carve: one smooth curve from standing to carving | true | same | true |  |
| `highSpeedTurnRate` | Carve: turn rate at high speed | 60 °/s | same | 60 °/s |  |
| `highSpeedReference` | Carve: high speed | 12 m/s | same | 12 m/s |  |
| `maintainAirSpin` | Air: the stick spins the board | true | same | true |  |
| `airYawRate` | Air: spin rate at full stick | 270 °/s | same | 270 °/s |  |
| `airYawResponsiveness` | Air: spin response | 10 | same | 10 |  |
| `airYawSettle` | Air: spin settles when released | 4 | same | 4 |  |
| `lowSpeedHeadingAssist` | Assist: low-speed heading assist | true | same | true |  |
| `assistMaxSpeed` | Assist: fades out by this speed | 3.5 m/s | same | 3.5 m/s |  |
| `assistTurnRate` | Assist: pivot rate | 450 °/s | same | 450 °/s |  |
| `assistTurnErrorAngle` | Assist: full pivot past this error | 40 ° | same | 40 ° |  |
| `assistGripRelease` | Assist: grip released off the scoot | 1 | same | 1 |  |
| `assistFakieFlip` | Assist: a near-180 push switches stance | true | same | true |  |
| `assistFakieFlipAngle` | Assist: switch stance past this turn | 135 ° | same | 135 ° |  |
| `assistFakieFlipCooldown` | Assist: switch cooldown | 0.35 s | same | 0.35 s |  |
| `grip` | Grip: sideways bite | 30 | same | 30 |  |
| `slopeMomentumRetention` | Ramps: momentum kept into a slope (0-1) | 1 | same | 1 |  |
| `slopeMomentumMinAngle` | Ramps: momentum from this tilt | 15 ° | same | 15 ° |  |
| `surfaceStick` | Ramps: stick to steep transitions (0-1) | 1 | same | 1 |  |
| `surfaceStickMinAngle` | Ramps: stick from this tilt | 35 ° | same | 35 ° |  |
| `steepRideCountsAsLoaded` | Ramps: riding a pipe wall counts as ground | true | same | true |  |
| `unmarkedSurfaceLimits` | Walls: unmarked steep surfaces are walls | true | same | true |  |
| `groundAlignMaxAngle` | Walls: steepest unmarked slope the board leans into | 40 ° | same | 40 ° |  |
| `maxClimbAngle` | Walls: steepest unmarked slope to push up | 45 ° | same | 45 ° |  |
| `climbFadeStartAngle` | Walls: pushing up weakens from | 35 ° | same | 35 ° |  |
| `landingAlignMaxAngle` | Walls: ignore steeper unmarked landings | 55 ° | same | 55 ° |  |
| `wallGlance` | Walls: glance along instead of stopping | true | same | true |  |
| `wallGlanceMaxAngle` | Walls: steepest hit that glances | 70 ° | same | 70 ° |  |
| `wallAlignTolerance` | Walls: swing ends within | 2 ° | same | 2 ° |  |
| `wallAlignGain` | Walls: swing rate per degree | 8 | same | 8 |  |
| `wallAlignMaxRate` | Walls: fastest swing | 360 °/s | same | 360 °/s |  |
| `wallHugDistance` | Walls: hug distance | 0.6 m | same | 0.6 m |  |
| `transitionPump` | Pipes: auto-pump toward the lip | true | same | true |  |
| `transitionPumpNeedsInput` | Pipes: pump only while pushing along travel | true | same | true |  |
| `pumpAccel` | Pipes: pump acceleration | 3.5 m/s² | same | 3.5 m/s² |  |
| `pumpApexMargin` | Pipes: clear the lip by | 1.5 m | same | 1.5 m |  |
| `pumpMinAngle` | Pipes: pump from this tilt | 18 ° | same | 18 ° |  |
| `pumpMinSpeed` | Pipes: pump from this speed | 0.5 m/s | same | 0.5 m/s |  |
| `pumpMaxSpeed` | Pipes: never pump past | 18 m/s | same | 18 m/s |  |
| `uprightSpring` | Upright: spring | 250 | same | 250 |  |
| `uprightDamper` | Upright: damper | 30 | same | 30 |  |
| `airborneUprightFactor` | Upright: spring share in the air | 0.3 | same | 0.3 |  |
| `groundAlign` | Upright: align to the slope (0-1) | 1 | same | 1 |  |
| `landingAnticipation` | Upright: align to the landing on the way down | true | same | true |  |
| `landingProbeDistance` | Upright: landing probe length | 8 m | same | 8 m |  |
| `landingAlign` | Upright: tilt toward the landing (0-1) | 0.505 | same | 0.505 |  |
| `leanIntensity` | Lean: bank into carves (chassis) | 0 | same | 0 |  |
| `maxLeanAngle` | Lean: max bank | 28 ° | same | 28 ° |  |
| `leanSmoothness` | Lean: smoothness | 9 | same | 9 |  |
| `allowFakie` | Fakie: allowed | true | same | true |  |
| `fakieFlipSpeed` | Fakie: stance flips past this speed | 0.6 m/s | same | 0.6 m/s |  |
| `resolveLandingHeading` | Landing resolve: spin onto regular or fakie | true | same | true |  |
| `resolveMinAirTime` | Landing resolve: min air time | 0.25 s | same | 0.25 s |  |
| `resolveMinSpeed` | Landing resolve: min speed | 1 m/s | same | 1 m/s |  |
| `resolveAlignTolerance` | Landing resolve: aligned within | 25 ° | same | 25 ° |  |
| `resolveSpinThreshold` | Landing resolve: continue a spin above | 9999 °/s | same | 9999 °/s |  |
| `resolveMaxRate` | Landing resolve: max rate | 270 °/s | same | 270 °/s |  |
| `resolveGain` | Landing resolve: gain | 3 | same | 3 |  |
| `resolveResponsiveness` | Landing resolve: response | 12 | same | 12 |  |
| `resolveMaxDuration` | Landing resolve: at most | 1 s | same | 1 s |  |
| `tuckWhileCharging` | Tuck: holding the ollie charge tucks | true | same | true |  |
| `tuckRollingDragScale` | Tuck: rolling drag share | 0.3 | same | 0.3 |  |
| `tuckOverspeedDragScale` | Tuck: overspeed drag share | 0.4 | same | 0.4 |  |
| `tuckDownhillBoost` | Tuck: extra downhill pull | 0.5 | same | 0.5 |  |
| `tuckTurnRateScale` | Tuck: turn rate share | 0.6 | same | 0.6 |  |
| `tuckYawResponsivenessScale` | Tuck: turn response share | 0.7 | same | 0.7 |  |
| `tuckBlendRate` | Tuck: blend rate | 8 1/s | same | 8 1/s |  |
| `mass` | Chassis: mass | 75 kg | same | 75 kg |  |
| `comY` | Chassis: centre of mass height | -0.25 m | same | -0.25 m |  |

#### PUMP (Featherless source: prefab, ActorVehicleSkatePumpModule)

| Key | Knob | Web (fa6d1a2) | Featherless now | Patched | |
|---|---|---|---|---|---|
| `pumpImpulse` | Push: impulse | 3.6 m/s | same | 3.6 m/s |  |
| `topSpeedFraction` | Push: cap as share of top speed | 1 | same | 1 |  |
| `kickStart` | Kick start: first push at once | true | same | true |  |
| `kickStartMaxSpeed` | Kick start: below this speed | 1.5 m/s | same | 1.5 m/s |  |
| `kickStartImpulseScale` | Kick start: impulse share | 1 | same | 1 |  |
| `kickStartCooldown` | Kick start: cooldown | 0.4 s | same | 0.4 s |  |
| `softPush` | Push: spread over a window, fading toward the cap | true | same | true |  |
| `pushDuration` | Push: window | 0.3 s | same | 0.3 s |  |
| `minPushScale` | Push: share at the cap | 0.2 | same | 0.2 |  |
| `overspeedDecay` | Overspeed decay while pushing | true | same | true |  |
| `overspeedDecayRate` | Overspeed decay rate | 1.2 | same | 1.2 |  |
| `throttleDeadzone` | Push: stick dead zone | 0.15 | same | 0.15 |  |
| `maxTransitionTilt` | Push: not on transitions steeper than | 18 ° | same | 18 ° |  |
| `intentSmoothing` | Push loop: intent smoothing | 12 | same | 12 |  |
| `pumpSpeedAtStandstill` | Push loop: clip speed standing | 2 | same | 2 |  |
| `pumpSpeedAtTopSpeed` | Push loop: clip speed at top speed | 1 | same | 1 |  |
| `pumpSpeedSmoothing` | Push loop: clip speed smoothing | 8 | same | 8 |  |
| `effortFadeStart` | Push effort: fades from this share of the cap | 0.6 | same | 0.6 |  |
| `effortRiseRate` | Push effort: rise rate | 8 | same | 8 |  |
| `effortFallRate` | Push effort: fall rate | 3 | same | 3 |  |

#### OLLIE (Featherless source: prefab, ActorVehicleOllieModule (+ vert pop))

| Key | Knob | Web (fa6d1a2) | Featherless now | Patched | |
|---|---|---|---|---|---|
| `maxChargeTime` | Ollie: full charge after | 0.7 s | 0.5 (prefab _maxChargeTime, df6cfe35b 2026-11-30 (was 0.7 at port)) | 0.5 s | **differs** |
| `minJumpUp` | Ollie: pop at no charge | 3 m/s | same | 3 m/s |  |
| `maxJumpUp` | Ollie: pop at full charge | 5.5 m/s | same | 5.5 m/s |  |
| `jumpForward` | Ollie: forward push | 2 m/s | same | 2 m/s |  |
| `ollieMaxGroundAngle` | Ollie: steepest ground | 75 ° | same | 75 ° |  |
| `jumpCooldown` | Ollie: cooldown | 0.4 s | same | 0.4 s |  |
| `postGrindLockout` | Ollie: not this soon after a grind | 0.4 s | same | 0.4 s |  |
| `bufferHeldPress` | Ollie: a held button charges as soon as it can | true | same | true |  |
| `chargePoseDelay` | Ollie: crouch pose after | 0.05 s | same | 0.05 s |  |
| `airbornePoseDelay` | Air pose after unloaded for | 0.15 s | same | 0.15 s |  |
| `landingPoseLead` | Landing pose: this long before touchdown | 0.25 s | same | 0.25 s |  |
| `hardLandingSpeed` | Landing: hard from this speed into the board | 6 m/s | same | 6 m/s |  |
| `landingClipLead` | Landing clip: picked this long before touchdown | 0.1 s | same | 0.1 s |  |
| `vertEnabled` | Vert pop: on | true | same | true |  |
| `requireMarkedTransition` | Vert pop: only off marked transitions | true | same | true |  |
| `vertMinAngle` | Vert pop: arms on walls this steep | 40 ° | same | 40 ° |  |
| `vertFlatAngle` | Vert pop: the lip is flatter than | 30 ° | same | 30 ° |  |
| `vertGrace` | Vert pop: grace after the wall | 0.35 s | same | 0.35 s |  |
| `vertMinUpSpeed` | Vert pop: min climb speed | 0.5 m/s | same | 0.5 m/s |  |
| `vertMinClimb` | Vert pop: min climb | 1 m | same | 1 m |  |
| `vertToVertical` | Vert pop: share of speed that becomes up | 1 | same | 1 |  |
| `vertBoost` | Vert pop: boost | 1.2 | same | 1.2 |  |
| `vertMaxAirHeight` | Vert pop: highest air above the lip | 2.5 m | same | 2.5 m |  |
| `vertFizzleClearHeight` | Vert pop: a fizzle ends at | 0.15 m | same | 0.15 m |  |
| `vertZeroSpinOnLanding` | Vert pop: stop spin on landing | true | same | true |  |
| `vertPlainGravityPop` | Vert pop: plain gravity | true | same | true |  |

#### GRIND (Featherless source: prefab, ActorVehicleGrindModule)

| Key | Knob | Web (fa6d1a2) | Featherless now | Patched | |
|---|---|---|---|---|---|
| `deckHalfX` | Detect: deck half width | 0.12 m | same | 0.12 m |  |
| `deckHalfY` | Detect: deck half height | 0.04 m | same | 0.04 m |  |
| `deckHalfZ` | Detect: deck half length | 0.4 m | same | 0.4 m |  |
| `castStartHeight` | Detect: sweep starts above the chassis | 0.11 m | same | 0.11 m |  |
| `castDistance` | Detect: grab reach below | 0.05 m | same | 0.05 m |  |
| `minTopNormalDot` | Detect: top normal at least | 0.789 | same | 0.789 |  |
| `reattachCooldown` | Detect: cooldown | 0.4 s | same | 0.4 s |  |
| `incomingDistance` | Detect: incoming reach in the air | 0.6 m | same | 0.6 m |  |
| `railSnapStiffness` | Slide: snap to the rail | 25 | same | 25 |  |
| `targetSpeed` | Slide: target speed | 8 m/s | same | 8 m/s |  |
| `acceleration` | Slide: acceleration | 10 m/s² | same | 10 m/s² |  |
| `slopeSpeedInfluence` | Slide: downhill adds | 8 | same | 8 |  |
| `minSpeed` | Slide: min speed | 1.5 m/s | same | 1.5 m/s |  |
| `grindBoost` | Slide: boost when entering fast | 0.1 | same | 0.1 |  |
| `entrySpeedRetention` | Slide: keep the entry speed | true | same | true |  |
| `entrySpeedDecay` | Slide: entry speed decays | 0.5 m/s² | same | 0.5 m/s² |  |
| `boostMinSpeedFraction` | Slide: boost from this share of top speed | 0.8 | same | 0.8 |  |
| `maxApproachAngle` | Entry: steepest approach to grind | 65 ° | same | 65 ° |  |
| `crossHopUpSpeed` | Entry: hop over a rail crossed square | 3.2 m/s | same | 3.2 m/s |  |
| `crossHopMinSpeed` | Entry: hop from this speed | 3 m/s | same | 3 m/s |  |
| `maxRailBendAngle` | Exit: thrown off bends sharper than | 60 ° | same | 60 ° |  |
| `bendLookAheadTime` | Exit: bend look-ahead | 0.1 s | same | 0.1 s |  |
| `bendExitUpSpeed` | Exit: up speed off a bend | 0.5 m/s | same | 0.5 m/s |  |
| `reverseOnObstruction` | Slide: reverse off an obstruction | true | same | true |  |
| `obstructionSpeedFraction` | Slide: obstructed below this share | 0.5 | same | 0.5 |  |
| `obstructionMinSpeed` | Slide: obstruction from this speed | 1.5 m/s | same | 1.5 m/s |  |
| `reverseSpeedFraction` | Slide: speed kept reversing | 0.5 | same | 0.5 |  |
| `attachBlendTime` | Pose: attach blend | 0.15 s | same | 0.15 s |  |
| `exitBlendTime` | Pose: exit blend | 0.15 s | same | 0.15 s |  |
| `contactWeight` | Style: contact weight (deg per m) | 100 | same | 100 |  |
| `pickTolerance` | Style: pick at random within | 5 ° | same | 5 ° |  |
| `chargeJump` | Jump off: hold to charge | true | same | true |  |
| `maxChargeTime` | Jump off: full charge after | 0.35 s | same | 0.35 s |  |
| `minJumpUpSpeed` | Jump off: up speed at no charge | 5 m/s | same | 5 m/s |  |
| `jumpUpSpeed` | Jump off: up speed at full charge | 5 m/s | same | 5 m/s |  |
| `jumpDirectionSpeed` | Jump off: push toward the stick | 1 m/s | same | 1 m/s |  |
| `maxJumpAngle` | Jump off: at most off the rail | 60 ° | same | 60 ° |  |
| `endExitUpSpeed` | Exit: up speed off the end | 1.3 m/s | same | 1.3 m/s |  |
| `directionDeadzone` | Jump off: stick dead zone | 0.2 | same | 0.2 |  |
| `surfaceOffset` | Rail: ride this far over the centre line | 0.1 m | same | 0.1 m |  |
| `minGrindSeconds` | Score: a grind counts after | 0.15 s | same | 0.15 s |  |
| `jumpAssist` | Jump assist: bend an ollie onto a rail the rider goes for | (none) | true | true | added |
| `assistReach` | Jump assist: reach with intent (stick or heading) | (none) | 1 m | 1 m | added |
| `assistNeutralReach` | Jump assist: reach riding alongside, stick left alone | (none) | 0.35 m | 0.35 m | added |
| `assistMaxApproachAngle` | Jump assist: squarest approach helped | (none) | 45 ° | 45 ° | added |
| `assistAcceleration` | Jump assist: strongest sideways push | (none) | 15 m/s² | 15 m/s² | added |
| `assistMaxLift` | Jump assist: most extra height | (none) | 0.25 m | 0.25 m | added |
| `assistStickThreshold` | Jump assist: stick across the rail that counts | (none) | 0.5 | 0.5 | added |
| `assistHeadingAngle` | Jump assist: travel turned toward/away counts from | (none) | 5 ° | 5 ° | added |
| `assistMinSpeed` | Jump assist: no help below this flat speed | (none) | 2 m/s | 2 m/s | added |
| `assistEndMargin` | Jump assist: no help this close to a rail end | (none) | 0.3 m | 0.3 m | added |
| `assistDebugLog` | Jump assist: log each decision (console) | (none) | false | false | added |

#### CAMERA (Featherless source: SkateFramingExtension / CinemachineFollow on the skate camera)

| Key | Knob | Web (fa6d1a2) | Featherless now | Patched | |
|---|---|---|---|---|---|
| `followBack` | Follow: behind the target | 5.5 m | same | 5.5 m |  |
| `followUp` | Follow: above the target | 2.2 m | same | 2.2 m |  |
| `positionDamping` | Follow: position damping | 1 s | same | 1 s |  |
| `rotationDamping` | Follow: rotation damping | 3 s | same | 3 s |  |
| `screenY` | Aim: target this far up the screen (-1..1) | 0.1 | same | 0.1 |  |
| `aimDamping` | Aim: damping | 0.1 s | same | 0.1 s |  |
| `fov` | Lens: field of view | 45 ° | same | 45 ° |  |
| `speedFovWiden` | Dynamics: FOV widens at speed | 7 ° | same | 7 ° |  |
| `fovSpeedReference` | Dynamics: full widen at | 12 m/s | same | 12 m/s |  |
| `fovSmoothness` | Dynamics: FOV smoothness | 3 | same | 3 |  |
| `headingSmoothness` | Framing: heading smoothness | 5 | same | 5 |  |
| `minHeadingSpeed` | Framing: follow travel above | 1.5 m/s | same | 1.5 m/s |  |
| `lookAhead` | Framing: look ahead | true | same | true |  |
| `lookAheadDistance` | Framing: look ahead distance | 2 m | same | 2 m |  |
| `lookAheadSpeedReference` | Framing: full look ahead at | 10 m/s | same | 10 m/s |  |
| `lookAheadSmoothness` | Framing: look ahead smoothness | 8 | same | 8 |  |
| `airLookAheadFactor` | Framing: look ahead in the air | 1 | same | 1 |  |
| `airVerticalFollow` | Framing: vertical follow in the air | 1 | same | 1 |  |
| `groundVerticalFollow` | Framing: vertical follow on the ground | 25 | same | 25 |  |
| `airDescendVerticalFollow` | Framing: vertical follow falling | 8 | same | 8 |  |
| `maxVerticalLag` | Framing: vertical lag at most | 1.2 m | same | 1.2 m |  |
| `verticalFollowSettle` | Framing: vertical follow settles | 8 | same | 8 |  |
| `transitionCamera` | Pipe air: swing side-on | true | same | true |  |
| `transitionMinTilt` | Pipe air: takeoff tilt at least | 30 ° | same | 30 ° |  |
| `transitionMinUpSpeed` | Pipe air: takeoff up speed at least | 2 m/s | same | 2 m/s |  |
| `transitionMinAirTime` | Pipe air: after this much air | 0.15 s | same | 0.15 s |  |
| `landingGroundedTime` | Pipe air: holds this long after landing | 0.12 s | same | 0.12 s |  |
| `sideOnAmount` | Pipe air: side-on amount | 0.7 | same | 0.7 |  |
| `sideOnSmoothness` | Pipe air: swing smoothness | 4 | same | 4 |  |
| `transitionVerticalFollow` | Pipe air: vertical follow | 1.5 | same | 1.5 |  |
| `transitionPullBack` | Pipe air: pull back | 4 m | same | 4 m |  |
| `transitionFovWiden` | Pipe air: FOV widen | 8 ° | same | 8 ° |  |
| `externalSmoothness` | Pipe air: blend smoothness | 1 | same | 1 |  |
| `grindFraming` | Grind: frame the rail | false | same | false |  |
| `grindPullIn` | Grind: pull in | 2 m | same | 2 m |  |
| `blendSeconds` | Mount: camera blend | 0.5 s | same | 0.5 s |  |

#### RIDER (Featherless source: RiderPose, BoardPose, DeckRoll, RiderLean, RiderBlendBridge on the prefab)

| Key | Knob | Web (fa6d1a2) | Featherless now | Patched | |
|---|---|---|---|---|---|
| `mountSeconds` | Mount: hop onto the board | 0.5 s | same | 0.5 s |  |
| `mountArc` | Mount: hop height | 0.25 m | same | 0.25 m |  |
| `dismountSpeed` | Dismount: below this speed | 10 m/s | same | 10 m/s |  |
| `boardDrop` | Board: model below the chassis | -0.02 m | same | -0.02 m |  |
| `riderDrop` | Rider: root below the chassis | -0.02 m | same | -0.02 m |  |
| `maxRollAngle` | Deck roll: max | 17 ° | same | 17 ° |  |
| `rollSteerWeight` | Deck roll: from steer | 1 | same | 1 |  |
| `rollYawRateWeight` | Deck roll: from yaw rate | 0.35 | same | 0.35 |  |
| `rollYawRateReference` | Deck roll: yaw rate reference | 120 °/s | same | 120 °/s |  |
| `rollSmoothness` | Deck roll: smoothness | 10 | same | 10 |  |
| `maxLeanAngle` | Rider lean: max | 40 ° | same | 40 ° |  |
| `leanSteerWeight` | Rider lean: from steer | 1 | same | 1 |  |
| `leanYawRateWeight` | Rider lean: from yaw rate | 0.35 | same | 0.35 |  |
| `leanSmoothness` | Rider lean: smoothness | 10 | same | 10 |  |
| `lookAlongTravel` | Look: head looks along travel | true | same | true |  |
| `lookDistance` | Look: this far ahead | 6 m | same | 6 m |  |
| `lookHeadWeight` | Look: head weight | 0.8 | same | 0.8 |  |
| `lookBodyWeight` | Look: body weight | 0.2 | same | 0.2 |  |
| `lookMaxYaw` | Look: max yaw | 110 ° | same | 110 ° |  |
| `lookMaxPitch` | Look: max pitch | 35 ° | same | 35 ° |  |
| `stanceBlendSeconds` | Fakie: stance blend | 0.25 s | same | 0.25 s |  |
| `speedReference` | Blend bridge: speed reference | 8 m/s | same | 8 m/s |  |

#### AUDIO (Featherless source: SkateboardAudioData.asset + ActorSkateboardAudioModule)

| Key | Knob | Web (fa6d1a2) | Featherless now | Patched | |
|---|---|---|---|---|---|
| `volume` | Master volume | 1 | same | 1 |  |
| `rollLevel` | Roll: level | 0.55 | 1 (SkateboardAudioData.asset does not serialize it: C# default 1. The web's 0.55 is RollerbladeAudioData's) | 1 | **differs** |
| `chargeRollLevel` | Roll: level while charging | 0.9 | 1 (as rollLevel; the web's 0.9 is RollerbladeAudioData's) | 1 | **differs** |
| `rollLevelSmoothing` | Roll: level smoothing | 6 | same | 6 |  |
| `effectSmoothing` | Roll: smoothing | 10 | same | 10 |  |
| `pushBoostAmount` | Push: roll boost | 0.584 | same | 0.584 |  |
| `pushBoostAttack` | Push: boost attack | 31.8 | same | 31.8 |  |
| `pushBoostDecay` | Push: boost decay | 3.52 | same | 3.52 |  |
| `pushSoftSpeed` | Push: soft from this speed | 6 m/s | same | 6 m/s |  |
| `landMinSpeed` | Land: from this impact speed | 1.5 m/s | same | 1.5 m/s |  |
| `landMaxSpeed` | Land: loudest at | 8 m/s | same | 8 m/s |  |
| `landCooldown` | Land: cooldown | 0.08 s | same | 0.08 s |  |
| `impactMinSpeed` | Impact: from this closing speed | (none) | 2 m/s | 2 m/s | added |
| `impactMaxSpeed` | Impact: loudest at | (none) | 10 m/s | 10 m/s | added |
| `impactCooldown` | Impact: cooldown | (none) | 0.15 s | 0.15 s | added |
| `cullAudio` | Cull: silence boards out of earshot | (none) | always on (VehicleAudibleRange, 557b1f745) | true | added |

#### TRICKS (Featherless source: none: web-only (Featherless prices every trick at 0))

| Key | Knob | Web (fa6d1a2) | Featherless now | Patched | |
|---|---|---|---|---|---|
| `flipTricks` | Flip tricks from stick motions while charging | true | n/a | true |  |
| `chargeSteerScale` | Charging: the stick steers this much | 0.35 | n/a | 0.35 |  |
| `chargeNoBrake` | Charging: pulling back does not brake | true | n/a | true |  |
| `gestureWindow` | Motion: read this far back from the release | 0.55 s | n/a | 0.55 s |  |
| `gestureMinStick` | Motion: a direction counts past this deflection | 0.55 | n/a | 0.55 |  |
| `flipSeconds` | Flip: the board turns over in | 0.42 s | n/a | 0.42 s |  |
| `flipCatchHeight` | Flip: board pops up this much more | 0.12 m | n/a | 0.12 m |  |
| `ollie` | Points: ollie | 50 | n/a | 50 |  |
| `flip` | Points: kickflip, heelflip, shove-it | 150 | n/a | 150 |  |
| `varial` | Points: varial flips, 360 shove-it | 250 | n/a | 250 |  |
| `bigFlip` | Points: 360 flip, hardflip, impossible, double flips | 400 | n/a | 400 |  |
| `spin180` | Points: per 180 of spin | 150 | n/a | 150 |  |
| `air` | Points: vert air (plus height) | 200 | n/a | 200 |  |
| `airPerMetre` | Points: per metre over the lip | 150 | n/a | 150 |  |
| `grind` | Points: grind or slide | 150 | n/a | 150 |  |
| `grindPerSecond` | Points: per second on the rail | 100 | n/a | 100 |  |
| `linkWindow` | Combo: link the next trick within | 1.1 s | n/a | 1.1 s |  |
| `repeatDecay` | Combo: a repeated trick is worth this share | 0.5 | n/a | 0.5 |  |

---

## Assets

### The board model

| | Old `Assets/Art/Models/Vehicles/Skateboard.fbx` (the web's) | New `SneakySasquatch_Skateboard.fbx` (0578d599d, 2026-12-02) |
|---|---|---|
| Size | 68.5 KB | 66.9 KB |
| Nodes | `Board`, `Trucks` | `Board`, `Trucks`, `Wheel_01` … `Wheel_04` (separate and pivoted, so they can spin) |
| Pivot and layout | deck-centre pivot, top-level Board + Trucks | rebuilt by `ArtSource/fix_sneaky_skateboard.py` to the same layout: deck-centre pivot, top-level Board + Trucks |
| Import | — | Scale Factor 0.8; `materialImportMode` 0 (no FBX materials, the prefab assigns them) |
| Material names in the FBX | `Cool Brown 05/06`, `Cool Grey 08/09`, `Red 06/07`, `Warm Grey 10` | hex names: `1A1E1E`, `2B3131`, `6E6E6E`, `756696`, `A74242`, `C4936C`, `C9C6A4`, `C9C6A4.001` |
| Wheel spin in Featherless | none | none: the skateboard prefab has no WheelSpin module |
| Featherless status | kept only as SkateHub decor | on all three skateboard prefabs |

What switching the web means:

- **look.js finds its parts by node name** (`Board`, `Trucks`). The new board keeps both names, so the pose and roll code works unchanged. That includes the prepared `TrucksFrame` change.
- **look.js recolours by material name.** The trucks and wheels are recoloured through the old names (`Red 06/07` for the wheels, `Cool Grey 08` and friends for the trucks).
  - The new file's hex names do not match, so the shop's wheel and truck colours would silently stop working until they are remapped.
  - From the colours, `A74242` is likely the red wheels and `C4936C` the deck wood, but this was not checked in a viewer.
- Worse, look.js hides the model's own deck by material name: `Board` meshes using `Warm Grey 10` or `Cool Brown` (look.js line 306). It draws its code-built deck instead. With the new board, both decks would show.
- The deck is rebuilt in code to the old board's measurements (1.2 m popsicle, 2.5 cm thick, grip at 15 cm). Check those against the new deck at Scale Factor 0.8 before swapping.
- The separate wheels make wheel spin possible (row 58). Neither game has it today.
- **Decided 2026-12-03:** Shred Planet uses the new board. Its colours come from the material names (the file stores them as linear values), the model's own deck shows, and the wheels spin as Featherless's scooters' `ActorVehicleWheelSpinModule` does (the skateboard prefab has none). See "Status in Shred Planet".

### Rider and animations

- The clips come from `Sasquatch_Skateboard_Animations.fbx`. Since the port, its `.meta` only changed `materialImportMode` 1 → 0, so the clips and the push events are the same.
- The push event normalized times are 0.6729 (Push_Slow), 0.6649 (Push_Fast), 0.6436 and 0.6463 (the mirrors). The web uses 0.655 for all four.
- The Skateboard animator layer is unchanged since the port.
  - Its `_jumpFakieParam` (`OllieFakie`) and `_mirrorParam` (`BoardMirror`) fields on the prefab are re-serialisations of existing code, not new behaviour.
  - The web's `rider.js` hand-ports the layer as `STATES` and `TRANSITIONS`. Apart from rows 42–45, it matches.
- `Sasquatch_Rig.fbx` changed on 2026-11-25. The cause was not investigated. It is not relevant if Shred Planet's rider is a bear.

**Foot IK pin table (not ported, row 48).** Pins are in the deck's local frame, metres.

| Pin set | Left (Y, Z) | Right (Y, Z) |
|---|---|---|
| CruiseIK | Y −0.163, Z 0.099 | Y +0.257, Z 0.099 |
| FakieCruiseIK | Y −0.257 | Y +0.159 |
| NormalIK (overlay weighted by `PushStance`) | Y −0.163 | Y +0.480 |
| FakieIK (overlay weighted by `FakiePushStance`) | Y +0.387, X −0.033 | Y −0.159 |

- Z is about 0.099 for every pin. The feet lie flat on the deck.
- The pin rotations are local quaternions that were not converted.
- The curves are constant over each clip, so the web would compute them from the state weights instead: `PushStance` = `RightFootRelease` = the push states' weight.

### Sounds

- Same buffers on both sides: roll, push, ollie, land, grind start/loop/end, impact. The web had loaded the impact sounds but never played them; it does now.
- Not in the web: the push footstep layer and per-material grind sounds.

### Skatepark

- Featherless's skating gym (`scene-gym-skating`) and the world's rails are Unity scenes.
- The web's parks are its own (`park.js`, `skatepark/src/parkgen.js`): nothing to port.
- Rails need `railOf(collider)` plus `closestT`, `sample`, `grindRange` and `surfaceOffset`. Transitions need the transition marking.

---

## Tricks: Featherless vs `tricks.js`

| | Featherless | Web `tricks.js` |
|---|---|---|
| Detecting | `ActorSkateTrickScoringModule` steps the ollie state (Ollie, VertAir) and the grind (each style, once it has lasted 0.15 s) | board events: `ollie`, `vertPop`, `flipLanded`, `grindStart`/`grindEnd`, `land`, `vertLanded`, plus air yaw for spins |
| Naming | the catalog's 10 names: Ollie, VertAir and the 8 grind styles | flip names from `flips.js`, "180/360…" spins, "N Air" for vert, `GRIND_NAMES` (Crooked Grind, Smith Grind…) |
| Scoring | catalog `Points` (all 0) + `FirstTimeBonus` 1, added to `ActorPointsData` only inside a session; no session has been begun since 2026-09-22 | per-trick base points, one multiplier step per trick, a 1.1 s link window, repeats worth ×0.5, a per-second grind bonus, height bonus on vert airs, bails |
| Showing | nothing | `TrickHud`: names, base × mult, link bar, banked pop |
| Networked | `ActorPointsData` would be host-owned (money, scores) | local only |

- The web is ahead in every way. The one Featherless rule worth taking is the 0.15 s minimum grind; it is ported.
- Two design questions are open (rows 78–79): cap the per-second grind pay, and add a first-time bonus.
- For Shred Planet's multiplayer, scores are host-decided state in Featherless's rules. The web's scorer is purely local.

---

## Coverage: what was compared, and how closely

**Compared line by line:**
- `drive.js` against `ActorVehicleSkateDriveModule`.
- `pump.js` against `ActorVehicleSkatePumpModule`.
- `ollie.js` against `ActorVehicleOllieModule`.
- `grind.js` against `ActorVehicleGrindModule` (plus `.JumpAssist.cs`, which was ported in full).
- `camera.js` against `SkateFramingExtension` and the camera module.
- `audio.js` against `ActorSkateboardAudioModule` and `SkateboardAudioData.asset`.
- Every tuning number against the prefab, both now and at e30893079.

These were done by four parallel readers plus my own reading of each hunk I changed.

**Compared function by function, sampled inside:**
- `rider.js` against `RiderPose`, `BoardPose`, `DeckRoll`, `RiderLean`, `RiderBlendBridge` and the animator controller.
- `look.js`'s node handling.

**History:** every Featherless commit touching skate code since 2026-11-09 (git log over the vehicle, camera, audio and animation folders) was read.

**Read, not compared:**
- `flips.js`, `stickers.js` and look.js's design code: web-only, kept.
- `chassis.js`: read in full for the physics-step question, but it has no single C# twin; it is Unity's Rigidbody semantics.
- `park.js` and `rail.js`: only their APIs.
- The skatepark's other files: only `main.js` and its loop.

**Not checked at all:**
- the new board in a viewer (the material-to-part mapping);
- the `Sasquatch_Rig.fbx` change;
- the foot pin rotations;
- Cinemachine 3's `ScreenPosition` semantics (rows 64–66).

**Nothing prepared here has been run in a browser.** The prepared changes are checked by `node --check`, and by applying `changes.patch` to the pristine files and comparing byte for byte. Each change's manual test is in `NOTES.md`.
