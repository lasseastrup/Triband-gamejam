import './yard.css';
import './planet.css';
import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { loadFBX } from '@engine/render/look.js';
import { App } from '../src/app/App';
import { detectDefaultQuality, type QualityLevel } from '../src/render/quality';
import { GameInput, type InputFrame, type InputSource } from '../src/game/input/Input';
import { collectErrors, scriptedInput } from '../src/game/testing';
import { TrickHud } from '../src/skate/tricks.js';
import { GRIND } from '../src/skate/tuning.js';
import { playerColor } from '../src/rider/playerColors';
import type { BoardEvent } from '../src/rider/SkaterRig';
import { anyTangent, dirToPlanet, planetHeading, toFlat, toPlanet } from '../src/shared/frame';
import { cross, dot, length, moveAlong, normalize, turnTangent, type Vec3 } from '../src/shared/math';
import { buildGameWorld, spotAxes, SPOT_SHAPES, SPOT_SKIRT, type GameWorld } from '../src/shared/world';
import { KERB } from '../src/shared/world/landforms';
import { LocalSkater, type BailEvent } from '../src/world/LocalSkater';
import { PlanetWorld, PHYSICS_DT } from '../src/world/PlanetWorld';
import { buildTitleGround, type TitleGround } from '../src/world/landformMeshes';
import { makePieceTemplates } from '../src/world/spotPieces';
import { Buildings } from '../src/buildings/Buildings';

/**
 * The planet: one skater alone on a round's world (src/shared/world), no rules. What the yard is for the board, this is
 * for the world: the planet's physics, its skate spots, the rolling frame, the camera and the light. `window.__game`
 * places the board anywhere (a direction and a heading, or a run-up to a spot), scripts input and steers along a great
 * circle for tests (tools/smoke/planet.mjs).
 *
 * Query options: `?seed=<n>` (default 1234), `?quality=low|medium|high`, `?rider=headless`, `?terraform=1|0` (the
 * terraformed planet on or off, whatever the shared world's TERRAFORM switch says).
 */

const params = new URLSearchParams(location.search);
const errors = collectErrors();

interface LoggedEvent {
  t: number;
  type: string;
  detail?: string;
}

/** An InputSource that is the player's GameInput unless a test steers (the great-circle autopilot). */
class SteerableInput implements InputSource {
  override: ((dt: number) => InputFrame) | null = null;
  constructor(readonly game: GameInput) {}
  sample(dt: number): InputFrame {
    const own = this.game.sample(dt);
    return this.override ? this.override(dt) : own;
  }
}

function qualityFrom(text: string | null): QualityLevel {
  return text === 'low' || text === 'medium' || text === 'high' ? text : detectDefaultQuality();
}

async function main(): Promise<void> {
  const seed = Number.isInteger(Number(params.get('seed'))) && params.get('seed') ? Number(params.get('seed')) >>> 0 : 1234;
  const loading = document.getElementById('loading')!;

  // The round's world, once: the same GameWorld feeds the renderer (terrain, props), the physics and the spots.
  await RAPIER.init();
  let t0 = performance.now();
  // `?terraform=1` (or 0) overrides the shared world's switch (TERRAFORM) for this page.
  const world = buildGameWorld(seed, params.has('terraform') ? { terraform: params.get('terraform') !== '0' } : {});
  const worldMs = performance.now() - t0;
  const templates = makePieceTemplates((await loadFBX('models/Skatepark.fbx')) as THREE.Object3D);
  t0 = performance.now();
  const pw = new PlanetWorld(RAPIER, world, templates);
  const physicsBuildMs = performance.now() - t0;
  // The city as the game builds it: the streets round the first spawn point at once (the first frame's cost), then,
  // on this inspection page, the rest at once too (the game spreads it over frames).
  t0 = performance.now();
  pw.ensureCity(world.spawnPoints[0] ?? [0, 1, 0], 40, 0);
  const cityFirstMs = performance.now() - t0;
  const cityFirstTiles = pw.landforms.city?.built ?? 0;
  t0 = performance.now();
  pw.ensureCity([0, 1, 0], Infinity, Infinity);
  const cityRestMs = performance.now() - t0;

  const app = new App(document.getElementById('viewport')!, world.spec.params, qualityFrom(params.get('quality')), { externalWorld: true });
  app.showWorld(world.spec.params, world.terrain, world.props, world.openTerrainIndices());

  const gameInput = new GameInput();
  const input = new SteerableInput(gameInput);
  const skater = await LocalSkater.create({
    app,
    world: pw,
    input,
    rider: params.get('rider') === 'headless' ? 'headless' : 'bear',
    helmet: playerColor(0),
  });
  // The city's buildings on the plan's lots (src/buildings/Buildings.ts), drawn and collided as the game will.
  const buildings = new Buildings({ world, quality: qualityFrom(params.get('quality')), light: app.planet.uniforms });
  pw.visuals.add(buildings.group);
  buildings.addColliders(RAPIER, pw.physics, pw.planetBody, pw.park);
  const rig = skater.rig;
  const hud = new TrickHud(rig.scorer);

  // ---- What the page shows and tells tests ----------------------------------------------------------------------
  let fps = 0;
  let frameMs = 0;
  let paused = false;
  let pauseOn: string | null = null;
  let timeScale = 1;
  let lookFrom: THREE.Vector3 | null = null;
  /** Tests: the terrain's near-camera detail off (false), to see that it is there. */
  let nearDetail = true;
  const log: LoggedEvent[] = [];
  /** Every board event and bail while a test records (the log keeps the last 60 only). */
  let recEvents: LoggedEvent[] = [];
  const bails: (BailEvent & { t: number })[] = [];
  const riderStates: { t: number; state: string }[] = [];
  let airborneTicks = 0;
  let lastAirborneAt = -1;
  /** The last jump: ticks in the air, and the board's greatest rise over where it took off (metres, along up). */
  let air: { ticks: number; rise: number; from: number; t: number } | null = null;
  let lastAir: { ticks: number; rise: number; t: number } | null = null;

  rig.onEvent((e: BoardEvent) => {
    log.push({ t: round(skater.time), type: e.type, detail: describe(e) });
    if (log.length > 60) log.shift();
    if (recording && recEvents.length < 5000) recEvents.push(log[log.length - 1]);
    if (pauseOn === e.type) {
      paused = true;
      pauseOn = null;
    }
  });
  skater.onBail((e) => {
    bails.push({ ...e, t: round(skater.time) });
    if (bails.length > 20) bails.shift();
    log.push({ t: round(skater.time), type: `bail:${e.reason}` });
    if (recording) recEvents.push(log[log.length - 1]);
  });

  /** After every tick: the air bookkeeping (radial height, so it reads the same anywhere on the planet). */
  // (The board's airborne flag comes up late in a pop, ~0.7 m up: the rise is counted from the last grounded tick.)
  let groundR = 0;
  /** The largest speed the planet body ever reported (the board's impacts read it: it must stay 0). */
  let planetLinvel = 0;
  function afterTick(): void {
    const v = pw.planetBody.linvel();
    const w = pw.planetBody.angvel();
    planetLinvel = Math.max(planetLinvel, Math.hypot(v.x, v.y, v.z), Math.hypot(w.x, w.y, w.z));
    const r = length(skater.boardPM);
    if (skater.grounded && !skater.airborne && !air) groundR = r;
    if (skater.airborne) {
      airborneTicks++;
      lastAirborneAt = skater.time;
      if (!air) air = { ticks: 0, rise: 0, from: groundR || r, t: skater.time };
      air.ticks++;
      air.rise = Math.max(air.rise, r - air.from);
    } else if (air) {
      lastAir = { ticks: air.ticks, rise: round(air.rise), t: round(air.t) };
      air = null;
    }
  }

  // The skater drives the camera: the App calls this every frame after the planet moved, before shadows and the render.
  let fpsAcc = 0;
  let fpsFrames = 0;
  const debugEl = document.getElementById('debug') as HTMLPreElement;
  let acc = 0;
  let drawn = { calls: 0, triangles: 0 };
  app.renderer.info.autoReset = false;
  app.setCameraRig({
    update: (dt) => {
      // What the last frame drew (shadows and post passes included): the renderer counts across a frame.
      const info = app.renderer.info;
      drawn = { calls: info.render.calls, triangles: info.render.triangles };
      info.reset();
      const f0 = performance.now();
      const frameDt = paused ? 0 : dt * timeScale;
      acc = Math.min(acc + frameDt, PHYSICS_DT * 5);
      while (acc >= PHYSICS_DT && !paused) {
        skater.tick();
        afterTick();
        recordTick();
        acc -= PHYSICS_DT;
      }
      // Stopped (the fixed clock of `advance`, or paused), the page's own frames, which come on the wall clock, leave
      // the rig alone: drawing it poses the skate camera, which the stick is read against, so a frame drawn between a
      // placing and the first tick (or not, as the machine's load had it) made the same scripted ride come out two
      // ways (the bowl rides of tools/smoke/planet.mjs). `advance` draws the rig once a tick; only the views are drawn here.
      if (paused) drawViews();
      else drawFrame(acc / PHYSICS_DT, frameDt);
      gameInput.render();
      hud.render(true);
      frameMs += (performance.now() - f0 - frameMs) * 0.1;
      fpsAcc += dt;
      fpsFrames++;
      if (fpsAcc > 0.5) {
        fps = fpsFrames / fpsAcc;
        fpsAcc = fpsFrames = 0;
        debugEl.textContent = debugText();
      }
    },
  });

  /** The frame's own part (the rider's animator, the camera, the rider-state log), drawn or not. */
  function drawFrame(alpha: number, frameDt: number): void {
    skater.render(alpha, frameDt);
    drawViews();
    if (riderStates[riderStates.length - 1]?.state !== rig.riderState) {
      riderStates.push({ t: round(skater.time), state: rig.riderState });
      if (riderStates.length > 60) riderStates.shift();
      if (pauseOn === rig.riderState) {
        paused = true;
        pauseOn = null;
      }
    }
  }

  /** The test views over the skate camera (a look at the board, orbit, overhead): no state of the ride. */
  function drawViews(): void {
    if (lookFrom) lookAtBoard(lookFrom);
    if (orbitView) orbitCamera(orbitView.view, orbitView.distance);
    if (overheadView) overheadCamera(overheadView.dir, overheadView.metres, overheadView.tilt);
    if (!nearDetail) app.planet.uniforms.uNearDetail.value.y = 0;
  }

  /**
   * Runs `seconds` of game time at once, tick by tick, each tick followed by the frame's own part (the rider's
   * animator times the pushes) as dev/yard.ts's advance does, whatever the machine's load: the scripted rides of
   * tools/smoke/planet.mjs must not depend on when a wall-clock poll comes back. Stops the clock first and leaves it
   * stopped; returns state().
   */
  function advance(seconds: number) {
    paused = true;
    acc = 0;
    const n = Math.round(seconds / PHYSICS_DT);
    for (let i = 0; i < n; i++) {
      skater.tick();
      afterTick();
      recordTick();
      drawFrame(0, PHYSICS_DT);
    }
    return state();
  }

  /**
   * Tests: the camera `metres` over a direction of the planet looking down at it (tilted `tilt` metres back toward the
   * planet's north so it reads as a view, not a map), or null: screenshots of a square, the park, a junction.
   */
  let overheadView: { dir: Vec3; metres: number; tilt: number } | null = null;
  let titleGround: TitleGround | null = null;
  function overheadCamera(dir: Vec3, metres: number, tilt: number): void {
    const centre = app.planet.uniforms.uPlanetCenter.value;
    const toScene = app.planet.spin.matrixWorld;
    const R = pw.R;
    const r = world.groundRadius(dir) / R;
    const at = new THREE.Vector3(dir[0] * r, dir[1] * r, dir[2] * r).applyMatrix4(toScene);
    const up = at.clone().sub(centre).normalize();
    const side = new THREE.Vector3(0, 1, 0).cross(up);
    if (side.lengthSq() < 1e-6) side.set(1, 0, 0);
    const back = up.clone().cross(side.normalize());
    const unit = at.distanceTo(centre) / r / R;
    app.camera.position.copy(at).addScaledVector(up, metres * unit).addScaledVector(back, tilt * unit);
    app.camera.up.copy(back).negate();
    app.camera.lookAt(at);
    app.camera.near = Math.min(app.camera.near, 0.01);
    app.camera.updateMatrixWorld();
  }

  /** Tests: the camera in orbit (screenshots of the whole planet), or null. */
  let orbitView: { view: 'day' | 'terminator'; distance: number } | null = null;
  function orbitCamera(view: 'day' | 'terminator', distance: number): void {
    const centre = app.planet.uniforms.uPlanetCenter.value;
    const rs = new THREE.Vector3(1, 0, 0).applyMatrix4(app.planet.spin.matrixWorld).distanceTo(centre);
    const sun = app.planet.uniforms.uSunDir.value.clone().normalize();
    const v = sun.clone();
    if (view === 'terminator') {
      // Side on to the sun, a little toward it: half the disc lit, the line between day and night across the middle.
      const side = new THREE.Vector3(0, 1, 0).cross(sun);
      if (side.lengthSq() < 1e-6) side.set(1, 0, 0).cross(sun);
      v.copy(side.normalize()).addScaledVector(sun, 0.3).normalize();
    }
    app.camera.position.copy(centre).addScaledVector(v, rs * distance);
    app.camera.up.set(0, 1, 0);
    app.camera.lookAt(centre);
    app.camera.far = Math.max(app.camera.far, rs * (distance + 2));
    app.camera.updateProjectionMatrix();
    app.camera.updateMatrixWorld();
  }

  /** A test's fixed view: the camera at an offset (metres, in the skater's flat frame) from the board's chest height. */
  function lookAtBoard(offset: THREE.Vector3): void {
    const toScene = skater.group.matrixWorld;
    const p = rig.board.chassis.position;
    const at = new THREE.Vector3(p.x, p.y + 0.8, p.z);
    const from = at.clone().add(offset).applyMatrix4(toScene);
    at.applyMatrix4(toScene);
    const centre = app.planet.uniforms.uPlanetCenter.value;
    app.camera.position.copy(from);
    app.camera.up.copy(from).sub(centre).normalize();
    app.camera.lookAt(at);
    app.camera.updateMatrixWorld();
  }

  function state() {
    const B = rig.board;
    const S = B.state;
    const f = skater.frame;
    const combo = rig.scorer.combo;
    return {
      phase: 'planet',
      seed,
      fps: round(fps),
      time: round(skater.time),
      /** Milliseconds per frame on the skater (ticks, rig, camera, light), and per tick in Rapier's step. */
      frameMs: round(frameMs),
      physicsMs: round(skater.physicsMs),
      drawn,
      planetLinvel,
      build: {
        worldMs: Math.round(worldMs),
        physicsMs: Math.round(physicsBuildMs),
        ...mapRound(pw.buildMs),
        city: { firstMs: Math.round(cityFirstMs), firstTiles: cityFirstTiles, restMs: Math.round(cityRestMs), tiles: pw.landforms.city?.total ?? 0 },
      },
      R: round(pw.R),
      waterRadius: round(world.waterRadius),
      pm: skater.boardPM.map(round),
      dir: skater.dir.map((x) => round6(x)),
      boardF: skater.boardF.map(round),
      frame: { q: f.q.map(round6), c: f.c.map(round), norm: round6(Math.hypot(...f.q)) },
      heading: headingPM().map(round6),
      height: round(skater.heightAboveGround),
      land: world.isLand(skater.dir),
      speed: round(skater.speed),
      velocity: round(B.chassis.linearVelocity.length()),
      grounded: skater.grounded,
      airborne: skater.airborne,
      grinding: skater.grinding,
      grindStyle: (S.grindStyle as { name: string } | null)?.name ?? null,
      fakie: !!S.isFakie,
      charging: !!S.ollieCharging,
      riderState: rig.riderState,
      riderStates: riderStates.slice(-30),
      airborneTicks,
      lastAirborneAt: round(lastAirborneAt),
      lastAir,
      combo: combo ? { tricks: combo.tricks.map((t: { name: string }) => t.name), base: Math.round(combo.base), mult: combo.mult } : null,
      score: rig.scorer.session,
      report: skater.report().map(round6),
      events: log.slice(-30),
      bails: bails.slice(),
      spots: pw.spots.rails.size,
      paused,
      errors: errors.slice(-10),
    };
  }

  function headingPM(): Vec3 {
    const c = rig.board.chassis;
    const p = c.position;
    const fw = c.forward;
    return planetHeading(skater.frame, [p.x, p.y, p.z], [fw.x, fw.y, fw.z]) ?? anyTangent(skater.dir);
  }

  function debugText(): string {
    const s = state();
    const mode = s.grinding ? `grinding ${s.grindStyle ?? ''}` : s.grounded ? 'grounded' : 'airborne';
    const d = s.dir;
    const events = log.slice(-6).reverse().map((e) => `${e.t.toFixed(2).padStart(7)} ${e.type}${e.detail ? ` ${e.detail}` : ''}`);
    return [
      `fps     ${s.fps.toFixed(0)}  skater ${s.frameMs.toFixed(2)} ms  physics ${s.physicsMs.toFixed(2)} ms`,
      `speed   ${s.speed.toFixed(2)} m/s ${s.fakie ? 'fakie' : 'regular'}`,
      `state   ${mode}${s.charging ? ' charging' : ''}  ${s.riderState}`,
      `planet  ${d.map((x) => x.toFixed(3)).join(' ')}  ${s.land ? 'land' : 'sea'}`,
      `height  ${s.height.toFixed(2)} m above ground`,
      `frame   q ${s.frame.q.map((x) => x.toFixed(3)).join(' ')}`,
      `        c ${s.frame.c.map((x) => x.toFixed(1)).join(' ')}`,
      `world   seed ${seed}  R ${s.R.toFixed(1)} m  ${pw.spots.rails.size} spots`,
      `score   ${s.score}`,
      'events',
      ...events,
    ].join('\n');
  }

  // ---- Test helpers ----------------------------------------------------------------------------------------------

  /** A run-up to spot n: `back` metres before its pad along its heading, `side` metres to its right, turned `angle` degrees. */
  function spotRun(n: number, o: { back?: number; side?: number; angle?: number; speed?: number; lift?: number } = {}) {
    const spot = world.spots[n];
    if (!spot) throw new Error(`no spot ${n} (there are ${world.spots.length})`);
    const { right, forward, up } = spotAxes(spot);
    const back = o.back ?? 6;
    const side = o.side ?? 0;
    const p: Vec3 = [0, 1, 2].map((i) => spot.origin[i] - forward[i] * back + right[i] * side) as Vec3;
    const d = normalize(p);
    const r = Math.max(world.groundRadius(d), dot(p, d)) + (o.lift ?? 0.05);
    const a = ((o.angle ?? 0) * Math.PI) / 180;
    // The heading turned about the pad's up, then made a tangent of the planet at the start.
    const h0: Vec3 = [0, 1, 2].map((i) => forward[i] * Math.cos(a) + right[i] * Math.sin(a)) as Vec3;
    const h = normalize(sub3(h0, scale3(d, dot(h0, d))));
    void up;
    skater.placeAt(scale3(d, r), h, o.speed ?? 0, true);
    return { dir: d, heading: h };
  }

  /**
   * An ollie beside a rail: the board rolls parallel to it, `side` metres beside it, from `back` metres before its
   * start at `speed`, crouches at once for `hold` seconds and pops, the stick held toward the rail from the pop on.
   */
  function railJump(name: string, o: { side?: number; back?: number; speed?: number; hold?: number; flip?: boolean; spot?: number } = {}) {
    // A spot's own rail when `spot` (an index into world.spots) is given: plazas repeat the pieces.
    const list = o.spot === undefined ? pw.park.railList : (pw.spots.rails.get(world.spots[o.spot]?.id) ?? []);
    const rail = list.find((r) => r.name === name);
    if (!rail) throw new Error(`no rail ${name}`);
    const pts = rail.pm.points;
    const a = pts[0].toArray() as Vec3;
    const b = pts[pts.length - 1].toArray() as Vec3;
    const up = normalize(a);
    const along = normalize(sub3(sub3(b, a), scale3(up, dot(sub3(b, a), up))));
    const right = cross(along, up);
    const side = o.side ?? 0.75;
    const start: Vec3 = [0, 1, 2].map((i) => a[i] - along[i] * (o.back ?? 3.5) + right[i] * side) as Vec3;
    const d = normalize(start);
    // Dropped from the rail's height (the pad under it stands above the terrain): it settles before the crouch.
    const settle = 0.4;
    skater.placeAt(scale3(d, Math.max(world.groundRadius(d), length(a) - 0.3) + 0.05), along, o.speed ?? 5, true);
    const hold = o.hold ?? 0.55;
    let t = -settle;
    input.override = (dt) => {
      t += dt;
      if (t < 0) return { move: { x: 0, y: 0 }, action: false };
      if (t > hold + 1.5) input.override = null;
      // The rail's side in the stick's terms: the board's right (the skate camera sits behind it).
      const c = rig.board.chassis;
      const fw = c.forward;
      const rF: Vec3 = [-fw.z, 0, fw.x];
      const rPM = dirToPlanet(skater.frame, rF);
      const toRail = sub3(a, skater.boardPM);
      const x = t > hold + 0.1 ? (o.flip ? -1 : 1) * Math.sign(dot(rPM, toRail)) : 0;
      return { move: { x, y: 0 }, action: t <= hold };
    };
  }

  /** The flattest great circle through a spawn point (least climb per metre along the whole lap). */
  function flatCircle(): { dir: Vec3; heading: Vec3; normal: Vec3; worstClimb: number } {
    let best: { dir: Vec3; heading: Vec3; worstClimb: number } | null = null;
    const R = pw.R;
    for (const d of world.spawnPoints) {
      for (let a = 0; a < 12; a++) {
        const h = turnTangent(d, anyTangent(d), (a / 12) * Math.PI * 2);
        let worst = 0;
        let prev = world.groundRadius(d);
        for (let s = 1; s <= 2 * Math.PI * R && worst < (best?.worstClimb ?? Infinity); s += 1) {
          const g = world.groundRadius(moveAlong(d, h, s / R));
          worst = Math.max(worst, g - prev);
          prev = g;
        }
        if (!best || worst < best.worstClimb) best = { dir: d, heading: h, worstClimb: worst };
      }
    }
    return { ...best!, normal: normalize(cross(best!.dir, best!.heading)) };
  }

  /**
   * Steers along the great circle with this normal (the stick forward if `push`), or gives the stick back (null).
   * The stick is camera-relative and the skate camera follows the board, so "right" is the board's right.
   */
  function autopilot(normal: Vec3 | null, push = true, speed = Infinity): void {
    if (!normal) {
      input.override = null;
      return;
    }
    input.override = () => {
      const pu = skater.dir;
      const want = normalize(cross(normal, pu));
      const cur = headingPM();
      const ang = Math.atan2(dot(cross(cur, want), pu), dot(cur, want));
      const off = dot(pu, normal) * pw.R;
      const x = Math.max(-1, Math.min(1, -(2.5 * ang - 0.15 * off)));
      // Pushing up to `speed` (m/s), coasting above it.
      return { move: { x, y: push && skater.speed < speed ? 1 : 0 }, action: false };
    };
  }

  /**
   * The nearest prop of a kind to the board (houses, conifers, ...): its PM foot point and direction. With `clear`,
   * the nearest one that stands alone: no other solid prop within that many metres of its foot (a ride at a tree in a
   * wood meets its neighbours first).
   */
  function propNear(kind: string, clear = 0): { dir: Vec3; pm: Vec3; distance: number; scale: number } | null {
    const here = skater.dir;
    const found: Array<{ dir: Vec3; distance: number; scale: number }> = [];
    const solid: Vec3[] = [];
    for (const set of world.props.sets) {
      for (let i = 0; i < set.count; i++) {
        const d = normalize([set.positions[i * 3], set.positions[i * 3 + 1], set.positions[i * 3 + 2]]);
        if (set.kind !== 'bush') solid.push(d);
        if (set.kind === kind) found.push({ dir: d, distance: Math.acos(Math.min(1, dot(d, here))) * pw.R, scale: set.scales[i] * pw.R });
      }
    }
    found.sort((a, b) => a.distance - b.distance);
    const near = Math.cos(clear / pw.R);
    for (const f of found) {
      // Itself is one of the solid props.
      if (clear > 0 && solid.reduce((n, d) => n + (dot(d, f.dir) > near ? 1 : 0), 0) > 1) continue;
      return { dir: f.dir, pm: scale3(f.dir, world.groundRadius(f.dir)), distance: f.distance, scale: f.scale };
    }
    return null;
  }

  /** The levellest ground on the main landmass near the spawn points (sampled), and its slope in radians. */
  function flattest(): { dir: Vec3; slope: number } {
    let best = { dir: world.spawnPoints[0], slope: Infinity };
    for (const p of world.spawnPoints) {
      const t = anyTangent(p);
      for (let s = 0; s <= 30; s += 3) {
        for (let a = 0; a < 8; a++) {
          const d = moveAlong(p, turnTangent(p, t, (a / 8) * Math.PI * 2), s / pw.R);
          if (!world.onMainland(d)) continue;
          // The slope here and a board's length around it: a level patch, not a level point.
          let slope = world.slope(d);
          for (let b = 0; b < 4; b++) slope = Math.max(slope, world.slope(moveAlong(d, turnTangent(d, t, (b / 4) * Math.PI * 2), 2 / pw.R)));
          if (slope < best.slope) best = { dir: d, slope };
        }
      }
    }
    return best;
  }

  /** A sea direction near the board: the closest one at least `depth` metres under the water, or null. */
  function seaNear(depth = 1): Vec3 | null {
    const here = skater.dir;
    const t = anyTangent(here);
    for (let s = 2; s < Math.PI * pw.R; s += 2) {
      for (let a = 0; a < 16; a++) {
        const d = moveAlong(here, turnTangent(here, t, (a / 16) * Math.PI * 2), s / pw.R);
        if (!world.isLand(d) && world.groundRadius(d) < world.waterRadius - depth) return d;
      }
    }
    return null;
  }

  // ---- The terraformed planet: landforms, the Loop, per-tick recording ---------------------------------------------

  /** One physics tick, recorded: the board's radius and the ground's under it, its speed and state, where it is. */
  interface TickSample {
    t: number;
    /** The board's distance from the centre, and the shared world's ground radius under it (metres). */
    r: number;
    g: number;
    speed: number;
    grounded: boolean;
    airborne: boolean;
    grinding: boolean;
    /** Seconds the board's wheels have been off the ground (upstream's ollie.unloadedTime; 0 while grinding). */
    unloaded: number;
    /** On the Loop: its arc length and the lateral offset (metres, + right); null off it. */
    s: number | null;
    u: number | null;
    /** The landform under the board (-1: none). */
    lf: number;
    /** The board's direction from the centre. */
    d: Vec3;
  }
  let recording: TickSample[] | null = null;
  function recordTick(): void {
    if (!recording || recording.length >= 20000) return;
    const d = skater.dir;
    const p = world.loop?.project(d, -1, -1, 12) ?? null;
    recording.push({
      t: round(skater.time),
      r: round6(length(skater.boardPM)),
      g: round6(world.groundRadius(d)),
      speed: round(skater.speed),
      grounded: skater.grounded,
      airborne: skater.airborne,
      grinding: skater.grinding,
      unloaded: round(rig.board.ollie.unloadedTime),
      s: p ? round(p.s) : null,
      u: p ? round(p.t) : null,
      lf: world.landformAt(d)?.id ?? -1,
      d: d.map(round6) as Vec3,
    });
  }

  /** The Loop's (arc length, lateral offset) as a planet direction and the heading along it there. */
  function loopPoint(s: number, t: number): { dir: Vec3; heading: Vec3 } {
    const loop = world.loop;
    if (!loop) throw new Error('this world has no Loop (not terraformed)');
    const L = loop.length;
    const ss = ((s % L) + L) % L;
    const i = loop.knotAtS(ss);
    const j = (i + 1) % loop.n;
    const sj = j === 0 ? L : loop.s[j];
    const u = Math.max(0, Math.min(1, (ss - loop.s[i]) / (sj - loop.s[i] || 1)));
    const dir = loop.pointAtSU(i, u, t);
    const ahead = loop.pointAtSU(j, 0, t);
    const h = sub3(ahead, scale3(dir, dot(ahead, dir)));
    return { dir, heading: normalize(dot(h, h) > 1e-20 ? h : anyTangent(dir)) };
  }

  /** The board on the Loop at (s, t), heading along it turned `angle` degrees to the right, rolling at `speed`. */
  function placeLoop(s: number, t = 0, speed = 0, angle = 0) {
    const { dir, heading } = loopPoint(s, t);
    const h = turnTangent(dir, heading, (-angle * Math.PI) / 180);
    skater.placeAt(scale3(dir, world.groundRadius(dir) + 0.05), h, speed, true);
    return { dir, heading: h, normal: normalize(cross(dir, h)) };
  }

  /**
   * Rides the Loop: steers for a point `ahead` metres on along it, `t` metres off its centre line, pushing while
   * slower than `speed` (null: the stick back).
   */
  function loopPilot(o: { speed?: number; t?: number; ahead?: number } | null): void {
    if (!o) {
      input.override = null;
      return;
    }
    const loop = world.loop;
    if (!loop) throw new Error('this world has no Loop');
    const want = o.speed ?? 7;
    input.override = () => {
      const pu = skater.dir;
      const p = loop.project(pu, -1, -1, 20);
      if (!p) return { move: { x: 0, y: 0 }, action: false };
      const target = loopPoint(p.s + (o.ahead ?? 7), o.t ?? 0).dir;
      const toward = normalize(sub3(target, scale3(pu, dot(target, pu))));
      const cur = headingPM();
      const ang = Math.atan2(dot(cross(cur, toward), pu), dot(cur, toward));
      const x = Math.max(-1, Math.min(1, -2.5 * ang));
      return { move: { x, y: skater.speed < want ? 1 : 0 }, action: false };
    };
  }

  // ---- The city (`?terraform=1` on a planet with one): a pilot down any line, the Ring, kerbs to meet and to grind.

  /** The line pilot's line (offset into its lane), its metres, where it is on it and how far it has come. */
  let pilot: { pts: Vec3[]; cum: number[]; closed: boolean; i: number; progress: number } | null = null;

  /**
   * Rides a line of unit directions `right` metres to the right of it (the right-hand lane), steering for a point
   * `ahead` metres on and pushing while slower than `speed`; null gives the stick back. `linePilotProgress()` says
   * how far along it the board has come.
   */
  function linePilot(o: { line: Vec3[]; closed?: boolean; right?: number; speed?: number; ahead?: number } | null): void {
    if (!o) {
      input.override = null;
      pilot = null;
      return;
    }
    const R = pw.R;
    const n = o.line.length;
    const pts: Vec3[] = o.line.map((p, k) => {
      const a = o.line[Math.max(0, k - 1)];
      const b = o.line[Math.min(n - 1, k + 1)];
      const fwd = normalize(sub3(b, a));
      const right = normalize(cross(fwd, p));
      return normalize(add3(p, scale3(right, (o.right ?? 0) / R)));
    });
    const cum = [0];
    for (let k = 1; k < n; k++) cum.push(cum[k - 1] + Math.acos(Math.min(1, dot(pts[k - 1], pts[k]))) * R);
    const total = cum[n - 1] + (o.closed ? Math.acos(Math.min(1, dot(pts[n - 1], pts[0]))) * R : 0);
    let i = 0;
    let best = -2;
    for (let k = 0; k < n; k++) {
      const c = dot(pts[k], skater.dir);
      if (c > best) {
        best = c;
        i = k;
      }
    }
    const p = (pilot = { pts, cum, closed: !!o.closed, i, progress: 0 });
    const want = o.speed ?? 7;
    const at = (m: number): Vec3 => {
      let mm = o.closed ? ((m % total) + total) % total : Math.min(m, cum[n - 1]);
      let k = 0;
      while (k + 1 < n && cum[k + 1] <= mm) k++;
      if (k + 1 >= n) return pts[o.closed ? 0 : n - 1];
      mm = (mm - cum[k]) / (cum[k + 1] - cum[k] || 1);
      return normalize(add3(scale3(pts[k], 1 - mm), scale3(pts[k + 1], mm)));
    };
    input.override = () => {
      const pu = skater.dir;
      // The nearest knot a little behind to well ahead of the last one.
      let bi = p.i;
      let bc = -2;
      for (let d = -5; d <= 60; d++) {
        let k = p.i + d;
        if (o.closed) k = ((k % n) + n) % n;
        else if (k < 0 || k >= n) continue;
        const c = dot(pts[k], pu);
        if (c > bc) {
          bc = c;
          bi = k;
        }
      }
      let ds = cum[bi] - cum[p.i];
      if (o.closed && ds < -total / 2) ds += total;
      if (o.closed && ds > total / 2) ds -= total;
      p.progress += ds;
      p.i = bi;
      const target = at(cum[bi] + (o.ahead ?? 6));
      const toward = normalize(sub3(target, scale3(pu, dot(target, pu))));
      const cur = headingPM();
      const ang = Math.atan2(dot(cross(cur, toward), pu), dot(cur, toward));
      const x = Math.max(-1, Math.min(1, -2.5 * ang));
      return { move: { x, y: skater.speed < want ? 1 : 0 }, action: false };
    };
  }

  /** The Ring (its roads chained end to end, unit directions) and its right-hand lane's offset; null without a city. */
  /**
   * Where the Loop's paint can be seen: its gate (the first town knot, where the street meets the poured Loop) and
   * the junction its town stretch passes closest to, as unit directions; null without a city.
   */
  function paintPlaces(): { gate: Vec3; junction: Vec3; arms: number } | null {
    const loop = world.loop;
    const plan = world.city;
    if (!loop || !plan || world.loopTown < 2) return null;
    let best = { d: Infinity, at: plan.junctions[0]?.dir ?? loop.knot(0), arms: 0 };
    for (const j of plan.junctions) {
      if (j.arms.length < 3) continue;
      for (let i = 0; i < world.loopTown; i++) {
        const k = loop.knot(i);
        const d = Math.acos(Math.min(1, dot(k, j.dir))) * world.radius;
        if (d < best.d) best = { d, at: j.dir, arms: j.arms.length };
      }
    }
    return { gate: loop.knot(0), junction: best.at, arms: best.arms };
  }

  function cityRing(): { line: Vec3[]; right: number; length: number } | null {
    const plan = world.city;
    if (!plan) return null;
    const R = plan.level;
    const lines = plan.roads
      .filter((r) => r.role === 'ring')
      .map((r) => {
        const out: Vec3[] = [];
        for (let k = 0; k < r.line.length; k += 3) out.push([r.line[k], r.line[k + 1], r.line[k + 2]]);
        return out;
      });
    if (!lines.length) return null;
    const cls = plan.classes[plan.roads.find((r) => r.role === 'ring')!.cls];
    const near = (a: Vec3, b: Vec3) => Math.acos(Math.min(1, dot(a, b))) * R < 1;
    const line = lines.shift()!;
    while (lines.length) {
      const end = line[line.length - 1];
      const k = lines.findIndex((l) => near(l[0], end) || near(l[l.length - 1], end));
      if (k < 0) break;
      const l = lines.splice(k, 1)[0];
      if (!near(l[0], end)) l.reverse();
      line.push(...l.slice(1));
    }
    if (near(line[0], line[line.length - 1])) line.pop();
    let length = 0;
    for (let k = 0; k < line.length; k++) length += Math.acos(Math.min(1, dot(line[k], line[(k + 1) % line.length]))) * R;
    return { line, right: (cls.median / 2 + cls.carriageway / 2) / 2, length: round(length) };
  }

  /** The city's kerb rails (all groups), traced once. */
  let kerbRails: { points: Vec3[]; closed: boolean; name: string }[] | null = null;
  function kerbs() {
    if (!kerbRails) kerbRails = world.cityGround ? world.cityGround.rails.map((r) => ({ points: r.points, closed: r.closed, name: r.name })) : [];
    return kerbRails;
  }

  /**
   * A kerb to meet: a straight stretch of kerb (10 m of it within 3° of straight) with the carriageway on one side and
   * pavement on the other (1.5 m of it across the ride, no lot within 0.2 m of the line). The ride crosses it at `angle` degrees, `up` (carriageway to
   * pavement) or down, starting `back` metres before it: the start, heading and great circle's normal; the `nth`
   * such stretch (0: the first), null if none.
   */
  function kerbPlan(angle: number, up: boolean, back = 2, nth = 0) {
    const city = world.cityGround;
    if (!city) return null;
    const R = pw.R;
    const theta = (angle * Math.PI) / 180;
    let found = 0;
    for (const rail of kerbs()) {
      const P = rail.points;
      // Knots are only where the kerb bends: sample it by metres.
      const cum = [0];
      for (let k = 1; k < P.length; k++) cum.push(cum[k - 1] + length(sub3(P[k], P[k - 1])));
      const at = (x: number): Vec3 => {
        let k = 0;
        while (k + 2 < P.length && cum[k + 1] < x) k++;
        const u = Math.max(0, Math.min(1, (x - cum[k]) / (cum[k + 1] - cum[k] || 1)));
        return normalize(add3(scale3(P[k], 1 - u), scale3(P[k + 1], u)));
      };
      for (let x0 = 6; x0 + 6 < cum[P.length - 1]; x0 += 3) {
        const a = at(x0 - 5);
        const m = at(x0);
        const b = at(x0 + 5);
        // Along the ground (a great circle bends in space by its metres over the planet's radius).
        const t1 = normalize(sub3(sub3(m, a), scale3(m, dot(sub3(m, a), m))));
        const t2 = normalize(sub3(sub3(b, m), scale3(m, dot(sub3(b, m), m))));
        if (dot(t1, t2) < Math.cos((3 * Math.PI) / 180)) continue;
        const T = normalize(sub3(t2, scale3(m, dot(t2, m))));
        const N = normalize(cross(m, T));
        // The carriageway's side: the higher field.
        const fa = city.field(moveAlong(m, N, 1.5 / R));
        const fb = city.field(moveAlong(m, N, -1.5 / R));
        const toPave = fa > fb ? scale3(N, -1) : N;
        // Across: toward the pavement (up) or the carriageway (down), turned off the kerb's line by `angle`.
        const sideways = up ? toPave : scale3(toPave, -1);
        const h = normalize(add3(scale3(T, Math.cos(theta)), scale3(sideways, Math.sin(theta))));
        const start = moveAlong(m, h, -back / R);
        let ok = true;
        // Before the kerb: its own side; after it, 2 m of the other (laterally); no lot near, the city's ground all along.
        const after = Math.min(5, 1.5 / Math.max(0.2, Math.sin(theta)));
        for (let x = -back; x <= after && ok; x += 0.25) {
          const d = moveAlong(m, h, x / R);
          if (world.landformAt(d) !== city || world.lotAt(d, 0.2)) ok = false;
          const f = city.field(d);
          const onCarriageway = f > KERB.face + 0.1;
          const onPavement = f < -0.1;
          // (The kerb itself: 0.6 m either side, more at a shallow angle, where the line is within 15 cm of it longer.)
          if (Math.abs(x) < Math.max(0.6, 0.15 / Math.sin(theta))) continue;
          if ((x < 0) === up ? !onCarriageway : !onPavement) ok = false;
        }
        if (!ok) continue;
        if (found++ < nth) continue;
        return { rail: rail.name, start, heading: h, normal: normalize(cross(start, h)), kerb: m, metres: back + after };
      }
    }
    return null;
  }

  /**
   * An ollie onto a kerb: the board rolls on the carriageway `side` metres from a kerb corner's straight run-in, parallel
   * to it, at `speed`; crouches at once for `hold` seconds and pops, the stick held toward the kerb from the pop on.
   * The corner (kerbCorner), or null if there is none.
   */
  function kerbOllie(o: { before?: number; after?: number; side?: number; speed?: number; hold?: number } = {}) {
    const city = world.cityGround;
    const corner = kerbCorner(o.before ?? 8, o.after ?? 12);
    if (!city || !corner) return null;
    const a = corner.at;
    const up = normalize(a);
    const along = normalize(sub3(corner.tangent, scale3(up, dot(corner.tangent, up))));
    const across = cross(along, up);
    const R = pw.R;
    const side = o.side ?? 0.6;
    // The carriageway's side: the higher field.
    const sign = city.field(moveAlong(up, across, side / R)) > city.field(moveAlong(up, across, -side / R)) ? 1 : -1;
    const d = moveAlong(up, across, (sign * side) / R);
    const settle = 0.1;
    skater.placeAt(scale3(d, world.groundRadius(d) + 0.05), along, o.speed ?? 8, true);
    const hold = o.hold ?? 0.25;
    let t = -settle;
    input.override = (dt) => {
      t += dt;
      if (t > hold + 1.5) input.override = null;
      if (t < 0) return { move: { x: 0, y: 0 }, action: false };
      const fw = rig.board.chassis.forward;
      const rPM = dirToPlanet(skater.frame, [-fw.z, 0, fw.x]);
      const x = t > hold + 0.1 ? Math.sign(dot(rPM, sub3(a, skater.boardPM))) : 0;
      return { move: { x, y: 0 }, action: t <= hold };
    };
    return corner;
  }

  /**
   * A kerb to roll beside: `metres` of a kerb rail turning less than 5° in any 5 m, with the carriageway on one side
   * (no lot within 1.5 m of the rail on that side, no other kerb within 1 m). The rail's knots there as unit directions,
   * every metre, oriented so the carriageway is on their right (linePilot's `right`); null if none.
   */
  function kerbRun(metres = 40) {
    const city = world.cityGround;
    if (!city) return null;
    const R = pw.R;
    for (const rail of kerbs()) {
      const P = rail.points;
      const cum = [0];
      for (let k = 1; k < P.length; k++) cum.push(cum[k - 1] + length(sub3(P[k], P[k - 1])));
      const at = (x: number): Vec3 => {
        let k = 0;
        while (k + 2 < P.length && cum[k + 1] < x) k++;
        const u = Math.max(0, Math.min(1, (x - cum[k]) / (cum[k + 1] - cum[k] || 1)));
        return normalize(add3(scale3(P[k], 1 - u), scale3(P[k + 1], u)));
      };
      for (let x0 = 0; x0 + metres < cum[P.length - 1]; x0 += 5) {
        const line: Vec3[] = [];
        for (let x = x0; x <= x0 + metres; x += 1) line.push(at(x));
        let ok = true;
        let sign = 0;
        for (let k = 5; k + 5 < line.length && ok; k++) {
          const t1 = normalize(sub3(line[k], line[k - 5]));
          const t2 = normalize(sub3(line[k + 5], line[k]));
          if (dot(t1, t2) < Math.cos((5 * Math.PI) / 180)) ok = false;
          const right = normalize(cross(t2, line[k]));
          const s = city.field(moveAlong(line[k], right, 0.5 / R)) > 0 ? 1 : -1;
          if (sign === 0) sign = s;
          for (const w of [0.3, 0.8, 1.5]) {
            const q = moveAlong(line[k], right, (sign * w) / R);
            if (world.landformAt(q) !== city || world.lotAt(q, 0) || city.field(q) < Math.min(w, 1) - 0.2) ok = false;
          }
        }
        if (ok) return { rail: rail.name, line: sign > 0 ? line : line.reverse() };
      }
    }
    return null;
  }

  /**
   * A kerb corner to grind round: a point on a kerb rail with at least `before` metres of it behind and `after` ahead,
   * turning 45° or more in the 6 m after `before` (a block's corner). Where to drop on (PM, `lead` metres before the
   * corner) and the rail's heading there; the rail's metres from there on; null if none.
   */
  function kerbCorner(before = 8, after = 12) {
    for (const rail of kerbs()) {
      const P = rail.points;
      const cum = [0];
      for (let k = 1; k < P.length; k++) cum.push(cum[k - 1] + length(sub3(P[k], P[k - 1])));
      for (let k = 1; k + 1 < P.length; k++) {
        if (cum[k] < before || cum[P.length - 1] - cum[k] < after) continue;
        // The turn over the next 6 m.
        let e = k;
        while (e + 1 < P.length && cum[e] - cum[k] < 6) e++;
        const t0 = normalize(sub3(P[k], P[k - 1]));
        const t1 = normalize(sub3(P[e], P[e - 1]));
        if (dot(t0, t1) > Math.cos(Math.PI / 4)) continue;
        // Its straight run-in: within 5° over the `before` metres.
        let s = k;
        while (s > 0 && cum[k] - cum[s] < before) s--;
        const tin = normalize(sub3(P[s + 1], P[s]));
        if (dot(tin, t0) < Math.cos((5 * Math.PI) / 180)) continue;
        return {
          rail: rail.name,
          at: P[s],
          tangent: normalize(sub3(P[s + 1], P[s])),
          turn: round((Math.acos(Math.max(-1, Math.min(1, dot(t0, t1)))) * 180) / Math.PI),
          metres: round(cum[P.length - 1] - cum[s]),
        };
      }
    }
    return null;
  }

  /** The landforms: kind, name, district, centre, and the kind's own numbers. */
  function landformList() {
    return world.landforms.map((lf) => {
      const any = lf as unknown as Record<string, unknown>;
      return {
        id: lf.id,
        kind: lf.kind,
        name: lf.name,
        district: lf.district,
        centre: lf.centre.map(round6),
        rim: lf.rim.length,
        rails: (pw.landforms.rails.get(lf.id) ?? []).map((r) => r.name),
        level: typeof any.level === 'number' ? round(any.level) : null,
        shape: typeof any.shape === 'string' ? any.shape : null,
        /** A bowl's lip: metres from its centre along local +x. */
        lipX: typeof any.lipAt === 'function' ? round((any.lipAt as (phi: number) => number)(Math.PI / 2)) : null,
        length: typeof any.length === 'number' ? round(any.length) : null,
        /** A park mound's top: its half length and its radius (metres). */
        half: lf.kind === 'park' && typeof any.half === 'number' ? round(any.half) : null,
        radius: lf.kind === 'park' && typeof any.radius === 'number' ? round(any.radius) : null,
        features: lf.kind === 'loop' && world.loop ? world.loop.features.map((f) => ({ ...f, s0: round(f.s0), s1: round(f.s1) })) : undefined,
      };
    });
  }

  /** A landform's tangent plane (plazas and bowls). */
  function planeOf(id: number): { toDir(x: number, z: number): Vec3 } {
    const lf = world.landforms.find((l) => l.id === id) as unknown as { plane?: { toDir(x: number, z: number): Vec3 } } | undefined;
    if (!lf?.plane) throw new Error(`landform ${id} has no plane`);
    return lf.plane;
  }

  /** The board at local (x, z) of a plaza or bowl, heading toward local direction (hx, hz), rolling at `speed`. */
  function placeLocal(id: number, x: number, z: number, hx: number, hz: number, speed = 0, lift = 0.05) {
    const plane = planeOf(id);
    const d = plane.toDir(x, z);
    const ahead = plane.toDir(x + hx * 0.5, z + hz * 0.5);
    const h = normalize(sub3(ahead, scale3(d, dot(ahead, d))));
    skater.placeAt(scale3(d, world.groundRadius(d) + lift), h, speed, true);
    return { dir: d, heading: h, normal: normalize(cross(d, h)) };
  }

  /** Every landform rail (copings, curbs): its name, length, and a point 15 % along it with the tangent there (PM). */
  function landformRails() {
    const out: { landform: number; name: string; length: number; closed: boolean; at: number[]; tangent: number[] }[] = [];
    for (const [id, list] of pw.landforms.rails) {
      for (const r of list) {
        const at = new THREE.Vector3();
        const tangent = new THREE.Vector3();
        r.pm.sample(0.15, at, tangent);
        out.push({ landform: id, name: r.name, length: round(r.length), closed: r.closed, at: at.toArray(), tangent: tangent.toArray() });
      }
    }
    return out;
  }

  /**
   * Ground truth: `n` rays straight down (toward the centre) at random directions, half on or beside landforms, half
   * anywhere on land; each hit on the terrain or a landform's surface (no props, spots or rails) against
   * `world.groundRadius`: the worst differences, and how many missed.
   */
  function groundRays(n = 2000, seedR = 1, near: Vec3 | null = null, metres = 8) {
    let x = seedR >>> 0 || 1;
    const rnd = () => (x = (Math.imul(x, 1664525) + 1013904223) >>> 0) / 4294967296;
    const allowed = new Set<number>([pw.terrainCollider.handle]);
    for (const c of pw.landforms.colliders) if (!pw.park.railOf(c)) allowed.add(c.handle);
    const dirs: Vec3[] = [];
    const lfs = world.landforms;
    let tries = 0;
    while (dirs.length < n && tries++ < n * 50) {
      let d: Vec3;
      if (near) {
        // Round one place (a bowl, a piece): a random direction within `metres` of it.
        d = moveAlong(near, turnTangent(near, anyTangent(near), rnd() * Math.PI * 2), (Math.sqrt(rnd()) * metres) / pw.R);
      } else if (lfs.length && dirs.length % 2 === 0) {
        // Near a landform: a random direction near its centre (or a knot of a ribbon), kept within 10 m of poured ground.
        const lf = lfs[Math.floor(rnd() * lfs.length)];
        const rib = lf as unknown as { n?: number; knot?(i: number): Vec3 };
        const c = rib.knot && rib.n ? rib.knot(Math.floor(rnd() * rib.n)) : lf.centre;
        const a = rnd() * Math.PI * 2;
        const m = rnd() * (rib.knot ? 8 : 22);
        d = moveAlong(c, turnTangent(c, anyTangent(c), a), m / pw.R);
        if (world.pouredDistance(d, 12) > 10) continue;
      } else {
        const z = 2 * rnd() - 1;
        const a = rnd() * Math.PI * 2;
        const s = Math.sqrt(1 - z * z);
        d = [s * Math.cos(a), z, s * Math.sin(a)];
        if (!world.isLand(d)) continue;
      }
      dirs.push(d);
    }
    const f = skater.frame;
    let worst = 0;
    let sum = 0;
    let hits = 0;
    let misses = 0;
    const worstAt: { dir: Vec3; diff: number; poured: boolean; terrain: boolean }[] = [];
    for (const d of dirs) {
      const g = world.groundRadius(d);
      const o = toFlat(f, scale3(d, g + 3));
      const e = toFlat(f, scale3(d, g - 3));
      const dl = normalize(sub3(e, o));
      const ray = new RAPIER.Ray({ x: o[0], y: o[1], z: o[2] }, { x: dl[0], y: dl[1], z: dl[2] });
      const hit = pw.physics.castRay(ray, 6, true, undefined, undefined, undefined, undefined, (c) => allowed.has(c.handle));
      if (!hit) {
        misses++;
        continue;
      }
      const h = hit as unknown as { timeOfImpact?: number; toi?: number };
      const toi = h.timeOfImpact ?? h.toi ?? 0;
      const r = length(toPlanet(f, [o[0] + dl[0] * toi, o[1] + dl[1] * toi, o[2] + dl[2] * toi]));
      const diff = r - g;
      hits++;
      sum += Math.abs(diff);
      worst = Math.max(worst, Math.abs(diff));
      if (Math.abs(diff) > 0.03) worstAt.push({ dir: d, diff: round(diff), poured: world.pouredDistance(d, 2) <= 0, terrain: (hit as unknown as { collider: { handle: number } }).collider.handle === pw.terrainCollider.handle });
    }
    worstAt.sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff));
    return { rays: dirs.length, hits, misses, worst: round(worst), mean: round6(sum / Math.max(1, hits)), over3cm: worstAt.length, worstAt: worstAt.slice(0, 8) };
  }

  /**
   * A seam ride: a straight line (a great circle) that crosses the Loop at `angle` degrees to it, from `before` metres
   * of plain ground before its edge to as many after the far one, where the ground beside is dry and gentle (under
   * `maxSlope` radians) and no feature, other landform or prop is near. The start, its heading, the circle's normal and
   * the line's length; null if the Loop has no such stretch. Both turns (left and right of the Loop) are tried at each s.
   * With `across` false the line only rides onto the Loop, to its centre line (one edge; a shallow angle needs a long
   * straight stretch to cross it whole).
   */
  function seamPlan(angle: number, maxSlope = 0.25, before = 8, across = true) {
    const loop = world.loop;
    if (!loop) return null;
    // The poured Loop (with a city, the line's wild stretch; in town the line is the city's street, never crossed here).
    const poured = world.landforms.find((l) => l.kind === 'loop') ?? loop;
    const theta = (angle * Math.PI) / 180;
    const hw = loop.halfWidth;
    // Props the board would hit within 1.5 m of the line: a house's walls reach 0.8 of its scale, a rock's 0.5, a tree's
    // trunk 0.12, a bush's 0.3 (ridden through, but its leaves report an impact).
    const R0 = pw.R;
    const solid: { d: Vec3; clear: number }[] = [];
    for (const set of world.props.sets) {
      for (let i = 0; i < set.count; i++) {
        const d = normalize([set.positions[i * 3], set.positions[i * 3 + 1], set.positions[i * 3 + 2]]);
        const reach = set.kind === 'house' || set.kind === 'tower' ? 0.8 : set.kind === 'rock' ? 0.5 : set.kind === 'bush' ? 0.3 : 0.12;
        solid.push({ d, clear: 1.5 + reach * set.scales[i] * R0 });
      }
    }
    // Spots off the landforms (their pads and pieces stand on the ground).
    for (const sp of world.spots) solid.push({ d: sp.dir, clear: 7 });
    const metres = across ? 2 * before + (2 * hw) / Math.sin(theta) : before + hw / Math.sin(theta);
    // From the start to the Loop's centre line.
    const toMid = across ? metres / 2 : metres;
    const features = loop.features;
    // The places tried, from where the poured Loop starts (with a city, its first gate; the town's line before it
    // can change length without moving the ground ridden here): every 2.5 m, both turns at each, and where none of
    // those will do, every half metre (a tiny planet's wild quarter may have one clear stretch for a shallow
    // crossing, and the coarse places can step over it).
    const s0 = world.loopTown > 0 ? loop.s[world.loopTown] : 0;
    const coarse = 2 * Math.ceil((loop.length - s0) / 2.5);
    const fine = 2 * Math.ceil((loop.length - s0) / 0.5);
    for (let k = 0; k < coarse + fine; k++) {
      const s = k < coarse ? s0 + Math.floor(k / 2) * 2.5 : s0 + Math.floor((k - coarse) / 2) * 0.5;
      const turn = k % 2 ? theta : -theta;
      // Nothing of a feature (on the Loop, at its edges) along the stretch the line is on it for, and 6 m more.
      const reach = (Math.cos(theta) * hw) / Math.sin(theta) + 6;
      const near = features.some((f) => {
        const a = f.s0 - reach;
        const b = f.s1 + reach;
        return (s >= a && s <= b) || (s + loop.length >= a && s + loop.length <= b) || (s - loop.length >= a && s - loop.length <= b);
      });
      if (near) continue;
      // With a city: not in town (the main street), nor within 20 m of where the Loop leaves it (the gates' leads).
      if (world.loopTown > 0 && (s < loop.s[world.loopTown] + 20 || s > loop.length - 20)) continue;
      // The line through the Loop's centre at s, turned `angle` degrees right (or left) of it; it starts `metres / 2` back.
      const { dir: mid, heading: along } = loopPoint(s, 0);
      const h = turnTangent(mid, along, turn);
      const start = moveAlong(mid, h, -toMid / pw.R);
      const hs = normalize(sub3(mid, scale3(start, dot(mid, start))));
      let ok = true;
      // Onto the Loop once and off it once (a bend can keep the line on it, or bring it back).
      let edges = 0;
      let firstEdge = Infinity;
      let wasOn = !!world.landformAt(start);
      if (wasOn) ok = false;
      for (let m = 0; m <= metres && ok; m += 0.5) {
        const d = moveAlong(start, hs, m / pw.R);
        const lf = world.landformAt(d);
        if (lf && lf !== poured) ok = false;
        else if (!world.isLand(d) || world.slope(d) > maxSlope) ok = false;
        if (!!lf !== wasOn && !edges++) firstEdge = m;
        wasOn = !!lf;
      }
      if (across ? edges !== 2 || wasOn : edges !== 1 || !wasOn) ok = false;
      // The smoke records from 0.3 s in (2.4 m at 8 m/s): the first edge well after that (a bend toward the line can
      // bring it nearer than `before`).
      if (firstEdge < 3.5) ok = false;
      // The smoke rides on a little past the line (3.2 m, or 2.4 m on along the Loop): that ground too.
      const tail = across ? 3.2 : 2.4;
      for (let m = metres; m <= metres + tail && ok; m += 0.5) {
        const d = moveAlong(start, hs, m / pw.R);
        const lf = world.landformAt(d);
        if (across ? !!lf : lf !== poured) ok = false;
        else if (!world.isLand(d) || world.slope(d) > maxSlope) ok = false;
      }
      for (let m = 0; m <= metres + tail && ok; m += 1) {
        const d = moveAlong(start, hs, m / pw.R);
        // Chord distance is close enough at these few metres.
        if (solid.some((x) => (1 - dot(x.d, d)) * 2 * R0 * R0 < x.clear * x.clear)) ok = false;
      }
      if (!ok) continue;
      return { s, along: s - s0, dir: start, heading: hs, normal: normalize(cross(start, hs)), metres, across };
    }
    return null;
  }

  /** groundRadius calls per millisecond: on the Loop's centre line and anywhere on the planet. */
  function groundSpeed() {
    const loopDirs: Vec3[] = [];
    if (world.loop) for (let i = 0; i < world.loop.n; i += 7) loopDirs.push(world.loop.knot(i));
    const any: Vec3[] = [];
    for (let k = 0; k < 4000; k++) {
      const z = 1 - (2 * (k + 0.5)) / 4000;
      const a = k * 2.399963;
      const s = Math.sqrt(1 - z * z);
      any.push([s * Math.cos(a), z, s * Math.sin(a)]);
    }
    const time = (dirs: Vec3[]) => {
      if (!dirs.length) return 0;
      let acc = 0;
      let calls = 0;
      const t0 = performance.now();
      while (performance.now() - t0 < 150) for (const d of dirs) (acc += world.groundRadius(d)), calls++;
      void acc;
      return Math.round(calls / (performance.now() - t0));
    };
    return { anywhere: time(any), loop: time(loopDirs) };
  }

  window.__game = {
    /** Builds the shared world again and says how long it took (the smoke takes the least of three builds). */
    rebuildWorldMs: () => {
      const t = performance.now();
      buildGameWorld(seed, params.has('terraform') ? { terraform: params.get('terraform') !== '0' } : {});
      return Math.round(performance.now() - t);
    },
    state,
    input: scriptedInput(gameInput),
    /** Put the board at a planet direction, facing a planet tangent (null: any), on the ground and still. */
    place: (dir: Vec3, heading: Vec3 | null = null, speed = 0) => {
      const d = normalize(dir);
      skater.placeAt(scale3(d, world.groundRadius(d) + 0.05), heading, speed, true);
    },
    /** Put the board at a PM point (metres from the centre), facing `heading`, rolling at `speed`. */
    placeAt: (pm: Vec3, heading: Vec3 | null, speed = 0) => skater.placeAt(pm, heading, speed, true),
    /** A respawn at a direction (or the first spawn point). */
    spawn: (dir: Vec3 | null = null, heading: Vec3 | null = null) => {
      const d = normalize(dir ?? world.spawnPoints[0]);
      skater.placeAt(scale3(d, world.groundRadius(d)), heading, 0, true);
    },
    spotRun,
    railJump,
    /** The grind jump assist on or off (Featherless's GrindJumpAssist, GRIND.jumpAssist). */
    jumpAssist: (on: boolean) => {
      (GRIND as { jumpAssist: boolean }).jumpAssist = on;
    },
    /** Every spot: its kind, direction, heading, line; and each one's rails (name, PM ends). */
    spots: () =>
      world.spots.map((s, i) => ({
        i,
        id: s.id,
        kind: s.kind,
        dir: s.dir,
        heading: s.heading,
        village: s.village,
        line: s.line,
        landform: s.landform ?? -1,
        rails: (pw.spots.rails.get(s.id) ?? []).map((r) => {
          // A point 15 % along the rail and the rail's direction there (PM): where a test drops onto it.
          const at = new THREE.Vector3();
          const tangent = new THREE.Vector3();
          r.pm.sample(0.15, at, tangent);
          const ends = [r.pm.points[0], r.pm.points[r.pm.points.length - 1]].map((p) => p.toArray().map(round));
          return { name: r.name, length: round(r.length), a: ends[0], b: ends[1], at: at.toArray(), tangent: tangent.toArray() };
        }),
      })),
    spawnPoints: () => world.spawnPoints,
    flatCircle,
    flattest,
    autopilot,
    // The terraformed planet (`?terraform=1`): see the helpers above.
    landforms: landformList,
    landformRails,
    placeLoop,
    loopPoint,
    loopPilot,
    placeLocal,
    /** A landform's local (x, z) as a unit direction (landforms with a plane: plazas, bowls, the park). */
    localDir: (id: number, x: number, z: number) => planeOf(id).toDir(x, z),
    paintPlaces,
    groundRays,
    groundSpeed,
    seamPlan,
    linePilot,
    /** The board on the ground at a unit direction, heading along a tangent there, rolling at `speed`. */
    placeOn: (dir: Vec3, heading: Vec3, speed = 0) => {
      const h = normalize(sub3(heading, scale3(dir, dot(heading, dir))));
      skater.placeAt(scale3(dir, world.groundRadius(dir) + 0.05), h, speed, true);
    },
    linePilotProgress: () => (pilot ? round(pilot.progress) : null),
    cityRing,
    kerbPlan,
    kerbCorner,
    kerbOllie,
    kerbRun,
    /**
     * The camera out in orbit, `distance` planet radii from the centre: on the sun's side ('day') or looking at the
     * terminator ('terminator'); null: back to the skate camera.
     */
    /**
     * The title's draw-only ground (buildTitleGround) in place of the round's landforms (true), or back (false).
     * Built afresh each call; returns its milliseconds and triangles.
     */
    titleGround: (on: boolean) => {
      titleGround?.dispose();
      titleGround = null;
      pw.landforms.group.visible = !on;
      if (!on) return null;
      const t0 = performance.now();
      titleGround = buildTitleGround(world);
      const ms = performance.now() - t0;
      pw.visuals.add(titleGround.group);
      return { ms: round(ms), parts: { city: round(titleGround.ms.city), landforms: round(titleGround.ms.landforms), paint: round(titleGround.ms.paint) }, triangles: titleGround.triangles };
    },
    orbit: (view: 'day' | 'terminator' | null, distance = 3) => {
      orbitView = view ? { view, distance } : null;
    },
    /** Per-tick recording on (cleared) or off; `recorded()` returns the ticks so far. */
    record: (on: boolean) => {
      recording = on ? [] : null;
      recEvents = [];
    },
    recorded: () => recording ?? [],
    recordedEvents: () => recEvents,
    terrain: () => ({
      terraformed: world.landforms.length > 0,
      shapedShare: round(world.shapedShare),
      terraformMs: Math.round(world.terraformMs),
      notes: world.terraformNotes,
      districts: world.districts.map((d) => ({ id: d.id, name: d.name, village: d.village })),
      spawns: world.spawnPoints.length,
      spawnsPoured: world.spawnPoints.filter((p) => world.nearPoured(p, 0)).length,
      triangles: pw.landforms.triangles,
      loop: world.loop
        ? {
            length: round(world.loop.length),
            features: world.loop.features.length,
            /** With a city: the line's first `town` knots (`townMetres` of it) are the main street. */
            town: world.loopTown,
            townMetres: round(world.loop.s[world.loopTown] ?? 0),
          }
        : null,
    }),
    propNear,
    seaNear,
    nearestShore: (dir: Vec3) => world.nearestShore(dir),
    /** Trees, houses and the spots solid (true) or not (false: a bare planet for laps). */
    solids: (on: boolean) => pw.setSolids(on),
    /** The sea bails (true, the game) or lets the board ride its floor (false: laps of great circles). */
    water: (on: boolean) => {
      skater.waterBails = on;
    },
    /** Look at the board from an offset ([x, y, z] metres in its flat frame), or back to the skate camera (null). */
    /** The terrain's detail near the camera on (true, the game) or off. */
    nearDetail: (on: boolean) => {
      nearDetail = on;
    },
    /**
     * Two PM points of spot n for a look test: on its pad's asphalt inside the line (a corner, clear of the piece), and
     * on the ground 2 m beyond its skirt.
     */
    spotSamples: (n: number) => {
      const spot = world.spots[n];
      const { right, forward } = spotAxes(spot);
      const sh = SPOT_SHAPES[spot.kind];
      const at = (x: number, z: number): Vec3 => [0, 1, 2].map((i) => spot.origin[i] + right[i] * x + forward[i] * z) as Vec3;
      const pad = at(sh.halfWidth - 0.55, sh.halfLength - 0.55);
      const g = at(sh.halfWidth + SPOT_SKIRT + 2, 0);
      const gd = normalize(g);
      return { pad, ground: scale3(gd, world.groundRadius(gd)) };
    },
    /** Where PM points are on the screen, as fractions of its width and height (null: behind the camera). */
    screenOf: (points: Vec3[]) => {
      app.camera.updateMatrixWorld();
      return points.map((p) => {
        const v = new THREE.Vector3(p[0], p[1], p[2]).divideScalar(pw.R).applyMatrix4(app.planet.spin.matrixWorld).project(app.camera);
        return v.z > 1 ? null : [(v.x + 1) / 2, (1 - v.y) / 2];
      });
    },
    overhead: (dir: Vec3 | null, metres = 60, tilt = 20) => {
      overheadView = dir ? { dir, metres, tilt } : null;
    },
    openGround: () => world.openGround,
    look: (offset: [number, number, number] | null) => {
      lookFrom = offset ? new THREE.Vector3(...offset) : null;
    },
    pause: (on: boolean) => {
      paused = on;
    },
    advance,
    pauseOn: (what: string | null) => {
      pauseOn = what;
    },
    timeScale: (k: number) => {
      timeScale = Math.max(0, k);
    },
    /** For the console: the skater, the planet world, the shared world and the App. */
    debug: { skater, pw, world: pw.physics, gameWorld: world as GameWorld, app, rig },
  };

  // R respawns at the nearest spawn point.
  window.addEventListener('keydown', (e) => {
    if (e.code !== 'KeyR' || e.repeat) return;
    const here = skater.dir;
    let best = world.spawnPoints[0];
    for (const p of world.spawnPoints) if (dot(p, here) > dot(best, here)) best = p;
    skater.spawn(best, null);
  });
  document.addEventListener('gesturestart', (e) => e.preventDefault());
  app.start();
  loading.remove();
}

function describe(e: BoardEvent): string | undefined {
  if (e.type === 'ollie') return (e.trick as { name?: string } | null)?.name ?? (e.fakie ? 'fakie' : undefined);
  if (e.type === 'grindStart' || e.type === 'grindEnd') return String(e.style ?? '');
  if (e.type === 'vertPop') return `up ${Number(e.upSpeed ?? 0).toFixed(2)} m/s`;
  // An impact: its speed, and how much its normal points up the flat frame (1: a landing, 0: a wall).
  if (e.type === 'impact') return `${Number(e.speed ?? 0).toFixed(2)} m/s up ${Number((e.normal as { y?: number } | undefined)?.y ?? 0).toFixed(2)}`;
  if (e.type === 'land') return `${Number(e.airTime ?? 0).toFixed(2)} s`;
  return undefined;
}

const sub3 = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add3 = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale3 = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const round = (v: number): number => Math.round(v * 1000) / 1000;
const round6 = (v: number): number => Math.round(v * 1e6) / 1e6;
const mapRound = (o: Record<string, number>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [`${k}Ms`, Math.round(v)]));

main().catch((err) => {
  errors.push(String(err?.stack ?? err));
  console.error(err);
  const el = document.getElementById('loading');
  if (el) el.textContent = `The planet failed to load: ${err?.message ?? err}`;
});
