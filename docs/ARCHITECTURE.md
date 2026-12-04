# Architecture

Read this before you change anything. It is the contract between the parts of the game, and between the people and
agents building them. If the code and this file disagree, fix one of them in the same change.

Working title: **Shred Planet**. Multiplayer roguelike skateboarding on a tiny planet ("Vampire Survivors meets Tony
Hawk's Pro Skater"). The design is in [GAME-DESIGN.md](GAME-DESIGN.md).

## Where the code comes from

| Part | Source | How it is kept |
|---|---|---|
| Planet generation and rendering | `github.com/lasseastrup/Tinyplanet` (`src/core`, `src/planet`, `src/render`, `src/app`, parts of `src/game`) | Copied in, TypeScript, changed as little as possible. |
| The skateboard | Triband's `flamingo-jobs-web`, `skateshop/src/skate` at commit `fa6d1a2` (itself a function-by-function port of Featherless's skateboard), plus `skatepark/src/tricks.js` and `skatepark/src/together/mirror.js` | Vendored as JavaScript in `src/skate/`. Every local change carries a `// PLANET:` comment, and `src/skate/UPSTREAM.md` lists them, so an upstream fix can be merged later. |
| What Featherless had that the port lacked | Featherless itself (Unity, `develop` at `1f7412b58`), compared point by point in [SKATE-CROSSCHECK.md](SKATE-CROSSCHECK.md): the 50 Hz physics step, the grind jump assist, audio culling, rider, camera and wall details, and its current board model | Ported into the vendored files, each spot marked `// FEATHERLESS <date>:` and listed in `src/skate/UPSTREAM.md`. |
| Engine pieces the skateboard imports | Triband's `flamingo-web-engine` at `0aed330` | Only what the skate code needs, under `src/engine/`, reached through the `@engine` alias. |
| The bear | `BearGeneric.fbx` (Triband, "versus" project), re-rigged and given the skate takes in Blender | `art/bear/` holds the script and sources, `public/models/bear.glb` the result. |

Everything else is new and written in TypeScript.

## Stack

- TypeScript (strict), Vite, three.js, `@dimforge/rapier3d-compat` (physics), `ws` (server), `vitest` (tests), `tsx`
  (runs the server in development). Node 22 or newer.
- The vendored skateboard stays JavaScript (`allowJs`, not type-checked). New code is TypeScript.
- No other runtime dependencies without a reason written in the commit.

## Layout

```
index.html            the game
dev/                  development pages (yard.html: the skateboard on flat ground, for regression; planet.html: one
                      skater on a round's world; actors.html: enemies, orbs, effects and sounds from a real round;
                      hud.html: every state of the interface; dressing.html: the set dressing kit and a dressed planet;
                      buildings.html: the building kit and buildings on a planet)
src/
  core/ planet/ render/ app/    Tinyplanet (generator, renderer, render loop)
  skate/                        the vendored skateboard (JS) and its UPSTREAM.md
  engine/                       the few engine modules the skateboard imports
  shared/                       isomorphic: runs in the browser AND in Node. No DOM, no three.js.
    math.ts                     vec3 / quaternion helpers on plain arrays
    frame.ts                    the rolling frame maths (see "Frames")
    protocol.ts                 every network message, typed
    rules/                      numbers and pure functions: tricks, XP curve, upgrades, damage, enemies, rounds
    room/                       the authoritative room simulation (Room), transport-agnostic
    world/                      what a world is: seed -> params, radius in metres, spawn points, skate spots layout;
                                city/sphere/: the city plan (the neighbourhood mesh, roads, blocks, squares,
                                districts, landmarks); city/lotting.ts: the lots along its street fronts;
                                landforms/: the poured ground (the city's streets and kerbs, the Loop, bowls, lanes);
                                lots.ts: building plots
  net/                          the client's side: Connection (WebSocket or in-page loopback), Session, snapshots
  world/                        the planet as a skate world on the client: PlanetWorld (colliders, spots), LocalSkater
                                (the rolling frame, camera, sun, water), FrameGroup
                                (Surface and PropField are Tinyplanet's flight game's, unused by the skate world)
  rider/                        the bear, the skater rig (board + rider + camera + audio), remote skaters
  dressing/                     what skaters put on their planet: floodlights, flags, shops, a monument, benches...
                                (a pure layout from the world, a few merged meshes, colliders for what is solid)
  buildings/                    what stands on a world's lots: a design per lot, one merged mesh, a collider each
  game/                         composition root: Game (title, pause, assets), Match (one session: rounds, the frame),
                                Remotes (other skaters), WorldLabels, input, TestDrive (autopilot for tests),
                                StreetCamera (keeps the camera out of buildings and street furniture), TitleCity (the title's planet)
    skater/                     the rules on the local board: the running combo, bails, upgrade effects
  gameplay/                     drawing the shared state: enemies, orbs, shockwaves, fires, blobs, stand-ins (its
                                README.md); Sfx.ts is the game's sounds, Juice.ts the dust and sparks of every board
  hud/                          combo, XP bar, level-up cards, health, timer, scoreboard
  artifact/                     only in the artifact build (docs/ARTIFACT.md): hands the loaders the models it carries
server/                         Node entry: HTTP + WebSocket, the rooms registry, the built client; bots.ts (scripted players)
tools/                          tools/smoke.mjs and tools/smoke/: open the pages in a real browser and check them
                                tools/artifact/: builds the game as a Claude artifact (docs/ARTIFACT.md)
                                tools/city/: draws and measures city plans (planet.mjs, measure.ts)
                                tools/playtest/: a bot plays whole rounds and checks the rules (see Testing)
public/                         models, sounds, icons
art/                            Blender sources and scripts
docs/
```

`src/shared` is imported by both sides. It may import `src/planet` and `src/core` (they have no DOM or three.js
dependency), and nothing else outside itself.

## Frames

This is the idea the whole game rests on. Get it wrong and nothing lines up.

The skateboard code is tuned for a flat world with gravity along −Y, and it is full of that assumption (yaw angles,
`velocity.y`, `UP`). We do not rewrite it. Instead **each skater rides in a flat frame of their own, and the planet
rolls under them** like a ball rolling under a ceiling.

Four spaces:

1. **Planet space (P).** The planet's centre is the origin and its radius is 1. This is Tinyplanet's
   `PlanetView.spin` local space, and where Tinyplanet's shaders work.
2. **Planet metres (PM).** Planet space times the world's radius in metres `R` (`shared/world`: a typical tree is
   4.5 m tall, so `R = 4.5 / propScale(size)`, about 80 m on a tiny world). **Every position on the wire and on the
   server is PM**: a vector from the planet's centre, in metres.
3. **A skater's flat frame (F).** Y up, metres. The skate simulation, the rider, the skate camera and the skate
   sounds of one skater all work here and never know about the planet. A skater's frame is a rigid transform
   `(q, c)`: `x_F = q · x_PM + c`.
4. **Scene space.** The three.js scene. Game objects are parented under `planet.spin`. A skater's visuals sit in a
   group whose matrix is `Scale(1/R) · Rotate(q⁻¹) · Translate(−c)`, so its children are placed in flat-frame
   coordinates.

The rolling rule, applied once per fixed tick after the physics step (`shared/frame.ts`):

```
d      = (board.x − c.x, 0, board.z − c.z)        horizontal travel this tick
r      = clamp(board.y − c.y, 0.5 R, 2 R)         roll radius: the board's distance from the centre
q      = axisAngle(normalize(d × ŷ), atan2(|d|, r)) · q   (skip when |d| is ~0; renormalise q)
c      = (board.x, −R, board.z)                   the centre stays straight below the board
```

So the ground under the board stands still, gravity is exactly −Y at the board, and a jump feels the same at any
speed, as it does in Featherless. The frame is parallel-transported along the path, so yaw angles and stored
directions inside the skate code stay valid without being touched.

Because `c.y = −R`, flat-frame `y = 0` is the sphere of radius `R`: the ground under the board is at
`groundRadius(dir) − R`. F's x and z grow without limit as the board travels (a few kilometres in a round), which is
well within what Rapier's 32-bit floats carry at millimetre precision.

Measured (a test body riding a 184,000-triangle planet mesh plus 800 other colliders, re-posed every tick): the
physics step costs about 0.3 ms, and the body stays on the surface for a full lap.

Consequences every part must respect:

- **The local Rapier world is the local skater's flat frame** (`world/PlanetWorld.ts`). It holds one "planet" body
  carrying every static collider (terrain trimesh, props, skate spots), defined in PM as that body's local
  coordinates and posed at `(q, c)` after every tick, plus the local board's chassis. Nothing else simulates. The
  body is fixed, not kinematic: a fixed body always reports zero velocity, and the board's contacts and impact events
  must see ground that is at rest.
- **Rapier steps at the board's tick** (`PHYSICS_DT`, 0.02 s; see "The skateboard"). Upstream's web port left Rapier
  at its default 1/60 s, so its board travelled 5/6 of what its speed said.
- **Anything the skate code remembers about static geometry across ticks must be stored in PM and converted on use**
  (a rail's knots, a transition's top edge). A world position kept in F goes stale at `speed / R` radians per second.
  Values re-read every tick (probe hits) are fine. `world/PlanetPark.ts` does this for the vendored code: its rails
  and surfaces keep PM and answer in the current frame on every call.
- **A remote skater is drawn in the sender's flat frame.** The sender ships its frame `(q, c)` with its board pack
  (in its own F). The receiver parents the ghost board and rider under a `world/FrameGroup` set to that frame. The
  rider and board code runs unchanged for remote skaters too.
- **Things bound to the ground travel as directions.** Enemies, pickups and spawn points are unit vectors from the
  planet's centre; whoever needs a height seats them on the terrain. Players travel as full PM positions because
  they jump.
- **The sun stands still in the local flat frame** (as Tinyplanet's flight game keeps it in the ship's sky), so it is
  always day where you skate: `sunDir_P = q⁻¹ · sunDir_F`, set on the planet's uniforms every frame.
- The scene camera is not scaled. The skate camera works out a pose in F; the game converts it to scene space
  (position through the frame group's matrix, rotation `spin · q⁻¹ · pose`) and sets near/far in planet radii.

## One world for everyone

The world a round is played on is a pure function of its seed (`shared/world`, `GameWorld`): the planet's
parameters, its radius in metres, the terrain mesh, the props, the sea's surface and the skate spots. Every client
and the room build the same one, because a rail has to be in the same place on every screen.

- **Skate spots** (`shared/world/spots.ts`) are laid out from the seed: single pieces and lines of up to three along
  a great circle on flat mainland, and a funbox with one big piece in each village. Each spot is a pad fitted to the
  ground, and the trees and rocks that stood on it are taken out of the world's props before anyone draws or collides
  with them. Spawn points keep clear of spots.
- **The city plan** (`shared/world/city/sphere`, `planCity`; its numbers in `sphere/params.ts`): on a poured planet
  everything within 120 degrees of the city's centre is city, three quarters of the surface. The plan is data and
  nothing else. Its neighbourhoods are a mesh of irregular cells (`sphere/mesh.ts`): the Voronoi cells on the sphere
  of sites set in bands round the middle and moved a seeded way (`ORGANIC.strength`), 25 to 43 a planet. Every
  decision in the mesh has a margin (`MESH`); a site that misses one is nudged and the mesh built again, and when
  the rebuilds cannot clear every margin the mesh is planned again from fresh sites at a lower strength
  (`planMesh`, `MESH.calm`), so no last bit decides which mesh a seed gets. The big streets are routed through the
  mesh's edges and drawn through their junctions as pairs of arcs, so none has a corner (`sphere/skeleton.ts`): the
  Ring, an oval round the middle plaza; the main street's two boulevards from the city gates to the Ring; more
  avenues from the Ring out and one across town, its junctions 30 m in from the Edge Road but at its two ends
  (`MESH.acrossOff`) so no thin strip of lots runs between them, measured as drawn (least radius 10 m, no turn over
  12 degrees at a junction) and planned again with other ends, then given up, when it does not ride; and the Edge Road
  along the city's outline, a quay where it meets the shore. A side street that meets a boulevard of the main street
  has its last stretch turned to meet it within 30 degrees of square (`MESH.meet`). `plan.mainLine` is the Loop's way
  through town (gate, boulevard, the shorter way round the Ring, boulevard, gate), its least centre-line radius about
  13 m. Roads are kept by class (`plan.roads`, `plan.classes`). Each cell is planned flat in a chart fitted to it
  (`sphere/cells.ts`, `fittedChart`: centred on the smallest cap that holds the cell, its scale balanced, so the cell
  is true within 4 %), cut into blocks by streets of its own, with a square set into a corner; about one cell in six
  is left open (a park, a big plaza, a market). Lots stand along every street front (`city/lotting.ts`; 184 to 423 a
  planet, along about four fifths of the fronts), with 9 to 12 districts and 5 to 7 landmark lots (those beyond the
  middle shrunk until their corners stand on their block, `outerLandmarks`; the quay's tower goes on the quay strip
  that leaves the most landmarks standing). `CityIndex` answers which block and which lot lie under a direction.
  `tools/city/planet.mjs <seeds>` draws a plan, `--scan 1-40` gives a row of its numbers per seed (cells, lots, the
  open and road shares, how much of the street fronts the lots take) and `--time <seed>` how long it takes; a seed
  there is the game's world seed and the plan the game's own town on it (`tools/city/gameSite.mjs`).
- **Poured ground** (`shared/world/landforms`, behind the `TERRAFORM` switch in `shared/world/constants.ts`, which
  is on: the game plays on it, and `?terraform=0` is the planet as it was): after the terrain and props, the world
  plans landforms from the seed. Each is a height function over its footprint. The first is the city's ground
  (`cityGround.ts`, `world.cityGround`): pavements, squares, medians and quays on one level, the sea plus 1 m;
  carriageways 8 cm lower; a kerb between the two all the way, with a grind rail traced along it from each block's
  outline that closes at its end point (`traceBlock`). The Loop (`cityLoop.ts`, `world.loop`) is one closed line
  round the planet: its first `world.loopTown` knots are the plan's main line, a lane of the main street with
  nothing poured, smoothed lightly and kept 1.5 m off every kerb, island and median (the lane is 3.3 m wide at
  least, so there is room on both sides): each round a knot short of that adds its shortfall, across the line and
  away from the nearest kerb, to a correction that is smoothed broadly before the line takes it, so the line bends
  gently round what it is moved off and never crosses a kerb (`keepOnStreet`, `CITY_LOOP.keepOff`, `townSmooth`,
  `keepSmooth`). It turns on 8 m or more, but where a boulevard's lane turns onto the Ring round a block's nose
  (on 11 of the first 40 seeds: 4, 5, 15, 17, 24, 25, 27, 28, 34, 35, 38) it turns on 3.6 to 5 m: the lanes either
  side of the nose are 3.5 m wide and the nose is rounded at about 2 m, so an arc that stays in both lanes and 1.5 m
  off the nose turns no wider than the nose's radius plus about 2.4 m, and there the clearance wins over the radius
  (`loopLine.test.ts`). The rest is a poured ribbon round the wild
  quarter from one city gate to the other. Bowls, links and lanes stand in the wild quarter. `groundRadius` answers
  the top poured surface where there is one (found through a cube-map index, `field.ts`), otherwise the coarse
  terrain, which is graded under and around the concrete. A ribbon runs out at a plain edge in a feather, 1.2 m of
  concrete sloping down to the ground; the terrain is graded 5 mm under that feather (`besideLevel`,
  `EdgeHit.feather`), so its coarse triangles never stand above it and a board crossing the edge at speed stays on
  the ground (`landforms/seam.test.ts`). A lane or link that starts on other concrete keeps that one's level, as the
  grading carries it past its edge, until it is a feather's width clear of it, and its feather and the ground beside
  it fall from that level where they lie; then it eases into its own (`Ribbon.joinLevel`): at a mouth the two feathers'
  feet meet, so neither stands over the ground. Tags on the surfaces give the board its transitions. Props on concrete are
  cleared. Spawn points stand in the right-hand lane of the town's streets and on the wild Loop, where every free
  metre is a candidate (`loopSpawns`); each faces the way along with the longer clear run before a kerb, a lot or
  the sea (`clearRun`, `facingClearRuns`), and one with under `SPAWN.runLeast` (30 m) either way is dropped, though
  every district and the Loop keep their best (`world.spawnHeading`). `levelDesign()` measures coverage, reach,
  overlaps and wet concrete (a park's two pools sharing their deck are a meant overlap, `landforms/checks.ts`).
  `world.walkable(dir)` is the one rule for where something can stand: never on a lot, anywhere on poured ground,
  otherwise on dry natural ground of the city's landmass. `world.streets` names the streets, and `world.openGround`
  lists the open paved ground (every square, pocket plaza and open cell: its centre, the largest circle that fits,
  its kind, outline and mouths onto the streets, and a market's stall rows). The skate pieces of the town are
  planned from that list (`landforms/squares.ts`: lines of pieces by kind of place, never on a lot, on a
  carriageway or within a metre of a kerb, the ground lifted to meet each). The open cells are irregular
  neighbourhood corners, so each kind of place has a layout of its own and a fill pass: a street course on the big
  plaza and the plazas, the market's two stall rows either side of the middle of its free ground with an aisle of
  pieces between and beside them, and lines filling whatever room the layout left. The big plaza and the market are
  each the first open cell (nearest the middle) with a circle 14 m in radius in it (`ROOMY_RADIUS`). The middle
  plaza's carousel follows the paving between the tower and the Ring: eight pieces evenly spaced along the paving's
  middle line, each ridden along it. Pieces on parallel lines keep a gap of 2.613 m, so no last bit decides whether
  they overlap. The park is a raised mound with one or two pools sunk into its top (`landforms/park.ts`), tried at
  every whole metre of the park's cell (two pools turned up to a right angle off its long axis), with its foot kept
  1.5 m off the kerbs rather than the squares' margins. `dev/planet.html` shows it all. A world is poured exactly
  when its spec says so (`WorldSpec.terraform`), and `world.fingerprint` hashes what was planned to the millimetre,
  so two machines can tell whether they built the same planet. Planning must come out the same on a phone and on
  the server, whose maths differ in the last bit: no choice in it may rest on a float landing exactly on a boundary
  (`plan.test.ts` nudges every Math call and requires the same plan: the whole world on 13 seeds, and the city's
  `planCity(...).fingerprint` alone on 34, the smallest and largest planets of seeds 1 to 200 among them). Where
  the plan's own geometry ties, nothing is asked that a last bit answers: lots in a row share a side and their
  fronts lie on one line, so wall-to-wall neighbours are judged by the gap along the row, and two outlines cross
  only when each one's ends lie clearly on either side of the other's line (`segmentsCrossClear`, `city/geom.ts`).
- **The city on the client** (`world/landformMeshes.ts`, `PlanetWorld`): renderer and colliders are built from the
  same height functions, and a mesh keeps within 2 cm of its function (on seeds 1 to 40 the city's triangles are
  within 1.8 cm and no ribbon vertex is further than 2): the city's mesh halves a cell while a kerb line or the
  outline leaves its chord, or either diagonal's, by a centimetre, down to 4 cm at a true corner (a median's square
  end), and every row of a ribbon's mesh is placed where the board's ground reads that row. A ribbon's feather is
  collided with the rest but drawn as the ground it lies on: its
  triangles leave the concrete mesh and are drawn as one mesh with the terrain's own material, each vertex carrying
  the terrain's normal and data from the triangle under it (`FeatherGround`; the view's material through
  `terrainMaterial()`, of which an app has one). The city's ground is built in tiles of about 24 m (`CityTiles`):
  every tile within 40 m of the board at once whenever the frame is set, so a spawn has its streets before the
  first tick, then one more tile a tick, nearest first (`CITY_BUILD`). That is a count and never a clock: what is
  solid must not depend on how busy the machine is. A tile built within 20 m of the board refreshes the physics
  queries in the same tick (`refreshQueries`), because a collider added in a tick is invisible to the board's
  probes until the next step. A placement (`LocalSkater.placeAt`) refreshes them too: it moves the planet body, and
  the queries' tree keeps the last step's bounds until the next step, so without it the first tick after a spawn
  would probe for ground where the last ride left it. `liveLandformResources()` counts what is built and not yet
  disposed, and is 0 once the last `PlanetWorld` is disposed. The street paint (`world/cityPaint.ts`) is drawn only
  and collides with nothing: the Loop as one broad line with arrows through town, lane lines on boulevards and
  avenues, crossings at junctions, all following `world.loop`, the roads and the kerb field. The set dressing
  (`src/dressing`, `open.ts`, `layout.ts`) is a pure layout from the world too: in the park the floodlights stand
  round the mound's foot, aimed at it, and light a two-pool mound as one place, and trees, planting and picnic
  tables keep a metre off its foot; the market's stalls stand on the rows the skate pieces keep off; a floodlight
  mast on the Loop with no room on its own side tries the other.
- **The city in a round and on the title** (`game/Match.ts`, `game/TitleCity.ts`, `game/StreetCamera.ts`): a round
  bakes its buildings and dressing behind the loading screen (`Buildings.prewarmAsync` in slices of 12 ms,
  `Dressing.prewarm`) and builds every tile of the city's ground there too, in the same slices, so the frame that
  shows the planet only makes GPU objects and the first seconds of play build nothing. Behind the same line, each in
  a frame of its own, it runs one physics step (Rapier sorts the city's colliders into its broad phase on the first
  step, 30 to 70 ms) and starts the shader programs of the gameplay layer (`renderer.compile` on its group only,
  with the scene's lights: enemies are hidden until the first wave, whose first frame otherwise compiled them). For
  the page checks a change of world can be made to wait at the moment no round is alive (`Game.holdBetween`, null
  for a player): there the heap is read after a collection, and it must be flat from round to round. The title
  shows its planet's city without physics: its ground is `buildTitleGround` (the city coarse, drawn only), built
  whole in one go before the title shows, so the title's first frame has the whole city and the title builds
  nothing after. Its ground takes three.js lights (toon materials) and the planet sets up none, so while the
  title city shows it has a `PlanetLight` of its own (`TitleSun`, `TitleSky`, `TitleMoon`: the round's class and
  numbers, aimed at the point under the camera each frame, no shadows), gone while a round's world shows.
  In a street the camera is pulled in short of the first building between it and the rider
  (`world.lotAt` and the buildings' heights), at once, and eased back out, but never nearer to the chest than the
  least distance that keeps the rider and the board whole on screen (`leastDistance`: the corners of the rider's box,
  measured on the bear riding, 0.2 m under the board to 1.85 m over it, reaching 0.5 m round it at the board and the
  helmet and 0.95 m at the shoulders, projected as the view sees them with 6 % of the half-screen kept clear: 2.8 m at
  the standing 45° from the skate camera's height, 2.3 m at full speed's 52°; a screen narrower than 4:3 is taken as
  4:3, since the box's width would ask 6 m of a phone held upright, more than the skate camera's own distance, and
  every wall would swing the camera: there the rider is whole from the board to the helmet and the arms may leave
  the sides). Where a wall leaves less room than that, the camera swings up over the rider instead, in the plane of its line and the rider's up, until its reach over
  the ground is short of the wall's (past straight up when the rider stands within the wall's margin, where that wall
  counts only where the line enters its footprint; straight up when the board stands inside a lot's plan): so it
  stays on the rider's side of the wall, and its line, higher everywhere than the line it had, clears every roof and
  eave that one cleared. Up at once, back down at 6 m/s along the arc. Brought in, it turns to keep the chest's spot
  and then toward the middle of the rider's box, fully once 1 m in (the skate camera's framing puts the helmet near
  the top of the screen). Swung, it is framed like a top-down racer: the rider's box sits lower on the screen the more
  it is swung (0.4 of the half-height under the middle at 1.2 rad), the way ahead above it (ahead is the way the skate
  camera looked: its follow heading, the travel direction smoothed, so riding switch it is still the way of travel and
  in a turn it lags a little), the least distance growing with it (the box lower on the screen needs more room) and the
  framing easing in over the first 0.25 rad. Should something hanging over the rider (a crown) stand in the swung line,
  the camera comes in under it at once (`swingSnaps`, rare). A lane narrower than the least distance is no trap:
  straight up is free. The street furniture is known to it as
  boxes round what is seen of each drawn item (`dressing/sight.ts`, `FurnitureSight`: a planter with its planting, a
  tree's crown in bands and its trunk, a mast's pole and head; a read-only query on the layout, in a 4 m grid), and
  the camera moves for it without a jump: an item counts once the line of sight comes within 0.9 m of it and crosses
  its grown footprint, and the camera then moves toward clearing it at 9 m/s (back at 3 m/s): up over what is low
  (planters, benches, shrubs: the line 0.25 m over the top, up to 2.2 m), down under what hangs over head (a crown, a
  lamp's head: the line 0.25 m under it), turning with the lift to keep the rider where it was on screen, and in
  front of what stands tall (a kiosk, a stall, a floodlight's mast). Lifting and ducking are small moves where a
  pull-in before a crown or a planter would come metres forward. Thin things (a lamp's pole, a trunk: under 0.4 m)
  may cross the view. If the eased camera still finds an item in the way, or stands in one, it is pulled in front of
  it at once (`furnitureSnaps`, rare). Each client's own camera: nothing of it touches the shared world. The page
  check `game-city-furniture` rides the seed-18 approach to the middle plaza that put a crown in front of the camera
  and holds it; `StreetCamera.test.ts` does the same headless. The page check `game-city-wall` stands the seed-18
  board 0.3 m in front of a lane's wall, facing away, once with the camera as it was (`street.swing = false`: in to
  0.9 m, the bear's back on the whole screen) and once as it is, and holds the rider whole on every frame with the
  camera out of the building; `StreetCamera.test.ts` holds it headless with a fake wall behind the rider.
- **Lots** (`shared/world/lots.ts`) are the plots buildings stand on: each a level rectangle designed flat and bent
  onto the planet by `lotPoint`, so floors are shells of one radius and walls stand along radii. A poured world's
  lots are the plan's (`world.lots`; `world.lotAt(dir, margin)` finds the one under a direction). They follow bent
  street fronts lot by lot (`city/lotting.ts`): a row turns with its front, lots in line stand wall to wall and lots
  turned from each other keep a few centimetres apart, and a corner lot can be shallow. So a block's lots are
  checked as the quads they make in its chart (`lotQuad`), and their depth as the chart draws it at their own
  corners (`chainChords`), not as rectangles in a neat row. `src/buildings` builds what stands on them; where two
  buildings leave a wedge a board could stick in, a wall closes it (`findGaps`, `gapWall`), running on into each
  building by up to 15 cm but never out past the front it meets, so where a row turns it does not stand proud of
  the facade. A pitched roof's eaves keep to the room beside a close neighbour, side by side (`findEaveRoom` in
  `row.ts`: the gap to the nearest tier that stands as high as the eave, half of it if that neighbour has eaves
  too, less 3 cm), so no roof runs into the house next door; `nearLots` gives it and `findNeighbours` each lot's
  near lots from one pass.
- **The renderer does not make a world of its own.** The game creates the `App` with `externalWorld` and hands it
  the GameWorld's terrain and props with `app.showWorld`; only the moons still come from the App's generator.
- **What is solid** (`world/propColliders.ts`): the terrain, rocks, cacti, houses and towers (their hulls), the foot
  of every tree's trunk and the middle of a conifer. Leaves and bushes are not: a wood is a slalom, not a wall.
- **The sea is out of bounds**: a board that goes under the water bails and is put back on the nearest shore
  (`world/LocalSkater.ts`, which also catches falling through the world and flying off it). `GameWorld.nearestShore`
  is a pure function of the world and the entry: the nearest place round the coast (rings out to 40 m) that is
  `walkable`, off the lots and the skate pieces and props, nearly level, 3 m from the water all round, with 4 m clear
  ahead facing away from the sea, where a board let go rolls (gravity along its heading against two thirds of the
  board's rolling drag, for 6 s) less than 2 m and not into the water; else the nearest spawn point. The room drops a
  drowned skater's orbs there too. A dead rider's board is put back but is no bail (`Match`).

So the terrain's mesh frequency and the prop budget are constants (`shared/world/constants.ts`), **not** render
quality settings. Quality only changes shading: pixel ratio, MSAA, shadows, clouds, atmosphere steps.

Known limit: the generator is deterministic within one JavaScript engine. `Math.sin` and friends may differ in the
last bit between engines, which could in rare cases flip where a prop lands. Not handled.

## The skateboard (`src/skate`)

Kept as upstream wrote it, plus what Featherless had and the port lacked (see the table at the top). The game talks
to it through a few objects:

- `Skateboard` (`board.js`): `step(dt)`, then `world.step()`, then `afterWorldStep()`, `takeEvents()`. Its `state`
  is the port of Featherless's `ActorVehicleData`. Events: `ollie`, `flipLanded`, `grindStart`, `grindEnd`, `land`,
  `ollieLanded`, `vertPop`, `vertLanded`, `push`, and `impact` (a wall or anything else newly hit, with its speed
  and normal).
- **Physics steps at the board's tick, 0.02 s**, as Featherless's does: every tuning number is a 50 Hz value.
  `Skateboard.step` sets `world.timestep` itself; whoever makes a Rapier world for a board sets it too
  (`TUNING.dt`). The board is the only dynamic body on a client.
- The grind jump assist (`grind.js`) bends an ollie onto a rail the rider is going for. It finds rails with a shape
  query in the rail collision groups, asks `park.railOf`, and plans again every tick from the rail's own answers
  (`closestT`, `sample`, `grindRange`, `surfaceOffset`), so it holds on the planet, where rails move in the frame.
- The board on screen (`look.js`): `makeBoard(await loadBoardModel())` builds Featherless's board model,
  `setBoardColors(board, { wheels, deckAccent, … })` gives it a player's colours (`BOARD_PARTS` names the parts),
  and `spinBoardWheels(board, signedSpeed, dt, grounded)` rolls the wheels: called each frame for the local board
  and for every remote one.
- `SkatePark` (`park.js`): tells the board what a collider is (`surfaceOf`, `railOf`). On the planet its colliders
  hang on the planet body and its rails answer in the current frame.
- **A city kerb takes a board only after a pop**, and that rule lives outside the vendored board. The world marks
  the kerb rails it traces (`RailSpec.kerb`). `PlanetPark.gateBoard(board)`, called by `SkaterRig` for every board
  it makes, gives the board a `railOf` of its own for its rail sweeps: a kerb rail is hidden unless `kerbTakes`
  (an ollie, a jump off a rail, a launch off a lip, a grind already going, or longer off the ground than a fall of
  two kerb heights takes). `park.railOf` itself answers for every rail, so contacts and impacts still know a kerb.
- **A scripted ride starts from nothing.** A board carries its timers from ride to ride, the stick is read against a
  camera that is only posed when the rig draws, and the rider's push clip sets the push cadence. So the dev page's
  placing helpers place with `SkaterRig.fresh` (a new board and a new rider, handed to the camera, the audio and the
  scorer): the same ride then gives the same events whatever was ridden before. `rig.board` and `rig.rider` are
  getters for that reason: never keep them. Every spawn in the game (a round's first and each respawn, `Match`)
  places the same way, so the second after a respawn is the same ride whatever was ridden before it. On the planet
  `LocalSkater.placeAt` also refreshes the scene queries after it moves the planet body, so the first tick after any
  spawn sees the ground it stands on (see "The city on the client").
- `Rider` (`rider.js`): Featherless's Skateboard animator layer as a state machine over the skate clips. It needs an
  avatar with `mixer` and bones named `Root`, `Skateboard`, `Spine_02`, `Spine_03`, `Head`. **It is not only
  drawing**: the push clip's foot-down frame is what makes the board push, so a board never runs without a `Rider`.
  Where no character is drawn, `src/rider/headlessAvatar.ts` stands in with clips that carry only the takes' lengths.
- `SkateCamera` (call `warp()` after any teleport or respawn, for a fresh framing), `SkateAudio` (a board out of
  the listener's earshot plays nothing), `TrickScorer` (`tricks.js`), `packBoard` / `GhostBoard` (`mirror.js`).

`src/rider/SkaterRig.ts` wires these into one skater's kit, in the kit's own flat space. Its owner runs the fixed
tick (0.02 s, as upstream) so it can step the physics world between the board's two halves: `rig.step(dt)`,
`world.step()`, `rig.afterWorldStep()`; then `rig.render(alpha, frameDt)` every frame. The rig never touches the
real camera: it hands out `cameraPose`, which the planet carries through the frame.

The rider is the bear (`src/rider/bear.ts`): `bear.glb` is loaded once and cloned per skater with a skeleton of its
own, the clips are shared, and a toon material paints the helmet's shell in the player's colour
(`src/rider/playerColors.ts`, `setHelmetColor`). `SkaterRig` takes `rider: 'bear' | 'headless'` and `helmet`.

Another player is a `RemoteSkater` (`src/rider/RemoteSkater.ts`): the same bear and the same `Rider`, on a
`GhostBoard` posed from board packs instead of physics. `push(time, pack, frame?)` hands it each stamped pack with
the sender's frame; `render(now, frameDt)` plays them back a little in the past through its own buffer
(`SnapshotBuffer`: the delay follows the packs' spacing and jitter); `frame` is the sender's frame at that playout
time, for the group it is drawn under; `onEvent` passes on the board's events and `speed` its signed speed.

Nobody gets off the board in this game: the walking player, the Ride pin and the leave button are not brought over.
The skater is mounted at spawn and stays mounted.

### The game's rules on the board (`src/game/skater`)

What the roguelike adds to the local board, kept out of the vendored files where it can be:

- **Locked tricks.** `board.unlocked` is the set of trick ids and grind style names this rider has
  (`stats.tricks`), or null for all. A gesture for a locked flip pops a plain ollie; a locked grind style is never
  picked, the nearest unlocked one is.
- **`ComboTracker`** reads the running combo off the board's events with upstream `TrickScorer`'s rules and hands it
  out as data (`ComboTrick[]`): `step(dt, board, events)` every fixed tick, `tricks`, `linkLeft`, `onBank`,
  `onBail`. The score is always `scoreCombo(tracker.tricks, stats.multGrowth)`, the function the room runs. A grind
  is never reported longer than `GRIND_MAX_SECONDS` (12): `grindLeft` counts down to it (the HUD's warning in the
  last 2 s), and at the cap `grindOver` holds and the match calls `LocalSkater.leaveGrind()`, which asks the vendored
  grind for its own jump-off (grind.js's exit fields, performed on the board's next tick; off a closed line toward
  the lower side, the street or the bowl): `grindEnd` with `jumped` and no `ollie`, so the pop scores nothing and the
  link window runs after the landing. The room takes grinds up to `COMBO_LIMITS.maxGrindSeconds`, the cap and a
  second.
- **Bails** lose the combo and stun the board for `COMBO.bailStun`: a flip caught too early, a slam (an `impact`
  whose `closing` speed along the wall's normal is `COMBO.slamSpeed` or more: a wall head-on at full speed is one, a
  glance is not), and `bail(reason)` from outside (water, death). `GatedInput` makes the input neutral while a
  predicate holds (stunned, countdown, dead): the board coasts on. A water bail alone also holds the board where it
  was put back (`LocalSkater.hold`: each tick its velocity along the ground and its yaw are taken away, the hover's
  vertical kept) until the stun ends, so a stunned rider does not roll off the shore back into the sea.
- **Upgrades that change the feel**: `applyBoardStats(stats)` scales the board's tuning from pristine values (top
  speed, push rate, turning, ollie height, flip speed; all ones restores upstream's numbers exactly), and
  `RocketTail` is the burst of speed after a banked combo. The tuning objects are page-wide, which is right because
  only the local board simulates.

Files in `public/` are reached through the engine's `assetUrl` (`src/engine/render/look.js`), never through a
hand-built path: the build is served from a sub-folder and has pages at two depths.

## Multiplayer

Our own, small, and the same code online and offline.

- **`Room`** (`shared/room`) is the authority. It is plain logic with no I/O, timers or randomness of its own:
  `new Room({ seed, buildWorld? })`, `join(id)` (a connection; the player is admitted when its `hello` arrives, so a
  transport never parses messages), `receive(id, raw)`, `leave(id)`, `tick(dt)` at 20 Hz, and `drain()`, which
  returns each outgoing message with the ids it goes to. It owns the round, the world seed, enemies, pickups, health,
  score, XP, levels, upgrades, damage and respawns. **`src/shared/README.md` is the reference** for the messages and
  for what a client must do.
- **Transports.** `server/` runs rooms behind a WebSocket (`/ws?room=<code>`, `/health`, and the built client from
  `dist/`), each room in a worker thread of its own so a world build or a crash touches only that room. It makes the
  player ids. `net/LoopbackConnection` runs a `Room` inside the page, ticked by the game loop, which is how solo play
  and the static (GitHub Pages) build work. The client only ever sees a `Connection`, and holds one `Session` on top
  of it (**`src/net/README.md`**): the state as last told, snapshots sampled a little in the past, the room's clock.
- **A reconnect is a new player**: a new id, level 1, no score. The session retries by itself; the game treats every
  `welcome` as a fresh start. An empty room is kept for 30 s, so a quick reconnect lands on the same planet.
- **Each client simulates its own skater** and sends its state 15 times a second: its frame, its board pack and its
  PM position. The room relays those to the others and uses the position for its own rules.
- **The room decides everything shared.** A client reports what it did (a banked combo, a bail, a level-up choice);
  the room checks it is plausible, applies it and tells everyone. A client never tells the room what happened to
  somebody else.
- **A place is taken or refused, and the allowance grows from the last place taken.** A position report may be
  `MAX_TRAVEL` times the seconds since the last report the room took, plus a slack, from that place; further off it
  is refused and the player is sent a resync. Counting from the last report taken, not the last one received, is
  what lets a hitch (a phone, the network, a starved room thread) pass: the reports after it are taken at once.
  After the room has placed a player (a respawn), reports nearer the old place than the new one are from before
  the client read its placing: for six seconds from the first of them they are ignored whole (no resync clock, no
  speed, no pose), then the ordinary rule is back, so a frozen tab cannot keep the old place alive.
- **Enemies walk the streets** (`shared/room/walkField.ts`). The room's one rule for ground is `world.walkable`;
  an enemy may stand where that holds and no lot is within its radius. From it the room builds a `WalkGrid` per
  world and walker size (cells of about 1.5 m on a cube-sphere), in slices counted in cells so no tick pays for a
  whole grid and every machine builds the same one, and a `WalkField`: the path distance from every cell to the
  nearest player, rebuilt when a player has moved 3 m and at most four times a second. Enemies step down the
  field, so they come round a row of buildings by the streets; a player off the walkable cells (by a wall, on a
  forecourt, in the shallows) starts the field from the walkable cells nearest them, up to 30 m off, so enemies come as
  near as they can stand. Knock-backs land only where an enemy may stand, spawns only on the grid's largest walkable
  part or where the field reaches a player (never on where a skater stands), and a spitter's shot ends at the first
  building in its way.
- **Messages are JSON** with compact arrays for the hot ones, all typed in `shared/protocol.ts`. The protocol has a
  version number; a mismatch is refused at `hello`.
- Late joiners get the whole state in `welcome`. Anything they must see is state, not a one-off event.

## Rules live in one place

Every number that affects play (trick points, XP per level, upgrade effects, damage, enemy stats, wave timing, round
length) is in `src/shared/rules/`, as data plus pure functions. The server applies them; the client reads the same
files to draw the HUD and predict. No gameplay number is written anywhere else.

## The gameplay layer (`src/gameplay`)

Everything in a round that is not the planet and not the players' own skaters is drawn by one object,
`GameplayLayer`: the enemies, spitter blobs, orbs, shockwaves, burning ground, chain arcs, shields, orbit boards,
grind sparks, the bursts of a death or a spawn, and stand-in figures for players that send no board (the server's
bots). **`src/gameplay/README.md`** has the calls and the looks.

- **It is fed only by the `Session`**: `attach(session)` for the one-off messages, `update(dt, session.sample(),
  session.roomTime())` once a frame. It decides nothing; it draws what the room said.
- **One group in planet metres**, parented under the planet like the terrain. Enemies and orbs are instanced: a
  round with 8 players and 80 enemies is 14 draw calls for the whole layer, and a frame allocates nothing once its
  pools are warm.
- **The local skater is told to it** (`setLocal(id, pos, grinding)`), so the shield, the orbit boards and an orb's
  flight follow the player's own physics and not a snapshot 100 ms old.
- Game numbers (radii, ranges, orb values and lifetimes) come from `src/shared/rules`; looks (sizes, colours,
  timings) are in `src/gameplay/looks.ts`.

## The interface (`src/hud`)

Everything drawn over the canvas is one object, `Hud` (DOM and CSS, no canvas, no fonts to download): the combo in
the middle, the XP bar, health, the clock and scoreboard, the level-up cards, the death and results screens, the title
and pause screens, and the labels that follow things in the world (name tags, damage numbers). `src/hud/index.ts`
has the calls in the order a game makes them.

- **The game feeds it, it never reads the game.** It takes the room's messages as they are (`setMe`, `setRound`,
  `setScores`, `offer`, `picked`, `death`, `banked`, `hits`), the running combo every frame (`setCombo`, scored with
  `scoreCombo` like the room does), and screen positions for the labels. It imports `src/shared` and nothing else of
  the game. What it wants back comes through four callbacks: `play`, `pick`, `leave`, `pause`.
- **Its timers run on the room's clock** (`update(roomTime)`, called last in a frame, after that frame's `tag` and
  `damageNumber` calls); its animations run on the page's, so a jump of the room's clock never freezes them.
- **Input goes through the game's input**: `wantsMenu()` says the interface takes menu presses now (pass them to
  `menu(action)`), `wantsKeyboard()` that a text field has the keys.
- **The title** (`widgets/Menus.ts`, `Title`) is a column on the left with Play and a "How to play" button over a
  veil that fades out before the planet's side; the help panel (the same builders as the pause's help) opens over
  that side on the button, and `TitleHelpModel` (tested headless) holds how it opens and closes (the button, Close,
  Esc, a press outside; confirm plays while it is open). Its buttons keep Enter and Space from the game's key
  handler, which would take them as Play. `hud.titleFrame()` is the room the title leaves the planet (right of the
  column, or above it when the title is one column); the game hands it to `TitleOrbit` each frame, which frames the
  planet whole in it with a camera view offset, eased, and the game takes the offset off at Play
  (`orbit.release()`). The panel does not change the frame: open, it covers the planet, which does not move.
- `dev/hud.html` shows every state without a game (`?scene=<name>`, `?autoplay=1`); its smoke module lays each one
  out on a desktop, a phone and a phone held upright, and fails on overlaps or anything off screen.

## The debug menu

The backquote (left of 1), or Debug on the pause screen, opens a drawer over the running game (on a phone held
upright, a sheet over the lower half): every knob of the engine's tuning registry (`src/engine/debug/tuning.js`) with
its value and unit, a dot on what is off its default, the round's shortcuts as buttons, Reset all and Copy changes
(JSON). Opened from the pause screen it lets the round run on; Escape or the backquote close it. Keys a control of it
takes never reach the board, and a touch on it never moves the stick.

- `src/hud/widgets/Debug.ts` draws it from `src/hud/debugModel.ts` (rows, units, what is off and why; tested
  headless), reading the registry through a `DebugSource`, so the HUD still imports nothing of the game.
  `src/game/debug/menu.ts` makes that source and gives the board's knobs (`src/skate/tuning.js`) their places: the
  group is the feature, the start of the label the section.
- The game's own knobs are registered in `src/game/tuning.ts` (`defineTuning`) and read live where they act: the
  street camera, the light and look, the display, the solo round. A knob that does not act on the next frame says
  when it does in its `hint`, or is a `reload` knob (the menu offers the restart).
- **The round's knobs and shortcuts are solo only.** `SOLO` reaches only the in-page room: the game hands it to
  `LoopbackConnection`, which gives it to `Room` as `tuning`; without it the room plays exactly as before. The
  server, `roomRunner` and the bots never pass it, nothing of it goes on the wire, and `src/shared/rules` is never
  changed. Online the menu shows them greyed, saying why.
- The registry keeps the values per browser (localStorage). `?quality=` wins over the menu's Render quality.

## Testing and debugging

- `npm run typecheck`, `npm test`, `npm run build` must pass before work is called done.
- `npm run smoke` (`tools/smoke.mjs`) opens the pages in the system's Chrome with real WebGL, fails on any console
  error or failed request, and rides the board through `window.__game`. Each page's checks are a module in
  `tools/smoke/`, listed in `tools/smoke/pages.mjs`; whoever changes what a page does extends its module.
  `--only=yard,title` runs some of them, `--dist` checks the build served from a sub-folder; screenshots land in
  `tmp/smoke/`. Bounds are loose or relative to the yard, never today's exact speeds. Whole rounds played by a bot
  are not part of the smoke test (a round takes minutes): that is `npm run playtest`, below.
- `npm run playtest -- --seeds 1234,7 [--minutes 5] [--out tmp/playtest] [--shots] [--wall 150|off]`
  (`tools/playtest/round.mjs`): a bot plays whole solo rounds (`?solo&terraform=1`) and the rules are checked as it
  plays. Seeds are page seeds (`?seed=S`); round 1 is played on the world `mixSeed(S, 1)`, named beside it. It writes
  `<out>/<seed>.json` (everything recorded) and `<out>/summary.md`: a table row a seed (tricks, banks, waves that hit,
  kills, orbs taken / dropped / timed out / on a lot, level, deaths, water bails, longest grind), every line and the
  numbers. `--shots` adds pictures every 20 s, at each death, water bail and the wall test. It exits 1 when a line
  fails.
- A line is a rule of `docs/GAME-DESIGN.md` with its numbers from `src/shared/rules`; it passes, or fails with the
  round time and the place (latitude, longitude) of each failure: no page or console error; the round ends at 0:00 and
  the next planet starts clean; enemies alive never above the aim, and waves keep coming while under it; standing still
  20 s on a pavement 0.3 m from a lot (`--wall`, 2:30 by default) the waves still come and the enemies still move;
  spitters from 0:45, brutes from 1:30; enemies spawn over the horizon; mercy; a level's cost; three different cards
  that each change something; a respawn on the ground, clear of enemies, shielded; no enemy on a lot or in the sea;
  every orb on ground a board can ride, a lot's clearance from every lot; at most two water bails in 20 s at one shore,
  a water return off every lot and 3 m from the water, no bail for a dead rider; a grind no longer than the cap; no
  combo open without a trick for longer than a capped grind and its link window; the HUD shows the state. What cannot
  pass or fail is numbers: frames per 2 s, the heap, the chase camera pulled in / lifted / swung, seconds stunned and
  airborne, what the bot did.
- A minute of round takes about 45 s on a loaded desktop, a whole round three to four minutes. Two runs of one seed
  play the same for the first ten seconds or so, then part, so the numbers of one run are one sample, not a replay.
  `node tools/playtest/agree.mjs a.json b.json` says where two runs of a seed part; `node tools/playtest/judge.mjs
  [--out dir]` judges recorded runs again after a change to the checks; `node tools/playtest/pair.mjs [--seconds
  120]` puts two bots in one room on the real server and compares both pages' views every 2 s.
- `src/shared` is tested headless with vitest: frame maths, rules, and the room driven by scripted bot players.
- The game exposes `window.__game` (development and production):
  - `state()`: a plain JSON snapshot (phase, fps, the local skater's PM position, speed, grounded / grinding /
    airborne, combo, score, hp, level, counts of players, enemies and pickups, recent errors);
  - `input.hold(action, seconds)`, `input.stick(x, y, seconds)`, `input.tap(action)`, `input.command('pause' |
    'mute' | 'debug')`: scripted input, so a browser test can ride, ollie and grind without a human;
  - `debug`: the objects themselves (`game`, `app`, `hud`, `session()`, `skater()`, `tracker()`, `layer()`,
    `room()` for the solo room) and helpers for tests: `drive(dir)` (an autopilot toward a direction: its stick is
    given in the skate camera's ground basis, as the game reads one, so it steers the same wherever the camera
    stands), `script(steps)` (input timed in game ticks, so a loaded machine plays the same line), `place(dir,
    heading, speed)`, `heading()`, `dir()`, `enemies()`, `orbs()`, `seaNear()`, `nearestShore(dir)`,
    `fastForward(seconds)` (solo), `hudState()`.
- The game's page takes `?seed=`, `?quality=low|medium|high`, `?solo` (the room runs in the page),
  `?server=<url>` and `?room=<code>`, `?name=`, `?autoplay` (presses Play), and two test knobs for solo:
  `?roundSeconds=<n>` and `?ghosts=<n>` (test players that ride as you do). A test page needs `?solo` or
  `?server`: without either the title asks `/health`, which only the game server answers.
- The game's own smoke modules: `title`, `game` (a whole solo round on a desktop: push, ollie, a kickflip the
  room pays for, a wave that hits an enemy, a level-up card, an orb, a sea bail, pause, leave; the same by touch on
  a phone; the debug menu over a round, and on a phone held upright; frame rate with 64 enemies and two remote
  skaters; four rounds on four worlds with bounds on what is left in memory. `GAME_PARTS=desktop,phone,debug,load`
  runs some of them) and `multiplayer` (starts the real server on a free port and opens two pages in one room: the
  same world, each sees the other ride, one's wave hurts the other, and leaving is seen; the debug menu there shows
  the round's knobs greyed).
- `dev/yard.html` rides the board on flat ground with the upstream park pieces. If skating feels different on the
  planet than in the yard, the planet is wrong. Its `__game` also has `place(x, z, yaw)` and `debug`.
- `dev/planet.html` (`?seed=`, `?quality=`) is one skater on a round's world with nothing else: the pattern for
  composing App + GameWorld + PlanetWorld + LocalSkater. Its smoke module holds the planet to the yard's top speed
  and ollie, rides a full lap, grinds every kind of rail, and rides into the sea, a house and trees.
- `dev/actors.html` (`?seed=`, `?players=`, `?speed=`, `?stress=1`) runs a real in-page round with scripted players
  and draws it with the gameplay layer; a panel triggers every effect. Its smoke module counts draw calls and frame
  time with 120 enemies and 210 orbs.
- `dev/dressing.html` shows the dressing kit and a dressed planet. Its smoke module's night checks (`moonNight`) judge
  a lamp's pool lit against the same spot with every lamp dark (at least 1.4 times, with a counter-check that a moon
  strong enough to drown the lamps brings it under that), and the moon's share of noon on the lamp's own concrete
  pad, the same material on every planet.
- The city plan is tested headless too: `plan.test.ts` (the same plan with every Math call a last bit off),
  `city/lotting.test.ts` (sixty blocks with straight fronts, built to sit on the lots' ties, lotted the same with
  and without the nudge) and `city/sphere/sphere.test.ts`; `tools/city/measure.ts` measures how the big streets
  ride (least centre-line radius, most turn in 10 m, most turn at a junction) for `planet.mjs --streets`.
- `npx tsx tools/buildings/probe.ts [from] [to]` builds the buildings of seeds 1 to 40 without a browser and
  measures on each what `dev/buildings.html` checks on one planet: rays at every building's collider (and how far
  the collider's hit is from the drawn mesh's), shared walls with gaps or doubled faces, and how far a footprint
  stands outside its lot or into another below 2 m. It exits 1 when a seed is over a budget.
- `dev/yard.html?unlock=start` rides with the starting tricks only (`all` by default); its `__game.debug` has the
  combo tracker, `applyStats(partial)` and `rocket(dv, seconds)`.
- The `__game` types and the scripted input live in `src/game/testing.ts`.

## Conventions

- New TypeScript follows Tinyplanet's style: two spaces, single quotes, semicolons, `strict`, no unused locals.
  Vendored JavaScript keeps its own (tabs).
- Comments say why, not what. No commented-out code, no speculative options.
- Every model, texture and sound added gets a line in [ASSETS.md](ASSETS.md): what it is, where it came from, how it
  was made.
- Stay inside the folders your task names. If you need a change elsewhere, say so in your report instead of making it.
