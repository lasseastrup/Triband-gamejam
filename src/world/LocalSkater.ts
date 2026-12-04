import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { packBoard } from '../skate/mirror.js';
import { GRIND } from '../skate/tuning.js';
import type { App } from '../app/App';
import type { InputSource } from '../game/input/Input';
import { LOOK, SUN_FLAT } from '../game/tuning';
import { SkaterRig, type BoardEvent } from '../rider/SkaterRig';
import { anyTangent, planetDirUnder, planetHeading, rollFrame, spawnFrame, toPlanet, type Frame } from '../shared/frame';
import { isFiniteVec, length, normalize, type Vec3 } from '../shared/math';
import { REPORT_FLAGS, type Report } from '../shared/protocol';
import { copyFrame, FrameGroup, lerpFrame } from './FrameGroup';
import { castPlanetShadows, PlanetLight } from './PlanetLight';
import { PHYSICS_DT, type PlanetWorld } from './PlanetWorld';

/** The board's fixed tick is the physics step (PHYSICS_DT); at most this many run per frame (TUNING.maxSteps). */
const TICK = PHYSICS_DT;
const MAX_TICKS = 5;
/** leaveGrind looks at the ground this far either side of the line (metres) for the lower, open side. */
const SIDE_PROBE = 1.5;
/** leaveGrind pops the board this far off a kerb (radians): clear of it, not across the street onto the far kerb. */
const KERB_POP_ANGLE = (20 * Math.PI) / 180;

/**
 * The sun in the skater's flat frame (+Y up): SUN_FLAT's bearing, high, behind and a little left of where the skater
 * first faces (+Z), at the height the debug menu's Look knobs give it (SUN_FLAT's own by default). With a day length
 * it goes round the axis across its bearing, over the top and under the ground: night, by the moon, and day again.
 */
const SUN_BEARING = new THREE.Vector3(SUN_FLAT[0], 0, SUN_FLAT[2]).normalize();
const SUN_AXIS = new THREE.Vector3(0, 1, 0).cross(SUN_BEARING).normalize();
const SUN_COLOR = new THREE.Color(1, 0.95, 0.88);

/** The scene camera's near plane, metres (the skate camera sits a few metres behind the board). */
const NEAR_METRES = 0.08;
/** Puffy clouds closer than this to the camera dissolve (they hang low on tiny worlds), metres. */
const CLOUD_FADE_METRES = 18;

/** Out of bounds: the sea, under the ground, off into space. */
const BOUNDS = {
  /** Below the water's surface by this much over the sea: a water bail. */
  waterDepth: 0.15,
  /** This far under the terrain: fell through the world. */
  underground: 1.5,
  /** This far above the planet's radius, or this fast: flew off. */
  ceiling: 60,
  maxSpeed: 60,
  /** A water bail puts the board down still; the report keeps the bailed flag this long. */
  bailFlagSeconds: 0.5,
};

export type BailReason = 'water' | 'fell' | 'flew';

export interface BailEvent {
  reason: BailReason;
  /** Planet metres where it happened, and the unit direction the skater was put back at. */
  at: Vec3;
  to: Vec3;
}

export interface LocalSkaterOptions {
  app: App;
  world: PlanetWorld;
  input: InputSource;
  rider?: 'bear' | 'headless';
  helmet?: THREE.ColorRepresentation;
}

const _q = new THREE.Quaternion();
const _qs = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _up = new THREE.Vector3();

/**
 * The local skater on the planet: a SkaterRig in the PlanetWorld's Rapier world, the rolling frame, and everything
 * that carries the rig's flat-frame output onto the planet (its visuals' group, the scene camera, the sun and the
 * lights). Per fixed tick (TICK):
 *
 *   rig.step → world.step → rig.afterWorldStep → roll the frame → re-pose the planet body → bounds checks
 *
 * and per frame: rig.render → the group from the frame (interpolated) → the scene camera → the sun.
 */
export class LocalSkater {
  readonly rig: SkaterRig;
  readonly world: PlanetWorld;
  /** The skater's visuals (board, bear) are placed in its flat frame under this group, under the planet's spin. */
  readonly group = new FrameGroup();
  readonly light: PlanetLight;
  /** The frame after the last tick, and the one before it (render interpolation). */
  frame: Frame;
  private prevFrame: Frame;
  /** This tick's board events. */
  events: readonly BoardEvent[] = [];
  /** Tests: false lets the board ride on the sea floor (a lap of a great circle that crosses the sea). */
  waterBails = true;
  /** Game time in seconds (fixed ticks run). */
  time = 0;
  /** Milliseconds the last tick's physics step took, smoothed. */
  physicsMs = 0;
  private acc = 0;
  private bailedAt = -Infinity;
  /** While this says so (a stunned rider, `hold`), the board is held where it stands; null: free. */
  private holding: (() => boolean) | null = null;
  private lastGood: { dir: Vec3; heading: Vec3 } | null = null;
  private readonly bailListeners = new Set<(e: BailEvent) => void>();
  private readonly app: App;
  private readonly sunWorld = new THREE.Vector3();
  /** Radians the sun has gone round since the round began (a day length in the Look knobs). */
  private dayAngle = 0;

  static async create(options: LocalSkaterOptions): Promise<LocalSkater> {
    const group = new FrameGroup();
    const rig = await SkaterRig.create({
      RAPIER,
      world: options.world.physics,
      park: options.world.park,
      parent: group,
      input: options.input,
      at: { x: 0, y: 0, z: 0 },
      rider: options.rider ?? 'bear',
      helmet: options.helmet,
    });
    return new LocalSkater(options, rig, group);
  }

  private constructor(options: LocalSkaterOptions, rig: SkaterRig, group: FrameGroup) {
    this.app = options.app;
    this.world = options.world;
    this.rig = rig;
    this.group = group;
    group.name = 'LocalSkater';
    castPlanetShadows(group);
    const spin = this.app.planet.spin;
    spin.add(group);
    spin.add(this.world.visuals);
    this.light = new PlanetLight(this.app.planet, this.app.scene);
    this.frame = this.world.frame;
    this.prevFrame = copyFrame(this.frame, { q: [0, 0, 0, 1], c: [0, 0, 0] });
    const first = this.world.world.spawnPoints[0];
    this.spawn(first, null);
  }

  // ---- Placing ----------------------------------------------------------------------------------------------------

  /**
   * Puts the board it has at rest on the ground at `dir`: a new frame with `dir` under the origin and `heading` along
   * +Z. The first place of a new skater and a bail's put-back; the game's spawns place fresh (`placeAt`).
   */
  spawn(dir: Vec3, heading: Vec3 | null): void {
    const d = normalize(dir);
    this.placeAt(scaleTo(d, this.world.world.groundRadius(d)), heading, 0);
  }

  /**
   * Puts the board at a PM point (on the ground or above it), facing the PM tangent `heading`, moving at `speed`.
   * `fresh`: a new board (SkaterRig.fresh), so nothing of the last ride comes along; the game's spawns and the tests
   * place this way. Without it (a bail's put-back) the board keeps its timers and cadence and is only moved.
   */
  placeAt(pm: Vec3, heading: Vec3 | null, speed: number, fresh = false): void {
    const R = this.world.R;
    const r = length(pm);
    const dir = normalize(pm);
    // A grind holds the board to its rail, which is somewhere else now: left on, it drags the board back across the
    // planet the next tick (a 'flew' bail every tick until the grind gives up). board.place leaves it on.
    if (!fresh) this.rig.board.grind.endGrind(false);
    this.setFrame(spawnFrame(dir, heading, R), true);
    if (fresh) this.rig.fresh({ x: 0, y: r - R, z: 0 }, 0);
    else this.rig.place({ x: 0, y: r - R, z: 0 }, 0);
    if (speed !== 0) this.rig.board.chassis.setLinearVelocity(new THREE.Vector3(0, 0, speed));
    // The jump moved the planet body (and a fresh board is a new body): the colliders are where they now are, but the
    // scene queries' tree still holds their bounds from the last step, so the first tick's probes would look for the
    // ground in bounds left from wherever the last ride ended (no ground under a fresh board after one ride, ground
    // after another: the same second ridden two ways). Refreshed here, the first tick sees the ground it stands on.
    this.world.refreshQueries();
    // The skate camera frames afresh behind the board (a cut, not a swing round from where it was).
    this.rig.skateCamera.warp();
    this.lastGood = { dir, heading: heading ?? anyTangent(dir) };
  }

  /**
   * Holds the board where it stands for as long as `holdWhile` says so (a rider put back from the sea, stunned): each
   * tick its roll along the ground is taken away, so it does not roll off downhill (back into the sea) with a rider
   * who cannot steer. The ground's push and the hover stay, so it sits on the ground as ever. Let go the first tick
   * `holdWhile` is false.
   */
  hold(holdWhile: () => boolean): void {
    this.holding = holdWhile;
  }

  /** Is the board held now (`hold`)? */
  get held(): boolean {
    return this.holding !== null;
  }

  onBail(fn: (e: BailEvent) => void): () => void {
    this.bailListeners.add(fn);
    return () => this.bailListeners.delete(fn);
  }

  // ---- The fixed tick -------------------------------------------------------------------------------------------

  /** Runs fixed ticks for a frame's worth of time and draws (what a page's frame loop calls). */
  advance(frameDt: number): void {
    this.acc = Math.min(this.acc + frameDt, TICK * MAX_TICKS);
    while (this.acc >= TICK) {
      this.tick();
      this.acc -= TICK;
    }
    this.render(this.acc / TICK, frameDt);
  }

  /** One fixed tick. Returns the tick's board events. */
  tick(): readonly BoardEvent[] {
    const rig = this.rig;
    if (this.holding && !this.holding()) this.holding = null;
    rig.step(TICK);
    if (this.holding) this.stopRolling(true);
    const t0 = performance.now();
    this.world.step();
    this.physicsMs += (performance.now() - t0 - this.physicsMs) * 0.1;
    this.events = rig.afterWorldStep();
    if (this.holding) this.stopRolling(false);
    const p = rig.board.chassis.position;
    this.setFrame(rollFrame(this.frame, [p.x, p.y, p.z], this.world.R), false);
    this.time += TICK;
    this.checkBounds();
    return this.events;
  }

  /**
   * Takes the board's velocity along the ground away (the frame's X and Z: the frame stands on the board, its +Y up),
   * keeping the vertical, which the hover and the ground need. `body`: on the physics body (between the rig's step and
   * the world's); else on the chassis, which the next step starts from.
   */
  private stopRolling(body: boolean): void {
    const c = this.rig.board.chassis;
    if (body) {
      const v = c.body.linvel();
      c.body.setLinvel({ x: 0, y: v.y, z: 0 }, true);
      const w = c.body.angvel();
      c.body.setAngvel({ x: w.x, y: 0, z: w.z }, true);
    } else {
      _v.set(0, c.linearVelocity.y, 0);
      c.setLinearVelocity(_v);
    }
  }

  private setFrame(frame: Frame, jump: boolean): void {
    this.prevFrame = jump ? copyFrame(frame, this.prevFrame) : this.frame;
    this.frame = frame;
    this.world.setFrame(frame);
  }

  private checkBounds(): void {
    const W = this.world.world;
    const pm = this.boardPM;
    const speed = this.rig.board.chassis.linearVelocity.length();
    if (!isFiniteVec(pm) || length(pm) > this.world.R + BOUNDS.ceiling || !(speed < BOUNDS.maxSpeed)) {
      const to = this.lastGood ?? { dir: W.spawnPoints[0], heading: anyTangent(W.spawnPoints[0]) };
      this.bail('flew', pm, to.dir, to.heading);
      return;
    }
    const dir = normalize(pm);
    const r = length(pm);
    const ground = W.ground(dir);
    if (r < ground.radius - BOUNDS.underground) {
      this.bail('fell', pm, dir, this.headingNow(dir));
      return;
    }
    if (this.waterBails && !ground.land && r < W.waterRadius - BOUNDS.waterDepth) {
      const shore = W.nearestShore(dir);
      this.bail('water', pm, shore.dir, shore.heading);
      return;
    }
    if (ground.land && this.grounded) this.lastGood = { dir, heading: this.headingNow(dir) };
  }

  private headingNow(dir: Vec3): Vec3 {
    const b = this.rig.board;
    const f = b.chassis.forward;
    const p = b.chassis.position;
    return planetHeading(this.frame, [p.x, p.y, p.z], [f.x, f.y, f.z]) ?? anyTangent(dir);
  }

  private bail(reason: BailReason, at: Vec3, dir: Vec3, heading: Vec3): void {
    this.spawn(dir, heading);
    this.bailedAt = this.time;
    const e: BailEvent = { reason, at, to: dir };
    for (const f of this.bailListeners) f(e);
  }

  // ---- The frame ----------------------------------------------------------------------------------------------------

  /** Per frame: the rig between its last two ticks, carried onto the planet; the scene camera; the sun and lights. */
  render(alpha: number, frameDt: number): void {
    const app = this.app;
    const R = this.world.R;
    this.rig.render(alpha, frameDt);
    const shown = lerpFrame(this.prevFrame, this.frame, alpha, this.group.frame);
    this.group.setFrame(shown, R);
    this.group.updateMatrixWorld(true);
    const toScene = this.group.matrixWorld;

    // The camera: its position through the group's matrix, its rotation spin · q⁻¹ · pose.
    const pose = this.rig.cameraPose;
    const cam = app.camera;
    cam.position.copy(pose.position).applyMatrix4(toScene);
    app.planet.spin.getWorldQuaternion(_qs);
    _q.set(-shown.q[0], -shown.q[1], -shown.q[2], shown.q[3]);
    cam.quaternion.copy(_qs).multiply(_q).multiply(pose.quaternion);
    const near = NEAR_METRES / R;
    if (cam.fov !== pose.fov || cam.near !== near) {
      cam.fov = pose.fov;
      cam.near = near;
      cam.updateProjectionMatrix();
    }
    cam.updateMatrixWorld();

    // The sun stands in the flat frame: sun_P = q⁻¹ · sun_F, then into the world through the spin.
    const planet = app.planet;
    // A day length turns it once in that many minutes of play (a paused round's frames are 0 s).
    const day = LOOK.dayMinutes * 60;
    if (day > 0) this.dayAngle = (this.dayAngle + (frameDt / day) * Math.PI * 2) % (Math.PI * 2);
    this.flatSun(this.sunWorld).applyQuaternion(_q).applyQuaternion(_qs);
    planet.uniforms.uSunDir.value.copy(this.sunWorld);
    app.space.setSun(this.sunWorld, SUN_COLOR, app.sunIntensity);
    planet.setCloudNearFade(CLOUD_FADE_METRES / R);
    // The ground's detail near the camera (facets, grain) and the planet's own close-up detail (snow glitter): the App
    // turns its close-up on only under its globe controls.
    planet.uniforms.uNearDetail.value.set(1 / R, 1);
    planet.uniforms.uDetailBoost.value = 1;
    // The shadow map reaches a jump's height above the board.
    const board = this.rig.board.chassis.position;
    const reach = (length(toPlanet(shown, [board.x, board.y, board.z])) + 6) / R;
    planet.shadowReach = Math.ceil(reach * 50) / 50;

    // Light the neighbourhood of the board.
    _v.set(board.x, board.y, board.z).applyMatrix4(toScene);
    _up.copy(_v).sub(planet.uniforms.uPlanetCenter.value).normalize();
    this.light.update(_v, _up);
  }

  /** The sun in the flat frame now (see SUN_BEARING), into `out`. */
  private flatSun(out: THREE.Vector3): THREE.Vector3 {
    const h = THREE.MathUtils.degToRad(LOOK.sunHeight);
    out.copy(SUN_BEARING).multiplyScalar(Math.cos(h));
    out.y = Math.sin(h);
    return LOOK.dayMinutes > 0 ? out.applyAxisAngle(SUN_AXIS, this.dayAngle) : out;
  }

  // ---- What the game reads ----------------------------------------------------------------------------------------

  /** The board's position in its flat frame (after the last tick). */
  get boardF(): Vec3 {
    const p = this.rig.board.chassis.position;
    return [p.x, p.y, p.z];
  }

  /** The board's position in planet metres. */
  get boardPM(): Vec3 {
    return toPlanet(this.frame, this.boardF);
  }

  /** The unit direction from the planet's centre through the board. */
  get dir(): Vec3 {
    return planetDirUnder(this.frame, this.boardF);
  }

  /** Forward speed, m/s (upstream's `board.speed`). */
  get speed(): number {
    return this.rig.board.speed;
  }

  /** Metres above the terrain under the board (the pads of the spots stand a little above it). */
  get heightAboveGround(): number {
    const pm = this.boardPM;
    return length(pm) - this.world.world.groundRadius(pm);
  }

  get grounded(): boolean {
    return !!this.rig.board.state.anyProbeGrounded;
  }

  get airborne(): boolean {
    return !!this.rig.board.state.airborne;
  }

  get grinding(): boolean {
    return !!this.rig.board.state.isGrinding;
  }

  /**
   * The line lets go of the board (the grind's time is up: GRIND_MAX_SECONDS, ComboTracker.grindOver). The board's
   * next tick pops it off as the jump off a rail does: the vendored grind's own exit (grind.js `update` asks for it
   * the same way when the action button is let go; `fixedStep` performs it), at the uncharged jump's up speed. That
   * pushes `grindEnd` with `jumped` and no `ollie`, so the pop scores no trick, and the board is off the line for the
   * arc (grind.js's re-grab cooldown). Off a closed line (a bowl's coping, a kerb round a block) it pops square to the
   * line to the side whose ground is lower SIDE_PROBE away: off a kerb onto the carriageway, KERB_POP_ANGLE off the
   * line; off a coping into the bowl, square to it (the jump makes that its widest, 60°). Off an open rail, or where
   * both sides are level, it goes where the stick was held, as a jump does. What was tried: away from the loop's middle
   * (off seed 7's coping the board rolled over the deck into the sea; a city kerb loop may hold the street, not the
   * block); 60° off a kerb (seed 1234: across a narrow street in the air onto the far kerb, a new grind); 20° off a
   * coping (back onto the coping, a new grind).
   */
  leaveGrind(): void {
    const g = this.rig.board.grind;
    if (!g.grinding || g.exitRequested) return;
    const out = g.heldJumpStick();
    const rail = g.rail as { closed: boolean; kerb: boolean } | null;
    if (rail?.closed) {
      const travel = this.rig.board.state.grindTravel as THREE.Vector3;
      const along = new THREE.Vector3(travel.x, 0, travel.z);
      const side = new THREE.Vector3(-travel.z, 0, travel.x);
      if (side.lengthSq() > 1e-8) {
        along.normalize();
        side.normalize();
        const p = this.rig.board.chassis.position;
        const ground = (sign: number): number => {
          const at = toPlanet(this.frame, [p.x + side.x * sign * SIDE_PROBE, p.y, p.z + side.z * sign * SIDE_PROBE]);
          return this.world.world.groundRadius(normalize(at));
        };
        const lift = ground(1) - ground(-1);
        const angle = rail.kerb ? KERB_POP_ANGLE : Math.PI / 2;
        if (Math.abs(lift) > 0.02) out.copy(along).multiplyScalar(Math.cos(angle)).addScaledVector(side, (lift < 0 ? 1 : -1) * Math.sin(angle));
      }
    }
    g.exitRequested = true;
    g.exitIsJump = true;
    g.exitJumpUpSpeed = (GRIND as unknown as { minJumpUpSpeed: number }).minJumpUpSpeed;
    g.exitHeldDir.copy(out);
  }

  /** The protocol's state report (`s.d`): PM position, speed, frame, flags. */
  report(): Report {
    const p = this.boardPM;
    const { q, c } = this.frame;
    let flags = 0;
    if (this.grounded) flags |= REPORT_FLAGS.grounded;
    if (this.airborne) flags |= REPORT_FLAGS.airborne;
    if (this.grinding) flags |= REPORT_FLAGS.grinding;
    if (this.time - this.bailedAt < BOUNDS.bailFlagSeconds) flags |= REPORT_FLAGS.bailed;
    return [p[0], p[1], p[2], this.speed, q[0], q[1], q[2], q[3], c[0], c[1], c[2], flags];
  }

  /** The board pack (`s.b`), in this skater's flat frame. */
  pack(events: readonly BoardEvent[] = []): unknown[] {
    return packBoard(this.rig.board, { events: events as never[] }) as unknown[];
  }

  dispose(): void {
    this.app.planet.uniforms.uNearDetail.value.y = 0;
    this.app.planet.uniforms.uDetailBoost.value = 0;
    this.rig.dispose();
    this.light.dispose();
    this.group.removeFromParent();
    this.world.visuals.removeFromParent();
    this.bailListeners.clear();
  }
}

function scaleTo(d: Vec3, r: number): Vec3 {
  return [d[0] * r, d[1] * r, d[2] * r];
}
