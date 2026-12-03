import * as THREE from 'three';
import type { Buildings } from '../buildings/Buildings';
import type { GameWorld } from '../shared/world';

/** Metres over the board the camera keeps in sight (about the rider's chest). */
const TARGET_HEIGHT = 1.3;
/** Metres the camera stays off a wall it is pulled in front of. */
const WALL_GAP = 0.4;
/** Metres: the closest the camera comes to its target. */
const CLOSEST = 0.9;
/** Metres a second the camera eases back out once the wall is no longer in the way (it pulls in at once). */
const EASE_OUT = 6;
/** Metres between the samples along the camera's line of sight. */
const STEP = 0.25;

const _inv = new THREE.Matrix4();
const _cam = new THREE.Vector3();
const _target = new THREE.Vector3();
const _seg = new THREE.Vector3();
const _p = new THREE.Vector3();
const _dir: [number, number, number] = [0, 0, 0];

/**
 * The chase camera among the buildings: it pulls in. After the skater has placed the scene camera, the line from the
 * rider to the camera is walked in planet metres; where it first passes inside a building (a lot's footprint, grown by
 * WALL_GAP, below its roof), the camera comes forward to just short of it, on the same line, so it still looks at the
 * rider and never stands in a wall. It snaps in (a wall must never be seen from inside) and eases back out at EASE_OUT.
 * Chosen over lifting (a lift over a 9-storey tower would leave the rider a dot) and over fading walls (the buildings
 * are one merged mesh: no wall can fade alone). Allocation-free per frame.
 */
export class StreetCamera {
  /** Metres the camera was pulled in on the last frame (0: where the skate camera put it). */
  pulled = 0;
  /** Frames pulled in since the round began (for tests). */
  pulledFrames = 0;
  /** The point kept in sight on the last frame, in planet metres (for tests: the line it cleared runs from here). */
  readonly target = new THREE.Vector3();
  private allowed = Infinity;
  private readonly heights = new Map<number, number>();

  constructor(
    private readonly world: GameWorld,
    buildings: Buildings,
  ) {
    // Each building's roof (its crown included) above its lot's level, by lot id.
    buildings.lots.forEach((lot, i) => {
      const d = buildings.designs[i];
      this.heights.set(lot.id, d.height + (d.crown?.height ?? 0));
    });
  }

  /**
   * `camera`: the scene camera as the skate camera left it. `toScene`: planet metres to the scene (the buildings'
   * group's matrixWorld). `boardPM`: the board in planet metres. `dt`: the frame's seconds.
   */
  apply(camera: THREE.PerspectiveCamera, toScene: THREE.Matrix4, boardPM: THREE.Vector3, dt: number): void {
    const w = this.world;
    if (!w.lots.length) return;
    _inv.copy(toScene).invert();
    _cam.copy(camera.position).applyMatrix4(_inv);
    _target.copy(boardPM).normalize().multiplyScalar(TARGET_HEIGHT).add(boardPM);
    this.target.copy(_target);
    _seg.subVectors(_cam, _target);
    const len = _seg.length();
    if (len < 1e-3) return;
    let hit = Infinity;
    for (let t = STEP; t <= len + WALL_GAP; t += STEP) {
      _p.copy(_seg).multiplyScalar(Math.min(t, len) / len).add(_target);
      const r = _p.length();
      _dir[0] = _p.x / r;
      _dir[1] = _p.y / r;
      _dir[2] = _p.z / r;
      const lot = w.lotAt(_dir, WALL_GAP);
      if (!lot) continue;
      const roof = this.heights.get(lot.id) ?? lot.storeys * 3;
      if (r - lot.level < roof + WALL_GAP) {
        hit = t;
        break;
      }
    }
    const room = hit === Infinity ? len : Math.max(CLOSEST, hit - WALL_GAP);
    // In at once, out gently.
    this.allowed = room < this.allowed ? room : Math.min(room, this.allowed + EASE_OUT * dt);
    const keep = Math.min(len, this.allowed);
    this.pulled = len - keep;
    if (this.pulled < 1e-3) return;
    this.pulledFrames++;
    _p.copy(_seg).multiplyScalar(keep / len).add(_target).applyMatrix4(toScene);
    camera.position.copy(_p);
    camera.updateMatrixWorld();
  }

  /** A respawn or a teleport: no easing out from where the camera was. */
  reset(): void {
    this.allowed = Infinity;
    this.pulled = 0;
  }
}
