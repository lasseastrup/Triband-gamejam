import * as THREE from 'three';
import type { Buildings } from '../buildings/Buildings';
import type { FurnitureSight, SightHit } from '../dressing/sight';
import { sightHit } from '../dressing/sight';
import type { GameWorld } from '../shared/world';
import { STREET } from './tuning';

/** Metres over the board the camera keeps in sight (about the rider's chest). */
const TARGET_HEIGHT = 1.3;
// The metres the camera stays off a wall it is pulled in front of (`wallGap`), the steepest it swings up over the rider
// (`swingMost`, in degrees over the planet's horizon: past straight up it looks back), the metres a second it eases
// back out once the wall is no longer in the way (`easeOut`; it pulls in at once) and the most it is lifted over
// furniture (`liftMost`) are knobs of the debug menu: STREET in tuning.ts, read every frame.
/** Metres: the closest the camera came to its target before it knew the rider's box (`swing` false: tests only). */
const CLOSEST = 0.9;
/**
 * The rider and the board as a box over the board, in metres: its bottom and top over the board, and how far it reaches
 * out round the board's middle (half the board's length, the bear's arms). Measured on the bear as it rides, stands and
 * pushes, the fur and the helmet included.
 */
const BOX_LOW = -0.2;
const BOX_TOP = 1.85;
const BOX_REACH = 0.95;
/** The box's middle over the board, and its half height. */
const BOX_MID = (BOX_LOW + BOX_TOP) / 2;
/** The box's reach at three heights over the board (metres): the board, the shoulders (the arms), the helmet. */
const BOX_LEVELS = [BOX_LOW, 0.5, 1.3, BOX_REACH, BOX_TOP, 0.5];
/** How far to the screen's edges the rider's box may come (0.94: 6 % of the half-screen kept clear). */
const EDGE = 0.94;
/** The narrowest screen (width over height) the box's width is asked of: see `leastDistance`. */
const WIDE_LEAST = 4 / 3;
/** Swung all the way (radians up from where the skate camera put it), the box's middle this much of the half-height under the screen's middle: the way ahead above the rider. */
const SWING_FULL = 1.2;
const LOW_AT_FULL = 0.4;
/** Radians of swing over which the swung framing takes over from the skate camera's. */
const SWING_EASE = 0.25;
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
const _aim = new THREE.Quaternion();
const _flat = new THREE.Vector3();
const _was = new THREE.Vector3();
const _mid = new THREE.Vector3();
const _f = new THREE.Vector3();
const _r = new THREE.Vector3();
const _v = new THREE.Vector3();
const _m = new THREE.Matrix4();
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
 * Metres from the rider's chest that keep the rider and the board whole on screen, EDGE of the way to the screen's
 * edges, at `fov` (vertical, degrees) and `aspect`, for a camera `phi` radians over the horizon round the rider
 * looking at the middle of the rider's box, that middle `low` of the half-height under the screen's middle. The box's
 * corners are projected as the view sees them (at the board, the shoulders and the helmet, its reach taken as a square round the board, any heading). Per corner
 * `o` (from the box's middle; f the view's direction, v its up, r its right): |o.v| over (s - o.f) and |o.r| over
 * (s - o.f) stay inside the screen, which gives the least distance s from the middle; then from the chest.
 *
 * A screen narrower than WIDE_LEAST is taken as that wide. Held upright, a phone would ask 6 m for the box's width
 * (the arms out while pushing), more than the skate camera's own distance: no wall could bring the camera in at all
 * and every one would swing it up. So a tall screen gets the distance a wide one gets (2.8 m standing), the rider
 * whole from the board to the helmet, and the arms may leave its sides.
 */
export function leastDistance(fov: number, aspect: number, phi = 0.38, low = 0): number {
  const tanV = Math.tan(THREE.MathUtils.degToRad(fov / 2));
  const top = (EDGE + low) * tanV;
  const bottom = (EDGE - low) * tanV;
  const side = EDGE * tanV * Math.max(aspect, WIDE_LEAST);
  const c = Math.cos(phi), s = Math.sin(phi);
  let most = 0;
  for (let k = 0; k < 6; k++) {
    const level = k >> 1;
    const up = BOX_LEVELS[level * 2] - BOX_MID;
    const reach = BOX_LEVELS[level * 2 + 1];
    const flat = k & 1 ? reach : -reach;
    // Toward the camera (o.f negated: nearer the camera), and up the screen.
    const near = c * flat + s * up;
    const v = c * up - s * flat;
    most = Math.max(most, near + (v > 0 ? v / top : -v / bottom), near + reach / side);
  }
  // From the box's middle to the chest: the camera on the line from the chest at `phi`.
  const a = (TARGET_HEIGHT - BOX_MID) * s;
  return -a + Math.sqrt(a * a - (TARGET_HEIGHT - BOX_MID) ** 2 + most * most);
}

/**
 * The chase camera among the buildings and the street furniture.
 *
 * Buildings: it pulls in. After the skater has placed the scene camera, the line from the rider to the camera is
 * walked in planet metres; where it first passes inside a building (a lot's footprint, grown by the wall gap, below its
 * roof), the camera comes forward to just short of it, on the same line, so it still looks at the rider and never
 * stands in a wall. It snaps in (a wall must never be seen from inside) and eases back out. Chosen over
 * lifting over the building (a lift over a 9-storey tower would leave the rider a dot) and over fading walls (the
 * buildings are one merged mesh: no wall can fade alone). It comes no nearer than `leastDistance`, which keeps the
 * rider and the board whole on screen; where the wall leaves less room, it swings up over the rider instead, on the
 * rider's side of the wall (its reach over the ground short of the wall's), so its line is higher everywhere than the
 * one that cleared the roofs: it cannot enter a building or pass through an eave. Brought in or swung, it turns toward
 * the middle of the rider's box (the skate camera's framing puts the helmet near the top of the screen).
 *
 * Street furniture (the dressing, as `FurnitureSight` boxes round what is seen of each item; thin things, a lamp's
 * pole or a trunk under 0.4 m, are left to cross the view): it moves the camera smoothly, never in one jump. An item
 * counts once the line of sight comes within FURNITURE_MARGIN of it and its track on the ground crosses its footprint
 * grown by as much, so before it is in the way; the camera then moves toward where it clears the item at FURNITURE_IN
 * metres a second, and back at FURNITURE_OUT once clear. What is low (a planter, a bench, a shrub: top at most
 * LOW_TOP) is lifted over, the line passing LIFT_CLEAR over its top (up to `liftMost`); what hangs over head (a tree's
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
  /** Tests only: false pulls in to 0.9 m and never swings up (the camera as it was before it knew the rider's box). */
  swing = true;
  /** Metres from the chest that keep the rider whole on screen, on the last frame (`leastDistance`). */
  least = 0;
  /** Radians the camera was swung up over the rider on the last frame, and frames swung since the round began. */
  swung = 0;
  swungFrames = 0;
  /** How far under the screen's middle the swing puts the rider's box (a share of the half-height), on the last frame. */
  low = 0;
  /** Frames something hanging over the rider (a crown) stood in the swing and the camera came in under it (rare). */
  swingSnaps = 0;
  /** The point kept in sight on the last frame, in planet metres (for tests: the line it cleared runs from here). */
  readonly target = new THREE.Vector3();
  private allowed = Infinity;
  /** The furniture's move now: metres up (down when negative) and metres pulled in along the line of sight. */
  private rise = 0;
  private pullBy = 0;
  /** Radians the camera is swung up over the rider now (eased back down). */
  private swingBy = 0;
  /** The closest the camera comes along its line this frame (`least`, or 0.9 m without the swing). */
  private floor = CLOSEST;
  /** Metres to just short of furniture still on the line that the floor kept the camera behind (Infinity: none). */
  private itemRoom = Infinity;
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
    this.swung = 0;
    this.low = 0;
    this.itemRoom = Infinity;
    const wallGap = STREET.wallGap;
    const swingMost = THREE.MathUtils.degToRad(STREET.swingMost);
    const easeOut = STREET.easeOut;
    const furniture = this.sight !== null && this.furniture && STREET.furniture;
    // Turned off in the debug menu: turned back on, the furniture's move eases in from nothing, not from where it was.
    if (!furniture) this.rise = this.pullBy = 0;
    _inv.copy(toScene).invert();
    _cam.copy(camera.position).applyMatrix4(_inv);
    _up.copy(boardPM).normalize();
    _target.copy(_up).multiplyScalar(TARGET_HEIGHT).add(boardPM);
    this.target.copy(_target);
    _seg.subVectors(_cam, _target);
    let len = _seg.length();
    if (len < 1e-3) return;
    const placed = len;
    this.least = leastDistance(camera.fov, camera.aspect, Math.asin(Math.max(-1, Math.min(1, _seg.dot(_up) / len))));
    // Along its line the camera comes no nearer than keeps the rider whole (nor nearer than the skate camera put it).
    this.floor = this.swing ? Math.min(this.least, len) : CLOSEST;
    let moved = false;
    if (furniture) moved = this.clearFurniture(len, dt);
    if (moved) {
      // The line of sight now ends where the furniture left the camera.
      _seg.subVectors(_cam, _target);
      len = _seg.length();
    }
    // Metres along the line clear of buildings and of furniture the floor kept the camera behind.
    let room = len;
    if (w.lots.length) {
      let hit = Infinity;
      let gap = wallGap;
      // A rider within a wall's margin: that lot counts only where the line enters its footprint (else any line, even
      // one away from the wall, would stop at once), and the camera keeps the margin off that entry as well.
      _dir[0] = _up.x;
      _dir[1] = _up.y;
      _dir[2] = _up.z;
      const own = this.swing ? w.lotAt(_dir, wallGap) : null;
      // The board inside a lot's own footprint (against its wall, the collider a little inside the plan): that lot says
      // nothing of which way its wall is, and is left out of the walk; the camera goes straight up over the rider.
      const inOwn = own !== null && w.lotAt(_dir, 0) === own;
      for (let t = STEP; t <= len + wallGap; t += STEP) {
        _p.copy(_seg).multiplyScalar(Math.min(t, len) / len).add(_target);
        const r = _p.length();
        _dir[0] = _p.x / r;
        _dir[1] = _p.y / r;
        _dir[2] = _p.z / r;
        const lot = w.lotAt(_dir, wallGap);
        if (!lot || (lot === own && (inOwn || w.lotAt(_dir, 0) !== own))) continue;
        const roof = this.heights.get(lot.id) ?? lot.storeys * 3;
        if (r - lot.level < roof + wallGap) {
          hit = t;
          if (lot === own) gap = 2 * wallGap;
          break;
        }
      }
      if (hit !== Infinity) room = this.swing ? hit - gap : Math.max(CLOSEST, hit - wallGap);
      if (inOwn) room = Math.min(room, 0);
    }
    room = Math.min(room, this.itemRoom);
    // In at once, out gently; along the line no nearer than the floor (the swing takes the rest).
    const along = Math.max(Math.min(this.floor, len), room);
    this.allowed = along < this.allowed ? along : Math.min(along, this.allowed + easeOut * dt);
    const keep = Math.min(len, this.allowed);
    this.pulled = len - keep;
    if (this.pulled >= 1e-3) this.pulledFrames++;
    // Up over the rider, in the plane of the line and the rider's up, until the camera's reach over the ground is
    // short of the wall's: on the rider's side of it, so neither the camera nor its line enters the building. Up at
    // once, back down at `easeOut` metres a second along the arc.
    const e = Math.asin(Math.max(-1, Math.min(1, _seg.dot(_up) / len)));
    // The least distance grows with the swing (the rider sits lower on the screen): a few rounds find where they meet.
    const reach = room * Math.cos(e);
    let goal = 0;
    if (this.swing && room < keep) {
      let d = keep;
      for (let i = 0; i < 3; i++) {
        const phi = Math.min(swingMost, Math.acos(Math.max(-1, Math.min(1, reach / d))));
        d = Math.max(keep, leastDistance(camera.fov, camera.aspect, phi, LOW_AT_FULL * Math.min(1, (phi - e) / SWING_FULL)));
      }
      goal = Math.max(0, Math.min(swingMost, Math.acos(Math.max(-1, Math.min(1, reach / d)))) - e);
    }
    this.swingBy = goal >= this.swingBy ? goal : Math.max(goal, this.swingBy - (easeOut * dt) / keep);
    _flat.copy(_seg).addScaledVector(_up, -_seg.dot(_up));
    const flat = _flat.length();
    if (this.swingBy > 1e-4 && flat > 1e-4) {
      _flat.divideScalar(flat);
      let phi = Math.min(swingMost, e + this.swingBy);
      this.low = LOW_AT_FULL * Math.min(1, this.swingBy / SWING_FULL);
      const d = Math.max(keep, leastDistance(camera.fov, camera.aspect, phi, this.low));
      // Never farther out over the ground than the wall leaves (nor than the skate camera's clear line).
      if (d * Math.cos(phi) > reach) {
        phi = Math.min(swingMost, Math.acos(Math.max(-1, Math.min(1, reach / d))));
        this.swingBy = phi - e;
      }
      _cam.copy(_target).addScaledVector(_flat, d * Math.cos(phi)).addScaledVector(_up, d * Math.sin(phi));
      this.swung = this.swingBy;
      this.swungFrames++;
      if (furniture) this.underHanging();
      moved = true;
    } else if (this.pulled >= 1e-3) {
      _cam.copy(_seg).multiplyScalar(keep / len).add(_target);
      moved = true;
    }
    if (!moved) return;
    _p.copy(_cam).applyMatrix4(toScene);
    _from.copy(_target).applyMatrix4(toScene);
    if (this.lifted !== 0 || this.swung !== 0) {
      // Turn as much as the lift or the swing moved the camera round the rider, so the chest keeps its spot on screen.
      _to.copy(_from).sub(_p).normalize();
      _was.copy(_from).sub(camera.position).normalize();
      _turn.setFromUnitVectors(_was, _to);
      camera.quaternion.premultiply(_turn);
    }
    if (this.swing) {
      // Brought in, the skate camera's framing (the board a little over the middle, the helmet near the top) would cut
      // the rider: turn toward the middle of the rider's box, fully once 1 m in.
      const k = (placed - _cam.distanceTo(_target)) / Math.max(0.5, Math.min(1, placed - this.least));
      if (k > 0) {
        _to.copy(_up).multiplyScalar(BOX_MID - TARGET_HEIGHT).add(_target).applyMatrix4(toScene).sub(_p).normalize();
        _was.set(0, 0, -1).applyQuaternion(camera.quaternion);
        _turn.setFromUnitVectors(_was, _to);
        _aim.identity().slerp(_turn, Math.min(1, k));
        camera.quaternion.premultiply(_aim);
      }
    }
    if (this.swung !== 0) {
      // Swung: framed like a top-down racer, the rider under the middle of the screen (`low`), the way ahead above
      // (the way the skate camera looked: its follow heading), eased in over the first SWING_EASE of the swing.
      _mid.copy(_up).multiplyScalar(BOX_MID - TARGET_HEIGHT).add(_target);
      _f.subVectors(_mid, _cam).normalize();
      _r.crossVectors(_up, _flat).normalize();
      _v.crossVectors(_r, _f);
      const pitch = Math.atan(this.low * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)));
      const cp = Math.cos(pitch), sp = Math.sin(pitch);
      _was.copy(_f).multiplyScalar(cp).addScaledVector(_v, sp);
      _v.multiplyScalar(cp).addScaledVector(_f, -sp);
      _was.negate();
      _m.makeBasis(_r, _v, _was);
      _aim.setFromRotationMatrix(_m);
      _m.extractRotation(toScene);
      _turn.setFromRotationMatrix(_m).multiply(_aim);
      camera.quaternion.slerp(_turn, Math.min(1, this.swung / SWING_EASE));
    }
    camera.position.copy(_p);
    camera.updateMatrixWorld();
  }

  /** Something hanging over the rider (a crown, a lamp's head) in the swung line, or the camera in it: under it at once. */
  private underHanging(): void {
    const sight = this.sight!;
    const tx = _target.x, ty = _target.y, tz = _target.z;
    const l = _p.subVectors(_cam, _target).length();
    let first = Infinity;
    const n = sight.near(tx, ty, tz, _cam.x, _cam.y, _cam.z, 0.1, _near);
    for (let k = 0; k < n; k++) {
      const i = _near[k];
      if (sight.thin[i]) continue;
      const h = sight.test(i, tx, ty, tz, _cam.x, _cam.y, _cam.z, 0, _hit);
      if (h.startInside || h.enter < 0) continue;
      first = Math.min(first, h.enter * l);
    }
    if (first === Infinity) return;
    const keep = Math.max(CLOSEST, first - FURNITURE_GAP);
    if (keep >= l) return;
    _cam.copy(_p).multiplyScalar(keep / l).add(_target);
    this.swingSnaps++;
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
    const liftMost = STREET.liftMost;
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
        if (rise * at < need) lift = Math.max(lift, Math.min(liftMost, need / at - rise));
      } else {
        // In front of it.
        pull = Math.max(pull, len - Math.max(this.floor, h.at * len - FURNITURE_GAP));
      }
    }
    this.rise = toward(this.rise, lift - duck, FURNITURE_IN, FURNITURE_OUT, dt);
    this.pullBy = toward(this.pullBy, pull, FURNITURE_IN, FURNITURE_OUT, dt);
    _cam.addScaledVector(_up, this.rise).sub(_target);
    let l = _cam.length();
    _cam.multiplyScalar(Math.max(Math.min(this.floor, l), l - this.pullBy) / l).add(_target);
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
      const keep = Math.max(Math.min(this.floor, l), first - FURNITURE_GAP);
      // Kept behind it by the floor: the swing goes up over it.
      if (this.swing && first - FURNITURE_GAP < keep) this.itemRoom = first - FURNITURE_GAP;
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
    this.swingBy = 0;
    this.swung = 0;
  }
}
