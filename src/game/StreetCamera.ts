import * as THREE from 'three';
import type { Buildings } from '../buildings/Buildings';
import type { FurnitureSight, SightHit } from '../dressing/sight';
import { sightHit } from '../dressing/sight';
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

/**
 * Street furniture. Metres from the line of sight (and from its track on the ground) at which an item starts to move
 * the camera: early, so the move can be spread over several frames.
 */
const FURNITURE_MARGIN = 0.9;
/** Metres a second the camera moves for the furniture, toward where it must be, and back once it is clear. */
const FURNITURE_IN = 9;
const FURNITURE_OUT = 3;
/** Metres the camera stays off an item it is pulled in front of. */
const FURNITURE_GAP = 0.3;
/** Items whose top is at most this many metres over their foot (planters, benches, shrubs) are lifted over. */
const LOW_TOP = 2.0;
/** Metres the line of sight passes over a low item's top when lifted over it. */
const LIFT_CLEAR = 0.25;
/** The most the camera is lifted (metres). */
const LIFT_MOST = 2.2;
/** Items whose bottom is at least this many metres over their foot (a tree's crown, a lamp's head) are ducked under. */
const HOVER = 1.8;
/** Metres the line of sight passes under such an item. */
const DUCK_CLEAR = 0.25;
/** The lowest the camera ducks to: metres over the rider's chest (lower, the rider is seen from the ground). */
const DUCK_LOWEST = -0.2;
/** Items looked for per frame at most. */
const NEAR_MOST = 256;

const _inv = new THREE.Matrix4();
const _cam = new THREE.Vector3();
const _target = new THREE.Vector3();
const _seg = new THREE.Vector3();
const _p = new THREE.Vector3();
const _up = new THREE.Vector3();
const _from = new THREE.Vector3();
const _to = new THREE.Vector3();
const _turn = new THREE.Quaternion();
const _dir: [number, number, number] = [0, 0, 0];
const _near = new Int32Array(NEAR_MOST);
const _hit: SightHit = sightHit();

/** `now` moved toward `goal` by at most `inRate` (away from 0) or `outRate` (toward 0) times `dt`. */
function toward(now: number, goal: number, inRate: number, outRate: number, dt: number): number {
  const rate = Math.abs(goal) > Math.abs(now) && Math.sign(goal) !== -Math.sign(now) ? inRate : outRate;
  const step = rate * dt;
  return Math.abs(goal - now) <= step ? goal : now + Math.sign(goal - now) * step;
}

/**
 * The chase camera among the buildings and the street furniture.
 *
 * Buildings: it pulls in. After the skater has placed the scene camera, the line from the rider to the camera is
 * walked in planet metres; where it first passes inside a building (a lot's footprint, grown by WALL_GAP, below its
 * roof), the camera comes forward to just short of it, on the same line, so it still looks at the rider and never
 * stands in a wall. It snaps in (a wall must never be seen from inside) and eases back out at EASE_OUT. Chosen over
 * lifting (a lift over a 9-storey tower would leave the rider a dot) and over fading walls (the buildings are one
 * merged mesh: no wall can fade alone).
 *
 * Street furniture (the dressing, as `FurnitureSight` boxes round what is seen of each item; thin things, a lamp's
 * pole or a trunk under 0.4 m, are left to cross the view): it moves the camera smoothly, never in one jump. An item
 * counts once the line of sight comes within FURNITURE_MARGIN of it and its track on the ground crosses its footprint
 * grown by as much, so before it is in the way; the camera then moves toward where it clears the item at FURNITURE_IN
 * metres a second, and back at FURNITURE_OUT once clear. What is low (a planter, a bench, a shrub: top at most
 * LOW_TOP) is lifted over, the line passing LIFT_CLEAR over its top (up to LIFT_MOST); what hangs over head (a tree's
 * crown, a lamp's head) is ducked under, the line passing DUCK_CLEAR under it: both small moves, where pulling in
 * before a crown or a planter would come metres forward; the camera turns with the lift to keep the rider where it
 * was on screen. What stands tall from the ground (a kiosk, a stall, a vending machine, a floodlight's mast) is pulled
 * in front of, as a wall. Should the eased camera still find an item between it and the rider (or stand in one), it is
 * pulled in front of it at once, as for walls: a rare jump rather than a hidden rider. No fading: the dressing is one
 * merged mesh. Allocation-free per frame.
 */
export class StreetCamera {
  /** Metres the camera was pulled in on the last frame (0: where the skate camera put it). */
  pulled = 0;
  /** Frames pulled in since the round began (for tests). */
  pulledFrames = 0;
  /** Metres the camera was lifted over low furniture (less what it ducked under crowns), and brought in before tall furniture, on the last frame. */
  lifted = 0;
  furniturePulled = 0;
  /** Frames the furniture moved the camera since the round began (for tests). */
  furnitureFrames = 0;
  /** Frames the eased move was not enough and the camera was pulled in at once (for tests: rare). */
  furnitureSnaps = 0;
  /** Tests only: false leaves the furniture out (the camera as it was before it knew of it). */
  furniture = true;
  /** The point kept in sight on the last frame, in planet metres (for tests: the line it cleared runs from here). */
  readonly target = new THREE.Vector3();
  private allowed = Infinity;
  /** The furniture's move now: metres up (down when negative) and metres pulled in along the line of sight. */
  private rise = 0;
  private pullBy = 0;
  private readonly heights = new Map<number, number>();

  constructor(
    private readonly world: GameWorld,
    buildings: Buildings,
    private readonly sight: FurnitureSight | null = null,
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
    this.lifted = 0;
    this.furniturePulled = 0;
    _inv.copy(toScene).invert();
    _cam.copy(camera.position).applyMatrix4(_inv);
    _up.copy(boardPM).normalize();
    _target.copy(_up).multiplyScalar(TARGET_HEIGHT).add(boardPM);
    this.target.copy(_target);
    _seg.subVectors(_cam, _target);
    let len = _seg.length();
    if (len < 1e-3) return;
    let moved = false;
    if (this.sight && this.furniture) moved = this.clearFurniture(len, dt);
    if (moved) {
      // The line of sight now ends where the furniture left the camera.
      _seg.subVectors(_cam, _target);
      len = _seg.length();
    }
    let room = len;
    if (w.lots.length) {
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
      room = hit === Infinity ? len : Math.max(CLOSEST, hit - WALL_GAP);
    }
    // In at once, out gently.
    this.allowed = room < this.allowed ? room : Math.min(room, this.allowed + EASE_OUT * dt);
    const keep = Math.min(len, this.allowed);
    this.pulled = len - keep;
    if (this.pulled >= 1e-3) {
      this.pulledFrames++;
      _cam.copy(_seg).multiplyScalar(keep / len).add(_target);
      moved = true;
    }
    if (!moved) return;
    _p.copy(_cam).applyMatrix4(toScene);
    if (this.lifted !== 0) {
      // Turn as much as the lift moved the camera round the rider, so the rider stays where it was on screen.
      _from.copy(_target).applyMatrix4(toScene);
      _to.copy(_from).sub(_p).normalize();
      _from.sub(camera.position).normalize();
      _turn.setFromUnitVectors(_from, _to);
      camera.quaternion.premultiply(_turn);
    }
    camera.position.copy(_p);
    camera.updateMatrixWorld();
  }

  /**
   * Moves `_cam` (planet metres) for the furniture near the line from `_target` (`_seg`, `len` long): eased toward
   * clearing what is coming into the way, then at once in front of anything still in it. Whether it moved it.
   */
  private clearFurniture(len: number, dt: number): boolean {
    const sight = this.sight!;
    const tx = _target.x, ty = _target.y, tz = _target.z;
    let cx = _cam.x, cy = _cam.y, cz = _cam.z;
    // The camera's height over the target, along the planet's up at the rider.
    const rise = _seg.dot(_up);
    let n = sight.near(tx, ty, tz, cx, cy, cz, FURNITURE_MARGIN, _near);
    let lift = 0;
    let duck = 0;
    let pull = 0;
    for (let k = 0; k < n; k++) {
      const i = _near[k];
      if (sight.thin[i]) continue;
      const h = sight.test(i, tx, ty, tz, cx, cy, cz, FURNITURE_MARGIN, _hit);
      // Not coming into the way, or the rider in it (on a planter, under a crown off a ramp): nothing to clear.
      if (h.startInside || h.distance >= FURNITURE_MARGIN || h.over < 0) continue;
      const top = sight.boxTop(i, tx, ty, tz, _up);
      if (sight.top(i) - sight.height(i) >= HOVER) {
        // Under it: the line at its highest over the footprint (where it leaves it) passes DUCK_CLEAR under it.
        const room = top - sight.height(i) - DUCK_CLEAR;
        const at = Math.min(1, h.leave);
        if (rise * at > room) duck = Math.max(duck, Math.min(rise - DUCK_LOWEST, room > 0 ? rise - room / at : Infinity));
      } else if (sight.top(i) <= LOW_TOP) {
        // Over it: the line at its lowest over the footprint (where it comes over it) passes LIFT_CLEAR over its top.
        const need = top + LIFT_CLEAR;
        const at = Math.max(h.over, 0.05);
        if (rise * at < need) lift = Math.max(lift, Math.min(LIFT_MOST, need / at - rise));
      } else {
        // In front of it.
        pull = Math.max(pull, len - Math.max(CLOSEST, h.at * len - FURNITURE_GAP));
      }
    }
    this.rise = toward(this.rise, lift - duck, FURNITURE_IN, FURNITURE_OUT, dt);
    this.pullBy = toward(this.pullBy, pull, FURNITURE_IN, FURNITURE_OUT, dt);
    _cam.addScaledVector(_up, this.rise).sub(_target);
    let l = _cam.length();
    _cam.multiplyScalar(Math.max(CLOSEST, l - this.pullBy) / l).add(_target);
    // Anything still between the camera and the rider, or the camera in it: in front of it at once.
    cx = _cam.x;
    cy = _cam.y;
    cz = _cam.z;
    l = _p.subVectors(_cam, _target).length();
    let first = Infinity;
    n = sight.near(tx, ty, tz, cx, cy, cz, 0.1, _near);
    for (let k = 0; k < n; k++) {
      const i = _near[k];
      if (sight.thin[i]) continue;
      const h = sight.test(i, tx, ty, tz, cx, cy, cz, 0, _hit);
      if (h.startInside || h.enter < 0) continue;
      first = Math.min(first, h.enter * l);
    }
    if (first < Infinity) {
      const keep = Math.max(CLOSEST, first - FURNITURE_GAP);
      if (keep < l) {
        _cam.copy(_p).multiplyScalar(keep / l).add(_target);
        this.pullBy += l - keep;
        this.furnitureSnaps++;
      }
    }
    this.lifted = this.rise;
    this.furniturePulled = Math.max(0, len - _p.subVectors(_cam, _target).length());
    if (Math.abs(this.rise) < 1e-4 && this.pullBy < 1e-4) return false;
    this.furnitureFrames++;
    return true;
  }

  /** A respawn or a teleport: no easing out from where the camera was. */
  reset(): void {
    this.allowed = Infinity;
    this.pulled = 0;
    this.rise = 0;
    this.pullBy = 0;
  }
}
