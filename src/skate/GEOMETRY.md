# What the board needs from the ground

The contract between the planet's poured and shaped ground (src/shared/world, src/world) and the vendored skateboard
(src/skate). Every number is the board's as it is today. Measured ones come from test pieces built in code in the yard
(`dev/yard.html?lab=1`, dev/yardLab.ts); the rest are read off the code, with the file and line.

**Status** (2026-12-03, updated as it is measured; reread it):

| Section | Status |
|---|---|
| 1. Tagging (names, `_NN`, topY) | read from code |
| 2. Transitions (radius, height, lip, pump, vert pop) | measured |
| 3. Lips curved in plan (bowl corners) | measured, board fixed |
| 4. Coping and curbs as rails | measured; the carve grind added |
| 5. Berms and banks | measured |
| 6. Rollers and pumping | measured (no pumping on rollers in the board) |
| 7. Descents, kickers, gaps, drops | measured |
| 8. Seams, triangles, colliders | measured |
| 9. Board changes for the planet | done, smoke-checked (tools/smoke/yard.mjs, yard-lab) |

## 1. Tagging

The board asks the park two things about a collider its probes or sweeps touch (board.js `surfaceOf`, `railOf`):

- `surfaceOf(collider)` → `{ name, transition: { launchBoostScale, name } | null, topY }` (park.js:66). Planet:
  src/world/PlanetPark.ts.
- `railOf(collider)` → a `Rail` (rail.js) or null.

**The `_NN` suffix is NOT a lip angle.** `SPVERT_<name>_<NN>` makes a transition whose `launchBoostScale` is NN/100
(park.js:60-66): the vert pop's up speed is multiplied by it, and so is its cap (ollie.js:290-294). Upstream's
pieces: `QuarterPipeSmall_90` (0.9), `QuarterPipeBig_120` (1.2), `Rollers_45` (0.45). Use **100** for an ordinary
bowl or quarter pipe; 120 for a big wall that should throw higher; 45 for rollers you do not want to launch off.

What being a transition (any SPVERT_) changes, read from the code:
- The **transition pump** only runs on a transition (drive.js:544, `unmarkedSurfaceLimits`), on ground tilted at
  least 18° (`pumpMinAngle`), while the stick pushes along travel.
- The **vert pop** only arms on a transition (ollie.js:242, `requireMarkedTransition`) tilted 40° or more
  (`vertMinAngle`).
- **Steep unmarked ground is a wall**: on unmarked ground steeper than 40° the board does not lean in
  (`groundAlignMaxAngle`), it cannot push up past 45° (`maxClimbAngle`), and a landing steeper than 55° is ignored
  (`landingAlignMaxAngle`, drive.js:815). So every ridable surface steeper than about 35° must be tagged SPVERT_.
- **Pushing stops** on a transition steeper than 18° (pump.js `onSteepTransition`, `PUMP.maxTransitionTilt`), and
  there is no rolling drag / overspeed bleed on ground tilted past 20-45° (drive.js:671, transitionDragFade).

**`topY`** is read every tick by the transition pump (drive.js:322-323: the highest `topY` of the surfaces the probes
touch) and nowhere else. The pump pushes along travel until the board's energy height (y + v²/2g) reaches
`topY + 1.5 m` (`pumpApexMargin`, drive.js:551). So `topY` must be the height of **the lip the board is riding
toward**, in the board's frame. Too low: the pump gives up early and the board does not reach the coping. Too high:
the pump keeps pushing and the board flies higher (capped by the vert pop at 2.5 m × boost above the lip). One top
point per collider is wrong for a bowl on a planet (see section 2, "topY on a planet").

## 2. Transitions

Measured (dev/yardLab.ts `quarterPipe`, 8 m wide, circular transition of radius R up to a lip angle, a 3 m deck;
the board pushed in with the stick held along travel, reaching the foot at 7.6-8.3 m/s; boost 100):

| R (m) | lip 60° | lip 75° | lip 90° |
|---|---|---|---|
| 1.5 | H 0.75: no pop, rolls out onto the deck | H 1.11: no pop, comes back down | H 1.5: pops (0.7 m air), lands in |
| 2 | H 1.0: pops 1.3-1.5 m, lands in | H 1.48: pops 0.8-1.2 m, lands in | H 2.0: **no pop**, comes back |
| 3 | H 1.5: pops 1.7 m, lands in (touches the deck at 8 m/s) | H 2.22: pops 1.3 m, lands in | H 3.0: pops only at 8 m/s (0.8 m) |
| 4 | H 2.0: pops 1.9 m, touches the deck | H 2.96: pops 1.9 m, lands in | H 4.0: pops only at 8 m/s |
| 6 | H 3.0: pops 2.0 m, touches the deck | H 4.45: pops 1.2-1.9 m, lands in | H 6.0: never reaches the lip |

"Pops" = a `vertPop` event, then `vertLanded`, and the board comes back down the wall (back across the foot at
6-10 m/s: the transition pump more than repays the climb). No impacts in any run.

**Build to:** R 2-4 m, lip 70-80°, height 1.5-3 m (H = R(1 - cos lip)). That is upstream's quarter pipes' range.
- A lip under about 65° throws the board over the coping onto the deck now and then (the air keeps some outward
  speed). Over 85° the pop is unreliable: it needs more speed than a push gives.
- The pop needs about 1 m of climb on wall steeper than 40° (`vertMinClimb`, `vertMinAngle`): a transition under
  about 1.3 m high does not pop at all, it is a bank.
- The pop's height above the lip is capped at 2.5 m × boost (`vertMaxAirHeight`); in practice 1.2-2 m.

**Facing walls (half pipe, two of the quarter pipes above over a flat F):** with the stick held along travel the board
goes wall to wall and pops on every wall with no loss: the speed across the flat stays 7.4-8.6 m/s pass after pass,
for F = 0, 1, 2, 3, 4 and 8 m (R 2-4, lip 60-85°). The flat is free; any length from 0 works. Let go of the stick and
the pump stops: 4.2, then 3.0 m/s, no pops (the transition pump needs the stick along travel, drive.js:541).

**topY wrong by a margin** (R 3, lip 75°, F 3): topY 0.5 m or 1 m too low gives lower airs (1.2 m instead of 1.6 m)
and nothing breaks; 0.5 m too high gives slightly higher airs. Keep `topY` within ±0.5 m of the lip the board is
heading for. A surface may now give `topYAt(point)` instead (section 1): see below.

**topY on a planet:** one top point per collider is wrong by the planet's drop over the distance: d²/(2·R_planet), so
0.5 m at 10 m on a 100 m planet. Within ±0.5 m it does not matter (above). For a bowl wider than about 20 m, give each
wall segment its own collider, or give the surface a `topYAt(p)` (the board calls it with the probe's hit point, in the
board's frame, if it is there; otherwise it reads `topY`).

## 3. Lips curved in plan

Measured (dev/yardLab.ts `bowl`: a round bowl, the R 3 m / lip 75° / H 2.22 m transition above swept round a plan
radius Rp (the lip's radius), a flat floor inside, a deck 4 m wide outside; the board starts near the centre with the
stick along travel and meets the wall 0°, 20°, 40° or 60° off square; 600 ticks = 12 s each):

| Rp (m) | 0° | 20° | 40° | 60° |
|---|---|---|---|---|
| 4 | pumps, airs land in | airs land in | **ends on the deck** | airs land in |
| 5 | airs land in | 1 of 4 airs lands on the deck | airs land in | **2 of 4 airs land on the deck** |
| 6 | airs land in | airs land in | airs land in | 1 of 4 airs lands on the deck |
| 8 | airs land in | airs land in | airs land in | airs land in |
| 12 | airs land in | airs land in | airs land in | airs land in |

The airs leave at the lip (Rp + 0.1) and come down 0.4-0.7 m inside it. No slams, no impacts; the board keeps pumping
round the bowl and stalls only at the top of each air (speed 0.5-0.7 m/s at the apex), which is normal.

Why (upstream's board): the vert pop keeps the speed along the lip and steers the board back toward the wall it left,
but a lip curved in plan turns away under the board while it is in the air, so an oblique air on a tight corner comes
down outside the lip.

**Board fix (PLANET, ollie.js `trackLipCurve`, `turnAlongCurvedLip`):** while the board climbs a wall, each 0.6 m it
moves along the lip, the turn of the wall's flat normal gives the lip's plan curvature and centre (kept for the next
climb of the same wall); an air is turned toward that centre by half the angle it flies round it, so it comes down on
the lip's circle. Same runs after the fix: **every air lands back in, 0 of 49 at Rp 4, 5 and 6, at 0-60°** (before: 5
of 80 on the deck). Rp 4 at 40° still once rolled up over the lip onto the deck without an air (a climb that did not
pop): a 4 m bowl is tight. Convex lips (the outside of a round tower) are not turned: the straight air drifts into the
pipe there, which lands. Checked by tools/smoke/yard.mjs ("an air off a bowl's lip curved in plan").

**Build to:** a bowl's lip curved in plan at **5 m radius or more** everywhere, corners included (4 m works; under 4 m
the transition R 3 leaves no floor). Straight walls joined by a 5 m corner are fine. Keep the lip's plan curve smooth:
the curvature is read from the wall's normal every 0.25 m, so the test bowls had a facet every 0.6 m round the lip
(7° apart at Rp 5); coarser facets are untested and will read as kinks.

## 4. Coping and curbs as rails

Read from code (rail.js, grind.js):
- A rail is a centripetal Catmull-Rom through its knots, `closed` for a loop (rail.js:14-21); `t` is arc length
  0..1 and wraps for a closed rail (rail.js:51, grind.js:209-210). A closed rail has no ends: the board does not
  auto-launch anywhere on it.
- The board rides `surfaceOffset` (0.1 m) over the centre line: the knots are the centre of the coping tube.
- Grabbing a rail needs its top normal within 38° of up (`minTopNormalDot` 0.789) and an approach within 65° of the
  rail (`maxApproachAngle`); squarer crossings hop over it.
- The board is thrown off a bend that turns more than 60° within 0.1 s of travel (`maxRailBendAngle`,
  `bendLookAheadTime`, grind.js:287-296): at 8 m/s that is a bend radius under about 0.8 m.
- `closestT` scans every sample (24 per knot span) every tick: keep knots to what the shape needs (a 40 m curb: one
  knot per 1-2 m on a curve, ends only on a straight).

Measured (dev/yardLab.ts `addRail`: a 6-sided tube 3 cm in radius through the knots, its collider in RAIL_GROUPS; the
board at 8 m/s):

**Closed coping round a bowl** (the bowls of section 3 with a closed rail at the lip, knots every ~1.5 m, 3 cm in from
the lip and 2 cm above the deck): once on, the board **grinds round and round** at 8 m/s with no end, for as long as the
run lasted (12-18 s: 1.2 laps at Rp 20, 3.7 laps at Rp 4), with no bend exit at any plan radius from 4 m. Getting on:
- From the deck, rolling into it at 20° to the coping: grinds at every Rp (4, 5, 6, 8, 12, 20); at 8° it rolls along
  beside it (too shallow to touch it before the lip curves away) except at Rp 6 and 20.
- From the deck with an ollie released 1.8 m out at 20°: grinds at Rp 8 and 12, lands on the deck at Rp 4 and 6.
- From inside the bowl, out of a vert air: **almost never** (1 of 12 runs, Rp 8, stick pushed out of the bowl). The vert
  pop aims back into the bowl, 0.4-0.7 m inside the coping, and upstream's grind jump assist is off during a vert air
  (grind.js `updateJumpAssist`, `S.ballisticLaunchActive`). See "Board changes".

**The carve grind** (PLANET, grind.js `tryCarveGrind`, tuning.js `GRIND.carve*`). Carving along a transition just
under its coping locks the board onto the coping in a grind, with no gesture but the steering. It is checked each
tick when upstream's own rail sweep found nothing, and takes the coping only when all of these hold for
`carveHoldTime` (0.06 s, 3 ticks) in a row:

| Rule | Value | Why |
|---|---|---|
| on a transition (`S.currentTransition`), grounded, not in the air, no ollie, no grind cooldown | | |
| the wall at the wheels | 50° or steeper (`carveMinTilt`) | a carve high on the wall, not a roll over the flat bottom |
| the coping's centre over the board's chassis | 0 to 0.4 m (`carveBelowMin`, `carveBelowMax`) | just under the lip, not mid-wall |
| the coping across the plan from the chassis | 0.6 m or less (`carveFlatReach`) | |
| the travel off the coping's line | 30° or less (`carveMaxAngle`) | going along it, not up at it |
| speed | 3 m/s or more (`carveMinSpeed`) | |
| the climb speed | 1 m/s or less (`carveMaxUpSpeed`) | **the pump's guard**: a pumped climb still rises at the lip; a carve has levelled out at the top of its arc |

The style is picked as for any grind (only `board.unlocked` styles), `grindStart` carries `carve: true`, and
ComboTracker scores it as any grind. Off it: an ollie (the grind's own jump, turned toward the stick up to 60° off the
rail: the stick into the pipe drops back in, the stick out goes over onto the deck) or the rail's end. While grinding
and for 0.15 s after, the vert pop is off (ollie.js `VERT_AFTER_GRIND`): the carve arms it, and it took over the grind's
jump.

Measured in the lab (board 5.5-7.5 m/s; the stick along the lip turned into the wall by k, i.e. `(1, k)` normalised):
- **Straight quarter pipe** (R 3, lip 75°), met 20-30° off the lip line: k = 0.2 locks on every run; k = 0.3 at the
  lower speeds; from k = 0.4 the board rolls over the lip onto the deck, where upstream's ordinary grind takes the coping
  (`carve: false`). It locks 0-0.4 m under the coping. Off it with an ollie into the pipe: back in (z -2.1 a second
  later, the lip at 2.9); over the deck: z 7.9.
- **Miniramp** (two R 2.5, 70° quarter pipes, 2 m flat): locks.
- **Closed coping** (an 8 m bowl), the stick along the tangent turned 0.2 out: locks and goes round (1.1 laps in 9 s,
  still grinding).
- **Never locks:** pumping (the stick along the travel) at a quarter pipe met at 30°, 50°, 70° and 90° and in 6 and 8 m
  bowls, square and oblique (before `carveMaxUpSpeed`, the 30° pump locked); carving a tall wall (R 4, lip 85°, the lip
  3.65 m up) at mid-height, at any k.

**Build to:** a transition the player should be able to carve-grind has a coping rail on its lip (section 1 tagging, the
knots as above), lip 70° or steeper. **Skatepark.fbx's MiniRamp has no SPGRIND coping rail** (only `SP_MiniRampTrim`),
so nothing on it grinds, carve or not (src/world/spotPieces.ts `miniramp`): the world needs to add a rail along both
copings.

**A 40 m rail** 0.5 m up, got on with an ollie from 0.9 m beside it: grinds to the end and rolls off it (3.8 s), the same
with 2, 21 or 81 knots; a grind tick costs 0.15-0.21 ms in the page whatever the knot count. Knots every 1-2 m are fine.

**Bends** (10 m straight, an arc of radius rb, 10 m straight on, ollied onto at 8 m/s):

| rb (m) | 45° | 90° |
|---|---|---|
| 0.5 | goes round | thrown off at the bend (0.6 s) |
| 1 | goes round | thrown off at the bend |
| 2, 3, 5 | goes round | goes round |

**Build to:** a rail's bend radius 2 m or more for a 90° turn (a 45° kink is fine at 0.5 m). A closed coping any size.

**Curbs** (a block 12 m long, height h, a rail on its edge; the board rolls into it, or ollies 0.5-1 m before it, at
15°, 45° or square to the edge):

| h (m) | rolled into, 15° | rolled into, 45° | rolled into, square | ollied |
|---|---|---|---|---|
| 0.05 | grinds | grinds | rides up | 15°: grinds; 45°, square: lands on top |
| 0.10 | grinds | grinds | rides up | same |
| 0.15 | glances off (impact 2.1 m/s) | **slam** (impact 5.5 m/s) | **slam** (8.3 m/s) | 15°: grinds; else lands on top |
| 0.20 | glances off | **slam** | **slam** | same |
| 0.30 | glances off | **slam** | **slam** | lands on top, no grind |
| 0.45 | glances off, no impact | glances off (out at 3.2 m/s), no impact | upstream: no impact at all; now a dead-stop **slam** (7.4 m/s, section 9) | lands on top |

So a curb up to 10 cm is rolled onto or into a grind without an ollie; from 15 cm it must be ollied, and hitting it at
45° or squarer is a slam. **Build to:** a curb (or a plaza ledge) meant to be grinded from a roll 5-10 cm high with the
rail on its edge; a ledge meant to be ollied onto 15-30 cm; never a 10-15 cm step across a line people ride fast. A
curb's top must be its own ground collider (the probes do not see rails, chassis.js PROBE_GROUPS) and its rail a
separate rail collider on the edge.

## 5. Berms and banks

Measured (dev/yardLab.ts `berm`: a 180° banked arc of centre-line radius r, a plane bank across a band 4 m wide unless
said; the board starts on the centre line at 8 or 10.5 m/s and the stick follows the centre line, as a rider would).

**The board does not need a bank to turn.** It carves with grip: on flat ground at full stick the tightest turn is
3.3 m radius at 8 m/s (115°/s; it slows to 6.7 m/s in the turn) and 6.1 m at 10.5 m/s (87°/s) (`turnRate` 150°/s,
`highSpeedTurnRate` 60°/s at 12 m/s, tuning.js:43-49). The textbook bank (tan θ = v²/gr: 39° for r 8 at 8 m/s) does
not apply; a bank only helps a turn tighter than that, and a wrong bank costs more than none.

Plain (unmarked) berms, drift = widest distance off the centre line (+ is up the bank), out of a 4 m band = ±2 m:

| r (m) | 8 m/s | 10.5 m/s |
|---|---|---|
| 3.5 | only 40° holds (drift 1.9); 10-30° run off the top | nothing holds |
| 5 | 30-40° hold (drift ≤ 1.7); 0-20° drift out 2-9 m | nothing holds in 4 m (runs off the top) |
| 8 | 0-40° all hold (drift ≤ 1.3) | 0-30° hold (drift ≤ 1.9); 40° at the band's edge |
| 12 | 0-40° all hold (drift ≤ 1.2) | 0-40° all hold (drift ≤ 1.4) |

Speed through a held berm: 7.2-8.5 m/s in at 8 and out at about 8; 10.5 in comes out at 8-9.5 (overspeed drag).

**Marked berms (SPVERT_, boost 100) are worse at speed:** the transition pump pushes along travel on any marked ground
past 18° (drive.js:541-553) until the board's energy height is the berm's `topY` + 1.5 m, so a fast board is pushed up
and over the top of a narrow berm: at 10.5 m/s every marked 20-35° berm of r ≤ 8 m, 4 m wide, threw the board off its
top (`resolve`/`land` events, drift 7-11 m). 8 m wide, they hold (r 8: drift ≤ 2.7 m; r 12: 20-50° hold). And pushing
stops on marked ground past 18° (pump.js:114-116).

**Past 45-50° a bank is no longer ridden round:** at 50° the board slides down the inside and slows to 1-4 m/s; at 65°
and 80° it slides to the bottom and stalls within 10-40° of the turn, marked or not (no slams: impacts under 1.8 m/s
closing, one 5.7 at r 12, 65°, marked).

**A plane bank ridden across** (20 m, stick along travel, no steering up): it holds its line within 0.4 m (10°),
0.8 m (20°), 1.2 m (30°), 1.6 m (40-60°) of sideways slip down the slope; plain 70-80° the board slips 2-5 m down;
marked 70-80° it falls off (7-8 m down). Marked banks gain speed across (8 → 10.6-11.6 m/s at 20-40°: the pump).

**Straight up a plane bank** from flat ground at 8 m/s, a hard crease at the foot (no transition): up to 30° the board
pushes on up the bank and gets 2.6 m (10°), 5 m (20°), 6.5 m (30°) high; plain 40° it gets 2.25 m and rolls back;
marked 40° 6 m (the pump). **45° and steeper, straight off flat, the crease is a wall:** the board stops within 1.5 m
height and is sent back (marked or not). Steeper than 40° needs a curved transition up to it (section 2).

**Build to:**
- A berm is plain ground (no SPVERT_), banked **20-40°**, centre-line radius **8 m or more** (12 m for downhill speed,
  10.5 m/s), at least **4 m wide** (6-8 m where the board arrives above 9 m/s). A 5 m radius works at 8 m/s with a
  30-40° bank.
- Never bank a ridden turn past 45°. A wall to ride (wallride, the Loop) is a transition (section 2), not a berm.
- Do not tag berms SPVERT_ unless they are 8 m wide; the pump makes them launch.
- A slope steeper than 40° must not start with a crease from flat: give it a curved foot (R ≥ 2 m).

## 6. Rollers and pumping

Measured (dev/yardLab.ts `field`: 5 cosine rollers of wavelength λ (crest to crest) and height h, 6 m wide, plain or
SPVERT_ boost 45 (upstream's `Rollers_45`); in at 6 m/s, coasting (no stick) or the stick held along travel).

**Rollers never gain speed. The board has no pumping on rollers.** Upstream's only pump is the transition pump, which
pushes on marked ground past 18° until the energy height reaches `topY` + 1.5 m (drive.js:541-553); a roller's top is
always within that, so it never fires on rollers. The rider's pushes (pump.js) are the only speed, and they stop on
marked ground past 18° (pump.js:114-116).

Speed out after 5 rollers, stick held (the reference, 20 m of flat: 6.1 in, 8.1 out):

| λ (m) \ h (m) | 0.2 | 0.4 | 0.7 | 1.0 |
|---|---|---|---|---|
| 2 | 7.3 (5.0 marked) | 5.4 (stops marked) | stops | stops |
| 3 | 7.7 (6.9) | 6.7 (5.3) | stops | stops |
| 4 | 8.2 (7.5) | 6.6 (5.9) | 6.4 (5.5), drops to 2.4 | stops |
| 6 | 8.2 (7.8) | 8.3 (7.8) | 8.0 (6.5) | 7.5 (6.7) |
| 8 | 8.1 (7.6) | 8.2 (7.9) | 8.2 (8.0) | 7.0 (7.4) |

(Plain; marked boost 45 in brackets.) "Stops": the board stalls on a crest and rolls back. The steepest slope of a
roller is atan(πh/λ): **up to 12° it costs nothing**, 15-22° costs up to 1 m/s, 28° and more costs 2 m/s or stops the
board. Rollers λ 2, h 0.4 give 0.4 s of small airs.

Coasting (no stick) the board stops in about 9 m from 5.3 m/s on flat (`rollingDrag` 1.5 m/s², tuning.js:36), and
rollers do not change that: it stalls in the rollers in every case.

**Build to:** rollers are scenery the board rides over, not a speed source. Keep the steepest slope under 20°
(λ ≥ 6 m for h 0.7 m, λ ≥ 8 m for h 1 m); **leave them plain** (marking them SPVERT_ stops the pushes and costs speed).
A pump track that is meant to be pumped for speed needs a board change (a pump on rollers): not in the board now.

## 7. Descents, kickers, gaps, drops

Measured (dev/yardLab.ts `field` slopes and kickers, `block` ledges; the board pushed off at the speed named, no
stick unless said).

**A long slope does not cap the speed past 20°.** Coasting down a plain slope from 3 m/s (speed after 10/40/80/120 m):

| slope | coasting | stick held along travel |
|---|---|---|
| 5° | stops within 10 m (drag 1.5 m/s² beats g·sin 5° = 0.85) | 8.9 m/s steady |
| 10° | 5.9 / 7.0 / 8.0 / 8.4 → about 8.5 m/s | 9.4-9.7 m/s steady |
| 15° | 7.2 / 10.2 / 11.5 / 12.1 → about 12.5 m/s | 10.5-10.7 m/s steady |
| 20° | 8.8 / 12.7 / 14.8 / 15.8, still rising | 11.6-11.8 m/s steady |
| 30° | 12.5 / 20.0, 24.9 m/s at 78 m, no cap | 17-18.5 m/s |

(`rollingDrag` 1.5 m/s², `overspeedDrag` 0.25 per m/s over `topSpeed` 7.5, tuning.js:30-37, faded out on ground
tilted past 20-45°, drive.js:671.) Holding the stick down a slope keeps the board slower than coasting from 15° on.
No impacts on any descent.

**Kickers** (circular, R 3 m, plain or SPVERT_ 100: no difference, a kicker is too short to arm the vert pop, which needs
1 m of climb past 40°, ollie.js:242-275). Lip speed, the take-off pitch, and the distance from the lip to where the
wheels touch the flat ground below (lip height under 1.1 m; air gravity 1.6 g, tuning.js:41):

| lip angle (height) | pushed off at 6 m/s | 8 m/s | 10.5 m/s |
|---|---|---|---|
| 15° (0.1 m), 20° (0.18 m) | no air: the board follows the ground over the lip | no air | 20°: 3.2 m (pitch 10°) |
| 25° (0.28 m) | lip 4.7 m/s, pitch 22°: 1.7 m | 6.8, 20°: 2.7 m | 9.0, 20°: 4.7 m |
| 30° (0.40 m) | 4.3, 27°: 1.7 m | 6.4, 27°: 3.2 m | 8.7, 27°: 4.6 m |
| 35° (0.54 m) | 3.7, 31°: 1.5 m | 6.2, 32°: 3.2 m | 8.0, 28°: 4.7 m |
| 40° (0.70 m) | 3.2, 36°: 1.1 m | 5.8, 37°: 3.0 m | 7.6-7.9, 35-37°: 4.4-4.6 m |
| 50° (1.07 m) | stalls on the kicker | 4.2-4.5, 31-37°: 1.7-2.1 m | 7.2-7.4, 34-39°: 4.0-4.4 m |

The apex is 0.3-1.3 m over the lip. Every landing was clean: `land`, no impact, wheels down. Landing on flat ground
takes the vertical speed away: the board rolls on at 50-75 % of its lip speed.

**Drops** off a ledge at 8 m/s (height d, onto flat ground or onto a down slope that starts at the ledge's foot):

| landing | d 0.5 m | 1 m | 2 m | 4 m | 8 m |
|---|---|---|---|---|---|
| flat | lands, 6.8 m/s after | 6.8 | 6.8 | 6.8 | 6.8 (falling 15 m/s) |
| 15° down | 8.6 | 9.0 | 9.6 | 10.5 | 11.7 |
| 30° down | 13.2 | 14.2 | 15.6 | 14.8 | 17.3 |
| 45° down | 18.8 | 19.7 | 21.1 | 21.3 | 24.4 |

**No drop slams or bails, from any height**: a landing on ground whose normal is within 60° of up is a `land` event and
never an `impact` (board.js `IMPACT_MAX_NORMAL_Y`, UPSTREAM.md local change 4), so ComboTracker sees no slam
(src/game/skater/ComboTracker.ts:215). The flat landing just loses the falling speed. If the game wants a hard-landing
bail, it must add one (nothing in the board).

**A face rising into the flight** (a 1 m ledge at 8 m/s, a plain or marked face starting 1.5 m out): 20° and 35°
faces are landed on and ridden up (35°: out at 5.5 m/s). **50°, 65° and 80° faces stop the board dead (0.07 m/s).**
Upstream's board sent no `impact` for any of them; with the dead-stop detector (section 9) the 65° and 80° faces are an
`impact` closing 7.1 m/s (a slam); the 50° face is still none (steeper than 60° from level is a wall, shallower a floor,
as for every impact: `IMPACT_MAX_NORMAL_Y`).

**Build to:**
- Descents: a slope under 8° slows a coasting board to a stop; 10-15° holds 8-12 m/s; past 20° there is no top
  speed. Give every slope past 20° and longer than 30 m a run-out (flat or uphill) of at least 30 m before anything
  hard; and do not point long 20°+ slopes at walls.
- Kickers: lip 25-40°, R about 3 m. A gap (lip to landing edge) up to **1.5 m at 6 m/s, 2.5 m at 8, 4 m at 10.5**, with
  the landing at or below the lip. Under 25° the board does not leave the ground; 50° throws it shorter and slower.
- Landings: flat or down slopes up to 45°, any height; a down slope keeps the speed (a flat landing loses 15-30 %).
  Nothing steeper than 40° may face up into a flight path (it stops the board dead: a 50° face with no event, 65° and up a slam).

## 8. Seams, triangles, colliders

Measured at 8 m/s, square on and 15° off square (the same within 0.1 m/s and 0.4 m/s of jolt everywhere), over 4.5 m
around the seam. Reference, flat ground: 0.96 m/s lost to rolling drag, jolt 0 (jolt = the largest tick-to-tick change
of vertical speed, m/s).

**Steps** (a hard vertical edge; the ground beyond is a separate box collider):

| step | up | down |
|---|---|---|
| 1-5 mm | nothing (jolt ≤ 0.02) | nothing |
| 10-20 mm | jolt 0.05-0.1, no speed lost | jolt 0.05-0.16 |
| 50 mm | jolt 0.24 | jolt 0.28 |
| 100-140 mm | jolt 0.5-0.7 (1.06 at 15°, 140 mm), no speed lost, no impact | jolt 0.95 (100 mm) |
| **150-300 mm** | **slam: the board stops dead, one `impact` closing 7.0-7.3 m/s** (≥ 5.5: ComboTracker bails) | jolt 0.8-1.8, no speed lost |
| 400 mm | stops (an impact of 1.8, or a hop and a stop) | 3 ticks of air, a `land` |

The hover probes ride over anything up to 140 mm (`rideHeight` 0.16 m, `castStartHeight` 0.25 m, tuning.js:12-14);
the deck's body hits a 150 mm face.

**Creases** (two planes meeting; concave = flat into an up slope, convex = flat over the top of a down slope). Speed
lost beyond flat and beyond what the climb itself costs (about g·Δh/v):

| crease | concave | convex |
|---|---|---|
| 2° | none, jolt 0.25 | none, jolt 0.2 |
| 5° | 0.1 m/s, jolt 0.6 | jolt 0.33 |
| 10° | 0.2 m/s, jolt 0.46 | jolt 0.46 |
| 15° | 0.5 m/s, jolt 1.05 | jolt 1.06 |
| 20° | 0.8 m/s, jolt 1.8 | jolt 0.3 |
| 25° | 2.3 m/s, jolt 2.4 | 0.16-0.26 s of air, `land` |
| 30°, 40° | slows on the climb and does not reach 3 m past the crease coasting (not a dead stop: traced tick by tick, 30° at 8 m/s it loses 1.7 m/s at the crease, then climbs on at 5.5 m/s, slowing as any climb) | 0.26 s of air, lands clean |

No crease produced an impact event. (An earlier pass of this table called the 30° and 40° concave creases dead stops;
the tick-by-tick trace shows the board climbing past them, slowing.)

**Colliders and triangles:**
- Two coplanar colliders meeting flush: no jolt, no impact, no speed lost (one spurious `land` event square on).
- A gentle wave (0.1 m, 6 m long) in triangles of 0.25, 1 and 4 m: no impacts, same speed; jolt 0.2-0.65 (finer
  triangles follow the wave better). Triangle size is free from 0.25 m to 4 m.
- Thickness: every lab surface is a single trimesh sheet with no thickness. Landings from 8 m (falling 15-24 m/s, up to
  0.5 m per 0.02 s tick) never went through one (section 7): the hard floor sweeps ahead (`hardFloor`,
  `bodySweepBackstop`, tuning.js:23-28). Thickness is not needed for the board; give walls a back face only where the
  board can reach them from behind.

**Build to:**
- Seams between pieces: within **20 mm** of each other in height (no jolt worth the name); never a step up of **150 mm
  or more** across a riding line (it is a slam at 8 m/s). Curbs meant to be ridden up onto: 140 mm or less; curbs meant
  to be ground: a separate rail collider on top (section 4).
- Creases: keep the angle between neighbouring triangles along a riding line under **10°** (15° costs 0.5 m/s and a
  jolt); **never 25° or more concave** (25° costs 2.3 m/s and a jolt of 2.4 m/s in one tick). Round every concave join past
  10° with a transition (R ≥ 2 m).
- Convex edges up to 20° are ridden over; 25° and more throw the board into a short air (fine on purpose, a lip).
- Triangles 0.25-4 m on a riding surface, curved surfaces fine enough that neighbours differ by under 10°.

## 9. Board changes for the planet (PLANET, src/skate/UPSTREAM.md local changes 11-15)

- **`topYAt(point)`** (drive.js, the pump's `rideSurfaceTop`): a surface may give its lip height per point; the pump
  reads it at each probe's hit point instead of the collider's one `topY`. For a bowl on a small planet: give
  `topYAt` the height of the lip the board heads for (on a round bowl, the lip's point straight out from the centre
  through `p`, in the board's frame). Smoke: a quarter pipe whose `topY` is 1.9 m too low airs 1.1 m over the lip
  with `topYAt`, 0 m without.
- **Airs off a lip curved in plan** (ollie.js): section 3.
- **The carve grind** (grind.js `tryCarveGrind`; ollie.js: no vert pop while grinding or 0.15 s after): section 4.
- **The dead stop** (board.js `_noteStepStart`, `_detectDeadStop`): the board losing 4 m/s or more within 3 ticks
  (0.06 s), in all and on the flat both, with no other `impact` that tick, not grinding, about to grind or within
  0.25 s off a rail, and a wall (a face steeper than 60° from level) found along the lost travel, is an `impact`
  with `source: 'stop'`, `collider` the wall, `closing` the speed into it along its normal (so ComboTracker's slam
  rule, `closing >= COMBO.slamSpeed` 5.5, reads it like any impact). What it catches (measured, lab-stop):
  - square into a 2 m wall at 8 m/s: upstream's board sent **no impact at all** (the deck stops 0.6 m short of the
    wall, before the contact or the backstop sees it); now one, closing 7.3 m/s;
  - rolling square into a 0.45 m curb at 8 m/s: none before, now closing 7.4;
  - off a 1 m ledge into a 65° or 80° face: none before, now closing 7.1.
  What it does not fire on (measured, each 0 impacts): drops of 1, 2 and 4 m onto flat ground at 8 m/s; drops of 2 m
  into 20°, 35° and 45° up slopes (the board stops on the 45° one, but that is a floor, as for every impact); landing
  turned 60°, 90°, 135° and 180° to the travel (the revert); hard brakes from 8 and 10.5 m/s; an ollie onto a rail, the
  grind and off its end; 12 s in a half pipe and in a bowl (vert pops and landings); grinding a closed coping from the
  deck. A board that stops on its own wheels (a sideways landing) finds no wall and is not an impact.
  Not caught: a 50° face rising into a flight stops the board dead and is still no impact (a floor by the impact rule).
  A respawn or teleport (`board.place`) forgets the board's motion (the stop window, the vert arming): placed 1 m
  before a wall after riding at it at 8 m/s, facing the old travel, is no impact (smoke). The window also resets if the
  chassis moved further than its speed allows between ticks.

**What I could not make work:** getting onto a coping out of a vert air. The vert pop aims the board 0.3 m back inside
the lip and upstream's grind jump assist is off in a vert air; aiming the pop at the coping when the stick pushes out
(tried) puts the board down on the coping tube but the grind's deck-box sweep (grind.js `tryDetectRail`, top normal
within 38° of up, the deck nearly vertical at a vert pop) does not take it, and the stick along the travel (the pump's
own input) pushes out too, so every pumped air went for the coping. Taken out again. Get on a coping from the deck
(rolling into it at 20° or an ollie), from a kicker at the lip, or by carving along under it (the carve grind, section
4); do not build a line that needs a grind from an air.
Rollers do not pump either (section 6): a pump track that gains speed needs a board change not made here.
