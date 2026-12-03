/**
 * The terrain as the layer needs it: the ground's distance from the centre under a direction, without allocating
 * (GameWorld's `groundRadius` takes a tuple; one scratch tuple is reused). About half a microsecond a sample.
 */
import type * as THREE from 'three';
import type { Vec3 } from '../shared/math';
import type { GameWorld } from '../shared/world';

/** What the layer reads of a world: a subset of `GameWorld`, so tests and the demo can pass a stand-in. */
export type GroundWorld = Pick<GameWorld, 'radius' | 'groundRadius'>;

export class Ground {
  private readonly tuple: Vec3 = [0, 1, 0];

  constructor(readonly world: GroundWorld) {}

  get R(): number {
    return this.world.radius;
  }

  /** The ground's distance from the centre (metres) under the direction (x, y, z), any length. */
  radius(x: number, y: number, z: number): number {
    const t = this.tuple;
    t[0] = x;
    t[1] = y;
    t[2] = z;
    return this.world.groundRadius(t);
  }

  /** `out` = the point `lift` metres above the ground under the unit direction `dir`. */
  seat(dir: THREE.Vector3, lift: number, out: THREE.Vector3): THREE.Vector3 {
    const r = this.radius(dir.x, dir.y, dir.z) + lift;
    return out.set(dir.x * r, dir.y * r, dir.z * r);
  }
}
