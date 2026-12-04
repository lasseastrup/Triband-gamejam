import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { Buildings } from '../buildings/Buildings';
import { KIND_INFO, type DressingItem, type DressingKind } from '../dressing/layout';
import { FurnitureSight, sightHit } from '../dressing/sight';
import type { GameWorld } from '../shared/world';
import { StreetCamera, leastDistance } from './StreetCamera';

// A planet 100 m round with no buildings, the rider riding along +z over its north pole, the chase camera behind.
const R = 100;
const noCity = { lots: [], lotAt: () => null } as unknown as GameWorld;
const noBuildings = { lots: [], designs: [] } as unknown as Buildings;

/** An item standing `x` metres right of the ride and `z` along it; `along`: its model's long side (x) along the ride. */
function item(kind: DressingKind, x: number, z: number, variant = 0, id = 0, along = false): DressingItem {
  return { id, kind, pos: [x, R, z], up: [0, 1, 0], forward: along ? [1, 0, 0] : [0, 0, 1], scale: 1, colours: [0, 0], variant, radius: KIND_INFO[kind].radius, at: 'test' };
}

interface Ride {
  /** Frames the rider's chest was behind something not thin, and the camera inside something. */
  hidden: number;
  inside: number;
  /** Frames the furniture moved the camera. */
  moved: number;
  /** The most the camera's correction (where it ended minus where the skate camera put it) changed in a frame. */
  jump: number;
  /** Frames the street camera had to pull in at once. */
  snaps: number;
}

/**
 * Rides 16 m along +z at 6 m/s, 60 frames a second, the skate camera `back` metres behind and `up` over the board,
 * `side` metres to the right (a turn's swing), looking at the chest; the street camera on top.
 */
function ride(items: DressingItem[], furniture: boolean, back = 5.5, up = 2.2, side = 0): Ride {
  const sight = new FurnitureSight(items);
  const street = new StreetCamera(noCity, noBuildings, sight);
  street.furniture = furniture;
  const camera = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 500);
  const identity = new THREE.Matrix4();
  const board = new THREE.Vector3();
  const chest = new THREE.Vector3();
  const placed = new THREE.Vector3();
  const corr = new THREE.Vector3();
  const prev = new THREE.Vector3();
  const hit = sightHit();
  const near = new Int32Array(256);
  const out: Ride = { hidden: 0, inside: 0, moved: 0, jump: 0, snaps: 0 };
  const dt = 1 / 60;
  for (let f = 0, z = -8; z <= 8; f++, z += 6 * dt) {
    board.set(0, R, z);
    chest.set(0, R + 1.3, z);
    placed.set(side, R + up, z - back);
    camera.position.copy(placed);
    camera.lookAt(chest);
    camera.updateMatrixWorld();
    street.apply(camera, identity, board, dt);
    out.moved = street.furnitureFrames;
    out.snaps = street.furnitureSnaps;
    corr.subVectors(camera.position, placed);
    if (f > 0) out.jump = Math.max(out.jump, corr.distanceTo(prev));
    prev.copy(corr);
    const c = camera.position;
    const n = sight.near(chest.x, chest.y, chest.z, c.x, c.y, c.z, 0.5, near);
    let hidden = false;
    let inside = false;
    for (let k = 0; k < n; k++) {
      sight.test(near[k], chest.x, chest.y, chest.z, c.x, c.y, c.z, 0, hit);
      if (hit.endInside) inside = true;
      if (!sight.thin[near[k]] && hit.enter > 0) hidden = true;
    }
    if (hidden) out.hidden++;
    if (inside) out.inside++;
  }
  return out;
}

describe('StreetCamera and the street furniture', () => {
  it('keeps the rider in sight past a planter, lifting smoothly over it', () => {
    // A planter along the ride 0.8 m to its right, the camera swung 1.6 m to the right: the line of sight crosses it.
    const items = [item("planter", 0.8, 0, 0, 0, true)];
    const old = ride(items, false, 5.5, 2.2, 1.6);
    expect(old.hidden).toBeGreaterThan(10);
    const now = ride(items, true, 5.5, 2.2, 1.6);
    expect(now.hidden).toBe(0);
    expect(now.inside).toBe(0);
    expect(now.moved).toBeGreaterThan(0);
    expect(now.jump).toBeLessThan(0.22);
    expect(now.snaps).toBe(0);
  });

  it('keeps the rider in sight and the camera out of a tree crown it rides into', () => {
    // A street tree just off the line, the camera at 3 m: it would ride into the crown.
    const items = [item('tree', 1.2, 0, 0), item('tree', -1.4, 6, 1, 1)];
    const old = ride(items, false, 5.5, 3);
    expect(old.hidden + old.inside).toBeGreaterThan(10);
    const now = ride(items, true, 5.5, 3);
    expect(now.hidden).toBe(0);
    expect(now.inside).toBe(0);
    expect(now.jump).toBeLessThan(0.22);
    expect(now.snaps).toBe(0);
  });

  it('leaves thin things (a lamp pole, a trunk) to cross the view', () => {
    const items = [item('streetLamp', 0, -3)];
    const now = ride(items, true, 5.5, 2.2);
    expect(now.moved).toBe(0);
  });
});

interface WallRide {
  frames: number;
  /** Frames a corner of the rider's box (the board to the helmet) was off the screen. */
  notWhole: number;
  /** Frames the camera stood in the building, and a wall stood between it and the chest. */
  inWall: number;
  wallBetween: number;
  /** The nearest the camera came to the chest (metres), and the most it moved in a frame. */
  nearest: number;
  move: number;
  /** Frames the camera was swung up over the rider, and frames it was brought in along its line. */
  swung: number;
  pulled: number;
}

/**
 * A building of 12 m behind the ride: everything with z under `wallZ` (planet metres) is its lot. The rider rides
 * along +z from `from` to `to` at `speed` (0: stands at `from` for 2 s), the skate camera 5.5 m behind and 2.2 m up,
 * aimed as it aims at a standstill (the board a tenth of the way up the screen); the street camera on top. `aspect`
 * is the screen's width over its height.
 */
function wallRide(swing: boolean, wallZ: number, from: number, to: number, speed: number, aspect = 16 / 9): WallRide {
  const lot = { id: 7, level: R, storeys: 4 };
  const inLot = (z: number, margin: number) => z < wallZ + margin;
  const world = { lots: [lot], lotAt: (d: number[], margin = 0) => (inLot(d[2] * R, margin) ? lot : null) } as unknown as GameWorld;
  const buildings = { lots: [lot], designs: [{ height: 12 }] } as unknown as Buildings;
  const street = new StreetCamera(world, buildings, null);
  street.swing = swing;
  const camera = new THREE.PerspectiveCamera(45, aspect, 0.1, 500);
  const identity = new THREE.Matrix4();
  const board = new THREE.Vector3();
  const chest = new THREE.Vector3();
  const p = new THREE.Vector3();
  const prev = new THREE.Vector3();
  const out: WallRide = { frames: 0, notWhole: 0, inWall: 0, wallBetween: 0, nearest: Infinity, move: 0, swung: 0, pulled: 0 };
  const dt = 1 / 60;
  const frames = speed > 0 ? Math.ceil((to - from) / (speed * dt)) : 120;
  const inside = (q: THREE.Vector3) => inLot(q.z, 0) && q.y < R + 12;
  for (let f = 0; f <= frames; f++) {
    const z = Math.min(to, from + f * speed * dt);
    board.set(0, R, z);
    chest.set(0, R + 1.3, z);
    camera.position.set(0, R + 2.2, z - 5.5);
    camera.lookAt(0, R - 0.1 * Math.tan(THREE.MathUtils.degToRad(22.5)) * Math.hypot(5.5, 2.2), z);
    camera.updateMatrixWorld();
    street.apply(camera, identity, board, dt);
    camera.updateMatrixWorld();
    out.frames++;
    // The rider's box: the board and its wheels up to the helmet's top, 1 m long and 0.8 m across (the bear leans and swings its arms).
    let whole = true;
    for (let k = 0; k < 8; k++) {
      p.set(k & 1 ? 0.4 : -0.4, R + (k & 2 ? 1.8 : -0.1), z + (k & 4 ? 0.5 : -0.5)).project(camera);
      if (Math.abs(p.x) > 1 || Math.abs(p.y) > 1 || p.z > 1) whole = false;
    }
    if (!whole) out.notWhole++;
    const c = camera.position;
    if (inside(c)) out.inWall++;
    const len = c.distanceTo(chest);
    for (let t = 0.1; t < len; t += 0.1) {
      p.subVectors(c, chest).multiplyScalar(t / len).add(chest);
      if (inside(p)) {
        out.wallBetween++;
        break;
      }
    }
    out.nearest = Math.min(out.nearest, len);
    if (f > 0) out.move = Math.max(out.move, c.distanceTo(prev));
    prev.copy(c);
  }
  out.swung = street.swungFrames;
  out.pulled = street.pulledFrames;
  return out;
}

describe('StreetCamera and the walls', () => {
  it('keeps the rider whole on screen with the back to a wall, swinging up over the rider', () => {
    // The board 0.3 m from a 12 m wall behind it: the skate camera stands 5 m inside the building.
    const old = wallRide(false, -0.3, 0, 0, 0);
    expect(old.notWhole).toBe(old.frames);
    const now = wallRide(true, -0.3, 0, 0, 0);
    expect(now.notWhole).toBe(0);
    expect(now.inWall).toBe(0);
    expect(now.wallBetween).toBe(0);
    expect(now.nearest).toBeGreaterThan(2.5);
  });

  it('eases back down behind the rider riding away from the wall, keeping the rider whole', () => {
    const now = wallRide(true, -0.3, 0, 9, 6);
    expect(now.notWhole).toBe(0);
    expect(now.inWall).toBe(0);
    expect(now.wallBetween).toBe(0);
    // Riding 0.1 m a frame, easing out at 6 m/s: no jumps.
    expect(now.move).toBeLessThan(0.25);
  });

  it('asks of a phone held upright the distance it asks of a wide screen', () => {
    // The box's width on a 9:19.5 screen would ask 6 m, more than the skate camera's own 5.6 m.
    expect(leastDistance(45, 9 / 19.5)).toBeCloseTo(leastDistance(45, 4 / 3), 9);
    expect(leastDistance(45, 9 / 19.5)).toBeCloseTo(leastDistance(45, 16 / 9), 2);
    expect(leastDistance(52, 9 / 16)).toBeLessThan(3);
  });

  it('is brought in by a wall 4.5 m behind without a swing, on a wide screen and on a phone held upright', () => {
    const wide = wallRide(true, -4.5, 0, 0, 0);
    const tall = wallRide(true, -4.5, 0, 0, 0, 9 / 19.5);
    for (const ride of [wide, tall]) {
      expect(ride.pulled).toBe(ride.frames);
      expect(ride.swung).toBe(0);
      expect(ride.notWhole).toBe(0);
      expect(ride.inWall).toBe(0);
      expect(ride.wallBetween).toBe(0);
    }
    expect(tall.nearest).toBeCloseTo(wide.nearest, 2);
    expect(wide.nearest).toBeGreaterThan(3);
  });

  it('swings up on a phone held upright too, where the wall leaves less than the least distance', () => {
    const tall = wallRide(true, -0.3, 0, 0, 0, 9 / 19.5);
    expect(tall.swung).toBe(tall.frames);
    expect(tall.notWhole).toBe(0);
    expect(tall.inWall).toBe(0);
    expect(tall.wallBetween).toBe(0);
  });
});
