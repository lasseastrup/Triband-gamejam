import { describe, expect, it } from 'vitest';
import { DRESSING_KINDS, KIND_INFO, type DressingItem, type DressingKind } from './layout';
import { FurnitureSight, sightBoxes, sightHit, THIN } from './sight';

const R = 100;
/** An item standing at the planet's north pole, offset `x` metres east and `z` metres along +z. */
function item(kind: DressingKind, x = 0, z = 0, variant = 0, id = 0): DressingItem {
  return {
    id,
    kind,
    pos: [x, R, z],
    up: [0, 1, 0],
    forward: [0, 0, 1],
    scale: 1,
    colours: [0, 0],
    variant,
    radius: KIND_INFO[kind].radius,
    at: 'test',
  };
}

describe('sight boxes', () => {
  it('every kind has boxes round what is seen of it, and the thin ones are poles and trunks', () => {
    for (const kind of DRESSING_KINDS) {
      for (let v = 0; v < KIND_INFO[kind].variants; v++) {
        const boxes = sightBoxes(kind, v);
        if (kind === 'bunting' || kind === 'wallLamp') expect(boxes.length).toBe(0);
        else expect(boxes.length).toBeGreaterThan(0);
        for (const b of boxes) {
          expect(b.half.every((h) => h >= 0 && Number.isFinite(h))).toBe(true);
          // A street lamp's pole and a tree's trunk are thin; a floodlight's mast (0.44 m) is not.
          if ((kind === 'streetLamp' && b.part === 'pole') || b.part === 'trunk') expect(2 * Math.max(b.half[0], b.half[2])).toBeLessThan(THIN);
        }
      }
    }
    // A planter's planting is seen over its box (the collider stops at 0.56 m).
    const planter = sightBoxes('planter', 0)[0];
    expect(planter.centre[1] + planter.half[1]).toBeGreaterThan(1.5);
    // A tree's crown starts over a skater's head.
    const crown = sightBoxes('tree', 0).find((b) => b.part === 'crown')!;
    expect(crown.centre[1] - crown.half[1]).toBeGreaterThan(2);
  });

  it('finds what a segment passes through, how near it passes, and nothing far away', () => {
    const sight = new FurnitureSight([item('planter', 0, 3), item('bench', 40, 0), item('tree', -2.5, 3, 0, 2)]);
    const out = new Int32Array(64);
    // From 1.3 m over the pole to 1.3 m over a point 6 m along +z: through the planter's planting.
    const n = sight.near(0, R + 1.3, 0, 0, R + 1.3, 6, 1, out);
    const kinds = [...out.slice(0, n)].map((i) => sight.kind(i));
    expect(kinds).toContain('planter');
    expect(kinds).not.toContain('bench');
    const hit = sightHit();
    const planter = [...out.slice(0, n)].find((i) => sight.kind(i) === 'planter')!;
    sight.test(planter, 0, R + 1.3, 0, 0, R + 1.3, 6, 0.5, hit);
    expect(hit.enter).toBeGreaterThan(0.4);
    expect(hit.enter).toBeLessThan(0.5);
    expect(hit.distance).toBe(0);
    // Over it at 3 m: it misses by about 1.2 m, nearest over the planter, and its ground track crosses the footprint.
    sight.test(planter, 0, R + 3, 0, 0, R + 3, 6, 0.5, hit);
    expect(hit.enter).toBe(-1);
    expect(hit.distance).toBeGreaterThan(1);
    expect(hit.distance).toBeLessThan(1.4);
    expect(hit.at).toBeGreaterThan(0.4);
    expect(hit.at).toBeLessThan(0.6);
    expect(hit.over).toBeGreaterThan(0.3);
    expect(hit.over).toBeLessThan(0.5);
    // The camera standing in it.
    sight.test(planter, 0, R + 1.3, -3, 0, R + 1, 3, 0.5, hit);
    expect(hit.endInside).toBe(true);
    expect(hit.startInside).toBe(false);
  });
});
