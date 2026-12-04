import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { Buildings } from '../buildings/Buildings';
import { KIND_INFO, type DressingItem, type DressingKind } from '../dressing/layout';
import { FurnitureSight, sightHit } from '../dressing/sight';
import type { GameWorld } from '../shared/world';
import { StreetCamera } from './StreetCamera';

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
