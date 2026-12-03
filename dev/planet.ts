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
import { anyTangent, dirToPlanet, planetHeading } from '../src/shared/frame';
import { cross, dot, length, moveAlong, normalize, turnTangent, type Vec3 } from '../src/shared/math';
import { buildGameWorld, spotAxes, SPOT_SHAPES, SPOT_SKIRT, type GameWorld } from '../src/shared/world';
import { LocalSkater, type BailEvent } from '../src/world/LocalSkater';
import { PlanetWorld, PHYSICS_DT } from '../src/world/PlanetWorld';
import { makePieceTemplates } from '../src/world/spotPieces';

/**
 * The planet: one skater alone on a round's world (src/shared/world), no rules. What the yard is for the board, this is
 * for the world: the planet's physics, its skate spots, the rolling frame, the camera and the light. `window.__game`
 * places the board anywhere (a direction and a heading, or a run-up to a spot), scripts input and steers along a great
 * circle for tests (tools/smoke/planet.mjs).
 *
 * Query options: `?seed=<n>` (default 1234), `?quality=low|medium|high`, `?rider=headless`.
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
  const world = buildGameWorld(seed);
  const worldMs = performance.now() - t0;
  const templates = makePieceTemplates((await loadFBX('models/Skatepark.fbx')) as THREE.Object3D);
  t0 = performance.now();
  const pw = new PlanetWorld(RAPIER, world, templates);
  const physicsBuildMs = performance.now() - t0;

  const app = new App(document.getElementById('viewport')!, world.spec.params, qualityFrom(params.get('quality')), { externalWorld: true });
  app.showWorld(world.spec.params, world.terrain, world.props);

  const gameInput = new GameInput();
  const input = new SteerableInput(gameInput);
  const skater = await LocalSkater.create({
    app,
    world: pw,
    input,
    rider: params.get('rider') === 'headless' ? 'headless' : 'bear',
    helmet: playerColor(0),
  });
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
    if (pauseOn === e.type) {
      paused = true;
      pauseOn = null;
    }
  });
  skater.onBail((e) => {
    bails.push({ ...e, t: round(skater.time) });
    if (bails.length > 20) bails.shift();
    log.push({ t: round(skater.time), type: `bail:${e.reason}` });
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
  app.setCameraRig({
    update: (dt) => {
      const f0 = performance.now();
      const frameDt = paused ? 0 : dt * timeScale;
      acc = Math.min(acc + frameDt, PHYSICS_DT * 5);
      while (acc >= PHYSICS_DT && !paused) {
        skater.tick();
        afterTick();
        acc -= PHYSICS_DT;
      }
      skater.render(acc / PHYSICS_DT, frameDt);
      if (lookFrom) lookAtBoard(lookFrom);
      if (!nearDetail) app.planet.uniforms.uNearDetail.value.y = 0;
      if (riderStates[riderStates.length - 1]?.state !== rig.riderState) {
        riderStates.push({ t: round(skater.time), state: rig.riderState });
        if (riderStates.length > 60) riderStates.shift();
        if (pauseOn === rig.riderState) {
          paused = true;
          pauseOn = null;
        }
      }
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
      planetLinvel,
      build: { worldMs: Math.round(worldMs), physicsMs: Math.round(physicsBuildMs), ...mapRound(pw.buildMs) },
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
    skater.placeAt(scale3(d, r), h, o.speed ?? 0);
    return { dir: d, heading: h };
  }

  /**
   * An ollie beside a rail: the board rolls parallel to it, `side` metres beside it, from `back` metres before its
   * start at `speed`, crouches at once for `hold` seconds and pops, the stick held toward the rail from the pop on.
   */
  function railJump(name: string, o: { side?: number; back?: number; speed?: number; hold?: number; flip?: boolean } = {}) {
    const rail = pw.park.railList.find((r) => r.name === name);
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
    skater.placeAt(scale3(d, Math.max(world.groundRadius(d), length(a) - 0.3) + 0.05), along, o.speed ?? 5);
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
  function autopilot(normal: Vec3 | null, push = true): void {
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
      return { move: { x, y: push ? 1 : 0 }, action: false };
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

  window.__game = {
    state,
    input: scriptedInput(gameInput),
    /** Put the board at a planet direction, facing a planet tangent (null: any), on the ground and still. */
    place: (dir: Vec3, heading: Vec3 | null = null, speed = 0) => {
      const d = normalize(dir);
      skater.placeAt(scale3(d, world.groundRadius(d) + 0.05), heading, speed);
    },
    /** Put the board at a PM point (metres from the centre), facing `heading`, rolling at `speed`. */
    placeAt: (pm: Vec3, heading: Vec3 | null, speed = 0) => skater.placeAt(pm, heading, speed),
    /** A respawn at a direction (or the first spawn point). */
    spawn: (dir: Vec3 | null = null, heading: Vec3 | null = null) => skater.spawn(dir ?? world.spawnPoints[0], heading),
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
    look: (offset: [number, number, number] | null) => {
      lookFrom = offset ? new THREE.Vector3(...offset) : null;
    },
    pause: (on: boolean) => {
      paused = on;
    },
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
