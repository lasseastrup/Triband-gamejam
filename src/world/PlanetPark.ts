import type RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import type { Rail } from '../skate/rail.js';
import { toFlat, toPlanet, type Frame } from '../shared/frame';
import type { Vec3 } from '../shared/math';
import { KERB } from '../shared/world/landforms';

/**
 * The board's park on the planet: it answers `surfaceOf(collider)` and `railOf(collider)` (upstream `SkatePark`) for
 * colliders that hang on the planet body, defined in planet metres (PM), while the board lives in the skater's flat
 * frame F, which rolls every tick.
 *
 * The skate code remembers a rail across ticks (grind.js keeps the rail and its `t` and samples it every tick) and
 * reads a transition's `topY` every tick (drive.js's pump). A world position kept in F goes stale as the planet rolls,
 * so rails keep their knots in PM and answer in the CURRENT frame on every call, and a surface's `topY` is worked out
 * from its PM top point when it is read. The vendored files stay untouched.
 */

/** What the park knows about the frame: the one the planet body is posed at right now. */
export interface FrameSource {
  readonly frame: Frame;
}

/** Upstream's surface info: `{ name, transition: { launchBoostScale, name } | null, topY }`. */
export interface Surface {
  readonly name: string;
  readonly transition: { launchBoostScale: number; name: string } | null;
  readonly topY: number;
}

/** A surface whose top is a PM point: `topY` is that point's height in the current frame. */
class PlanetSurface implements Surface {
  constructor(
    readonly name: string,
    readonly transition: Surface['transition'],
    private readonly topPM: Vec3,
    private readonly frames: FrameSource,
  ) {}

  get topY(): number {
    return toFlat(this.frames.frame, this.topPM)[1];
  }
}

/**
 * A transition whose lip is level (a constant radius, like a bowl's coping): its `topY` is that level under the board
 * (the frame keeps the planet's centre straight under it), and `topYAt(p)` the level along the ray from the centre
 * through `p`, so a probe on a far wall of a wide bowl reads the lip it is riding toward (src/skate/GEOMETRY.md 2).
 */
class LevelSurface implements Surface {
  constructor(
    readonly name: string,
    readonly transition: Surface['transition'],
    private readonly topRadius: number,
    private readonly frames: FrameSource,
  ) {}

  get topY(): number {
    return this.frames.frame.c[1] + this.topRadius;
  }

  topYAt(p: THREE.Vector3): number {
    const c = this.frames.frame.c;
    const dx = p.x - c[0];
    const dy = p.y - c[1];
    const dz = p.z - c[2];
    return c[1] + (this.topRadius * dy) / (Math.hypot(dx, dy, dz) || 1);
  }
}

/** Ground with no top worth pumping to (the terrain, pads, props): upstream's pump only runs on transitions. */
const plain = (name: string): Surface => ({ name, transition: null, topY: -Infinity });

const _a = new THREE.Vector3();
const _b = new THREE.Vector3();

/**
 * A rail that keeps upstream's `Rail` (built in PM) and answers in the current flat frame: every member upstream's
 * Rail has, positions and directions converted on each call. Its length, arc lengths and t are frame-free.
 */
export class PlanetRail {
  readonly colliders: RAPIER.Collider[] = [];
  /** A city kerb (RailSpec.kerb): a board's own sweeps see it only after a pop (PlanetPark.gateBoard). */
  kerb = false;
  /** The rail's collider's bounds in PM (upstream's world box, `box`, is this one in the current frame). */
  pmBox: THREE.Box3 | null = null;
  private readonly flatBox = new THREE.Box3();

  constructor(
    /** Upstream's rail, its knots and samples in PM. */
    readonly pm: Rail,
    private readonly frames: FrameSource,
  ) {}

  /** The bounds in the current frame: the PM box's eight corners carried over (a little generous when turned). */
  get box(): THREE.Box3 | null {
    const b = this.pmBox;
    if (!b) return null;
    this.flatBox.makeEmpty();
    for (let i = 0; i < 8; i++) {
      _a.set(i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z);
      this.flatBox.expandByPoint(this.flatPoint(_a, _b));
    }
    return this.flatBox;
  }

  get name(): string {
    return this.pm.name;
  }
  get closed(): boolean {
    return this.pm.closed;
  }
  get surfaceOffset(): number {
    return this.pm.surfaceOffset;
  }
  get startOffset(): number {
    return this.pm.startOffset;
  }
  get endOffset(): number {
    return this.pm.endOffset;
  }
  get length(): number {
    return this.pm.length;
  }
  get lengths(): number[] {
    return this.pm.lengths;
  }

  /** The sampled centre line in the current frame (new vectors on every read: for drawing and debugging). */
  get points(): THREE.Vector3[] {
    return this.pm.points.map((p) => this.flatPoint(p, new THREE.Vector3()));
  }

  grindRange(): [number, number] {
    return this.pm.grindRange() as [number, number];
  }

  /** Nearest t (0..1 by arc length) to a point in the current frame. */
  closestT(p: THREE.Vector3): number {
    const [x, y, z] = toPlanet(this.frames.frame, [p.x, p.y, p.z]);
    return this.pm.closestT(_a.set(x, y, z));
  }

  /** Position and unit tangent at t, in the current frame. */
  sample(t: number, outPos?: THREE.Vector3 | null, outTangent?: THREE.Vector3 | null): void {
    this.pm.sample(t, _a, _b);
    if (outPos) this.flatPoint(_a, outPos);
    if (outTangent) {
      const q = this.frames.frame.q;
      outTangent.copy(_b).applyQuaternion(_qa.set(q[0], q[1], q[2], q[3]));
    }
  }

  private flatPoint(p: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
    const [x, y, z] = toFlat(this.frames.frame, [p.x, p.y, p.z]);
    return out.set(x, y, z);
  }
}

const _qa = new THREE.Quaternion();

export class PlanetPark {
  private readonly surfaces = new Map<number, Surface>();
  private readonly rails = new Map<number, PlanetRail>();
  readonly railList: PlanetRail[] = [];

  constructor(private readonly frames: FrameSource) {}

  surfaceOf(collider: RAPIER.Collider): Surface | null {
    return this.surfaces.get(collider.handle) ?? null;
  }

  railOf(collider: RAPIER.Collider): PlanetRail | null {
    return this.rails.get(collider.handle) ?? null;
  }

  /** Plain ground: the terrain, a pad, a tree, a house. */
  addGround(collider: RAPIER.Collider, name: string): void {
    this.surfaces.set(collider.handle, plain(name));
  }

  /** A piece's surface with its top point in PM (a transition when `transition` is set). */
  addSurface(collider: RAPIER.Collider, name: string, transition: Surface['transition'], topPM: Vec3): void {
    this.surfaces.set(collider.handle, new PlanetSurface(name, transition, topPM, this.frames));
  }

  /** A transition topping out at a level (radius in metres): a bowl's walls. */
  addLevelSurface(collider: RAPIER.Collider, name: string, transition: Surface['transition'], topRadius: number): void {
    this.surfaces.set(collider.handle, new LevelSurface(name, transition, topRadius, this.frames));
  }

  /**
   * Gives a board its own rail lookup (`board.railOf`, which every grind sweep asks: the deck's cast, the carve, the
   * jump assist): every rail as `railOf`, but a city kerb only while the rider has put the board there (`kerbTakes`).
   * The board's contact code asks the park itself, so a kerb is still a rail to its impacts.
   */
  gateBoard(board: KerbBoard): void {
    board.railOf = (collider) => {
      const rail = collider ? this.railOf(collider) : null;
      return rail && rail.kerb && !kerbTakes(board) ? null : rail;
    };
  }

  /** A rail built by upstream in PM, grindable through `collider`. */
  addRail(collider: RAPIER.Collider, rail: Rail, box: THREE.Box3 | null): PlanetRail {
    const r = new PlanetRail(rail, this.frames);
    r.colliders.push(collider);
    r.pmBox = box;
    this.rails.set(collider.handle, r);
    this.railList.push(r);
    return r;
  }
}

/** What `gateBoard` reads of upstream's board (board.js, ollie.js). */
export interface KerbBoard {
  railOf(collider: RAPIER.Collider | null): unknown;
  readonly state: { isGrinding: boolean; ollieActive: boolean; grindJumpActive: boolean; ballisticLaunchActive: boolean };
  readonly ollie: { unloadedTime: number };
}

/**
 * Off the ground longer than this (seconds) without a pop is a drop from higher than a kerb: twice a kerb's height
 * fallen at plain gravity (0.18 s). Rolling off a kerb's edge falls one kerb's height, 0.13 s at most (the board's air
 * gravity only makes it shorter); measured on the planet page it unloads for 0.08 s at most (tools/smoke/planet.mjs, seeds 22, 52, 1234).
 */
export const KERB_DROP_TIME = Math.sqrt((2 * 2 * KERB.height) / 9.81);

/**
 * May a city kerb take the board now? Only when the rider put it there: grinding already (a kerb carries on round its
 * corner), in an ollie or a jump off a rail, launched off a ramp's lip, or falling from higher than a kerb.
 */
export function kerbTakes(board: KerbBoard): boolean {
  const S = board.state;
  return S.isGrinding || S.ollieActive || S.grindJumpActive || S.ballisticLaunchActive || board.ollie.unloadedTime > KERB_DROP_TIME;
}
