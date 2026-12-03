import type RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { Rail } from '../skate/rail.js';
import { KERB_DROP_TIME, PlanetPark, type KerbBoard } from './PlanetPark';

/** A board as gateBoard reads it: rolling, nothing popped. */
function board(): KerbBoard & { state: KerbBoard['state'] & Record<string, boolean>; ollie: { unloadedTime: number } } {
  return {
    railOf: () => null,
    state: { isGrinding: false, ollieActive: false, grindJumpActive: false, ballisticLaunchActive: false },
    ollie: { unloadedTime: 0 },
  };
}

describe('a city kerb takes a board only after a pop', () => {
  const park = new PlanetPark({ frame: { c: [0, 0, 0] } } as never);
  const collider = (handle: number) => ({ handle }) as unknown as RAPIER.Collider;
  const line = [new THREE.Vector3(0, 10, 0), new THREE.Vector3(5, 10, 0)];
  const kerb = park.addRail(collider(1), new Rail('kerb 0.0', line, { closed: false, surfaceOffset: 0.07 }), null);
  kerb.kerb = true;
  const bar = park.addRail(collider(2), new Rail('FlatBar', line, { closed: false, surfaceOffset: 0.07 }), null);

  it('hides a kerb from the sweeps while the board rolls, never from the park', () => {
    const b = board();
    park.gateBoard(b);
    expect(b.railOf(collider(1))).toBeNull();
    expect(b.railOf(collider(2))).toBe(bar);
    expect(b.railOf(null)).toBeNull();
    expect(park.railOf(collider(1))).toBe(kerb);
  });

  it('rolling off a kerb’s edge (a fall of one kerb, 0.13 s at most) is not a pop; a drop from higher is', () => {
    const b = board();
    park.gateBoard(b);
    b.ollie.unloadedTime = Math.sqrt((2 * 0.08) / 9.81);
    expect(b.railOf(collider(1))).toBeNull();
    b.ollie.unloadedTime = KERB_DROP_TIME + 1 / 60;
    expect(b.railOf(collider(1))).toBe(kerb);
  });

  it('shows the kerb in an ollie, a jump off a rail, off a lip, and while grinding it', () => {
    for (const flag of ['ollieActive', 'grindJumpActive', 'ballisticLaunchActive', 'isGrinding']) {
      const b = board();
      park.gateBoard(b);
      b.state[flag] = true;
      expect(b.railOf(collider(1)), flag).toBe(kerb);
    }
  });
});
